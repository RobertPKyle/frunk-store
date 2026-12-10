// Hearts as a plain state object, so it saves as JSON after every move and a
// tool can play thousands of hands without a page. Four players, no partners:
// each heart taken costs a point and the queen of spades 13, unless one player
// takes all of them, when everyone else gets 26. Once someone has 100 at the
// end of a hand, the lowest score wins.
//
// Phases: 'pass' (each seat picks three cards to pass, all at the same time),
// 'play', 'end' (the hand is scored) and 'over'.
import { SPADES, HEARTS, CLUBS, suitOf, cardOf, deal, take, trickWinner, following, bySuit } from './tricks.js';

export const INFO = { id: 'hearts', name: 'Hearts', seats: 4, cols: 'seat', target: 100, low: true };

export const QUEEN = cardOf(SPADES, 12);
export const TWO_CLUBS = cardOf(CLUBS, 2);
// Who each hand passes to, as seats along: left, right, across, then a hand kept
export const PASS_TO = [1, 3, 2, 0];
export const PASS_NAMES = ['left', 'right', 'across', 'none'];
export const cardPoints = c => (c === QUEEN ? 13 : suitOf(c) === HEARTS ? 1 : 0);
const isPoints = c => c === QUEEN || suitOf(c) === HEARTS;

export function newGame(cfg = {}, rand = Math.random) {
  const s = {
    v: 1, game: 'hearts', cfg: { level: 1, ...cfg },
    scores: [0, 0, 0, 0], history: [], handNo: 0, dealer: Math.floor(rand() * 4), winner: null,
  };
  startHand(s, rand);
  return s;
}

function startHand(s, rand) {
  s.handNo++;
  s.dealer = (s.dealer + 1) % 4;
  s.hands = deal(rand, 4, 13).hands;
  s.passDir = (s.handNo - 1) % 4;
  s.passing = [null, null, null, null];   // the three cards each seat gives
  s.received = [[], [], [], []];
  s.trick = [];
  s.lastTrick = null;
  s.leader = null;
  s.won = [0, 0, 0, 0];
  s.points = [0, 0, 0, 0];      // taken this hand
  s.taken = [[], [], [], []];   // the point cards behind them
  s.seen = [];
  s.voids = [0, 1, 2, 3].map(() => [false, false, false, false]);
  s.broken = false;
  s.said = [null, null, null, null];
  s.notice = null;
  s.result = null;
  if (PASS_TO[s.passDir]) {
    s.phase = 'pass';
    s.turn = null;
  } else beginPlay(s);
}

// The two of clubs leads the first trick
function beginPlay(s) {
  s.phase = 'play';
  s.leader = s.turn = s.hands.findIndex(h => h.includes(TWO_CLUBS));
}

export function waiting(s) {
  if (s.phase === 'pass') return [0, 1, 2, 3].filter(seat => !s.passing[seat]);
  if (s.phase === 'play') return [s.turn];
  return [];
}

export const tricksDone = s => s.won[0] + s.won[1] + s.won[2] + s.won[3];

export function legalPlays(s, seat) {
  if (s.phase !== 'play' || seat !== s.turn) return [];
  return legalFrom(s.hands[seat], s.trick.length ? suitOf(s.trick[0].card) : null, tricksDone(s) === 0, s.broken);
}

// The rules of a play, apart from the state, so the bots can use them on hands
// they've imagined: follow suit; the first trick opens with the two of clubs
// and takes no points if the hand has anything else; hearts aren't led until
// one has been thrown, unless the hand holds nothing else.
export function legalFrom(hand, led, first, broken) {
  if (led === null) {
    if (first) return hand.includes(TWO_CLUBS) ? [TWO_CLUBS] : hand.slice();
    if (broken) return hand.slice();
    const other = hand.filter(c => suitOf(c) !== HEARTS);
    return other.length ? other : hand.slice();
  }
  const ok = following(hand, led);
  if (!first || suitOf(ok[0]) === led) return ok;
  const clean = ok.filter(c => !isPoints(c));
  if (clean.length) return clean;
  const hearts = ok.filter(c => c !== QUEEN);
  return hearts.length ? hearts : ok;
}

export function apply(s, seat, move) {
  s.notice = null;
  if (move.type === 'pass') return passCards(s, seat, move.cards);
  if (move.type === 'play') return playCard(s, seat, move.card);
  throw new Error(`no move ${move.type} in hearts`);
}

function passCards(s, seat, cards) {
  if (s.phase !== 'pass' || s.passing[seat]) throw new Error('not passing now');
  if (cards?.length !== 3 || new Set(cards).size !== 3 || !cards.every(c => s.hands[seat].includes(c))) {
    throw new Error('pass three cards from the hand');
  }
  s.passing[seat] = cards.slice();
  if (s.passing.some(p => !p)) return;
  // everyone has chosen: the cards change hands together
  for (let from = 0; from < 4; from++) for (const c of s.passing[from]) take(s.hands[from], c);
  for (let from = 0; from < 4; from++) {
    const to = (from + PASS_TO[s.passDir]) % 4;
    s.hands[to].push(...s.passing[from]);
    s.received[to] = s.passing[from].slice();
  }
  beginPlay(s);
}

function playCard(s, seat, card) {
  if (!legalPlays(s, seat).includes(card)) throw new Error(`card ${card} can't be played now`);
  take(s.hands[seat], card);
  if (s.trick.length) {
    const led = suitOf(s.trick[0].card);
    if (suitOf(card) !== led) s.voids[seat][led] = true;
  }
  s.trick.push({ seat, card });
  s.seen.push({ seat, card });
  if (suitOf(card) === HEARTS && !s.broken) {
    s.broken = true;
    if (s.trick.length > 1) s.notice = 'Hearts are broken.';
  }
  if (s.trick.length < 4) {
    s.turn = (seat + 1) % 4;
    return;
  }
  const winner = trickWinner(s.trick, -1);
  for (const p of s.trick) {
    if (!isPoints(p.card)) continue;
    s.points[winner] += cardPoints(p.card);
    s.taken[winner].push(p.card);
  }
  s.won[winner]++;
  s.lastTrick = { plays: s.trick, winner };
  s.trick = [];
  s.leader = s.turn = winner;
  if (!s.hands[winner].length) scoreHand(s);
}

function scoreHand(s) {
  const moon = s.points.indexOf(26);
  const change = moon < 0 ? s.points.slice() : [0, 1, 2, 3].map(seat => (seat === moon ? 0 : 26));
  for (let seat = 0; seat < 4; seat++) s.scores[seat] += change[seat];
  const parts = [0, 1, 2, 3].map(seat => {
    const hearts = s.taken[seat].filter(c => c !== QUEEN).length;
    const items = [];
    if (moon === seat) items.push({ text: 'Shot the moon: 26 to everyone else', pts: 0 });
    else if (moon >= 0) items.push({ text: 'Moon shot against you', pts: 26 });
    else {
      if (hearts) items.push({ text: hearts === 1 ? '1 heart' : `${hearts} hearts`, pts: hearts });
      if (s.taken[seat].includes(QUEEN)) items.push({ text: 'Queen of spades', pts: 13 });
    }
    const what = s.won[seat] === 1 ? '1 trick' : `${s.won[seat]} tricks`;
    return { col: seat, what, cards: bySuit(s.taken[seat]), items, total: change[seat] };
  });
  s.result = { change, parts, moon: moon < 0 ? null : moon, note: moon < 0 ? '' : 'moon' };
  s.history.push({ points: change, note: moon < 0 ? '' : 'Moon' });
  s.phase = 'end';
  s.turn = null;
  // At 100 the lowest score wins; a tie for lowest plays on
  if (Math.max(...s.scores) >= INFO.target) {
    const low = Math.min(...s.scores);
    if (s.scores.filter(x => x === low).length === 1) s.winner = s.scores.indexOf(low);
  }
}

export function nextHand(s, rand = Math.random) {
  if (s.phase !== 'end') return;
  if (s.winner !== null) { s.phase = 'over'; return; }
  startHand(s, rand);
}

export const sortHand = cards => bySuit(cards);
