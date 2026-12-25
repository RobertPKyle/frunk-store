// Spider: two decks in ten columns. Cards build down in any suit, but only a
// run of one suit moves together, and a full run of one suit from king to
// ace leaves the table. The stock deals one card onto every column.
//
// One suit plays eight sets of spades, two suits four each of spades and
// hearts. Every card keeps its own number all the same: 52 * copy + face,
// so its face is still n % 52 as in cards.js.
import { rng, shuffle } from '../_shared/cards.js';
import { fresh, top, shift, turnUp, scratch, rankOf, suitOf } from './core.js';

export const name = 'Spider';
const T = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'];

export function cardsFor(suits) {
  const each = suits === 1 ? 1 : suits === 2 ? 2 : 4;
  const cards = [];
  for (let copy = 0; copy < 8 / each; copy++) {
    for (let face = 0; face < 13 * each; face++) cards.push(copy * 52 + face);
  }
  return cards;
}

export function deal(opt, seed) {
  const suits = opt === 1 || opt === 2 ? opt : 4;
  const cards = shuffle(cardsFor(suits), rng(seed));
  const piles = { stock: [], done: [] };
  const down = {};
  let n = 0;
  T.forEach((t, c) => {
    const size = c < 4 ? 6 : 5;
    piles[t] = cards.slice(n, n + size);
    down[t] = size - 1;
    n += size;
  });
  piles.stock = cards.slice(n);
  return fresh('spider', suits, seed, piles, down, {});
}

// One suit, each card one below the last
const follows = (upper, lower) => suitOf(upper) === suitOf(lower) && rankOf(upper) === rankOf(lower) - 1;

function suitedRun(cards, i) {
  for (let j = i + 1; j < cards.length; j++) if (!follows(cards[j], cards[j - 1])) return false;
  return true;
}

// Where the suited run at the top of a pile starts
export function runStart(s, pile) {
  const p = s.piles[pile];
  let i = p.length - 1;
  while (i > s.down[pile] && follows(p[i], p[i - 1])) i--;
  return i;
}

export function canLift(s, pile, i) {
  const p = s.piles[pile];
  return !!p && pile[0] === 't' && i >= s.down[pile] && i < p.length && suitedRun(p, i);
}

export function canDrop(s, pile, i, to) {
  if (to === pile || to[0] !== 't' || !canLift(s, pile, i)) return false;
  const t = top(s, to);
  return t < 0 || rankOf(t) === rankOf(s.piles[pile][i]) + 1;
}

// A pile topped by king-to-ace of one suit gives it up to the finished runs
function clearRun(s, pile) {
  const p = s.piles[pile];
  if (p.length < 13 || p.length - 13 < s.down[pile]) return false;
  const i = p.length - 13;
  if (rankOf(p[i]) !== 13 || !suitedRun(p, i)) return false;
  s.piles.done.push(...p.splice(i).reverse());   // the king on top
  return true;
}

export function drop(s, pile, i, to) {
  shift(s, pile, i, to);
  const turned = [turnUp(s, pile)];
  const cleared = clearRun(s, to);
  if (cleared) turned.push(turnUp(s, to));
  return { turned: turned.filter(c => c >= 0), cleared };
}

// Onto the same suit first, then any card one higher, then an empty column
export function tapTarget(s, pile, i) {
  if (!canLift(s, pile, i)) return null;
  const card = s.piles[pile][i];
  const ok = T.filter(t => canDrop(s, pile, i, t));
  const suited = ok.find(t => s.piles[t].length && suitOf(top(s, t)) === suitOf(card));
  if (suited) return suited;
  const any = ok.find(t => s.piles[t].length);
  if (any) return any;
  return i > 0 && ok.length ? ok[0] : null;
}

// Whether the stock may deal: Spider wants every column filled first
export const canDeal = s => s.piles.stock.length > 0 && T.every(t => s.piles[t].length > 0);

export function stock(s) {
  if (!canDeal(s)) return false;
  for (const t of T) s.piles[t].push(s.piles.stock.pop());
  const cleared = T.filter(t => clearRun(s, t));
  for (const t of cleared) turnUp(s, t);
  return { cleared: cleared.length > 0 };
}

export const won = s => s.piles.done.length === 104;

// Whether the run at the top of a column lies on a card it doesn't follow, or
// on one still face down
function loose(s, pile) {
  const p = s.piles[pile], i = runStart(s, pile);
  return i > 0 && (i === s.down[pile] || rankOf(p[i - 1]) !== rankOf(p[i]) + 1);
}

// Whether emptying a column by this move leads on: it finishes a run, or a
// loose one can go into the empty column. If not, and cards wait in the stock,
// the next hint would only take the move back to fill the column for the deal.
function leadsOn(s, pile, to) {
  if (!s.piles.stock.length) return true;
  const t = scratch(s);
  return drop(t, pile, 0, to).cleared || T.some(id => loose(t, id));
}

// A move worth making, scored: building on its own suit, turning a card over,
// emptying a column. Shuffling a run between two equal places is never offered.
export function hint(s) {
  let best = null;
  const offer = (pile, i, to, score) => {
    if (!best || score > best.score) best = { pile, i, to, score };
  };
  for (const pile of T) {
    const p = s.piles[pile], d = s.down[pile];
    if (!p.length) continue;
    const start = runStart(s, pile);
    for (let i = start; i < p.length; i++) {
      const card = p[i], below = i > d ? p[i - 1] : -1;
      const sitsWell = below >= 0 && rankOf(below) === rankOf(card) + 1;
      const sitsSuited = sitsWell && suitOf(below) === suitOf(card);
      for (const to of T) {
        if (!canDrop(s, pile, i, to)) continue;
        const t = top(s, to);
        const length = (p.length - i) / 20;
        if (t < 0) {
          // an empty column is precious: only to turn a card over
          if (i === d && d > 0) offer(pile, i, to, 1 + length);
          continue;
        }
        if (i === 0 && !leadsOn(s, pile, to)) continue;
        const suited = suitOf(t) === suitOf(card);
        if (suited && !sitsSuited) offer(pile, i, to, 4 + (i === d ? 1 : 0) + length);
        else if (!sitsWell && i === start) offer(pile, i, to, (i === d && d > 0) || i === 0 ? 3 + length : 2 + length);
      }
    }
  }
  if (best) return { pile: best.pile, i: best.i, to: best.to };
  if (canDeal(s)) return { stock: true };
  // the stock waits for an empty column to be filled: with a loose run if there
  // is one, and by taking a run of one suit apart only if there is nothing else
  if (s.piles.stock.length) {
    const cost = t => (loose(s, t) ? 0 : runStart(s, t) > 0 ? 1 : 2);
    const from = T.filter(t => s.piles[t].length > 1).sort((a, b) => cost(a) - cost(b))[0];
    if (from) return { pile: from, i: runStart(s, from) || s.piles[from].length - 1, to: T.find(t => !s.piles[t].length) };
  }
  return null;
}

export const safe = () => null;

// The end game: every card face up, the stock dealt, each suited run going
// onto the card of its suit one above
export const ready = s => !s.piles.stock.length && T.every(t => s.down[t] === 0);

export function finish(s) {
  for (const pile of T) {
    if (!s.piles[pile].length) continue;
    const i = runStart(s, pile);
    const card = s.piles[pile][i];
    for (const to of T) {
      const t = top(s, to);
      if (to !== pile && t >= 0 && suitOf(t) === suitOf(card) && rankOf(t) === rankOf(card) + 1) return { pile, i, to };
    }
  }
  return null;
}

export { T as tableau };
