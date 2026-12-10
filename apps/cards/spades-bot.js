// The other three players. They see only what a person in that seat would:
// their own hand, the bids, the cards played and who has shown out of a suit.
//
// Easy bids roughly and plays mostly at random. Normal bids from a count of
// likely tricks and plays by the usual rules of thumb (second hand low, third
// hand high, cover a partner's Nil, duck under an opponent's Nil, stop taking
// tricks once the bid is made). Hard bids with the partner's bid and the bag
// count in mind, and picks each card by dealing out the hidden cards many
// ways (counting most the deals that fit what each seat bid) and playing
// every deal to the end with Normal's rules.
import { SPADES, suitOf, high, sampleHands, bestBySampling, trickWinner } from './tricks.js';
import { legalPlays } from './spades.js';

export function chooseMove(s, seat, level = s.cfg.level, rand = Math.random) {
  if (s.phase === 'bid') return { type: 'bid', bid: chooseBid(s, seat, level, rand) };
  if (s.phase === 'play') return { type: 'play', card: choosePlay(s, seat, level, rand) };
  return null;
}

// ---------- bidding ----------

const bySuit = hand => {
  const suits = [[], [], [], []];
  for (const c of hand) suits[suitOf(c)].push(high(c));
  for (const r of suits) r.sort((a, b) => b - a);
  return suits;
};

// Tricks a hand should take, as fitted to thousands of bot hands: spade
// honors and length, side aces and guarded kings, and short side suits that
// spades can trump.
export function handTricks(hand) {
  const suits = bySuit(hand);
  const sp = suits[SPADES], n = sp.length;
  const has = (r, v) => r.includes(v);
  let t = -0.8 + 0.52 * n + 0.38 * Math.max(0, n - 4);
  if (has(sp, 14)) t += 1.0;
  if (has(sp, 13)) t += 0.76;
  if (has(sp, 12)) t += 0.45;
  if (has(sp, 11)) t += 0.31;
  for (const suit of [1, 2, 3]) {
    const r = suits[suit], len = r.length;
    if (has(r, 14)) t += 1.0;
    if (has(r, 13)) t += has(r, 14) ? 0.66 : len >= 2 ? 0.67 : 0.17;
    if (has(r, 12) && len >= 3) t += 0.3;
    t += len === 0 ? 0.65 : len === 1 ? 0.42 : len === 2 ? 0.17 : 0;
  }
  return Math.max(0, t);
}

// How likely a hand is to take a trick it doesn't want, roughly: each high
// card without enough low cards under it to duck with adds to the risk.
export function nilRisk(hand) {
  const suits = bySuit(hand);
  const sp = suits[SPADES];
  if (sp.length > 3 || sp.some(v => v >= 12)) return 99;
  let risk = 0;
  for (const v of sp) risk += v >= 11 ? 1.2 : v >= 9 ? 0.5 : 0.1;
  for (const suit of [1, 2, 3]) {
    const r = suits[suit], len = r.length;
    r.forEach((v, i) => {
      const under = len - 1 - i;   // lower cards in the same suit to duck with
      if (v === 14) risk += 3;
      else if (v === 13) risk += under >= 3 ? 0.35 : under === 2 ? 0.7 : 1.5;
      else if (v === 12) risk += under >= 2 ? 0.15 : under === 1 ? 0.45 : 0.8;
      else if (v === 11) risk += under >= 1 ? 0.05 : 0.3;
    });
    if (len && r[len - 1] >= 9) risk += 0.4;   // nothing low at all to play under
  }
  return risk;
}

function chooseBid(s, seat, level, rand) {
  const hand = s.hands[seat];
  if (level === 0) return easyBid(hand, rand);
  const est = handTricks(hand);
  const partner = s.bids[(seat + 2) % 4];
  if (level === 1) {
    if (partner !== 0 && est < 2 && nilRisk(hand) < 1) return 0;
    // A little under the count: a set costs ten a trick bid, a bag only one
    // (and a tenth of the hundred for ten)
    return clamp(Math.round(est - 0.4), 1, 13);
  }
  return hardBid(s, seat, est);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function easyBid(hand, rand) {
  let est = 0, spades = 0;
  for (const c of hand) {
    if (high(c) === 14) est += 1;
    else if (high(c) === 13) est += 0.7;
    if (suitOf(c) === SPADES) spades++;
  }
  est += Math.max(0, spades - 3) + (rand() * 3 - 1.5);
  return clamp(Math.round(est), 1, 13);
}

// Normal's count, refined by what the table has said. Hard plays well enough
// to shed spare tricks, so it bids a shade lower still. It goes Nil more
// readily behind a partner who bid big enough to cover it, never behind a
// partner's Nil, and near ten bags it bids closer to its count, since any
// overtrick then costs the hundred.
function hardBid(s, seat, est) {
  const partner = s.bids[(seat + 2) % 4];
  const risk = nilRisk(s.hands[seat]);
  const nilOk = partner !== 0 && risk < (partner === null ? 1.2 : partner >= 4 ? 1.5 : 1.0);
  if (nilOk && est < 2.6) return 0;
  const bags = s.bags[seat % 2];
  return clamp(Math.round(est - (bags >= 8 ? BAGGED_OFF : 0.5)), 1, 13);
}
const BAGGED_OFF = 0.3;

// ---------- the play policy, on bit masks ----------
// A card here is suit and index: index 0..12 is the rank 2..ace, one bit of
// a 13-bit mask per suit. h[seat * 4 + suit] is a hand, out[suit] every card
// of the suit not yet played (in any hand).

const idxOf = c => (c % 13 + 12) % 13;
const cardAt = (suit, idx) => suit * 13 + (idx + 1) % 13;
const lowBit = m => 31 - Math.clz32(m & -m);
const highBit = m => 31 - Math.clz32(m);
const above = (m, idx) => (idx < 0 ? m : m & ~((2 << idx) - 1));   // bits above idx (idx < 0: all)
const below = (m, idx) => (idx < 0 ? 0 : m & ((1 << idx) - 1));     // bits under idx
const bits = m => { let n = 0; while (m) { m &= m - 1; n++; } return n; };
const code = (suit, idx) => (suit << 4) | idx;

function makeLight() {
  return {
    h: new Int32Array(16), out: new Int32Array(4), won: new Int32Array(4), bids: new Int32Array(4),
    broken: false, leader: 0, n: 0, led: -1, bestSeat: -1, bestSuit: -1, bestIdx: -1, left: 0,
  };
}

function copyLight(from, to) {
  to.h.set(from.h); to.out.set(from.out); to.won.set(from.won); to.bids.set(from.bids);
  to.broken = from.broken; to.leader = from.leader; to.n = from.n; to.led = from.led;
  to.bestSeat = from.bestSeat; to.bestSuit = from.bestSuit; to.bestIdx = from.bestIdx; to.left = from.left;
}

// The public part of the hand plus what `seat` holds
function lightFrom(s, seat, L = makeLight()) {
  L.h.fill(0);
  for (const c of s.hands[seat]) L.h[seat * 4 + suitOf(c)] |= 1 << idxOf(c);
  L.out.fill(8191);
  for (const { card } of s.seen) L.out[suitOf(card)] &= ~(1 << idxOf(card));
  for (let i = 0; i < 4; i++) { L.won[i] = s.won[i]; L.bids[i] = s.bids[i] ?? 1; }
  L.broken = s.broken;
  L.leader = s.leader;
  L.left = s.hands[seat].length;
  L.n = 0; L.led = -1; L.bestSeat = -1; L.bestSuit = -1; L.bestIdx = -1;
  for (const { seat: p, card } of s.trick) noteCard(L, p, suitOf(card), idxOf(card));
  return L;
}

// Records a card on the trick (the hands are updated by playCode)
function noteCard(L, p, suit, idx) {
  if (L.n === 0) { L.led = suit; L.bestSeat = p; L.bestSuit = suit; L.bestIdx = idx; }
  else {
    if (suit === L.bestSuit ? idx > L.bestIdx : suit === SPADES) { L.bestSeat = p; L.bestSuit = suit; L.bestIdx = idx; }
    if (suit === SPADES && L.led !== SPADES) L.broken = true;
  }
  L.n++;
}

function playCode(L, p, c) {
  const suit = c >> 4, idx = c & 15, bit = 1 << idx;
  L.h[p * 4 + suit] &= ~bit;
  L.out[suit] &= ~bit;
  noteCard(L, p, suit, idx);
  if (L.n === 4) {
    L.won[L.bestSeat]++;
    L.leader = L.bestSeat;
    L.n = 0; L.led = -1; L.left--;
  }
}

function playOut(L) {
  while (L.left > 0) {
    const p = (L.leader + L.n) & 3;
    playCode(L, p, pick(L, p));
  }
}

// Tricks a team still needs toward its bid (Nil bidders' tricks don't count)
function needOf(L, t) {
  const b = L.bids, w = L.won;
  return (b[t] ? b[t] - w[t] : 0) + (b[t + 2] ? b[t + 2] - w[t + 2] : 0);
}
const nilAlive = (L, seat) => L.bids[seat] === 0 && L.won[seat] === 0;

// Whether p's team wants tricks: to make its bid, or to set the other team
// when it's short enough that a set is in reach. Otherwise tricks are bags.
function wants(L, p) {
  const t = p & 1;
  if (needOf(L, t) > 0) return true;
  const opp = needOf(L, t ^ 1);
  return opp > 0 && L.left - opp < 2;
}

// The highest card of the suit held by anyone but p
const othersTop = (L, p, suit) => highBit(L.out[suit] & ~L.h[p * 4 + suit]);

function pick(L, p) {
  const nil = L.bids[p] === 0;
  if (L.n === 0) return nil ? leadLowest(L, p) : lead(L, p);
  const m = L.h[p * 4 + L.led];
  if (nil) return m ? nilFollow(L, m) : throwHigh(L, p);
  return m ? follow(L, p, m) : voidPlay(L, p);
}

// The suits p may lead from: spades only once broken or when nothing else is left
function leadFrom(L, p) {
  const b = p * 4;
  return L.broken || !(L.h[b + 1] | L.h[b + 2] | L.h[b + 3]) ? 0 : 1;
}

function leadLowest(L, p) {
  let best = -1, bestIdx = 99;
  for (let suit = leadFrom(L, p); suit < 4; suit++) {
    const m = L.h[p * 4 + suit];
    if (m && lowBit(m) < bestIdx) { bestIdx = lowBit(m); best = suit; }
  }
  return code(best, bestIdx);
}

function lead(L, p) {
  const b = p * 4, first = leadFrom(L, p);
  // A partner's Nil: lead high so the partner can play under
  if (nilAlive(L, p ^ 2)) {
    let best = -1, top = -1;
    for (let suit = first; suit < 4; suit++) {
      const m = L.h[b + suit];
      if (m && highBit(m) > top) { top = highBit(m); best = suit; }
    }
    return code(best, top);
  }
  // An opponent's Nil: lead low and make them find something lower
  if (nilAlive(L, p ^ 1) || nilAlive(L, p ^ 3)) return leadLowest(L, p);
  if (wants(L, p)) {
    // Cash a side card nobody else can beat in its suit
    for (let suit = 1; suit < 4; suit++) {
      const m = L.h[b + suit];
      if (m && highBit(m) > othersTop(L, p, suit)) return code(suit, highBit(m));
    }
    if (!first && L.h[b] && highBit(L.h[b]) > othersTop(L, p, SPADES)) return code(SPADES, highBit(L.h[b]));
    // Otherwise lead low from the shortest side suit, to trump it later
    let best = -1, len = 99;
    for (let suit = 1; suit < 4; suit++) {
      const m = L.h[b + suit];
      if (m && bits(m) < len) { len = bits(m); best = suit; }
    }
    if (best >= 0 && L.h[b]) return code(best, lowBit(L.h[b + best]));
  }
  return leadLowest(L, p);
}

// Whether the partner's card on the trick should win it without help
function partnerSafe(L, p) {
  if (L.bestSeat !== (p ^ 2)) return false;
  if (L.n === 3) return true;
  if (L.bestSuit !== L.led) return true;   // already trumped
  return L.bestIdx > othersTop(L, p, L.led);
}

function follow(L, p, m) {
  const led = L.led, n = L.n, partner = p ^ 2;
  const trumped = L.bestSuit !== led;
  const over = trumped ? 0 : above(m, L.bestIdx);
  const under = trumped ? m : below(m, L.bestIdx);
  if (nilAlive(L, partner)) {
    const played = ((partner - L.leader) & 3) < n;
    if (!played) return code(led, over ? highBit(m) : lowBit(m));
    if (L.bestSeat === partner) return code(led, over ? lowBit(over) : lowBit(m));
  }
  // An opponent's Nil is winning the trick: leave it there
  if (L.bestSeat !== partner && nilAlive(L, L.bestSeat)) return code(led, under ? highBit(under) : lowBit(m));
  if (wants(L, p)) {
    if (partnerSafe(L, p) || !over) return code(led, lowBit(m));
    if (n === 3) return code(led, lowBit(over));
    const top = othersTop(L, p, led);
    const sure = above(over, top);
    if (sure) return code(led, lowBit(sure));
    if (n === 1) return code(led, lowBit(m));   // second hand low
    return code(led, highBit(over));            // third hand high
  }
  // Bags: play the highest card that still loses
  if (under) return code(led, highBit(under));
  return code(led, n === 3 ? highBit(m) : lowBit(m));
}

// Out of the suit led: trump, or throw something away
function voidPlay(L, p) {
  const b = p * 4, partner = p ^ 2;
  const sp = L.led === SPADES ? 0 : L.h[b];
  const trumped = L.bestSuit === SPADES;
  const ruffs = trumped ? above(sp, L.bestIdx) : sp;
  if (nilAlive(L, partner) && ruffs) {
    const played = ((partner - L.leader) & 3) < L.n;
    if (!played || L.bestSeat === partner) return code(SPADES, lowBit(ruffs));
  }
  if (L.bestSeat !== partner && nilAlive(L, L.bestSeat)) return throwHigh(L, p);
  if (wants(L, p)) {
    if (!partnerSafe(L, p) && ruffs) return code(SPADES, lowBit(ruffs));
    return throwLow(L, p);
  }
  return throwHigh(L, p);
}

// The lowest card of the shortest side suit, keeping spades to trump with
function throwLow(L, p) {
  const b = p * 4;
  let best = -1, len = 99;
  for (let suit = 1; suit < 4; suit++) {
    const m = L.h[b + suit];
    if (m && bits(m) < len) { len = bits(m); best = suit; }
  }
  if (best >= 0) return code(best, lowBit(L.h[b + best]));
  return code(SPADES, lowBit(L.h[b]));
}

// The highest side card (a trick it might win later), or a spade that loses
function throwHigh(L, p) {
  const b = p * 4;
  let best = -1, top = -1;
  for (let suit = 1; suit < 4; suit++) {
    const m = L.h[b + suit];
    if (m && highBit(m) > top) { top = highBit(m); best = suit; }
  }
  if (best >= 0) return code(best, top);
  const sp = L.h[b];
  const under = L.bestSuit === SPADES ? below(sp, L.bestIdx) : 0;
  return code(SPADES, under ? highBit(under) : lowBit(sp));
}

function nilFollow(L, m) {
  const led = L.led;
  if (L.bestSuit !== led) return code(led, highBit(m));
  const under = below(m, L.bestIdx);
  if (under) return code(led, highBit(under));
  return code(led, L.n === 3 ? highBit(m) : lowBit(m));
}

// A team's points for the hand from the bids and tricks, with the bag penalty
function lightScore(L, t, bagsBefore) {
  const b = L.bids, w = L.won;
  let contract = 0, toward = 0, pts = 0, bags = 0;
  for (let seat = t; seat < 4; seat += 2) {
    if (b[seat] === 0) {
      if (w[seat] === 0) pts += 100;
      else { pts -= 100; bags += w[seat]; }
    } else { contract += b[seat]; toward += w[seat]; }
  }
  if (contract > 0) {
    if (toward >= contract) { pts += 10 * contract; bags += toward - contract; }
    else pts -= 10 * contract;
  }
  pts += bags;
  for (let after = bagsBefore + bags; after >= 10; after -= 10) pts -= 100;
  return pts;
}

// ---------- choosing a card ----------

function choosePlay(s, seat, level, rand) {
  const moves = legalPlays(s, seat);
  if (moves.length === 1) return moves[0];
  if (level === 0) return easyPlay(s, seat, moves, rand);
  if (level === 1) {
    const L = lightFrom(s, seat);
    const c = pick(L, seat);
    return cardAt(c >> 4, c & 15);
  }
  return hardPlay(s, seat, moves, rand);
}

// Mostly at random, but it won't trump a trick its partner is winning when it
// has something else, and a Nil bidder plays low.
function easyPlay(s, seat, moves, rand) {
  if (s.bids[seat] === 0 && rand() < 0.7) return moves.reduce((a, c) => (high(c) < high(a) ? c : a));
  if (s.trick.length && trickWinner(s.trick, SPADES) === (seat + 2) % 4) {
    const calm = moves.filter(c => suitOf(c) !== SPADES || suitOf(s.trick[0].card) === SPADES);
    if (calm.length) moves = calm;
  }
  return moves[Math.floor(rand() * moves.length)];
}

// How many deals to try: each deal plays out every card still held once per
// move, so the work is deals x moves x cards left. 60000 card plays is about
// 5 ms here; more deals measured no stronger.
const HARD = { work: 60000, most: 220, least: 30 };

// How well a dealt hand fits the bid its seat made, 0..1: a hand worth about
// what was bid fits, and a Nil fits a hand with little in it.
function bidFit(hand, bid) {
  const est = handTricks(hand);
  if (bid === 0) {
    const risk = nilRisk(hand);
    return risk < 1.2 && est < 2.5 ? 1 : risk < 2 && est < 3 ? 0.3 : 0.05;
  }
  const d = (est - bid) / 1.2;
  return Math.exp(-0.5 * d * d);
}

function hardPlay(s, seat, moves, rand) {
  const base = lightFrom(s, seat);
  const mine = new Set(s.hands[seat]);
  const played = new Set(s.seen.map(p => p.card));
  const unseen = [];
  for (let c = 0; c < 52; c++) if (!mine.has(c) && !played.has(c)) unseen.push(c);
  const counts = s.hands.map(h => h.length);
  // What each seat has played, to rebuild the hand it bid on
  const gone = [[], [], [], []];
  for (const p of s.seen) gone[p.seat].push(p.card);
  const team = seat % 2;
  const L = makeLight();
  const cardsLeft = counts.reduce((a, b) => a + b, 0);
  const samples = clamp(Math.round(HARD.work / (moves.length * cardsLeft)), HARD.least, HARD.most);
  const codes = new Map(moves.map(c => [c, code(suitOf(c), idxOf(c))]));
  const chosen = bestBySampling(moves, {
    samples, ms: 35,
    deal: () => {
      const hands = sampleHands({ me: seat, hand: s.hands[seat], unseen, counts, voids: s.voids, rand });
      if (!hands) return null;
      const h = new Int32Array(16);
      for (let p = 0; p < 4; p++) for (const c of hands[p]) h[p * 4 + suitOf(c)] |= 1 << idxOf(c);
      // Deals that fit the bids count for more
      let w = 1;
      for (let p = 0; p < 4; p++) if (p !== seat) w *= bidFit(hands[p].concat(gone[p]), s.bids[p]);
      return { h, w };
    },
    value: (world, card) => {
      copyLight(base, L);
      L.h.set(world.h);
      playCode(L, seat, codes.get(card));
      playOut(L);
      return world.w * (lightScore(L, team, s.bags[team]) - lightScore(L, team ^ 1, s.bags[team ^ 1]));
    },
  });
  return chosen ?? moves[0];
}
