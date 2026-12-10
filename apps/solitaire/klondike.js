// Klondike: seven columns built down in alternating colors, four foundations
// built up by suit, and a stock turned one or three cards at a time, as often
// as the player likes.
import { deck, rng, shuffle } from '../_shared/cards.js';
import { fresh, top, shift, turnUp, rankOf, fitsFoundation, altBelow, altRun, safeUp } from './core.js';

export const name = 'Klondike';
const F = ['f0', 'f1', 'f2', 'f3'];
const T = ['t0', 't1', 't2', 't3', 't4', 't5', 't6'];
const isF = p => p[0] === 'f';
const isT = p => p[0] === 't';

export function deal(opt, seed) {
  const cards = shuffle(deck(), rng(seed));
  const piles = { stock: [], waste: [], f0: [], f1: [], f2: [], f3: [] };
  const down = {};
  let n = 0;
  T.forEach((t, c) => {
    piles[t] = cards.slice(n, n + c + 1);
    down[t] = c;
    n += c + 1;
  });
  piles.stock = cards.slice(n);
  return fresh('klondike', opt === 3 ? 3 : 1, seed, piles, down, { pass: 0, fan: 0 });
}

export function canLift(s, pile, i) {
  const p = s.piles[pile];
  if (!p || i < 0 || i >= p.length) return false;
  if (pile === 'waste' || isF(pile)) return i === p.length - 1;
  return isT(pile) && i >= s.down[pile] && altRun(p, i);
}

export function canDrop(s, pile, i, to) {
  if (to === pile || !canLift(s, pile, i)) return false;
  const p = s.piles[pile], card = p[i];
  if (isF(to)) return i === p.length - 1 && !isF(pile) && fitsFoundation(s, to, card);
  if (!isT(to)) return false;
  const t = top(s, to);
  return t < 0 ? rankOf(card) === 13 : altBelow(card, t);
}

export function drop(s, pile, i, to) {
  shift(s, pile, i, to);
  // the fan of turned cards on the waste closes up as they're played
  if (pile === 'waste') s.k.fan = Math.max(0, (s.k.fan || 0) - 1);
  return { turned: isT(pile) ? turnUp(s, pile) : -1 };
}

// Where a tap sends a card: up to a foundation first, then onto a column
// (a column with cards before an empty one), never somewhere pointless
export function tapTarget(s, pile, i) {
  if (!canLift(s, pile, i)) return null;
  const p = s.piles[pile];
  if (i === p.length - 1 && !isF(pile)) {
    const f = F.find(f => canDrop(s, pile, i, f));
    if (f) return f;
  }
  const others = T.filter(t => t !== pile && canDrop(s, pile, i, t));
  const full = others.find(t => s.piles[t].length);
  if (full) return full;
  // a king already at the bottom of a column gains nothing from an empty one
  const bare = isT(pile) && i === 0;
  return !bare && others.length ? others[0] : null;
}

export function stock(s) {
  const { stock, waste } = s.piles;
  if (stock.length) {
    const n = Math.min(s.opt, stock.length);
    for (let k = n; k > 0; k--) waste.push(stock.pop());
    s.k.fan = n;
    return true;
  }
  if (!waste.length) return false;
  s.piles.stock = waste.reverse();
  s.piles.waste = [];
  s.k.pass++;
  s.k.fan = 0;
  return true;
}

export const won = s => F.every(f => s.piles[f].length === 13);

// The cards the stock can still bring to the top of the waste, without any
// being played: all of them when turning one at a time, only some when
// turning three
function reachable(s) {
  const { stock, waste } = s.piles;
  if (s.opt === 1) return [...stock, ...waste];
  let st = stock.slice(), w = waste.slice();
  const seen = new Set();
  for (let n = 0; n < 2 * (st.length + w.length) + 4; n++) {
    if (st.length) {
      for (let k = Math.min(3, st.length); k > 0; k--) w.push(st.pop());
      seen.add(w[w.length - 1]);
    } else if (w.length) { st = w.reverse(); w = []; }
    else break;
  }
  return [...seen];
}

// Whether a card from the stock would have somewhere to go
function placeable(s, card) {
  if (F.some(f => fitsFoundation(s, f, card))) return true;
  return T.some(t => {
    const c = top(s, t);
    return c < 0 ? rankOf(card) === 13 : altBelow(card, c);
  });
}

export function hint(s) {
  const moves = [];
  const add = (pile, i, to, score) => moves.push({ pile, i, to, score });
  const sources = ['waste', ...T];
  // up to a foundation
  for (const pile of sources) {
    const p = s.piles[pile];
    if (p.length && canLift(s, pile, p.length - 1)) {
      const f = F.find(f => canDrop(s, pile, p.length - 1, f));
      if (f) add(pile, p.length - 1, f, 6);
    }
  }
  const kingWaiting = rankOf(top(s, 'waste')) === 13
    || T.some(t => s.down[t] > 0 && rankOf(s.piles[t][s.down[t]]) === 13);
  for (const pile of T) {
    const p = s.piles[pile], d = s.down[pile];
    for (let i = d; i < p.length; i++) {
      for (const to of T) {
        if (!canDrop(s, pile, i, to)) continue;
        const empty = !s.piles[to].length;
        if (i === d && d > 0) add(pile, i, to, empty ? 4 : 5);           // turns a card over
        else if (i === 0 && !empty && kingWaiting) add(pile, i, to, 2);   // frees a column for a king
        else if (i > d && !empty && F.some(f => fitsFoundation(s, f, p[i - 1]))) add(pile, i, to, 3); // uncovers a card for a foundation
      }
    }
  }
  const w = s.piles.waste;
  if (w.length) for (const to of T) if (canDrop(s, 'waste', w.length - 1, to)) add('waste', w.length - 1, to, s.piles[to].length ? 3.5 : 3.2);
  if (moves.length) {
    moves.sort((a, b) => b.score - a.score);
    const { pile, i, to } = moves[0];
    return { pile, i, to };
  }
  if (reachable(s).some(c => placeable(s, c))) return { stock: true };
  return null;
}

export function safe(s) {
  for (const pile of ['waste', ...T]) {
    const c = top(s, pile);
    if (c < 0 || !safeUp(s, F, c)) continue;
    const f = F.find(f => fitsFoundation(s, f, c));
    if (f) return { pile, i: s.piles[pile].length - 1, to: f };
  }
  return null;
}

// The end game plays itself once every column card is face up: cards go up
// lowest first, and the stock turns when nothing else can move
export const ready = s => T.every(t => s.down[t] === 0);

export function finish(s) {
  let best = null;
  for (const pile of ['waste', ...T]) {
    const c = top(s, pile);
    if (c < 0) continue;
    const f = F.find(f => fitsFoundation(s, f, c));
    if (f && (!best || rankOf(c) < best.rank)) best = { pile, i: s.piles[pile].length - 1, to: f, rank: rankOf(c) };
  }
  if (best) return { pile: best.pile, i: best.i, to: best.to };
  if (s.piles.stock.length || s.piles.waste.length) return { stock: true };
  return null;
}

export { F as foundations, T as tableau };
