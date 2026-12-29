// "Post to X": puts one post on the X account of whoever is holding the
// phone, saying which app is open in the car (hub/xpost.js shows the code,
// hub/post/ is the phone's page).
//
//   GET  ?app=…            phone: the words, the picture, and how to post them
//        -> { name, text, picture, direct, write }
//   POST app=…&lang=…      phone's form: off to X's sign-in
//   GET  ?code=…&state=…   back from X: posts, then back to the phone's page
//
// The phone's page shows the whole post before its button, so signing in and
// allowing it is the go-ahead, and the post goes out the moment X sends the
// person back. The sign-in is used for that one post and handed back to X in
// the same call: nothing about the person is stored here. The words are made
// here from the app's id, so nobody can send words of their own through this.
//
// X charges this site for each post: $0.015, or $0.20 with a link in it
// (2026-12). So the words have no address in them, the picture does (it's the
// app's preview image), and there's a limit per day. Past it, or without
// keys, "direct" is false, and the phone opens X with the words filled in,
// which is free. X_CLIENT_ID and X_CLIENT_SECRET come from the app at
// console.x.com, whose callback address is https://frunk-apps.vercel.app/api/x

import { createHash, randomBytes } from 'node:crypto';
import { fail, json, limited, redis } from './_lib.js';

const { X_CLIENT_ID: ID, X_CLIENT_SECRET: SECRET } = process.env;
const API = process.env.X_API || 'https://api.x.com';
const SIGN_IN = process.env.X_SIGN_IN || 'https://x.com/i/oauth2/authorize';
const SITE = process.env.HUB_ORIGIN || 'https://frunk.store';
// where a post may begin: these exactly, not the hub's previews on vercel.app
const HUBS = new Set([SITE, 'https://www.frunk.store', 'https://frunk-store.vercel.app']);
const PER_DAY = process.env.X_POSTS_PER_DAY ? +process.env.X_POSTS_PER_DAY : 25;
const SCOPES = 'tweet.read tweet.write users.read media';   // no offline.access, so X gives no lasting key
const COOKIE = 'frunk_x';
const WAIT = 15 * 60;           // seconds a sign-in may take
const FRESH = 10 * 60e3;        // ms the app list is kept

let apps = null, appsAt = 0;
async function find(id) {
  if (!/^[\w-]{1,40}$/.test(id || '')) return null;
  if (!apps || Date.now() - appsAt > FRESH) {
    const res = await fetch(`${SITE}/catalog.json`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`app list: HTTP ${res.status}`);
    apps = (await res.json()).apps;
    appsAt = Date.now();
  }
  return apps.find(a => a.id === id && !a.unlisted) || null;
}

const words = app => (app.tags.includes('Game')
  ? `Parked and playing ${app.name} in my Tesla, on Frunk Store 🎮`
  : `Parked and using ${app.name} in my Tesla, on Frunk Store 🚗`);
const picture = app => `/og/${app.id}.jpg`;

// ---------- the day's limit ----------

const dayKey = () => `x:posts:${new Date().toISOString().slice(0, 10)}`;

async function room() {
  if (!ID || !SECRET) return false;
  try { return (+(await redis(['GET', dayKey()]))[0] || 0) < PER_DAY; } catch { return false; }
}

// Takes one of the day's posts; the answer gives it back, for one that failed
async function claim() {
  const key = dayKey();
  const [n] = await redis(['INCRBY', key, 1], ['EXPIRE', key, 2 * 86400, 'NX']);
  const undo = () => redis(['INCRBY', key, -1]).catch(() => {});
  if (n <= PER_DAY) return undo;
  await undo();
  return null;
}

// ---------- X ----------

async function ask(path, headers, body, ms = 15000) {
  const res = await fetch(API + path, { method: 'POST', headers, body, signal: AbortSignal.timeout(ms) });
  const got = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${path}: HTTP ${res.status} ${JSON.stringify(got).slice(0, 400)}`), { got });
  return got;
}
const basic = () => ({ Authorization: `Basic ${Buffer.from(`${ID}:${SECRET}`).toString('base64')}` });
const callback = request => `${new URL(request.url).origin}/api/x`;

async function post(token, app, image, key) {
  const auth = { Authorization: `Bearer ${token}` };
  const form = new FormData();
  form.set('media_category', 'tweet_image');
  form.set('media', new Blob([image], { type: 'image/jpeg' }), `${app.id}.jpg`);
  const media = (await ask('/2/media/upload', auth, form, 25000)).data?.id;
  if (!media) throw new Error('no id for the picture');
  const made = await ask('/2/tweets', { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    JSON.stringify({ text: words(app), media: { media_ids: [media] } }));
  if (!/^\d+$/.test(made.data?.id || '')) throw new Error('no id for the post');
  return made.data.id;
}

// ---------- the steps ----------

// The sign-in's own secrets wait in a cookie that only this address gets, so
// a sign-in can be finished only in the browser that began it
const cookie = (request, value, age) => `${COOKIE}=${value}; Path=/api/x; Max-Age=${age}; HttpOnly; SameSite=Lax${request.url.startsWith('https:') ? '; Secure' : ''}`;
function kept(request) {
  try {
    const raw = (request.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`));
    const k = JSON.parse(Buffer.from(raw.slice(COOKIE.length + 1), 'base64url'));
    return k.state && k.verifier && HUBS.has(k.hub) ? k : null;
  } catch { return null; }
}

const go = (location, headers = {}) => new Response(null, {
  status: 303, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...headers },
});
const back = (hub, params, headers) => go(`${hub}/post/?${new URLSearchParams(params)}`, headers);

async function about(request, id) {
  if (await limited('x-about', request, 200, 3600)) return fail(429, 'Too many requests');
  const app = await find(id);
  if (!app) return fail(404, 'No such app');
  const text = words(app);
  // %20, not +, which X's phone app shows as it is
  const write = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(`https://frunk.store/app/${app.id}`)}`;
  return json({ name: app.name, text, picture: picture(app), direct: await room(), write });
}

async function start(request) {
  // only the hub's own page may begin one: another site could otherwise send
  // its visitors through to a post they never saw
  const hub = request.headers.get('origin') || '';
  if (!HUBS.has(hub)) return fail(403, 'Not from here');
  const form = await request.formData().catch(() => new FormData());
  const app = await find(String(form.get('app') || ''));
  if (!app) return back(hub, { e: 'fail' });
  const lang = String(form.get('lang') || '').replace(/[^\w-]/g, '').slice(0, 10);
  const here = { app: app.id, l: lang };
  if (await limited('x-start', request, 20, 3600) || !await room()) return back(hub, { ...here, e: 'busy' });
  const state = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url');
  const q = {
    response_type: 'code', client_id: ID, redirect_uri: callback(request), scope: SCOPES, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  };
  const value = Buffer.from(JSON.stringify({ state, verifier, hub, app: app.id, lang })).toString('base64url');
  return go(`${SIGN_IN}?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`, { 'Set-Cookie': cookie(request, value, WAIT) });
}

async function finish(request, q) {
  const k = kept(request);
  const gone = { 'Set-Cookie': cookie(request, '', 0) };
  // no cookie: too late, or X came back to another browser on the phone
  if (!k) return back(SITE, { e: 'old' });
  const here = { app: k.app, l: k.lang };
  if (q.get('state') !== k.state) return back(k.hub, { ...here, e: 'old' }, gone);
  if (!q.get('code')) return back(k.hub, { ...here, e: 'no' }, gone);

  let token = null, undo = null, id = null, e = 'fail';
  try {
    const app = await find(k.app);
    // both to their end, whatever the other does: a sign-in that arrives after
    // the picture has failed still has to be handed back
    const [image, signedIn] = await Promise.allSettled([
      fetch(SITE + picture(app), { signal: AbortSignal.timeout(10000) }).then(r => { if (!r.ok) throw new Error(`picture: HTTP ${r.status}`); return r.arrayBuffer(); }),
      ask('/2/oauth2/token', basic(), new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: callback(request), code_verifier: k.verifier })),
    ]);
    token = signedIn.value?.access_token || null;
    for (const r of [signedIn, image]) if (r.status === 'rejected') throw r.reason;
    if (!token) throw new Error('no token');
    undo = await claim();
    if (undo) id = await post(token, app, image.value, k.state);
    else e = 'busy';
  } catch (err) {
    // X takes the same words from one account only once in a while
    if (/duplicate/i.test(JSON.stringify(err.got || ''))) e = 'same';
    else console.error('post to X:', err.message);
    await undo?.();
  }
  if (token) await ask('/2/oauth2/revoke', basic(), new URLSearchParams({ token, token_type_hint: 'access_token' }), 5000).catch(err => console.error('post to X:', err.message));
  return back(k.hub, id ? { ...here, ok: id } : { ...here, e }, gone);
}

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  if (q.has('state') || q.has('code') || q.has('error')) return finish(request, q);
  let res;
  try { res = await about(request, q.get('app')); } catch (e) { console.error('post to X:', e.message); res = fail(502, 'Not available right now'); }
  res.headers.set('Access-Control-Allow-Origin', '*');   // the page is on the hub's origin; nothing here is private
  return res;
}

export async function POST(request) {
  try { return await start(request); } catch (e) { console.error('post to X:', e.message); return back(SITE, { e: 'fail' }); }
}
