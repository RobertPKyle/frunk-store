// What the five games share: the shape of a saved game, undo, and a few card
// checks. Nothing here touches the page, so node can test the rules
// (tools/test-solitaire.mjs).
//
// A game is one plain object, saved as JSON after every move:
//   piles  every pile by name ('stock', 'waste', 'f0', 't3' ...), each an
//          array of card numbers from the bottom up (cards.js numbering)
//   down   how many cards at the bottom of a tableau pile lie face down
//   k      the game's own small numbers, such as how often the stock was turned
//   undo   one entry per move: the piles it changed, as they were before
//
// Each game module (klondike.js and so on) gives the same few functions,
// listed at the end of this file, so the page treats all five alike.

import { rankOf, suitOf, isRed } from '../_shared/cards.js';

export { rankOf, suitOf, isRed };

export const VERSION = 1;

export function fresh(game, opt, seed, piles, down = {}, k = {}) {
  return { v: VERSION, game, opt, seed, piles, down, k, moves: 0, time: 0, counted: false, over: null, undo: [] };
}

// The top card of a pile, or -1 for an empty one (0 is the ace of spades)
export function top(s, pile) {
  const p = s.piles[pile];
  return p && p.length ? p[p.length - 1] : -1;
}

// Moves cards [i..] of one pile onto the top of another
export function shift(s, from, i, to) {
  const moved = s.piles[from].splice(i);
  s.piles[to].push(...moved);
  return moved;
}

// A tableau pile whose last face-up card left turns its new top card over
export function turnUp(s, pile) {
  const n = s.piles[pile].length;
  if (s.down[pile] > 0 && s.down[pile] >= n) {
    s.down[pile] = n - 1;
    return s.piles[pile][n - 1];
  }
  return -1;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Runs a change and keeps what it takes to take it back. Only the piles that
// changed are kept, so a long game's undo stays small in storage.
export function record(s, change) {
  const before = {};
  for (const id in s.piles) before[id] = s.piles[id].slice();
  const down = { ...s.down }, k = { ...s.k }, moves = s.moves;
  const result = change();
  const step = { p: {}, d: {}, k, m: moves };
  for (const id in before) if (!same(before[id], s.piles[id])) step.p[id] = before[id];
  for (const id in down) if (down[id] !== s.down[id]) step.d[id] = down[id];
  s.undo.push(step);
  return result;
}

export function undo(s) {
  const step = s.undo.pop();
  if (!step) return false;
  for (const id in step.p) s.piles[id] = step.p[id];
  Object.assign(s.down, step.d);
  s.k = step.k;
  s.moves = step.m;
  s.over = null;
  return true;
}

// A copy to try things on, without the undo list
export function scratch(s) {
  const piles = {};
  for (const id in s.piles) piles[id] = s.piles[id].slice();
  return { ...s, piles, down: { ...s.down }, k: { ...s.k }, undo: [] };
}

// One move as the games describe it: { pile, i, to } lifts cards [i..] of
// `pile` onto `to`; { stock: true } turns or deals the stock
export function apply(G, s, m) {
  return m.stock ? G.stock(s) : G.drop(s, m.pile, m.i, m.to);
}

// The moves that win from here when the game's finish() is followed with no
// thought, or null. The page offers a Finish button when this is a list.
export function finishes(G, s, limit = 1500) {
  if (G.ready && !G.ready(s)) return null;
  const t = scratch(s);
  if (G.solve) return G.solve(t);
  const moves = [];
  for (let n = 0; n < limit; n++) {
    if (G.won(t)) return moves;
    const m = G.finish(t);
    if (!m) return null;
    apply(G, t, m);
    moves.push(m);
  }
  return null;
}

// A foundation takes an ace when empty, then the next card of the same suit
export function fitsFoundation(s, pile, card) {
  const t = top(s, pile);
  return t < 0 ? rankOf(card) === 1 : suitOf(t) === suitOf(card) && rankOf(card) === rankOf(t) + 1;
}

// Red on black, one lower: the usual tableau build
export const altBelow = (upper, lower) => isRed(upper) !== isRed(lower) && rankOf(upper) === rankOf(lower) - 1;

// Whether cards [i..] of a pile run down in alternating colors
export function altRun(cards, i) {
  for (let j = i + 1; j < cards.length; j++) if (!altBelow(cards[j], cards[j - 1])) return false;
  return true;
}

// A card is safe to put on its foundation when nothing still in play could
// want to go on it: both cards of the other color one rank lower are already
// up (twos and aces are always safe)
export function safeUp(s, foundations, card) {
  const r = rankOf(card);
  if (r <= 2) return true;
  let ready = 0;
  for (const f of foundations) {
    const t = top(s, f);
    if (t >= 0 && isRed(t) !== isRed(card) && rankOf(t) >= r - 1) ready++;
  }
  return ready >= 2;
}

// Each game module exports:
//   name, deal(opt, seed)       a new game
//   canLift(s, pile, i)         may cards [i..] of this pile be picked up
//   canDrop(s, pile, i, to)     may they go on `to`
//   drop(s, pile, i, to)        do it (only after canDrop); returns what to
//                               tell the player: { turned, cleared } etc
//   tapTarget(s, pile, i)       where a tap sends them: a pile, a list of
//                               piles to choose from (Pyramid), or null
//   stock(s)                    turn the stock; false if nothing happened
//   hint(s)                     a useful move, or null when it finds none.
//                               Following the hints must never go in circles
//   safe(s)                     a card that may go up on its own, or null
//   finish(s), ready(s)         a step of the end game, see finishes();
//                               or solve(s), the whole of it
//   won(s)
