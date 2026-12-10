// The other three players, and the Hint button. A bot sees what a person in
// that seat would: its own hand, the up card, the bids, the cards played and
// who has shown out of a suit. The dealer also remembers its discard, and
// everyone knows the dealer holds the up card it picked up until it's played.
//
// Easy bids on a rough count and mostly plays any legal card. Normal values a
// hand by its trumps, bowers, aces and voids, and plays by the usual rules of
// thumb. Hard deals the unseen cards many ways and plays each choice out to
// the end of the hand, for its bids, its discard and every card.
import { suitOf, shuffled, sampleHands, bestBySampling } from './tricks.js';
import {
  DECK, effSuit, power, legalPlays, mustCall, nextSeat, partnerOf, handPoints,
} from './euchre.js';

// Deals tried per Hard decision: about 5 ms at most on a desktop (the car is
// 4.5 times slower), with bestBySampling's 35 ms cap as the backstop
const BID_SAMPLES = 160, DISCARD_SAMPLES = 120, PLAY_SAMPLES = 60;

// ---------- lookup tables, one per trump suit ----------

const EFF = [], PW = [], ORDER = [];
for (let t = 0; t < 4; t++) {
  const e = new Int8Array(52).fill(-1), p = new Int8Array(52);
  for (const c of DECK) { e[c] = effSuit(c, t); p[c] = power(c, t); }
  EFF.push(e);
  PW.push(p);
  // the cards of each suit as it counts under this trump, best first
  ORDER.push([0, 1, 2, 3].map(su => DECK.filter(c => e[c] === su).sort((a, b) => p[b] - p[a])));
}
// One scale for every card once trump is known, trumps above the rest
const worth = (t, c) => (EFF[t][c] === t ? 20 : 0) + PW[t][c];
const cheapest = (cards, t) => cards.reduce((a, b) => (worth(t, b) < worth(t, a) ? b : a));
const dearest = (cards, t) => cards.reduce((a, b) => (worth(t, b) > worth(t, a) ? b : a));

// ---------- what a hand is worth as trump ----------

// Roughly the tricks a trump card takes, by its power (16 right bower, 15 left)
const TRUMP_V = [];
TRUMP_V[16] = 1.0; TRUMP_V[15] = 0.85; TRUMP_V[14] = 0.7; TRUMP_V[13] = 0.55;
TRUMP_V[12] = 0.45; TRUMP_V[10] = 0.35; TRUMP_V[9] = 0.3;

// Added for the number of trumps held: long trumps outlast the other hands',
// and with one or none the aces get trumped
const COUNT = [-1, -1, 0, 0.5, 0.8, 1.1];

// About how many tricks this hand takes with suit t as trump, partner aside
function handValue(hand, t) {
  const E = EFF[t], P = PW[t];
  let v = 0, trumps = 0;
  const len = [0, 0, 0, 0], ace = [0, 0, 0, 0], king = [0, 0, 0, 0];
  for (const c of hand) {
    const su = E[c];
    if (su === t) { trumps++; v += TRUMP_V[P[c]]; continue; }
    len[su]++;
    if (P[c] === 14) ace[su] = 1;
    else if (P[c] === 13) king[su] = 1;
  }
  v += COUNT[trumps];
  for (let su = 0; su < 4; su++) {
    if (su === t) continue;
    if (!len[su]) { v += trumps >= 2 ? 0.3 : trumps ? 0.1 : 0; continue; }   // a void to trump in on
    if (ace[su]) v += len[su] <= 2 ? 0.7 : 0.5;
    if (king[su]) v += ace[su] ? 0.3 : len[su] >= 2 ? 0.15 : 0.05;
  }
  return v;
}

// The dealer's best five of six, and what they're worth
function bestDiscard(six, t) {
  let best = null, bestV = -Infinity;
  for (const d of six) {
    const v = handValue(six.filter(c => c !== d), t) - worth(t, d) * 0.001;
    if (v > bestV) { bestV = v; best = d; }
  }
  return { card: best, value: bestV };
}

// ---------- bidding ----------

// Hand values to bid at, found by bots playing each other (thresholds by seat
// came out flat): order up, name a suit in round two, go alone. upShare: how
// much of the up card's worth goes to the dealer's side. Going alone tuned
// best at 3.6, but then bots went alone in one hand in five, which feels odd
// to play against; 4.0 halves that and costs about 0.01 points a hand.
const BID = { order: 2.3, call: 2.2, alone: 4.0, upShare: 0.8 };

// A bid by rule. phase is 'order' or 'call'; stuck: a dealer who may not pass.
function ruleBid(hand, seat, dealer, phase, up, turnedDown, stuck) {
  if (phase === 'order') {
    const t = suitOf(up);
    let v, lone;
    if (seat === dealer) {
      v = lone = bestDiscard([...hand, up], t).value;
    } else {
      // whoever orders gives the dealer's side a trump
      const bonus = TRUMP_V[PW[t][up]] * BID.upShare;
      lone = handValue(hand, t);
      v = lone + (partnerOf(seat) === dealer ? bonus : -bonus);
    }
    if (lone >= BID.alone) return { type: 'order', alone: true };
    if (v >= BID.order) return { type: 'order', alone: false };
    return { type: 'pass' };
  }
  // round two: the best suit that wasn't turned down
  let best = -1, bestV = -Infinity;
  for (let t = 0; t < 4; t++) {
    if (t === turnedDown) continue;
    const v = handValue(hand, t);
    if (v > bestV) { bestV = v; best = t; }
  }
  if (bestV >= BID.alone) return { type: 'call', suit: best, alone: true };
  if (bestV >= BID.call || stuck) return { type: 'call', suit: best, alone: false };
  return { type: 'pass' };
}

function chooseBid(s, seat, level, rand) {
  if (level === 0) return easyBid(s, seat, s.hands[seat], rand);
  if (level === 2) return hardBid(s, seat, rand);
  return ruleBid(s.hands[seat], seat, s.dealer, s.phase, s.up, s.turnedDown, mustCall(s, seat));
}

// Trumps and aces counted on the fingers, plus a guess
function easyBid(s, seat, hand, rand) {
  const rough = t => {
    let v = 0;
    for (const c of hand) {
      if (EFF[t][c] === t) v += PW[t][c] >= 15 ? 1.5 : 1;
      else if (PW[t][c] === 14) v += 0.5;
    }
    return v + (rand() - 0.5) * 2;
  };
  if (s.phase === 'order') {
    const v = rough(suitOf(s.up));
    if (v >= 2.6) return { type: 'order', alone: v >= 4.5 && rand() < 0.3 };
    return { type: 'pass' };
  }
  let best = -1, bestV = -Infinity;
  for (let t = 0; t < 4; t++) {
    if (t === s.turnedDown) continue;
    const v = rough(t);
    if (v > bestV) { bestV = v; best = t; }
  }
  if (bestV >= 2.6 || mustCall(s, seat)) return { type: 'call', suit: best, alone: bestV >= 4.5 && rand() < 0.3 };
  return { type: 'pass' };
}

// ---------- bidding by sampling ----------

// Who would bid what, by rule, from the seat after `seat` on (seat passing).
// Returns the contract { t, maker, alone, round } or null for a thrown-in hand.
function auctionFrom(hands, s, seat) {
  const dealer = s.dealer, upSuit = suitOf(s.up);
  let o = seat, round = s.round;
  for (;;) {
    if (o === dealer) {
      if (round === 2) return null;
      round = 2;
    }
    o = (o + 1) % 4;
    const stuck = round === 2 && s.cfg.stick && o === dealer;
    const m = ruleBid(hands[o], o, dealer, round === 1 ? 'order' : 'call', s.up, upSuit, stuck);
    if (m.type === 'order') return { t: upSuit, maker: o, alone: m.alone, round: 1 };
    if (m.type === 'call') return { t: m.suit, maker: o, alone: m.alone, round: 2 };
  }
}

// Plays a contract out from the first lead in one world (hands are mutated)
function playContract(hands, dealer, up, { t, maker, alone, round }) {
  const sitOut = alone ? partnerOf(maker) : null;
  const out = new Uint8Array(52);
  if (round === 1 && sitOut !== dealer) {
    const six = [...hands[dealer], up];
    six.splice(six.indexOf(bestDiscard(six, t).card), 1);
    hands[dealer] = six;
  } else {
    out[up] = 1;
  }
  let lead = (dealer + 1) % 4;
  if (lead === sitOut) lead = (lead + 1) % 4;
  return finish(hands, [], [0, 0, 0, 0], lead, -1, t, maker, sitOut, out);
}

// Deals the unseen cards many ways and, for each bid worth a look, plays the
// hand out (after a pass, the rest of the bidding goes by rule) and keeps the
// bid with the best average.
function hardBid(s, seat, rand) {
  const hand = s.hands[seat];
  const stuck = mustCall(s, seat);
  const rule = ruleBid(hand, seat, s.dealer, s.phase, s.up, s.turnedDown, stuck);
  const moves = [rule];
  const add = m => {
    if (!moves.some(x => x.type === m.type && x.suit === m.suit && !!x.alone === !!m.alone)) moves.push(m);
  };
  if (!stuck) add({ type: 'pass' });
  // the up card's suit, or in round two the two best of the others
  const worthOf = t => (s.phase === 'order' && seat === s.dealer ? bestDiscard([...hand, s.up], t).value : handValue(hand, t));
  const suits = s.phase === 'order' ? [suitOf(s.up)]
    : [0, 1, 2, 3].filter(t => t !== s.turnedDown).sort((a, b) => worthOf(b) - worthOf(a)).slice(0, 2);
  for (const t of suits) {
    const bid = alone => (s.phase === 'order' ? { type: 'order', alone } : { type: 'call', suit: t, alone });
    const v = worthOf(t);
    if (v >= 0.8 || stuck) add(bid(false));
    if (v >= BID.alone - 1) add(bid(true));
  }
  const unseen = DECK.filter(c => c !== s.up && !hand.includes(c));
  const deal = () => {
    const pack = shuffled(unseen, rand);
    return [0, 1, 2, 3].map(o => (o === seat ? hand : pack.splice(0, 5)));
  };
  const value = (world, m) => {
    const hands = world.map(h => h.slice());
    const contract = m.type === 'pass' ? auctionFrom(hands, s, seat)
      : { t: m.type === 'order' ? suitOf(s.up) : m.suit, maker: seat, alone: !!m.alone, round: s.round };
    if (!contract) return 0;   // thrown in
    return worthTo(seat, contract.maker, playContract(hands, s.dealer, s.up, contract), contract.alone);
  };
  return bestBySampling(moves, { samples: BID_SAMPLES, ms: 35, deal, value }) ?? rule;
}

// ---------- the dealer's discard ----------

function chooseDiscard(s, seat, level, rand) {
  const hand = s.hands[seat], t = s.trump;
  if (level === 0) {
    const offs = hand.filter(c => EFF[t][c] !== t);
    if (offs.length && rand() < 0.5) return offs[Math.floor(rand() * offs.length)];
    return cheapest(hand, t);
  }
  // keep the trumps and aces, and short-suit the hand where that helps
  const rule = bestDiscard(hand, t).card;
  if (level < 2) return rule;
  // Hard: try each off-suit card (or every card if all are trumps) against many deals
  const offs = hand.filter(c => EFF[t][c] !== t);
  const moves = [rule, ...(offs.length ? offs : hand).filter(c => c !== rule)];
  const unseen = DECK.filter(c => !hand.includes(c));
  const contract = { t, maker: s.maker, alone: s.alone, round: 2 };   // round 2: nothing more to pick up
  return bestBySampling(moves, {
    samples: DISCARD_SAMPLES,
    ms: 35,
    deal: () => {
      const pack = shuffled(unseen, rand);
      return [0, 1, 2, 3].map(o => (o === seat ? hand : o === s.sitOut ? [] : pack.splice(0, 5)));
    },
    value: (world, d) => {
      const hands = world.map(h => h.filter(c => c !== d));
      const out = new Uint8Array(52);
      out[d] = 1;
      let lead = (s.dealer + 1) % 4;
      if (lead === s.sitOut) lead = (lead + 1) % 4;
      const took = finish(hands, [], [0, 0, 0, 0], lead, -1, t, s.maker, s.sitOut, out);
      return worthTo(seat, s.maker, took, s.alone);
    },
  }) ?? rule;
}

// ---------- playing by rule ----------

// Whether card c can't be beaten in its suit: every higher card is out or in this hand
function isBoss(c, hand, t, out) {
  for (const h of ORDER[t][EFF[t][c]]) {
    if (h === c) return true;
    if (!out[h] && !hand.includes(h)) return false;
  }
  return true;
}

// a beats b, b being the card winning the trick so far
const beats = (a, b, t) => (EFF[t][a] === EFF[t][b] ? PW[t][a] > PW[t][b] : EFF[t][a] === t);

function winningAt(trick, t) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) if (beats(trick[i].card, trick[w].card, t)) w = i;
  return w;
}

function legalOf(hand, trick, t) {
  if (!trick.length) return hand;
  const led = EFF[t][trick[0].card];
  const same = hand.filter(c => EFF[t][c] === led);
  return same.length ? same : hand;
}

// The card to give up: the lowest, keeping trumps and sure winners, and
// emptying a short suit when that leaves room to trump later
function throwOff(legal, hand, t, out) {
  const E = EFF[t];
  if (legal.every(c => E[c] === E[legal[0]])) return cheapest(legal, t);
  let best = legal[0], bestK = Infinity;
  for (const c of legal) {
    let k = worth(t, c);
    if (isBoss(c, hand, t, out)) k += 30;
    if (hand.filter(h => E[h] === E[c]).length === 1) k -= 2.5;
    if (k < bestK) { bestK = k; best = c; }
  }
  return best;
}

function leadCard(hand, seat, t, maker, out, voids) {
  const E = EFF[t];
  const trumps = hand.filter(c => E[c] === t);
  const offs = hand.filter(c => E[c] !== t);
  if (!offs.length) {
    const top = dearest(trumps, t);
    return isBoss(top, hand, t, out) ? top : cheapest(trumps, t);
  }
  const ours = maker % 2 === seat % 2;
  if (ours && trumps.length && ORDER[t][t].some(c => !out[c] && !hand.includes(c))) {
    // draw the other side's trumps
    const top = dearest(trumps, t);
    if (isBoss(top, hand, t, out)) return top;
    if (trumps.length >= 2) return cheapest(trumps, t);
  }
  // a sure winner, from a suit the other side hasn't shown out of
  const opp = [(seat + 1) % 4, (seat + 3) % 4];
  const bosses = offs.filter(c => isBoss(c, hand, t, out));
  if (bosses.length) {
    const safe = bosses.filter(c => !voids || !opp.some(o => voids[o][E[c]]));
    return (safe.length ? safe : bosses)[0];
  }
  // otherwise low, from the shortest suit
  let best = offs[0], bestK = Infinity;
  for (const c of offs) {
    const k = worth(t, c) + 3 * offs.filter(h => E[h] === E[c]).length;
    if (k < bestK) { bestK = k; best = c; }
  }
  return best;
}

function followCard(hand, legal, trick, seat, t, sitOut, out, voids) {
  const E = EFF[t];
  const led = E[trick[0].card];
  const w = trick[winningAt(trick, t)];
  const last = trick.length === (sitOut === null ? 3 : 2);
  const winners = legal.filter(c => beats(c, w.card, t));
  // the seat still to play after this one, if any (always the other side)
  const behind = last ? -1 : nextSeat({ sitOut }, seat);
  const trumpsOut = ORDER[t][t].some(c => !out[c] && !hand.includes(c));
  const holds = c => isBoss(c, hand, t, out) && (E[c] === t || behind < 0 || !(voids && voids[behind][led] && trumpsOut));
  if (w.seat === partnerOf(seat)) {
    if (last || holds(w.card)) return throwOff(legal, hand, t, out);
    const sure = winners.filter(holds);
    return sure.length ? cheapest(sure, t) : throwOff(legal, hand, t, out);
  }
  if (!winners.length) return throwOff(legal, hand, t, out);
  if (last) return cheapest(winners, t);
  const sure = winners.filter(holds);
  if (sure.length) return cheapest(sure, t);
  const following = E[legal[0]] === led;
  if (following && trick.length === 1) return cheapest(legal, t);   // second hand low
  return following ? dearest(winners, t) : cheapest(winners, t);   // third hand high, trump in low
}

// The card a seat plays by rule. out[c] is 1 for cards it knows are in no hand.
function ruleCard(hand, trick, seat, t, maker, sitOut, out, voids) {
  const legal = legalOf(hand, trick, t);
  if (legal.length === 1) return legal[0];
  if (!trick.length) return leadCard(hand, seat, t, maker, out, voids);
  return followCard(hand, legal, trick, seat, t, sitOut, out, voids);
}

// Cards this seat knows are in nobody's hand
function knownOut(s, seat) {
  const out = new Uint8Array(52);
  for (const p of s.seen) out[p.card] = 1;
  if (!s.pickedUp) out[s.up] = 1;
  if (seat === s.dealer && s.discarded !== null) out[s.discarded] = 1;
  return out;
}

// ---------- playing by sampling ----------

// Plays a hand on to its end with every seat playing by rule, from `seat`
// about to play (`first` if given, else its rule card). Mutates its arguments.
// Returns the tricks the makers took.
function finish(hands, trick, won, seat, first, t, maker, sitOut, out) {
  const size = sitOut === null ? 4 : 3;
  let done = won[0] + won[1] + won[2] + won[3];
  let c = first >= 0 ? first : ruleCard(hands[seat], trick, seat, t, maker, sitOut, out, null);
  for (;;) {
    const h = hands[seat];
    h.splice(h.indexOf(c), 1);
    trick.push({ seat, card: c });
    out[c] = 1;
    if (trick.length === size) {
      const w = trick[winningAt(trick, t)].seat;
      won[w]++;
      if (++done === 5) break;
      trick = [];
      seat = w;
    } else {
      seat = (seat + 1) % 4;
      if (seat === sitOut) seat = (seat + 1) % 4;
    }
    c = ruleCard(hands[seat], trick, seat, t, maker, sitOut, out, null);
  }
  return won[maker] + won[partnerOf(maker)];
}

// This side's points minus the other side's, and a little for each trick so
// equal outcomes still prefer the stronger line
function worthTo(me, maker, took, alone) {
  const pts = handPoints(took, alone);
  return maker % 2 === me % 2 ? pts + 0.01 * took : -pts - 0.01 * took;
}

// The rest of this hand in one dealt-out world, after `me` plays `card`
function playOut(world, s, me, card, out) {
  const hands = [world[0].slice(), world[1].slice(), world[2].slice(), world[3].slice()];
  const took = finish(hands, s.trick.slice(), s.won.slice(), me, card, s.trump, s.maker, s.sitOut, out.slice());
  return worthTo(me, s.maker, took, s.alone);
}

function hardCard(s, seat, rand, legal, rule) {
  const t = s.trump, hand = s.hands[seat];
  const out = knownOut(s, seat);
  const unseen = DECK.filter(c => !out[c] && !hand.includes(c));
  const known = [];
  if (s.pickedUp && seat !== s.dealer && !out[s.up]) known[s.dealer] = [s.up];
  // card counts are public; the cards left over are the kitty (and the dealer's discard)
  const counts = s.hands.map(h => h.length);
  const inHands = counts.reduce((a, n, i) => (i === seat ? a : a + n), 0);
  counts.push(unseen.length - inHands);
  const suit = c => EFF[t][c];
  const moves = [rule, ...legal.filter(c => c !== rule)];   // ties go to the rule's choice
  const played = [[], [], [], []];
  for (const p of s.seen) played[p.seat].push(p.card);
  return bestBySampling(moves, {
    samples: PLAY_SAMPLES,
    ms: 35,
    deal: () => {
      // the maker named trump, so prefer deals where its hand was worth naming it
      let world = null;
      for (let tries = 0; tries < 10; tries++) {
        world = sampleHands({ me: seat, hand, unseen, counts, voids: s.voids, known, suit, rand });
        if (!world || s.maker === seat || handValue([...world[s.maker], ...played[s.maker]], t) >= (s.alone ? 3 : 1.7)) break;
      }
      return world;
    },
    value: (world, c) => playOut(world, s, seat, c, out),
  }) ?? rule;
}

function choosePlay(s, seat, level, rand) {
  const legal = legalPlays(s, seat);
  if (legal.length === 1) return legal[0];
  if (level === 0 && rand() < 0.65) return legal[Math.floor(rand() * legal.length)];
  const out = knownOut(s, seat);
  const rule = ruleCard(s.hands[seat], s.trick, seat, s.trump, s.maker, s.sitOut, out, s.voids);
  if (level < 2) return rule;
  return hardCard(s, seat, rand, legal, rule);
}

// ---------- the move ----------

export function chooseMove(s, seat, level, rand = Math.random) {
  if (s.phase === 'order' || s.phase === 'call') return chooseBid(s, seat, level, rand);
  if (s.phase === 'discard') return { type: 'discard', card: chooseDiscard(s, seat, level, rand) };
  if (s.phase === 'play') return { type: 'play', card: choosePlay(s, seat, level, rand) };
  return null;
}
