// Who is a member, shared by the membership API (members.js) and Stripe's
// webhook (stripe.js).
//
// A member is one of three things, named by an id:
//   s:<subscription id>   pays monthly through Stripe
//   w:<wallet address>    holds enough $FRUNK
//   g:<gift id>           has a gift code from the site's owner
// Neither has an account here. Each phone or car screen that belongs to one
// has a pass, a random string kept in its localStorage; only its hash is
// stored. Stripe and the Solana chain stay the judges of who may come in:
// what is kept here is their last answer, asked for again when it's old.
//
// Redis keys (each is dropped PASS_TTL after it was last used):
//   mem:p:<pass hash>       { mid, kind, at }       kind: phone | screen
//   mem:phone:<mid>, mem:screen:<mid>               hash of its pass hashes -> when
//   mem:sub:<id>            a subscription as last seen
//   mem:w:<address>         { need, ok }            a holder's tokens to keep, and when last seen
//   mem:c:<code hash>       mid                     a paying member's code
//   mem:gifts               gift id -> gift         every gift code (kept until taken back)
//   mem:l:<lid>             hash of the car's secret; :seen, :used and :pass beside it

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { hash, redis } from './_lib.js';
import { StripeError, stripe } from './_stripe.js';
import { balance, price } from './_solana.js';
import { HOLD, PLANS } from '../_shared/plans.js';

const DAY = 86400;
const PASS_TTL = 400 * DAY;       // seconds; renewed as the pass is used
const EACH = 5;                   // phones, and screens, per member; a new one pushes out the oldest
const SUB_FRESH = 6 * 3600e3;     // ms before a subscription is asked for again (webhooks come sooner)
const HOLD_GRACE = 3 * DAY * 1000; // ms a holder stays in while Solana can't be asked
// How far below the amount a wallet may be when it joins: the price moves
// between buying $100 of tokens and signing in
const SLACK = 0.9;

// ---------- paying members ----------

// past_due is a payment Stripe is still retrying: the member stays in meanwhile
const PAID = new Set(['active', 'trialing', 'past_due']);

export const lookupKey = tier => `frunk_${tier}_monthly`;

async function saveSubscription(sub) {
  const item = sub.items?.data?.[0];
  // the metadata stays with a price that a newer one has taken the lookup key from
  const plan = item?.price?.metadata?.frunk_tier ?? Object.keys(PLANS).find(t => lookupKey(t) === item?.price?.lookup_key) ?? null;
  const rec = {
    id: sub.id,
    plan: plan in PLANS ? plan : null,
    tier: PAID.has(sub.status) && plan in PLANS ? plan : null,
    status: sub.status,
    customer: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id ?? null,
    item: item?.id ?? null,
    until: (item?.current_period_end ?? sub.current_period_end ?? 0) * 1000,
    ends: !!(sub.cancel_at_period_end || sub.cancel_at),
    code: sub.metadata?.frunk_code ?? null,
    at: Date.now(),
  };
  await redis(['SET', `mem:sub:${sub.id}`, JSON.stringify(rec), 'EX', PASS_TTL]);
  return rec;
}

// The subscription as last seen, asked for again when that is old, when its
// paid month has run out, or when fresh is set
export async function subscription(id, fresh = false) {
  const [kept] = await redis(['GET', `mem:sub:${id}`]);
  const rec = kept ? JSON.parse(kept) : null;
  const age = rec ? Date.now() - rec.at : Infinity;
  if (!fresh && age < SUB_FRESH && !(Date.now() > rec.until && age > 5 * 60e3)) return rec;
  try {
    return await saveSubscription(await stripe('GET', `subscriptions/${id}`));
  } catch (e) {
    if (e instanceof StripeError && e.status === 404) return { id, plan: null, tier: null, status: 'gone' };
    if (!rec) throw e;
    console.error('members subscription:', e.message);   // Stripe is down: its last answer stands
    return rec;
  }
}

// A subscription that was just paid for: its code works from now on, and the
// car screen the phone scanned opens. Safe to run twice, as it does when the
// phone comes back from Stripe at the same time as the webhook arrives.
export async function activate(id, lid) {
  const rec = await subscription(id, true);
  if (rec.code) await redis(['SET', `mem:c:${hash(rec.code)}`, `s:${id}`, 'EX', PASS_TTL]);
  if (rec.tier && lid) await approve(lid, `s:${id}`);
  return rec;
}

// ---------- member codes ----------
// With no accounts or emails, a paying member moves to another phone with a
// code. It's made before checkout and goes on the subscription's description,
// so it's with Stripe too. No letters or digits that look alike.

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export function newCode() {
  const s = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return s.replace(/(.{4})(?=.)/g, '$1-');
}

// A typed code as it's written, XXXX-XXXX-XXXX, or null when it can't be one
function normalCode(typed) {
  const s = typeof typed === 'string' ? typed.toUpperCase().replace(/[^0-9A-Z]/g, '') : '';
  if (s.length !== 12 || [...s].some(c => !ALPHABET.includes(c))) return null;
  return s.replace(/(.{4})(?=.)/g, '$1-');
}

// The member a typed code belongs to, or null. Gift codes go in the same box.
export async function memberByCode(typed) {
  const code = normalCode(typed);
  if (!code) return null;
  const given = await redeemGift(code);
  if (given) return given;
  const [mid] = await redis(['GET', `mem:c:${hash(code)}`]);
  if (mid) return mid;
  // lost here, perhaps, but Stripe has it
  const found = await stripe('GET', 'subscriptions/search', { query: `metadata['frunk_code']:'${code}'`, limit: 1 }).catch(() => null);
  const sub = found?.data?.[0];
  if (!sub) return null;
  await activate(sub.id);
  return `s:${sub.id}`;
}

// ---------- gift codes ----------
// Made by the site's owner with tools/gift-code.mjs, never sold. A gift opens
// a plan for some days, counted from the first time its code is typed; a
// master code opens its plan for good. Only a hash of each code is kept, its
// first 16 characters being the gift's id.
//   { tier, days, note, made, start, until, forever }   times in ms

const GIFTS = 'mem:gifts';
const giftId = code => hash(code).slice(0, 16);

async function gift(id) {
  const [kept] = await redis(['HGET', GIFTS, id]);
  return kept ? JSON.parse(kept) : null;
}

// A new gift, with its code: the one time the code is seen
export async function makeGift({ tier = 'full', days = 30, note = '', forever = false } = {}) {
  if (!Object.hasOwn(PLANS, tier)) throw new Error(`there's no plan called ${tier}`);
  if (!forever && !(days > 0)) throw new Error('a gift needs some days');
  const code = newCode();
  const rec = { tier, days: forever ? null : +days, note: String(note).slice(0, 80), made: Date.now(), start: null, until: null, forever: !!forever };
  await redis(['HSET', GIFTS, giftId(code), JSON.stringify(rec)]);
  return { code, id: giftId(code), ...rec };
}

// The member a gift code makes, or null for no gift. Its days start now
// unless they already have; a code typed again later doesn't restart them.
async function redeemGift(code) {
  const id = giftId(code);
  const rec = await gift(id);
  if (!rec) return null;
  if (!rec.forever && !rec.start) {
    const now = Date.now();
    await redis(['HSET', GIFTS, id, JSON.stringify({ ...rec, start: now, until: now + rec.days * DAY * 1000 })]);
  }
  return `g:${id}`;
}

// A gift's standing: tier is null once it has run out or been taken back
async function giftStanding(id) {
  const rec = await gift(id);
  const on = !!rec && (rec.forever || Date.now() < rec.until);
  return { tier: on ? rec.tier : null, until: rec?.until ?? null, forever: !!rec?.forever };
}

export async function listGifts() {
  const [flat] = await redis(['HGETALL', GIFTS]);
  const all = [];
  for (let i = 0; i < flat.length; i += 2) all.push({ id: flat[i], ...JSON.parse(flat[i + 1]) });
  return all.sort((a, b) => a.made - b.made);
}

// Takes a gift back, found by its code or the start of its id, and signs out
// every phone and screen it opened. The gift, or null when there's none.
export async function revokeGift(which) {
  const code = normalCode(which);
  let id = code && await gift(giftId(code)) ? giftId(code) : null;
  if (!id) {
    const start = String(which ?? '').toLowerCase();
    const fits = start.length >= 4 ? (await listGifts()).filter(g => g.id.startsWith(start)) : [];
    if (fits.length > 1) throw new Error(`${which} is the start of ${fits.length} gifts' ids: give more of it`);
    id = fits[0]?.id;
  }
  const rec = id && await gift(id);
  if (!rec) return null;
  await redis(['HDEL', GIFTS, id]);
  for (const kind of ['phone', 'screen']) {
    const [flat] = await redis(['HGETALL', `mem:${kind}:g:${id}`]);
    for (const h of flat.filter((_, i) => i % 2 === 0)) await redis(['DEL', `mem:p:${h}`]);
    await redis(['DEL', `mem:${kind}:g:${id}`]);
  }
  return { id, ...rec };
}

// ---------- holders ----------

// A wallet's standing: { tier, tokens, need }. It comes in with $100 of
// $FRUNK, and from then on it's the number of tokens that counts: it stays
// in while it keeps them, whatever the price does. When the price has gone
// up, fewer tokens are worth $100, and then those are enough.
export async function holder(address) {
  const key = `mem:w:${address}`;
  const [kept] = await redis(['GET', key]);
  const rec = kept ? JSON.parse(kept) : null;
  const stay = { tier: HOLD.tier, need: rec?.need };
  let tokens;
  try {
    tokens = await balance(address);
  } catch (e) {
    if (!rec || Date.now() - rec.ok > HOLD_GRACE) throw e;
    console.error('members balance:', e.message);
    return stay;
  }
  if (rec && tokens >= rec.need) {
    if (Date.now() - rec.ok > 3600e3) await redis(['SET', key, JSON.stringify({ ...rec, ok: Date.now() }), 'EX', PASS_TTL]);
    return { ...stay, tokens };
  }
  const need = HOLD.usd / await price();
  if (tokens >= need * SLACK) {
    const next = { need: Math.min(need, tokens), ok: Date.now() };
    await redis(['SET', key, JSON.stringify(next), 'EX', PASS_TTL]);
    return { tier: HOLD.tier, tokens, need: next.need };
  }
  if (rec) await redis(['DEL', key]);
  return { tier: null, tokens, need };
}

// ---------- passes ----------

const PASS = /^[A-Za-z0-9_-]{32}$/;

// A member's standing by id: { tier: null } when it's no longer one
export function standing(mid) {
  if (mid.startsWith('w:')) return holder(mid.slice(2));
  if (mid.startsWith('g:')) return giftStanding(mid.slice(2));
  return subscription(mid.slice(2));
}

export const kindOf = mid => ({ w: 'wallet', g: 'gift' })[mid[0]] ?? 'card';

export async function issue(mid, kind) {
  const pass = randomBytes(24).toString('base64url');
  const h = hash(pass), list = `mem:${kind}:${mid}`;
  const [, , flat] = await redis(
    ['SET', `mem:p:${h}`, JSON.stringify({ mid, kind, at: Date.now() }), 'EX', PASS_TTL],
    ['HSET', list, h, Date.now()],
    ['HGETALL', list],
    ['EXPIRE', list, PASS_TTL],
  );
  const all = [];
  for (let i = 0; i < flat.length; i += 2) all.push([flat[i], +flat[i + 1]]);
  for (const [old] of all.filter(([k]) => k !== h).sort((a, b) => b[1] - a[1]).slice(EACH - 1)) {
    await redis(['DEL', `mem:p:${old}`], ['HDEL', list, old]);
  }
  return pass;
}

// { mid, kind } for a pass, or null
export async function holderOf(pass) {
  if (typeof pass !== 'string' || !PASS.test(pass)) return null;
  const key = `mem:p:${hash(pass)}`;
  const [kept] = await redis(['GET', key]);
  if (!kept) return null;
  const rec = JSON.parse(kept);
  if (Date.now() - rec.at > 7 * DAY * 1000) await redis(['SET', key, JSON.stringify({ ...rec, at: Date.now() }), 'EX', PASS_TTL]);
  return rec;
}

export async function drop(pass) {
  const rec = await holderOf(pass);
  if (rec) await redis(['DEL', `mem:p:${hash(pass)}`], ['HDEL', `mem:${rec.kind}:${rec.mid}`, hash(pass)]);
}

export async function screens(mid) {
  const [flat] = await redis(['HGETALL', `mem:screen:${mid}`]);
  return flat.filter((_, i) => i % 2 === 0);
}

export async function dropScreens(mid) {
  for (const h of await screens(mid)) await redis(['DEL', `mem:p:${h}`], ['HDEL', `mem:screen:${mid}`, h]);
}

// ---------- links: a phone opens a car's screen ----------

const LID = /^[A-Za-z0-9_-]{16}$/;
export const LINK_TTL = 15 * 60;  // seconds for a phone to scan a screen's code
const SEEN_TTL = 60 * 60;         // and then to finish, with a card to find or tokens to buy

export const isLink = lid => typeof lid === 'string' && LID.test(lid);
// Shown on both screens, so a phone can tell it's opening the right one
export const shortLink = lid => hash(lid).slice(0, 4).toUpperCase();

export async function openLink() {
  const lid = randomBytes(12).toString('base64url');
  const secret = randomBytes(24).toString('base64url');
  await redis(['SET', `mem:l:${lid}`, hash(secret), 'EX', LINK_TTL]);
  return { lid, secret, short: shortLink(lid), ttl: LINK_TTL };
}

// A phone has the link's page open; false when the link is gone
export async function seeLink(lid) {
  const [stored] = await redis(['GET', `mem:l:${lid}`]);
  if (!stored) return false;
  await redis(['EXPIRE', `mem:l:${lid}`, SEEN_TTL], ['SET', `mem:l:${lid}:seen`, 1, 'EX', SEEN_TTL]);
  return true;
}

// For the car: null when the link is gone, else { seen } or { pass }. The
// pass stays until the link runs out, so an answer lost on a weak signal can
// be asked for again.
export async function pollLink(lid, secret) {
  // one command, as every locked screen asks this every few seconds
  const [[stored, seen, pass]] = await redis(['MGET', `mem:l:${lid}`, `mem:l:${lid}:seen`, `mem:l:${lid}:pass`]);
  if (!stored) return null;
  const a = Buffer.from(stored), b = Buffer.from(hash(String(secret)));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return pass ? { pass } : { seen: !!seen };
}

// Opens the screen behind a link for a member. A link opens once:
// 'ok', 'used' (already open) or 'gone'.
export async function approve(lid, mid) {
  const [stored] = await redis(['GET', `mem:l:${lid}`]);
  if (!stored) return 'gone';
  const [n] = await redis(['INCR', `mem:l:${lid}:used`], ['EXPIRE', `mem:l:${lid}:used`, SEEN_TTL]);
  if (n > 1) return 'used';
  await redis(['SET', `mem:l:${lid}:pass`, await issue(mid, 'screen'), 'EX', SEEN_TTL]);
  return 'ok';
}
