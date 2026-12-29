// Flight Simulator: YSFLIGHT, compiled to WebAssembly (engine/, built by
// tools/build-flight.mjs). The engine is loaded once, on the first flight, and
// stays: this page starts each flight in it (FrunkFly), stops its loop while
// nothing is flown (YsfwSetExternalDrive), and reads what the plane is doing
// (FrunkState) to light the buttons and to see when the flight is over. The
// engine's own menus never show, and it keeps no files.
//
// The engine sees one controller, made up here: the touch controls, real
// controllers, phones and the arrow keys all end up in it (see "the plane's
// controls"). engine/flight.js asks for it with Module.frunkPads.

import { fetchPackage, padMenu, reason } from '../_shared/gamepage.js';
import { mbOf } from '../_shared/engine.js';
import { inputSwap } from '../_shared/inputswap.js';
import { memberGate } from '../_shared/members.js';
import { keepState } from './glstate.js';
import { CHALLENGES, FLIGHT_FILE, LANDINGS, PLACES, PLANES, QUICK, STARTS, USER_DIR, engineFlight, flightTitle, planeName, startPosition } from './planes.js';

await memberGate('flight');

const $ = id => document.getElementById(id);
const settings = {
  get(key, fallback) { try { const v = JSON.parse(localStorage.getItem('flight.' + key)); return v ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('flight.' + key, JSON.stringify(value)); } catch {} },
};
const ENGINE = 'engine/';
const params = new URLSearchParams(location.search);
// The car's browser says it has a mouse, so its touch screen counts by itself.
// ?touch=1 or ?touch=0 overrides it (for testing)
const touchFirst = params.has('touch') ? params.get('touch') !== '0' : navigator.maxTouchPoints > 0 || !matchMedia('(hover: hover) and (pointer: fine)').matches;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

let engine = null;          // the Module, once it runs
let flight = null;          // what is flown, or was last
let live = false;           // the engine's loop is running
let phase = 'menu';         // menu, loading, ready, flying, paused, over, failed
let state = null;           // the plane, as of this frame

// ---------- screens ----------

const NO_LOAD = 'Couldn\'t load the simulator. Check the connection and try again.';
function show(next) {
  phase = next;
  $('start').hidden = next !== 'menu';
  $('player').hidden = next === 'menu';
  $('loading').hidden = next !== 'loading';
  $('ready').hidden = next !== 'ready';
  $('paused').hidden = next !== 'paused';
  $('over').hidden = next !== 'over';
  $('failed').hidden = next !== 'failed';
  showTouch();
}
function failed(text, title = 'The simulator stopped') {
  if (phase === 'failed') return;
  run(false);
  $('failedTitle').textContent = title;
  $('failedText').textContent = text;
  show('failed');
}
$('failedOk').onclick = () => location.reload();
const say = text => { $('message').textContent = text || ''; $('message').hidden = !text; };

// ---------- the start screen ----------

const own = { plane: 'F-18C_HORNET', place: 'HAWAII', start: 'air', time: 'day', ...settings.get('own', {}) };
if (planeName(own.plane) === own.plane || !startPosition(own.place, own.start)) Object.assign(own, { plane: 'F-18C_HORNET', place: 'HAWAII', start: 'air' });
const TIMES = { day: 'Day', night: 'Night' };

function button(cls, name, note, onclick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  const big = document.createElement('b');
  big.textContent = name;
  b.append(big, note);
  b.onclick = onclick;
  return b;
}
for (const q of QUICK) {
  const b = button('plane game', '', '', () => fly(q.flight));
  b.replaceChildren();
  const img = new Image(), text = document.createElement('span'), name = document.createElement('b');
  img.src = `shots/${q.shot}.webp`;
  img.alt = '';
  img.onerror = () => img.remove();
  name.textContent = q.name;
  text.append(name, q.note);
  b.append(img, text);
  $('quick').append(b);
}
for (const c of CHALLENGES) $('challenges').append(button('task', c.name, c.note, () => fly(c.flight)));
$('challenges').append(
  button('task', 'Landing practice', 'Fifteen steps, from calm to fog', pickLanding),
  button('task', 'Air show', 'Sit back and watch', () => fly({ kind: 'demo' })),
);

function showOwn() {
  const text = { pickPlane: planeName(own.plane), pickPlace: PLACES[own.place].name, pickStart: STARTS[own.start], pickTime: TIMES[own.time] };
  for (const id in text) $(id).querySelector('b').textContent = text[id];
  settings.set('own', own);
}
// groups: [[heading or '', [[value, label], …]], …]
function pick(title, groups, now, chosen) {
  $('pickerTitle').textContent = title;
  $('pickerList').replaceChildren(...groups.flatMap(([heading, items]) => {
    const box = document.createElement('div');
    for (const [value, label] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = value === now ? 'btn on' : 'btn';
      b.textContent = label;
      b.onclick = () => { $('picker').hidden = true; chosen(value); };
      box.append(b);
    }
    if (!heading) return [box];
    const h = document.createElement('h3');
    h.textContent = heading;
    return [h, box];
  }));
  $('picker').hidden = false;
  const on = $('pickerList').querySelector('.on');
  if (on) on.scrollIntoView({ block: 'center' }); else $('pickerList').scrollTop = 0;
}
$('pickerClose').onclick = () => { $('picker').hidden = true; };
$('pickPlane').onclick = () => pick('Plane', PLANES, own.plane, v => { own.plane = v; showOwn(); });
$('pickPlace').onclick = () => pick('Place', [['', Object.entries(PLACES).map(([id, p]) => [id, p.name])]], own.place, v => {
  own.place = v;
  if (!startPosition(v, own.start)) own.start = 'air';
  showOwn();
});
$('pickStart').onclick = () => pick('Start', [['', Object.entries(STARTS).filter(([id]) => startPosition(own.place, id))]], own.start, v => { own.start = v; showOwn(); });
$('pickTime').onclick = () => { own.time = own.time === 'day' ? 'night' : 'day'; showOwn(); };
$('flyOwn').onclick = () => fly({ kind: 'free', ...own });
function pickLanding() {
  pick('Landing practice', [['', LANDINGS.map((name, i) => [i + 1, `${i + 1}. ${name}`])]], settings.get('landing', 1), level => {
    settings.set('landing', level);
    fly({ kind: 'landing', plane: 'F-18C_HORNET', level });
  });
}
showOwn();

// Fast: one canvas pixel per CSS pixel, no shadows or smoothing. Sharp: every
// pixel of the screen, with both. The engine picks smoothing when it makes its
// picture, so a change after that needs the page again.
const sharp = () => settings.get('sharp', false);
const showSharp = () => { $('sharp').textContent = `Picture: ${sharp() ? 'Sharp' : 'Fast'}`; };
$('sharp').onclick = () => { settings.set('sharp', !sharp()); showSharp(); if (engine) location.reload(); };
showSharp();
// Which way the stick climbs. Back (down) is how a plane's own stick works.
const flip = () => settings.get('flip', false);
const showFlip = () => { $('stickBtn').textContent = `Climb: stick ${flip() ? 'up' : 'down'}`; };
$('stickBtn').onclick = () => { settings.set('flip', !flip()); showFlip(); };
showFlip();

// ---------- the engine ----------

const FLIGHT_CFG = () => [
  'JSWARNING FALSE', `DRWSHADOW ${sharp() ? 'TRUE' : 'FALSE'}`, `ANTIALIAS ${sharp() ? 'TRUE' : 'FALSE'}`, `CLOUDTYPE ${sharp() ? 'SOLID' : 'FLAT'}`,
  'DRAWVJSTK FALSE', `HUDALWAYS ${params.has('hud') ? 'TRUE' : 'FALSE'}`, 'CAMERADLY TRUE', 'FRMPERSEC FALSE', 'AUTORUDDR TRUE', 'LANDANWHR TRUE', 'VISIBILIT 20000.00m',
].join('\n') + '\n';

// What the made-up controller's buttons do, by index
const FN = ['FIREWEAPON', 'SELECTWEAPON', 'LANDINGGEAR', 'FLAPDOWN', 'FLAPFULLUP', 'SPOILERBRAKE', 'COCKPITVIEW', 'OUTSIDEPLAYERVIEW3', 'DISPENSEFLARE', 'AUTOTRIM', 'RADAR', 'SMOKE'];
const KEYS = { INS: 'TRIMDOWN', DEL: 'TRIMUP', T: 'AUTOTRIM', G: 'LANDINGGEAR', B: 'SPOILERBRAKE', Z: 'RUDDERLEFT', X: 'RUDDERCENTER', C: 'RUDDERRIGHT',
  SPACE: 'FIREWEAPON', 2: 'SELECTWEAPON', 3: 'RADAR', 4: 'DISPENSEFLARE', P: 'SMOKE', F1: 'COCKPITVIEW', F2: 'OUTSIDEPLAYERVIEW3', F3: 'COMPUTERAIRPLANEVIEW', F4: 'WEAPONVIEW',
  F7: 'OUTSIDEPLAYERVIEW', F8: 'CONTROLTOWERVIEW', U: 'LOOKFORWARD', K: 'LOOKRIGHT', H: 'LOOKLEFT', M: 'LOOKBACK', J: 'LOOKUP', N: 'LOOKDOWN',
  R: 'FLAPUP', F: 'FLAPDOWN', 1: 'BOMBBAYDOOR', DOT: 'REVERSETHRUST', WHEELUP: 'VIEWZOOM', WHEELDOWN: 'VIEWMOOZ' };
const CONTROLS_CFG = () => ['VER 20181124',
  'AXS 0 0 AILERON', 'AXS 0 1 ELEVATOR', 'AXS 0 2 RUDDER', 'AXS 0 3 THROTTLE REV', 'AXS 0 4 POVX180', 'AXS 0 5 POVY',
  ...FN.map((fn, i) => `TRG 0 ${i} ${fn}`), ...Object.entries(KEYS).map(([key, fn]) => `KEY ${key} ${fn}`),
  'DZELV2 0.010', 'DZAIL2 0.010', 'DZRUD2 0.010', 'HATSW FALSE', 'END'].join('\n') + '\n';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(NO_LOAD));
    document.body.append(s);
  });
}
const nextFrame = () => new Promise(requestAnimationFrame);

async function loadEngine() {
  const loading = text => { $('loadText').textContent = text; };
  loading('Loading…');
  try { navigator.storage?.persist?.(); } catch {}
  let data = await fetchPackage(ENGINE + 'flight.data.gz', (got, total) => loading(`Loading… ${mbOf(got, total)}`));
  loading('Unpacking…');
  data = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  loading('Starting…');
  // The engine looks for a VR headset, which the hub's frame doesn't allow: an error in the console
  try { Object.defineProperty(navigator, 'xr', { value: undefined, configurable: true }); } catch {}
  const canvas = $('canvas'), getContext = canvas.getContext;
  canvas.getContext = function (...args) { const gl = getContext.apply(canvas, args); keepState(gl); return gl; };
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); failed('The browser lost the simulator\'s picture. Start again to carry on.'); });
  await new Promise((resolve, reject) => {
    window.Module = {
      canvas, arguments: [], frunkPads: () => [stickPad],
      frunkScale: sharp() ? Math.max(1.5, devicePixelRatio || 1) : 1, frunkSmooth: sharp(),
      ysfwBgWorker: {},   // stands in for a worker that would fly on behind a hidden page
      getPreloadedPackage: () => { const d = data; data = null; return d; },
      locateFile: path => ENGINE + (path.endsWith('.wasm') ? 'flight.wasm' : path),
      print: line => { if (window.flightDebug) console.log(line); },
      printErr: line => { if (window.flightDebug) console.warn(line); },
      onAbort: what => { reject(new Error(String(what))); if (engine) failed(`The simulator stopped: ${what}`); },
      preRun: [() => {
        const { FS, ENV } = window.Module;
        ENV.HOME = '/home/web_user';
        for (const dir of ['config', 'netchatlog']) FS.mkdirTree(`${USER_DIR}/${dir}`);
        FS.writeFile(`${USER_DIR}/20181124`, 'YS\n');   // "started before": no welcome window
        FS.writeFile(`${USER_DIR}/config/option.cfg`, 'OPENDEMO FALSE\nBACKPICTURE FALSE\nLANGUAGE en\n');
        FS.writeFile(`${USER_DIR}/config/flight.cfg`, FLIGHT_CFG());
        FS.writeFile(`${USER_DIR}/config/ctlassign.cfg`, CONTROLS_CFG());
      }],
      onRuntimeInitialized: () => resolve(),
    };
    loadScript(ENGINE + 'flight.js').catch(reject);
  });
  // main() runs next, then the engine loads its lists over some frames
  const M = window.Module;
  for (let i = 0; ; i++) {
    await nextFrame();
    if (phase === 'failed') throw new Error('stopped');
    const at = M._FrunkState();
    if (at && M.HEAPF64[at >> 3] === 1) break;
    if (i > 7200) throw new Error('it took too long to start');
  }
  engine = M;
  live = true;
}

const MENU = 1, LANDING_INFO = 2, FLYING = 3, SHOW = 4;   // state.mode
function readState() {
  const at = engine._FrunkState() >> 3;
  const s = engine.HEAPF64.subarray(at, at + 28);
  return { mode: s[0], sim: s[1], time: s[2], view: s[3], plane: !!s[4], alive: !!s[5], how: s[6], throttle: s[7], burning: !!s[8], hasBurner: !!s[9],
    gear: s[10], flaps: s[11], spoiler: s[12], brake: !!s[13], weapon: s[14], rounds: s[15], speed: s[16], height: s[17], mach: s[18], hasSpoiler: !!s[19], flares: s[20], ground: !!s[21], x: s[22], z: s[23], goal: s[24], airKills: s[25], groundKills: s[26] };
}
// Starts or stops the engine's loop, and the sound with it
function run(on) {
  if (engine && on !== live) { live = on; engine._YsfwSetExternalDrive(on ? 0 : 1); }
  wakeSound();
}
function command(args) {
  const text = args.join('\n'), size = text.length * 4 + 1, at = engine._malloc(size);
  engine.stringToUTF8(text, at, size);
  const ok = engine._FrunkFly(at);
  engine._free(at);
  return !!ok;
}

// ---------- a flight ----------

async function fly(next) {
  if (phase === 'loading') return;
  flight = next;
  $('title').textContent = $('loadTitle').textContent = flightTitle(next);
  $('loadText').textContent = 'Getting ready…';
  say('');
  // The player, with its canvas, is shown now, under the loading screen: the
  // engine takes its size from the canvas's laid-out size, and a hidden one has none
  show('loading');
  try {
    if (!engine) await loadEngine();
    $('loadText').textContent = 'Getting ready…';
    await nextFrame();
    await nextFrame();   // let the words show: the next step holds the page for a moment
    const { args, file } = engineFlight(next);
    if (file) engine.FS.writeFile(FLIGHT_FILE, file);
    resetControls();
    $('readout').hidden = true;
    dispatchEvent(new Event('resize'));   // the engine measures the canvas again
    if (!command(args)) throw new Error('This flight isn\'t available. Pick another one.');
    run(true);
    for (let i = 0; i < 600; i++) {
      await nextFrame();
      state = readState();
      if (state.mode === LANDING_INFO || state.mode === SHOW) break;
      if (state.mode === MENU) throw new Error('This flight isn\'t available. Pick another one.');
      if (state.sim === 2 && state.time > 0.05) break;
    }
    if (state.mode === SHOW) { startFlying(); return; }
    if (state.mode === LANDING_INFO) { startFlying(); say('Tap the picture, or press A, to start'); return; }
    getReady();
  } catch (err) {
    console.warn(err?.stack || err);
    if (phase === 'failed') return;
    if (engine) { run(false); engine._FrunkEnd(); $('failedText').textContent = err.message; }
    failed(reason(err, NO_LOAD), engine ? 'Couldn\'t start that flight' : 'Couldn\'t start the simulator');
  }
}

const ROTATE = { 'Light planes': 65, 'Airliners and transports': 170, 'Second World War': 100 };   // knots at which it flies
function takeOff() {
  if (groupOf(flight.plane) === 'Helicopters') return 'Full throttle, then ease off';
  if (state.height > 20 && flight.kind !== 'mission' && flight.start === 'carrier') return 'Full throttle, and pull back as you leave the deck';
  return `Full throttle, pull back gently at ${ROTATE[groupOf(flight.plane)] || 150} knots`;
}
const READY = {
  touch: [['Steer', 'Round stick, bottom left'], ['Throttle', 'Slider, bottom right'], ['See the plane', 'View, at the top']],
  pad: [['Steer', 'Left stick'], ['Throttle', 'Right trigger up, left trigger down'], ['Fire, next weapon', 'A, B'], ['Gear', 'X'], ['See the plane', 'Y'], ['Pause', 'Start']],
};
function getReady() {
  setThrottle(fromEngineThrottle(state));
  armed = armedPlane();
  if (outside()) tap('OUTSIDEPLAYERVIEW3');
  setTimeout(() => {   // a few frames, so the picture behind the sheet is the flight's
    if (phase !== 'loading') return;
    run(false);
    $('readyTitle').textContent = flightTitle(flight);
    $('readyGoal').textContent = flight.goal || '';
    $('readyGoal').hidden = !flight.goal;
    const rows = [...READY[input.mode]];
    if (state.ground) rows.push(['Take off', takeOff()], ['On the ground', input.mode === 'touch' ? 'Rudder ◀ ▶ steers the wheels' : 'Shoulder buttons steer the wheels']);
    $('readyKeys').replaceChildren(...rows.map(cells => {
      const tr = document.createElement('tr');
      for (const text of cells) { const td = document.createElement('td'); td.textContent = text; tr.append(td); }
      return tr;
    }));
    show('ready');
  }, 350);
}
function startFlying() {
  mayFire = false;
  document.activeElement?.blur?.();
  show('flying');
  run(true);
}
function pause() {
  if (phase !== 'flying') return;
  letGo();
  run(false);
  $('restart').hidden = flight.kind === 'demo';
  show('paused');
}
function toMenu() {
  run(false);
  letGo();
  engine?._FrunkEnd();
  show('menu');
}
function flightOver() {
  run(false);
  letGo();
  const minutes = Math.floor(lastTime / 60), seconds = Math.floor(lastTime % 60);
  const won = goal === 2;
  $('overTitle').textContent = won ? 'Mission complete' : crashed ? 'That\'s the end of the plane' : 'Flight over';
  $('overText').textContent = `${kills ? `${kills} destroyed. ` : ''}You flew for ${minutes ? `${minutes} min ` : ''}${seconds} s.${topSpeed > 30 ? ` Top speed ${Math.round(topSpeed * 1.94384)} knots.` : ''}`;
  show('over');
}
$('readyGo').onclick = startFlying;
$('resume').onclick = startFlying;
$('restart').onclick = $('overAgain').onclick = () => fly(flight);
$('quit').onclick = $('overQuit').onclick = $('readyQuit').onclick = toMenu;
$('menuBtn').onclick = pause;
$('nextBtn').onclick = () => { for (const type of ['keydown', 'keyup']) dispatchEvent(Object.assign(new KeyboardEvent(type, { code: 'Space', key: ' ' }), { fromPage: true })); };

// ---------- the plane's controls ----------

// The controller the engine reads: six axes (roll, pitch, rudder, throttle,
// look sideways, look up) and a button for each thing in FN. The engine acts on
// an axis only when it changes, and on a button when it goes down.
const stickPad = { id: 'Flight stick (frunk.store)', index: 0, mapping: '', connected: true, timestamp: 0, axes: [0, 0, 0, -1, 0, 0], buttons: FN.map(() => ({ pressed: false, touched: false, value: 0 })) };
const pulses = new Map();              // button -> frames left: down while over 2, then up
const tap = fn => { if (!pulses.has(fn)) pulses.set(fn, 5); };
const held = { fire: false, left: false, right: false };   // by touch
const touchStick = { x: 0, y: 0 };
const arrows = { ArrowLeft: false, ArrowRight: false, ArrowUp: false, ArrowDown: false, KeyQ: false, KeyA: false };
let throttle = 0, nudge = 0;           // where the slider is, 0 to 1; frames to nudge the axis
let armed = false;                     // the plane has weapons, or else maybe smoke
let mayFire = false;                   // the A that started the flight must be let go before it fires
let smoke = false;                     // display smoke: it trails while the engine's button is held
let crashed = false, lastTime = 0, topSpeed = 0, kills = 0, goal = 0;
let climb = 0, wasUp = false, before = null;   // climbing speed (m/s) and whether it was flying, for the landing

// The engine squares what an axis says (kept for the sticks: finer near the
// middle), so the throttle's gets the root. With an afterburner, the engine
// lights it in the upper part of the axis (from 0.6), the slider in its upper fifth.
const BURN = 0.8;
const toAxis = t => Math.sqrt(state?.hasBurner ? (t <= BURN ? t / BURN * 0.599 : 0.601 + (t - BURN) / (1 - BURN) * 0.399) : t);
const fromEngineThrottle = s => clamp(!s.hasBurner ? s.throttle : s.burning ? BURN + (s.throttle - 0.6) / 0.4 * (1 - BURN) : s.throttle * BURN, 0, 1);
function setThrottle(t) { throttle = clamp(t, 0, 1); nudge = 4; }

function resetControls() {
  letGo();
  pulses.clear();
  crashed = smoke = false;
  lastTime = topSpeed = kills = goal = climb = 0;
  wasUp = false;
  before = null;
  state = null;
  throttle = 0;
}
function letGo() {
  held.fire = held.left = held.right = false;
  touchStick.x = touchStick.y = 0;
  for (const k in arrows) arrows[k] = false;
  for (const e of $('touch').querySelectorAll('.down')) e.classList.remove('down');
  moveKnob();
}

const UNARMED = new Set(['Light planes', 'Airliners and transports', 'Display teams']);
const groupOf = id => PLANES.find(([, list]) => list.some(([p]) => p === id))?.[0];
const armedPlane = () => !!flight.plane && flight.kind !== 'race' && !UNARMED.has(groupOf(flight.plane)) && (state.rounds > 0 || state.flares > 0);

const real = () => [...(window.fakePads || navigator.getGamepads?.() || [])].filter(Boolean);
// Whether anyone's controller has a stick (known by its name, or it has moved):
// the D-pad is then for flaps and so on, not for steering
let hasStick = false;
const STICK = /xbox|x-box|045e|dualsense|dualshock|playstation|054c|pro controller|stadia|phone gamepad/i;
let padWas = {};          // the buttons held last frame, by name
const past = (v, dead) => (Math.abs(v) < dead ? 0 : (v - Math.sign(v) * dead) / (1 - dead));

// All controllers together, so anyone's works. The car lists one twice, and
// phonepad.js leaves out the double; a copy in the standard layout is
// read where there is one, and a small controller's D-pad may only show up on
// the other one's axes.
function readPads() {
  const all = real(), std = all.filter(p => p.mapping === 'standard');
  if (!hasStick) hasStick = all.some(p => STICK.test(p.id));
  const out = { any: all.length > 0, x: 0, y: 0, lookX: 0, lookY: 0, up: 0, down: 0, b: {} };
  const most = (key, v) => { if (Math.abs(v) > Math.abs(out[key])) out[key] = v; };
  for (const p of std.length ? std : all.slice(0, 1)) {
    const on = i => !!p.buttons[i]?.pressed, value = i => p.buttons[i]?.value || 0;
    if (Math.hypot(p.axes[0] || 0, p.axes[1] || 0) > 0.35) hasStick = true;
    most('x', past(p.axes[0] || 0, 0.1));
    most('y', past(p.axes[1] || 0, 0.1));
    most('lookX', past(p.axes[2] || 0, 0.25));
    most('lookY', past(p.axes[3] || 0, 0.25));
    out.up = Math.max(out.up, value(7));
    out.down = Math.max(out.down, value(6));
    const other = window.__frunkPad?.swapped(p) ? 1 : 0;   // Nintendo's letters are the other way round
    const names = { a: 0 ^ other, b: 1 ^ other, x: 2 ^ other, y: 3 ^ other, lb: 4, rb: 5, back: 8, start: 9, ls: 10, rs: 11, du: 12, dd: 13, dl: 14, dr: 15 };
    for (const n in names) if (on(names[n])) out.b[n] = true;
  }
  if (std.length) for (const p of all) if (p.mapping !== 'standard' && !hasStick) {
    if (Math.abs(p.axes[0] || 0) > 0.5) out.b[p.axes[0] < 0 ? 'dl' : 'dr'] = true;
    if (Math.abs(p.axes[1] || 0) > 0.5) out.b[p.axes[1] < 0 ? 'du' : 'dd'] = true;
  }
  return out;
}

// Flights start behind the plane, but fights in the cockpit: only there are the
// sight and the enemies' markers. Each keeps the player's own choice.
const fight = () => ['dogfight', 'tanks'].includes(flight.kind) || flight.kind === 'mission' && armed;
const viewKey = () => (fight() ? 'outsideInFights' : 'outside');
const outside = () => settings.get(viewKey(), !fight());
function toggleView() {
  if (!state?.plane) return;
  const inside = state.view === 0;
  settings.set(viewKey(), inside);
  tap(inside ? 'OUTSIDEPLAYERVIEW3' : 'COCKPITVIEW');
}
const nextFlaps = () => tap(state?.flaps > 0.95 ? 'FLAPFULLUP' : 'FLAPDOWN');
const flareOrSmoke = () => { if (armed) tap('DISPENSEFLARE'); else smoke = !smoke; };

function control(dt) {
  const pad = readPads(), was = padWas;
  padWas = pad.b;
  const pressed = n => pad.b[n] && !was[n];
  if (pad.any && phase === 'flying' && (Object.keys(pad.b).length || hasStick && Math.hypot(pad.x, pad.y) > 0.4 || pad.up > 0.3)) input.auto('pad');
  const flying = phase === 'flying' && state?.mode === FLYING;
  if (phase === 'flying' && pressed('start')) { pause(); return; }

  let x = 0, y = 0, rudder = 0, power = 0;
  if (flying) {
    x = pad.x; y = pad.y;
    power = pad.up - pad.down;
    if (hasStick) {
      if (pressed('dd')) tap('FLAPDOWN');
      if (pressed('du')) tap('FLAPFULLUP');
      if (pressed('dl')) tap('SPOILERBRAKE');
      if (pressed('dr')) flareOrSmoke();
      rudder = (pad.b.rb ? 1 : 0) - (pad.b.lb ? 1 : 0);
    } else {
      x += ((pad.b.dr ? 1 : 0) - (pad.b.dl ? 1 : 0)) * 0.75;
      y += ((pad.b.dd ? 1 : 0) - (pad.b.du ? 1 : 0)) * 0.75;
      power += (pad.b.rb ? 1 : 0) - (pad.b.lb ? 1 : 0);
    }
    if (pressed('b')) tap('SELECTWEAPON');
    if (pressed('x')) tap('LANDINGGEAR');
    if (pressed('y')) toggleView();
    if (pressed('back')) flareOrSmoke();
    if (pressed('ls')) tap('AUTOTRIM');
    if (pressed('rs')) tap('RADAR');
    x += touchStick.x + (arrows.ArrowRight ? 0.8 : 0) - (arrows.ArrowLeft ? 0.8 : 0);
    y += touchStick.y + (arrows.ArrowDown ? 0.8 : 0) - (arrows.ArrowUp ? 0.8 : 0);
    rudder += (held.right ? 1 : 0) - (held.left ? 1 : 0);
    power += (arrows.KeyQ ? 1 : 0) - (arrows.KeyA ? 1 : 0);
    if (Math.abs(power) > 0.05) throttle = clamp(throttle + power * dt * 0.55, 0, 1);
  }
  const axes = stickPad.axes;
  axes[0] = clamp(x, -1, 1);
  axes[1] = clamp(y, -1, 1) * (flip() ? -1 : 1);
  axes[2] += clamp(clamp(rudder, -1, 1) - axes[2], -dt * 4, dt * 4);   // eased, as the buttons are all or nothing
  // (the plane may start with a throttle of its own: a nudge makes the engine take this one)
  axes[3] = clamp(toAxis(throttle) + (nudge > 0 ? (nudge-- % 2 ? 0.004 : -0.004) : 0), 0, 1) * 2 - 1;
  axes[4] = pad.lookX;
  axes[5] = pad.lookY * 0.95;

  if (!pad.b.a) mayFire = true;
  const down = { FIREWEAPON: flying && armed && (held.fire || mayFire && !!pad.b.a), SMOKE: flying && smoke };
  // the pattern shown before a landing goes on at any button
  if (phase === 'flying' && state?.mode === LANDING_INFO && pressed('a')) tap('FIREWEAPON');
  for (const [fn, left] of pulses) {
    if (left > 2) down[fn] = true;
    if (left > 1) pulses.set(fn, left - 1); else pulses.delete(fn);
  }
  FN.forEach((fn, i) => { const b = stickPad.buttons[i], on = !!down[fn]; b.pressed = b.touched = on; b.value = on ? 1 : 0; });
  stickPad.timestamp = performance.now();
}

// ---------- every frame ----------

let last = 0, shownAt = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = clamp((now - last) / 1000, 0, 0.1);
  last = now;
  if (!engine || !live) {
    const was = padWas;
    padWas = readPads().b;
    if (Object.keys(padWas).length) input.auto('pad');
    // Start goes on from a sheet, whatever is lit in it (gamepage.js does the rest)
    if (padWas.start && !was.start) { if (phase === 'ready' || phase === 'paused') startFlying(); else if (phase === 'over') fly(flight); }
    return;
  }
  state = readState();
  control(dt);
  if (phase !== 'flying') return;
  if (state.plane) {
    lastTime = state.time;
    if (state.alive) topSpeed = Math.max(topSpeed, state.speed);
    else if (!crashed) { crashed = true; rumble(); }
    if (state.alive) tellNews(now);
  }
  if (newsUntil && now > newsUntil) { newsUntil = 0; say(''); }
  if (state.mode === MENU) { flightOver(); return; }
  if (now - shownAt > 100) { shownAt = now; showPlane(); }
}

// What the plane just did, in a line at the top for a few seconds
let newsUntil = 0;
function news(text, now) { say(text); newsUntil = now + 5000; }
function tellNews(now) {
  if (before && state.time > before.time) {
    const step = state.time - before.time;
    if (!state.ground) climb += ((state.height - before.height) / step - climb) * Math.min(1, step * 6);
    if (state.ground && !before.ground && wasUp) {
      const feet = Math.round(-climb * 196.85 / 10) * 10;
      news(`${feet < 200 ? 'Smooth landing' : feet < 500 ? 'Good landing' : 'Hard landing'}: ${Math.max(0, feet)} feet a minute`, now);
      wasUp = false;
    }
    if (!state.ground && state.height - upFrom > 15) wasUp = true;
  }
  if (!before) wasUp = !state.ground;
  if (state.ground || !before) upFrom = state.height;
  const total = state.airKills + state.groundKills;
  if (total > kills) news(`${total} destroyed`, now);
  if (state.goal === 2 && goal !== 2) news('Mission complete!', now);
  if (state.how === 2 && before?.how !== 2) news('Stall: nose down, more throttle', now);
  kills = total;
  goal = state.goal;
  before = state;
}
let upFrom = 0;

function rumble() {
  for (const p of real()) { try { p.vibrationActuator?.playEffect?.('dual-rumble', { duration: 600, strongMagnitude: 1, weakMagnitude: 0.7 })?.catch?.(() => {}); } catch {} }
}

const WEAPONS = { 0: 'Gun', 1: 'Sidewinder', 2: 'Maverick', 3: 'Bomb', 4: 'Rockets', 5: 'Flares', 6: 'AMRAAM', 7: '250 lb bomb', 9: 'Drag bomb', 10: 'AIM-9X' };
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
let shownMode = 0;
function showPlane() {
  if (state.mode !== shownMode) { shownMode = state.mode; if (state.mode === FLYING) { say(''); armed = armedPlane(); setThrottle(fromEngineThrottle(state)); } showTouch(); }
  $('readout').hidden = state.mode !== FLYING || !state.plane;
  setText($('speed'), String(Math.round(state.speed * 1.94384)));
  setText($('height'), Math.round(state.height * 3.28084).toLocaleString('en-US'));
  $('arms').hidden = !armed || currentMode() === 'touch';
  setText($('arms'), `${WEAPONS[state.weapon] || 'No weapon'} ${state.rounds || 0}`);
  if ($('touch').hidden) return;
  const lit = (id, on, text) => { $(id).classList.toggle('on', on); setText($(id).lastElementChild, text); };
  lit('gear', state.gear > 0.5, state.gear > 0.95 ? 'down' : state.gear < 0.05 ? 'up' : 'moving');
  lit('flaps', state.flaps > 0.05, state.flaps > 0.05 ? `${Math.round(state.flaps * 100)}%` : 'up');
  lit('brake', state.brake || state.spoiler > 0.5, state.brake || state.spoiler > 0.5 ? 'on' : 'off');
  $('fire').hidden = $('weapon').hidden = !armed;
  setText($('weapon').lastElementChild, `${WEAPONS[state.weapon] || 'none'} ${state.rounds || 0}`);
  $('flare').hidden = armed ? !state.flares : groupOf(flight.plane) !== 'Display teams';
  if (!$('flare').hidden) { $('flare').firstChild.data = armed ? 'Flares' : 'Smoke'; setText($('flare').lastElementChild, armed ? String(state.flares) : smoke ? 'on' : 'off'); $('flare').classList.toggle('on', smoke); }
  const box = $('throttle');
  box.classList.toggle('burn', throttle > BURN && state.hasBurner);
  box.querySelector('.ab').hidden = !state.hasBurner;
  box.querySelector('.fill').style.height = `calc(${throttle * 100}% - 8px)`;
  box.querySelector('.grip').style.bottom = `calc(${throttle * 100}% + ${(0.5 - throttle) * 30}px)`;
  setText(box.querySelector('.grip'), state.hasBurner && throttle > BURN ? 'AB' : `${Math.round(Math.min(1, state.hasBurner ? throttle / BURN : throttle) * 100)}`);
}

// ---------- touch or controller ----------

const input = inputSwap({ id: 'flight', button: $('inputBtn'), start: touchFirst ? 'touch' : 'pad', apply: () => showTouch() });
function showTouch() {
  const mode = state?.mode;
  $('touch').hidden = phase !== 'flying' || mode !== FLYING || currentMode() !== 'touch';
  $('player').classList.toggle('flying', mode === FLYING);
  $('nextBtn').hidden = flight?.kind !== 'demo';
  $('inputBtn').hidden = $('viewBtn').hidden = flight?.kind === 'demo';
}
function currentMode() { try { return input.mode; } catch { return touchFirst ? 'touch' : 'pad'; } }   // (asked once before input is made)
addEventListener('pointerdown', e => { if (e.pointerType === 'touch') input.auto('touch'); }, true);
$('viewBtn').onclick = toggleView;

function press(id, down, up) {
  const b = $(id);
  b.addEventListener('pointerdown', e => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch {} b.classList.add('down'); down(); });
  const end = () => { b.classList.remove('down'); up?.(); };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(type, end);
}
press('gear', () => tap('LANDINGGEAR'));
press('flaps', nextFlaps);
press('brake', () => tap('SPOILERBRAKE'));
press('trim', () => tap('AUTOTRIM'));
press('weapon', () => tap('SELECTWEAPON'));
press('flare', flareOrSmoke);
press('fire', () => { held.fire = true; }, () => { held.fire = false; });
press('rudL', () => { held.left = true; }, () => { held.left = false; });
press('rudR', () => { held.right = true; }, () => { held.right = false; });

const knob = $('stick').querySelector('i');
function moveKnob() { knob.style.transform = `translate(${touchStick.x * 62}px, ${touchStick.y * 62}px)`; }
function drag(el, move, end) {
  let finger = null;
  el.addEventListener('pointerdown', e => { if (finger !== null) return; e.preventDefault(); finger = e.pointerId; try { el.setPointerCapture(finger); } catch {} move(e); });
  el.addEventListener('pointermove', e => { if (e.pointerId === finger) move(e); });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, e => { if (e.pointerId === finger) { finger = null; end?.(); } });
}
drag($('stick'), e => {
  const r = $('stick').getBoundingClientRect(), reach = r.width / 2 - 12;
  let x = (e.clientX - r.left - r.width / 2) / reach, y = (e.clientY - r.top - r.height / 2) / reach;
  const far = Math.hypot(x, y);
  if (far > 1) { x /= far; y /= far; }
  touchStick.x = x; touchStick.y = y;
  moveKnob();
}, () => { touchStick.x = touchStick.y = 0; moveKnob(); });
drag($('throttle'), e => {
  const r = $('throttle').getBoundingClientRect();
  throttle = clamp((r.bottom - 15 - e.clientY) / (r.height - 30), 0, 1);
  showPlane();
});

// ---------- keyboard ----------

// Ahead of the engine, which listens on the window too, from later on. It gets
// keys only in flight, without the ones that mean something here.
for (const type of ['keydown', 'keyup']) addEventListener(type, e => {
  if (e.fromPage) return;
  const down = type === 'keydown';
  if (phase !== 'flying') {
    e.stopImmediatePropagation();
    if (down && !e.repeat && e.code === 'Escape') { if (!$('picker').hidden) $('picker').hidden = true; else if (phase === 'paused') startFlying(); }
    return;
  }
  if (e.code === 'Escape') { e.stopImmediatePropagation(); if (down && !e.repeat) pause(); return; }
  if (e.code in arrows) { e.preventDefault(); e.stopImmediatePropagation(); arrows[e.code] = down; if (down) input.auto('pad'); }
}, true);

// ---------- sound ----------

// The engine's sound (OpenAL) makes its context by itself; it's caught here to
// follow the Sound button and the pauses
const contexts = [];
for (const name of ['AudioContext', 'webkitAudioContext']) {
  const Real = window[name];
  if (Real) window[name] = class extends Real { constructor(...args) { super(...args); contexts.push(this); wakeSound(); } };
}
const soundOn = () => settings.get('sound', true);
const blocked = () => soundOn() && live && phase === 'flying' && contexts.some(c => c.state !== 'running');
function wakeSound() {
  const on = soundOn() && live && !document.hidden && (phase === 'flying' || phase === 'loading');
  for (const c of contexts) if (on ? c.state !== 'running' : c.state === 'running') (on ? c.resume() : c.suspend()).then(showSound, () => {});
}
function showSound() { setText($('soundBtn'), !soundOn() ? 'Sound off' : blocked() ? 'Tap for sound' : 'Sound on'); }
$('soundBtn').onclick = () => { if (!blocked()) settings.set('sound', !soundOn()); wakeSound(); showSound(); };
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => wakeSound(), true);
setInterval(() => { if (engine) { wakeSound(); showSound(); } }, 1000);

// ---------- leaving, and trouble ----------

document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); else wakeSound(); });
addEventListener('error', e => { if (phase !== 'menu' && e.message && !/unwind|ResizeObserver/.test(e.message)) failed(`The simulator stopped: ${e.message}`); });

window.flightStats = () => ({ phase, live, flight: flight && flightTitle(flight), kind: flight?.kind, mode: input.mode, sharp: sharp(), state, throttle, axes: [...stickPad.axes], armed,
  tickMs: engine ? +engine._YsfwGetTickMs().toFixed(1) : null, heapMB: engine ? Math.round(engine.HEAP8.length / 1048576) : 0, width: $('canvas').width, height: $('canvas').height, audio: contexts.map(c => c.state) });
window.flightTest = { fly, engine: () => engine, tap };

padMenu();
requestAnimationFrame(frame);
show('menu');
