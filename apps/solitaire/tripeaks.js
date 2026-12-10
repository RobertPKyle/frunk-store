// TriPeaks: three peaks of 28 cards, cleared onto the waste one card at a time.
// An uncovered card goes up when it is one higher or one lower than the waste
// card, in any suit. As in Windows TriPeaks, kings and aces count as next to
// each other (Q-K-A-2 is a run). The stock turns one card at a time, once.
//
// Places t0-t2 are the peak tops, t3-t8 the next row, t9-t17 the row of
// nine, t18-t27 the bottom row of ten, which starts face up.
import { deck, rng, shuffle } from '../_shared/cards.js';
import { fresh, top, rankOf } from './core.js';

export const name = 'TriPeaks';
export const T = Array.from({ length: 28 }, (_, i) => `t${i}`);

// The two places that cover each place, for the top three rows
export const COVER = [];
for (let p = 0; p < 3; p++) COVER[p] = [3 + 2 * p, 4 + 2 * p];
for (let j = 0; j < 6; j++) {
  const peak = Math.floor(j / 2), q = j % 2;
  COVER[3 + j] = [9 + 3 * peak + q, 10 + 3 * peak + q];
}
for (let k = 0; k < 9; k++) COVER[9 + k] = [18 + k, 19 + k];
for (let k = 18; k < 28; k++) COVER[k] = [];

export function deal(opt, seed) {
  const cards = shuffle(deck(), rng(seed));
  const piles = { stock: cards.slice(29), waste: [cards[28]] };
  T.forEach((t, i) => { piles[t] = [cards[i]]; });
  return fresh('tripeaks', 0, seed, piles, {}, {});
}

const idx = pile => Number(pile.slice(1));

export function free(s, pile) {
  return s.piles[pile]?.length > 0 && COVER[idx(pile)].every(c => !s.piles[T[c]].length);
}

// One apart, with king and ace next to each other
export const nextTo = (a, b) => {
  const d = Math.abs(rankOf(a) - rankOf(b));
  return d === 1 || d === 12;
};

export const canLift = (s, pile, i) => pile[0] === 't' && i === 0 && free(s, pile);

export function canDrop(s, pile, i, to) {
  return to === 'waste' && canLift(s, pile, i) && nextTo(s.piles[pile][0], top(s, 'waste'));
}

export function drop(s, pile, i, to) {
  s.piles.waste.push(s.piles[pile].pop());
  return {};
}

export const tapTarget = (s, pile, i) => (canDrop(s, pile, i, 'waste') ? 'waste' : null);

export function stock(s) {
  if (!s.piles.stock.length) return false;
  s.piles.waste.push(s.piles.stock.pop());
  return true;
}

export const won = s => T.every(t => !s.piles[t].length);

const playable = s => T.filter(t => free(s, t) && nextTo(s.piles[t][0], top(s, 'waste')));

// The longest run of plays from here without the stock, looked for depth
// first with a cap so a hint stays quick on a slow car computer
function longest(s, budget) {
  let best = 0;
  const walk = depth => {
    if (budget.n-- <= 0) return;
    best = Math.max(best, depth);
    for (const t of playable(s)) {
      const card = s.piles[t].pop();
      s.piles.waste.push(card);
      walk(depth + 1);
      s.piles.waste.pop();
      s.piles[t].push(card);
    }
  };
  walk(0);
  return best;
}

// The play that leads to the longest run, as far as a quick look can tell
export function hint(s) {
  const list = playable(s);
  if (!list.length) return s.piles.stock.length ? { stock: true } : null;
  let pick = list[0], most = -1;
  for (const t of list) {
    const card = s.piles[t].pop();
    s.piles.waste.push(card);
    const run = longest(s, { n: 2000 / list.length });
    s.piles.waste.pop();
    s.piles[t].push(card);
    if (run > most) { most = run; pick = t; }
  }
  return { pile: pick, i: 0, to: 'waste' };
}

export const safe = () => null;

// The end game: the cards left play one after another without the stock.
// Looked for depth first, as the order matters; only near the end, as the
// search is small then.
export const ready = s => T.filter(t => s.piles[t].length).length <= 14;

export function solve(s, budget = { n: 3000 }) {
  if (won(s)) return [];
  if (budget.n-- <= 0) return null;
  for (const t of playable(s)) {
    const card = s.piles[t].pop();
    s.piles.waste.push(card);
    const rest = solve(s, budget);
    s.piles.waste.pop();
    s.piles[t].push(card);
    if (rest) return [{ pile: t, i: 0, to: 'waste' }, ...rest];
  }
  return null;
}

export function finish(s) {
  const moves = solve(s);
  return moves?.[0] ?? null;
}
