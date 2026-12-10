// Spades as a plain state object, so it saves as JSON after every move and a
// tool can play thousands of hands without a page. Four players in two teams,
// partners across (team = seat % 2). Each seat bids how many tricks it will
// take, or Nil for none; spades are always trump. A team that makes its bid
// scores ten a trick bid and one for each trick over (a bag); ten bags cost
// 100. First to 500 wins, and a team that falls to -200 loses.
//
// Phases: 'bid' (each seat in turn from the dealer's left), 'play', 'end'
// (the hand is scored) and 'over'.
import { SPADES, HEARTS, DIAMONDS, CLUBS, suitOf, high, deal, take, trickWinner, following } from './tricks.js';

export const INFO = { id: 'spades', name: 'Spades', seats: 4, cols: 'team', target: 500, low: false };

// A team at or below this loses the game
export const LOSE_AT = -200;
// Every ten bags cost this much
export const BAG_PENALTY = 100;

const targetOf = s => s.cfg.target || INFO.target;

export function newGame(cfg = {}, rand = Math.random) {
  const s = {
    v: 1, game: 'spades', cfg: { level: 1, ...cfg },
    scores: [0, 0], bags: [0, 0], history: [], handNo: 0,
    dealer: Math.floor(rand() * 4), winner: null,
  };
  startHand(s, rand);
  return s;
}

function startHand(s, rand) {
  s.handNo++;
  s.hands = deal(rand, 4, 13).hands.map(h => sortHand(h));
  s.bids = [null, null, null, null];
  s.trick = [];
  s.lastTrick = null;
  s.won = [0, 0, 0, 0];
  s.seen = [];
  s.voids = [0, 1, 2, 3].map(() => [false, false, false, false]);
  s.said = [null, null, null, null];
  s.broken = false;
  s.notice = null;
  s.result = null;
  s.leader = (s.dealer + 1) % 4;
  s.turn = s.leader;
  s.phase = 'bid';
}

export function waiting(s) {
  return s.phase === 'bid' || s.phase === 'play' ? [s.turn] : [];
}

export function legalPlays(s, seat) {
  if (s.phase !== 'play' || seat !== s.turn) return [];
  const hand = s.hands[seat];
  if (s.trick.length) return following(hand, suitOf(s.trick[0].card));
  // Spades can't be led until one has been played on another suit, unless
  // the leader has nothing else
  if (s.broken) return hand.slice();
  const side = hand.filter(c => suitOf(c) !== SPADES);
  return side.length ? side : hand.slice();
}

export function apply(s, seat, move) {
  if (!waiting(s).includes(seat)) throw new Error(`seat ${seat} can't act now (${s.phase})`);
  s.notice = null;
  if (s.phase === 'bid') {
    if (move?.type !== 'bid') throw new Error('expected a bid');
    placeBid(s, seat, move.bid);
  } else {
    if (move?.type !== 'play') throw new Error('expected a card to play');
    playCard(s, seat, move.card);
  }
  return s;
}

function placeBid(s, seat, bid) {
  if (!Number.isInteger(bid) || bid < 0 || bid > 13) throw new Error(`bad bid ${bid}`);
  s.bids[seat] = bid;
  s.said[seat] = bid === 0 ? 'Nil' : `Bid ${bid}`;
  if (s.bids.every(b => b !== null)) {
    s.phase = 'play';
    s.turn = s.leader = (s.dealer + 1) % 4;
  } else {
    s.turn = (seat + 1) % 4;
  }
}

function playCard(s, seat, card) {
  if (!legalPlays(s, seat).includes(card)) throw new Error(`card ${card} can't be played now`);
  take(s.hands[seat], card);
  const led = s.trick.length ? suitOf(s.trick[0].card) : null;
  if (led !== null && suitOf(card) !== led) {
    s.voids[seat][led] = true;
    if (suitOf(card) === SPADES && !s.broken) {
      s.broken = true;
      s.notice = 'Spades are broken.';
    }
  }
  s.trick.push({ seat, card });
  s.seen.push({ seat, card });
  if (s.trick.length < 4) {
    s.turn = (seat + 1) % 4;
    return;
  }
  const winner = trickWinner(s.trick, SPADES);
  s.won[winner]++;
  s.lastTrick = { plays: s.trick, winner };
  s.trick = [];
  s.leader = s.turn = winner;
  if (!s.hands[winner].length) scoreHand(s);
}

// ---------- scoring ----------

// How one team's hand scores. bids and won are by seat; bagsBefore is the
// team's bag count going in. A Nil bidder's tricks never count toward the
// partner's bid: if the Nil fails they are bags.
export function teamScore(bids, won, team, bagsBefore = 0) {
  const seats = [team, team + 2];
  const nils = seats.filter(seat => bids[seat] === 0);
  let contract = 0, toward = 0, bags = 0;
  for (const seat of seats) {
    if (bids[seat] !== 0) { contract += bids[seat]; toward += won[seat]; }
  }
  const items = [];
  if (contract > 0) {
    if (toward >= contract) {
      items.push({ text: `Contract ${contract} made`, pts: 10 * contract });
      bags += toward - contract;
    } else {
      items.push({ text: 'Set', pts: -10 * contract });
    }
  }
  for (const seat of nils) {
    if (!won[seat]) items.push({ text: `Nil by seat ${seat} made`, pts: 100, seat });
    else {
      items.push({ text: `Nil by seat ${seat} failed`, pts: -100, seat });
      bags += won[seat];
    }
  }
  if (bags) items.push({ text: bags === 1 ? '1 bag' : `${bags} bags`, pts: bags });
  let after = bagsBefore + bags;
  while (after >= 10) {
    items.push({ text: '10 bags', pts: -BAG_PENALTY });
    after -= 10;
  }
  const took = won[team] + won[team + 2];
  const said = [contract ? `Bid ${contract}` : null, ...nils.map(() => 'Nil')].filter(Boolean).join(' and ');
  return {
    items, total: items.reduce((a, it) => a + it.pts, 0), bags: after,
    contract, took, what: `${said}, took ${took}`,
  };
}

function scoreHand(s) {
  const change = [0, 0], parts = [], notes = new Set();
  for (const team of [0, 1]) {
    const r = teamScore(s.bids, s.won, team, s.bags[team]);
    change[team] = r.total;
    s.bags[team] = r.bags;
    parts.push({ col: team, what: r.what, items: r.items, total: r.total });
    for (const it of r.items) {
      if (it.text === 'Set') notes.add('Set');
      else if (it.text === '10 bags') notes.add('10 bags');
      else if (it.seat !== undefined) notes.add(it.pts > 0 ? 'Nil made' : 'Nil failed');
    }
  }
  s.scores = s.scores.map((v, team) => v + change[team]);
  const note = [...notes].join(', ');
  s.history.push({ points: change.slice(), note });
  s.result = { change, note, parts };
  s.winner = winnerOf(s.scores, targetOf(s));
  s.phase = 'end';
}

// The winning team, or null while the game goes on. Reaching the target wins
// (the higher score if both do); falling to -200 loses. An exact tie at the
// top plays another hand.
export function winnerOf(scores, target = INFO.target) {
  const [a, b] = scores;
  const up = [a >= target, b >= target];
  if (up[0] || up[1]) {
    if (up[0] && up[1]) return a === b ? null : (a > b ? 0 : 1);
    return up[0] ? 0 : 1;
  }
  const down = [a <= LOSE_AT, b <= LOSE_AT];
  if (down[0] && down[1]) return a === b ? null : (a > b ? 0 : 1);
  if (down[0]) return 1;
  if (down[1]) return 0;
  return null;
}

export function nextHand(s, rand = Math.random) {
  if (s.phase !== 'end') throw new Error(`no hand to finish (${s.phase})`);
  if (s.winner !== null) {
    s.phase = 'over';
    return s;
  }
  s.dealer = (s.dealer + 1) % 4;
  startHand(s, rand);
  return s;
}

// What a team has bid this hand: the sum of its non-Nil bids (for the page)
export function teamBid(s, team) {
  return [team, team + 2].reduce((a, seat) => a + (s.bids[seat] || 0), 0);
}

// Spades first, then hearts, clubs, diamonds so the colors alternate; low to
// high with the ace high
const SUIT_ORDER = { [SPADES]: 0, [HEARTS]: 1, [CLUBS]: 2, [DIAMONDS]: 3 };
export function sortHand(cards) {
  return cards.slice().sort((a, b) =>
    SUIT_ORDER[suitOf(a)] - SUIT_ORDER[suitOf(b)] || high(a) - high(b));
}
