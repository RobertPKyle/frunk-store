// The cribbage bot. It sees what a person in its seat would: its own six
// cards (so its own two in the crib), the starter once it's cut, the cards
// pegged so far and the Go calls. Never the other hand or the rest of the crib.
//
// Easy throws one of a few likely-looking pairs and pegs at random, taking
// an obvious 15 or 31. Normal throws the two that leave the best hand on
// average over every starter, and pegs for points while avoiding counts the
// other side can score on. Hard adds what the two cards are worth in the crib
// (its own or the other's) and pegs by playing the rest of the hand out
// against many hands the other side could hold.
import { rankOf, fullDeck, bestBySampling } from './tricks.js';
import { valueOf, legalPlays, handPoints, pegPoints } from './cribbage.js';

export function chooseMove(s, seat, level, rand = Math.random) {
  if (s.phase === 'crib') return { type: 'crib', cards: chooseThrow(s, seat, level, rand) };
  if (s.phase !== 'peg') return null;
  const legal = legalPlays(s, seat);
  if (!legal.length) return { type: 'go' };
  return { type: 'play', card: choosePeg(s, seat, level, rand, legal) };
}

// Cards this seat can't see: the other hand, the rest of the crib and the stock
function unseenFor(s, seat) {
  const known = new Set([...s.hands[seat], ...s.kept[seat], ...s.thrown[seat]]);
  if (s.cut !== null) known.add(s.cut);
  for (const p of s.seen) known.add(p.card);
  return fullDeck().filter(c => !known.has(c));
}

// ---------- the crib ----------

// Average crib worth of two thrown cards by rank (ace low), with the other
// two thrown by a player keeping its best hand and any starter. Worked out by
// play-outs: the scratch tool crib-table.mjs, 12000 deals a pair.
const CRIB_WORTH = [
  5.12, 4.20, 4.37, 5.23, 5.62, 3.99, 3.86, 4.03, 3.64, 3.51, 3.87, 3.54, 3.44,
  5.61, 6.69, 4.61, 5.67, 4.11, 4.22, 4.01, 3.89, 3.74, 4.04, 3.69, 3.64,
  5.88, 5.09, 6.16, 3.88, 4.09, 4.19, 3.84, 3.84, 4.17, 3.89, 3.79,
  5.58, 6.59, 4.13, 3.92, 4.13, 3.88, 3.74, 4.14, 3.74, 3.66,
  8.99, 6.79, 6.39, 5.79, 5.73, 6.77, 7.20, 6.78, 6.63,
  5.95, 5.45, 5.24, 5.13, 3.54, 3.72, 3.44, 3.34,
  6.22, 6.60, 4.64, 3.58, 3.83, 3.54, 3.44,
  5.78, 5.11, 4.18, 3.79, 3.53, 3.42,
  5.38, 4.47, 4.24, 3.29, 3.29,
  4.94, 4.76, 3.73, 3.08,
  5.62, 4.93, 4.15,
  4.77, 3.61,
  4.49,
];
const cribWorth = (a, b) => {
  const lo = Math.min(rankOf(a), rankOf(b)), hi = Math.max(rankOf(a), rankOf(b));
  // the table runs 1-1, 1-2 .. 1-13, 2-2 .. 13-13
  return CRIB_WORTH[(lo - 1) * 13 - ((lo - 1) * (lo - 2)) / 2 + (hi - lo)];
};

function throws(hand) {
  const out = [];
  for (let i = 0; i < hand.length; i++) {
    for (let j = i + 1; j < hand.length; j++) {
      out.push({ toss: [hand[i], hand[j]], kept: hand.filter((_, k) => k !== i && k !== j), v: 0 });
    }
  }
  return out;
}

function chooseThrow(s, seat, level, rand) {
  const hand = s.hands[seat];
  const options = throws(hand);
  if (level === 0) {
    // What the four show without a starter, then any of the best few
    for (const o of options) o.v = handPoints(o.kept) + rand();
    options.sort((a, b) => b.v - a.v);
    return options[Math.floor(rand() * 4)].toss;
  }
  const starters = fullDeck().filter(c => !hand.includes(c));
  const mine = s.dealer === seat ? 1 : -1;
  let best = options[0];
  for (const o of options) {
    let sum = 0;
    for (const st of starters) sum += handPoints(o.kept, st);
    o.v = sum / starters.length + rand() * 1e-6;
    if (level >= 2) o.v += mine * cribWorth(o.toss[0], o.toss[1]);
    if (o.v > best.v) best = o;
  }
  return best.toss;
}

// ---------- pegging ----------

function choosePeg(s, seat, level, rand, legal) {
  // Suits never matter while pegging, so one card of each rank will do
  const moves = [];
  for (const c of legal) if (!moves.some(m => rankOf(m) === rankOf(c))) moves.push(c);
  if (moves.length === 1) return moves[0];
  if (level === 0) {
    const sure = moves.filter(c => s.peg.count + valueOf(c) === 15 || s.peg.count + valueOf(c) === 31);
    return sure.length ? sure[0] : moves[Math.floor(rand() * moves.length)];
  }
  if (level === 1) return greedyPeg(s, seat, moves, rand);
  return searchPeg(s, seat, moves, rand);
}

// Points now, less a rough price for counts the other side can score on:
// 5 and 21 (any ten-card makes 15 or 31), other counts a single card makes
// 15 or 31 from, and a rank it may still hold to pair. High cards go first
// when nothing else separates them, keeping low ones to slip in near 31.
function greedyPeg(s, seat, moves, rand) {
  const pile = s.peg.pile.map(p => rankOf(p.card));
  const unseen = unseenFor(s, seat);
  let best = moves[0], bestV = -Infinity;
  for (const c of moves) {
    const count = s.peg.count + valueOf(c);
    pile.push(rankOf(c));
    let v = pegPoints(pile, pile.length, count);
    pile.pop();
    if (count === 5 || count === 21) v -= 1;
    else if ((count > 5 && count < 15) || (count > 21 && count < 31)) v -= 0.4;
    if (unseen.some(u => rankOf(u) === rankOf(c))) v -= 0.3;
    v += valueOf(c) * 0.01 + rand() * 0.001;
    if (v > bestV) { bestV = v; best = c; }
  }
  return best;
}

// Hard: for each hand the other side might hold (drawn from the cards this
// seat can't see, and only ones above what its Go calls ruled out), play the
// rest of the hand out with both sides at their best and score the pegging
// difference, a win outright counting far above any points.
const SAMPLES = 48;
function searchPeg(s, seat, moves, rand) {
  const opp = 1 - seat, n = s.hands[opp].length;
  let pool = unseenFor(s, seat).filter(c => valueOf(c) >= s.peg.minValue[opp]);
  if (pool.length < n) pool = unseenFor(s, seat);
  const ctx = {
    mine: s.hands[seat].map(rankOf),
    pile: s.peg.pile.map(p => rankOf(p.card)),
    count: s.peg.count,
    go: (s.peg.go[seat] ? 1 : 0) | (s.peg.go[opp] ? 2 : 0),
    need: [121 - s.scores[seat], 121 - s.scores[opp]],
  };
  const deal = () => {
    const p = pool.slice(), out = [];
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(rand() * (p.length - i));
      [p[i], p[j]] = [p[j], p[i]];
      out.push(rankOf(p[i]));
    }
    return out;
  };
  return bestBySampling(moves, {
    samples: n ? SAMPLES : 1, ms: 35, deal,
    value: (theirs, card) => playOut(ctx, theirs, rankOf(card)),
  }) ?? moves[0];
}

// ---------- the search ----------

// Pegging on ranks alone, seat 0 the bot and 1 the other side, in shared
// arrays so a search allocates nothing. Mirrors the rules in cribbage.js.
const VAL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 10, 10];
const H = [new Int8Array(8), new Int8Array(8)];
const HN = [0, 0];
const PILE = new Int8Array(16);
const NEED = [0, 0];
const WIN = 1000;

function playOut(ctx, theirs, rank) {
  HN[0] = 0;
  for (const r of ctx.mine) H[0][HN[0]++] = r;
  HN[1] = 0;
  for (const r of theirs) H[1][HN[1]++] = r;
  const at = H[0].indexOf(rank);
  H[0][at] = H[0][HN[0] - 1];
  HN[0]--;
  ctx.pile.forEach((r, i) => { PILE[i] = r; });
  PILE[ctx.pile.length] = rank;
  NEED[0] = ctx.need[0];
  NEED[1] = ctx.need[1];
  return afterPlay(0, ctx.count + VAL[rank], ctx.pile.length + 1, ctx.go, 0, 0, -Infinity, Infinity);
}

function canPlay(p, count) {
  const h = H[p];
  for (let i = 0; i < HN[p]; i++) if (count + VAL[h[i]] <= 31) return true;
  return false;
}

// Seat p has just played the top card of the pile, making `count`
function afterPlay(p, count, plen, go, a0, a1, alpha, beta) {
  let pts = pegPoints(PILE, plen, count);
  const o = 1 - p, out = !HN[0] && !HN[1];
  let next = -1;
  if (count !== 31) {
    if (out) pts++;
    else if (!(go & (1 << o)) && HN[o]) next = o;
    else if (canPlay(p, count)) next = p;
    else pts++;   // the go
  }
  if (p === 0) { a0 += pts; if (a0 >= NEED[0]) return WIN; }
  else { a1 += pts; if (a1 >= NEED[1]) return -WIN; }
  if (out) return a0 - a1;
  if (next < 0) return turn(HN[o] ? o : p, 0, 0, 0, a0, a1, alpha, beta);
  return turn(next, count, plen, go, a0, a1, alpha, beta);
}

// Seat p, holding at least one card, is to play or say Go
function turn(p, count, plen, go, a0, a1, alpha, beta) {
  const h = H[p], n = HN[p];
  let tried = 0, best = p === 0 ? -Infinity : Infinity;
  for (let i = 0; i < n; i++) {
    const r = h[i];
    if (count + VAL[r] > 31 || (tried >> r) & 1) continue;
    tried |= 1 << r;
    h[i] = h[n - 1];
    HN[p] = n - 1;
    PILE[plen] = r;
    const v = afterPlay(p, count + VAL[r], plen + 1, go, a0, a1, alpha, beta);
    HN[p] = n;
    h[n - 1] = h[i];
    h[i] = r;
    if (p === 0) { if (v > best) best = v; if (best > alpha) alpha = best; }
    else { if (v < best) best = v; if (best < beta) beta = best; }
    if (alpha >= beta) break;
  }
  if (tried) return best;
  const o = 1 - p;
  if (canPlay(o, count)) return turn(o, count, plen, go | (1 << p), a0, a1, alpha, beta);
  // o played last and takes the go; p, which still has cards, leads
  if (o === 0) { a0++; if (a0 >= NEED[0]) return WIN; }
  else { a1++; if (a1 >= NEED[1]) return -WIN; }
  return turn(p, 0, 0, 0, a0, a1, alpha, beta);
}
