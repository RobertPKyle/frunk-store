// The phone's side of the phone controller: joins the car's room with its
// 6-digit code, connects to the car over WebRTC, and sends the controls' state
// to it. pad.js draws the controls and calls send() on each change.
//
// The phone makes the offer and the car answers, through /api/pad. After that
// nothing goes through a server, unless the two can only reach each other
// through a TURN relay. If the connection drops (a weak signal, the car's
// page reloaded), the phone offers again, waiting longer each time, for up to
// 10 minutes. Only while its page is in view, though: a phone locked or in
// another app loses the connection sooner or later, and nobody is playing on it.
// The moment the page is back, it checks the connection and makes a new one if
// it's dead.
//
// Two data channels: "pad" for the controls, which neither resends nor keeps
// order (a late state is worse than a lost one), and "ctl", ordinary JSON
// messages both ways:
//   car -> phone: hello { slot, color, app, layout }, ping { id }, rtt { ms }, rumble { ms, strong, weak }, pong { id }, kick
//   phone -> car: hello { name, ua, times }, ping { id }, pong { id }, home, invite, bye

import { api, encode, gathered, iceConfig, rid } from '../padwire.js';

const BACKOFF = [300, 1000, 2000, 3000, 5000];
const GIVE_UP = 10 * 60e3;     // ms of failed tries before it stops
const ANSWER_WAIT = 30000;     // ms for the car to answer one offer
const HOLD = 8000;             // ms one look for the answer may wait at the server
const POLL = 700;              // ms between looks when the server doesn't wait
const OPEN_WAIT = 15000;       // ms from the answer to a working connection
const HOT = 50;                // ms between sends while the controls move
const IDLE = 250;              // ms between sends while they're still
const SETTLE = 500;            // ms after a change that it keeps sending fast, so a lost release can't stick
const RESUME = 2000;           // ms for the car to reply once the phone is back from its lock screen
const GLANCE = 3000;           // ms away that leave a try in progress alone

export function deviceName() {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  const m = ua.match(/Android [\d.]+; ([^;)]+?)(?: Build|\))/);
  if (m && !/^(K|wv)$/.test(m[1].trim())) return m[1].trim().slice(0, 40);
  return /Android/.test(ua) ? 'Android phone' : 'Phone';
}

// The same phone keeps its id for as long as the car keeps its code, so it
// gets its player number back, also when the code is scanned again: that opens
// a new tab, which would otherwise be a second player beside the first.
function phoneId(code) {
  try {
    const kept = JSON.parse(localStorage.getItem('pad.id'));
    if (kept?.room === code && /^[\w-]{16,40}$/.test(kept.id)) return kept.id;
  } catch {}
  const id = rid(18);
  try { localStorage.setItem('pad.id', JSON.stringify({ room: code, id })); } catch {}
  return id;
}

export function connectPad(code, cb = {}) {
  const status = (s, info = {}) => { try { cb.onStatus?.(s, info); } catch (e) { console.error(e); } };
  const link = { send() {}, home() {}, invite() {}, close() {} };
  if (!('RTCPeerConnection' in window)) { setTimeout(() => status('failed', { reason: 'nortc' })); return link; }

  const id = phoneId(code);
  // The tab that connected last is this phone's controller. An older one, which
  // the car has just let go of, stops rather than taking it back in turns.
  const tab = rid(8);
  try { localStorage.setItem('pad.tab', tab); } catch {}
  const replaced = () => { try { return (localStorage.getItem('pad.tab') || tab) !== tab; } catch { return false; } };

  let pc = null, padCh = null, ctl = null, from = 0, alive = true, connected = false, ever = false;
  let tries = 0, failingSince = 0, retryTimer = 0, gen = 0;
  let wantedAt = performance.now(), hiddenAt = 0, parked = false, probe = 0, replied = 0;
  let state = { buttons: 0, axes: [0, 0, 0, 0], lt: 0, rt: 0 }, seq = 0, lastSent = 0, hotUntil = 0;
  const watching = new AbortController();

  const wait = ms => new Promise(r => setTimeout(r, ms));

  function teardown() {
    connected = false;
    gen++;
    try { pc?.close(); } catch {}
    pc = padCh = ctl = null;
  }

  // Over for good: the page shows why, and starts a new link if asked to
  function finish(s, reason) {
    alive = false;
    clearTimeout(retryTimer);
    clearInterval(ticker);
    watching.abort();
    teardown();
    status(s, { reason });
  }

  function retry() {
    if (!alive) return;
    if (connected) wantedAt = performance.now();
    teardown();
    if (replaced()) { finish('closed', 'moved'); return; }
    failingSince ||= Date.now();
    if (Date.now() - failingSince > GIVE_UP) { finish('failed', 'network'); return; }
    status(ever ? 'reconnecting' : 'joining');
    clearTimeout(retryTimer);
    if (document.visibilityState === 'hidden') { parked = true; return; }   // back() goes on from here
    retryTimer = setTimeout(attempt, BACKOFF[Math.min(tries++, BACKOFF.length - 1)]);
  }

  async function attempt() {
    if (!alive) return;
    clearTimeout(retryTimer);
    parked = false;
    teardown();
    const mine = gen;
    status(ever ? 'reconnecting' : 'joining');
    // how long each step took, for the car's session summary
    const from0 = performance.now(), times = { try: tries + 1 };
    const mark = step => { times[step] = Math.round(performance.now() - from0); };
    const ice = await iceConfig();
    if (mine !== gen || !alive) return;
    mark('ice');

    const peer = pc = new RTCPeerConnection({ iceServers: ice.iceServers });
    padCh = peer.createDataChannel('pad', { ordered: false, maxRetransmits: 0 });
    padCh.binaryType = 'arraybuffer';
    ctl = peer.createDataChannel('ctl');
    const ch = ctl;
    ch.onopen = () => {
      if (mine !== gen) return;
      mark('open');
      times.total = Math.round(performance.now() - wantedAt);
      connected = ever = true;
      tries = 0;
      failingSince = 0;
      status('connected');
      ch.send(JSON.stringify({ t: 'hello', name: deviceName(), ua: navigator.userAgent.slice(0, 200), times }));
      push(true);
    };
    ch.onclose = () => { if (mine === gen && alive) retry(); };
    ch.onmessage = e => { if (mine === gen) onCtl(e.data); };
    let dropTimer = 0;
    peer.onconnectionstatechange = () => {
      if (mine !== gen) return;
      const s = peer.connectionState;
      clearTimeout(dropTimer);
      if (s === 'failed' || s === 'closed') retry();
      // "disconnected" can come back on its own within a few seconds
      else if (s === 'disconnected') dropTimer = setTimeout(() => { if (mine === gen && peer.connectionState !== 'connected') retry(); }, 4000);
    };

    const n = rid(8);
    try {
      const found = gathered(peer, ice.relay);
      await peer.setLocalDescription(await peer.createOffer());
      await found;
      if (mine !== gen) return;
      mark('gather');
      // "back": this phone was connected and is coming back by itself
      const sent = await api('send', { room: code, to: 'car' }, { type: 'offer', id, n, back: ever, sdp: peer.localDescription.sdp, name: deviceName(), ua: navigator.userAgent.slice(0, 200) }, 8000);
      if (mine !== gen) return;
      mark('send');
      // What is in this phone's list by now is about earlier tries. Read again,
      // an old "removed" or "full" would turn the phone away each time.
      from = sent.next ?? from;
    } catch (e) {
      if (mine !== gen) return;
      if (e.status === 404) { finish('failed', 'expired'); return; }
      retry();
      return;
    }

    // wait for the car's answer to this offer
    const end = Date.now() + ANSWER_WAIT;
    while (mine === gen && alive && Date.now() < end) {
      const asked = performance.now();
      let got = null;
      try { got = await api('recv', { room: code, as: id, from, wait: HOLD }, undefined, HOLD + 6000); } catch {}
      if (mine !== gen || !alive) return;
      if (!got?.msgs.length) {
        if (performance.now() - asked < POLL) await wait(POLL);
        continue;
      }
      from = got.next;
      for (const m of got.msgs) {
        if (m.type === 'full') { finish('failed', 'full'); return; }
        if (m.type === 'kick') { finish('closed', 'kicked'); return; }
        if (m.type === 'answer' && m.n === n && typeof m.sdp === 'string') {
          mark('answer');
          try { await peer.setRemoteDescription({ type: 'answer', sdp: m.sdp }); } catch { retry(); return; }
          // the channels opening (or the connection failing) takes it from
          // here; one that hangs halfway counts as failed
          setTimeout(() => { if (mine === gen && alive && !connected) retry(); }, OPEN_WAIT);
          return;
        }
      }
    }
    if (mine === gen && alive) retry();
  }

  function onCtl(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'ping') ctl?.send(JSON.stringify({ t: 'pong', id: m.id }));
    else if (m.t === 'pong') replied = Math.max(replied, +m.id || 0);
    else if (m.t === 'hello') cb.onHello?.({ slot: m.slot | 0, color: String(m.color || ''), app: m.app ?? null, layout: m.layout === 'dpad' ? 'dpad' : 'stick' });
    else if (m.t === 'rtt') cb.onRtt?.(Math.round(+m.ms));
    else if (m.t === 'rumble') cb.onRumble?.({ ms: Math.min(+m.ms || 0, 2000), strong: +m.strong || 0, weak: +m.weak || 0 });
    else if (m.t === 'kick') finish('closed', 'kicked');
  }

  // ---------- the controls ----------

  const still = () => !state.buttons && !state.lt && !state.rt && state.axes.every(v => Math.abs(v) < 0.01);

  function push(force) {
    if (!connected || padCh?.readyState !== 'open') return;
    const now = performance.now();
    const fast = now < hotUntil || !still();
    if (!force && now - lastSent < (fast ? HOT : IDLE) - 5) return;
    if (padCh.bufferedAmount > 1024) return;   // the link is backed up: skip, the next one carries the same state
    padCh.send(encode(seq++, state));
    lastSent = now;
  }
  const ticker = setInterval(() => push(false), HOT);

  link.send = s => {
    const next = {
      buttons: s.buttons >>> 0,
      axes: [0, 1, 2, 3].map(i => +s.axes?.[i] || 0),
      lt: +s.lt || 0, rt: +s.rt || 0,
    };
    if (next.buttons === state.buttons && next.lt === state.lt && next.rt === state.rt && next.axes.every((v, i) => v === state.axes[i])) return;
    state = next;
    hotUntil = performance.now() + SETTLE;
    push(true);
  };
  link.home = () => { try { ctl?.send(JSON.stringify({ t: 'home' })); } catch {} };
  link.invite = () => { try { ctl?.send(JSON.stringify({ t: 'invite' })); } catch {} };
  link.close = () => {
    if (!alive) return;
    alive = false;
    clearTimeout(retryTimer);
    clearInterval(ticker);
    watching.abort();
    try { ctl?.send(JSON.stringify({ t: 'bye' })); } catch {}
    const old = pc;
    pc = padCh = ctl = null;
    connected = false;
    gen++;
    setTimeout(() => { try { old?.close(); } catch {} }, 200);
    status('closed', { reason: 'left' });
  };

  // ---------- away and back ----------

  function again() {
    tries = 0;
    failingSince = 0;
    if (replaced()) retry(); else attempt();
  }

  // The connection can look fine and be dead, and the browser takes some ten
  // seconds to say so. So the car is asked, and has to reply. Hearing anything
  // at all isn't enough: messages from before the phone slept can still be waiting.
  function test() {
    const mine = gen, id = ++probe;
    try { ctl.send(JSON.stringify({ t: 'ping', id })); } catch { again(); return; }
    setTimeout(() => {
      if (mine !== gen || !alive || replied >= id || document.visibilityState === 'hidden') return;
      wantedAt = performance.now() - RESUME;
      again();
    }, RESUME);
  }

  function back() {
    if (!alive) return;
    if (document.visibilityState === 'hidden') { hiddenAt ||= Date.now(); return; }
    const away = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = 0;
    failingSince = 0;   // time away isn't time spent trying
    if (connected) test();
    else if (parked || away > GLANCE) { wantedAt = performance.now(); again(); }
  }
  const { signal } = watching;
  document.addEventListener('visibilitychange', back, { signal });
  addEventListener('pageshow', e => { if (e.persisted) back(); }, { signal });
  // on another network: what the old one gave no longer works
  addEventListener('online', () => {
    if (!alive || document.visibilityState === 'hidden') return;
    if (connected) test(); else again();
  }, { signal });

  attempt();
  return link;
}
