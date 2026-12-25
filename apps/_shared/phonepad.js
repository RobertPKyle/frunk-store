// Phone controllers, seen by a page as ordinary gamepads.
//
// The hub (frunk.store) holds the connection to each phone and posts the
// phones' buttons and sticks into the app's frame. This script turns them
// into gamepads: navigator.getGamepads() lists one per phone, next to any real
// controller, with the standard layout, and "gamepadconnected" and
// "gamepaddisconnected" fire as they come and go. Games read them as they
// read a real controller, so nothing in a game needs to change.
//
// It also sorts out the car's two listings of one controller, and tells games
// where a controller's letters A and B are: window.__frunkPad.swapped(pad).
//
// Load it as a plain script before the game's own scripts, as some engines
// keep navigator.getGamepads from the moment they load. The hub loads it too,
// for its own controller navigation. A page with frames passes the phones on
// to them, so a game in a frame of its own page gets them as well.
//
// Message from the hub (or from the page that holds this frame):
//   { frunk: 'pad', pads: [ state | null, … ] }, one entry per phone (slot)
//   state = { b: buttons bitmask (bit i = standard button i), a: [lx, ly, rx, ry], lt, rt }
// Messages to the hub: { frunk: 'pad-ready' } when this page can take phones,
// and { frunk: 'pad-rumble', slot, ms, strong, weak } when a game asks to rumble.

(() => {
  if (window.__frunkPad) return;
  const SLOTS = 4, BUTTONS = 17;
  const HUB = /^(https:\/\/(www\.)?frunk\.store|https:\/\/frunk-store[\w-]*\.vercel\.app|http:\/\/localhost(:\d+)?)$/;
  const real = navigator.getGamepads ? navigator.getGamepads.bind(navigator) : () => [];
  const slots = new Array(SLOTS).fill(null);   // { index, key, state, shown, pad }
  const top = window.parent === window;

  // The car lists a controller twice: the device itself, and a copy in the
  // standard layout, called "Tesla Virtual Gamepad" whatever it was made from.
  // The devices and their copies come in the same order.
  const COPY = /^tesla virtual/i, PHONE = /\(frunk\.store\)/;

  // When Chrome knows the device too (an Xbox controller, say), both have the
  // standard layout, and a game would take one controller for two players or
  // count its sticks twice: such a device is left out. One with a layout of its
  // own stays, as some D-pads only show up there; games tell it by its layout.
  function controllers() {
    const pads = [...real()];
    let copies = pads.filter(p => p && COPY.test(p.id)).length;
    return copies ? pads.map(p => (p && !COPY.test(p.id) && copies-- > 0 && p.mapping === 'standard' ? null : p)) : pads;
  }

  // Is the letter A on this pad's button 1 (the right face button), and B on
  // button 0? The standard layout goes by place, so that depends on the
  // controller: phones, Xbox and PlayStation (its cross) have A at the bottom,
  // Nintendo and most of 8BitDo's on the right. The copy doesn't say what it
  // was made from, but the device's name does. An unknown device with a layout
  // of its own counts as Nintendo's.
  // (window.fakePads stands in for real pads in the end-to-end check.)
  const RIGHT = /8bitdo(?!.*(xbox|ultimate (2?c\b|2 wireless)))|nintendo|057e|pro controller|joy-?con/i;
  const BOTTOM = /xbox|x-box|microsoft|045e|playstation|dual ?(shock|sense)|sony|054c|wireless controller|logitech|046d|stadia|18d1|steam|28de/i;
  function swapped(pad) {
    if (!COPY.test(pad.id)) return false;
    const pads = [...(window.fakePads || real())].filter(p => p && !PHONE.test(p.id));
    const nth = pads.filter(p => COPY.test(p.id)).findIndex(p => p.index === pad.index);
    const device = pads.filter(p => !COPY.test(p.id))[nth];
    if (!device || RIGHT.test(device.id)) return true;
    return !BOTTOM.test(device.id) && device.mapping !== 'standard';
  }

  // A Gamepad's own prototype, so `pad instanceof Gamepad` holds; its getters
  // are shadowed by the object's own values
  const proto = typeof Gamepad === 'function' ? Gamepad.prototype : Object.prototype;
  const buttonProto = typeof GamepadButton === 'function' ? GamepadButton.prototype : Object.prototype;
  const own = (p, props) => {
    const o = Object.create(p);
    for (const k in props) Object.defineProperty(o, k, { value: props[k], enumerable: true });
    return o;
  };

  // The lowest index no real controller and no other phone uses
  function freeIndex(skip) {
    const pads = [...real()];
    for (let i = 0; ; i++) {
      if (pads[i]) continue;
      if (slots.some((s, n) => s && n !== skip && s.index === i)) continue;
      return i;
    }
  }

  function rumbler(slot) {
    const play = (type, p = {}) => {
      if (!top) {
        try { window.parent.postMessage({ frunk: 'pad-rumble', slot, ms: Math.min(+p.duration || 0, 5000), strong: +p.strongMagnitude || 0, weak: +p.weakMagnitude || 0 }, '*'); } catch {}
      } else window.__frunkPad.onRumble?.(slot, p);
      return Promise.resolve('complete');
    };
    return { type: 'dual-rumble', effects: ['dual-rumble'], playEffect: play, reset: () => Promise.resolve('complete') };
  }

  function snapshot(slot, index, s) {
    const buttons = [];
    for (let i = 0; i < BUTTONS; i++) {
      const on = !!(s.b & (1 << i));
      const value = i === 6 ? Math.max(s.lt || 0, on ? 1 : 0) : i === 7 ? Math.max(s.rt || 0, on ? 1 : 0) : on ? 1 : 0;
      buttons.push(own(buttonProto, { pressed: on || value > 0.5, touched: on || value > 0, value }));
    }
    const axes = [0, 1, 2, 3].map(i => Math.max(-1, Math.min(1, +s.a?.[i] || 0)));
    return own(proto, {
      // SDL's web port makes a pad's ID from the first 11 characters of its
      // name, and takes an x, w, h, m, r or v as the 11th for a mark of one of
      // its desktop drivers, whose button layout it then uses: with "Phone
      // controller" the D-pad, Start and Select did nothing in its games
      id: `Phone gamepad ${slot + 1} (frunk.store) (STANDARD GAMEPAD)`,
      index, connected: true, mapping: 'standard',
      // engines skip a pad whose timestamp hasn't moved, so it moves with each change
      timestamp: performance.now(),
      axes: Object.freeze(axes), buttons: Object.freeze(buttons),
      vibrationActuator: rumbler(slot), hapticActuators: [],
    });
  }

  function fire(type, pad) {
    const e = new Event(type);
    Object.defineProperty(e, 'gamepad', { value: pad });
    window.dispatchEvent(e);
  }

  // Apply the phones' latest states; a null entry is a phone that left.
  // As Chrome does with a real controller, a phone shows up in a page only
  // once it's pressed there: games and the store's own screens listen for
  // "gamepadconnected" when they're ready, and a phone that was already
  // connected when the page loaded must not have fired it before they listen.
  const active = s => s.b || s.lt > 0.5 || s.rt > 0.5 || [0, 1, 2, 3].some(i => Math.abs(+s.a?.[i] || 0) > 0.5);
  function apply(pads) {
    if (!Array.isArray(pads)) return;
    for (let n = 0; n < SLOTS; n++) {
      const s = pads[n], cur = slots[n];
      if (!s || typeof s !== 'object') {
        if (cur) { slots[n] = null; if (cur.shown) fire('gamepaddisconnected', own(proto, { ...cur.pad, connected: false })); }
        continue;
      }
      const key = `${s.b}|${s.a}|${s.lt}|${s.rt}`;
      if (cur && cur.key === key) continue;
      const state = { b: s.b | 0, a: [0, 1, 2, 3].map(i => +s.a?.[i] || 0), lt: +s.lt || 0, rt: +s.rt || 0 };
      const shown = !!(cur?.shown || active(state));
      const index = cur?.shown ? cur.index : shown ? freeIndex(n) : -1;
      slots[n] = { index, key, state, shown, pad: shown ? snapshot(n, index, state) : null };
      if (shown && !cur?.shown) fire('gamepadconnected', slots[n].pad);
    }
    forward();
  }

  // A real controller that turns up at a phone's index moves the phone along
  addEventListener('gamepadconnected', e => {
    if (!e.isTrusted) return;
    const n = slots.findIndex(s => s?.shown && s.index === e.gamepad?.index);
    if (n < 0) return;
    const old = slots[n];
    fire('gamepaddisconnected', own(proto, { ...old.pad, connected: false }));
    const index = freeIndex(n);
    const state = { b: 0, a: [0, 0, 0, 0], lt: 0, rt: 0 };
    slots[n] = { index, key: '', state, shown: true, pad: snapshot(n, index, state) };
    fire('gamepadconnected', slots[n].pad);
  });

  function getGamepads() {
    const out = controllers();
    for (const s of slots) {
      if (!s?.shown) continue;
      while (out.length <= s.index) out.push(null);
      out[s.index] = s.pad;
    }
    while (out.length < 4) out.push(null);
    return out;
  }
  try {
    Object.defineProperty(navigator, 'getGamepads', { value: getGamepads, configurable: true, writable: true });
  } catch {}

  // ---------- passing phones on to this page's frames ----------
  let last = null;   // the latest message, for a frame that loads later
  function forward(to) {
    const msg = { frunk: 'pad', pads: slots.map(s => (s ? s.state : null)) };
    last = msg;
    const frames = to ? [to] : [...document.querySelectorAll('iframe')].map(f => f.contentWindow).filter(Boolean);
    for (const w of frames) { try { w.postMessage(msg, location.origin); } catch {} }
  }

  addEventListener('message', e => {
    const d = e.data;
    if (!d || typeof d.frunk !== 'string') return;
    if (d.frunk === 'pad' && e.source === window.parent && !top && (HUB.test(e.origin) || e.origin === location.origin)) apply(d.pads);
    // from one of this page's own frames
    else if (d.frunk === 'pad-ready' && e.origin === location.origin && e.source !== window) { if (last) forward(e.source); }
    else if (d.frunk === 'pad-rumble' && e.origin === location.origin && !top && e.source !== window) {
      try { window.parent.postMessage(d, '*'); } catch {}
    }
  });

  window.__frunkPad = { apply, onRumble: null, swapped };
  if (!top) { try { window.parent.postMessage({ frunk: 'pad-ready' }, '*'); } catch {} }
})();
