// Euchre for four, partners across: 24 cards (nine to ace), five each, one
// card turned up to bid on. The side that names trump must take three of the
// five tricks. The jack of trump (the right bower) is the top trump and the
// other jack of the same color (the left bower) is next, and counts as a trump
// for everything, never as its printed suit.
//
// Phases of a hand: 'order' (round one: pass, or tell the dealer to pick up
// the up card), 'discard' (the dealer drops a card after picking up), 'call'
// (round two: name another suit), 'play', then 'end' with the result up, and
// 'over' once a side has 10.
import { suitOf, cardOf, high, shuffled, take, trickWinner, following } from './tricks.js';

export const INFO = { id: 'euchre', name: 'Euchre', seats: 4, cols: 'team', target: 10, low: false };

const JACK = 11;
export const DECK = [0, 1, 2, 3].flatMap(suit => [9, 10, JACK, 12, 13, 1].map(rank => cardOf(suit, rank)));
export const SUIT_WORDS = ['Spades', 'Hearts', 'Diamonds', 'Clubs'];

// Spades and clubs are black, hearts and diamonds red
export const sameColor = suit => 3 - suit;

const hasTrump = trump => trump !== null && trump !== undefined;
export const isRight = (card, trump) => hasTrump(trump) && card === cardOf(trump, JACK);
export const isLeft = (card, trump) => hasTrump(trump) && card === cardOf(sameColor(trump), JACK);

// The suit a card counts as once trump is named
export function effSuit(card, trump) {
  return isLeft(card, trump) ? trump : suitOf(card);
}

// Order within the suit a card counts as: right bower 16, left 15, then ace 14 down to nine
export function power(card, trump) {
  if (isRight(card, trump)) return 16;
  if (isLeft(card, trump)) return 15;
  return high(card);
}

const suitFn = trump => card => effSuit(card, trump);
const powerFn = trump => card => power(card, trump);

export const teamOf = seat => seat % 2;
export const partnerOf = seat => (seat + 2) % 4;

// The next seat in play, past a partner sitting out a lone hand
export function nextSeat(s, seat) {
  let n = (seat + 1) % 4;
  if (n === s.sitOut) n = (n + 1) % 4;
  return n;
}

// ---------- a game and its hands ----------

export function newGame(cfg = {}, rand = Math.random) {
  const s = {
    v: 1, game: INFO.id, cfg: { level: 1, stick: false, ...cfg },
    scores: [0, 0], history: [], winner: null, notice: null,
    handNo: 0, dealer: Math.floor(rand() * 4),
  };
  startHand(s, rand);
  return s;
}

function startHand(s, rand) {
  const pack = shuffled(DECK, rand);
  s.hands = [0, 1, 2, 3].map(i => pack.slice(i * 5, i * 5 + 5));
  s.up = pack[20];
  s.kitty = pack.slice(21);   // the three cards nobody sees
  s.handNo++;
  s.phase = 'order';
  s.round = 1;
  s.turn = (s.dealer + 1) % 4;
  s.trump = null;
  s.maker = null;
  s.alone = false;
  s.sitOut = null;
  s.turnedDown = null;
  s.pickedUp = false;          // the dealer took the up card (public until it's played)
  s.discarded = null;          // the dealer's discard, known only to the dealer
  s.trick = [];
  s.lastTrick = null;
  s.won = [0, 0, 0, 0];
  s.leader = null;
  s.seen = [];
  s.voids = [0, 1, 2, 3].map(() => [false, false, false, false]);
  s.said = [null, null, null, null];
  s.result = null;
  // apply() gets no rand, so a thrown-in hand redeals from a seed drawn now
  s.reseed = Math.floor(rand() * 4294967296);
}

// mulberry32: a small seeded generator for those redeals
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// From 'end': the next deal, or 'over' once a side has won
export function nextHand(s, rand = Math.random) {
  if (s.phase !== 'end') throw new Error('the hand is not over');
  s.notice = null;
  if (s.winner !== null) { s.phase = 'over'; return; }
  s.dealer = (s.dealer + 1) % 4;
  startHand(s, rand);
}

// ---------- what a seat may do ----------

export function waiting(s) {
  return ['order', 'discard', 'call', 'play'].includes(s.phase) ? [s.turn] : [];
}

export function legalPlays(s, seat) {
  if (s.phase === 'discard' && seat === s.dealer) return s.hands[seat].slice();
  if (s.phase !== 'play' || seat !== s.turn) return [];
  const led = s.trick.length ? effSuit(s.trick[0].card, s.trump) : null;
  return following(s.hands[seat], led, suitFn(s.trump));
}

// Round two can't be passed by a stuck dealer
export const mustCall = (s, seat) => s.phase === 'call' && s.cfg.stick && seat === s.dealer;

// Every bid this seat may make now (for the page and the tests)
export function bidMoves(s, seat) {
  if (!waiting(s).includes(seat)) return [];
  if (s.phase === 'order') {
    return [{ type: 'pass' }, { type: 'order', alone: false }, { type: 'order', alone: true }];
  }
  if (s.phase !== 'call') return [];
  const out = mustCall(s, seat) ? [] : [{ type: 'pass' }];
  for (let suit = 0; suit < 4; suit++) {
    if (suit === s.turnedDown) continue;
    out.push({ type: 'call', suit, alone: false }, { type: 'call', suit, alone: true });
  }
  return out;
}

// ---------- moves ----------

export function apply(s, seat, move) {
  if (!waiting(s).includes(seat)) throw new Error(`seat ${seat} can't act now (${s.phase})`);
  const type = move?.type;
  if (s.phase === 'order' && (type === 'pass' || type === 'order')) return bidOne(s, seat, move);
  if (s.phase === 'call' && (type === 'pass' || type === 'call')) return bidTwo(s, seat, move);
  if (s.phase === 'discard' && type === 'discard') return discard(s, seat, move.card);
  if (s.phase === 'play' && type === 'play') return play(s, seat, move.card);
  throw new Error(`can't ${type} in ${s.phase}`);
}

const words = (text, alone) => text + (alone ? ' alone' : '');

function bidOne(s, seat, move) {
  s.notice = null;
  if (move.type === 'pass') {
    s.said[seat] = 'Pass';
    if (seat !== s.dealer) { s.turn = (seat + 1) % 4; return; }
    // everyone passed: the up card is turned down and any other suit may be named
    s.round = 2;
    s.phase = 'call';
    s.turnedDown = suitOf(s.up);
    s.turn = (s.dealer + 1) % 4;
    return;
  }
  const alone = !!move.alone;
  s.said[seat] = words(seat === s.dealer ? 'Pick up' : 'Order up', alone);
  makeTrump(s, seat, suitOf(s.up), alone);
  if (s.sitOut === s.dealer) { startPlay(s); return; }   // the dealer sits out, so the up card stays put
  s.hands[s.dealer].push(s.up);
  s.pickedUp = true;
  s.phase = 'discard';
  s.turn = s.dealer;
}

function bidTwo(s, seat, move) {
  if (move.type === 'pass') {
    if (mustCall(s, seat)) throw new Error('the dealer is stuck and must name a suit');
    s.notice = null;
    s.said[seat] = 'Pass';
    if (seat !== s.dealer) { s.turn = (seat + 1) % 4; return; }
    // thrown in: the deal passes on
    s.dealer = (s.dealer + 1) % 4;
    startHand(s, seeded(s.reseed));
    s.notice = 'Everyone passed. New deal.';
    return;
  }
  const suit = move.suit;
  if (![0, 1, 2, 3].includes(suit)) throw new Error(`no suit ${suit}`);
  if (suit === s.turnedDown) throw new Error('that suit was turned down');
  s.notice = null;
  const alone = !!move.alone;
  s.said[seat] = words(SUIT_WORDS[suit], alone);
  makeTrump(s, seat, suit, alone);
  startPlay(s);
}

function makeTrump(s, seat, suit, alone) {
  s.trump = suit;
  s.maker = seat;
  s.alone = alone;
  s.sitOut = alone ? partnerOf(seat) : null;
}

function discard(s, seat, card) {
  if (!s.hands[seat].includes(card)) throw new Error(`card ${card} is not in the dealer's hand`);
  s.notice = null;
  take(s.hands[seat], card);
  s.discarded = card;
  startPlay(s);
}

function startPlay(s) {
  s.phase = 'play';
  s.leader = nextSeat(s, s.dealer);
  s.turn = s.leader;
  s.trick = [];
}

function play(s, seat, card) {
  if (!legalPlays(s, seat).includes(card)) throw new Error(`card ${card} can't be played now`);
  s.notice = null;
  if (!s.seen.length) s.said = [null, null, null, null];
  take(s.hands[seat], card);
  if (s.trick.length) {
    const led = effSuit(s.trick[0].card, s.trump);
    if (effSuit(card, s.trump) !== led) s.voids[seat][led] = true;
  }
  s.trick.push({ seat, card });
  s.seen.push({ seat, card });
  if (s.trick.length < (s.sitOut === null ? 4 : 3)) { s.turn = nextSeat(s, seat); return; }

  const winner = trickWinner(s.trick, s.trump, suitFn(s.trump), powerFn(s.trump));
  s.won[winner]++;
  s.lastTrick = { plays: s.trick, winner };
  s.trick = [];
  s.leader = winner;
  s.turn = winner;
  if (s.won.reduce((a, b) => a + b, 0) === 5) score(s);
}

// ---------- scoring ----------

// Points for the side that named trump, given the tricks it took: negative
// means the defenders score that many
export function handPoints(took, alone) {
  if (took === 5) return alone ? 4 : 2;
  return took >= 3 ? 1 : -2;
}

function score(s) {
  const makers = teamOf(s.maker), defenders = 1 - makers;
  const took = s.won[s.maker] + s.won[partnerOf(s.maker)];
  const pts = handPoints(took, s.alone);
  const change = [0, 0];
  const made = [], held = [];
  let note = '';
  if (pts > 0) {
    change[makers] = pts;
    made.push({ text: took < 5 ? 'Made it' : s.alone ? 'Alone march' : 'March', pts });
    if (took === 5) note = 'March';
  } else {
    change[defenders] = -pts;
    made.push({ text: 'Euchred', pts: 0 });
    held.push({ text: 'Euchred them', pts: -pts });
    note = 'Euchred';
  }
  const parts = [
    { col: makers, what: `Made trump${s.alone ? ' alone' : ''}, took ${took}`, items: made, total: change[makers] },
    { col: defenders, what: `Defended, took ${5 - took}`, items: held, total: change[defenders] },
  ].sort((a, b) => a.col - b.col);
  s.result = { change, note, parts };
  s.history.push({ points: change, note });
  for (const t of [0, 1]) s.scores[t] += change[t];
  if (s.scores[makers] >= INFO.target || s.scores[defenders] >= INFO.target) {
    s.winner = s.scores[0] >= INFO.target ? 0 : 1;
  }
  s.phase = 'end';
  s.turn = null;
}

// ---------- display ----------

// Trump first (right bower, left bower, ace down), then the other suits
// alternating colors. Before trump is named, by suit then rank, ace high.
export function sortHand(cards, s) {
  const trump = s?.trump ?? null;
  const suitOrder = trump === null
    ? [0, 1, 3, 2]
    : [trump, ...(trump === 0 || trump === 3 ? [1, sameColor(trump), 2] : [0, sameColor(trump), 3])];
  const key = c => suitOrder.indexOf(effSuit(c, trump)) * 100 - power(c, trump);
  return cards.slice().sort((a, b) => key(a) - key(b));
}
