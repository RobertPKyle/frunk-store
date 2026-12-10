// Pyramid: 28 cards in seven rows, each row overlapping the one above. Pairs of
// uncovered cards adding up to 13 come off (jack 11, queen 12), and a king
// comes off alone. The stock turns one card at a time onto the waste, whose
// top card pairs too; it can be gone through three times.
//
// Each place in the pyramid is a pile of its own, p0 at the top to p27 at the
// bottom right, holding its card or nothing.
import { deck, rng, shuffle } from '../_shared/cards.js';
import { fresh, top, rankOf } from './core.js';

export const name = 'Pyramid';
export const PASSES = 3;
export const at = (row, col) => row * (row + 1) / 2 + col;
export const P = Array.from({ length: 28 }, (_, i) => `p${i}`);
export const ROW = [], COL = [];
for (let r = 0; r < 7; r++) for (let c = 0; c <= r; c++) { ROW.push(r); COL.push(c); }

export function deal(opt, seed) {
  const cards = shuffle(deck(), rng(seed));
  const piles = { stock: cards.slice(28), waste: [], done: [] };
  P.forEach((p, i) => { piles[p] = [cards[i]]; });
  return fresh('pyramid', 0, seed, piles, {}, { pass: 1 });
}

const idx = pile => Number(pile.slice(1));

// A pyramid card is free when both cards over it in the next row are gone
export function free(s, pile) {
  if (!s.piles[pile]?.length) return false;
  const i = idx(pile), r = ROW[i];
  if (r === 6) return true;
  const c = COL[i];
  return !s.piles[P[at(r + 1, c)]].length && !s.piles[P[at(r + 1, c + 1)]].length;
}

export function canLift(s, pile, i) {
  if (pile === 'waste') return s.piles.waste.length > 0 && i === s.piles.waste.length - 1;
  return pile[0] === 'p' && i === 0 && free(s, pile);
}

// Dropping a card on another pairs them; a king goes onto the discards alone
export function canDrop(s, pile, i, to) {
  if (to === pile || !canLift(s, pile, i)) return false;
  const card = s.piles[pile][i];
  if (to === 'done') return rankOf(card) === 13;
  const other = top(s, to);
  if (!canLift(s, to, s.piles[to]?.length - 1)) return false;
  return rankOf(card) + rankOf(other) === 13;
}

export function drop(s, pile, i, to) {
  s.piles.done.push(s.piles[pile].pop());
  if (to !== 'done') s.piles.done.push(s.piles[to].pop());
  return {};
}

// The free cards a card could pair with
export function partners(s, pile) {
  return [...P, 'waste'].filter(to => canDrop(s, pile, s.piles[pile].length - 1, to));
}

export function tapTarget(s, pile, i) {
  if (!canLift(s, pile, i)) return null;
  if (rankOf(s.piles[pile][i]) === 13) return 'done';
  const list = partners(s, pile);
  return list.length === 1 ? list[0] : list.length ? list : null;
}

export function stock(s) {
  const { stock, waste } = s.piles;
  if (stock.length) { waste.push(stock.pop()); return true; }
  if (!waste.length || s.k.pass >= PASSES) return false;
  s.piles.stock = waste.reverse();
  s.piles.waste = [];
  s.k.pass++;
  return true;
}

export const won = s => P.every(p => !s.piles[p].length);

// Every pair to be had now: kings first, then pairs within the pyramid, then
// with the waste
function pairs(s) {
  const list = [];
  const open = [...P.filter(p => free(s, p)), ...(s.piles.waste.length ? ['waste'] : [])];
  for (const a of open) {
    const ca = top(s, a);
    if (rankOf(ca) === 13) { list.push({ pile: a, i: s.piles[a].length - 1, to: 'done', score: a === 'waste' ? 2 : 4 }); continue; }
    for (const b of open) {
      if (b <= a && b !== 'waste' && a !== 'waste') continue;
      if (a === b || rankOf(ca) + rankOf(top(s, b)) !== 13) continue;
      // the pyramid card is the one picked up, so it slides to the other
      const [from, to] = a === 'waste' ? [b, a] : [a, b];
      list.push({ pile: from, i: 0, to, score: to === 'waste' ? 2 : 3 });
    }
  }
  return list.sort((x, y) => y.score - x.score);
}

export function hint(s) {
  const list = pairs(s);
  if (list.length) return { pile: list[0].pile, i: list[0].i, to: list[0].to };
  if (s.piles.stock.length || (s.piles.waste.length && s.k.pass < PASSES)) return { stock: true };
  return null;
}

export const safe = () => null;

// The end game: what's left of the pyramid comes off pair by pair
export function finish(s) {
  const pyramid = pairs(s).find(m => m.pile[0] === 'p' && m.to !== 'waste');
  return pyramid ? { pile: pyramid.pile, i: pyramid.i, to: pyramid.to } : null;
}
