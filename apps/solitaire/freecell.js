// FreeCell: every card face up in eight columns, four free cells that hold one
// card each, and foundations built up by suit. Deals are numbered as in
// Windows FreeCell, so deal 617 here is deal 617 there.
import { fresh, top, shift, scratch, rankOf, fitsFoundation, altBelow, altRun, safeUp } from './core.js';

export const name = 'FreeCell';
const C = ['c0', 'c1', 'c2', 'c3'];
const F = ['f0', 'f1', 'f2', 'f3'];
const T = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'];
export const MAX_DEAL = 1000000;

// Microsoft's deal: its C library random numbers pick cards from a deck in
// the order A♣ A♦ A♥ A♠ 2♣ ..., and the cards go out a row at a time.
// Returns the eight columns in cards.js numbering.
const MS_SUIT = [3, 2, 1, 0];   // clubs, diamonds, hearts, spades as cards.js numbers them
export function msDeal(number) {
  let seed = number;
  const next = () => {
    seed = (seed * 214013 + 2531011) & 0x7fffffff;   // exact: the product stays under 2^53
    return seed >> 16;
  };
  const cards = Array.from({ length: 52 }, (_, i) => i);
  const columns = T.map(() => []);
  for (let i = 0; i < 52; i++) {
    const left = 52 - i;
    const k = next() % left;
    const c = cards[k];
    columns[i % 8].push(MS_SUIT[c % 4] * 13 + Math.floor(c / 4));
    cards[k] = cards[left - 1];
  }
  return columns;
}

export const randomDeal = rand => 1 + Math.floor(rand() * MAX_DEAL);

export function deal(opt, number) {
  const n = Math.min(MAX_DEAL, Math.max(1, Math.floor(number) || 1));
  const columns = msDeal(n);
  const piles = {};
  for (const id of [...C, ...F]) piles[id] = [];
  T.forEach((t, c) => { piles[t] = columns[c]; });
  const down = Object.fromEntries(T.map(t => [t, 0]));
  return fresh('freecell', 0, n, piles, down, {});
}

const empties = (s, list) => list.filter(id => !s.piles[id].length).length;

// How many cards move at once: one card at a time through the free cells and
// empty columns, which the game does for the player. An empty column the run
// is going into can't also hold cards on the way.
export function maxMove(s, toEmpty) {
  const cells = empties(s, C);
  const cols = empties(s, T) - (toEmpty ? 1 : 0);
  return (cells + 1) * 2 ** Math.max(0, cols);
}

export function canLift(s, pile, i) {
  const p = s.piles[pile];
  if (!p || i < 0 || i >= p.length) return false;
  if (pile[0] === 'c') return true;
  if (pile[0] !== 't') return false;
  return altRun(p, i) && p.length - i <= maxMove(s, false);
}

export function canDrop(s, pile, i, to) {
  if (to === pile || !canLift(s, pile, i)) return false;
  const p = s.piles[pile], card = p[i], n = p.length - i;
  if (to[0] === 'f') return n === 1 && fitsFoundation(s, to, card);
  if (to[0] === 'c') return n === 1 && !s.piles[to].length;
  if (to[0] !== 't') return false;
  const t = top(s, to);
  if (t < 0) return n <= maxMove(s, true);
  return altBelow(card, t) && n <= maxMove(s, false);
}

export function drop(s, pile, i, to) {
  shift(s, pile, i, to);
  return {};
}

// Up to a foundation, onto a column, into a free cell, then an empty column
export function tapTarget(s, pile, i) {
  if (!canLift(s, pile, i)) return null;
  const p = s.piles[pile];
  if (i === p.length - 1) {
    const f = F.find(f => canDrop(s, pile, i, f));
    if (f) return f;
  }
  const ok = T.filter(t => canDrop(s, pile, i, t));
  const full = ok.find(t => s.piles[t].length);
  if (full) return full;
  if (pile[0] === 't' && i === p.length - 1) {
    const cell = C.find(c => canDrop(s, pile, i, c));
    if (cell) return cell;
  }
  // a whole column gains nothing from moving to another empty one
  return ok.length && !(pile[0] === 't' && i === 0) ? ok[0] : null;
}

export const stock = () => false;
export const won = s => F.every(f => s.piles[f].length === 13);

// Whether the card under cards [i..] of a column already takes them
const sitsWell = (p, i) => i > 0 && altBelow(p[i], p[i - 1]);

// The column to dig in when nothing else is left to do: where the next card a
// foundation wants lies nearest the top, or else the shortest. A column in
// order from the bottom up has nothing under it to dig for.
function digColumn(s) {
  const room = empties(s, C);
  let best = null, most = 0;
  for (const pile of T) {
    const p = s.piles[pile];
    const j = p.findLastIndex(c => F.some(f => fitsFoundation(s, f, c)));
    if (j < 0 && altRun(p, 0)) continue;
    const depth = j < 0 ? p.length : p.length - 1 - j;
    const score = depth <= room ? 1 / (1 + depth) : 0.01 / p.length;
    if (score > most) { most = score; best = pile; }
  }
  return best;
}

// ahead: hint() asking itself whether a move would let another card move
export function hint(s, ahead = false) {
  const dig = digColumn(s);
  let best = null;
  const offer = (pile, i, to, score) => {
    if (best && score <= best.score) return;
    // A card from a cell, or cards alone in their column, put on the column to
    // dig in would be dug up again by the next hint, and so on round and round.
    // They only go there when that lets another card move.
    if (to === dig && (pile[0] === 'c' || i === 0)) {
      if (ahead) return;
      const t = scratch(s);
      drop(t, pile, i, to);
      if (!hint(t, true)) return;
    }
    best = { pile, i, to, score };
  };
  const tops = [...C, ...T].filter(id => s.piles[id].length);
  for (const pile of tops) {
    const i = s.piles[pile].length - 1;
    const f = F.find(f => canDrop(s, pile, i, f));
    if (f) offer(pile, i, f, 10 - rankOf(s.piles[pile][i]) / 20);
  }
  for (const pile of T) {
    const p = s.piles[pile];
    for (let i = 0; i < p.length; i++) {
      if (sitsWell(p, i) || !canLift(s, pile, i)) continue;
      for (const to of T) {
        if (!canDrop(s, pile, i, to)) continue;
        // into an empty column only when it uncovers something
        if (!s.piles[to].length) { if (i > 0) offer(pile, i, to, 2 + (p.length - i) / 20); }
        else offer(pile, i, to, (i === 0 ? 6 : 5) + (p.length - i) / 20);
      }
    }
    // a top card into a free cell, when the card under it can then go somewhere
    if (p.length > 1) {
      const i = p.length - 1, under = p[i - 1];
      const cell = C.find(c => !s.piles[c].length);
      const opens = F.some(f => fitsFoundation(s, f, under))
        || T.some(t => t !== pile && s.piles[t].length && altBelow(under, top(s, t)));
      if (cell && opens && !sitsWell(p, i)) offer(pile, i, cell, 3);
    }
  }
  for (const pile of C) {
    if (!s.piles[pile].length) continue;
    for (const to of T) {
      const empty = !s.piles[to].length;
      if (canDrop(s, pile, 0, to) && !(ahead && empty)) offer(pile, 0, to, empty ? 1 : 4);
    }
  }
  if (best) return { pile: best.pile, i: best.i, to: best.to };
  // Otherwise dig: a top card into a free cell. Any free cell is a move to
  // make, so "no moves" only comes once the cells are full.
  const cell = C.find(c => !s.piles[c].length);
  return cell && dig && !ahead ? { pile: dig, i: s.piles[dig].length - 1, to: cell } : null;
}

export function safe(s) {
  for (const pile of [...C, ...T]) {
    const c = top(s, pile);
    if (c < 0 || !safeUp(s, F, c)) continue;
    const f = F.find(f => fitsFoundation(s, f, c));
    if (f) return { pile, i: s.piles[pile].length - 1, to: f };
  }
  return null;
}

// The end game plays itself once every column runs down in rank: then the
// lowest card left is always on top of something
export const ready = s => T.every(t => s.piles[t].every((c, j, p) => !j || rankOf(c) <= rankOf(p[j - 1])));

export function finish(s) {
  let best = null;
  for (const pile of [...C, ...T]) {
    const c = top(s, pile);
    if (c < 0) continue;
    const f = F.find(f => fitsFoundation(s, f, c));
    if (f && (!best || rankOf(c) < best.rank)) best = { pile, i: s.piles[pile].length - 1, to: f, rank: rankOf(c) };
  }
  return best && { pile: best.pile, i: best.i, to: best.to };
}

export { C as cells, F as foundations, T as tableau };
