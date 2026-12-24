// Signalling for the phone controller. The car (the hub page on frunk.store)
// opens a room and shows its 6-digit code as a QR code. Each phone that joins
// sends a WebRTC offer to the car, the car answers, and from then on the
// phone's buttons go straight to the car over a data channel; this function
// only passes the offer and answer along. Messages wait in short Redis lists
// until the other side reads them.
//
//   POST ?op=open                               car: new room -> { room, token, ttl }
//   POST ?op=resume&room=…&token=…              car: keep a room it had -> { ttl }, 404 once gone
//   POST ?op=send&room=…&to=car         (JSON)  phone: one message to the car -> { n, next }, next being where
//                                               its own list ends, so it reads only what comes after
//   POST ?op=send&room=…&to=ID&token=…  (JSON)  car: one message to phone ID -> { n }
//   GET  ?op=recv&room=…&as=car&token=…&from=N  car: messages from N on -> { msgs, next }
//   GET  ?op=recv&room=…&as=ID&from=N           phone ID: the same
//        &wait=MS&every=MS                      either: with nothing there yet, hold the call open up to
//                                               MS and look again every MS, so a message arrives at once
//   GET  ?op=ice                                STUN and TURN servers for both sides
//   POST ?op=report&id=…                (JSON)  car: save or update a summary of one phone's session
//
// Both pages run on the hub's origin and call here across origins. Bodies go
// as text/plain, so the browser sends them without asking first (no preflight).
// A phone's ID is a random string it makes; only that phone and the car know
// it, so it also keeps other phones out of its list. The summaries are only
// read with tools/pad-reports.mjs, straight from Redis.

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { fail, hash, json, limited, redis } from './_lib.js';

export const maxDuration = 30;

const TTL = 2 * 3600;              // seconds a room lives after the car last used it
const MAX_WAIT = 10e3;             // ms a read may be held open
const MAX_MSG = 16 * 1024;         // one offer or answer, with room to spare
const MAX_MSGS = 500;              // per list: phones that drop and come back add more
const REPORT_TTL = 60 * 24 * 3600; // session summaries are kept 60 days
const ROOM = /^\d{6}$/;
const PHONE = /^[A-Za-z0-9_-]{16,40}$/;
const ID = /^[A-Za-z0-9_-]{8,40}$/;

// The hub's own origins: production, its Vercel name and previews, and the
// local dev server.
const ORIGIN = /^(https:\/\/(www\.)?frunk\.store|https:\/\/frunk-store[\w-]*\.vercel\.app|http:\/\/localhost(:\d+)?)$/;

const roomKey = room => `pad:room:${room}`;
const listKey = (room, who) => `pad:msg:${room}:${who}`;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// whether a token is the one its room was opened with (the room keeps its hash)
function fits(stored, token) {
  if (!stored || !token) return false;
  const a = Buffer.from(stored), b = Buffer.from(hash(token));
  return a.length === b.length && timingSafeEqual(a, b);
}

async function carAllowed(room, token) {
  if (!ROOM.test(room) || !token) return false;
  const [stored] = await redis(['GET', roomKey(room)]);
  return fits(stored, token);
}

async function open(request) {
  if (await limited('pad-open', request, 60, 3600)) return fail(429, 'Too many codes this hour.');
  const token = randomBytes(24).toString('base64url');
  for (let i = 0; i < 6; i++) {
    const room = String(randomInt(0, 1e6)).padStart(6, '0');
    // NX: two cars that draw the same code at once can't both get it
    const [ok] = await redis(['SET', roomKey(room), hash(token), 'EX', TTL, 'NX']);
    if (ok === 'OK') return json({ room, token, ttl: TTL });
  }
  return fail(503, 'No free code right now. Try again.');
}

async function resume(room, token) {
  if (!(await carAllowed(room, token))) return fail(404, 'That code has expired.');
  await redis(['EXPIRE', roomKey(room), TTL]);
  return json({ ttl: TTL });
}

async function send(request, room, to, token) {
  if (!ROOM.test(room)) return fail(400, 'Bad code.');
  const toCar = to === 'car';
  if (!toCar && !PHONE.test(to)) return fail(400, 'Bad phone.');
  if (toCar) {
    if (await limited('pad-send', request, 120, 60)) return fail(429, 'Too many tries. Wait a minute.');
    const [alive] = await redis(['EXISTS', roomKey(room)]);
    if (!alive) return fail(404, 'No car with that code. Check the code on the car screen.');
  } else if (!(await carAllowed(room, token))) {
    return fail(403, 'Not this room\'s car.');
  }
  const body = await request.text();
  if (body.length > MAX_MSG) return fail(413, 'Message too big.');
  let msg;
  try { msg = JSON.parse(body); } catch { return fail(400, 'Not JSON.'); }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail(400, 'Not a message.');
  const key = listKey(room, toCar ? 'car' : `p:${to}`);
  // The phone's own list may still hold answers to its earlier tries, or word
  // that it was removed; it reads on from where the list ends now.
  const mine = toCar && PHONE.test(msg.id) ? [['LLEN', listKey(room, `p:${msg.id}`)]] : [];
  const [n, , next] = await redis(['RPUSH', key, body], ['EXPIRE', key, TTL], ...mine);
  if (n > MAX_MSGS) return fail(429, 'Too many messages for this code. Show a new code on the car.');
  return json({ n, next });
}

async function recv(room, as, token, from, wait, every) {
  if (!ROOM.test(room)) return fail(400, 'Bad code.');
  const asCar = as === 'car';
  if (!asCar && !PHONE.test(as)) return fail(400, 'Bad phone.');
  const start = Math.max(0, Math.min(Math.floor(+from) || 0, MAX_MSGS));
  const key = listKey(room, asCar ? 'car' : `p:${as}`);
  const look = ['LRANGE', key, start, -1];
  const step = Math.max(250, Math.min(+every || 400, 2000));
  const end = Date.now() + Math.max(0, Math.min(+wait || 0, MAX_WAIT));
  let list;
  if (asCar) {
    let stored;
    [stored, list] = await redis(['GET', roomKey(room)], look);
    if (!fits(stored, token)) return fail(404, 'That code has expired.');
    // only the car's reads keep a room open: a phone left polling after the car
    // has gone shouldn't keep it alive
    await redis(['EXPIRE', roomKey(room), TTL]);
  } else {
    [list] = await redis(look);
  }
  while (!list?.length && Date.now() + step <= end) {
    await sleep(step);
    [list] = await redis(look);
  }
  return json({ msgs: (list ?? []).map(s => JSON.parse(s)), next: start + (list ?? []).length });
}

// ---------- ICE servers ----------
// STUN alone is enough when one side can take a direct connection. A car and
// a phone both on mobile data often sit behind carrier NAT, so a TURN relay is
// usually needed. Set either:
//   TURN_URLS (comma separated) + TURN_USERNAME + TURN_CREDENTIAL, for any TURN service
//   CF_TURN_KEY_ID + CF_TURN_KEY_API_TOKEN, for Cloudflare Realtime TURN, which
//     mints short-lived credentials here so the key never reaches a page

const STUN = { urls: ['stun:stun.cloudflare.com:3478'] };
const usable = urls => [].concat(urls).filter(u => typeof u === 'string' && u);
// Cloudflare lists six or more addresses for the same relay. Each one adds candidates
// that both sides then try in pairs, which slows connecting down, so only two
// are used: the fast one, and the one that gets through where only web traffic does.
const RELAYS = /^turn:[^?]+:3478\?transport=udp$|^turns:[^?]+:443\?transport=tcp$/;

async function cloudflare(id, token) {
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(id)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 12 * 3600 }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      // the key ID's shape only (never a value), to tell a mistyped or swapped one
      console.error('pad ice: cloudflare HTTP', res.status, `(key ID: ${id.length} chars, ${/^[0-9a-f]+$/i.test(id) ? 'hex' : 'not hex'}${id.startsWith('k1') ? ', looks like the secret' : ''})`);
      return [];
    }
    const relays = [].concat((await res.json()).iceServers ?? [])
      .map(s => ({ ...s, urls: usable(s.urls).filter(u => /^turns?:/.test(u)) }))
      .filter(s => s.urls.length);
    return relays.map(s => { const few = s.urls.filter(u => RELAYS.test(u)); return few.length ? { ...s, urls: few } : s; });
  } catch (e) {
    console.error('pad ice:', e.message);
    return [];
  }
}

async function ice(request) {
  if (await limited('pad-ice', request, 300, 3600)) return fail(429, 'Too many tries this hour.');
  const env = process.env;
  const servers = [STUN];
  if (env.TURN_URLS && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    servers.push({ urls: usable(env.TURN_URLS.split(',').map(s => s.trim())), username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL });
  }
  // values pasted into the dashboard can carry a stray space or line break
  const id = (env.CF_TURN_KEY_ID || '').trim(), key = (env.CF_TURN_KEY_API_TOKEN || '').trim();
  if (id && key) servers.push(...await cloudflare(id, key));
  const relay = servers.some(s => [].concat(s.urls).some(u => /^turns?:/.test(u)));
  return json({ iceServers: servers, relay });
}

// ---------- session summaries ----------
// The car sends one per phone session (and one when it can't make a
// connection at all), so a car test can be read afterwards: which browser,
// how the two sides reached each other, and how long a press took.

async function report(request, id) {
  if (!ID.test(id)) return fail(400, 'Bad id.');
  if (await limited('pad-report', request, 30, 60)) return fail(429, 'Too many reports.');
  const body = await request.text();
  if (body.length > 8192) return fail(413, 'Report too big.');
  let r;
  try { r = JSON.parse(body); } catch { return fail(400, 'Not JSON.'); }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return fail(400, 'Not a report.');
  r.id = id;
  r.saved = new Date().toISOString();
  const [had] = await redis(['SET', `pad:report:${id}`, JSON.stringify(r), 'EX', REPORT_TTL, 'GET']);
  if (had === null) await redis(['RPUSH', 'pad:reports', id], ['LTRIM', 'pad:reports', -500, -1]);
  return json({ ok: true });
}

async function route(request) {
  const q = new URL(request.url).searchParams;
  const op = q.get('op'), room = q.get('room') || '', token = q.get('token') || '';
  try {
    if (request.method === 'POST' && op === 'open') return await open(request);
    if (request.method === 'POST' && op === 'resume') return await resume(room, token);
    if (request.method === 'POST' && op === 'send') return await send(request, room, q.get('to') || '', token);
    if (request.method === 'GET' && op === 'recv') return await recv(room, q.get('as') || '', token, q.get('from'), q.get('wait'), q.get('every'));
    if (request.method === 'GET' && op === 'ice') return await ice(request);
    if (request.method === 'POST' && op === 'report') return await report(request, q.get('id') || '');
    return fail(400, 'Unknown request.');
  } catch (e) {
    console.error('pad:', e.message);
    return fail(503, e.message === 'storage not configured'
      ? 'Storage is not connected.'
      : 'The phone controller service is unavailable right now.');
  }
}

async function handle(request) {
  const origin = request.headers.get('origin') || '';
  const cors = ORIGIN.test(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
  }
  const res = await route(request);
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
}

export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
