// Pinball: the page around Night Drive. Runs the game loop, reads touch,
// controller and keyboard, keeps settings and high scores, and talks to the
// hub.

import { memberGate } from '../_shared/members.js';
import { inputSwap } from '../_shared/inputswap.js';
import { padMenu } from '../_shared/padmenu.js';
import { secondTap } from '../_shared/gamepage.js';
import { createGame, BALLS, TICK } from './game.js';
import { createRenderer, createDmd } from './render.js';
import { createSound } from './sound.js';

await memberGate('pinball');

const $ = id => document.getElementById(id);
const PREFS_KEY = 'frunk.pinball.prefs', SCORES_KEY = 'frunk.pinball.scores', STATS_KEY = 'frunk.pinball.stats';
const GAME_KEY = 'frunk.pinball.game';   // the game in progress, as it stood when its current ball was served
const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };
const fmt = n => n.toLocaleString('en-US');
// focus only after the player has touched the page: Chrome blocks focus in
// a frame before that (a controller press doesn't count), and padmenu.js
// moves focus itself on the first D-pad press
const focus = el => { if (navigator.userActivation?.hasBeenActive) el?.focus({ preventScroll: true }); };

const prefs = { sound: true, view: 'close', initials: 'AAA', ...load(PREFS_KEY, {}) };
let scores = load(SCORES_KEY, []);
if (!Array.isArray(scores)) scores = [];
const stats = { games: 0, best: 0, seconds: 0, ...load(STATS_KEY, {}) };

const sound = createSound();
sound.setOn(prefs.sound);
const playSound = (name, opts) => {
  if (name === 'plunger') sound.plunger(opts);
  else sound.play(name, opts || {});
};

const renderer = createRenderer($('pf'));
const dmd = createDmd($('dmd'));

let game = null;
let paused = false, running = false, overShown = false, gameStart = 0;
const seedParam = new URLSearchParams(location.search).get('seed');

// ---------- screens ----------

function showScores(table, highlight = -1) {
  table.innerHTML = '';
  scores.forEach((s, i) => {
    const tr = document.createElement('tr');
    if (i === highlight) tr.style.color = 'var(--amber)';
    for (const v of [i + 1 + '.', s.n, fmt(s.s)]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(td);
    }
    table.append(tr);
  });
}

function showStart() {
  stop();
  $('player').hidden = true;
  $('pause').hidden = true;
  $('over').hidden = true;
  $('start').hidden = false;
  showScores($('scoreList'));
  $('noScores').hidden = scores.length > 0;
  const kept = keptGame();
  $('continue').hidden = !kept;
  $('play').hidden = !!kept;
  $('play2').textContent = kept ? 'New game' : 'Play';
  $('play2').classList.toggle('primary', !kept);
  if (kept) $('continue').textContent = `Continue: ball ${kept.ball} of ${BALLS}, ${fmt(kept.score)}`;
  focus($(kept ? 'continue' : 'play'));
}

// A game left by Quit, the hub's Apps button or a reload goes on from the
// start of the ball that was in play. What that ball had scored is given up,
// so leaving is no way to save a ball about to drain.
function keptGame() {
  const g = load(GAME_KEY, null);
  return g && g.v === 1 && g.ball >= 1 && g.ball <= BALLS && g.score >= 0 ? g : null;
}
function keepGame(carry) {
  if (carry) save(GAME_KEY, { v: 1, ...carry });
  else try { localStorage.removeItem(GAME_KEY); } catch {}
}

function newGame() {
  keepGame(null);
  startGame();
}

function startGame(from = null) {
  sound.unlock();
  game = createGame({ seed: seedParam ? +seedParam : undefined, sound: playSound, onBall: carry => { keepGame(carry); if (!carry) recordGame(); }, from });
  paused = false; overShown = false; menuPress = true;
  gameStart = performance.now();
  $('start').hidden = true;
  $('pause').hidden = true;
  $('over').hidden = true;
  $('player').hidden = false;
  $('best').textContent = scores.length ? 'High score ' + fmt(scores[0].s) : '';
  sizeAll();
  run();
}

function pause(on) {
  if (!game || game.over || overShown) return;
  paused = on;
  $('pause').hidden = !on;
  releaseAll();
  if (on) { sound.plunger(null); focus($('resumeBtn')); }
  last = performance.now();
}

// The game counts the moment it ends: its sheet comes up a few seconds later,
// and closing the app before that, or on it, doesn't lose the score
function recordGame() {
  const secs = (performance.now() - gameStart) / 1000;
  stats.games++; stats.best = Math.max(stats.best, game.score); stats.seconds = Math.round(stats.seconds + secs);
  save(STATS_KEY, stats);
  entry = null;
  const place = scores.filter(s => s.s >= game.score).length;
  if (!(game.score > 0 && place < 5)) return;
  // under the last initials used; Save puts in the ones picked
  letters = (prefs.initials || 'AAA').padEnd(3, 'A').slice(0, 3).split('');
  entry = { n: initials(), s: game.score, d: new Date().toISOString().slice(0, 10) };
  scores.push(entry);
  scores.sort((a, b) => b.s - a.s);
  scores = scores.slice(0, 5);
  save(SCORES_KEY, scores);
}

function gameOver() {
  overShown = true;
  releaseAll();
  $('finalScore').textContent = fmt(game.score);
  $('enter').hidden = !entry;
  $('overButtons').hidden = !!entry;
  if (entry) {
    playSound('highScore');
    drawInitials();
    focus($('initials').querySelector('button'));
  } else focus($('againBtn'));
  showScores($('overScores'), entry ? scores.indexOf(entry) : -1);
  $('over').hidden = false;
}

// initials: three letters, each with up and down buttons (works by touch and controller)
let letters = ['A', 'A', 'A'];
let entry = null;   // this game's line in the high scores, if it made them
const initials = () => letters.join('').trim() || '???';
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ';
function drawInitials() {
  const box = $('initials');
  box.innerHTML = '';
  letters.forEach((ch, i) => {
    const col = document.createElement('div');
    col.className = 'letter';
    const up = Object.assign(document.createElement('button'), { type: 'button', textContent: '▲' });
    const down = Object.assign(document.createElement('button'), { type: 'button', textContent: '▼' });
    up.setAttribute('aria-label', `Letter ${i + 1} up`);
    down.setAttribute('aria-label', `Letter ${i + 1} down`);
    const b = document.createElement('b');
    b.textContent = ch === ' ' ? '_' : ch;
    const step = d => {
      letters[i] = ABC[(ABC.indexOf(letters[i]) + d + ABC.length) % ABC.length];
      b.textContent = letters[i] === ' ' ? '_' : letters[i];
    };
    holdToRepeat(up, () => step(1));
    holdToRepeat(down, () => step(-1));
    col.append(up, b, down);
    box.append(col);
  });
}
// Held down, a button goes on stepping: Z is 25 taps from A. A controller
// presses it through click(), which comes with no pointer, so there it
// repeats for as long as the pad's button is down.
function holdToRepeat(b, step) {
  let timer = 0, repeated = false;
  const padDown = () => [...navigator.getGamepads()].some(p => p?.buttons[0]?.pressed || p?.buttons[1]?.pressed);
  const run = held => {
    if (!b.isConnected || (held && !held())) return;
    repeated = true;
    step();
    timer = setTimeout(run, 110, held);
  };
  const wait = held => { clearTimeout(timer); repeated = false; timer = setTimeout(run, 450, held); };
  b.addEventListener('pointerdown', () => wait());
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(type, () => clearTimeout(timer));
  b.addEventListener('contextmenu', e => e.preventDefault());   // a long press
  b.onclick = e => {
    if (e.detail && repeated) return;   // the finger lifting after a hold
    step();
    if (!e.detail) wait(padDown);
  };
}
$('saveName').onclick = () => {
  prefs.initials = letters.join('');
  save(PREFS_KEY, prefs);
  entry.n = initials();
  save(SCORES_KEY, scores);
  $('enter').hidden = true;
  $('overButtons').hidden = false;
  showScores($('overScores'), scores.indexOf(entry));
  focus($('againBtn'));
};

// ---------- buttons ----------

$('play').onclick = $('play2').onclick = newGame;
$('continue').onclick = () => startGame(keptGame());
$('pauseBtn').onclick = () => pause(true);
$('resumeBtn').onclick = () => { pause(false); menuPress = true; };
// next to Resume, and either gives up the ball in play
secondTap($('restartBtn'), newGame);
secondTap($('quitBtn'), showStart);
$('againBtn').onclick = newGame;
$('doneBtn').onclick = showStart;
$('nudgeBtn').addEventListener('pointerdown', e => { e.preventDefault(); game?.nudge(); });

function soundLabel() { $('soundBtn').textContent = prefs.sound ? 'Sound on' : 'Sound off'; }
$('soundBtn').onclick = () => {
  prefs.sound = !prefs.sound;
  sound.unlock();
  sound.setOn(prefs.sound);
  save(PREFS_KEY, prefs);
  soundLabel();
};
soundLabel();

function viewLabel() { $('viewBtn').textContent = prefs.view === 'full' ? 'Close up' : 'Whole table'; }
$('viewBtn').onclick = () => {
  prefs.view = prefs.view === 'full' ? 'close' : 'full';
  save(PREFS_KEY, prefs);
  renderer.setView(prefs.view);
  viewLabel();
};
viewLabel();

const input = inputSwap({
  id: 'pinball', button: $('inputBtn'),
  start: matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 ? 'touch' : 'pad',
  apply: mode => {
    document.body.classList.toggle('pad', mode === 'pad');
    helpText(mode);
  },
});

function helpText(mode) {
  $('launchHint').textContent = mode === 'pad' ? 'Hold A, let go to launch' : 'Hold the right side, let go to launch';
  $('help').textContent = mode === 'pad'
    ? 'Flippers: LB and RB. Plunger: hold A. Nudge: Y. Pause: Start.'
    : 'Hold the left or right half of the table to flip. With a ball in the lane, hold the right half and let go to launch.';
}

padMenu('#start', 'button');

// ---------- sizing ----------

function sizeAll() {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const f = $('field').getBoundingClientRect();
  renderer.resize(f.width, f.height, dpr, prefs.view);
  const d = $('dmd').getBoundingClientRect();
  dmd.resize(Math.round(d.width * dpr), Math.round(d.height * dpr));
}
new ResizeObserver(() => { if (!$('player').hidden) sizeAll(); }).observe($('field'));

// ---------- input ----------

// what each kind of input holds right now; the game sees the union
const touchHeld = { left: false, right: false, plunger: false };
const keyHeld = { left: false, right: false, plunger: false };
const padHeld = { left: false, right: false, plunger: false };
const pointers = new Map();   // pointerId -> 'left' | 'right' | 'plunger'

function releaseAll() {
  pointers.clear();
  for (const h of [touchHeld, keyHeld, padHeld]) h.left = h.right = h.plunger = false;
  if (game) { game.flip(1, false); game.flip(-1, false); game.pull(false); }
}

function recountTouch() {
  touchHeld.left = touchHeld.right = touchHeld.plunger = false;
  for (const side of pointers.values()) touchHeld[side] = true;
}

$('player').addEventListener('pointerdown', e => {
  sound.unlock();
  if (e.target.closest('button') || !game || paused) return;
  if (e.pointerType === 'touch') input.auto('touch');
  const f = $('field').getBoundingClientRect();
  const mid = f.left + renderer.middleX();
  let side = e.clientX < mid ? 'left' : 'right';
  if (side === 'right' && (game.ballWaiting() || game.pulling())) side = 'plunger';
  pointers.set(e.pointerId, side);
  recountTouch();
  e.preventDefault();
});
const up = e => { if (pointers.delete(e.pointerId)) recountTouch(); };
addEventListener('pointerup', up);
addEventListener('pointercancel', up);
$('player').addEventListener('contextmenu', e => e.preventDefault());

const KEYS = {
  ShiftLeft: 'left', KeyZ: 'left', ArrowLeft: 'left',
  ShiftRight: 'right', Slash: 'right', ArrowRight: 'right',
  Space: 'plunger', Enter: 'plunger', ArrowDown: 'plunger',
};
addEventListener('keydown', e => {
  sound.unlock();
  if ($('player').hidden || !game) return;
  if (!$('over').hidden) return;
  if (e.code === 'KeyP' || e.code === 'Escape') { e.preventDefault(); if (!e.repeat) pause(!paused); return; }
  if (paused) return;
  if (KEYS[e.code]) { e.preventDefault(); keyHeld[KEYS[e.code]] = true; }
  if ((e.code === 'KeyN' || e.code === 'ArrowUp') && !e.repeat) { e.preventDefault(); game.nudge(); }
});
addEventListener('keyup', e => { if (KEYS[e.code]) keyHeld[KEYS[e.code]] = false; });

// The car lists each controller twice: the device itself, and a "Tesla Virtual
// Gamepad" copy with the standard layout. Only the standard ones are read when
// there are any, all together: any phone or controller can play, as in the hub.
// (window.fakePads stands in for real pads in the end-to-end check.)
const padWas = {};
function readPad() {
  const pads = [...(window.fakePads || navigator.getGamepads?.() || [])].filter(Boolean);
  const std = pads.filter(p => p.mapping === 'standard');
  const read = (std.length ? std : pads.slice(0, 1)).map(readOne);
  if (!read.length) return null;
  return read.reduce((all, p) => { for (const k in p) all[k] ||= p[k]; return all; });
}
function readOne(pad) {
  const std = pad.mapping === 'standard';
  const on = i => !!pad.buttons[i]?.pressed;
  const swap = window.__frunkPad?.swapped?.(pad);   // where the letters A and B are
  const x = pad.axes[0] || 0, y = pad.axes[1] || 0;
  return {
    a: std ? (swap ? on(1) : on(0)) : on(0),
    b: std ? (swap ? on(0) : on(1)) : on(1),
    x: std ? on(2) : on(3),
    y: std ? on(3) : on(4),
    lb: std ? on(4) || on(6) : on(6) || on(8),
    rb: std ? on(5) || on(7) : on(7) || on(9),
    start: std ? on(9) : on(11),
    select: std ? on(8) : on(10),
    left: (std && on(14)) || x < -0.5,
    right: (std && on(15)) || x > 0.5,
    up: (std && on(12)) || y < -0.5,
    down: (std && on(13)) || y > 0.5,
  };
}
const edge = (p, name) => { const now = p[name], was = padWas[name]; padWas[name] = now; return now && !was; };
// A press of A or B on Play or Resume is still down when the game goes on. It
// pulls no plunger and flips no flipper: that takes a new press.
let menuPress = false;

function pollPad() {
  const p = readPad();
  if (!p) { padHeld.left = padHeld.right = padHeld.plunger = menuPress = false; return; }
  if (menuPress) { menuPress = p.a || p.b; p.a = p.b = false; }
  const any = Object.values(p).some(Boolean);
  if (any) { sound.unlock(); input.auto('pad'); }
  const startEdge = edge(p, 'start'), selectEdge = edge(p, 'select'), nudgeEdge = edge(p, 'y') | edge(p, 'up');
  if ($('player').hidden || !game || overShown) { padHeld.left = padHeld.right = padHeld.plunger = false; return; }
  if (startEdge) { pause(!paused); return; }
  if (paused) return;
  if (selectEdge) $('viewBtn').click();
  padHeld.left = p.lb || p.left || p.x;
  padHeld.right = p.rb || p.right || p.b;
  padHeld.plunger = p.a || p.down;
  if (nudgeEdge) game.nudge();
}

function applyInput() {
  if (!game || paused) return;
  game.flip(1, touchHeld.left || keyHeld.left || padHeld.left);
  game.flip(-1, touchHeld.right || keyHeld.right || padHeld.right);
  game.pull(touchHeld.plunger || keyHeld.plunger || padHeld.plunger);
}

// ---------- loop ----------

let last = 0, acc = 0, raf = 0;
function frame(now) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  pollPad();
  if (!game) return;
  if (!paused && !overShown) {
    applyInput();
    acc += dt;
    let n = 0;
    while (acc >= TICK && n < 10) { game.tick(); acc -= TICK; n++; }
    if (n === 10) acc = 0;
    if (game.over && game.msg && game.time > game.msg.until - 3.5) gameOver();
  }
  renderer.draw(game, paused ? 0 : dt);
  dmd.update(game, paused ? { title: 'PAUSED', sub: fmt(game.score) } : {});
  const waiting = game.ballWaiting() && !game.pulling();
  const lh = $('launchHint');
  if (waiting !== !lh.hidden) lh.hidden = !waiting;
}
function run() {
  if (running) return;
  running = true;
  last = performance.now();
  raf = requestAnimationFrame(frame);
}
function stop() {
  running = false;
  cancelAnimationFrame(raf);
  releaseAll();
  sound.plunger(null);
}

// ---------- hub ----------

document.addEventListener('visibilitychange', () => { if (document.hidden && game && !$('player').hidden) pause(true); });
addEventListener('blur', () => releaseAll());
addEventListener('message', e => {
  if (e.source !== parent || e.data?.frunk !== 'close') return;
  stop();
  e.source.postMessage({ frunk: 'closed' }, e.origin);
});
if (parent !== window) parent.postMessage({ frunk: 'save-on-close' }, '*');

// for the end-to-end check
window.pinball = {
  get game() { return game; },
  state: () => game && {
    mode: game.mode, score: game.score, ball: game.ball, balls: game.world.balls.length,
    paused, over: overShown, waiting: game.ballWaiting(), view: renderer.view,
  },
};

showStart();
