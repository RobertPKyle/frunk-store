// Memberships: monthly through Stripe, by holding $FRUNK, or with a gift code
// from the site's owner (tools/gift-code.mjs). The plans are in
// apps/_shared/plans.js, and who is a member is worked out in _members.js.
//
// A car has no wallet and a poor keyboard, so its locked screen shows a QR
// code and a phone does the rest (apps/join). When the phone has paid, or
// shown a wallet that holds enough, the car gets a pass and opens.
//
// The car:
//   POST ?op=open                          -> { lid, secret, short, ttl }
//   POST ?op=poll     { lid, secret }      -> { seen } | { pass, tier } | { expired }
//   POST ?op=check    { pass }             -> { ok, tier, kind } | { ok: false, error }
//   POST ?op=leave    { pass }             -> { ok }
// The phone:
//   GET  ?op=hold                          -> { usd, tokens } tokens that are worth it now
//   POST ?op=hello    { lid }              -> { short } | { expired }
//   POST ?op=checkout { tier, lid? }       -> { url } Stripe's payment page
//   POST ?op=finish   { session, lid? }    -> { pass, tier } back from that page
//   POST ?op=nonce    { address }          -> { message } to sign
//   POST ?op=wallet   { message, signature, lid? } -> { pass, tier }
//   POST ?op=code     { code, lid? }       -> { pass, tier } a member code from another phone, or a gift code
//   POST ?op=me       { pass }             -> { ok, tier, kind, … } for the phone's page
//   POST ?op=approve  { pass, lid }        -> { ok } opens another screen
//   POST ?op=portal   { pass, upgrade? }   -> { url } Stripe's page to cancel, change card or go Full
//   POST ?op=clear    { pass }             -> { ok } locks every screen again
//
// What the car asks is always answered with 200, so its console stays clean.

import { randomBytes } from 'node:crypto';
import { fail, json, limited, redis } from './_lib.js';
import { managed, stripe, stripeReady } from './_stripe.js';
import { DEV, isAddress, price, signInMessage, signedBy } from './_solana.js';
import {
  activate, approve, drop, dropScreens, holderOf, isLink, issue, kindOf, lookupKey, makeGift, memberByCode, newCode, openLink, pollLink, revokeGift, screens, seeLink, shortLink, standing,
} from './_members.js';
import { HOLD, PLANS } from '../_shared/plans.js';

export const maxDuration = 30;

const NONCE_TTL = 10 * 60;            // seconds to sign the message
const FINISH_WITHIN = 24 * 3600;      // seconds a paid checkout page's address still signs a phone in
const OPENS = 120;                    // per IP address and hour; many cars share one on a phone network

const count = n => Math.ceil(n).toLocaleString('en-US');

// ---------- the car ----------

async function open(request) {
  if (await limited('mem-open', request, OPENS, 3600)) return json({ error: 'Too many codes for now. Try again in a while.' });
  const link = await openLink();
  // for trying it on one computer: the hub's frame can't open the code's link
  if (process.env.FRUNK_DEV === '1') console.log(`membership link ${link.short}: ${new URL(request.url).origin}/join/?link=${link.lid}`);
  return json(link);
}

async function poll({ lid, secret }) {
  const link = isLink(lid) ? await pollLink(lid, secret) : null;
  if (!link) return json({ expired: true });
  if (!link.pass) return json({ seen: link.seen });
  return check(link, { pass: link.pass });
}

// What a member that isn't one any more is told
function lapsed(mid, now) {
  if (mid.startsWith('w:')) return `The wallet holds ${count(now.tokens)} $FRUNK now; ${PLANS[HOLD.tier].name} needs ${count(now.need)}.`;
  return 'The membership has ended.';
}

async function check({ pass }, extra = {}) {
  const who = await holderOf(pass);
  if (!who) return json({ ok: false, error: 'This screen was signed out.' });
  const now = await standing(who.mid);
  if (!now.tier) {
    // the car forgets its pass now, so it mustn't go on counting as an open screen
    if (who.kind === 'screen') await drop(pass);
    return json({ ok: false, error: lapsed(who.mid, now) });
  }
  return json({ ok: true, tier: now.tier, kind: kindOf(who.mid), ...extra });
}

// ---------- paying ----------

// Plan -> Stripe price id, found by lookup key so no ids are in the code
let prices = null;
async function priceOf(tier) {
  if (!prices || Date.now() - prices.at > 600e3) {
    const { data } = await stripe('GET', 'prices', { lookup_keys: Object.keys(PLANS).map(lookupKey), active: true });
    prices = { at: Date.now(), ids: Object.fromEntries(Object.keys(PLANS).map(t => [t, data.find(p => p.lookup_key === lookupKey(t))?.id])) };
  }
  if (!prices.ids[tier]) { prices = null; throw new Error(`no Stripe price ${lookupKey(tier)}: run tools/stripe-setup.mjs`); }
  return prices.ids[tier];
}

async function checkout(request, { tier, lid }) {
  if (!Object.hasOwn(PLANS, tier)) return fail(400, 'Pick a plan.');
  if (!stripeReady()) return fail(503, 'Card payments aren\'t available yet.');
  const { origin } = new URL(request.url);
  const link = isLink(lid) ? lid : '';
  const code = newCode();
  const session = await stripe('POST', 'checkout/sessions', {
    mode: 'subscription',
    line_items: [{ price: await priceOf(tier), quantity: 1 }],
    ...(managed() ? { managed_payments: { enabled: true } } : {}),
    success_url: `${origin}/join/?done={CHECKOUT_SESSION_ID}${link && `&link=${link}`}`,
    cancel_url: `${origin}/join/${link && `?link=${link}`}`,
    metadata: { frunk_members: 1, frunk_link: link },
    subscription_data: { description: `Member code ${code}`, metadata: { frunk_members: 1, frunk_code: code } },
  });
  return json({ url: session.url });
}

// The phone is back from Stripe's page. The webhook does the same work, but
// may come later, or be what's left when the phone never gets back here.
async function finish({ session: id, lid }) {
  if (typeof id !== 'string' || !/^cs_[A-Za-z0-9_]{10,200}$/.test(id)) return fail(400, 'Bad payment.');
  const session = await stripe('GET', `checkout/sessions/${id}`).catch(e => { if (e.status === 404) return {}; throw e; });
  if (!session.metadata?.frunk_members) return fail(400, 'Bad payment.');
  if (Date.now() / 1000 - session.created > FINISH_WITHIN) return fail(410, 'This payment page is old. Use your member code instead.');
  const sub = session.subscription?.id ?? session.subscription;
  const rec = session.status === 'complete' && sub ? await activate(sub, isLink(lid) ? lid : '') : null;
  if (!rec?.tier) return fail(409, 'The payment hasn\'t gone through yet. This page tries again by itself.');
  return json({ pass: await issue(`s:${sub}`, 'phone'), tier: rec.tier });
}

async function portal(request, { pass, upgrade }) {
  const who = await phone(pass);
  if (!who?.mid.startsWith('s:')) return fail(401, 'Sign in again.');
  const now = await standing(who.mid);
  if (!now.customer) return fail(410, 'That membership is gone.');
  const { origin } = new URL(request.url);
  const session = await stripe('POST', 'billing_portal/sessions', {
    customer: now.customer,
    return_url: `${origin}/join/?back=1`,
    configuration: process.env.STRIPE_PORTAL_CONFIG || undefined,
    // Stripe's page shows what the change costs and asks before charging
    flow_data: upgrade && now.tier === 'basic' ? {
      type: 'subscription_update_confirm',
      subscription_update_confirm: { subscription: now.id, items: [{ id: now.item, price: await priceOf('full'), quantity: 1 }] },
      after_completion: { type: 'redirect', redirect: { return_url: `${origin}/join/?back=1` } },
    } : undefined,
  });
  return json({ url: session.url });
}

// ---------- holding ----------

async function nonce(request, { address }) {
  if (!isAddress(address)) return fail(400, 'That isn\'t a Solana wallet address.');
  const n = randomBytes(8).toString('hex');   // Sign In With Solana nonces are letters and digits only
  const message = signInMessage({
    host: new URL(request.url).host, address, nonce: n, now: Date.now(), ttl: NONCE_TTL, path: '/join/',
    statement: 'Sign in to frunk.store as a $FRUNK holder.',
  });
  await redis(['SET', `mem:n:${n}`, message, 'EX', NONCE_TTL]);
  return json({ message });
}

async function wallet({ message, signature, lid }) {
  // The message names its nonce; this server wrote it, and each is used once
  const n = typeof message === 'string' && /\nNonce: ([0-9a-f]{16})\n/.exec(message)?.[1];
  if (!n || typeof signature !== 'string') return fail(400, 'Bad sign-in.');
  const [issued] = await redis(['GETDEL', `mem:n:${n}`]);
  if (!issued || issued !== message) return fail(410, 'That sign-in expired. Try again.');
  const address = message.split('\n')[1];
  if (!signedBy(address, message, Buffer.from(signature, 'base64'))) return fail(403, 'The signature doesn\'t match this wallet.');
  return signIn(`w:${address}`, lid);
}

// A phone that has shown who it is gets its own pass, and opens the screen it scanned
async function signIn(mid, lid) {
  const now = await standing(mid);
  if (!now.tier) {
    if (!mid.startsWith('w:')) return fail(403, 'That membership has ended.');
    return fail(403, `This wallet holds ${count(now.tokens)} $FRUNK. ${PLANS[HOLD.tier].name} needs $${HOLD.usd} worth, about ${count(now.need)} right now.`);
  }
  if (isLink(lid)) await approve(lid, mid);
  return json({ pass: await issue(mid, 'phone'), tier: now.tier });
}

// ---------- the phone ----------

async function phone(pass) {
  const who = await holderOf(pass);
  return who?.kind === 'phone' ? who : null;
}

async function me({ pass }) {
  const who = await phone(pass);
  if (!who) return fail(401, 'Sign in again.');
  const now = await standing(who.mid);
  const open = (await screens(who.mid)).length;
  if (who.mid.startsWith('w:')) {
    return json({ ok: !!now.tier, tier: now.tier, kind: 'wallet', address: who.mid.slice(2), tokens: now.tokens, need: now.need, screens: open });
  }
  if (who.mid.startsWith('g:')) return json({ ok: !!now.tier, tier: now.tier, kind: 'gift', until: now.until, forever: now.forever, screens: open });
  return json({ ok: !!now.tier, tier: now.tier, kind: 'card', status: now.status, until: now.until, ends: now.ends, code: now.code, screens: open });
}

async function handle(request) {
  const op = new URL(request.url).searchParams.get('op');
  const post = request.method === 'POST';
  let body = {};
  if (post) try { body = await request.json() ?? {}; } catch {}
  try {
    if (!post && op === 'hold') {
      return json({ usd: HOLD.usd, tokens: Math.ceil(HOLD.usd / await price()) }, 200, { 'Cache-Control': 'public, max-age=0, s-maxage=60' });
    }
    if (!post) return fail(400, 'Unknown request.');

    if (op === 'open') return await open(request);
    if (op === 'poll') return await poll(body);
    if (op === 'check') return await check(body);
    if (op === 'leave') { await drop(body.pass); return json({ ok: true }); }

    // a member code is the one thing here worth guessing at
    if (op === 'code' && await limited('mem-code', request, 10, 3600)) return fail(429, 'Too many tries. Wait an hour.');
    if (await limited('mem', request, 240, 3600)) return fail(429, 'Too many tries. Wait a while.');
    if (op === 'hello') return json(isLink(body.lid) && await seeLink(body.lid) ? { short: shortLink(body.lid) } : { expired: true });
    if (op === 'checkout') return await checkout(request, body);
    if (op === 'finish') return await finish(body);
    if (op === 'nonce') return await nonce(request, body);
    if (op === 'wallet') return await wallet(body);
    if (op === 'code') {
      const mid = await memberByCode(body.code);
      return mid ? await signIn(mid, body.lid) : fail(404, 'No membership has that code. Check it and try again.');
    }
    if (op === 'me') return await me(body);
    if (op === 'approve') {
      const who = await phone(body.pass);
      if (!who) return fail(401, 'Sign in again.');
      if (!(await standing(who.mid)).tier) return fail(403, 'That membership has ended.');
      const done = isLink(body.lid) ? await approve(body.lid, who.mid) : 'gone';
      return done === 'gone' ? fail(410, 'That code has run out. Show a new one on the car\'s screen.') : json({ ok: true });
    }
    if (op === 'portal') return await portal(request, body);
    if (op === 'clear') {
      const who = await phone(body.pass);
      if (!who) return fail(401, 'Sign in again.');
      await dropScreens(who.mid);
      return json({ ok: true });
    }
    if (DEV && op === 'dev-wallet') {
      if (body.address) await redis(['SET', `dev:tokens:${body.address}`, body.tokens]);
      if (body.price) await redis(['SET', 'dev:price', body.price]);
      return json({ ok: true });
    }
    if (DEV && op === 'dev-gift') {
      if (body.revoke) return json({ ok: true, gift: await revokeGift(body.revoke) });
      return json({ ok: true, ...(await makeGift(body)) });
    }
    return fail(400, 'Unknown request.');
  } catch (e) {
    console.error(`members ${op}:`, e.message);
    return fail(503, 'Memberships are unavailable right now. Try again in a minute.');
  }
}

export const GET = handle;
export const POST = handle;
