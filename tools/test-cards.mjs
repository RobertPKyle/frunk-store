// Checks apps/cards' four games without a browser: the rules and scoring, a few
// thousand hands played by bots alone, and each bot level against the one below.
//
//   node tools/test-cards.mjs               # everything
//   GAME=hearts node tools/test-cards.mjs   # one game (hearts, spades, euchre, cribbage)
//   HANDS=4000 node tools/test-cards.mjs    # more hands in the level comparisons
//
// Everything takes about 4 minutes at the default HANDS=2000 (Spades about 2
// of them); HANDS=300 is a quick run, but its level comparisons are rougher.
import * as hearts from '../apps/cards/hearts.js';
import * as heartsBot from '../apps/cards/hearts-bot.js';
import * as crib from '../apps/cards/cribbage.js';
import { chooseMove as cribMove } from '../apps/cards/cribbage-bot.js';
import * as euchreRules from '../apps/cards/euchre.js';
import * as euchreBot from '../apps/cards/euchre-bot.js';
import * as spadesRules from '../apps/cards/spades.js';
import * as spadesBot from '../apps/cards/spades-bot.js';
import { cardOf, suitOf, rankOf, fullDeck, shuffled, trickWinner } from '../apps/cards/tricks.js';

let failed = 0, passed = 0;
const fail = msg => { failed++; console.log(`FAIL ${msg}`); };
const ok = () => { passed++; };
const log = line => console.log(`  ${line}`);
const HANDS = Number(process.env.HANDS || 2000);
const only = process.env.GAME;

// A repeatable random number source (the same mulberry32 as apps/_shared/cards.js)
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Cards as text: "QS 10H AC 2D"
const C = text => text.trim().split(/\s+/).map(w => {
  const suit = 'SHDC'.indexOf(w.at(-1));
  const r = w.slice(0, -1);
  const rank = r === 'A' ? 1 : r === 'J' ? 11 : r === 'Q' ? 12 : r === 'K' ? 13 : Number(r);
  if (suit < 0 || !(rank >= 1 && rank <= 13)) throw new Error(`bad card ${w}`);
  return cardOf(suit, rank);
});
const same = (a, b) => [...a].sort((x, y) => x - y).join() === [...b].sort((x, y) => x - y).join();
function expectEq(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) ok();
  else fail(`${name}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
}
function expectThrow(name, fn) {
  try { fn(); fail(`${name}: no error`); } catch { ok(); }
}
// The mean of a list and its standard error
function meanErr(xs) {
  const n = xs.length, mean = xs.reduce((a, b) => a + b, 0) / n;
  const v = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1);
  return { mean, err: Math.sqrt(v / n) };
}
const fmt = x => `${x >= 0 ? '+' : ''}${x.toFixed(2)}`;
// Times each bot decision, so the slowest can be reported per level
const slowest = [0, 0, 0];
function timed(level, fn) {
  const t0 = performance.now();
  const out = fn();
  const ms = performance.now() - t0;
  if (ms > slowest[level]) slowest[level] = ms;
  return out;
}

// Runs fn with the clock held still. bestBySampling stops after some
// milliseconds, so on a busy machine a bot asked the same thing twice may get
// through fewer samples and choose another card, without having peeked.
function clockHeld(fn) {
  const at = performance.now();
  performance.now = () => at;
  try { return fn(); } finally { delete performance.now; }
}

// A bot must make the same choice whatever the cards it can't see: shuffle
// those among their places and ask again with the same random numbers.
// scramble(state) changes a copy in place; ask(state, level) is the bot's answer.
function fairCheck(s, seat, scramble, ask) {
  const answer = (t, level) => JSON.stringify(clockHeld(() => ask(t, level)));
  for (const level of [0, 1, 2]) {
    const want = answer(structuredClone(s), level);
    for (let i = 0; i < 3; i++) {
      const t = structuredClone(s);
      scramble(t);
      if (answer(t, level) !== want) return false;
    }
  }
  return true;
}
// Deals the cards of these seats' hands among them again, same sizes,
// leaving in place the cards pinned(card) says the bot knows about
function scrambleHands(t, seats, r, pinned = () => false) {
  const pool = [];
  for (const seat of seats) for (const c of t.hands[seat]) if (!pinned(c)) pool.push(c);
  for (let k = pool.length - 1; k > 0; k--) { const j = Math.floor(r() * (k + 1)); [pool[k], pool[j]] = [pool[j], pool[k]]; }
  for (const seat of seats) t.hands[seat] = t.hands[seat].map(c => (pinned(c) ? c : pool.pop()));
}

// ---------- shared ----------
{
  const plays = cards => C(cards).map((card, i) => ({ seat: i, card }));
  expectEq('trick: highest of the suit led', trickWinner(plays('5H KH 2S AD'), -1), 1);
  expectEq('trick: a trump beats the suit led', trickWinner(plays('5H KH 2S AD'), 0), 2);
  expectEq('trick: the highest trump', trickWinner(plays('5H 3S 2S AH'), 0), 1);
  expectEq('trick: the ace is high', trickWinner(plays('KD AD QD 2D'), -1), 1);
}

// ---------- Hearts ----------
function testHearts() {
  const { legalFrom, QUEEN, TWO_CLUBS } = hearts;
  // the first trick
  expectEq('hearts: two of clubs leads', legalFrom(C('2C 5C AH QS'), null, true, false), C('2C'));
  expectEq('hearts: no points on the first trick', same(legalFrom(C('AH QS 5D 9D'), 3, true, false), C('5D 9D')), true);
  expectEq('hearts: first trick, only points: a heart, not the queen', same(legalFrom(C('AH QS 5H'), 3, true, false), C('AH 5H')), true);
  expectEq('hearts: first trick, only the queen', legalFrom(C('QS'), 3, true, false), C('QS'));
  expectEq('hearts: follow suit on the first trick', same(legalFrom(C('3C KC AH'), 3, true, false), C('3C KC')), true);
  // leading
  expectEq('hearts: no heart lead before they break', same(legalFrom(C('2H 5H QS 4D'), null, false, false), C('QS 4D')), true);
  expectEq('hearts: hearts lead once broken', same(legalFrom(C('2H 5H QS 4D'), null, false, true), C('2H 5H QS 4D')), true);
  expectEq('hearts: only hearts may lead hearts', same(legalFrom(C('2H 5H'), null, false, false), C('2H 5H')), true);
  expectEq('hearts: out of the suit led, anything', same(legalFrom(C('2H QS 4D'), 3, false, false), C('2H QS 4D')), true);

  // passing goes left, right, across, then no pass
  {
    const s = hearts.newGame({ level: 1 }, rng(1));
    const before = s.hands.map(h => h.slice());
    const given = [0, 1, 2, 3].map(seat => before[seat].slice(0, 3));
    for (let seat = 0; seat < 4; seat++) hearts.apply(s, seat, { type: 'pass', cards: given[seat] });
    expectEq('hearts: first pass goes left', same(s.received[1], given[0]) && same(s.received[0], given[3]), true);
    expectEq('hearts: passed cards change hands', s.hands[1].includes(given[0][0]) && !s.hands[0].includes(given[0][0]), true);
    expectEq('hearts: two of clubs has the lead', s.hands[s.turn].includes(TWO_CLUBS), true);
    expectThrow('hearts: no second pass', () => hearts.apply(s, 0, { type: 'pass', cards: s.hands[0].slice(0, 3) }));
    expectThrow('hearts: only the two of clubs leads', () => hearts.apply(s, s.turn, { type: 'play', card: s.hands[s.turn].find(c => c !== TWO_CLUBS) }));
    const dirs = [];
    const t = hearts.newGame({ level: 1 }, rng(2));
    for (let h = 0; h < 5; h++) {
      dirs.push(t.phase === 'pass' ? hearts.PASS_NAMES[t.passDir] : 'none');
      t.phase = 'end';
      hearts.nextHand(t, rng(h));
    }
    expectEq('hearts: pass rotation', dirs, ['left', 'right', 'across', 'none', 'left']);
  }

  // scoring a hand, the moon and the end of the game
  {
    const play = (s, setTaken) => {
      // finish a hand with chosen point cards taken, by playing out a rigged last trick
      s.phase = 'play';
      s.hands = [C('2D'), C('3D'), C('4D'), C('5D')];
      s.won = [3, 3, 3, 3];
      s.trick = [];
      s.turn = s.leader = 0;
      s.broken = true;
      s.points = [0, 0, 0, 0];
      s.taken = [[], [], [], []];
      setTaken(s);
      for (let seat = 0; seat < 4; seat++) hearts.apply(s, seat, { type: 'play', card: s.hands[seat][0] });
    };
    const s = hearts.newGame({ level: 1 }, rng(3));
    play(s, t => { t.points = [5, 13, 8, 0]; t.taken = [C('2H 3H 4H 5H 6H'), C('QS'), C('7H 8H 9H 10H JH QH KH AH'), []]; });
    expectEq('hearts: points as taken', s.result.change, [5, 13, 8, 0]);
    expectEq('hearts: queen line', s.result.parts[1].items.map(i => i.text), ['Queen of spades']);
    const m = hearts.newGame({ level: 1 }, rng(4));
    play(m, t => { t.points = [0, 0, 26, 0]; });
    expectEq('hearts: shooting the moon gives the others 26', m.result.change, [26, 26, 0, 26]);
    expectEq('hearts: moon noted', m.history[0].note, 'Moon');
    const end = hearts.newGame({ level: 1 }, rng(5));
    end.scores = [90, 80, 40, 99];
    play(end, t => { t.points = [13, 5, 4, 4]; });
    expectEq('hearts: game ends at 100 and the lowest wins', end.winner, 2);
    hearts.nextHand(end);
    expectEq('hearts: then the game is over', end.phase, 'over');
    const tie = hearts.newGame({ level: 1 }, rng(6));
    tie.scores = [95, 40, 40, 60];
    play(tie, t => { t.points = [10, 0, 0, 16]; });
    expectEq('hearts: a tie for lowest plays on', tie.winner, null);
  }

  // fair play: a bot decides the same whatever the cards it can't see are
  {
    const r = rng(7);
    let checked = 0;
    for (let g = 0; g < 30; g++) {
      const s = hearts.newGame({ level: 2 }, r);
      for (let seat = 0; seat < 4; seat++) hearts.apply(s, seat, heartsBot.chooseMove(s, seat, 1, r));
      const stop = 1 + Math.floor(r() * 40);
      for (let i = 0; i < stop && s.phase === 'play'; i++) hearts.apply(s, s.turn, heartsBot.chooseMove(s, s.turn, 1, r));
      if (s.phase !== 'play') continue;
      const seat = s.turn;
      // the cards it passed stay where it knows they are
      const kept = (seat + hearts.PASS_TO[s.passDir]) % 4;
      const scramble = t => scrambleHands(t, [0, 1, 2, 3].filter(x => x !== seat), r, c => t.passing[seat]?.includes(c) && t.hands[kept].includes(c));
      if (!fairCheck(s, seat, scramble, (t, level) => heartsBot.chooseMove(t, seat, level, rng(g)))) fail(`hearts: a bot's choice depends on hidden cards (game ${g})`);
      else checked++;
    }
    if (checked < 10) fail(`hearts: only ${checked} fairness checks ran`); else ok();
  }

  // bots alone, every level, every card accounted for
  const playHand = (s, levels, r) => {
    let steps = 0;
    while (s.phase === 'pass' || s.phase === 'play') {
      if (++steps > 200) throw new Error('hand did not finish');
      for (const seat of hearts.waiting(s)) {
        const move = timed(levels[seat], () => heartsBot.chooseMove(s, seat, levels[seat], r));
        hearts.apply(s, seat, move);
        const count = s.hands.reduce((a, h) => a + h.length, 0) + s.seen.length;
        if (count !== 52) throw new Error(`${count} cards after a move`);
      }
    }
  };
  {
    const r = rng(11);
    let hands = 0, moons = 0, games = 0;
    try {
      while (hands < 1200) {
        const s = hearts.newGame({ level: 1 }, r);
        while (s.phase !== 'over') {
          playHand(s, [0, 1, 2, 3].map(() => Math.floor(r() * 3)), r);
          hands++;
          if (s.result.moon !== null) moons++;
          if (s.result.change.reduce((a, b) => a + b, 0) !== (s.result.moon === null ? 26 : 78)) throw new Error('points do not add up');
          hearts.nextHand(s, r);
        }
        games++;
      }
      ok();
    } catch (e) { fail(`hearts bots: ${e.message}`); }
    log(`hearts: ${hands} hands in ${games} games by mixed bots, ${moons} moons shot`);
  }

  // one stronger seat among three weaker ones: its points a hand against the table's average
  const compare = (strong, weak) => {
    const r = rng(1000 + strong * 10 + weak);
    const diffs = [];
    for (let n = 0; n < HANDS; n++) {
      const s = hearts.newGame({ level: weak }, r);
      const seat = n % 4;
      const levels = [weak, weak, weak, weak];
      levels[seat] = strong;
      playHand(s, levels, r);
      const c = s.result.change;
      diffs.push(c[seat] - (c[0] + c[1] + c[2] + c[3] - c[seat]) / 3);
    }
    return meanErr(diffs);
  };
  for (const [strong, weak] of [[1, 0], [2, 1]]) {
    const { mean, err } = compare(strong, weak);
    log(`hearts: level ${strong} in a table of level ${weak}: ${fmt(mean)} ±${err.toFixed(2)} points a hand against the others' average (lower is better)`);
    if (mean > -2 * err) fail(`hearts: level ${strong} should take fewer points than level ${weak}`); else ok();
  }
  log(`hearts: slowest decision ${slowest.map((ms, l) => `${['Easy', 'Normal', 'Hard'][l]} ${ms.toFixed(1)} ms`).join(', ')}`);
}

// ---------- Euchre ----------

function testEuchre({ ok, fail, rng, log, HANDS = 2000 }) {
  const { INFO, DECK, newGame, waiting, legalPlays, apply, nextHand, sortHand, effSuit, power, bidMoves, handPoints } = euchreRules;
  const { chooseMove } = euchreBot;
  const S = 0, H = 1, D = 2, C = 3;
  const card = (suit, rank) => cardOf(suit, rank);
  const check = (cond, msg) => (cond ? ok() : fail(`euchre: ${msg}`));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const sameSet = (a, b) => same(a.slice().sort((x, y) => x - y), b.slice().sort((x, y) => x - y));
  const throws = fn => { try { fn(); return false; } catch { return true; } };
  const winner = (plays, trump) => trickWinner(plays, trump, c => effSuit(c, trump), c => power(c, trump));

  // ---------- bowers and tricks ----------
  const RIGHT_H = card(H, 11), LEFT_H = card(D, 11), ACE_H = card(H, 1);
  check(effSuit(LEFT_H, H) === H && effSuit(LEFT_H, S) === D && effSuit(LEFT_H, D) === D, 'left bower is a trump only under its color');
  check(power(RIGHT_H, H) > power(LEFT_H, H) && power(LEFT_H, H) > power(ACE_H, H), 'right > left > ace of trump');
  check(winner([{ seat: 0, card: ACE_H }, { seat: 1, card: LEFT_H }, { seat: 2, card: RIGHT_H }, { seat: 3, card: card(H, 13) }], H) === 2, 'right bower takes the trick');
  check(winner([{ seat: 0, card: ACE_H }, { seat: 1, card: LEFT_H }, { seat: 2, card: card(H, 13) }, { seat: 3, card: card(H, 9) }], H) === 1, 'left bower beats the ace of trump');
  check(winner([{ seat: 0, card: card(C, 9) }, { seat: 1, card: card(C, 1) }, { seat: 2, card: card(S, 1) }, { seat: 3, card: card(C, 10) }], H) === 1, 'highest of the suit led, off-suit ace loses');
  check(winner([{ seat: 0, card: card(C, 1) }, { seat: 1, card: card(H, 9) }, { seat: 2, card: card(C, 13) }, { seat: 3, card: card(S, 1) }], H) === 1, 'nine of trump beats the ace led');
  check(winner([{ seat: 0, card: card(D, 1) }, { seat: 1, card: LEFT_H }, { seat: 2, card: card(D, 13) }], H) === 1, 'left bower trumps a diamond lead');
  check(winner([{ seat: 0, card: card(D, 9) }, { seat: 1, card: LEFT_H }, { seat: 2, card: card(D, 10) }, { seat: 3, card: card(D, 1) }], S) === 3, 'with spades trump the jack of diamonds is just a diamond');

  // A state in play with chosen hands, trump hearts, seat 0 to lead
  function playState(hands, trump = H, extra = {}) {
    const s = newGame({ level: 1 }, rng(1));
    Object.assign(s, {
      phase: 'play', trump, maker: 0, alone: false, sitOut: null, dealer: 3, leader: 0, turn: 0,
      hands: hands.map(h => h.slice()), trick: [], seen: [], won: [0, 0, 0, 0], said: [null, null, null, null], ...extra,
    });
    return s;
  }
  {
    // the left bower is not a diamond: with a diamond in hand it must be played
    const s = playState([[card(D, 13), card(S, 9)], [LEFT_H, card(D, 9), card(S, 10)], [card(D, 10)], [card(D, 12)]]);
    apply(s, 0, { type: 'play', card: card(D, 13) });
    check(same(legalPlays(s, 1), [card(D, 9)]), `left bower can't follow its printed suit (${legalPlays(s, 1)})`);
    check(throws(() => apply(s, 1, { type: 'play', card: LEFT_H })), 'playing the left bower on a diamond lead with a diamond is refused');
  }
  {
    // holding only the left bower among diamonds: void in diamonds, so anything goes, and it trumps
    const s = playState([[card(D, 13)], [LEFT_H, card(S, 10), card(C, 9)], [card(D, 10)], [card(D, 12)]]);
    apply(s, 0, { type: 'play', card: card(D, 13) });
    check(sameSet(legalPlays(s, 1), [LEFT_H, card(S, 10), card(C, 9)]), 'left bower alone is no diamond to follow with');
    apply(s, 1, { type: 'play', card: LEFT_H });
    check(s.voids[1][D] === true && s.voids[1][H] === false, 'playing the left bower on diamonds shows a diamond void');
    apply(s, 2, { type: 'play', card: card(D, 10) });
    apply(s, 3, { type: 'play', card: card(D, 12) });
    check(s.lastTrick.winner === 1 && s.won[1] === 1 && s.turn === 1, 'the left bower trumped the diamond trick and leads next');
  }
  {
    // when trump is led the left bower must follow
    const s = playState([[card(H, 9)], [LEFT_H, card(D, 9), card(S, 10)], [card(D, 10)], [card(D, 12)]]);
    apply(s, 0, { type: 'play', card: card(H, 9) });
    check(same(legalPlays(s, 1), [LEFT_H]), 'the left bower follows a trump lead');
    check(same(legalPlays(s, 2), []), 'only the seat in turn plays');
  }

  // ---------- bidding ----------
  // A fresh hand with the dealer and up card chosen
  function fresh(dealer, cfg = {}, seed = 3) {
    const s = newGame({ level: 1, ...cfg }, rng(seed));
    s.dealer = dealer;
    s.turn = (dealer + 1) % 4;
    return s;
  }
  {
    const s = fresh(3);
    const up = s.up;
    check(s.phase === 'order' && same(waiting(s), [0]) && s.round === 1, 'round one starts left of the dealer');
    apply(s, 0, { type: 'pass' });
    check(s.said[0] === 'Pass' && s.turn === 1, 'a pass moves round the table');
    apply(s, 1, { type: 'order', alone: false });
    check(s.trump === Math.floor(up / 13) && s.maker === 1 && s.said[1] === 'Order up', 'ordering up names the up card\'s suit');
    check(s.phase === 'discard' && s.turn === 3 && s.hands[3].length === 6 && s.hands[3].includes(up) && s.pickedUp, 'the dealer picks up the up card');
    check(sameSet(legalPlays(s, 3), s.hands[3]) && legalPlays(s, 0).length === 0, 'any of the dealer\'s six may be discarded');
    check(throws(() => apply(s, 3, { type: 'discard', card: s.hands[0][0] })), 'discarding a card not held is refused');
    apply(s, 3, { type: 'discard', card: up });
    check(s.hands[3].length === 5 && !s.hands[3].includes(up) && s.discarded === up, 'the dealer may discard the up card itself');
    check(s.phase === 'play' && s.turn === 0 && s.leader === 0, 'left of the dealer leads');
  }
  {
    const s = fresh(1);
    for (const seat of [2, 3, 0]) apply(s, seat, { type: 'pass' });
    apply(s, 1, { type: 'order', alone: false });
    check(s.said[1] === 'Pick up' && s.phase === 'discard' && s.turn === 1, 'the dealer picks it up itself');
  }
  {
    const s = fresh(0);
    const turned = Math.floor(s.up / 13);
    for (const seat of [1, 2, 3, 0]) apply(s, seat, { type: 'pass' });
    check(s.phase === 'call' && s.round === 2 && s.turnedDown === turned && s.turn === 1 && !s.pickedUp, 'four passes turn the up card down');
    check(throws(() => apply(s, 1, { type: 'call', suit: turned, alone: false })), 'the turned-down suit can\'t be named');
    check(!bidMoves(s, 1).some(m => m.suit === turned), 'bid list leaves out the turned-down suit');
    const other = (turned + 1) % 4;
    apply(s, 1, { type: 'pass' });
    apply(s, 2, { type: 'call', suit: other, alone: false });
    check(s.trump === other && s.maker === 2 && s.said[2] === ['Spades', 'Hearts', 'Diamonds', 'Clubs'][other], 'round two names a suit');
    check(s.phase === 'play' && s.hands[0].length === 5 && s.turn === 1, 'round two has no pick-up and play starts left of the dealer');
  }
  {
    // stick the dealer off: thrown in
    const s = fresh(2, { stick: false });
    const hand1 = s.handNo;
    for (let i = 0; i < 8; i++) apply(s, (3 + i) % 4, { type: 'pass' });
    check(s.dealer === 3 && s.phase === 'order' && s.turn === 0 && s.handNo === hand1 + 1, 'all passing twice deals again with the next dealer');
    check(s.notice === 'Everyone passed. New deal.' && s.history.length === 0 && same(s.scores, [0, 0]), 'thrown-in hand: notice, no score row');
    check(s.hands.every(h => h.length === 5) && s.said.every(x => x === null), 'the new deal is fresh');
    apply(s, 0, { type: 'pass' });
    check(s.notice === null, 'the next move clears the notice');
  }
  {
    // stick the dealer on
    const s = fresh(2, { stick: true });
    for (let i = 0; i < 7; i++) apply(s, (3 + i) % 4, { type: 'pass' });
    check(s.turn === 2 && throws(() => apply(s, 2, { type: 'pass' })), 'a stuck dealer can\'t pass');
    check(!bidMoves(s, 2).some(m => m.type === 'pass'), 'no pass in a stuck dealer\'s bids');
    const suit = (s.turnedDown + 2) % 4;
    apply(s, 2, { type: 'call', suit, alone: false });
    check(s.trump === suit && s.phase === 'play', 'the stuck dealer names trump');
  }

  // ---------- going alone ----------
  {
    // seat 0 holds the five top spades, orders the nine of spades alone; dealer 3
    const s = fresh(3);
    const top = [card(S, 11), card(C, 11), card(S, 1), card(S, 13), card(S, 12)];
    const rest = shuffled(DECK.filter(c => !top.includes(c) && c !== card(S, 9)), rng(5));
    s.hands = [top, rest.slice(0, 5), rest.slice(5, 10), rest.slice(10, 15)];
    s.up = card(S, 9);
    s.kitty = rest.slice(15);
    apply(s, 0, { type: 'order', alone: true });
    check(s.alone && s.sitOut === 2 && s.said[0] === 'Order up alone' && s.phase === 'discard', 'alone: partner sits out, dealer still picks up');
    apply(s, 3, { type: 'discard', card: s.hands[3][0] });
    let sizes = true, sat = false;
    while (s.phase === 'play') {
      const seat = s.turn;
      if (seat === 2) sat = true;
      const before = s.trick.length;
      apply(s, seat, { type: 'play', card: legalPlays(s, seat)[0] });
      if (before === 2 && s.trick.length !== 0) sizes = false;
      if (s.lastTrick && s.lastTrick.plays.length !== 3) sizes = false;
    }
    check(!sat && s.hands[2].length === 5, 'the partner of a lone maker never plays');
    check(sizes, 'a lone hand has three-card tricks');
    check(s.won[0] === 5 && same(s.result.change, [4, 0]) && same(s.scores, [4, 0]), `alone march scores 4 (${s.result.change})`);
    check(s.result.parts[0].items[0].text === 'Alone march' && s.history[0].note === 'March', 'alone march is described');
  }
  {
    // a lone maker whose partner deals: the up card stays put, no discard
    const s = fresh(2);
    apply(s, 3, { type: 'pass' });
    apply(s, 0, { type: 'order', alone: true });
    check(s.sitOut === 2 && s.phase === 'play' && !s.pickedUp && s.hands[2].length === 5, 'dealer sitting out doesn\'t pick up');
    check(s.turn === 3, 'left of a sitting-out dealer leads');
  }

  // ---------- scoring ----------
  check(handPoints(3, false) === 1 && handPoints(4, true) === 1 && handPoints(5, false) === 2 && handPoints(5, true) === 4 && handPoints(2, false) === -2 && handPoints(0, true) === -2, 'points by tricks');
  {
    // seat 1 orders the nine of spades into seat 0's five top spades: euchred
    const s = fresh(0);
    const top = [card(S, 11), card(C, 11), card(S, 1), card(S, 13), card(S, 12)];
    const rest = shuffled(DECK.filter(c => !top.includes(c) && c !== card(S, 9)), rng(6));
    s.hands = [top, rest.slice(0, 5), rest.slice(5, 10), rest.slice(10, 15)];
    s.up = card(S, 9);
    s.kitty = rest.slice(15);
    apply(s, 1, { type: 'order', alone: false });
    apply(s, 0, { type: 'discard', card: card(S, 9) });
    while (s.phase === 'play') apply(s, s.turn, { type: 'play', card: legalPlays(s, s.turn)[0] });
    check(s.won[0] + s.won[2] >= 3 && same(s.result.change, [2, 0]) && s.result.note === 'Euchred', `euchre scores 2 for the defenders (${s.result.change})`);
    const def = s.result.parts.find(p => p.col === 0), mk = s.result.parts.find(p => p.col === 1);
    check(def.items[0].text === 'Euchred them' && def.total === 2 && mk.total === 0 && mk.what.startsWith('Made trump'), 'euchre parts');
    check(same(s.history.at(-1), { points: [2, 0], note: 'Euchred' }), 'euchre history row');
  }
  {
    // a march short of 10 goes on to the next deal
    const top = [card(S, 11), card(C, 11), card(S, 1), card(S, 13), card(S, 12)];
    const rest = DECK.filter(c => !top.includes(c) && c !== card(S, 9));
    const s = fresh(0);
    s.scores = [9, 3];
    s.hands = [rest.slice(0, 5), top.slice(), rest.slice(5, 10), rest.slice(10, 15)];
    s.up = card(S, 9);
    s.kitty = rest.slice(15);
    apply(s, 1, { type: 'order', alone: false });
    apply(s, 0, { type: 'discard', card: s.hands[0][0] });
    while (s.phase === 'play') apply(s, s.turn, { type: 'play', card: legalPlays(s, s.turn)[0] });
    check(same(s.scores, [9, 5]) && s.winner === null && s.result.parts[1].items[0].text === 'March', `march scores 2 (${s.scores})`);
    nextHand(s, rng(1));
    check(s.phase === 'order' && s.dealer === 1 && s.handNo === 2 && s.result === null, 'nextHand deals on with the next dealer');
    // a side reaching 10 wins
    const g = fresh(0);
    g.scores = [9, 0];
    g.hands = [top.slice(), rest.slice(0, 5), rest.slice(5, 10), rest.slice(10, 15)];
    g.up = card(S, 9);
    g.kitty = rest.slice(15);
    apply(g, 1, { type: 'pass' });
    apply(g, 2, { type: 'order', alone: false });
    apply(g, 0, { type: 'discard', card: card(S, 9) });
    while (g.phase === 'play') apply(g, g.turn, { type: 'play', card: legalPlays(g, g.turn)[0] });
    check(same(g.scores, [11, 0]) && g.winner === 0 && g.phase === 'end' && same(waiting(g), []), 'a side reaching 10 wins');
    nextHand(g, rng(1));
    check(g.phase === 'over' && same(waiting(g), []), 'then the game is over');
  }

  // ---------- display order ----------
  {
    const hand = [card(H, 9), LEFT_H, card(C, 1), RIGHT_H, card(S, 13), card(D, 10)];
    check(same(sortHand(hand, { trump: H }), [RIGHT_H, LEFT_H, card(H, 9), card(S, 13), card(D, 10), card(C, 1)]), 'sorted with hearts trump');
    check(same(sortHand(hand, { trump: null }), [card(S, 13), RIGHT_H, card(H, 9), card(C, 1), LEFT_H, card(D, 10)]), 'sorted before trump');
    check(INFO.id === 'euchre' && INFO.seats === 4 && INFO.target === 10 && DECK.length === 24, 'INFO and deck');
  }

  // ---------- bots in every seat ----------
  // every card in exactly one place
  function conservation(s) {
    const all = [...s.hands.flat(), ...s.seen.map(p => p.card), ...s.kitty];
    if (s.discarded !== null) all.push(s.discarded);
    if (!s.pickedUp) all.push(s.up);
    if (all.length !== 24) return `${all.length} cards`;
    if (!sameSet(all, DECK)) return 'cards lost or doubled';
    return null;
  }
  const times = [[], [], []];   // decision times by level, after the first few hands warm up
  function soak(levels, cfg, games, seed) {
    const rand = rng(seed);
    let hands = 0, thrown = 0, alone = 0, euchres = 0, bad = null;
    for (let g = 0; g < games && !bad; g++) {
      const s = newGame({ level: levels[0], ...cfg }, rand);
      let moves = 0;
      while (s.phase !== 'over' && !bad) {
        if (++moves > 5000) { bad = 'game did not finish'; break; }
        if (s.phase === 'end') {
          hands++;
          if (s.alone) alone++;
          if (s.result.note === 'Euchred') euchres++;
          const sum = s.history.reduce((a, r) => [a[0] + r.points[0], a[1] + r.points[1]], [0, 0]);
          if (!same(sum, s.scores)) bad = 'history does not add up to the scores';
          nextHand(s, rand);
          continue;
        }
        const seat = waiting(s)[0];
        const lv = levels[seat];
        const t0 = performance.now();
        let move;
        try { move = chooseMove(s, seat, lv, rand); } catch (e) { bad = `level ${lv} crashed: ${e.stack}`; break; }
        const dt = performance.now() - t0;
        if (hands > 10) times[lv].push(dt);
        if (s.phase === 'play' && !legalPlays(s, seat).includes(move.card)) { bad = `level ${lv} chose an illegal card`; break; }
        const handNo = s.handNo;
        try { apply(s, seat, move); } catch (e) { bad = `level ${lv} illegal move ${JSON.stringify(move)} in ${s.phase}: ${e.message}`; break; }
        if (s.handNo !== handNo) thrown++;
        bad = conservation(s);
      }
    }
    if (bad) fail(`euchre soak ${levels}: ${bad}`); else ok();
    return { hands, thrown, alone, euchres };
  }
  for (const [levels, cfg, games] of [
    [[0, 0, 0, 0], {}, 150], [[1, 1, 1, 1], {}, 150], [[2, 2, 2, 2], { stick: true }, 60],
    [[0, 1, 2, 1], { stick: false }, 60], [[2, 0, 1, 0], { stick: true }, 60],
  ]) {
    const r = soak(levels, cfg, games, 100 + levels.join('').length + levels[0] * 7 + levels[1]);
    log(`  euchre levels ${levels.join('')}${cfg.stick ? ' stick' : ''}: ${r.hands} hands, ${r.thrown} thrown in, ${(100 * r.alone / r.hands).toFixed(1)}% alone, ${(100 * r.euchres / r.hands).toFixed(1)}% euchred`);
  }

  // ---------- fair play: hidden cards don't change a bot's move ----------
  {
    const rand = rng(77);
    let tested = 0, differ = null;
    for (let g = 0; g < 40 && !differ; g++) {
      const s = newGame({ level: 2 }, rand);
      while (s.phase !== 'end' && !differ) {
        const seat = s.turn;
        for (const lv of [0, 1, 2]) {
          const t = structuredClone(s);
          // gather every card this seat can't see and deal them back at random
          const keepUp = t.pickedUp && seat !== t.dealer;
          const pool = [...t.kitty];
          if (seat !== t.dealer && t.discarded !== null && !(keepUp && t.discarded === t.up)) pool.push(t.discarded);
          const sizes = [];
          for (let o = 0; o < 4; o++) {
            if (o === seat) continue;
            const hidden = t.hands[o].filter(c => !(keepUp && o === t.dealer && c === t.up));
            sizes[o] = hidden.length;
            pool.push(...hidden);
            t.hands[o] = t.hands[o].filter(c => !hidden.includes(c));
          }
          const mixed = shuffled(pool, rand);
          for (let o = 0; o < 4; o++) if (o !== seat) t.hands[o].push(...mixed.splice(0, sizes[o]));
          if (seat !== t.dealer && t.discarded !== null && !(keepUp && t.discarded === t.up)) t.discarded = mixed.pop();
          t.kitty = mixed;
          const a = clockHeld(() => chooseMove(s, seat, lv, rng(1000 + tested)));
          const b = clockHeld(() => chooseMove(t, seat, lv, rng(1000 + tested)));
          tested++;
          if (!same(a, b)) differ = `level ${lv} in ${s.phase}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
        }
        apply(s, seat, chooseMove(s, seat, 1, rand));
      }
    }
    if (differ) fail(`euchre: a bot's move depends on hidden cards (${differ})`); else ok();
    log(`  euchre fair play: ${tested} decisions unchanged with the hidden cards dealt again`);
  }

  // ---------- each level against the one below ----------
  // a side of the stronger level against a side of the weaker, alternating sides
  function compare(strong, weak, hands, seed) {
    const rand = rng(seed);
    let total = 0, squares = 0;
    for (let n = 0; n < hands; n++) {
      const s = newGame({ level: weak }, rand);
      const team = n % 2;
      const levels = [0, 1, 2, 3].map(seat => (seat % 2 === team ? strong : weak));
      while (s.phase !== 'end') {
        const seat = s.turn;
        apply(s, seat, chooseMove(s, seat, levels[seat], rand));
      }
      const d = s.result.change[team] - s.result.change[1 - team];
      total += d;
      squares += d * d;
    }
    const perHand = total / hands;
    return { perHand, error: Math.sqrt((squares / hands - perHand ** 2) / hands) };
  }
  for (const [strong, weak] of [[1, 0], [2, 1]]) {
    const r = compare(strong, weak, HANDS, 500 + strong);
    log(`  euchre: level ${strong} side against a level ${weak} side: ${r.perHand >= 0 ? '+' : ''}${r.perHand.toFixed(2)} ±${r.error.toFixed(2)} points a hand`);
    if (r.perHand < -2 * r.error) fail(`euchre: level ${strong} should beat level ${weak} (${r.perHand.toFixed(2)} a hand)`);
    else ok();
  }
  // the slowest can be a garbage collection or a busy machine; 99 in 100 must be in budget
  const [slow, p99] = [0, 1].map(k => times.map(a => a.sort((x, y) => y - x)[k ? Math.floor(a.length / 100) : 0]));
  log(`  euchre slowest decision: easy ${slow[0].toFixed(1)} ms, normal ${slow[1].toFixed(1)} ms, hard ${slow[2].toFixed(1)} ms (99% under ${p99[2].toFixed(1)} ms)`);
  if (p99[2] > 10) fail(`euchre: hard took over 10 ms in more than 1% of decisions (${p99[2].toFixed(1)} ms)`); else ok();
}

// ---------- Spades ----------

function testSpades({ ok, fail, rng, log, HANDS = 2000 }) {
  const { INFO, newGame, waiting, legalPlays, apply, nextHand, sortHand, teamScore, winnerOf } = spadesRules;
  const { chooseMove } = spadesBot;
  const check = (cond, msg) => (cond ? ok() : fail(`spades: ${msg}`));
  const same = (a, b, msg) => check(JSON.stringify(a) === JSON.stringify(b), `${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  const throws = (f, msg) => { try { f(); fail(`spades: ${msg} should throw`); } catch { ok(); } };

  // Cards as text: "As 10h 2c" (rank then suit letter s h d c)
  const SUIT = { s: 0, h: 1, d: 2, c: 3 };
  const RANK = { A: 1, J: 11, Q: 12, K: 13 };
  const cards = text => text.split(/\s+/).filter(Boolean).map(t => {
    const r = t.slice(0, -1);
    return cardOf(SUIT[t.slice(-1)], RANK[r] || Number(r));
  });

  // A hand in play with chosen cards: hands as text by seat, leader leads
  function table(hands, { leader = 0, bids = [3, 3, 3, 3], broken = false, won = [0, 0, 0, 0] } = {}) {
    const s = newGame({ level: 1 }, rng(1));
    s.hands = hands.map(cards);
    s.bids = bids.slice();
    s.won = won.slice();
    s.broken = broken;
    s.phase = 'play';
    s.leader = s.turn = leader;
    s.dealer = (leader + 3) % 4;
    return s;
  }
  const play = (s, seat, text) => apply(s, seat, { type: 'play', card: cards(text)[0] });

  // ---------- bidding ----------
  {
    const s = newGame({ level: 1 }, rng(7));
    const first = (s.dealer + 1) % 4;
    same(waiting(s), [first], 'bidding starts left of the dealer');
    same(legalPlays(s, first), [], 'no plays while bidding');
    throws(() => apply(s, (first + 1) % 4, { type: 'bid', bid: 3 }), 'a bid out of turn');
    throws(() => apply(s, first, { type: 'bid', bid: 14 }), 'a bid of 14');
    throws(() => apply(s, first, { type: 'bid', bid: 2.5 }), 'a bid of 2.5');
    throws(() => apply(s, first, { type: 'play', card: s.hands[first][0] }), 'a card while bidding');
    for (let i = 0; i < 4; i++) apply(s, (first + i) % 4, { type: 'bid', bid: i === 1 ? 0 : 3 });
    same(s.said[(first + 1) % 4], 'Nil', 'a Nil bid says Nil');
    same(s.said[first], 'Bid 3', 'a bid says its number');
    same([s.phase, s.turn, s.leader], ['play', first, first], 'left of the dealer leads');
    check(s.hands.every(h => h.length === 13) && new Set(s.hands.flat()).size === 52, 'deals 13 cards each from one pack');
  }

  // ---------- legal plays ----------
  {
    const s = table(['2h 5s', '3h 9d', '4d 6s', '7c 8c']);
    same(legalPlays(s, 0), cards('2h'), 'spades can\'t be led before they are broken');
    throws(() => play(s, 0, '5s'), 'leading an unbroken spade');
    play(s, 0, '2h');
    same(legalPlays(s, 1), cards('3h'), 'must follow suit');
    throws(() => play(s, 1, '9d'), 'not following suit');
    play(s, 1, '3h');
    same(legalPlays(s, 2), cards('4d 6s'), 'void: anything');
    play(s, 2, '6s');
    check(s.broken && s.notice === 'Spades are broken.', 'a spade on a heart breaks spades');
    same(s.voids[2][1], true, 'showing out marks a void');
    play(s, 3, '7c');
    same([s.won, s.leader, s.turn], [[0, 0, 1, 0], 2, 2], 'the trump takes the trick and leads');
    same(legalPlays(s, 2), cards('4d'), 'only one card left');
    same(s.lastTrick.winner, 2, 'last trick kept');
  }
  {
    const s = table(['As 3s', '2h 3h', '2d 3d', '2c 3c']);
    same(legalPlays(s, 0), cards('3s As').sort((a, b) => a - b), 'only spades: may lead one');
    play(s, 0, 'As');
    same(s.won, [0, 0, 0, 0], 'no winner before four cards');
    const t = table(['2h 3s', '4h', '5h', '6h'], { broken: true });
    same(legalPlays(t, 0).sort((a, b) => a - b), cards('3s 2h').sort((a, b) => a - b), 'spades may be led once broken');
  }
  {
    // Overtrumping: hearts led, two seats trump, the higher spade takes it
    const s = table(['Ah', '3s', '5s', 'Kh']);
    play(s, 0, 'Ah'); play(s, 1, '3s'); play(s, 2, '5s'); play(s, 3, 'Kh');
    same(s.lastTrick.winner, 2, 'the highest trump wins');
    const t = table(['10d', 'Qd', '2d', 'Ah'], { leader: 0 });
    play(t, 0, '10d'); play(t, 1, 'Qd'); play(t, 2, '2d'); play(t, 3, 'Ah');
    same(t.lastTrick.winner, 1, 'the highest card of the suit led wins without trumps');
  }
  same(sortHand(cards('2d Ac 10s As 3h Kh 2s 5c')), cards('2s 10s As 3h Kh 5c Ac 2d'), 'sort: spades, hearts, clubs, diamonds, ace high');

  // ---------- scoring ----------
  {
    let r = teamScore([4, 0, 3, 0], [5, 0, 3, 0], 0, 0);
    same([r.total, r.bags, r.what], [71, 1, 'Bid 7, took 8'], 'contract made with a bag');
    same(r.items.map(i => [i.text, i.pts]), [['Contract 7 made', 70], ['1 bag', 1]], 'made: items');
    r = teamScore([4, 0, 3, 0], [3, 0, 2, 0], 0, 4);
    same([r.total, r.bags], [-70, 4], 'set: minus ten a trick bid, no bags');
    r = teamScore([3, 0, 5, 5], [3, 0, 4, 6], 1, 0);
    same([r.total, r.items.map(i => [i.text, i.pts, i.seat])], [151, [['Contract 5 made', 50, undefined], ['Nil by seat 1 made', 100, 1], ['1 bag', 1, undefined]]], 'Nil made: +100 with the partner\'s bid');
    r = teamScore([0, 2, 5, 2], [2, 4, 4, 3], 0, 0);
    same([r.total, r.bags, r.what], [-148, 2, 'Bid 5 and Nil, took 6'], 'failed Nil: -100, its tricks are bags and don\'t make the partner\'s bid');
    r = teamScore([3, 0, 3, 0], [5, 0, 3, 0], 0, 8);
    same([r.total, r.bags, r.items.at(-1)], [-38, 0, { text: '10 bags', pts: -100 }], 'reaching ten bags costs 100');
    r = teamScore([0, 3, 0, 3], [0, 6, 1, 6], 0, 9);
    same([r.total, r.bags], [1 - 100, 0], 'double Nil: no contract, one fails, its trick is the tenth bag');
  }
  same(
    [winnerOf([510, 520]), winnerOf([510, 510]), winnerOf([505, 300]), winnerOf([-200, 100]), winnerOf([300, -230]), winnerOf([499, -199]), winnerOf([520, -250]), winnerOf([200, 300], 250)],
    [1, null, 0, 1, 0, null, 0, 1],
    'who wins: the higher over 500, a tie plays on, -200 loses, a custom target',
  );
  {
    // The last trick of a hand: both teams pass 500, higher wins
    const s = table(['As', '2h', '3h', '4h'], { bids: [4, 3, 4, 2], won: [3, 3, 4, 2], broken: true });
    s.scores = [430, 455];
    play(s, 0, 'As'); play(s, 1, '2h'); play(s, 2, '3h'); play(s, 3, '4h');
    same([s.phase, s.result.change, s.scores, s.winner], ['end', [80, 50], [510, 505], 0], 'both over 500: higher score wins');
    same(s.result.parts.map(p => [p.col, p.what, p.total]), [[0, 'Bid 8, took 8', 80], [1, 'Bid 5, took 5', 50]], 'result parts per team');
    same(s.history.at(-1), { points: [80, 50], note: '' }, 'history row');
    nextHand(s, rng(2));
    same(s.phase, 'over', 'a decided game is over after the result');

    const t = table(['As', '2h', '3h', '4h'], { bids: [4, 3, 4, 2], won: [3, 3, 4, 2], broken: true });
    t.scores = [430, 460];
    play(t, 0, 'As'); play(t, 1, '2h'); play(t, 2, '3h'); play(t, 3, '4h');
    same([t.scores, t.winner], [[510, 510], null], 'a tie over 500 plays on');
    const dealer = t.dealer;
    nextHand(t, rng(3));
    same([t.phase, t.dealer, t.turn, t.handNo], ['bid', (dealer + 1) % 4, (dealer + 2) % 4, 2], 'next hand: dealer moves left');

    const u = table(['As', '2h', '3h', '4h'], { bids: [4, 5, 4, 3], won: [3, 3, 4, 2], broken: true });
    u.scores = [100, -130];
    play(u, 0, 'As'); play(u, 1, '2h'); play(u, 2, '3h'); play(u, 3, '4h');
    same([u.scores, u.winner, u.history.at(-1).note], [[180, -210], 0, 'Set'], 'a team at -200 loses');
  }

  // ---------- bots playing whole games ----------
  const slowest = [0, 0, 0];
  const times = [[], [], []];
  function move(s, seat, level, rand) {
    const t0 = performance.now();
    const m = chooseMove(s, seat, level, rand);
    const ms = performance.now() - t0;
    if (ms > slowest[level]) slowest[level] = ms;
    times[level].push(ms);
    return m;
  }
  // Plays one hand to 'end'; returns a problem or null
  function playHand(s, levels, rand) {
    for (let steps = 0; s.phase === 'bid' || s.phase === 'play'; steps++) {
      if (steps > 60) return 'hand did not finish';
      const seat = waiting(s)[0];
      apply(s, seat, move(s, seat, levels[seat], rand));
      const held = s.hands.flat(), played = s.seen.map(p => p.card);
      const all = new Set([...held, ...played]);
      if (all.size !== 52 || held.length + played.length !== 52) return `cards lost or doubled: ${held.length} held, ${played.length} played`;
      const sizes = s.hands.map(h => h.length);
      if (Math.max(...sizes) - Math.min(...sizes) > 1) return 'hand sizes drifted';
    }
    if (s.won.reduce((a, b) => a + b, 0) !== 13) return `${s.won.reduce((a, b) => a + b, 0)} tricks taken`;
    const sum = s.history.reduce((a, h) => [a[0] + h.points[0], a[1] + h.points[1]], [0, 0]);
    if (sum[0] !== s.scores[0] || sum[1] !== s.scores[1]) return 'scores don\'t match the history';
    if (s.bags.some(b => b < 0 || b > 9)) return `bags out of range: ${s.bags}`;
    return null;
  }

  // Warm up the JIT so the timings below are what a player would see
  {
    const r = rng(99), s = newGame({ level: 2 }, r);
    for (let i = 0; i < 6; i++) { playHand(s, [2, 1, 2, 0], r); if (s.phase === 'end') nextHand(s, r); if (s.phase === 'over') break; }
    slowest.fill(0); times.forEach(t => (t.length = 0));
  }

  // Thousands of hands with every mix of levels (the comparisons below check
  // every move and card too)
  {
    const r = rng(4242);
    let hands = 0, games = 0, nils = 0, nilsMade = 0, problem = null;
    const soakHands = Math.max(1000, HANDS);
    while (hands < soakHands && !problem) {
      const levels = [0, 1, 2, 3].map(() => Math.floor(r() * 3));
      const s = newGame({ level: levels[0] }, r);
      games++;
      while (s.phase !== 'over' && !problem) {
        try { problem = playHand(s, levels, r); } catch (e) { problem = `crash: ${e.message}`; }
        if (problem) break;
        hands++;
        for (let seat = 0; seat < 4; seat++) if (s.bids[seat] === 0) { nils++; if (!s.won[seat]) nilsMade++; }
        nextHand(s, r);
      }
    }
    if (problem) fail(`spades bots: ${problem}`); else ok();
    log(`  spades: ${hands} bot hands in ${games} games, ${nils} Nil bids (${(100 * nilsMade / Math.max(1, nils)).toFixed(0)}% made), no illegal move`);
  }

  // ---------- each level against the one below ----------
  // One team of the stronger level against a team of the weaker; the strong
  // team swaps sides every game. Counts what each hand is worth to the strong
  // team over the weak one.
  function compare(strong, weak, hands, seed) {
    const r = rng(seed);
    let n = 0, total = 0, squares = 0, games = 0, gamesWon = 0, side = 0;
    while (n < hands) {
      const levels = side ? [weak, strong, weak, strong] : [strong, weak, strong, weak];
      const s = newGame({ level: weak }, r);
      while (s.phase !== 'over' && n < hands) {
        const problem = playHand(s, levels, r);
        if (problem) { fail(`spades ${strong} vs ${weak}: ${problem}`); return null; }
        const d = s.result.change[side] - s.result.change[1 - side];
        total += d; squares += d * d; n++;
        nextHand(s, r);
      }
      if (s.phase === 'over') { games++; if (s.winner === side) gamesWon++; }
      side = 1 - side;
    }
    const perHand = total / n;
    return { perHand, error: Math.sqrt((squares / n - perHand ** 2) / n), games, gamesWon };
  }
  for (const [strong, weak, seed] of [[1, 0, 11], [2, 1, 12]]) {
    const r = compare(strong, weak, HANDS, seed);
    if (!r) continue;
    log(`  spades: level ${strong} team against a level ${weak} team: ${r.perHand >= 0 ? '+' : ''}${r.perHand.toFixed(1)} ±${r.error.toFixed(1)} points a hand, won ${r.gamesWon} of ${r.games} games`);
    if (r.perHand < -2 * r.error) fail(`spades: level ${strong} should beat level ${weak} (${r.perHand.toFixed(1)} a hand)`);
    else ok();
  }

  for (let level = 0; level < 3; level++) {
    const t = times[level].sort((a, b) => a - b);
    const p99 = t[Math.floor(t.length * 0.99)] || 0;
    log(`  spades level ${level}: slowest decision ${slowest[level].toFixed(1)} ms, 99% under ${p99.toFixed(2)} ms (${t.length} decisions)`);
    if (p99 > 10) fail(`spades level ${level}: decisions too slow (99% under ${p99.toFixed(1)} ms)`);
    else ok();
  }
  same(INFO, { id: 'spades', name: 'Spades', seats: 4, cols: 'team', target: 500, low: false }, 'INFO');
}

// ---------- Cribbage ----------

function testCribbage({ ok, fail, rng, log, HANDS }) {
  // Cards as text: "5S 5H JC 10D"
  const C = text => text.trim().split(/\s+/).map(w => {
    const suit = 'SHDC'.indexOf(w.at(-1));
    const r = w.slice(0, -1);
    const rank = r === 'A' ? 1 : r === 'J' ? 11 : r === 'Q' ? 12 : r === 'K' ? 13 : Number(r);
    if (suit < 0 || !(rank >= 1 && rank <= 13)) throw new Error(`bad card ${w}`);
    return cardOf(suit, rank);
  });
  const eq = (name, got, want) => {
    if (JSON.stringify(got) === JSON.stringify(want)) ok();
    else fail(`cribbage: ${name}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  };
  const throws = (name, fn) => { try { fn(); fail(`cribbage: ${name}: no error`); } catch { ok(); } };
  const meanErr = xs => {
    const n = xs.length, mean = xs.reduce((a, b) => a + b, 0) / n;
    const v = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1);
    return { mean, err: Math.sqrt(v / n) };
  };
  const fmt = x => `${x >= 0 ? '+' : ''}${x.toFixed(2)}`;
  const slowest = [0, 0, 0];
  let decisions = 0;
  const ask = (s, seat, level, r) => {
    const t0 = performance.now();
    const move = cribMove(s, seat, level, r);
    const ms = performance.now() - t0;
    if (++decisions > 300 && ms > slowest[level]) slowest[level] = ms;   // after the JIT warms up
    return move;
  };

  // ---------- counting the show ----------
  const count = (name, hand, cut, want, isCrib = false, texts = null) => {
    const got = crib.countHand(C(hand), cut === null ? null : C(cut)[0], isCrib);
    const fast = crib.handPoints(C(hand), cut === null ? null : C(cut)[0], isCrib);
    const sum = got.items.reduce((a, i) => a + i.pts, 0);
    if (got.total !== want || fast !== want || sum !== want) {
      return fail(`cribbage: ${name}: countHand ${got.total} (${got.items.map(i => `${i.text} ${i.pts}`).join(', ')}), handPoints ${fast}, expected ${want}`);
    }
    if (texts) {
      const tally = {};
      for (const i of got.items) tally[i.text] = (tally[i.text] || 0) + 1;
      for (const [t, n] of Object.entries(texts)) if ((tally[t] || 0) !== n) return fail(`cribbage: ${name}: ${tally[t] || 0} "${t}", expected ${n}`);
    }
    ok();
  };
  count('the 29 hand', '5S 5H 5D JC', '5C', 29, false, { Fifteen: 8, Pair: 6, Nobs: 1 });
  count('29 needs the jack of the starter\'s suit', '5S 5H 5D JS', '5C', 28);
  count('28 hand', '5S 5H 5D 5C', 'JC', 28, false, { Fifteen: 8, Pair: 6 });
  count('a 0 hand ("19")', '2S 4H 6D 8C', 'KH', 0);
  count('3-3-4-5 with a king: double run, pair, two 15s', '3S 3H 4D 5C', 'KS', 12, false, { Fifteen: 2, Pair: 1, 'Run of 3': 2 });
  count('A-A-2-2-3: double double run is 16', 'AS AH 2D 2C', '3S', 16, false, { Pair: 2, 'Run of 3': 4 });
  count('3-3-4-4-5: double double run 16 and two 15s', '3S 3H 4D 4C', '5S', 20, false, { Fifteen: 2, Pair: 2, 'Run of 3': 4 });
  count('run of 4 and two 15s', '6S 7H 8D 9C', 'KH', 8, false, { 'Run of 4': 1, Fifteen: 2 });
  count('double run of 4', '6S 7H 8D 9C', '9H', 16, false, { 'Run of 4': 2, Pair: 1, Fifteen: 3 });
  count('run of 5 and the one 15', 'AS 2H 3D 4C', '5S', 7, false, { 'Run of 5': 1, Fifteen: 1 });
  count('run of 3 with the starter in the middle', '2S 4H 9D QC', '3S', 3 + 2 + 2, false, { 'Run of 3': 1, Fifteen: 2 });
  count('no run wraps past the king', 'QS KH AD 9C', '8S', 0);
  count('hand flush of 4', '2H 4H 6H 8H', 'KS', 4, false, { Flush: 1 });
  count('hand flush of 5', '2H 4H 6H 8H', 'KH', 5, false, { Flush: 1 });
  count('crib: four of a suit is no flush', '2H 4H 6H 8H', 'KS', 0, true);
  count('crib: five of a suit is', '2H 4H 6H 8H', 'KH', 5, true, { Flush: 1 });
  count('three of a suit and the starter is no flush', '2H 4H 6H 8S', 'KH', 0);
  count('nobs', 'JH 2S 4D 6C', '8H', 1, false, { Nobs: 1 });
  count('a jack of another suit is not nobs', 'JH 2S 4D 6C', '8S', 0);
  count('a jack turned up is not nobs', '2S 4D 6C 8H', 'JH', 0);
  count('four cards before the cut', '5S 5H JD QC', null, 2 + 8);

  // The fast count must agree with the listed count on any hand
  {
    const r = rng(7);
    let bad = 0;
    for (let i = 0; i < 3000 && bad < 3; i++) {
      const deck = fullDeck();
      for (let k = 0; k < 5; k++) { const j = k + Math.floor(r() * (52 - k)); [deck[k], deck[j]] = [deck[j], deck[k]]; }
      const isCrib = r() < 0.5;
      const a = crib.countHand(deck.slice(0, 4), deck[4], isCrib).total, b = crib.handPoints(deck.slice(0, 4), deck[4], isCrib);
      if (a !== b) { bad++; fail(`cribbage: handPoints ${b} vs countHand ${a} on ${deck.slice(0, 5)}`); }
    }
    if (!bad) ok();
  }

  // ---------- pegging scores ----------
  const peg = (name, pile, want, text = null) => {
    const cards = C(pile);
    const got = crib.pegScore(cards);
    const fast = crib.pegPoints(cards.map(rankOf), cards.length, cards.reduce((a, c) => a + crib.valueOf(c), 0));
    if (got.total !== want || fast !== want) return fail(`cribbage: pegging ${name}: ${got.total} (${got.items.map(i => i.text)}), fast ${fast}, expected ${want}`);
    if (text && got.items.map(i => i.text).join(' + ') !== text) return fail(`cribbage: pegging ${name}: items ${got.items.map(i => i.text)}`);
    ok();
  };
  peg('15', '10S 5H', 2, '15');
  peg('nothing', '10S 4H', 0);
  peg('31', '10S 5H 6D 10C', 2, '31');
  peg('pair', '7S 7H', 2, 'Pair');
  peg('pair royal', '7S 7H 7D', 6, 'Three of a kind');
  peg('double pair royal at 28', '7S 7H 7D 7C', 12, 'Four of a kind');
  peg('15 and a pair', '5S 5H 5D', 2 + 6, '15 + Three of a kind');
  peg('a pair needs the cards together', '7S 8H 7D', 0);
  peg('run out of order', '2S 4H 3D', 3, 'Run of 3');
  peg('run out of order making 15', '4S 6H 5D', 5, '15 + Run of 3');
  peg('run of 4 out of order', '3S 5H 6D 4C', 4, 'Run of 4');
  peg('run of 5', 'AS 3H 5D 2C 4S', 7, '15 + Run of 5');
  peg('the newest cards only', '9S 3H 4D 5C', 3, 'Run of 3');
  peg('a run broken by a pair', '4S 5H 5D 6C', 0);
  peg('a run after a repeat, from the newest cards', '3S 4H 5D 3C', 2 + 3, '15 + Run of 3');
  peg('a run broken by another card', '5S 4H KD 6C', 0);
  peg('31 and a pair', 'KS 9H 6D 6C', 2 + 2, '31 + Pair');
  {
    const r = rng(8);
    let bad = 0;
    for (let i = 0; i < 3000 && bad < 3; i++) {
      const pile = [];
      let total = 0;
      for (const c of fullDeck().sort(() => r() - 0.5)) {
        if (total + crib.valueOf(c) > 31 || pile.length >= 8) continue;
        pile.push(c); total += crib.valueOf(c);
        if (r() < 0.3) break;
      }
      const a = crib.pegScore(pile).total, b = crib.pegPoints(pile.map(rankOf), pile.length, total);
      if (a !== b) { bad++; fail(`cribbage: pegPoints ${b} vs pegScore ${a} on ${pile}`); }
    }
    if (!bad) ok();
  }

  // ---------- a hand from set cards ----------
  // Deals the given six cards to each seat with `cut` on top of the stock
  const setup = (dealer, six0, six1, cut, scores = [0, 0]) => {
    const s = crib.newGame({ level: 1 }, rng(1));
    const hands = [C(six0), C(six1)], top = C(cut)[0];
    const used = new Set([...hands[0], ...hands[1], top]);
    if (used.size !== 13) throw new Error('setup: repeated card');
    s.hands = hands;
    s.stock = fullDeck().filter(c => !used.has(c)).concat(top);
    s.dealer = dealer;
    s.scores = scores.slice();
    return s;
  };
  const play = (s, seat, card) => crib.apply(s, seat, { type: 'play', card: C(card)[0] });
  const go = (s, seat) => crib.apply(s, seat, { type: 'go' });

  // The crib: both seats at once, then the cut and the first lead
  {
    const s = setup(1, '5S 5H 6D 7C KS QH', 'AS 2H 3D 4C 9S 9H', '8D');
    eq('both seats throw at first', crib.waiting(s), [0, 1]);
    throws('three cards to the crib', () => crib.apply(s, 0, { type: 'crib', cards: C('KS QH 5S') }));
    throws('someone else\'s card to the crib', () => crib.apply(s, 0, { type: 'crib', cards: C('KS 9S') }));
    throws('the same card twice', () => crib.apply(s, 0, { type: 'crib', cards: C('KS KS') }));
    throws('playing before the cut', () => play(s, 0, '5S'));
    crib.apply(s, 1, { type: 'crib', cards: C('9S 9H') });
    eq('then only the other seat', crib.waiting(s), [0]);
    throws('throwing twice', () => crib.apply(s, 1, { type: 'crib', cards: C('AS 2H') }));
    eq('no cut yet', s.cut, null);
    crib.apply(s, 0, { type: 'crib', cards: C('KS QH') });
    eq('the cut is the top of the stock', s.cut, C('8D')[0]);
    eq('pegging, non-dealer first', [s.phase, s.turn, crib.waiting(s)], ['peg', 0, [0]]);
    eq('kept and crib', [s.kept[0], s.kept[1], s.crib.length], [C('5S 5H 6D 7C'), C('AS 2H 3D 4C'), 4]);
    eq('no heels on an 8', [s.scores, s.heels], [[0, 0], 0]);
    throws('out of turn', () => play(s, 1, 'AS'));
    throws('a Go with cards that fit', () => go(s, 0));
  }

  // His heels
  {
    const s = setup(1, '5S 5H 6D 7C KS QH', 'AS 2H 3D 4C 9S 9H', 'JD');
    crib.apply(s, 0, { type: 'crib', cards: C('KS QH') });
    crib.apply(s, 1, { type: 'crib', cards: C('9S 9H') });
    eq('his heels: 2 to the dealer', [s.scores, s.said[1], s.back[1]], [[0, 2], 'His heels for 2', 0]);
    const t = setup(0, '5S 5H 6D 7C KS QH', 'AS 2H 3D 4C 9S 9H', 'JD', [119, 40]);
    crib.apply(t, 0, { type: 'crib', cards: C('KS QH') });
    crib.apply(t, 1, { type: 'crib', cards: C('9S 9H') });
    eq('his heels can win the game', [t.phase, t.winner, t.scores, t.result.note], ['end', 0, [121, 40], 'Double skunk']);
    eq('...with the heels in the result', t.result.parts.map(p => p.what), ['Pegging', 'Pegging', 'His heels']);
    crib.nextHand(t, rng(2));
    eq('then the game is over', t.phase, 'over');
  }

  // Pegging through a whole hand: go, 31, last card, who leads
  {
    // Seat 1 deals, so seat 0 leads
    const s = setup(1, 'KS QS JS 9S 2H 3H', 'KH QH 2S 3S 4D 5D', '7C');
    crib.apply(s, 0, { type: 'crib', cards: C('2H 3H') });
    crib.apply(s, 1, { type: 'crib', cards: C('4D 5D') });
    play(s, 0, 'KS');
    eq('count after the lead', [s.peg.count, s.turn, s.said[0]], [10, 1, null]);
    play(s, 1, 'KH');
    eq('pair for 2', [s.scores, s.said[1], s.back[1]], [[0, 2], 'Pair for 2', 0]);
    play(s, 0, 'QS');
    eq('count 30, seat 1 can\'t play', [s.peg.count, s.turn, crib.legalPlays(s, 1)], [30, 1, []]);
    throws('playing over 31', () => play(s, 1, '2S'));
    go(s, 1);
    // Seat 0 can't play either (J and 9), so it pegs the go and seat 1 leads
    eq('Go: the last player pegs 1', [s.scores, s.said[1], s.said[0]], [[1, 2], 'Go', 'Go for 1']);
    eq('the count starts again, led by the seat that said Go', [s.peg.count, s.peg.pile, s.turn, s.peg.go], [0, [], 1, [false, false]]);
    play(s, 1, '2S');
    play(s, 0, 'JS');
    play(s, 1, 'QH');
    eq('count 22', [s.peg.count, s.turn], [22, 0]);
    play(s, 0, '9S');
    eq('31 for 2, no go point', [s.peg.count, s.scores, s.said[0]], [0, [3, 2], '31 for 2']);
    // Seat 1 didn't play the 31, so it leads; seat 0 is out, so it plays on alone
    eq('seat 1 leads with seat 0 out of cards', s.turn, 1);
    play(s, 1, '3S');
    eq('the last card pegs 1', [s.pegged[1], s.said[1]], [3, 'Last card for 1']);
    eq('the hand is shown', s.phase, 'end');
    const r = s.result;
    eq('result parts in order', r.parts.map(p => `${p.col} ${p.what}`), ['0 Pegging', '1 Pegging', '0 Hand', '1 Hand', '1 Crib']);
    eq('pegging items', [r.parts[0].items.map(i => `${i.text} ${i.pts}`), r.parts[1].items.map(i => `${i.text} ${i.pts}`)], [['Go 1', '31 2'], ['Pair 2', 'Last card 1']]);
    // KS QS JS 9S + 7C: nobs no (7C cut, JS); 15s none... 9 + ? no; 0
    eq('show totals', r.parts.slice(2).map(p => p.total), [
      crib.countHand(C('KS QS JS 9S'), C('7C')[0]).total,
      crib.countHand(C('KH QH 2S 3S'), C('7C')[0]).total,
      crib.countHand(C('2H 3H 4D 5D'), C('7C')[0], true).total,
    ]);
    eq('change adds up', [r.change[0], r.change[1]], [3 + r.parts[2].total, 3 + r.parts[3].total + r.parts[4].total]);
    eq('history row', s.history.at(-1).points, r.change);
    eq('scores', s.scores, r.change);
    crib.nextHand(s, rng(3));
    eq('next hand: the deal passes', [s.phase, s.dealer, s.handNo, s.hands[0].length, s.cut, s.scores], ['crib', 0, 2, 6, null, r.change]);
  }

  // A seat out of cards is skipped; the other plays on and takes the go
  {
    const s = setup(0, 'AS 2S 3S 4S KD KC', '5H 5D 5C 6S QH QD', '8C');
    crib.apply(s, 0, { type: 'crib', cards: C('KD KC') });
    crib.apply(s, 1, { type: 'crib', cards: C('QH QD') });
    // seat 1 leads (seat 0 deals)
    play(s, 1, '5H');
    play(s, 0, 'AS');
    play(s, 1, '5D');
    play(s, 0, '2S');
    eq('count 13', s.peg.count, 13);
    play(s, 1, '5C');
    eq('count 18, no score (5 2 5 doesn\'t pair)', [s.peg.count, s.said[1]], [18, null]);
    play(s, 0, '3S');
    play(s, 1, '6S');
    eq('seat 1 is out', [s.hands[1].length, s.turn], [0, 0]);
    // 5 1 5 2 5 3 6 = 27, seat 0 has the 4: 31
    play(s, 0, '4S');
    eq('31 and a run of 5 with the last card: no point for last card', [s.said[0], s.phase], ['31 and a run of 5 for 7', 'end']);
  }
  {
    // Seat 0 plays on alone after seat 1 runs out, and takes the go
    const s = setup(0, 'QS 9S 8S 7S KD KC', 'KH 9H AH 10H QH QD', '2C');
    crib.apply(s, 0, { type: 'crib', cards: C('KD KC') });
    crib.apply(s, 1, { type: 'crib', cards: C('QH QD') });
    play(s, 1, 'KH');
    play(s, 0, 'QS');
    play(s, 1, '9H');
    eq('count 29, seat 0 must say Go', [s.peg.count, crib.legalPlays(s, 0)], [29, []]);
    go(s, 0);
    eq('seat 1 plays on', s.turn, 1);
    play(s, 1, 'AH');
    eq('30: seat 1 can\'t play its 10 and takes the go; seat 0 leads', [s.said[1], s.scores, s.peg.count, s.turn], ['Go for 1', [0, 1], 0, 0]);
    play(s, 0, '7S');
    play(s, 1, '10H');
    eq('seat 1 is out', [s.hands[1].length, s.turn], [0, 0]);
    play(s, 0, '9S');
    eq('26: seat 0 can\'t play the 8, takes the go without anyone saying it, and leads again', [s.said[0], s.said[1], s.peg.count, s.turn, s.scores], ['Go for 1', null, 0, 0, [1, 1]]);
    play(s, 0, '8S');
    eq('then plays its last card for 1', [s.said[0], s.phase, s.pegged], ['Last card for 1', 'end', [2, 1]]);
  }
  {
    // 31 by the second player, then 15, then the last card
    const s = setup(1, 'KS QS 2H 3H 9D 9C', '10H 10D 5S AC AD 4C', '8C');
    crib.apply(s, 0, { type: 'crib', cards: C('9D 9C') });
    crib.apply(s, 1, { type: 'crib', cards: C('4C 5S') });
    play(s, 0, 'KS');
    play(s, 1, '10H');
    play(s, 0, 'QS');
    eq('count 30', [s.peg.count, s.turn], [30, 1]);
    play(s, 1, 'AC');
    eq('31 by seat 1', [s.said[1], s.scores[1]], ['31 for 2', 2]);
    play(s, 0, '2H');
    play(s, 1, '10D');
    play(s, 0, '3H');
    eq('count 15 for 2', [s.peg.count, s.said[0]], [15, '15 for 2']);
    play(s, 1, 'AD');
    eq('seat 1 plays its last card for 1', [s.said[1], s.phase], ['Last card for 1', 'end']);
  }
  {
    // Go, then the other side plays on until it too is stuck
    const s = setup(1, 'KS QS 5H 5C 9D 9C', '2S 3D 8H 10C AC AD', '7D');
    crib.apply(s, 0, { type: 'crib', cards: C('9D 9C') });
    crib.apply(s, 1, { type: 'crib', cards: C('AC AD') });
    play(s, 0, 'KS');
    play(s, 1, '10C');
    play(s, 0, '5H');
    eq('count 25: seat 1 can play the 3 or 2', crib.legalPlays(s, 1).length, 2);
    play(s, 1, '3D');
    eq('count 28, seat 0 must say Go', [s.peg.count, s.turn, crib.legalPlays(s, 0)], [28, 0, []]);
    go(s, 0);
    eq('Go, seat 1 plays on', [s.said[0], s.turn, s.peg.go], ['Go', 1, [true, false]]);
    play(s, 1, '2S');
    eq('30 and stuck: seat 1 takes the go, seat 0 leads', [s.said[1], s.peg.count, s.turn, s.scores], ['Go for 1', 0, 0, [0, 1]]);
    eq('the Go call is public: seat 0 holds nothing under 4', s.peg.minValue, [4, 1]);
    play(s, 0, 'QS');
    play(s, 1, '8H');
    play(s, 0, '5C');
    eq('Q 8 5 = 23, last card', [s.said[0], s.phase], ['Last card for 1', 'end']);
  }

  // The game ends at 121 in the middle of pegging, and partway through the show
  {
    const s = setup(1, 'KS QS 5H 5C 9D 9C', '5S 3D 8H 10C AC AD', '7D', [119, 80]);
    crib.apply(s, 0, { type: 'crib', cards: C('9D 9C') });
    crib.apply(s, 1, { type: 'crib', cards: C('AC AD') });
    play(s, 0, '5H');
    play(s, 1, '5S');
    eq('a pair for the bot', s.scores, [119, 82]);
    play(s, 0, '5C');
    eq('pair royal wins on the spot', [s.phase, s.winner, s.scores, s.back], ['end', 0, [121, 82], [119, 80]]);
    eq('skunk note', s.result.note, 'Skunk');
    eq('no show once the game is won', s.result.parts.map(p => p.what), ['Pegging', 'Pegging']);
    throws('no play after the end', () => play(s, 1, '3D'));
    crib.nextHand(s, rng(4));
    eq('over', [s.phase, crib.waiting(s)], ['over', []]);
  }
  {
    // Seat 1 deals; seat 0 counts first and wins before the dealer's hand and crib
    const s = setup(1, '5S 5H 5D JC 2H 2C', '6S 6H 7D 8C 3S 3H', '5C', [95, 110]);
    crib.apply(s, 0, { type: 'crib', cards: C('2H 2C') });
    crib.apply(s, 1, { type: 'crib', cards: C('3S 3H') });
    for (const [seat, c] of [[0, '5S'], [1, '6S'], [0, '5H'], [1, '6H'], [0, '5D']]) play(s, seat, c);
    eq('5 6 5 6 5 scores nothing', [s.peg.count, s.scores], [27, [95, 110]]);
    go(s, 1);
    eq('go to seat 0, seat 1 leads', [s.scores, s.turn], [[96, 110], 1]);
    for (const [seat, c] of [[1, '7D'], [0, 'JC'], [1, '8C']]) play(s, seat, c);
    eq('the 29 hand wins in the show before the dealer counts', [s.winner, s.scores, s.result.parts.slice(2).map(p => p.what)], [0, [121, 111], ['Hand']]);
    eq('the 29 part', s.result.parts[2].total, 29);
    eq('note', s.result.note, '29 hand!');
  }

  // ---------- bots alone ----------
  // Every card in exactly one place
  const accounted = s => {
    const all = [...s.hands[0], ...s.hands[1], ...s.crib, ...s.stock, ...s.peg.played.map(p => p.card)];
    if (s.cut !== null) all.push(s.cut);
    const set = new Set(all);
    if (all.length !== 52 || set.size !== 52) return `${all.length} cards, ${set.size} different`;
    for (const seat of [0, 1]) {
      const mine = [...s.hands[seat], ...s.peg.played.filter(p => p.seat === seat).map(p => p.card)];
      if (s.thrown[seat].length && mine.sort().join() !== s.kept[seat].slice().sort().join()) return `seat ${seat}'s kept cards don't match`;
    }
    return null;
  };
  const playHandOut = (s, levels, r) => {
    let steps = 0;
    while (s.phase === 'crib' || s.phase === 'peg') {
      if (++steps > 100) throw new Error('hand did not finish');
      for (const seat of crib.waiting(s)) {
        const move = ask(s, seat, levels[seat], r);
        crib.apply(s, seat, move);
        const problem = accounted(s);
        if (problem) throw new Error(problem);
        if (s.phase !== 'crib') break;
      }
    }
  };
  {
    const r = rng(11);
    let hands = 0, games = 0, problems = 0, biggest = 0, skunks = 0;
    const kinds = new Set();
    const pairs = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [2, 0]];
    for (let g = 0; g < 300 && problems < 3; g++) {
      const levels = pairs[g % pairs.length];
      const s = crib.newGame({ level: levels[1] }, r);
      try {
        while (s.phase !== 'over') {
          playHandOut(s, levels, r);
          hands++;
          const sum = [0, 1].map(seat => s.history.reduce((a, h) => a + h.points[seat], 0));
          if (sum.join() !== s.scores.join()) throw new Error(`history adds to ${sum}, scores ${s.scores}`);
          for (const p of s.result.parts) {
            if (p.what === 'Hand' || p.what === 'Crib') biggest = Math.max(biggest, p.total);
            for (const i of p.items) kinds.add(i.text);
          }
          if (s.winner !== null && /skunk/i.test(s.result.note)) skunks++;
          crib.nextHand(s, r);
        }
        if (Math.max(...s.scores) !== 121 || s.scores[s.winner] !== 121) throw new Error(`game ended at ${s.scores}`);
        games++;
      } catch (e) {
        problems++;
        fail(`cribbage: bots ${levels}: ${e.message}`);
      }
    }
    if (!problems) ok();
    log(`cribbage: ${games} bot games, ${hands} hands, no illegal move; biggest show ${biggest}, ${skunks} skunks, ${kinds.size} kinds of score`);
  }

  // A bot must decide the same whatever the cards it can't see
  {
    const r = rng(12);
    let checked = 0, unfair = 0;
    for (let n = 0; n < 60 && unfair < 3; n++) {
      const s = crib.newGame({ level: 2 }, r);
      while (s.phase === 'crib' || s.phase === 'peg') {
        const seat = crib.waiting(s)[0];
        if (seat === 1 && r() < 0.5) {
          const answers = t => clockHeld(() => [0, 1, 2].map(level => JSON.stringify(cribMove(t, 1, level, rng(n)))));
          const want = answers(structuredClone(s));
          for (let k = 0; k < 2; k++) {
            // shuffle the cards seat 1 can't see among their places
            const t = structuredClone(s);
            const mine = new Set([...t.hands[1], ...t.thrown[1]]);
            const hidden = [...t.hands[0], ...t.crib.filter(c => !mine.has(c)), ...t.stock];
            for (let i = hidden.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [hidden[i], hidden[j]] = [hidden[j], hidden[i]]; }
            let at = 0;
            t.hands[0] = t.hands[0].map(() => hidden[at++]);
            t.crib = t.crib.map(c => (mine.has(c) ? c : hidden[at++]));
            t.stock = t.stock.map(() => hidden[at++]);
            t.kept[0] = t.thrown[0] = [];   // gone too: those name the other seat's cards
            const got = answers(t);
            if (got.join() !== want.join()) { unfair++; fail(`cribbage: seat 1 changed its move when the hidden cards moved (${want} vs ${got})`); break; }
          }
          checked++;
        }
        crib.apply(s, seat, cribMove(s, seat, 1, r));
      }
    }
    if (checked < 50) fail(`cribbage: only ${checked} fairness checks`); else if (!unfair) ok();
  }

  // ---------- each level against the one below ----------
  // The same deal twice with the seats swapped, so the cards' luck cancels;
  // the points a hand are the stronger bot's less the weaker's
  const compare = (strong, weak, hands) => {
    const diffs = [];
    for (let n = 0; n < hands / 2; n++) {
      let d = 0;
      for (const seat of [0, 1]) {
        const s = crib.newGame({ level: weak }, rng(5000 + n));
        s.dealer = n % 2;
        const levels = seat === 0 ? [strong, weak] : [weak, strong];
        playHandOut(s, levels, rng(900000 + 2 * n + seat));
        d += s.result.change[seat] - s.result.change[1 - seat];
      }
      diffs.push(d / 2);
    }
    return meanErr(diffs);
  };
  const games = (strong, weak, count) => {
    let wins = 0;
    const r = rng(77 + strong);
    for (let g = 0; g < count; g++) {
      const seat = g % 2;
      const levels = seat === 0 ? [strong, weak] : [weak, strong];
      const s = crib.newGame({ level: weak }, r);
      while (s.phase !== 'over') { playHandOut(s, levels, r); crib.nextHand(s, r); }
      if (s.winner === seat) wins++;
    }
    return wins / count;
  };
  const GAMES = Math.max(100, Math.round(HANDS / 10));
  for (const [strong, weak] of [[1, 0], [2, 1]]) {
    const { mean, err } = compare(strong, weak, HANDS);
    const w = games(strong, weak, GAMES);
    log(`cribbage: level ${strong} against level ${weak}: ${fmt(mean)} ±${err.toFixed(2)} points a hand (same deals, seats swapped); wins ${(100 * w).toFixed(0)}% ±${(100 * Math.sqrt(w * (1 - w) / GAMES)).toFixed(0)} of ${GAMES} games`);
    if (mean < -2 * err) fail(`cribbage: level ${strong} should beat level ${weak} (${fmt(mean)} a hand)`); else ok();
  }
  log(`cribbage: slowest decision ${slowest.map((ms, l) => `${['Easy', 'Normal', 'Hard'][l]} ${ms.toFixed(1)} ms`).join(', ')}`);
  if (slowest[2] > 25) fail(`cribbage: a Hard decision took ${slowest[2].toFixed(1)} ms (budget 10)`); else ok();
}

const games = {
  hearts: testHearts,
  spades: () => testSpades({ ok, fail, rng, log, HANDS }),
  euchre: () => testEuchre({ ok, fail, rng, log, HANDS }),
  cribbage: () => testCribbage({ ok, fail, rng, log, HANDS }),
};
for (const [id, run] of Object.entries(games)) {
  if (only && only !== id) continue;
  slowest.fill(0);
  const t0 = performance.now();
  run();
  log(`${id}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

console.log(`${passed} ok, ${failed} failed`);
process.exit(failed ? 1 : 0);
