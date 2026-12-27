// The car's side of the phone controller. The hub page holds the connection
// to each phone, so it stays up while apps open and close in the hub's frame.
// Each phone's buttons and sticks become a gamepad in the hub (for its own
// controller navigation) and in the open app, through the app's copy of
// apps/_shared/phonepad.js, which this posts them to.
//
// A room is opened the first time someone taps Phone controller, and kept
// (with its code) while the hub is used, so phones can come back after the
// car's page reloads. The car looks for phones' offers on /api/pad only while
// the sheet is open, for a minute after, and for an hour while a phone it knows
// is away (locked, or in another app); once every phone is connected, nothing
// goes through the server. With the code put away only phones that were
// connected before are let in, so nobody gets in by guessing a code.
//
// The car also saves a short summary of each phone's session on /api/pad
// (browser, how the two sides reached each other, round trip times), so a
// test in the car can be read afterwards with tools/pad-reports.mjs.

import { COLORS, api, decode, gathered, iceConfig } from './padwire.js';

const SLOTS = 4;
const HOLD = 8000;             // ms one look for phones waits at the server for one to come
const LOOK_GAP = 1500;         // ms between looks when the server doesn't wait, or fails
const AFTER_SHEET = 60e3;      // ms it keeps looking after the sheet closes
const SOON = 10 * 60e3;        // ms it keeps a close eye out for a phone that went away
const LATER = 60 * 60e3;       // ms it looks for that phone at all
const LATER_GAP = 5000;        // ms between those later looks
const OFFER_LIFE = 25e3;       // ms a phone waits for the answer to its offer (ANSWER_WAIT in pad/link.js, less a little)
const GRACE = 60e3;            // ms a dropped phone keeps its pad (zeroed) before the pad goes
const STALE = 1000;            // ms without a message before a phone's controls count as let go
const QUIET = 3000;            // ms without a message before the car also looks for that phone offering again
const KEEP_ROOM = 10 * 60e3;   // ms between keep-alives for the room while phones are connected
const OFFER_TIME = 12e3;       // ms the "use your phone" note stays over a game
const START = 1 << 0 | 1 << 9; // A and Start: on the sheet, a phone's press of either closes it
const ROOM_KEY = 'hub.padRoom';

// Apps whose controls are a D-pad and a few buttons: the phone shows a D-pad
// for them. Every other app gets the analog stick layout.
const DPAD = new Set(['retro', 'arcade', 'tic80', 'keen1', 'keen4', 'cosmo', 'duke2', 'hocus', 'critter', 'roguerogue', 'sopwith', 'rocks', 'supertux', 'ascii', 'puzzles', 'mahjong', 'solitaire', 'cards', 'chess', 'stockfish', 'pinball', 'bombarena', 'text', 'adventure', 'wagon', 'city', 'openttd', 'fheroes2']);

const $ = id => document.getElementById(id);
const now = () => performance.now();

let opts = null;               // from initPad
let room = null;               // { room, token, from, at }
let relay = false;             // whether the servers for connecting include a relay
let pollTimer = 0, keepTimer = 0, polling = false, pollUntil = 0, sheetOpen = false, openedAt = 0;
let awaySince = 0;             // when a phone last went away, or this page came back into view
let appInfo = { name: null, layout: 'stick', id: null };
const peers = new Map();       // phone id -> peer
const slotOf = new Map();      // phone id -> its slot, for phones that connected and may come back
const removed = new Set();     // phone ids taken off the list here
const waiting = new Map();     // phone id -> { m, at }: offers from phones not let in while the code is put away
let shim = null;               // the hub's own copy of phonepad.js, once loaded
let reportedNoRtc = false;
let toastTimer = 0;
let promoSeen = () => {};
let offerTimer = 0;

// ---------- rooms ----------

function saveRoom() {
  // with who was which player, so a reload doesn't swap two players over
  try { room ? localStorage.setItem(ROOM_KEY, JSON.stringify({ ...room, slots: [...slotOf], at: Date.now() })) : localStorage.removeItem(ROOM_KEY); } catch {}
}
function storedRoom() {
  try {
    const r = JSON.parse(localStorage.getItem(ROOM_KEY));
    if (r && /^\d{6}$/.test(r.room) && r.token && Date.now() - r.at < 110 * 60e3) return r;   // the server keeps it 2 hours
  } catch {}
  return null;
}
function takeRoom({ slots, ...kept }) {
  room = kept;
  for (const [id, slot] of Array.isArray(slots) ? slots : []) if (!slotOf.has(id) && slot >= 0 && slot < SLOTS) slotOf.set(id, slot);
}

// The room this car has, or a new one
async function ensureRoom() {
  // the server takes 500 messages for one code: well before that, a new one
  if (room?.from > 400 && ![...peers.values()].some(p => p.open)) forgetRoom();
  if (room) return room;
  const kept = storedRoom();
  if (kept) {
    try { await api('resume', { room: kept.room, token: kept.token }); takeRoom(kept); saveRoom(); return room; } catch (e) { if (e.status !== 404) throw e; }
  }
  const got = await api('open');
  room = { room: got.room, token: got.token, from: 0 };
  saveRoom();
  return room;
}

function forgetRoom() {
  room = null;
  slotOf.clear();   // a phone's id goes with the code
  waiting.clear();
  saveRoom();
  clearTimeout(pollTimer);
  clearTimeout(keepTimer);
}

// ---------- looking for phones ----------

// A phone that has gone quiet (locked, or off the network) counts too. The
// connection itself takes up to half a minute to be called dead, and the phone
// may be back and offering again well before that.
const here = p => !!p?.open && now() - p.last <= QUIET;
const anyAway = () => [...slotOf.keys()].some(id => !here(peers.get(id)));
const inviting = () => sheetOpen || Date.now() < pollUntil;

// How to look for phones now: how long the server may hold a look open, how
// often it checks meanwhile, and how long to leave between looks. Null: not at all.
function looking() {
  // someone is holding a phone up to the code, or the sheet was left open
  if (inviting()) return { wait: HOLD, every: sheetOpen && Date.now() - openedAt > 5 * 60e3 ? 2000 : 400, gap: 0 };
  if (document.hidden || !anyAway()) return null;
  const away = Date.now() - awaySince;
  return away < SOON ? { wait: HOLD, every: 1000, gap: 0 } : away < LATER ? { wait: 0, every: 0, gap: LATER_GAP } : null;
}

function schedule(least = 0) {
  clearTimeout(pollTimer);
  if (!room) return;
  const how = looking();
  if (how) pollTimer = setTimeout(poll, Math.max(how.gap, least));
  keepRoom();
}

function wentAway() {
  awaySince = Date.now();
  iceConfig();   // fresh, for when it comes back
  schedule();
}

// While phones are connected and nothing is polling, the room is kept alive
// now and then, so a phone that drops later can still find it
function keepRoom() {
  clearTimeout(keepTimer);
  if (!room || !peers.size) return;
  keepTimer = setTimeout(async () => {
    if (!room) return;
    try { await api('resume', { room: room.room, token: room.token }); saveRoom(); } catch (e) { if (e.status === 404) forgetRoom(); }
    keepRoom();
  }, KEEP_ROOM);
}

async function poll() {
  clearTimeout(pollTimer);
  if (!room || polling) return;
  polling = true;
  const r = room, asked = now(), { wait = 0, every = 0 } = looking() || {};
  let found = false;
  try {
    const got = await api('recv', { room: r.room, as: 'car', token: r.token, from: r.from || 0, wait, every }, undefined, wait + 7000);
    if (room !== r) { found = true; return; }   // a new code meanwhile: on to its phones
    r.from = got.next;
    saveRoom();
    // a phone that tried a few times waits only for the answer to its last offer
    const offers = new Map();
    for (const m of got.msgs) if (m?.type === 'offer') offers.set(m.id, m);
    for (const m of offers.values()) take(m);
    found = got.msgs.length > 0;
  } catch (e) {
    if (e.status === 404 && room === r) {
      // the room expired: a sheet that's open shows a new code
      forgetRoom();
      if (sheetOpen) showCode();
      return;
    }
  } finally {
    polling = false;
    schedule(found ? 0 : Math.max(0, LOOK_GAP - (now() - asked)));
  }
}

function take(m) {
  if (removed.has(m.id)) {
    // It was away when it was taken off the list, and comes back by itself:
    // it's told now. When its user scans the code again, that counts as new.
    if (m.back) { api('send', { room: room.room, to: m.id, token: room.token }, { type: 'kick' }).catch(() => {}); return; }
    removed.delete(m.id);
  }
  if (!inviting() && !slotOf.has(m.id)) { waiting.set(m.id, { m, at: Date.now() }); return; }
  waiting.delete(m.id);
  answer(m).catch(e => console.warn('pad: answer failed', e));
}

// ---------- phones ----------

function freeSlot(id) {
  const used = new Set([...peers.values()].filter(p => p.id !== id).map(p => p.slot));
  const had = slotOf.get(id);
  if (had != null && !used.has(had)) return had;
  for (let s = 0; s < SLOTS; s++) if (!used.has(s)) return s;
  return -1;
}

async function answer(m) {
  if (typeof m.id !== 'string' || !/^[\w-]{16,40}$/.test(m.id) || typeof m.sdp !== 'string') return;
  const offerAt = now();
  const ice = await iceConfig();
  if (!room) return;
  relay = !!ice.relay;
  const old = peers.get(m.id);
  if (old) closePeer(old, false);
  const slot = freeSlot(m.id);
  if (slot < 0) { await api('send', { room: room.room, to: m.id, token: room.token }, { type: 'full' }).catch(() => {}); return; }

  const p = {
    id: m.id, slot, name: String(m.name || '').slice(0, 40) || 'Phone', ua: String(m.ua || '').slice(0, 200),
    pc: new RTCPeerConnection({ iceServers: ice.iceServers }), ctl: null, open: false,
    // a phone coming back keeps its pad (let go) while it reconnects
    state: old ? { b: 0, a: [0, 0, 0, 0], lt: 0, rt: 0 } : null, seq: null, last: 0,
    lostAt: old ? (old.open ? now() : old.lostAt) : now(), offerAt, answeredAt: 0, connectedAt: 0, times: null, path: null,
    rtts: [], got: 0, missed: 0, pings: new Map(), pingN: 0, report: `${room.room}-${m.id.slice(0, 8)}-${Date.now().toString(36)}`,
    apps: new Set(appInfo.id ? [appInfo.id] : []), lastRumble: 0, timers: [], hold: 0, wasQuiet: false,
  };
  peers.set(m.id, p);
  ensureShim();

  p.pc.ondatachannel = ({ channel }) => {
    if (channel.label === 'pad') {
      channel.binaryType = 'arraybuffer';
      channel.onmessage = e => onPad(p, e.data);
    } else if (channel.label === 'ctl') {
      p.ctl = channel;
      channel.onopen = () => onOpen(p);
      channel.onmessage = e => onCtl(p, e.data);
      channel.onclose = () => onLost(p);
    }
  };
  p.pc.onconnectionstatechange = () => {
    const s = p.pc.connectionState;
    if (s === 'failed' || s === 'closed') onLost(p, s === 'failed');
    else if (s === 'disconnected') release(p);
  };

  await p.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
  const found = gathered(p.pc, relay);
  await p.pc.setLocalDescription(await p.pc.createAnswer());
  await found;
  if (peers.get(m.id) !== p || !room) return;
  p.answeredAt = now();
  await api('send', { room: room.room, to: m.id, token: room.token }, { type: 'answer', n: m.n, sdp: p.pc.localDescription.sdp });
  // one that never connects is reported and dropped
  p.timers.push(setTimeout(() => { if (!p.connectedAt && peers.get(p.id) === p) { report(p, 'failed'); closePeer(p, true); } }, 30000));
}

function onOpen(p) {
  if (peers.get(p.id) !== p) return;
  const first = !p.connectedAt;
  p.open = true;
  p.connectedAt ||= now();
  p.state = { b: 0, a: [0, 0, 0, 0], lt: 0, rt: 0 };
  p.last = now();
  slotOf.set(p.id, p.slot);
  saveRoom();
  hello(p);
  push();
  render();
  padToast(t('padJoined', { n: p.slot + 1 }), p.slot);
  promoSeen();
  hideOffer();
  p.timers.push(setInterval(() => ping(p), 1000));
  if (first) {
    // not once it has dropped: that stays the last word on this session
    const going = () => { if (p.open) report(p, 'connected'); };
    p.timers.push(setTimeout(going, 3000));
    p.timers.push(setInterval(going, 60000));
  }
  schedule();
}

function hello(p) {
  send(p, { t: 'hello', slot: p.slot, color: COLORS[p.slot], app: appInfo.name, layout: appInfo.layout });
}

function send(p, msg) {
  if (p.ctl?.readyState === 'open') { try { p.ctl.send(JSON.stringify(msg)); } catch {} }
}

function ping(p) {
  if (!p.open) return;
  const id = ++p.pingN;
  p.pings.set(id, now());
  if (p.pings.size > 10) p.pings.delete(p.pings.keys().next().value);
  send(p, { t: 'ping', id });
}

function onCtl(p, text) {
  let m;
  try { m = JSON.parse(text); } catch { return; }
  if (m.t === 'pong' && p.pings.has(m.id)) {
    const rtt = now() - p.pings.get(m.id);
    p.pings.delete(m.id);
    p.rtts.push(rtt);
    if (p.rtts.length > 600) p.rtts.splice(0, 300);
    send(p, { t: 'rtt', ms: Math.round(rtt) });
    // only its number: a list drawn anew every second loses taps on Remove
    if (p.rttBox) p.rttBox.textContent = rttText(p);
  } else if (m.t === 'ping') {
    send(p, { t: 'pong', id: m.id });   // the phone is back in view, and asks if this still works
  } else if (m.t === 'hello') {
    if (m.times && typeof m.times === 'object') p.times = Object.fromEntries(Object.entries(m.times).slice(0, 10).map(([k, v]) => [String(k).slice(0, 10), Math.round(+v) || 0]));
    p.name = String(m.name || p.name).slice(0, 40);
    p.ua = String(m.ua || p.ua).slice(0, 200);
    render();
  } else if (m.t === 'home') {
    opts.onHome();
  } else if (m.t === 'invite') {
    openSheet();   // "Add a player" on a phone: the code, over the game if one is open
  } else if (m.t === 'bye') {
    report(p, 'left');
    slotOf.delete(p.id);   // on purpose, so nobody waits for it
    saveRoom();
    closePeer(p, true);
  }
}

function onPad(p, data) {
  const d = decode(data);
  if (!d || !p.open) return;
  if (p.seq != null) {
    const ahead = (d.seq - p.seq) & 0xffff;
    if (ahead === 0 || ahead > 0x8000) return;   // late: a newer one is already in
    p.missed += ahead - 1;
  }
  p.seq = d.seq;
  p.got++;
  p.last = now();
  p.wasQuiet = false;
  // A or Start on the sheet: this player is ready, so the sheet goes. That
  // press stops here until it's let go, so it isn't also a press in the game.
  if (sheetOpen && d.b & START && !(p.state?.b & START) && !(p.hold & START)) {
    p.hold = d.b;
    closeSheet();
  }
  p.hold &= d.b;
  d.b &= ~p.hold;
  const s = p.state;
  if (s && s.b === d.b && s.lt === d.lt && s.rt === d.rt && s.a.every((v, i) => v === d.a[i])) return;
  p.state = { b: d.b, a: d.a, lt: d.lt, rt: d.rt };
  push();
}

// Controls let go, as when the phone's messages stop: a button held as the
// signal dropped mustn't stay held
function release(p) {
  if (!p.state || (!p.state.b && !p.state.lt && !p.state.rt && p.state.a.every(v => !v))) return;
  p.state = { b: 0, a: [0, 0, 0, 0], lt: 0, rt: 0 };
  push();
}

function onLost(p, failed = false) {
  if (peers.get(p.id) !== p) return;
  if (!p.open) {
    // one that had connected keeps its pad (below), also once the browser calls the old connection dead
    if (failed && !p.connectedAt) { report(p, 'failed'); closePeer(p, true); }
    return;
  }
  p.open = false;
  p.lostAt = now();
  release(p);
  report(p, 'dropped');
  render();
  // the pad stays (let go) for a while, as games don't all like a controller
  // vanishing; a phone that comes back takes it up again
  p.timers.push(setTimeout(() => {
    if (peers.get(p.id) === p && !p.open) { closePeer(p, true); padToast(t('padLeft', { n: p.slot + 1 }), p.slot); }
  }, GRACE));
  wentAway();
}

function closePeer(p, drop) {
  for (const t of p.timers) { clearTimeout(t); clearInterval(t); }
  p.timers = [];
  p.open = false;
  try { p.pc.close(); } catch {}
  if (peers.get(p.id) === p) peers.delete(p.id);
  if (drop) { push(); render(); }
}

function kick(p) {
  send(p, { t: 'kick' });
  if (room) api('send', { room: room.room, to: p.id, token: room.token }, { type: 'kick' }).catch(() => {});
  slotOf.delete(p.id);
  removed.add(p.id);
  saveRoom();
  report(p, 'removed');
  setTimeout(() => closePeer(p, true), 100);
}

// ---------- gamepads for the hub and the app ----------

function pads() {
  const out = new Array(SLOTS).fill(null);
  for (const p of peers.values()) if (p.state && (p.open || now() - p.lostAt < GRACE)) out[p.slot] = p.state;
  return out;
}

function push() {
  const list = pads();
  shim?.apply(list);
  const w = opts.frame()?.contentWindow;
  if (w) { try { w.postMessage({ frunk: 'pad', pads: list }, opts.appsOrigin()); } catch {} }
}

function ensureShim() {
  if (shim || document.getElementById('phonepadShim')) return;
  const s = Object.assign(document.createElement('script'), { id: 'phonepadShim', src: `${opts.appsOrigin()}/_shared/phonepad.js` });
  s.onload = () => {
    shim = window.__frunkPad || null;
    if (shim) shim.onRumble = (slot, p) => rumble(slot, { ms: p.duration, strong: p.strongMagnitude, weak: p.weakMagnitude });
    push();
  };
  document.head.append(s);
}

function rumble(slot, r) {
  const p = [...peers.values()].find(x => x.slot === slot && x.open);
  if (!p || now() - p.lastRumble < 100) return;
  p.lastRumble = now();
  send(p, { t: 'rumble', ms: Math.min(+r.ms || 0, 2000), strong: +r.strong || 0, weak: +r.weak || 0 });
}

// Watchdog: a phone that stopped sending has let go
setInterval(() => {
  for (const p of peers.values()) {
    if (!p.open || now() - p.last <= STALE) continue;
    release(p);
    if (!here(p) && !p.wasQuiet) { p.wasQuiet = true; wentAway(); }
  }
}, 250);

addEventListener('message', e => {
  const w = opts?.frame()?.contentWindow;
  if (!w || e.source !== w || e.origin !== opts.appsOrigin()) return;
  if (e.data?.frunk === 'pad-ready') { if (peers.size) push(); }
  else if (e.data?.frunk === 'pad-rumble') rumble(e.data.slot | 0, e.data);
  // a game was just switched to Controller with none there (_shared/inputswap.js)
  else if (e.data?.frunk === 'pad-offer') showOffer();
  // a game's own "Add phones" button (Bomb Arena)
  else if (e.data?.frunk === 'pad-sheet') openSheet();
});

// ---------- session summaries ----------

const pct = (list, q) => {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))]) : null;
};

async function report(p, outcome) {
  if (!room) return;
  const r = {
    outcome, car: navigator.userAgent.slice(0, 200), phone: p.ua, name: p.name, relayOffered: relay,
    connectMs: p.connectedAt ? Math.round(p.connectedAt - p.offerAt) : null,
    answerMs: p.answeredAt ? Math.round(p.answeredAt - p.offerAt) : null,
    phoneMs: p.times,   // the phone's own steps, and "total": what its user waited
    seconds: p.connectedAt ? Math.round((now() - p.connectedAt) / 1000) : 0,
    rtt: { median: pct(p.rtts, 0.5), p95: pct(p.rtts, 0.95), n: p.rtts.length },
    packets: p.got, missedPct: p.got ? Math.round(1000 * p.missed / (p.got + p.missed)) / 10 : null,
    apps: [...p.apps].slice(0, 30),
  };
  try {
    const stats = await p.pc.getStats();
    let pair = null;
    stats.forEach(s => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId); });
    if (!pair) stats.forEach(s => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
    if (pair) {
      const l = stats.get(pair.localCandidateId), rm = stats.get(pair.remoteCandidateId);
      p.path = { local: l?.candidateType, remote: rm?.candidateType, protocol: l?.protocol, relayProtocol: l?.relayProtocol };
    }
  } catch {}
  if (p.path) r.path = p.path;   // the last one known, as a connection that's gone has none
  api('report', { id: p.report }, r).catch(() => {});
}

// ---------- the sheet ----------

function t(key, vars) { return opts.t(key, vars); }

// A line at the top of the screen for a moment, over the hub or an app; with
// a player's number, in that player's color
export function padToast(text, slot, ms = 2500) {
  const box = $('padToast');
  if (!box) return;
  box.textContent = text;
  box.style.setProperty('--pad-color', COLORS[slot] || COLORS[0]);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, ms);
}

export async function loadQr() {
  if (window.QRCode) return;
  await new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement('script'), { src: `${opts.appsOrigin()}/probe/qrcode.min.js`, onload: resolve, onerror: reject });
    document.head.append(s);
  });
}

async function showCode() {
  const status = $('padStatus');
  $('padCode').textContent = '––– –––';
  $('padQr').replaceChildren();
  if (!('RTCPeerConnection' in window)) {
    status.textContent = t('padNoRtc');
    if (!reportedNoRtc) {
      reportedNoRtc = true;
      api('report', { id: `nortc-${Date.now().toString(36)}` }, { outcome: 'nortc', car: navigator.userAgent.slice(0, 200) }).catch(() => {});
    }
    return;
  }
  status.textContent = t('padGetting');
  try {
    const r = await ensureRoom();
    await loadQr();
    if (!sheetOpen || room !== r) return;
    $('padCode').textContent = `${r.room.slice(0, 3)} ${r.room.slice(3)}`;
    const link = `${location.origin}/pad/#r=${r.room}&l=${encodeURIComponent(opts.lang())}`;
    const a = Object.assign(document.createElement('a'), { href: link, target: '_blank', rel: 'noopener', tabIndex: -1 });
    $('padQr').replaceChildren(a);
    new QRCode(a, { text: link, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M });
    status.textContent = '';
    render();
    // phones that tried while the code was put away
    for (const { m, at } of [...waiting.values()]) if (Date.now() - at < OFFER_LIFE) take(m);
    waiting.clear();
    poll();
  } catch {
    status.textContent = t('padError');
  }
}

const rttText = p => (p.rtts.length ? `${Math.round(p.rtts[p.rtts.length - 1])} ms` : '');

function render() {
  const list = $('padList');
  if (!list) return;
  const live = [...peers.values()].filter(p => p.open || now() - p.lostAt < GRACE).sort((a, b) => a.slot - b.slot);
  const count = live.filter(p => p.open).length;
  const badge = $('padCount');
  badge.hidden = !count;
  badge.textContent = count;
  if (!sheetOpen) return;
  list.replaceChildren(...live.map(p => {
    const li = document.createElement('li');
    li.style.setProperty('--pad-color', COLORS[p.slot]);
    const dot = Object.assign(document.createElement('span'), { className: 'pad-dot' });
    const who = Object.assign(document.createElement('span'), { className: 'pad-who' });
    who.append(Object.assign(document.createElement('b'), { textContent: t('padPlayer', { n: p.slot + 1 }) }), ` ${p.name}`);
    const state = Object.assign(document.createElement('span'), { className: 'pad-rtt', textContent: p.open ? rttText(p) : t('padAway') });
    p.rttBox = p.open ? state : null;
    const rm = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost pad-remove', textContent: t('padRemove') });
    rm.onclick = () => kick(p);
    li.append(dot, who, state, rm);
    return li;
  }));
  $('padEmpty').textContent = t(count ? 'padReady' : 'padEmpty');
  $('padEmpty').hidden = live.length > 0 && !count;
}

function openSheet() {
  if (sheetOpen) return;
  sheetOpen = true;
  openedAt = Date.now();
  iceConfig();   // ready before the first phone asks
  hideOffer();
  $('padSheet').hidden = false;
  $('padClose').focus();
  render();
  showCode();
  // it covers the game: one that knows of this pauses (Bomb Arena)
  const w = opts.frame()?.contentWindow;
  if (w && appInfo.id) { try { w.postMessage({ frunk: 'pad-sheet-open' }, opts.appsOrigin()); } catch {} }
}

function closeSheet() {
  if (!sheetOpen) return;
  sheetOpen = false;
  $('padSheet').hidden = true;
  pollUntil = Date.now() + AFTER_SHEET;
  schedule();
  // opened over a game, the keys go back to the game
  if (appInfo.id) opts.frame()?.focus();
  else $('padBtn').focus({ preventScroll: true });
}

// ---------- "use your phone", over a game ----------

// A game that plays best with a controller, opened with none around: a small
// note offers the phone, so nobody has to leave the game to find the button
// in the hub. It shows by itself the first few times only, or for as long as
// phones are used here, and × stops that for good. Switching a game to
// Controller with none connected always brings it up.
const kept = {
  get(key) { try { return localStorage.getItem('hub.' + key); } catch { return null; } },
  set(key, v) { try { localStorage.setItem('hub.' + key, v); } catch {} },
};
const padsHere = () => [...peers.values()].some(p => p.open) || [...(navigator.getGamepads?.() ?? [])].some(Boolean);

function showOffer() {
  if (sheetOpen || padsHere() || !('RTCPeerConnection' in window)) return;
  $('padOffer').hidden = false;
  clearTimeout(offerTimer);
  offerTimer = setTimeout(hideOffer, OFFER_TIME);
}

function hideOffer() {
  clearTimeout(offerTimer);
  $('padOffer').hidden = true;
}

// hub.js calls this once an app's page is in
export function padAppShown(app) {
  if (app.input !== 'controller' || kept.get('padOfferOff') || padsHere()) return;
  const shows = +kept.get('padOffers') || 0;
  if (shows >= 3 && !kept.get('padUsed')) return;
  kept.set('padOffers', shows + 1);
  showOffer();
}

// ---------- setup, and what hub.js tells it ----------

// o: { appsOrigin(), frame(), lang(), t(key, vars), appName(app), onHome() }
export function initPad(o) {
  if (opts) return;   // the hub's init runs again after a failed catalog load
  opts = o;
  $('padBtn').hidden = false;
  $('padBtn').addEventListener('click', openSheet);
  // the banner for the new feature, until a phone has connected here once or it's closed
  const seen = () => { try { return localStorage.getItem('hub.padSeen') === '1'; } catch { return true; } };
  const hidePromo = () => { $('padPromo').hidden = true; try { localStorage.setItem('hub.padSeen', '1'); } catch {} };
  $('padPromo').hidden = seen() || !('RTCPeerConnection' in window);
  $('padPromoGo').addEventListener('click', openSheet);
  $('padPromoHide').addEventListener('click', hidePromo);
  promoSeen = () => { hidePromo(); kept.set('padUsed', '1'); };
  $('padOfferGo').addEventListener('click', openSheet);
  $('padOfferHide').addEventListener('click', () => { hideOffer(); kept.set('padOfferOff', '1'); opts.frame()?.focus(); });   // the game gets the keys back
  addEventListener('gamepadconnected', hideOffer);
  $('padClose').addEventListener('click', closeSheet);
  $('padSheet').addEventListener('click', e => { if (e.target === $('padSheet')) closeSheet(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheetOpen) closeSheet(); });
  // After a reload, phones that were connected offer again: look for them a while
  const last = storedRoom();
  if (last && 'RTCPeerConnection' in window) {
    takeRoom(last);
    if (slotOf.size) wentAway();
  }
  // back from another app, or the car woke: phones may be too
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !anyAway()) return;
    awaySince = Date.now();
    schedule();
  });
}

// The open app changed (null: back on the hub). Phones are told, so they can
// show its name and the layout it suits.
export function padApp(app) {
  hideOffer();
  appInfo = { id: app?.id ?? null, name: app ? opts.appName(app) : null, layout: app && DPAD.has(app.id) ? 'dpad' : 'stick' };
  for (const p of peers.values()) {
    if (app) p.apps.add(app.id);
    hello(p);
  }
  // the new frame starts with no phones; phonepad.js asks for them once it loads
}

export function padSheetOpen() { return sheetOpen; }
