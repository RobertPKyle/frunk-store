// Bomb Arena: the page around the game. Who plays (phones, controllers, the
// screen, bots), the lobby and the menus, the loop, and word to the hub.

import { memberGate } from '../_shared/members.js';
import { secondTap } from '../_shared/gamepage.js';
import { ARENAS, ITEM, W } from './arena.js';
import { SEATS, TICK, createGame } from './game.js';
import { COLORS, carArt, createRenderer, itemArt, picture } from './render.js';
import { createSound } from './sound.js';

await memberGate('bombarena');

const $ = id => document.getElementById(id);
const PREFS_KEY = 'frunk.bombarena.prefs', STATS_KEY = 'frunk.bombarena.stats';
const load = (key, fallback) => { try { return { ...fallback, ...JSON.parse(localStorage.getItem(key)) }; } catch { return fallback; } };
const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

const NAMES = ['Amber', 'Blue', 'Pink', 'Green'];
const LEVELS = { easy: 'Easy bot', normal: 'Normal bot', hard: 'Hard bot', off: 'Empty' };
const TEAMS = [['solo', 'Everyone for themselves'], ['humans', 'Players against bots'], ['pairs', '2 against 2']];
const TEAM_NOTES = {
  solo: '', humans: 'All players are on one side. With no bots, everyone plays for themselves.',
  pairs: 'Amber and Blue against Pink and Green.',
};
const SOUNDS = { all: 'Sound and music', fx: 'Sound only', off: 'Sound off' };

const prefs = load(PREFS_KEY, { arena: 'lot', teams: 'solo', wins: 3, sound: 'all', bots: ['normal', 'normal', 'normal', 'normal'] });
if (!ARENAS.some(a => a.id === prefs.arena) && prefs.arena !== 'all') prefs.arena = 'lot';
if (!TEAMS.some(([id]) => id === prefs.teams)) prefs.teams = 'solo';
if (![1, 3, 5].includes(prefs.wins)) prefs.wins = 3;
if (!SOUNDS[prefs.sound]) prefs.sound = 'all';
if (!Array.isArray(prefs.bots) || prefs.bots.length !== SEATS || !prefs.bots.every(b => LEVELS[b])) prefs.bots = ['normal', 'normal', 'normal', 'normal'];
const stats = load(STATS_KEY, { matches: 0, won: 0 });
const keep = () => save(PREFS_KEY, prefs);

const sound = createSound();
sound.setMode(prefs.sound);
const renderer = createRenderer($('view'));

let game = null, paused = false, roundOver = 0;   // roundOver: when the next round starts by itself
const inHub = window.parent !== window;

// ---------- who sits where ----------

// One entry per seat: null for a bot (or nobody), else the player's device:
//   { id: 'screen' }              touch and keyboard, one player
//   { id: 'phone1'..'phone4' }    a phone, by its number in the hub
//   { id: 'pad0', … }             a controller, by its place in the browser's list
// `auto` marks the screen's seat when nobody asked for it: it gives way to
// the first phone or controller, until somebody drives with it.
const seats = [{ id: 'screen', auto: true }, null, null, null];
const seatOf = id => seats.findIndex(s => s?.id === id);
const deviceName = id => (id === 'screen' ? (touchFirst ? 'Touch' : 'Keyboard') : id.startsWith('phone') ? `Phone ${id.slice(5)}` : 'Controller');
const touchFirst = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
const setup = i => (seats[i] ? { kind: 'human' } : prefs.bots[i] === 'off' ? { kind: 'off' } : { kind: 'bot', level: prefs.bots[i] });

function sit(i, device) {
  seats[i] = device;
  const next = setup(i);
  // a car on the lot needs a driver, also in a seat the lobby leaves empty
  game?.setSeat(i, next.kind === 'off' && game.cars[i] ? { kind: 'bot', level: 'normal' } : next);
}

const lastSeat = new Map();   // device id -> the seat it left in this match, which has the rounds it won
function join(id) {
  if (seatOf(id) >= 0) return seatOf(id);
  const screen = seats.findIndex(s => s?.auto);
  // back in the match: its own car. Else a phone's car has the phone's color when it can
  const own = lastSeat.get(id) ?? (id.startsWith('phone') ? +id.slice(5) - 1 : -1);
  if (screen >= 0) sit(screen, null);
  let i = -1;
  if (own >= 0) {
    if (!seats[own]) i = own;
    else if (!game && !seats[own].id.startsWith('phone')) {   // whoever has it moves over
      const to = seats.indexOf(null);
      if (to >= 0) { seats[to] = seats[own]; seats[own] = null; i = own; }
    }
  }
  // in a match, a bot's car that's still driving first
  if (i < 0 && game) i = seats.findIndex((s, k) => !s && game.cars[k]?.alive);
  if (i < 0) i = screen >= 0 ? screen : seats.indexOf(null);
  if (i < 0) { toast('All four seats are taken'); return -1; }
  sit(i, { id });
  sound.play('join');
  if (game) toast(`${deviceName(id)} is ${NAMES[i]}`, i);
  drawLobby();
  return i;
}

function leave(i, quiet = false) {
  if (i < 0 || !seats[i]) return;
  const id = seats[i].id;
  if (game) lastSeat.set(id, i);
  sit(i, null);
  // somebody has to be able to play
  if (!game && !seats.some(Boolean)) seats[seats.indexOf(null)] = { id: 'screen', auto: true };
  if (!quiet) sound.play('leave');
  if (game) toast(`${deviceName(id)} left: a bot drives on`, i);
  drawLobby();
}

// ---------- the lobby ----------

const cars = COLORS.map((_, i) => () => picture(c => carArt(c, i), 74, undefined, 1.02));
const carsOn = () => seats.filter((s, i) => s || prefs.bots[i] !== 'off').length;
function drawLobby() {
  if ($('start').hidden) return;
  const at = document.activeElement?.dataset?.key;
  $('seats').replaceChildren(...seats.map((s, i) => {
    const bot = prefs.bots[i];
    const card = el('div', { className: `seat ${s ? 'human' : bot === 'off' ? 'off' : 'bot'}` });
    card.style.setProperty('--c', COLORS[i]);
    card.append(cars[i](), el('b', { textContent: NAMES[i] }), el('span', { textContent: s ? (s.id === 'screen' ? `You (${deviceName(s.id).toLowerCase()})` : deviceName(s.id)) : '' }));
    const main = el('button', { type: 'button', className: 'btn', textContent: s ? 'Leave' : LEVELS[bot] });
    main.dataset.key = `seat${i}`;
    main.onclick = () => {
      sound.play('pick');
      if (s) { leave(i, true); return; }
      const all = Object.keys(LEVELS);
      prefs.bots[i] = all[(all.indexOf(bot) + 1) % all.length];
      keep();
      drawLobby();
    };
    card.append(s?.auto ? el('p', { textContent: 'Makes way for the first phone or controller' }) : main);
    if (!s) {
      const here = el('button', { type: 'button', className: 'btn here', textContent: touchFirst ? 'Play here by touch' : 'Play here' });
      here.dataset.key = `here${i}`;
      here.onclick = () => { const from = seatOf('screen'); if (from >= 0) seats[from] = null; seats[i] = { id: 'screen' }; sound.play('join'); drawLobby(); };
      card.append(here);
    }
    return card;
  }));
  const pads = seats.filter(s => s && s.id !== 'screen').length;
  $('joinText').textContent = pads ? 'More players: press any button on another phone or controller.' : 'Press any button on a phone or controller to join. Up to four can play.';
  const n = carsOn();
  $('play').disabled = n < 2;
  $('play').textContent = n < 2 ? 'Add a bot' : 'Start';
  segment('teams', TEAMS, 'teams');
  segment('arenas', [...ARENAS.map(a => [a.id, a.name]), ['all', 'All in turn']], 'arena');
  segment('wins', [[1, '1'], [3, '3'], [5, '5']], 'wins');
  $('optNote').textContent = [TEAM_NOTES[prefs.teams], ARENAS.find(a => a.id === prefs.arena)?.note].filter(Boolean).join(' ');
  $('record').textContent = stats.matches ? `Played here: ${stats.matches} ${stats.matches === 1 ? 'match' : 'matches'}, ${stats.won} won by a player.` : '';
  if (at) document.querySelector(`[data-key="${at}"]`)?.focus({ preventScroll: true });
}
function segment(id, list, pref) {
  $(id).replaceChildren(...list.map(([value, label]) => {
    const b = el('button', { type: 'button', textContent: label });
    b.dataset.key = `${pref}:${value}`;
    b.setAttribute('aria-pressed', String(prefs[pref] === value));
    b.onclick = () => { prefs[pref] = value; keep(); sound.play('pick'); drawLobby(); };
    return b;
  }));
}
for (const [item, name, text] of [
  [ITEM.BOMB, 'Extra bomb', 'one more bomb out at a time'], [ITEM.RANGE, 'Longer blast', 'fire reaches one cell further'],
  [ITEM.SPEED, 'Speed', 'drive a little faster'], [ITEM.KICK, 'Kick', 'drive into a bomb to send it rolling'],
  [ITEM.PIERCE, 'Pierce', 'fire goes on through crates'], [ITEM.SHIELD, 'Shield', 'takes one hit for you'],
  [ITEM.GREMLIN, 'Gremlin', 'slow, turned-round or leaking bombs for nine seconds. Touch another car to pass it on'],
]) $('legend').append(el('div', {}, picture(c => itemArt(c, item), 38, undefined, 0.8), el('span', {}, el('b', { textContent: name }), `: ${text}`)));

function soundLabels() { for (const id of ['soundBtn', 'soundBtn2']) $(id).textContent = SOUNDS[prefs.sound]; }
$('soundBtn').onclick = $('soundBtn2').onclick = () => {
  const all = Object.keys(SOUNDS);
  prefs.sound = all[(all.indexOf(prefs.sound) + 1) % all.length];
  sound.unlock();
  sound.setMode(prefs.sound);
  keep();
  soundLabels();
  sound.play('pick');
};
soundLabels();

// the hub shows the code phones join with
for (const id of ['phonesBtn', 'phonesBtn2']) {
  $(id).hidden = !inHub || !('RTCPeerConnection' in window);
  $(id).onclick = () => parent.postMessage({ frunk: 'pad-sheet' }, '*');
}

function showLobby() {
  game = null;
  paused = false;
  lastSeat.clear();
  sound.duck(false);   // it may come from the pause menu
  $('player').hidden = $('pause').hidden = $('over').hidden = $('round').hidden = true;
  $('start').hidden = false;
  if (!seats.some(Boolean)) seats[0] = { id: 'screen', auto: true };
  // phones sit in their own colors again
  for (const s of seats.filter(s => s?.id.startsWith('phone'))) {
    const own = +s.id.slice(5) - 1, now = seats.indexOf(s);
    if (own !== now) [seats[own], seats[now]] = [seats[now], seats[own]];
  }
  sound.music('lobby');
  drawLobby();
  focus($('play'));
}
// Chrome blocks focus in a frame the player hasn't touched yet
const focus = b => { if (navigator.userActivation?.hasBeenActive || navShown) b?.focus({ preventScroll: true }); };

// ---------- a match ----------

function startMatch() {
  sound.unlock();
  // "Play again", but players have left since: the screen plays if nobody else
  // does, and with one car left it takes the lobby to add another
  if (!seats.some(Boolean)) seats[0] = { id: 'screen', auto: true };
  if (carsOn() < 2) { showLobby(); return; }
  lastSeat.clear();
  const seed = new URLSearchParams(location.search).get('seed');
  game = createGame({
    arena: prefs.arena, teams: prefs.teams, wins: prefs.wins, time: 90, revenge: true,
    seats: seats.map((_, i) => setup(i)), seed: seed ? +seed : undefined,
  });
  paused = false;
  roundOver = 0;
  acc = 0;
  $('start').hidden = $('over').hidden = $('pause').hidden = $('round').hidden = true;
  $('player').hidden = false;
  buildCards();
  size();
  touch.reset();
  sound.music('battle');
}

function pause(on) {
  if (!game || game.phase === 'match' || on === paused) return;
  paused = on;
  $('pause').hidden = !on;
  sound.duck(on);
  touch.reset();
  if (on) { focus($('resumeBtn')); return; }
  // the button that pressed Resume is still down: to the cars it was before,
  // so it's no bomb
  for (const car of game.cars) if (car) car.in.bomb = car.was = true;
}

const label = i => `${NAMES[i]}${seats[i] ? '' : ' (bot)'}`;
function winners(list) {
  if (!list) return 'Nobody wins this one';
  // sides are drawn as a round starts: who drives a car may have changed since
  const all = game.opts.teams === 'humans' && list.length > 1 ? (game.cars[list[0]].team === 0 ? 'The players' : 'The bots') : list.map(label).join(' and ');
  return `${all} ${list.length > 1 ? 'win' : 'wins'}`;
}
function marks(box, list) {
  box.replaceChildren(...game.cars.filter(Boolean).map(({ seat: i }) => {
    const d = el('div', { className: list?.includes(i) ? '' : 'lost' }, picture(c => carArt(c, i), 58, undefined, 1.02), label(i),
      el('em', { textContent: game.wins[i] }), el('small', { textContent: `${game.kos[i]} knock-out${game.kos[i] === 1 ? '' : 's'}` }));
    d.style.setProperty('--c', COLORS[i]);
    return d;
  }));
}

function roundEnd() {
  $('roundTitle').textContent = winners(game.winner) + (game.winner ? ' the round' : '') + (game.onKos ? ' on knock-outs' : '');
  marks($('roundMarks'), game.winner);
  $('round').hidden = false;
  buildCards();   // with the new win on it
  roundOver = performance.now() + 3600;
}
function nextRound() {
  $('round').hidden = true;
  roundOver = 0;
  game.nextRound();
  buildCards();
  sound.music('battle');
}
function matchEnd() {
  stats.matches++;
  if (game.champion.some(i => seats[i])) stats.won++;
  save(STATS_KEY, stats);
  buildCards();
  $('overTitle').textContent = `${winners(game.champion)} the match!`;
  marks($('overMarks'), game.champion);
  // after the confetti
  const g = game;
  setTimeout(() => { if (game !== g) return; $('over').hidden = false; menuHold = true; focus($('againBtn')); }, 1500);
}

$('play').onclick = () => startMatch();
$('pauseBtn').onclick = () => pause(true);
$('resumeBtn').onclick = () => pause(false);
secondTap($('quitBtn'), showLobby);
$('againBtn').onclick = startMatch;
$('doneBtn').onclick = showLobby;

let toastTimer = 0;
function toast(text, seat = -1) {
  if (!game) { $('joinText').textContent = text; return; }
  const t = $('toast');
  t.textContent = text;
  t.style.color = seat >= 0 ? COLORS[seat] : '#fff';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- the panel ----------

let cards = [];
const small = item => picture(c => itemArt(c, item), 17, undefined, 0.76);
function buildCards() {
  cards = game.seats.map((_, i) => {
    if (!game.cars[i]) return null;
    const card = el('div', { className: 'card' }), who = el('div', { className: 'who' }), pips = el('div', { className: 'pips' }), has = el('div', { className: 'has' });
    card.style.setProperty('--c', COLORS[i]);
    for (let n = 0; n < game.opts.wins; n++) pips.append(el('i', { className: n < game.wins[i] ? 'on' : '' }));
    card.append(who, pips, has);
    return { card, who, has, shown: '' };
  });
  $('cards').replaceChildren(...cards.filter(Boolean).map(c => c.card));
}
let clockShown = '';
function drawPanel() {
  const left = Math.ceil(game.clock / 60), text = game.hurry ? 'Hurry!' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  if (text !== clockShown) { clockShown = text; $('clock').textContent = text; $('clock').classList.toggle('late', game.hurry || left <= 10); }
  game.cars.forEach((car, i) => {
    const c = cards[i];
    if (!c || !car) return;
    const key = [car.alive, car.bombs, car.range, car.speed, car.kick, car.pierce, car.shield, seats[i]?.id].join();
    if (key === c.shown) return;
    c.shown = key;
    c.card.classList.toggle('out', !car.alive);
    const side = game.opts.teams === 'pairs' ? (i < 2 ? 'Side A' : 'Side B') : '';
    c.who.replaceChildren(seats[i] ? (seats[i].id.startsWith('phone') ? `Phone ${seats[i].id.slice(5)}` : NAMES[i]) : 'Bot', el('small', { textContent: car.alive ? side : 'out' }));
    const n = (item, v) => el('span', {}, small(item), String(v));
    c.has.replaceChildren(n(ITEM.BOMB, car.bombs), n(ITEM.RANGE, car.range), n(ITEM.SPEED, car.speed),
      ...[[ITEM.KICK, car.kick], [ITEM.PIERCE, car.pierce], [ITEM.SHIELD, car.shield]].filter(([, on]) => on).map(([item]) => el('span', {}, small(item))));
  });
}

function size() {
  const f = $('field').getBoundingClientRect();
  if (f.width && f.height) renderer.resize(f.width, f.height, Math.min(2, devicePixelRatio || 1));
  touch.rest();
}
new ResizeObserver(() => { if (!$('player').hidden) size(); }).observe($('field'));

// ---------- the screen's player: touch and keyboard ----------

const touch = (() => {
  const R = 56;   // a drag this long is full steering; it needn't go that far
  let drag = null, bomb = null, x = 0, y = 0, keysLast = false;
  const field = $('field'), stick = $('stick'), knob = stick.firstElementChild;
  const playing = () => game && !paused && seatOf('screen') >= 0;
  function rest() {   // where the stick waits for a thumb
    if (drag) return;
    stick.style.left = '76px';
    stick.style.top = field.clientHeight - 78 + 'px';
    knob.style.transform = '';
  }
  field.addEventListener('pointerdown', e => {
    sound.unlock();
    if (!playing()) return;
    keysLast = false;
    e.preventDefault();
    const r = field.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (px < r.width * 0.55 && !drag) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      stick.style.left = px + 'px'; stick.style.top = py + 'px';
      stick.classList.add('held', 'known');
      x = y = 0;
    } else if (px >= r.width * 0.55 || drag) { bomb = e.pointerId; pressed = 3; $('bombBtn').classList.add('down', 'known'); }
  });
  let pressed = 0;   // so a tap shorter than a frame still counts
  addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return;
    let dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const d = Math.hypot(dx, dy);
    if (d > R) {   // the stick's middle comes along, so turning back is quick
      drag.x += dx - dx * R / d; drag.y += dy - dy * R / d;
      dx *= R / d; dy *= R / d;
      const r = field.getBoundingClientRect();
      stick.style.left = drag.x - r.left + 'px'; stick.style.top = drag.y - r.top + 'px';
    }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    [x, y] = d < 12 ? [0, 0] : [dx / Math.min(d, R), dy / Math.min(d, R)];
  });
  const up = e => {
    if (drag?.id === e.pointerId) { drag = null; x = y = 0; stick.classList.remove('held'); rest(); }
    if (bomb === e.pointerId) { bomb = null; $('bombBtn').classList.remove('down'); }
  };
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  field.addEventListener('contextmenu', e => e.preventDefault());

  const KEYS = { ArrowUp: 'u', KeyW: 'u', ArrowDown: 'd', KeyS: 'd', ArrowLeft: 'l', KeyA: 'l', ArrowRight: 'r', KeyD: 'r', Space: 'b', Enter: 'b' };
  const held = new Set();
  addEventListener('keydown', e => {
    sound.unlock();
    if (!game || !$('over').hidden) return;
    if (e.code === 'KeyP' || e.code === 'Escape') { e.preventDefault(); if (!e.repeat) pause(!paused); return; }
    if (paused || !KEYS[e.code]) return;
    e.preventDefault();
    keysLast = true;
    held.add(e.code);
  });
  addEventListener('keyup', e => held.delete(e.code));

  return {
    rest,
    reset() { drag = bomb = null; x = y = 0; pressed = 0; held.clear(); $('bombBtn').classList.remove('down'); stick.classList.remove('held'); rest(); },
    read() {
      const on = k => [...held].some(c => KEYS[c] === k);
      const kx = (on('r') ? 1 : 0) - (on('l') ? 1 : 0), ky = (on('d') ? 1 : 0) - (on('u') ? 1 : 0);
      if (pressed > 0) pressed--;
      return { x: kx || ky ? kx : x, y: kx || ky ? ky : y, bomb: on('b') || bomb !== null || pressed > 0 };
    },
    show() {
      const on = !!(playing() && touchFirst && !keysLast);
      if (stick.hidden === on) { stick.hidden = $('bombBtn').hidden = !on; if (on && !drag) rest(); }
    },
  };
})();

// ---------- phones and controllers ----------

// Every phone and controller there is, once each. The car lists a controller
// twice: the device itself, and a "Tesla Virtual Gamepad" copy with the
// standard layout. The copy is the one to read, with the device's own stick,
// which is where some D-pads only show up.
// (window.fakePads stands in for real ones in the end-to-end check.)
function devices() {
  const all = [...(window.fakePads || navigator.getGamepads?.() || [])].filter(Boolean);
  const phones = all.filter(p => p.id.includes('(frunk.store)')), rest = all.filter(p => !phones.includes(p));
  const std = rest.filter(p => p.mapping === 'standard'), raw = rest.filter(p => p.mapping !== 'standard');
  return [
    ...phones.map(p => ({ id: `phone${/gamepad (\d)/.exec(p.id)?.[1] || 1}`, pads: [p] })),
    ...(std.length ? std : raw).map((p, i) => ({ id: `pad${p.index}`, pads: std.length && raw.length === std.length ? [p, raw[i]] : [p] })),
  ];
}
function readDevice(d) {
  const [p, twin] = d.pads, std = p.mapping === 'standard', on = i => !!p.buttons[i]?.pressed;
  let x = p.axes[0] || 0, y = p.axes[1] || 0;
  if (twin && Math.abs(x) < 0.5 && Math.abs(y) < 0.5) { const tx = twin.axes[0] || 0, ty = twin.axes[1] || 0; if (Math.abs(tx) <= 1 && Math.abs(ty) <= 1) { x = tx; y = ty; } }
  if (std) { if (on(14)) x = -1; if (on(15)) x = 1; if (on(12)) y = -1; if (on(13)) y = 1; if ((on(12) || on(13)) && !on(14) && !on(15)) x = 0; if ((on(14) || on(15)) && !on(12) && !on(13)) y = 0; }
  let bomb = false;
  for (let i = 0; i < (std ? 8 : 10); i++) bomb ||= on(i);
  return { x, y, bomb, start: on(std ? 9 : 11), select: on(std ? 8 : 10) };
}

const was = new Map();   // device id -> its last reading, for presses and the menus' repeat
function readPads() {
  const list = devices();
  for (const d of list) {
    const now = readDevice(d), old = was.get(d.id) || { bomb: true, start: true, select: true, dir: null, at: 0 };
    if (!was.has(d.id) && (now.bomb || now.start)) old.bomb = old.start = false;   // Chrome tells of it with its first press: that press counts
    let press = now.bomb && !old.bomb;
    const start = now.start && !old.start;
    const dir = Math.abs(now.x) > 0.5 && Math.abs(now.x) >= Math.abs(now.y) ? (now.x > 0 ? 'right' : 'left') : Math.abs(now.y) > 0.5 ? (now.y > 0 ? 'down' : 'up') : null;
    const rec = { ...now, dir, at: old.at };
    was.set(d.id, rec);
    if (press || start || dir) sound.unlock();
    let seat = seatOf(d.id);
    if (seat < 0) {
      // the first press takes a seat, and is only that: the car knows it as a
      // button held from before
      if ((press || start) && !paused && game?.phase !== 'match') { seat = join(d.id); press = false; if (seat >= 0 && !game) light($('play')); }
      if (seat < 0 || !game) continue;
    } else if (menuOpen()) {
      const t = performance.now();
      if (dir && (dir !== old.dir || t >= old.at)) { rec.at = t + (dir === old.dir ? 140 : 350); steerMenu(dir); }
      if (menuHold) { if (!list.some(k => readDevice(k).bomb)) menuHold = false; }
      else if (start && !$('pause').hidden) pause(false);
      else if (press || start) pressMenu();
      if (now.select && !old.select && !game) leave(seat);
      continue;
    } else if (start) { pause(true); continue; }
    if (game && !paused) {
      if (press && roundOver && performance.now() > roundOver - 2600) { nextRound(); continue; }
      game.input(seat, now.x, now.y, now.bomb);
    }
  }
  // one that's gone: a bot takes the wheel, and it gets the car back when it returns
  for (const [i, s] of seats.entries()) {
    if (!s || s.id === 'screen' || list.some(d => d.id === s.id)) continue;
    was.delete(s.id);
    leave(i);
  }
}
function rumble(seat, ms, strong) {
  const d = seats[seat] && devices().find(d => d.id === seats[seat].id);
  try { d?.pads[0].vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: strong })?.catch?.(() => {}); } catch {}
}

// ---------- the menus by phone or controller ----------

let navShown = false, menuHold = false;   // menuHold: a button still down from the game isn't a press here
const menuRoot = () => (!$('over').hidden ? $('over') : !$('pause').hidden ? $('pause') : !$('start').hidden ? $('start') : null);
const menuOpen = () => !!menuRoot();
const buttons = root => [...root.querySelectorAll('button:not(:disabled)')].filter(b => b.getClientRects().length);
const first = root => root.querySelector('.primary:enabled') || buttons(root)[0];   // Start is shut with one car in the lobby
function light(b) {
  navShown = true;
  document.body.classList.add('padmenu');
  b?.focus({ preventScroll: true });
  b?.scrollIntoView({ block: 'nearest' });
}
function steerMenu(dir) {
  const root = menuRoot(), all = buttons(root), cur = document.activeElement;
  if (!all.includes(cur) || !navShown) { light(all.includes(cur) ? cur : first(root)); return; }
  const r = cur.getBoundingClientRect(), cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2, flat = dir === 'left' || dir === 'right';
  let best = Infinity, next = null;
  for (const n of all) {
    if (n === cur) continue;
    const b = n.getBoundingClientRect();
    const ahead = dir === 'down' ? b.top - r.bottom : dir === 'up' ? r.top - b.bottom : dir === 'right' ? b.left - r.right : r.left - b.right;
    if (ahead < -1) continue;
    const score = ahead + Math.abs(flat ? (b.top + b.bottom) / 2 - cy : (b.left + b.right) / 2 - cx) * 1.5;
    if (score < best) { best = score; next = n; }
  }
  if (next) { sound.play('move'); light(next); } else if (root === $('start')) root.querySelector('.scroll').scrollBy({ top: dir === 'down' ? 120 : dir === 'up' ? -120 : 0 });
}
function pressMenu() {
  const root = menuRoot(), cur = document.activeElement;
  if (navShown && buttons(root).includes(cur)) { menuHold = true; cur.click(); }
  else light(first(root));
}
addEventListener('pointerdown', () => { navShown = false; document.body.classList.remove('padmenu'); sound.unlock(); }, true);

// ---------- the loop ----------

const HEAR = { count: 'tick', roundWin: 'roundWin', matchWin: 'matchWin', tunnelOut: null, round: null, land: null, fizzle: 'burn' };
function happen(e) {
  renderer.happen(e, game);
  const name = e.type in HEAR ? HEAR[e.type] : e.type;
  if (name) sound.play(name, { pan: ((e.x || 0) / (W - 1) - 0.5) * 1.2, size: e.type === 'boom' ? Math.min(1, e.size / 8) : 0 });
  if (e.type === 'out') rumble(e.seat, 450, 1);
  else if (e.type === 'curse' || e.type === 'shield') rumble(e.seat, 180, 0.6);
  else if (e.type === 'hurry') sound.music('hurry');
  else if (e.type === 'matchWin') { for (const i of game.champion) rumble(i, 700, 0.8); sound.music(null); matchEnd(); }
  else if (e.type === 'roundWin' || e.type === 'draw') roundEnd();
}

// over the cars before the start and just after it, and for whoever joins in
function tags() {
  if (game.phase !== 'ready' && game.t > 60 * 5) return null;
  return game.cars.map((car, i) => (car && seats[i] ? (seats[i].id === 'screen' ? 'You' : seats[i].id.startsWith('phone') ? `Phone ${seats[i].id.slice(5)}` : NAMES[i]) : null));
}

let last = 0, acc = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  readPads();
  touch.show();
  if (!game) return;
  if (!paused) {
    const i = seatOf('screen');
    if (i >= 0) { const s = touch.read(); game.input(i, s.x, s.y, s.bomb); if (s.x || s.y || s.bomb) delete seats[i].auto; }
    acc += dt;
    let n = 0;
    while (acc >= TICK && n < 5) { game.tick(); acc -= TICK; n++; }
    if (n === 5) acc = 0;   // too slow for this screen: the game slows down rather than jump
    const g = game;
    for (const e of g.take()) happen(e);
    if (roundOver && now > roundOver) nextRound();
  }
  if (!game) return;
  renderer.draw(game, paused ? 0 : dt, { tags: tags() });
  drawPanel();
}
requestAnimationFrame(t => { last = t; frame(t); });

// ---------- the hub ----------

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pause(true); sound.suspend(); } else sound.resume();
});
addEventListener('blur', () => touch.reset());
addEventListener('message', e => {
  if (e.source !== parent) return;
  if (e.data?.frunk === 'pad-sheet-open') pause(true);   // the hub's code sheet is over the match
  if (e.data?.frunk !== 'close') return;
  sound.setMode('off');
  e.source.postMessage({ frunk: 'closed' }, e.origin);
});
if (inHub) parent.postMessage({ frunk: 'save-on-close' }, '*');

// for the end-to-end check
window.bombarena = { get game() { return game; }, seats, state: () => ({ phase: game?.phase ?? null, paused, round: game?.round, seats: seats.map(s => s?.id ?? null), cell: renderer.cell }) };

showLobby();
