// What the car (padlink.js) and the phone (pad/link.js) share: the
// signalling calls, and the 18-byte message a phone sends for each change of
// its buttons and sticks.

// The signalling function lives with the apps. The dev server serves them on
// the port after the hub's, as hub.js works out.
export const APPS = location.hostname === 'localhost'
  ? `http://127.0.0.1:${Number(location.port) + 1}`
  : 'https://frunk-apps.vercel.app';

// One call to /api/pad; throws with the server's message and status. Bodies go
// as text/plain, so the call needs no CORS preflight.
export async function api(op, params = {}, body, timeout = 15000) {
  const q = new URLSearchParams({ op, ...params });
  const init = body === undefined
    ? { method: op === 'recv' || op === 'ice' ? 'GET' : 'POST' }
    : { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) };
  let res;
  try {
    res = await fetch(`${APPS}/api/pad?${q}`, { ...init, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout?.(timeout) });
  } catch (e) {
    throw Object.assign(new Error('network'), { status: 0 });
  }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(out.error || `HTTP ${res.status}`), { status: res.status });
  return out;
}

// The servers that help the two sides find each other. The relay's password
// in them lasts 12 hours, so a page left open for days asks again. When it
// can't ask, it goes on without a relay, and asks again the next time.
const FALLBACK = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }], relay: false };
const ICE_FRESH = 3600e3;
let ice = null, iceAt = 0, iceAsked = null;
export function iceConfig() {
  if (ice && Date.now() - iceAt < ICE_FRESH) return Promise.resolve(ice);
  return iceAsked ||= api('ice', {}, undefined, 6000)
    .then(got => { ice = got; iceAt = Date.now(); return got; }, () => FALLBACK)
    .finally(() => { iceAsked = null; });
}

// Offers and answers go over the signalling lists whole, not candidate by
// candidate, so gathering has to come first. Call this before
// setLocalDescription, and wait for it after. All of gathering can take many
// seconds, as one address that never answers holds it up. So it's over once
// there's an address of each kind that works between networks (this side as
// the internet sees it, and the relay), plus a moment for its twin on IPv6.
export function gathered(pc, relay, ms = 2500) {
  return new Promise(resolve => {
    let seen = false, relayed = false, soon = 0, due = Infinity;
    const late = setTimeout(done, ms);
    function done() {
      clearTimeout(late);
      clearTimeout(soon);
      pc.removeEventListener('icecandidate', found);
      pc.removeEventListener('icegatheringstatechange', state);
      resolve();
    }
    function state() { if (pc.iceGatheringState === 'complete') done(); }
    function found(e) {
      const type = e.candidate?.candidate?.match(/ typ (\w+)/)?.[1];
      seen ||= type === 'srflx';
      relayed ||= type === 'relay';
      if (!(relay ? relayed : seen)) return;
      const left = seen ? 150 : 500;
      if (performance.now() + left >= due) return;
      due = performance.now() + left;
      clearTimeout(soon);
      soon = setTimeout(done, left);
    }
    pc.addEventListener('icecandidate', found);
    pc.addEventListener('icegatheringstatechange', state);
  });
}

export const rid = (n = 18) => {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), b => abc[b & 63]).join('');
};

// One color per player, the same on the car and the phone
export const COLORS = ['#ffb547', '#4cc2ff', '#ff6b8b', '#6ee7a8'];

// The pad message. Little-endian:
//   0 u8 kind (1)   1 u8 unused   2 u16 sequence number
//   4 u32 buttons, bit i = standard gamepad button i
//   8 i16 x4 sticks: left x, left y, right x, right y (-32767..32767, y down)
//  16 u8 left trigger   17 u8 right trigger
// It goes over a channel that neither resends nor keeps order, so a late one
// is told apart by its sequence number, and the phone sends its whole state
// each time rather than changes.
export const PAD_BYTES = 18;

export function encode(seq, s) {
  const v = new DataView(new ArrayBuffer(PAD_BYTES));
  v.setUint8(0, 1);
  v.setUint16(2, seq & 0xffff, true);
  v.setUint32(4, s.buttons >>> 0, true);
  for (let i = 0; i < 4; i++) v.setInt16(8 + i * 2, Math.round(Math.max(-1, Math.min(1, +s.axes?.[i] || 0)) * 32767), true);
  v.setUint8(16, Math.round(Math.max(0, Math.min(1, +s.lt || 0)) * 255));
  v.setUint8(17, Math.round(Math.max(0, Math.min(1, +s.rt || 0)) * 255));
  return v.buffer;
}

export function decode(buf) {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < PAD_BYTES) return null;
  const v = new DataView(buf);
  if (v.getUint8(0) !== 1) return null;
  const a = [0, 1, 2, 3].map(i => v.getInt16(8 + i * 2, true) / 32767);
  return { seq: v.getUint16(2, true), b: v.getUint32(4, true) & 0x1ffff, a, lt: v.getUint8(16) / 255, rt: v.getUint8(17) / 255 };
}
