// Cribbage for two: you (seat 0) and the bot (seat 1), first to 121.
//
// A hand runs 'crib' (both seats throw two cards to the dealer's crib at the
// same time, then the starter is cut), 'peg' (cards are played in turn, the
// count kept to 31 or under, scoring as they go down), and then the show is
// counted on its own and the hand goes to 'end'. The game stops the moment a
// seat reaches 121, even halfway through pegging or the show.
//
// Fields beyond the common ones (see SPEC): kept[seat] the four cards each
// seat keeps for the show, thrown[seat] the two it gave the crib, crib, cut
// (the starter, null until both have thrown), stock (the undealt cards; never
// read by the bot), peg { count, pile, played, go, minValue }, pegged[seat]
// (points pegged this hand), pegItems[seat] (what they were), back[seat] (the
// back peg: the score before the latest scoring), heels (2 when the starter
// was a jack) and gained[seat] (points scored this hand so far).
import { rankOf, suitOf, short, deal, take } from './tricks.js';

export const INFO = { id: 'cribbage', name: 'Cribbage', seats: 2, cols: 'seat', target: 121, low: false };
const TARGET = INFO.target;

// Face cards count 10; runs use the plain rank with the ace low
export const valueOf = n => Math.min(rankOf(n), 10);

export const sortHand = cards => cards.slice().sort((a, b) => rankOf(a) - rankOf(b) || suitOf(a) - suitOf(b));

// ---------- counting a hand in the show ----------

// Every scoring combination, for the page to list: fifteens, pairs, each way
// of making the longest run, flush and nobs. The starter may be null (a hand
// counted before the cut).
export function countHand(cards, cut = null, isCrib = false) {
  const all = cut === null || cut === undefined ? cards.slice() : [...cards, cut];
  const items = [];
  const n = all.length;
  for (let mask = 3; mask < 1 << n; mask++) {
    if (!(mask & (mask - 1))) continue;   // one card alone is never 15
    let sum = 0;
    const pick = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) { sum += valueOf(all[i]); pick.push(all[i]); }
    if (sum === 15) items.push({ text: 'Fifteen', cards: pick, pts: 2 });
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (rankOf(all[i]) === rankOf(all[j])) items.push({ text: 'Pair', cards: [all[i], all[j]], pts: 2 });
    }
  }
  // Five cards hold at most one run of three or more; a doubled rank in it
  // makes it count once for each card of that rank
  const byRank = Array.from({ length: 15 }, () => []);
  for (const c of all) byRank[rankOf(c)].push(c);
  for (let lo = 1; lo <= 13; lo++) {
    if (!byRank[lo].length || byRank[lo - 1].length) continue;
    let hi = lo;
    while (byRank[hi + 1].length) hi++;
    const len = hi - lo + 1;
    if (len < 3) continue;
    let ways = [[]];
    for (let r = lo; r <= hi; r++) ways = ways.flatMap(w => byRank[r].map(c => [...w, c]));
    for (const w of ways) items.push({ text: `Run of ${len}`, cards: w, pts: len });
  }
  // A hand's four cards in one suit are a flush; the crib's only with the starter too
  if (cards.length === 4 && cards.every(c => suitOf(c) === suitOf(cards[0]))) {
    if (cut !== null && cut !== undefined && suitOf(cut) === suitOf(cards[0])) items.push({ text: 'Flush', cards: all, pts: 5 });
    else if (!isCrib) items.push({ text: 'Flush', cards: cards.slice(), pts: 4 });
  }
  if (cut !== null && cut !== undefined) {
    for (const c of cards) if (rankOf(c) === 11 && suitOf(c) === suitOf(cut)) items.push({ text: 'Nobs', cards: [c], pts: 1 });
  }
  return { items, total: items.reduce((a, i) => a + i.pts, 0) };
}

// The same total as countHand without building the list, for the bots, which
// count hundreds of hands a decision
const rankCount = new Int8Array(15);
const sums = new Int32Array(16);
export function handPoints(cards, cut = null, isCrib = false) {
  rankCount.fill(0);
  sums.fill(0);
  sums[0] = 1;
  const n = cards.length, hasCut = cut !== null && cut !== undefined;
  for (let i = 0; i <= n; i++) {
    if (i === n && !hasCut) break;
    const r = rankOf(i < n ? cards[i] : cut), v = r > 10 ? 10 : r;
    rankCount[r]++;
    for (let t = 15; t >= v; t--) sums[t] += sums[t - v];   // ways to make each total
  }
  let pts = 2 * sums[15];
  for (let r = 1; r <= 13; r++) pts += rankCount[r] * (rankCount[r] - 1);
  for (let r = 1; r <= 13; r++) {
    if (!rankCount[r] || rankCount[r - 1]) continue;
    let hi = r, ways = rankCount[r];
    while (rankCount[hi + 1]) { hi++; ways *= rankCount[hi]; }
    if (hi - r >= 2) pts += (hi - r + 1) * ways;
  }
  if (n === 4) {
    const suit = suitOf(cards[0]);
    if (suitOf(cards[1]) === suit && suitOf(cards[2]) === suit && suitOf(cards[3]) === suit) {
      if (hasCut && suitOf(cut) === suit) pts += 5;
      else if (!isCrib) pts += 4;
    }
  }
  if (hasCut) {
    const suit = suitOf(cut);
    for (let i = 0; i < n; i++) if (rankOf(cards[i]) === 11 && suitOf(cards[i]) === suit) pts++;
  }
  return pts;
}

// ---------- pegging ----------

// What the card just played (the last of the pile, the cards since the count
// last went back to 0) scores: 15, 31, pairs and runs. Go and last card
// depend on the hands, so apply() adds those.
export function pegScore(pile) {
  const items = [];
  const n = pile.length;
  if (!n) return { items, total: 0 };
  const count = pile.reduce((a, c) => a + valueOf(c), 0);
  if (count === 15) items.push({ text: '15', pts: 2, cards: pile.slice() });
  if (count === 31) items.push({ text: '31', pts: 2, cards: pile.slice() });
  const last = rankOf(pile[n - 1]);
  let same = 1;
  while (same < n && rankOf(pile[n - 1 - same]) === last) same++;
  if (same >= 2) {
    const name = ['', '', 'Pair', 'Three of a kind', 'Four of a kind'][same];
    items.push({ text: name, pts: [0, 0, 2, 6, 12][same], cards: pile.slice(n - same) });
  }
  const run = runAtEnd(pile.map(rankOf), n);
  if (run) items.push({ text: `Run of ${run}`, pts: run, cards: pile.slice(n - run) });
  return { items, total: items.reduce((a, i) => a + i.pts, 0) };
}

// The longest run the last cards make, in any order, or 0. Looking back from
// the newest card, the first repeated rank ends every longer run.
function runAtEnd(ranks, len) {
  const last = ranks[len - 1];
  let seen = 1 << last, lo = last, hi = last, run = 0;
  for (let i = len - 2; i >= 0; i--) {
    const r = ranks[i];
    if (seen & (1 << r)) break;
    seen |= 1 << r;
    if (r < lo) lo = r;
    if (r > hi) hi = r;
    if (len - i >= 3 && hi - lo === len - i - 1) run = len - i;
  }
  return run;
}

// pegScore's total from ranks alone (the first `len` of them) and the count,
// for the bot's search
export function pegPoints(ranks, len, count) {
  let pts = count === 15 || count === 31 ? 2 : 0;
  const last = ranks[len - 1];
  let same = 1;
  while (same < len && ranks[len - 1 - same] === last) same++;
  if (same > 1) return pts + (same === 2 ? 2 : same === 3 ? 6 : 12);
  return len >= 3 ? pts + runAtEnd(ranks, len) : pts;
}

// "15 for 2", "15 and a pair for 4", "Go for 1"
const PHRASE = { Pair: 'a pair', Go: 'go', 'Last card': 'last card', 'Three of a kind': 'three of a kind', 'Four of a kind': 'four of a kind' };
function phrase(items) {
  if (items.length === 1) return items[0].text;
  const words = items.map(i => PHRASE[i.text] || (i.text.startsWith('Run') ? `a ${i.text.toLowerCase()}` : i.text));
  const text = words.length === 2 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  return text[0].toUpperCase() + text.slice(1);
}

// ---------- the game ----------

export function newGame(cfg = {}, rand = Math.random) {
  const s = {
    v: 1, game: INFO.id, cfg: { level: 1, ...cfg },
    phase: 'crib', turn: null, dealer: rand() < 0.5 ? 0 : 1, handNo: 0,
    scores: [0, 0], back: [0, 0], history: [], result: null, winner: null,
  };
  startHand(s, rand);
  return s;
}

function startHand(s, rand) {
  const { hands, rest } = deal(rand, 2, 6);
  Object.assign(s, {
    phase: 'crib', turn: null, handNo: s.handNo + 1,
    hands, kept: [[], []], thrown: [[], []], crib: [], stock: rest, cut: null,
    peg: { count: 0, pile: [], played: [], go: [false, false], minValue: [1, 1] },
    pegged: [0, 0], pegItems: [[], []], heels: 0, gained: [0, 0],
    result: null, said: [null, null], notice: null, seen: [],
  });
}

export function waiting(s) {
  if (s.phase === 'crib') return [0, 1].filter(seat => !s.thrown[seat].length);
  if (s.phase === 'peg') return [s.turn];
  return [];
}

const fits = (s, card) => s.peg.count + valueOf(card) <= 31;
const canPlay = (s, seat) => s.hands[seat].some(c => fits(s, c));

// [] while pegging means the seat must say Go
export function legalPlays(s, seat) {
  if (s.phase !== 'peg' || seat !== s.turn) return [];
  return s.hands[seat].filter(c => fits(s, c));
}

export function apply(s, seat, move) {
  if (!move || typeof move !== 'object') throw new Error('no move');
  if (seat !== 0 && seat !== 1) throw new Error(`no seat ${seat}`);
  if (s.phase === 'crib' && move.type === 'crib') return throwToCrib(s, seat, move.cards);
  if (s.phase === 'peg' && move.type === 'play') return playCard(s, seat, move.card);
  if (s.phase === 'peg' && move.type === 'go') return sayGo(s, seat);
  throw new Error(`can't ${move.type} in the ${s.phase} phase`);
}

export function nextHand(s, rand = Math.random) {
  if (s.phase === 'over') return;
  if (s.phase !== 'end') throw new Error('the hand is not over');
  if (s.winner !== null) { s.phase = 'over'; return; }
  s.dealer = 1 - s.dealer;
  startHand(s, rand);
}

function throwToCrib(s, seat, cards) {
  if (s.thrown[seat].length) throw new Error('already gave two cards to the crib');
  if (!Array.isArray(cards) || cards.length !== 2 || cards[0] === cards[1] || !cards.every(c => s.hands[seat].includes(c))) {
    throw new Error('give two of your own cards to the crib');
  }
  s.notice = null;
  for (const c of cards) take(s.hands[seat], c);
  s.thrown[seat] = cards.slice();
  s.kept[seat] = s.hands[seat].slice();
  s.crib.push(...cards);
  if (s.thrown[0].length && s.thrown[1].length) cutStarter(s);
}

// The stock was shuffled with the deal, so its top card is a random cut
function cutStarter(s) {
  s.cut = s.stock.pop();
  s.phase = 'peg';
  s.turn = 1 - s.dealer;
  s.notice = `The starter is ${short(s.cut)}`;
  if (rankOf(s.cut) !== 11) return;
  s.heels = 2;
  s.said[s.dealer] = 'His heels for 2';
  s.notice += ': his heels, 2 for the dealer';
  addPoints(s, s.dealer, 2);
  if (s.winner !== null) endHand(s);
}

function playCard(s, seat, card) {
  if (seat !== s.turn) throw new Error('not your turn');
  if (!s.hands[seat].includes(card)) throw new Error(`card ${card} is not in the hand`);
  if (!fits(s, card)) throw new Error('that card would take the count over 31');
  s.notice = null;
  const peg = s.peg, other = 1 - seat;
  take(s.hands[seat], card);
  peg.count += valueOf(card);
  peg.pile.push({ seat, card });
  peg.played.push({ seat, card });
  s.seen.push({ seat, card });

  const items = pegScore(peg.pile.map(p => p.card)).items.map(({ text, pts }) => ({ text, pts }));
  const out = !s.hands[0].length && !s.hands[1].length;
  // The other seat plays next unless it has said Go (or has nothing left);
  // then this seat goes on while it can, and takes the go when it can't
  const otherNext = !out && !peg.go[other] && s.hands[other].length > 0;
  const ends = peg.count === 31 || (!otherNext && !canPlay(s, seat));
  if (peg.count !== 31) {
    if (out) items.push({ text: 'Last card', pts: 1 });
    else if (ends) items.push({ text: 'Go', pts: 1 });
  }
  scorePeg(s, seat, items, card);
  if (s.winner !== null) return endHand(s);
  if (out) return show(s);
  if (ends) return restartCount(s, other);
  s.turn = otherNext ? other : seat;
}

function sayGo(s, seat) {
  if (seat !== s.turn) throw new Error('not your turn');
  if (canPlay(s, seat)) throw new Error('you have a card that fits, so you must play it');
  s.notice = null;
  const peg = s.peg, other = 1 - seat;
  peg.go[seat] = true;
  // Public knowledge: every card this seat still holds is worth more than what's left to 31
  peg.minValue[seat] = Math.max(peg.minValue[seat], 32 - peg.count);
  s.said[seat] = 'Go';
  if (canPlay(s, other)) { s.turn = other; return; }
  // The other seat played the last card, so the go is its point
  scorePeg(s, other, [{ text: 'Go', pts: 1 }]);
  if (s.winner !== null) return endHand(s);
  restartCount(s, seat);
}

// After a go or 31 the count goes back to 0 and the seat that didn't play
// the last card leads, if it has any cards left
function restartCount(s, leader) {
  s.peg.count = 0;
  s.peg.pile = [];
  s.peg.go = [false, false];
  s.turn = s.hands[leader].length ? leader : 1 - leader;
  s.notice = 'The count starts again from 0';
}

function scorePeg(s, seat, items, card) {
  const total = items.reduce((a, i) => a + i.pts, 0);
  if (!total) { s.said[seat] = null; return; }
  const text = phrase(items);
  s.said[seat] = `${text} for ${total}`;
  s.pegItems[seat].push(card === undefined ? { text, pts: total } : { text, pts: total, cards: [card] });
  s.pegged[seat] += total;
  addPoints(s, seat, total);
}

// Scores stop at 121, and the first seat there wins at once
function addPoints(s, seat, pts) {
  if (!pts || s.winner !== null) return;
  const before = s.scores[seat], after = Math.min(TARGET, before + pts);
  s.back[seat] = before;
  s.scores[seat] = after;
  s.gained[seat] += after - before;
  if (after >= TARGET) s.winner = seat;
}

// The non-dealer counts first, then the dealer's hand, then the crib, and
// counting stops as soon as someone has won
function show(s) {
  const d = s.dealer, pone = 1 - d;
  const counts = [];
  for (const [col, what, cards, isCrib] of [[pone, 'Hand', s.kept[pone], false], [d, 'Hand', s.kept[d], false], [d, 'Crib', s.crib, true]]) {
    if (s.winner !== null) break;
    const { items, total } = countHand(cards, s.cut, isCrib);
    counts.push({ col, what, cards: cards.slice(), cut: s.cut, items, total });
    addPoints(s, col, total);
  }
  endHand(s, counts);
}

function endHand(s, counts = []) {
  const d = s.dealer, pone = 1 - d;
  const parts = [pone, d].map(col => ({ col, what: 'Pegging', items: s.pegItems[col].slice(), total: s.pegged[col] }));
  if (s.heels) parts.push({ col: d, what: 'His heels', items: [{ text: 'Jack turned up', pts: 2, cards: [s.cut] }], total: 2 });
  parts.push(...counts);
  const notes = [];
  if (s.winner !== null) {
    const loser = s.scores[1 - s.winner];
    if (loser < 61) notes.push('Double skunk');
    else if (loser < 91) notes.push('Skunk');
  }
  const big = counts.reduce((a, p) => (p.total > a.total ? p : a), { total: 0 });
  if (big.total === 29) notes.push('29 hand!');
  else if (big.total >= 24) notes.push(`${big.total} ${big.what === 'Crib' ? 'crib' : 'hand'}`);
  const note = notes.join(', ');
  s.phase = 'end';
  s.turn = null;
  s.result = { change: s.gained.slice(), note, parts };
  s.history.push({ points: s.gained.slice(), note });
}
