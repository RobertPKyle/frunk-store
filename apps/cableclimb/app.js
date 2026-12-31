// Cable Climb: the page around the game. Runs the loop, turns touch, a
// controller or the keyboard into throws, shows the numbers, and keeps the
// climb so it goes on where it was left.

import { inputSwap } from '../_shared/inputswap.js';
import { padMenu } from '../_shared/padmenu.js';
import { secondTap } from '../_shared/gamepage.js';
import { BIG, MODES, TICK, createGame, goodSave, heightOf } from './game.js';
import { ZONES } from './level.js';
import { createRenderer } from './render.js';
import { createSound } from './sound.js';

const $ = id => document.getElementById(id);
const PREFS_KEY = 'frunk.cableclimb.prefs', STATS_KEY = 'frunk.cableclimb.stats', RUN_KEY = 'frunk.cableclimb.run.';
const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };
// focus only after the player has touched the page: Chrome blocks focus in
// a frame before that (a controller press doesn't count), and padmenu.js
// moves focus itself on the first D-pad press
const focus = el => { if (navigator.userActivation?.hasBeenActive) el?.focus({ preventScroll: true }); };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const time = s => { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, p = n => String(n).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; };

const prefs = { sound: true, music: true, ...load(PREFS_KEY, {}) };
// per mode: the highest point, the biggest fall, climbs finished and the best time
const blank = () => ({ best: 0, biggest: 0, wins: 0, time: 0 });
const kept = load(STATS_KEY, {}), stats = Object.fromEntries(MODES.map(m => [m, { ...blank(), ...kept?.[m] }]));

const sound = createSound();
sound.setOn(prefs.sound);
sound.setMusicOn(prefs.music);
const renderer = createRenderer($('view'));

let game = null, paused = false, running = false, wonAt = 0;
const TOP = 260;

// ---------- what gets said ----------

// After a fall: short, dry, and never the same one twice in a row
const LINES = [
  [15, ['The scrap broke your fall. Most of it.', 'A small step back.', 'Call it a warm-up.', 'That one was the wind. Probably.', 'You wanted to see that part again.', 'Still higher than the parking lot.']],
  [40, ['The view was nice on the way down.', 'Gravity: still working.', 'You passed some lovely containers.', 'The cable was right there.', 'Everyone saw that.', 'It was going so well.', 'That took a second to undo ten minutes.']],
  [999, ['Hello again, old friend.', 'You know this part very well now.', 'The mountain says thank you for visiting.', 'Deep breath. It is only scrap metal.', 'Nobody has to know. Unless you are streaming.', 'From the top. Well, from the bottom.']],
];
const SAVED = ['Got it!', 'Saved!', 'Caught it!', 'Not today!'];
let lastLine = '';
function pick(list) {
  const from = list.filter(l => l !== lastLine);
  return lastLine = from[Math.floor(Math.random() * from.length)];
}

let bigUntil = 0, bigKind = '';
function say(kind, title, text = '', secs = 2.8) {
  const el = $('big');
  el.className = `hud ${kind}`;
  el.children[0].textContent = title;
  el.children[1].textContent = text;
  el.hidden = false;
  bigKind = kind;
  bigUntil = performance.now() + secs * 1000;
}

function onEvent(name, data) {
  renderer.event(name, data, game);
  const pan = clamp((game?.car.x || 0) / 14, -0.7, 0.7);
  if (name === 'grab') { sound.play(data.mat === 'tire' ? 'grabSoft' : 'grab', { pan }); if (data.mat === 'weak') sound.play('creak', { pan }); hintDone(); }
  else if (name === 'bump' || name === 'boing') sound.play(name, { gain: clamp((data.v - 1) / 14, 0.08, 1), pan });
  else if (name === 'fallEnd') {
    sound.play('fallEnd', { size: clamp((data - BIG) / 60, 0, 1) });
    say('fall', `You fell ${data} m`, pick(LINES.find(l => data < l[0])[1]));
    record();
  } else if (name === 'saved') { sound.play('saved'); say('good', pick(SAVED), `That was a ${data} m drop`, 2); }
  else if (name === 'best') { sound.play('best'); say('new', 'New best', `${data} m`, 2); }
  else if (name === 'zone') { sound.play('zone'); say('new', ZONES[data].name, `Zone ${data + 1} of ${ZONES.length}`, 3); keep(); }
  else if (name === 'win') { sound.play('win'); say('good', 'Plugged in!', '', 4); wonAt = performance.now(); finish(); }
  else sound.play(name, { pan });
}

// ---------- the first throws ----------

// hint 0: throw; 1: let go; 2: swing. Shown until each has been done once.
let hint = 0, hintAt = 0;
const HINTS = {
  touch: ['Press where the cable should go, and hold', 'Let go to fly', 'Drag left or right while you hang to swing'],
  pad: ['Aim with the stick, then hold A or a trigger', 'Let go to fly', 'Left stick swings you while you hang'],
};
const hintDone = () => { if (hint === 0 && !prefs.taught) { hint = 1; hintAt = performance.now(); } };
function showHint() {
  const el = $('hint');
  let text = '';
  if (!prefs.taught && game && !game.won) {
    const now = performance.now(), hangs = game.car.cable.mode === 'on';
    if (hint === 1 && !hangs && now - hintAt > 300) { hint = 2; hintAt = now; }
    if (hint === 2 && now - hintAt > 9000) { prefs.taught = true; save(PREFS_KEY, prefs); }
    if (!prefs.taught) text = HINTS[input.mode][hint];
  }
  if (el.dataset.text !== text) { el.dataset.text = text; el.textContent = text; el.hidden = !text; }
}

// ---------- screens ----------

const runOf = mode => { const s = load(RUN_KEY + mode, null); return goodSave(s) ? s : null; };

function showStart() {
  stop();
  game = null;
  for (const id of ['player', 'pause', 'over']) $(id).hidden = true;
  $('start').hidden = false;
  for (const mode of MODES) {
    const s = runOf(mode), st = stats[mode];
    const go = document.querySelector(`[data-go=${mode}]`), fresh = document.querySelector(`[data-new=${mode}]`);
    go.hidden = !s;
    if (s) go.textContent = `Continue at ${heightOf(s.y)} m, ${time(s.time)}`;
    fresh.dataset.label = s ? 'Start over' : 'Start';
    fresh.textContent = fresh.dataset.label;
    fresh.classList.toggle('primary', !s);
    arm(fresh, mode, !!s);
    $(mode === 'climb' ? 'recClimb' : 'recSafe').textContent = st.wins ? `Best time ${time(st.time)}. Reached the top ${st.wins === 1 ? 'once' : `${st.wins} times`}.`
      : st.best ? `Highest ${st.best} m. Biggest fall ${st.biggest} m.` : 'Not climbed yet.';
  }
  focus(document.querySelector('[data-go]:not([hidden])') || document.querySelector('[data-new=climb]'));
}
// Starting over throws a saved climb away, so that takes a second tap
function arm(b, mode, sure) {
  if (sure) secondTap(b, () => start(mode));
  else b.onclick = () => start(mode);
}
for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => start(b.dataset.go, runOf(b.dataset.go));

function start(mode, from = null) {
  sound.unlock();
  game = createGame({ mode, from, on: onEvent });
  if (!from) try { localStorage.removeItem(RUN_KEY + mode); } catch {}
  paused = false; menuPress = true; wonAt = 0; bigUntil = 0; hint = 0;
  releaseAll();
  hanging = game.car.cable.mode === 'on';
  for (const id of ['start', 'pause', 'over']) $(id).hidden = true;
  $('big').hidden = true;
  $('player').hidden = false;
  shown = {};
  size();
  run();
}

function sums(table, rows) {
  table.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    for (const v of r) tr.append(Object.assign(document.createElement('td'), { textContent: v }));
    table.append(tr);
  }
}
const summary = () => [['Time', time(game.time)], ['Falls', String(game.falls)], ['Biggest fall', `${game.biggest} m`], ['Fallen in all', `${game.fallen} m`], ['Caught by the cable', String(game.saves)], ['Throws', String(game.throws)]];

function pause(on) {
  if (!game || game.won || paused === on) return;
  paused = on;
  $('pause').hidden = !on;
  if (on) {
    // the hand that held the cable is busy with the menu: it holds on by itself
    hanging = game.car.cable.mode === 'on';
    releaseAll();
    sound.reel(null); sound.wind(null);
    keep();
    sums($('pauseSum'), [['Height', `${heightOf(game.car.y)} m`], ...summary()]);
    focus($('resumeBtn'));
  }
  last = performance.now();
}

// The climb as it stands, mid-fall too: closing the app is no way out of one
function keep() {
  if (!game || game.won || !game.moved) return;
  save(RUN_KEY + game.mode, game.save());
  record();
}
function record() {
  const s = stats[game.mode];
  if (game.best <= s.best && game.biggest <= s.biggest) return;
  s.best = Math.max(s.best, game.best); s.biggest = Math.max(s.biggest, game.biggest);
  save(STATS_KEY, stats);
}

let fresh = false;   // this climb set the best time
function finish() {
  const s = stats[game.mode];
  s.wins++; s.best = Math.max(s.best, game.best); s.biggest = Math.max(s.biggest, game.biggest);
  fresh = !s.time || game.time < s.time;
  if (fresh) s.time = Math.round(game.time);
  save(STATS_KEY, stats);
  try { localStorage.removeItem(RUN_KEY + game.mode); } catch {}
  releaseAll();
}
function showOver() {
  $('overText').textContent = `${game.mode === 'climb' ? 'To the top with no checkpoints.' : 'To the top, with a little help from the tow truck.'}${fresh ? ' Your best time!' : ` Best time: ${time(stats[game.mode].time)}.`} Your car stays gold from now on.`;
  sums($('overSum'), summary());
  $('over').hidden = false;
  focus($('againBtn'));
}

// ---------- buttons ----------

$('pauseBtn').onclick = () => pause(true);
$('resumeBtn').onclick = () => { pause(false); menuPress = true; };
$('quitBtn').onclick = () => { keep(); showStart(); };
secondTap($('restartBtn'), () => start(game.mode));
$('againBtn').onclick = () => start(game.mode);
$('doneBtn').onclick = showStart;

function labels() {
  $('soundBtn').textContent = prefs.sound ? 'Sound on' : 'Sound off';
  $('musicBtn').textContent = prefs.music ? 'Music on' : 'Music off';
}
$('soundBtn').onclick = () => { prefs.sound = !prefs.sound; sound.unlock(); sound.setOn(prefs.sound); save(PREFS_KEY, prefs); labels(); };
$('musicBtn').onclick = () => { prefs.music = !prefs.music; sound.unlock(); sound.setMusicOn(prefs.music); save(PREFS_KEY, prefs); labels(); };
labels();

const input = inputSwap({
  id: 'cableclimb', button: $('inputBtn'),
  start: matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 ? 'touch' : 'pad',
  apply: mode => document.body.classList.toggle('pad', mode === 'pad'),
});

padMenu('#start', 'button');

function size() {
  const r = $('player').getBoundingClientRect();
  if (r.width && r.height) renderer.resize(r.width, r.height, Math.min(2, devicePixelRatio || 1));
}
new ResizeObserver(() => { if (!$('player').hidden) size(); }).observe($('player'));

// the zones on the progress bar
for (const z of ZONES.slice(1)) { const i = document.createElement('i'); i.style.bottom = `${z.y / TOP * 100}%`; $('bar').prepend(i); }

// ---------- input ----------

const DRAG = 64;              // px of drag for a full push
let finger = null;            // the pointer that holds the cable: { id, x, y, x0, y0 }
let again = false;            // a second finger came down: let go for a tick, then throw anew
let hanging = false;          // after a pause or a reload the cable holds until the next press
const keys = new Set();
let padHold = false, padAgain = false, padAim = Math.PI / 2, padX = 0, padY = 0, padAiming = false;
let keyAim = Math.PI / 2;

function releaseAll() {
  finger = null; again = false; keys.clear(); padHold = false; padX = padY = 0;
}

$('player').addEventListener('pointerdown', e => {
  sound.unlock();
  if (e.target.closest('button') || !game || paused || game.won) return;
  if (e.pointerType === 'touch') input.auto('touch');
  again = !!finger || hanging;
  hanging = false;
  finger = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY };
  e.preventDefault();
});
addEventListener('pointermove', e => { if (finger?.id === e.pointerId) { finger.x = e.clientX; finger.y = e.clientY; } });
const up = e => { if (finger?.id === e.pointerId) finger = null; };
addEventListener('pointerup', up);
addEventListener('pointercancel', up);
$('player').addEventListener('contextmenu', e => e.preventDefault());

const KEYS = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', Space: 'hold', Enter: 'hold' };
addEventListener('keydown', e => {
  sound.unlock();
  if ($('player').hidden || !game || game.won) return;
  if (e.code === 'KeyP' || e.code === 'Escape') { e.preventDefault(); if (!e.repeat) pause(!paused); return; }
  if (paused || !KEYS[e.code]) return;
  e.preventDefault();
  if (KEYS[e.code] === 'hold' && !e.repeat && hanging) { hanging = false; again = true; }
  keys.add(KEYS[e.code]);
});
addEventListener('keyup', e => { if (KEYS[e.code]) keys.delete(KEYS[e.code]); });

// The car lists each controller twice: the device itself, and a "Tesla Virtual
// Gamepad" copy with the standard layout. Only the standard ones are read when
// there are any, all together: any phone or controller can play, as in the hub.
// (window.fakePads stands in for real pads in the end-to-end check.)
let menuPress = false, startWas = false;
function pollPad() {
  const pads = [...(window.fakePads || navigator.getGamepads?.() || [])].filter(Boolean);
  const std = pads.filter(p => p.mapping === 'standard');
  let lx = 0, ly = 0, rx = 0, ry = 0, hold = false, start = false, any = false;
  for (const p of std.length ? std : pads.slice(0, 1)) {
    const on = i => !!p.buttons[i]?.pressed, far = (a, b) => (Math.abs(a || 0) > Math.abs(b) ? a : b);
    lx = far(p.axes[0], lx); ly = far(p.axes[1], ly);
    if (p.mapping === 'standard') {
      rx = far(p.axes[2], rx); ry = far(p.axes[3], ry);
      if (on(14)) lx = -1; if (on(15)) lx = 1; if (on(12)) ly = -1; if (on(13)) ly = 1;
      hold ||= [0, 1, 2, 3, 4, 5, 6, 7].some(on); start ||= on(9);
    } else { hold ||= [0, 1, 3, 4, 6, 7, 8, 9].some(on); start ||= on(11); }
    any ||= p.buttons.some(b => b.pressed);
  }
  if (any) { sound.unlock(); input.auto('pad'); }
  const startNow = start && !startWas;
  startWas = start;
  if ($('player').hidden || !game || game.won) { padHold = false; return; }
  if (startNow) { pause(!paused); return; }
  if (paused) return;
  // the press that chose Play or Resume is still down: it throws nothing
  if (menuPress) { menuPress = hold; hold = false; }
  if (hold && !padHold && hanging) { hanging = false; again = true; }
  padHold = hold;
  const aimR = Math.hypot(rx, ry) > 0.4, aimL = Math.hypot(lx, ly) > 0.4;
  padAiming = aimR || aimL;
  if (aimR) padAim = Math.atan2(-ry, rx);
  else if (aimL && game.car.cable.mode === 'off') padAim = Math.atan2(-ly, lx);
  padX = Math.abs(lx) > 0.25 ? lx : 0;
  padY = Math.abs(ly) > 0.25 ? -ly : 0;
}

const inp = { hold: false, angle: 0, ux: 0, uy: 0 };
function read() {
  inp.ux = inp.uy = 0;
  if (hanging) { inp.hold = true; return; }
  if (finger) {
    const r = $('player').getBoundingClientRect();
    inp.hold = true;
    if (game.car.cable.mode === 'off') inp.angle = renderer.angleTo(game, finger.x - r.left, finger.y - r.top);
    const dead = v => (Math.abs(v) < 16 ? 0 : clamp((v - Math.sign(v) * 16) / DRAG, -1, 1));
    inp.ux = dead(finger.x - finger.x0); inp.uy = -dead(finger.y - finger.y0);
    return;
  }
  if (padHold) { inp.hold = true; inp.angle = padAim; inp.ux = padX; inp.uy = padY; return; }
  const kx = (keys.has('right') ? 1 : 0) - (keys.has('left') ? 1 : 0), ky = (keys.has('up') ? 1 : 0) - (keys.has('down') ? 1 : 0);
  if ((kx || ky) && game.car.cable.mode === 'off') keyAim = Math.atan2(ky, kx);
  inp.hold = keys.has('hold'); inp.angle = keyAim; inp.ux = kx; inp.uy = ky;
}

// ---------- the numbers ----------

let shown = {};
const put = (id, v, fn) => { if (shown[id] !== v) { shown[id] = v; fn(v); } };
function hud(now) {
  const h = heightOf(game.car.y);
  put('height', h, v => { $('height').firstChild.data = v; });
  put('best', game.best > h + 2 ? game.best : 0, v => { $('best').textContent = v ? `Best ${v} m` : ''; });
  put('clock', time(game.time), v => { $('clock').textContent = v; });
  put('falls', game.falls, v => { $('falls').textContent = `Falls ${v}`; });
  put('car', h, v => { document.querySelector('#bar u').style.bottom = `${clamp(v / TOP, 0, 1) * 100}%`; });
  put('mark', game.best, v => { document.querySelector('#bar b').style.height = `${clamp(v / TOP, 0, 1) * 100}%`; });
  const drop = game.falling >= BIG && game.car.vy < 0 ? Math.round(game.falling) : 0;
  if (drop) put('drop', drop, v => { say('fall', `−${v} m`, '', 0.4); });
  else if (shown.drop) shown.drop = 0;
  if (!$('big').hidden && now > bigUntil) $('big').hidden = true;
  showHint();
}

// ---------- loop ----------

let last = 0, acc = 0, raf = 0, keptAt = 0;
function frame(now) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  pollPad();
  if (!game) return;
  if (!paused) {
    read();
    acc += dt;
    let n = 0;
    while (acc >= TICK && n < 13) {
      if (again) { game.tick({ hold: false, angle: 0, ux: 0, uy: 0 }); again = false; read(); }
      else game.tick(inp);
      acc -= TICK; n++;
    }
    if (n === 13) acc = 0;
    const c = game.car.cable;
    sound.reel(c.mode === 'on' && c.rate > 0.5 && !game.won ? clamp(c.rate / 11.5, 0, 1) * (Math.hypot(game.car.vx, game.car.vy) > 0.8 ? 1 : 0.35) : null);
    sound.wind(game.falling > 3 && !game.won ? clamp(-game.car.vy / 32, 0, 1) : null);
    if (now - keptAt > 2000) { keptAt = now; keep(); }
    if (game.won && wonAt && now - wonAt > 4500 && $('over').hidden) showOver();
  }
  sound.music({ height: clamp(game.car.y / TOP, 0, 1), falling: game.falling >= BIG, paused });
  const aiming = !paused && !finger && (input.mode === 'pad' ? padAiming || game.car.rest > 0.2 : keys.size > 0);
  renderer.draw(game, paused ? 0 : dt, { aimAt: aiming ? (input.mode === 'pad' && !keys.size ? padAim : keyAim) : null, best: game.best, gold: MODES.some(m => stats[m].wins) });
  hud(now);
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
  sound.reel(null); sound.wind(null); sound.music(null);
}

// ---------- hub ----------

document.addEventListener('visibilitychange', () => { if (document.hidden && game && !$('player').hidden) { pause(true); keep(); } });
addEventListener('pagehide', () => keep());
addEventListener('blur', () => { if (finger || keys.size) releaseAll(); });
addEventListener('message', e => {
  if (e.source !== parent || e.data?.frunk !== 'close') return;
  if (game && !$('player').hidden) keep();
  stop();
  e.source.postMessage({ frunk: 'closed' }, e.origin);
});
if (parent !== window) parent.postMessage({ frunk: 'save-on-close' }, '*');

// for the end-to-end check
window.cableclimb = {
  get game() { return game; },
  renderer,
  state: () => game && {
    mode: game.mode, x: game.car.x, y: game.car.y, height: heightOf(game.car.y), best: game.best, falls: game.falls, zone: game.zone,
    cable: game.car.cable.mode, paused, won: game.won, over: !$('over').hidden, throws: game.throws, time: game.time,
  },
};

showStart();
