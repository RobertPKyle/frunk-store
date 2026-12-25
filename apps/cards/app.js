// The card table: draws whichever game is up, takes the player's taps and runs
// the bots on timers. Each game's rules live in their own module (hearts.js,
// spades.js, euchre.js, cribbage.js) as a plain state object that is saved
// after every move, so reopening the app carries on from the same card.
import { memberGate } from '../_shared/members.js';
import { installCards, sound, rng, newSeed, BACKS, cardName } from '../_shared/cards.js';
import { bySuit, suitOf, SUIT_CH, SUIT_NAMES, short } from './tricks.js';
import * as hearts from './hearts.js';
import * as heartsBot from './hearts-bot.js';
import * as spades from './spades.js';
import * as spadesBot from './spades-bot.js';
import * as euchre from './euchre.js';
import * as euchreBot from './euchre-bot.js';
import * as cribbage from './cribbage.js';
import * as cribbageBot from './cribbage-bot.js';

await memberGate('cards');

const GAMES = {
  hearts: { rules: hearts, bot: heartsBot, suits: '♥♠', blurb: 'Dodge the hearts and the queen of spades. Lowest score wins.' },
  spades: { rules: spades, bot: spadesBot, suits: '♠♦', blurb: 'Bid your tricks with a partner. Spades always trump. To 500.' },
  euchre: { rules: euchre, bot: euchreBot, suits: '♣♥', blurb: 'Five cards, bowers high. Make trump with a partner. To 10.' },
  cribbage: { rules: cribbage, bot: cribbageBot, suits: '♦♣', blurb: 'Fifteens, pairs and runs, one on one. Peg to 121.' },
};
const LEVELS = ['Easy', 'Normal', 'Hard'];

const PREFS_KEY = 'frunk.cards.prefs', SETUP_KEY = 'frunk.cards.setup';
const gameKey = id => `frunk.cards.game.${id}`;
const $ = id => document.getElementById(id);
const load = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const store = (key, value) => { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch {} };

const prefs = { sound: true, fast: false, fourColor: false, back: 'blue', ...load(PREFS_KEY) };
const setup = { game: 'hearts', level: 1, stick: false, ...load(SETUP_KEY) };
if (!GAMES[setup.game]) setup.game = 'hearts';
const deal = rng(newSeed());

let id = null;          // the game on the table
let G = null;           // its rules and bot modules
let s = null;           // its state
let timer = null;
let picked = [];        // cards raised in the hand: one to play, or the ones to pass
let hinted = null;      // the move the Hint button suggested
let showing = null;     // a finished trick or pegging run left on the table for a moment
let peeking = false;    // the last trick shown in place of this one
let alone = false;      // Euchre: the Alone switch while bidding
let fly = null;         // the card just played, to slide in from where it came
let dealtHand = null;   // the hand whose deal has been animated

const savedGame = gid => {
  const st = load(gameKey(gid));
  return st && st.v === 1 && st.game === gid && st.phase !== 'over' ? st : null;
};
const save = () => { if (s && id) store(gameKey(id), s); };
// A hand's number on the score sheet. handNo counts deals, and a Euchre deal
// that everyone passed has no row there.
const handNumber = st => st.history.length + (['end', 'over'].includes(st.phase) ? 0 : 1);

// ---------- names ----------

const two = () => G.rules.INFO.seats === 2;
const NAMES = ['You', 'Mia', 'Leo', 'Sam'];
const nameOf = seat => (two() ? ['You', 'Leo'][seat] : NAMES[seat]);
const posOf = seat => (two() ? ['bottom', 'top'] : ['bottom', 'left', 'top', 'right'])[seat];
const teams = () => G.rules.INFO.cols === 'team';
const colNames = () => (teams() ? ['Us', 'Them'] : Array.from({ length: G.rules.INFO.seats }, (_, i) => nameOf(i)));
const colOf = seat => (teams() ? seat % 2 : seat);
const signed = n => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const num = n => (n < 0 ? `−${-n}` : String(n));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const suitHTML = suit => `<span class="suit${suit === 1 || suit === 2 ? ' red-suit' : ''}">${SUIT_CH[suit]}</span>`;
const cardHTML = (n, cls = '') => `<i class="card c${n} ${cls}"></i>`;
const backHTML = (cls = '') => `<i class="card down ${cls}"></i>`;
const setHTML = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };
const passTarget = () => (s.passDir === 3 ? null : (0 + hearts.PASS_TO[s.passDir]) % 4);

// ---------- running the game ----------

const pause = ms => (prefs.fast ? ms * 0.35 : ms);
function later(ms, fn) {
  clearTimeout(timer);
  timer = setTimeout(fn, pause(ms));
}

function advance() {
  clearTimeout(timer);
  hinted = null;
  save();
  if (!s) return;
  if (showing) {
    render();
    later(showing.kind === 'trick' ? 1000 : 1200, sweep);
    return;
  }
  if (s.phase === 'end' || s.phase === 'over') {
    render();
    if ($('result').hidden) later(450, showResult);
    return;
  }
  const seats = G.rules.waiting(s);
  if (seats.includes(0)) {
    // when everyone chooses at once (passing, the crib) the bots choose now
    const bots = seats.filter(seat => seat !== 0);
    for (const seat of bots) botMove(seat);
    if (bots.length) save();
    render();
    return;
  }
  render();
  if (seats.length) {
    const wait = s.phase === 'play' || s.phase === 'peg' ? 650 : 850;
    later(wait, () => { botMove(seats[0]); advance(); });
  }
}

function botMove(seat) {
  doMove(seat, G.bot.chooseMove(s, seat, s.cfg.level, Math.random));
}

function doMove(seat, move) {
  const lastBefore = s.lastTrick;
  const pileBefore = s.peg ? s.peg.pile.slice() : null;
  const countBefore = s.peg ? s.peg.count : 0;
  const from = move.type === 'play' ? sourceRect(seat, move.card) : null;
  G.rules.apply(s, seat, move);
  picked = [];
  peeking = false;
  alone = false;
  if (move.type === 'play') {
    fly = { seat, card: move.card, from };
    sound.play('place');
  } else if (move.cards) sound.play('deal');
  else if (move.type === 'order' || move.type === 'call' || move.type === 'discard') sound.play('flip');
  // a finished trick stays put for a moment, then goes to its winner
  if (s.lastTrick && s.lastTrick !== lastBefore && s.lastTrick.plays) {
    showing = { kind: 'trick', plays: s.lastTrick.plays, winner: s.lastTrick.winner };
  } else if (pileBefore && s.peg) {
    // Cribbage: the count went back to 0, so keep the run that got there on show
    const run = move.type === 'play' ? [...pileBefore, { seat, card: move.card }] : pileBefore;
    if (run.length && s.peg.pile.length < run.length && s.phase === 'peg') {
      const count = move.type === 'play' ? countBefore + Math.min(10, (move.card % 13) + 1) : countBefore;
      showing = { kind: 'pile', plays: run, count };
    }
  }
}

// The finished trick slides off toward whoever took it
function sweep() {
  // Change game may be tapped while the cards slide, and then the bots must not play on
  const swept = showing;
  const done = () => { if (showing !== swept) return; showing = null; advance(); };
  if (!showing || showing.kind !== 'trick' || matchMedia('(prefers-reduced-motion: reduce)').matches) { done(); return; }
  const target = seatBox(showing.winner);
  const cards = [...document.querySelectorAll('#trick .slot .card')];
  if (!target || !cards.length) { done(); return; }
  let left = cards.length;
  for (const el of cards) {
    const r = el.getBoundingClientRect();
    const dx = target.left + target.width / 2 - (r.left + r.width / 2);
    const dy = target.top + target.height / 2 - (r.top + r.height / 2);
    el.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(.35)`, opacity: 0 }],
      { duration: pause(300), easing: 'cubic-bezier(.4,0,.8,.6)', fill: 'forwards' })
      .finished.then(() => { if (--left === 0) done(); }, done);
  }
}

// Where a card comes from: the player's hand, or the bot's place at the table
function sourceRect(seat, card) {
  if (seat === 0) {
    const b = document.querySelector(`#hand [data-card="${card}"] .card`);
    if (b) return b.getBoundingClientRect();
  }
  return seatBox(seat);
}
function seatBox(seat) {
  if (seat === 0) return $('hand').getBoundingClientRect();
  const box = $(`pos-${posOf(seat)}`);
  // the backs are hidden on a phone, so then the name
  const el = [box.querySelector('.backs .card:last-child'), box.querySelector('.chip')].find(e => e && e.getBoundingClientRect().width);
  return el ? el.getBoundingClientRect() : null;
}

function slideIn() {
  if (!fly) return;
  const { seat, card, from } = fly;
  fly = null;
  if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.querySelector(`#trick .slot[data-seat="${seat}"] .card.c${card}, #pile .card.c${card}`);
  if (!el) return;
  const to = el.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const k = Math.max(0.3, Math.min(1.6, from.width / to.width));
  el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${k})` }, { transform: 'none' }],
    { duration: pause(260), easing: 'cubic-bezier(.2,.7,.3,1)' });
}

// ---------- what the player is asked ----------

function prompt() {
  if (!s || showing || !G.rules.waiting(s).includes(0)) return null;
  switch (s.phase) {
    case 'play': case 'peg': return { kind: 'play' };
    case 'pass': return { kind: 'pick', n: 3 };
    case 'crib': return { kind: 'pick', n: 2 };
    case 'discard': return { kind: 'pick', n: 1 };
    case 'bid': return { kind: 'bid' };
    case 'order': return { kind: 'order' };
    case 'call': return { kind: 'call' };
    default: return null;
  }
}

function tapCard(card) {
  const p = prompt();
  if (!p) return;
  if (p.kind === 'play') {
    if (!G.rules.legalPlays(s, 0).includes(card)) return;
    if (picked[0] === card) { playMine({ type: 'play', card }); return; }
    picked = [card];
  } else if (p.kind === 'pick') {
    if (picked.includes(card)) {
      if (p.n === 1) { playMine({ type: 'discard', card }); return; }
      picked = picked.filter(c => c !== card);
    } else {
      picked = [...picked, card].slice(-p.n);
    }
  } else return;
  hinted = null;
  render();
}

function playMine(move) {
  sound.wake();
  doMove(0, move);
  advance();
}

function act(name, value) {
  const p = prompt();
  if (!p) return;
  if (name === 'hint') { giveHint(); return; }
  if (name === 'alone') { alone = !alone; render(); return; }
  if (name === 'play' && picked.length === 1) playMine({ type: 'play', card: picked[0] });
  else if (name === 'go') playMine({ type: 'go' });
  else if (name === 'give' && picked.length === p.n) {
    playMine(s.phase === 'pass' ? { type: 'pass', cards: picked.slice() }
      : s.phase === 'crib' ? { type: 'crib', cards: picked.slice() } : { type: 'discard', card: picked[0] });
  } else if (name === 'bid') playMine({ type: 'bid', bid: Number(value) });
  else if (name === 'order') playMine({ type: 'order', alone });
  else if (name === 'call') playMine({ type: 'call', suit: Number(value), alone });
  else if (name === 'pass') playMine({ type: 'pass' });
}

// The Hint asks the Hard bot what it would do in the player's seat
function giveHint() {
  const move = G.bot.chooseMove(s, 0, 2, Math.random);
  hinted = move;
  if (move.type === 'play' || move.type === 'discard') picked = [move.card];
  else if (move.cards) picked = move.cards.slice();
  if (move.type === 'order' || move.type === 'call') alone = !!move.alone;
  render();
}
const hintIs = (type, value) => hinted && hinted.type === type
  && (value === undefined || String(type === 'bid' ? hinted.bid : hinted.suit) === String(value));

// ---------- drawing the table ----------

function render() {
  if (!s) return;
  document.body.dataset.game = id;
  renderScoreBtn();
  renderSeats();
  renderBoard();
  renderCentre();
  renderBar();
  renderHand();
  slideIn();
}

function renderScoreBtn() {
  const sc = s.scores;
  let top;
  if (teams()) top = `Us ${num(sc[0])} · Them ${num(sc[1])}`;
  else if (two()) top = `You ${sc[0]} · Leo ${sc[1]}`;
  else top = `To ${G.rules.INFO.target}, low wins`;
  setHTML($('scoreBtn'), `<small>Hand ${handNumber(s)} · scores ▸</small><b>${top}</b>`);
}

function seatSub(seat) {
  if (id === 'hearts') return s.phase === 'pass' ? '' : `Taken ${s.points[seat]}`;
  if (id === 'spades') {
    const bid = s.bids?.[seat];
    return `${bid === null || bid === undefined ? 'Bid –' : bid === 0 ? 'Nil' : `Bid ${bid}`} · Won ${s.won[seat]}`;
  }
  if (id === 'euchre') {
    if (s.sitOut === seat) return 'Sitting out';
    return s.trump === null || s.trump === undefined ? '' : `Tricks ${s.won[seat]}`;
  }
  if (id === 'cribbage') return s.pegged ? `Pegged ${s.pegged[seat]} this hand` : '';
  return '';
}

function badges(seat) {
  let out = '';
  if (seat === s.dealer) out += '<span class="badge">Dealer</span>';
  if (id === 'euchre' && s.maker === seat && s.trump !== null && s.trump !== undefined) {
    out += `<span class="badge red">${SUIT_CH[s.trump]} ${s.alone ? 'alone' : 'called'}</span>`;
  }
  return out;
}

function renderSeats() {
  const turnSeats = s.phase === 'end' || s.phase === 'over' || showing ? [] : G.rules.waiting(s);
  for (const pos of ['top', 'left', 'right']) {
    const el = $(`pos-${pos}`);
    const seat = [1, 2, 3].find(x => x < G.rules.INFO.seats && posOf(x) === pos);
    if (seat === undefined) { el.innerHTML = ''; el.hidden = true; continue; }
    el.hidden = false;
    el.dataset.seat = seat;
    el.classList.toggle('turn', turnSeats.includes(seat));
    el.classList.toggle('out', id === 'euchre' && s.sitOut === seat);
    const score = teams() ? '' : `<b class="score">${s.scores[seat]}</b>`;
    const n = s.hands[seat].length;
    const backs = Array.from({ length: n }, () => backHTML()).join('');
    const said = s.said?.[seat];
    const sub = seatSub(seat);
    const partner = teams() && seat === 2 ? ' <span class="sub">partner</span>' : '';
    if (!el.firstElementChild) el.innerHTML = '<div class="seat-main"></div><div class="say-slot"></div>';
    setHTML(el.firstElementChild, `<div class="chip"><span class="avatar">${nameOf(seat)[0]}</span><span class="name">${nameOf(seat)}</span>${partner}${badges(seat)}${score}</div>`
      + (sub ? `<div class="sub">${sub}</div>` : '')
      + `<div class="backs" aria-label="${plural(n, 'card')}"><span class="fan-backs">${backs}</span><span class="n">${n}</span></div>`);
    bubble(el.lastElementChild, s.phase === 'end' || s.phase === 'over' ? null : said);
  }
}

// What a seat just said, in a bubble that fades after a while; bids and
// trump calls stay up while the bidding goes round. A bubble is only drawn
// again when the words change, so its animation doesn't restart.
function bubble(slot, text) {
  const stay = ['bid', 'order', 'call'].includes(s.phase);
  const b = slot.firstElementChild;
  if (!text) { slot.textContent = ''; return; }
  if (b && b.textContent === text) { b.classList.toggle('stay', stay); return; }
  slot.innerHTML = `<div class="bubble${stay ? ' stay' : ''}">${text}</div>`;
}

// Cribbage's board: a lane of 121 holes for each player, in groups of five
function renderBoard() {
  const el = $('board');
  if (id !== 'cribbage') { el.hidden = true; return; }
  el.hidden = false;
  const W = 1000, x = n => (n <= 0 ? 80 : n >= 121 ? 986 : 96 + (n - 1) * 6.98 + Math.floor((n - 1) / 5) * 1.9);
  const lane = (y, seat, color) => {
    let holes = '';
    for (let n = 1; n <= 120; n++) holes += `<circle cx="${x(n).toFixed(1)}" cy="${y}" r="1.9"/>`;
    const front = s.scores[seat], back = s.back ? s.back[seat] : null;
    const peg = (n, o) => `<circle cx="${x(n).toFixed(1)}" cy="${y}" r="5" fill="${color}" opacity="${o}" stroke="#06231a" stroke-width="1.5"/>`;
    return `<g fill="#06231a">${holes}<circle cx="${x(0)}" cy="${y}" r="3"/><circle cx="${x(121)}" cy="${y}" r="5"/></g>`
      + (back !== null && back !== front ? peg(back, 0.5) : '') + peg(front, 1)
      + `<text x="14" y="${y + 5}" fill="${color}" font-size="15" font-weight="700">${seat ? 'Leo' : 'You'}</text>`;
  };
  const marks = [30, 60, 90].map(n => `<text x="${x(n + 0.5).toFixed(1)}" y="40" text-anchor="middle" fill="#a9c9b8" font-size="10">${n}</text>`).join('')
    + `<line x1="${x(90.5).toFixed(1)}" y1="10" x2="${x(90.5).toFixed(1)}" y2="58" stroke="#e9b949" stroke-width="1" stroke-dasharray="2 3" opacity=".6"/>`;
  setHTML(el, `<svg viewBox="0 0 ${W} 64" role="img" aria-label="Peg board: you ${s.scores[0]}, Leo ${s.scores[1]}">`
    + `<rect x="2" y="2" width="${W - 4}" height="60" rx="12" fill="#8a5a2b"/><rect x="5" y="5" width="${W - 10}" height="54" rx="10" fill="#a8733d"/>`
    + lane(20, 1, '#ff8a70') + lane(48, 0, '#ffe27a') + marks + '</svg>');
}

function renderCentre() {
  peekBtn();
  if (id === 'cribbage') { renderCribCentre(); return; }
  const tags = [];
  let plays = showing ? showing.plays : s.trick;
  let winner = showing ? showing.winner : null;
  if (peeking && s.lastTrick) { plays = s.lastTrick.plays; winner = s.lastTrick.winner; }
  if (id === 'hearts') {
    if (s.phase === 'pass') tags.push(`Pass three cards <b>${hearts.PASS_NAMES[s.passDir]}</b> to ${nameOf(passTarget())}`);
    else if (s.phase === 'play' && hearts.tricksDone(s) === 0 && !s.trick.length && !showing) tags.push('Two of clubs leads');
    else if (s.broken) tags.push(`${suitHTML(1)} Hearts broken`);
  } else if (id === 'spades') {
    if (s.phase === 'bid') {
      const us = [0, 2].map(x => s.bids[x]).filter(b => b !== null), them = [1, 3].map(x => s.bids[x]).filter(b => b !== null);
      tags.push(`Bids: us <b>${us.length ? us.reduce((a, b) => a + b, 0) : '–'}</b> · them <b>${them.length ? them.reduce((a, b) => a + b, 0) : '–'}</b>`);
    } else {
      const bidOf = t => [t, t + 2].reduce((a, x) => a + (s.bids[x] || 0), 0);
      const tookOf = t => s.won[t] + s.won[t + 2];
      tags.push(`${suitHTML(0)} trump${s.broken ? ', broken' : ''} · us <b>${tookOf(0)}/${bidOf(0)}</b> · them <b>${tookOf(1)}/${bidOf(1)}</b>`);
    }
    if (s.bags[0] || s.bags[1]) tags.push(`Bags: us <b>${s.bags[0]}</b> · them <b>${s.bags[1]}</b>`);
  } else if (id === 'euchre') {
    if (s.trump !== null && s.trump !== undefined) {
      const by = s.maker === 0 ? 'you' : nameOf(s.maker);
      tags.push(`Trump ${suitHTML(s.trump)} by ${by}${s.alone ? ' alone' : ''} · us <b>${s.won[0] + s.won[2]}</b> · them <b>${s.won[1] + s.won[3]}</b>`);
    } else if (s.phase === 'order') tags.push(`${nameOf(s.dealer)} dealt · round one`);
    else if (s.phase === 'call') tags.push(`${suitHTML(s.turnedDown)} turned down · name another suit`);
  }
  if (peeking && s.lastTrick) tags.unshift(`Last trick: <b>${nameOf(s.lastTrick.winner)}</b> took it`);
  setHTML($('info'), tags.map(t => `<span class="tag">${t}</span>`).join(''));

  let html = plays.map(p => `<div class="slot${p.seat === winner ? ' win' : ''}" data-seat="${p.seat}" data-pos="${posOf(p.seat)}">${cardHTML(p.card)}</div>`).join('');
  if (id === 'euchre' && (s.phase === 'order' || (s.phase === 'discard' && s.dealer !== 0))) {
    html += `<div class="kitty">${backHTML()}${s.phase === 'order' ? cardHTML(s.up, 'turned') : backHTML('turned')}</div>`;
  } else if (id === 'euchre' && s.phase === 'call') {
    html += `<div class="kitty">${backHTML()}${backHTML('turned')}</div>`;
  }
  const t = $('trick');
  t.classList.toggle('peeking', peeking);
  setHTML(t, html);
}

const canPeek = () => id !== 'cribbage' && s.lastTrick && !showing && s.phase === 'play';
function peekBtn() {
  if (!canPeek()) peeking = false;
}
const peekHTML = () => (canPeek() ? `<button type="button" class="act quiet${peeking ? ' on' : ''}" data-act="peek" aria-pressed="${peeking}">Last trick</button>` : '');

function renderCribCentre() {
  setHTML($('info'), '');
  const crib = s.crib || [];
  const cribName = s.dealer === 0 ? 'Your crib' : "Leo's crib";
  const pack = `<div class="crib-table"><div class="stack">${backHTML()}${s.cut !== null && s.cut !== undefined ? cardHTML(s.cut) : backHTML()}</div><span class="stack-label">${s.cut !== null && s.cut !== undefined ? 'Cut' : 'Pack'}</span></div>`;
  const cribPile = `<div class="crib-table"><div class="stack">${crib.length ? crib.slice(0, 2).map(() => backHTML()).join('') : '<i class="card down" style="opacity:.25"></i>'}</div><span class="stack-label">${cribName}</span></div>`;
  let run = s.peg ? s.peg.pile : [];
  let count = s.peg ? s.peg.count : 0;
  if (showing?.kind === 'pile') { run = showing.plays; count = showing.count; }
  const pile = run.map(p => cardHTML(p.card, p.seat === 1 ? 'theirs' : '')).join('');
  const countRow = s.phase === 'peg' || showing
    ? `<div class="count-row"><span>Count</span><b class="count">${count}</b></div>` : '<div class="count-row"></div>';
  setHTML($('trick'), `<div style="display:flex;align-items:center;gap:calc(var(--tw)*.4);height:100%;justify-content:center">${pack}<div>${countRow}<div id="pile">${pile}</div></div>${cribPile}</div>`);
}

function renderBar() {
  const p = prompt();
  const lines = [];
  let acts = '';
  const hint = '<button type="button" class="act quiet" data-act="hint">Hint</button>';
  if (p) {
    if (p.kind === 'play') {
      const legal = G.rules.legalPlays(s, 0);
      if (id === 'cribbage' && !legal.length) {
        lines.push(`No card keeps the count at 31 or under.`);
        acts = `<button type="button" class="act hot${hintIs('go') ? ' hinted' : ''}" data-act="go">Go</button>`;
      } else {
        lines.push(playLine());
        acts = `<button type="button" class="act hot" data-act="play"${picked.length === 1 ? '' : ' disabled'}>Play</button>${hint}`;
      }
    } else if (p.kind === 'pick') {
      const left = p.n - picked.length;
      let label;
      if (s.phase === 'pass') {
        label = `Pass to ${nameOf(passTarget())}`;
        lines.push(left ? `Pick ${plural(left, 'more card')} to pass ${hearts.PASS_NAMES[s.passDir]}.` : `Pass these three to ${nameOf(passTarget())}?`);
      } else if (s.phase === 'crib') {
        label = s.dealer === 0 ? 'To your crib' : "To Leo's crib";
        lines.push(left ? `Pick ${plural(left, 'more card')} for ${s.dealer === 0 ? 'your' : "Leo's"} crib.` : `Put these two in ${s.dealer === 0 ? 'your' : "Leo's"} crib?`);
      } else {
        label = 'Discard';
        lines.push(`You picked up the ${cardName(s.up)}. Pick a card to discard.`);
      }
      acts = `<button type="button" class="act hot" data-act="give"${left ? ' disabled' : ''}>${label}</button>${hint}`;
    } else if (p.kind === 'bid') {
      lines.push('How many tricks will you take? Nil bets on none.');
      const partner = s.bids[2];
      if (partner !== null && partner !== undefined) lines.push(`Leo bid ${partner === 0 ? 'nil' : partner}.`);
      acts = `<div class="bids">${Array.from({ length: 14 }, (_, n) => `<button type="button" class="act${n === 0 ? ' quiet' : ''}${hintIs('bid', n) ? ' hinted' : ''}" data-act="bid" data-value="${n}">${n === 0 ? 'Nil' : n}</button>`).join('')}</div>${hint}`;
    } else if (p.kind === 'order') {
      const dealer = s.dealer === 0;
      lines.push(dealer ? `Pick up the ${cardName(s.up)} and make ${SUIT_NAMES[suitOf(s.up)]} trump?` : `Order ${nameOf(s.dealer)} to pick up the ${cardName(s.up)}, making ${SUIT_NAMES[suitOf(s.up)]} trump?`);
      acts = `<button type="button" class="act hot${hintIs('order') ? ' hinted' : ''}" data-act="order">${dealer ? 'Pick up' : 'Order up'}</button>`
        + aloneBtn() + `<button type="button" class="act${hintIs('pass') ? ' hinted' : ''}" data-act="pass">Pass</button>${hint}`;
    } else if (p.kind === 'call') {
      const stuck = euchre.mustCall(s, 0);
      lines.push(stuck ? 'Stuck as dealer: you must name trump.' : 'Name a trump suit, or pass.');
      acts = [0, 1, 2, 3].filter(x => x !== s.turnedDown).map(x => `<button type="button" class="act suit${x === 1 || x === 2 ? ' red' : ''}${hintIs('call', x) ? ' hinted' : ''}" data-act="call" data-value="${x}" aria-label="${SUIT_NAMES[x]}">${SUIT_CH[x]}</button>`).join('')
        + aloneBtn() + (stuck ? '' : `<button type="button" class="act${hintIs('pass') ? ' hinted' : ''}" data-act="pass">Pass</button>`) + hint;
    }
  } else if (showing?.kind === 'trick') {
    lines.push(showing.winner === 0 ? 'You take the trick.' : `${nameOf(showing.winner)} takes the trick.`);
  } else if (s.phase === 'end' || s.phase === 'over') {
    lines.push('Hand over.');
  } else {
    const seats = G.rules.waiting(s);
    if (seats.length) lines.push(`<span class="dim">${nameOf(seats[0])} is thinking…</span>`);
  }
  const mine = myLine();
  // the player's own last words where the bots' show in bubbles: pegging and Euchre's bidding
  const speaks = s.phase === 'peg' || s.phase === 'order' || s.phase === 'call';
  const mySaid = s.said?.[0] && speaks ? `<p class="note">You: ${s.said[0]}</p>` : '';
  const notice = (s.notice ? `<p class="note">${s.notice}</p>` : '') + mySaid;
  setHTML($('say'), lines.map((l, i) => `<p class="line${i ? ' dim' : ''}">${l}</p>`).join('') + notice + (mine ? `<p class="note">${mine}</p>` : ''));
  setHTML($('acts'), (p?.kind === 'play' || !p ? peekHTML() : '') + acts);
  $('bar').classList.toggle('stacked', p?.kind === 'bid');
  document.body.classList.toggle('my-turn', !!p);
}

const aloneBtn = () => `<button type="button" class="act quiet${alone ? ' on' : ''}${hinted && hinted.alone ? ' hinted' : ''}" data-act="alone" aria-pressed="${alone}">Alone</button>`;

function playLine() {
  if (id === 'cribbage') return `Your turn. The count is ${s.peg.count}.`;
  if (!s.trick.length) return 'Your lead.';
  const led = suitOf(s.trick[0].card);
  const ledSuit = id === 'euchre' && euchre.effSuit ? euchre.effSuit(s.trick[0].card, s.trump) : led;
  return `Your turn. Follow ${SUIT_NAMES[ledSuit]} if you can.`;
}

// The player's own numbers, under the status line
function myLine() {
  if (id === 'hearts') return s.phase === 'play' ? `You've taken ${plural(s.points[0], 'point')} this hand · score ${s.scores[0]}` : `Your score ${s.scores[0]}`;
  if (id === 'spades' && s.phase === 'play') return `You bid ${s.bids[0] === 0 ? 'nil' : s.bids[0]} and have won ${s.won[0]}`;
  if (id === 'euchre' && s.sitOut === 0) return 'Your partner is going alone: you sit this hand out.';
  if ((id === 'spades' || id === 'euchre') && s.dealer === 0) return 'Your deal';
  if (id === 'cribbage') return `${s.dealer === 0 ? 'Your deal' : "Leo's deal"} · you ${s.scores[0]}, Leo ${s.scores[1]}`;
  return '';
}

function renderHand() {
  const el = $('hand');
  const cards = G.rules.sortHand ? G.rules.sortHand(s.hands[0].slice(), s) : bySuit(s.hands[0]);
  const p = prompt();
  const legal = p?.kind === 'play' ? new Set(G.rules.legalPlays(s, 0)) : null;
  // the cards just passed in, or the card the dealer just picked up
  const fresh = new Set(id === 'hearts' && s.phase === 'play' && hearts.tricksDone(s) === 0 ? s.received[0]
    : id === 'euchre' && s.phase === 'discard' && s.dealer === 0 ? [s.up] : []);
  const dim = id === 'euchre' && s.sitOut === 0;
  const want = cards.map(c => ({
    c,
    cls: [
      picked.includes(c) ? 'up' : '',
      (legal && !legal.has(c)) || dim ? 'dim' : '',
      fresh.has(c) ? 'new' : '',
      hinted && (hinted.card === c || hinted.cards?.includes(c)) ? 'hinted' : '',
    ].join(' ').trim(),
    label: cardName(c) + (legal && !legal.has(c) ? ", can't be played now" : ''),
  }));
  // The same cards in the same order are only restyled, so a raised card
  // slides up rather than the whole hand being drawn again
  const now = [...el.children].map(b => Number(b.dataset.card));
  if (now.join() !== cards.join()) {
    el.innerHTML = want.map((w, i) => `<button type="button" data-card="${w.c}" style="--i:${i}">${cardHTML(w.c)}</button>`).join('');
  }
  [...el.children].forEach((b, i) => {
    if (b.className !== want[i].cls) b.className = want[i].cls;
    b.setAttribute('aria-label', want[i].label);
  });
  const key = `${id}:${s.handNo}`;
  if (dealtHand !== key) {
    dealtHand = key;
    el.classList.remove('deal');
    void el.offsetWidth;
    el.classList.add('deal');
    sound.play('deal');
    clearTimeout(el._deal);
    el._deal = setTimeout(() => el.classList.remove('deal'), 900);
  }
  placeHand();
}

// Spreads the hand across the width, overlapping as much as it must; on a
// tall screen a long hand takes two rows
function placeHand() {
  const el = $('hand');
  const buttons = [...el.children];
  if (!buttons.length) { el.style.height = ''; return; }
  const card = buttons[0].firstElementChild;
  const cw = card.offsetWidth, ch = card.offsetHeight;
  const W = el.clientWidth;
  const rows = innerWidth < innerHeight && buttons.length > 7 ? 2 : 1;
  const per = Math.ceil(buttons.length / rows);
  const lift = cw * 0.26;
  buttons.forEach((b, i) => {
    const row = Math.floor(i / per), col = i % per;
    const inRow = Math.min(per, buttons.length - row * per);
    const step = inRow > 1 ? Math.min(cw * 1.06, (W - cw) / (inRow - 1)) : 0;
    const width = cw + (inRow - 1) * step;
    b.style.left = `${(W - width) / 2 + col * step}px`;
    b.style.bottom = `${(rows - 1 - row) * ch * 0.56}px`;
    b.style.zIndex = i + 1;
  });
  el.style.height = `${ch + lift + (rows - 1) * ch * 0.56}px`;
}

// ---------- results ----------

function partHTML(part) {
  const name = colNames()[part.col] ?? '';
  const minis = part.cards?.length
    ? `<div class="minis">${part.cards.map(c => cardHTML(c)).join('')}${part.cut !== undefined && part.cut !== null ? cardHTML(part.cut, 'cut') : ''}</div>` : '';
  // Lines that say the same thing are put together: "Fifteen ×8" rather than eight lines
  const lines = [];
  for (const it of part.items) {
    const prev = lines[lines.length - 1];
    if (prev && prev.text === it.text) { prev.n++; prev.pts += it.pts; prev.cards = null; continue; }
    lines.push({ ...it, n: 1 });
  }
  const items = lines.map(it => {
    const who = it.seat !== undefined && it.seat !== null ? it.text.replace(/seat \d/, it.seat === 0 ? 'you' : nameOf(it.seat)) : it.text;
    const cards = it.cards?.length ? ` <small>${it.cards.map(short).join(' ')}</small>` : '';
    return `<li><span>${who}${it.n > 1 ? ` ×${it.n}` : ''}${cards}</span><b>${signed(it.pts)}</b></li>`;
  }).join('');
  return `<div class="part"><h4>${name}<span>${part.what || ''}</span></h4>${minis}${items ? `<ul>${items}</ul>` : ''}`
    + `<div class="total"><span>${teams() || two() ? 'Total' : 'Points'}</span><b>${id === 'hearts' ? part.total : signed(part.total)}</b></div></div>`;
}

function historyHTML(limit = 0) {
  const names = colNames();
  const rows = [];
  const run = names.map(() => 0);
  s.history.forEach((h, i) => {
    h.points.forEach((p, c) => { run[c] += p; });
    rows.push(`<tr><td>${i + 1}</td>${h.points.map((p, c) => `<td>${num(run[c])}<small>${id === 'hearts' ? `+${p}` : signed(p)}</small></td>`).join('')}<td class="note">${h.note || ''}</td></tr>`);
  });
  const shown = limit ? rows.slice(-limit) : rows;
  return `<div class="table-wrap"><table class="sheet-table"><thead><tr><th>Hand</th>${names.map(n => `<th>${n}</th>`).join('')}<th></th></tr></thead>`
    + `<tbody>${shown.join('') || `<tr><td colspan="${names.length + 2}">No hands scored yet.</td></tr>`}</tbody>`
    + `<tfoot><tr><td>Total</td>${s.scores.map(x => `<td>${num(x)}</td>`).join('')}<td></td></tr></tfoot></table></div>`;
}

function resultTitle() {
  const r = s.result, c = r.change;
  if (id === 'hearts') {
    if (r.moon !== null && r.moon !== undefined) return r.moon === 0 ? 'You shot the moon!' : `${nameOf(r.moon)} shot the moon`;
    return c[0] === 0 ? 'You took no points' : `You took ${plural(c[0], 'point')}`;
  }
  if (teams()) return `Us ${signed(c[0])} · Them ${signed(c[1])}`;
  return `You ${signed(c[0])} · Leo ${signed(c[1])}`;
}

function winnerTitle() {
  const w = s.winner;
  if (teams()) return w === 0 ? 'You and Leo win!' : 'Mia and Sam win';
  if (w === 0) return 'You win!';
  return `${nameOf(w)} wins`;
}

function showResult() {
  if (!s) return;
  if (s.phase === 'over') { showFinal(); return; }
  const r = s.result;
  if (!r) return;
  const end = s.winner !== null && s.winner !== undefined;
  const note = r.note && r.note !== 'moon' ? `<p class="lead">${r.note}</p>` : '';
  setHTML($('resultBox'), `<h2>${end ? winnerTitle() : resultTitle()}</h2>`
    + `<p class="lead">${G.rules.INFO.name} · hand ${handNumber(s)}${end ? ` · ${resultTitle()}` : ''}</p>${note}`
    + `<div class="parts">${r.parts.map(partHTML).join('')}</div>`
    + historyHTML(4)
    + `<button type="button" class="big hot" data-next>${end ? 'Final scores' : 'Next hand'}</button>`);
  $('result').hidden = false;
  $('result').scrollTop = 0;
}

function showFinal() {
  const names = colNames();
  const low = G.rules.INFO.low;
  const order = names.map((_, i) => i).sort((a, b) => (low ? s.scores[a] - s.scores[b] : s.scores[b] - s.scores[a]));
  const rows = order.map((c, i) => `<li class="${c === colOf(0) ? 'me' : ''}"><span>${i + 1}</span><span>${names[c]}${teams() ? ` <small class="sub">${c ? 'Mia and Sam' : 'You and Leo'}</small>` : ''}</span><b>${num(s.scores[c])}</b></li>`).join('');
  setHTML($('resultBox'), `<h2>${winnerTitle()}</h2><p class="lead">${G.rules.INFO.name} · ${plural(s.history.length, 'hand')} · ${LEVELS[s.cfg.level]} bots</p>`
    + `<ol class="standing">${rows}</ol>${historyHTML()}`
    + `<div class="row-btns"><button type="button" class="big" data-choose>Choose a game</button><button type="button" class="big hot" data-again>Play again</button></div>`);
  $('result').hidden = false;
  store(gameKey(id), null);
}

function openScores() {
  closeMenu();
  setHTML($('scoresBox'), `<h2>${G.rules.INFO.name} score sheet</h2><p class="lead">${scoreRule()}</p>${historyHTML()}`
    + '<button type="button" class="big" data-close>Close</button>');
  $('scores').hidden = false;
}
function scoreRule() {
  return {
    hearts: 'Points taken each hand. At 100 the lowest score wins.',
    spades: 'First team to 500 wins. A team at −200 loses.',
    euchre: 'First team to 10 wins.',
    cribbage: 'First to 121 wins.',
  }[id];
}

// ---------- setup, menu, rules ----------

function pickHTML(group, value, label, sub = '') {
  const on = String(setup[group]) === String(value) ? ' on' : '';
  return `<button type="button" class="pick${on}" data-group="${group}" data-value="${value}">${label}${sub ? `<span>${sub}</span>` : ''}</button>`;
}

function renderSetup() {
  $('games').innerHTML = Object.entries(GAMES).map(([gid, g]) => {
    const saved = savedGame(gid);
    const on = setup.game === gid ? ' on' : '';
    const where = saved ? `In progress · hand ${handNumber(saved)}` : '';
    return `<button type="button" class="game${on}" data-game="${gid}"><span class="suits">${[...g.suits].map(ch => suitHTML(SUIT_CH.indexOf(ch))).join('')}</span>`
      + `<b>${g.rules.INFO.name}</b><small>${g.blurb}</small><span class="saved">${where}</span></button>`;
  }).join('');
  $('levelPick').innerHTML = [0, 1, 2].map(n => pickHTML('level', n, LEVELS[n], ['Learning the game', 'A fair game', 'Plays to win'][n])).join('');
  const euchreOpts = setup.game === 'euchre';
  $('optRow').hidden = !euchreOpts;
  if (euchreOpts) {
    $('optLabel').textContent = 'Stick the dealer';
    $('optPick').innerHTML = pickHTML('stick', false, 'Off', 'All pass twice: new deal') + pickHTML('stick', true, 'On', 'The dealer must name trump');
  }
  const saved = savedGame(setup.game);
  $('keepBtn').hidden = !saved;
  $('startBtn').textContent = saved ? (confirmingNew ? 'Start over?' : 'New game') : 'Start';
}

let confirmingNew = false;
function openSetup() {
  clearTimeout(timer);
  showing = null;
  closeMenu();
  $('result').hidden = true;
  $('scores').hidden = true;
  confirmingNew = false;
  renderSetup();
  $('setup').hidden = false;
}

function useGame(gid, state) {
  id = gid;
  G = GAMES[gid];
  s = state;
  showing = null;
  peeking = false;
  picked = [];
  hinted = null;
  alone = false;
  dealtHand = null;
  setup.game = gid;
  store(SETUP_KEY, setup);
  $('setup').hidden = true;
  $('result').hidden = true;
  sound.wake();
  advance();
  if (s.phase === 'end') showResult();
}

function startGame() {
  const saved = savedGame(setup.game);
  if (saved && !confirmingNew) { confirmingNew = true; renderSetup(); return; }
  const cfg = { level: setup.level };
  if (setup.game === 'euchre') cfg.stick = !!setup.stick;
  useGame(setup.game, GAMES[setup.game].rules.newGame(cfg, deal));
}

const MENU = () => [
  ['setup', 'Change game', ''],
  ['rules', 'How to play', ''],
  ['scores', 'Score sheet', ''],
  ['sound', 'Sound', prefs.sound ? 'On' : 'Off'],
  ['fast', 'Bot speed', prefs.fast ? 'Fast' : 'Normal'],
  ['four', 'Four-color suits', prefs.fourColor ? 'On' : 'Off'],
  ['back', 'Card back', prefs.back[0].toUpperCase() + prefs.back.slice(1)],
];
function renderMenu() {
  $('menu').innerHTML = MENU().map(([k, label, value]) => `<button type="button" data-menu="${k}">${label}<span>${value}</span></button>`).join('');
}
const closeMenu = () => { $('menu').hidden = true; };

const HOW = {
  hearts: [
    'Four players, no partners. When someone reaches 100 at the end of a hand, the lowest score wins.',
    'Each hand starts by passing three cards: to the left, then right, then across, then no pass.',
    'The two of clubs leads the first trick. Follow the suit led if you can; the highest card of that suit takes the trick and leads the next.',
    'Every heart you take costs 1 point and the queen of spades 13. No hearts or queen on the first trick unless you have nothing else.',
    'Hearts can\'t be led until one has been thrown on another suit, unless you hold only hearts.',
    'Shoot the moon: take every heart and the queen, and everyone else gets 26 instead.',
  ],
  spades: [
    'You and Leo, across, play against Mia and Sam. First team to 500 wins; a team down at −200 loses.',
    'Everyone bids the tricks they expect to take. Your bids together are your team\'s contract. Nil bets you\'ll take none: +100 if you do, −100 if you don\'t.',
    'The player left of the dealer leads. Follow suit if you can, otherwise play anything. Spades are always trump.',
    'Spades can\'t be led until one has been played on another suit, unless you hold only spades.',
    'Make the contract: 10 points a trick bid, plus 1 for each extra trick (a bag). Miss it: lose 10 a trick bid. Every 10 bags costs 100 points.',
  ],
  euchre: [
    'You and Leo, across, play against Mia and Sam with five cards each from the 9s up. First team to 10 wins.',
    'A card is turned up. In turn, each player passes or orders the dealer to pick it up, making its suit trump. If all four pass, it\'s turned down and each may name another suit, or pass.',
    'The jack of trump (the right bower) is the top card, then the other jack of the same color (the left bower), which counts as trump. Then ace, king, queen, 10, 9.',
    'Follow the suit led if you can. The team that chose trump needs 3 tricks for 1 point, and all 5 for 2. Fail and the other team scores 2: euchred.',
    'Go alone with a strong hand: your partner sits out, and all 5 tricks score 4.',
  ],
  cribbage: [
    'You against Leo, first to 121. Each gets six cards and puts two in the crib, which belongs to the dealer.',
    'A card is cut from the pack. If it\'s a jack, the dealer pegs 2 (his heels).',
    'Pegging: take turns playing a card, adding to a count that can\'t pass 31. A count of 15 or 31 scores 2, a pair 2 (three of a kind 6, four 12), a run of three or more 1 a card.',
    'If you can\'t play, say Go: the other player plays on while they can and pegs 1 for the go (2 for 31), then the count starts again. The last card scores 1.',
    'The show: each hand counts with the cut card. Every 15 is 2, each pair 2, runs 1 a card, four cards of one suit 4 (5 with the cut; the crib needs all five), and the jack of the cut\'s suit 1 (nobs). Non-dealer first, then dealer, then the crib.',
  ],
};

function openRules(gid = id || setup.game) {
  closeMenu();
  const g = GAMES[gid];
  $('rulesBox').innerHTML = `<h2>How to play ${g.rules.INFO.name}</h2><ol class="how-list">${HOW[gid].map(l => `<li>${l}</li>`).join('')}</ol>`
    + '<p class="fine">Tap a card to raise it and tap it again, or press Play, to play it. Cards you can\'t play are dimmed. Hint shows what the Hard bot would do in your seat.</p>'
    + '<button type="button" class="big" data-close-rules>Close</button>';
  $('rules').hidden = false;
  $('rules').scrollTop = 0;
}

function applyLook() {
  installCards({ fourColor: prefs.fourColor, back: BACKS[prefs.back] ? prefs.back : 'blue' });
  sound.on = prefs.sound;
}

// ---------- taps ----------

$('hand').addEventListener('click', e => {
  const b = e.target.closest('[data-card]');
  if (b && s) tapCard(Number(b.dataset.card));
});
$('acts').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  if (b.dataset.act === 'peek') { peeking = !peeking; render(); return; }
  act(b.dataset.act, b.dataset.value);
});
$('scoreBtn').addEventListener('click', openScores);
$('scores').addEventListener('click', e => { if (e.target.closest('[data-close]') || e.target === $('scores')) $('scores').hidden = true; });
$('resultBox').addEventListener('click', e => {
  if (e.target.closest('[data-next]')) {
    $('result').hidden = true;
    G.rules.nextHand(s, deal);
    if (s.phase === 'over') { save(); showFinal(); return; }
    advance();
  } else if (e.target.closest('[data-again]')) {
    $('result').hidden = true;
    const cfg = { ...s.cfg };
    useGame(id, G.rules.newGame(cfg, deal));
  } else if (e.target.closest('[data-choose]')) {
    s = null;
    openSetup();
  }
});
$('setup').addEventListener('click', e => {
  const g = e.target.closest('[data-game]');
  if (g) { setup.game = g.dataset.game; confirmingNew = false; renderSetup(); return; }
  const b = e.target.closest('[data-group]');
  if (!b) return;
  const { group, value } = b.dataset;
  setup[group] = group === 'stick' ? value === 'true' : Number(value);
  store(SETUP_KEY, setup);
  renderSetup();
});
$('startBtn').addEventListener('click', startGame);
$('keepBtn').addEventListener('click', () => {
  const saved = savedGame(setup.game);
  if (saved) useGame(setup.game, saved);
});
$('howBtn').addEventListener('click', () => openRules(setup.game));
$('rules').addEventListener('click', e => { if (e.target.closest('[data-close-rules]') || e.target === $('rules')) $('rules').hidden = true; });
$('menuBtn').addEventListener('click', () => { renderMenu(); $('menu').hidden = !$('menu').hidden; });
$('menu').addEventListener('click', e => {
  const k = e.target.closest('[data-menu]')?.dataset.menu;
  if (!k) return;
  if (k === 'setup') { openSetup(); return; }
  if (k === 'rules') { openRules(); return; }
  if (k === 'scores') { openScores(); return; }
  if (k === 'sound') { prefs.sound = !prefs.sound; sound.on = prefs.sound; if (prefs.sound) sound.wake(); }
  if (k === 'fast') prefs.fast = !prefs.fast;
  if (k === 'four') { prefs.fourColor = !prefs.fourColor; applyLook(); }
  if (k === 'back') {
    const names = Object.keys(BACKS);
    prefs.back = names[(names.indexOf(prefs.back) + 1) % names.length];
    applyLook();
  }
  store(PREFS_KEY, prefs);
  renderMenu();
});
// On pointerdown: by the time a click gets here the menu has drawn itself again, and
// a tap on it would look like a tap outside
document.addEventListener('pointerdown', e => {
  if (!$('menu').hidden && !e.target.closest('#menu, #menuBtn')) closeMenu();
});
addEventListener('resize', placeHand);

// ---------- start ----------

applyLook();
$('fan').innerHTML = [38, 25, 12, 51].map((c, i) => `<i class="card c${c}" style="left:${i * 11}px;transform:rotate(${(i - 1.5) * 9}deg)"></i>`).join('');
const resume = savedGame(setup.game);
if (resume) useGame(setup.game, resume);
else openSetup();
