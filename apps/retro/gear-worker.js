// Runs one of Ignacio Sanchez's emulators, Gearsystem (Master System, Game
// Gear and SG-1000; sms-worker.js), Geargrafx (PC Engine; pce-worker.js) or
// Gearlynx (Atari Lynx; lynx-worker.js), on its own thread, like
// nes-worker.js does jsnes: it paces itself by the screen's refreshes, draws
// to the canvas (handed over as an OffscreenCanvas), sends sound straight to
// the page's AudioWorklet and keeps saves in IndexedDB. They share their
// shape: each is compiled with a small front end (tools/gearsystem/web.cpp,
// tools/geargrafx/web.cpp, tools/gearlynx/web.cpp) whose functions differ
// only in their prefix. The messages are listed in worker-core.js.
//
// Progress is kept in IndexedDB (database named after the core), keyed by
// the game's file name: the battery save of games that have one (copied
// every few seconds when it changes) and a "resume" snapshot taken with it
// and when the game is paused, hidden or closed. Reset starts over, keeping
// the battery save.

const SLOW_HZ = 54;
const HALF_HZ = 36;   // a screen that refreshes 30 times a second is as steady as steady mode; half of that is 15
const BATCH = 512;

// db: the IndexedDB database's name; load: imports the emulator's module;
// prefix: its functions' prefix; keys: the emulator's key for each bit the
// page sends (0 for none); hz: frame rate for each value load returns;
// aspect: optional, how wide the last picture looks next to its height
// (when the console's pixels aren't square), else its own width; frameMs:
// optional, how long a frame lasts now, in milliseconds (0 when unknown),
// for a console whose games set their own frame rate
export function runCore({ db, load: importCore, prefix, keys: KEYS, hz: RATES, aspect, frameMs: gameFrameMs }) {

// ---------- saves (IndexedDB) ----------

function saves(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(db, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('saves');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const d = req.result;
      const tx = d.transaction('saves', mode);
      const r = fn(tx.objectStore('saves'));
      tx.oncomplete = () => { d.close(); resolve(r && r.result); };
      tx.onerror = tx.onabort = () => { d.close(); reject(tx.error); };
    };
  });
}
const readSave = name => saves('readonly', s => s.get(name)).catch(() => null);
const writeSave = (name, value) => saves('readwrite', s => s.put(value, name)).catch(() => {});

// ---------- state ----------

let ctx = null, image = null, count = null, width = 0, height = 0, shown = 0;
let gs = null, loading = null, game = null, battery = null, saveTimer = 0;
let frameMs = 1000 / RATES[1];
let paused = true, steady = false, odd = false, last = 0, due = 0, drawn = true, frames = 0, reported = 0;
let refreshes = 0, since = 0, hz = 0, slowSeconds = 0, loadedAt = 0;
const held = [0, 0];
const audio = { port: null, l: new Float32Array(BATCH), r: new Float32Array(BATCH), n: 0 };

const nextFrame = self.requestAnimationFrame
  ? f => self.requestAnimationFrame(f)
  : f => setTimeout(() => f(performance.now()), frameMs);

// The emulator's functions, without their prefix
const fn = {};
function emulator() {
  if (!loading) {
    loading = importCore().then(m => m.default()).then(m => {
      for (const k of Object.keys(m)) if (k.startsWith(`_${prefix}_`)) fn[k.slice(prefix.length + 2)] = m[k];
      return (gs = m);
    });
    loading.catch(() => { loading = null; });
  }
  return loading;
}

// Copies bytes into the emulator's memory; free the result with fn.free
function copyIn(bytes) {
  const p = fn.alloc(bytes.length);
  gs.HEAPU8.set(bytes, p);
  return p;
}

// Passes on the sound of the frames just run
function takeSound() {
  const n = fn.sample_count();
  const p = fn.samples() >> 1;
  if (!audio.port) return;
  const s = gs.HEAP16;
  for (let i = 0; i < n; i += 2) {
    audio.l[audio.n] = s[p + i] / 32768;
    audio.r[audio.n] = s[p + i + 1] / 32768;
    if (++audio.n === BATCH) {
      const out = { l: audio.l.slice(), r: audio.r.slice() };
      audio.port.postMessage(out, [out.l.buffer, out.r.buffer]);
      audio.n = 0;
    }
  }
}

// Runs one frame; when draw is set, copies its picture for the next refresh
function runFrame(draw) {
  const size = fn.frame(draw ? 1 : 0);
  takeSound();
  if (gameFrameMs) {
    const ms = gameFrameMs(fn);
    if (ms >= 8 && ms <= 50) frameMs = ms;
  }
  if (!draw) return;
  const w = size >>> 16, h = size & 0xffff;
  const looks = aspect ? aspect(fn) : w;
  if (w !== width || h !== height || looks !== shown) {
    if (w !== width || h !== height) {
      width = ctx.canvas.width = w;
      height = ctx.canvas.height = h;
      image = ctx.createImageData(w, h);
    }
    shown = looks;
    if (count) { Atomics.store(count, 3, looks); Atomics.store(count, 4, h); }
  }
  const p = fn.screen();
  image.data.set(gs.HEAPU8.subarray(p, p + w * h * 4));
  drawn = false;
}

// The battery save, when the game has one and it changed since last time
function newBattery() {
  const size = gs && game ? fn.battery_size() : 0;
  if (!size) return null;
  const p = fn.battery();
  const now = gs.HEAPU8.slice(p, p + size);
  if (battery && battery.length === size && now.every((v, i) => v === battery[i])) return null;
  return battery = now;
}

function snapshot() {
  const room = fn.state_size();
  if (!room) return null;
  const p = fn.alloc(room);
  const size = fn.state_save(p, room);
  const state = size ? gs.HEAPU8.slice(p, p + size) : null;
  fn.free(p);
  return state;
}

// Saves run one at a time: each reads the game's record and writes it back,
// so one running alongside another (the battery save every few seconds and
// the snapshot when the game is left) could undo the other's change
let saving = Promise.resolve();
const queue = job => (saving = saving.then(job).catch(() => {}));

// Writes the battery save and the resume snapshot, when asked or when the
// battery save changed. The snapshot holds the cartridge's RAM too, and is
// what the game starts from: an older one would undo a newer battery save if
// the browser died before the next snapshot.
const persist = asked => queue(() => persistNow(asked));
async function persistNow(asked) {
  if (!gs || !game) return;
  const name = game, changed = newBattery();
  if (!changed && !asked) return;
  const record = { ...(await readSave(name)) };
  if (battery) record.battery = battery;
  record.state = snapshot();
  await writeSave(name, record);
}

// Puts the battery save into the cartridge's RAM. Gearsystem finds out that a
// cartridge has a battery when the game first switches its RAM (32 KB) on:
// until then it gives the size as 0, and a reset clears the RAM.
function restoreBattery() {
  const at = battery ? fn.battery() : 0;
  if (at && battery.length === (fn.battery_size() || 0x8000)) gs.HEAPU8.set(battery, at);
}

async function load({ bytes, name }) {
  try {
    await emulator();
  } catch {
    return 'the emulator didn\'t load. Check the connection and try again.';
  }
  game = null;
  const rom = copyIn(bytes);
  const label = new TextEncoder().encode(name + '\0');
  const path = copyIn(label);
  const kind = fn.load(rom, bytes.length, path);
  fn.free(path);
  fn.free(rom);
  if (!kind) return 'the file may be damaged.';
  frameMs = 1000 / RATES[kind];
  game = name;
  const saved = await readSave(game);
  battery = saved?.battery || null;
  restoreBattery();
  if (saved?.state) {
    const p = copyIn(saved.state);
    // An unreadable snapshot (say, from another emulator version) starts over
    if (!fn.state_load(p, saved.state.length)) { fn.reset(); restoreBattery(); }
    fn.free(p);
  }
  held[0] = held[1] = 0;
  audio.n = 0;
  fn.samples();
  width = height = shown = 0;
  runFrame(true);
  paused = false; steady = false; due = 0; last = since = loadedAt = performance.now();
  refreshes = slowSeconds = 0;
  clearInterval(saveTimer);
  saveTimer = setInterval(() => { if (!paused) persist(false); }, 5000);
}

function setButtons(buttons) {
  for (let p = 0; p < 2; p++) {
    const diff = buttons[p] ^ held[p];
    for (let b = 0; b < KEYS.length; b++) {
      if (KEYS[b] && diff & (1 << b)) fn.button(p, KEYS[b], buttons[p] & (1 << b) ? 1 : 0);
    }
    held[p] = buttons[p];
  }
}

// Every screen refresh: run the frames that are due, draw the last one
function tick(t) {
  nextFrame(tick);
  if (!game || paused) { last = since = t; refreshes = 0; return; }
  refreshes++;
  if (t - since >= 1000) {
    hz = Math.round(refreshes * 1000 / (t - since));
    // the first two seconds don't count: starting a game can stall
    slowSeconds = hz < SLOW_HZ && hz > HALF_HZ && t - loadedAt > 2000 ? slowSeconds + 1 : 0;
    if (slowSeconds >= 3) steady = true;
    since = t;
    refreshes = 0;
    if (count) { Atomics.store(count, 1, hz); Atomics.store(count, 2, steady ? 1 : 0); }
  }
  odd = !odd;
  if (steady && odd) return;   // steady mode draws every other refresh
  due += Math.min(t - last, 100);
  last = t;
  // Catch up at most two frames per refresh (four in steady mode); drop the
  // rest when the CPU can't keep up, so the game slows instead of stuttering
  const catchUp = steady ? 4 : 2;
  if (due > frameMs * catchUp) due = frameMs * catchUp;
  while (due >= frameMs) {
    due -= frameMs;
    runFrame(due < frameMs);   // draw only the last one
  }
  if (!drawn) {
    ctx.putImageData(image, 0, 0);
    drawn = true;
    frames++;
    if (count) Atomics.store(count, 0, frames);
  }
  if (!count && t - reported > 250) { reported = t; postMessage({ type: 'frames', n: frames, hz, steady, width: shown, height }); }
}
nextFrame(tick);

onmessage = async ({ data: msg }) => {
  switch (msg.type) {
    case 'canvas':
      ctx = msg.canvas.getContext('2d');
      count = msg.count || null;
      break;
    case 'audio':
      if (audio.port) audio.port.close();
      audio.port = msg.port;
      break;
    case 'load':
      postMessage({ id: msg.id, error: await load(msg) });
      break;
    case 'input':
      if (game) setButtons(msg.buttons);
      break;
    case 'pause':
      paused = msg.on;
      last = performance.now();
      break;
    case 'reset': {
      if (!game) break;
      const name = game;
      newBattery();   // a save the game made in the last few seconds
      fn.reset();
      restoreBattery();
      const kept = battery && { battery };
      queue(() => readSave(name).then(old => (old || kept) && writeSave(name, { ...old, ...kept, state: null })));
      break;
    }
    case 'save':
      await persist(true);
      postMessage({ id: msg.id });
      break;
    case 'quit':
      clearInterval(saveTimer);
      await persist(true);
      game = null;
      paused = true;
      postMessage({ id: msg.id });
      break;
  }
};

}
