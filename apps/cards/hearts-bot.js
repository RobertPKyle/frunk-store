// The other three Hearts players. Each sees only what a person in that seat
// would: its own hand, the cards played, who has shown out of a suit, and the
// three cards it passed, which it knows are in that hand until they're played.
//
// Easy plays a sensible card about half the time and any legal card the rest.
// Normal plays by rules of thumb: duck under the card winning the trick, take
// a trick with no points in it when last, throw the queen and high hearts when
// out of a suit. Hard deals out the cards it can't see many ways that fit what
// it has seen, plays each choice out to the end of the hand with Normal's
// rules in every seat, and keeps the one that costs it least.
import { SPADES, HEARTS, suitOf, high, sampleHands, bestBySampling } from './tricks.js';
import { QUEEN, PASS_TO, cardPoints, legalFrom, legalPlays, tricksDone } from './hearts.js';

export function chooseMove(s, seat, level = 1, rand = Math.random) {
  if (s.phase === 'pass') return { type: 'pass', cards: choosePass(s.hands[seat], level, rand) };
  const legal = legalPlays(s, seat);
  if (legal.length === 1) return { type: 'play', card: legal[0] };
  let card;
  if (level >= 2) card = hardPlay(s, seat, legal, rand);
  if (card === undefined || card === null) {
    const hand = s.hands[seat];
    const queenOut = !hand.includes(QUEEN) && !s.seen.some(p => p.card === QUEEN);
    const smart = quick(hand, legal, s.trick.map(p => p.card), queenOut, s.voids, seat);
    card = level === 0 && rand() < 0.5 ? legal[Math.floor(rand() * legal.length)] : smart;
  }
  return { type: 'play', card };
}

// ---------- passing ----------

// How much a card is worth getting rid of. The queen goes unless four lower
// spades can hide it; the ace and king of spades go too with few spades to
// cover them, as the queen will land on them. High hearts take points, and a
// short suit passed away leaves a void to throw bad cards into.
function passWorth(hand, c) {
  const suit = suitOf(c), h = high(c);
  const len = hand.filter(x => suitOf(x) === suit).length;
  const lowSpades = hand.filter(x => suitOf(x) === SPADES && high(x) < 12).length;
  if (c === QUEEN) return lowSpades >= 4 ? 8 : 100;
  if (suit === SPADES) return h > 12 ? (lowSpades >= 4 ? 12 : 70) : h * 0.5;
  if (suit === HEARTS) return 8 + h * 2.2;
  return h * 2 + (len <= 2 ? 14 - len * 3 : 0);
}

function choosePass(hand, level, rand) {
  const noise = level === 0 ? 40 : level === 1 ? 4 : 0;
  return hand
    .map(c => ({ c, v: passWorth(hand, c) + rand() * noise }))
    .sort((a, b) => b.v - a.v)
    .slice(0, 3)
    .map(x => x.c);
}

// ---------- the rules of thumb ----------

// One play from `legal`. trick holds the cards played to this trick so far,
// queenOut says the queen of spades is still somewhere this seat can't see,
// and voids (from the real table, or nothing in a play-out) says who's out of what.
function quick(hand, legal, trick, queenOut, voids, seat) {
  if (legal.length === 1) return legal[0];
  if (!trick.length) return lead(hand, legal, queenOut, voids, seat);
  const led = suitOf(trick[0]);
  let top = 0, pts = 0;
  for (const c of trick) {
    if (suitOf(c) === led && high(c) > top) top = high(c);
    pts += cardPoints(c);
  }
  if (suitOf(legal[0]) !== led) return dump(hand, legal, queenOut);
  // the queen under a higher spade already on the trick costs nothing
  if (led === SPADES && top > 12 && legal.includes(QUEEN)) return QUEEN;
  const last = trick.length === 3;
  if (last && pts === 0 && !(led === SPADES && legal.includes(QUEEN) && legal.length === 1)) return highest(legal, true);
  // the highest card that still loses
  let under = null;
  for (const c of legal) if (high(c) < top && (under === null || high(c) > high(under))) under = c;
  if (under !== null) return under;
  // it can't lose: when last take it with the biggest card, else hope with the smallest
  return last ? highest(legal, true) : lowest(legal, true);
}

function lead(hand, legal, queenOut, voids, seat) {
  const highSpade = hand.some(c => suitOf(c) === SPADES && high(c) >= 12);
  const lengths = [0, 0, 0, 0];
  for (const c of hand) lengths[suitOf(c)]++;
  let best = legal[0], bestScore = Infinity;
  for (const c of legal) {
    const suit = suitOf(c), h = high(c);
    let score = h;
    if (suit === SPADES) {
      // small spades push the queen out when this hand can't be caught by it
      if (h < 12 && queenOut && !highSpade) score -= 5;
      if (h >= 12 && (queenOut || c === QUEEN)) score += 30;
    }
    if (suit !== SPADES && suit !== HEARTS && lengths[suit] <= 2) score -= 1;
    // a suit someone is out of invites them to throw points on it
    if (voids) for (let o = 1; o < 4; o++) if (voids[(seat + o) % 4][suit]) score += 6;
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return best;
}

// Out of the suit led: the queen first, then the spades it would land on,
// then the highest heart, then the highest card, short suits first
function dump(hand, legal, queenOut) {
  if (legal.includes(QUEEN)) return QUEEN;
  let best = null, bestScore = -Infinity;
  for (const c of legal) {
    const suit = suitOf(c);
    let score = high(c);
    if (suit === SPADES && high(c) > 12 && queenOut) score += 40;
    else if (suit === HEARTS) score += 20;
    else {
      let len = 0;
      for (const x of hand) if (suitOf(x) === suit) len++;
      if (len <= 2) score += 3;
    }
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

function highest(cards, avoidQueen) {
  let best = null;
  for (const c of cards) {
    if (avoidQueen && c === QUEEN && cards.length > 1) continue;
    if (best === null || high(c) > high(best)) best = c;
  }
  return best;
}
function lowest(cards, avoidQueen) {
  let best = null;
  for (const c of cards) {
    if (avoidQueen && c === QUEEN && cards.length > 1) continue;
    if (best === null || high(c) < high(best)) best = c;
  }
  return best;
}

// ---------- Hard: play it out many ways ----------

// Cards next to each other among those still out play the same: keep one of each run
function distinct(legal, hand, played) {
  const sorted = legal.slice().sort((a, b) => a - b);
  const out = [];
  for (const c of sorted) {
    const prev = out[out.length - 1];
    if (prev !== undefined && suitOf(prev) === suitOf(c) && cardPoints(prev) === cardPoints(c) && c !== QUEEN && prev !== QUEEN) {
      // every card between them (by ace-high order) is in this hand or already played
      const lo = Math.min(high(prev), high(c)), hi = Math.max(high(prev), high(c));
      let gap = false;
      for (let h = lo + 1; h < hi && !gap; h++) {
        const x = suitOf(c) * 13 + (h === 14 ? 0 : h - 1);
        if (!hand.includes(x) && !played.has(x)) gap = true;
      }
      if (!gap) continue;
    }
    out.push(c);
  }
  return out;
}

function hardPlay(s, seat, legal, rand) {
  const hand = s.hands[seat];
  const played = new Set(s.seen.map(p => p.card));
  const unseen = [];
  for (let c = 0; c < 52; c++) if (!played.has(c) && !hand.includes(c)) unseen.push(c);
  const known = [[], [], [], []];
  if (s.passing[seat] && PASS_TO[s.passDir]) {
    known[(seat + PASS_TO[s.passDir]) % 4] = s.passing[seat].filter(c => !played.has(c));
  }
  const counts = s.hands.map(h => h.length);
  const moves = distinct(legal, hand, played);
  const start = {
    trick: s.trick.map(p => p.card), leader: s.trick.length ? s.trick[0].seat : seat,
    points: s.points, broken: s.broken, done: tricksDone(s), queenPlayed: played.has(QUEEN),
  };
  return bestBySampling(moves, {
    samples: Math.max(12, Math.min(60, Math.floor(260 / moves.length))),
    ms: 35,
    deal: () => sampleHands({ me: seat, hand, unseen, counts, voids: s.voids, known, rand }),
    value: (world, card) => {
      const change = playOut(world, seat, card, start);
      // its own points matter most; points pushed onto the others help a little
      return -change[seat] + 0.3 * (change[0] + change[1] + change[2] + change[3] - change[seat]) / 3;
    },
  });
}

// Plays the rest of the hand from a dealt-out world, `card` first, everyone
// by the rules of thumb, and returns what each seat would score
function playOut(world, me, card, start) {
  const hands = world.map(h => h.slice());
  const trick = start.trick.slice();
  const points = start.points.slice();
  let leader = start.leader, broken = start.broken, done = start.done, queenPlayed = start.queenPlayed;
  let seat = me;
  let next = card;
  for (;;) {
    const hand = hands[seat];
    if (next === null) {
      const led = trick.length ? suitOf(trick[0]) : null;
      const legal = legalFrom(hand, led, done === 0, broken);
      next = quick(hand, legal, trick, !queenPlayed && !hand.includes(QUEEN), null, seat);
    }
    hand.splice(hand.indexOf(next), 1);
    trick.push(next);
    if (suitOf(next) === HEARTS) broken = true;
    if (next === QUEEN) queenPlayed = true;
    next = null;
    if (trick.length < 4) { seat = (seat + 1) % 4; continue; }
    // the trick is complete
    const led = suitOf(trick[0]);
    let win = 0, pts = 0;
    for (let i = 0; i < 4; i++) {
      const c = trick[i];
      pts += cardPoints(c);
      if (suitOf(c) === led && high(c) > high(trick[win])) win = i;
    }
    const winner = (leader + win) % 4;
    points[winner] += pts;
    done++;
    trick.length = 0;
    leader = seat = winner;
    if (!hands[winner].length) break;
  }
  const moon = points.indexOf(26);
  return moon < 0 ? points : points.map((_, i) => (i === moon ? 0 : 26));
}
