// Stripe over its REST API, with no library: the few calls memberships need,
// and the check that a webhook really came from Stripe.
//
// Environment:
//   STRIPE_SECRET_KEY      a secret or restricted key (permissions: tools/stripe-setup.mjs); without it, card payments are off
//   STRIPE_WEBHOOK_SECRET  the webhook endpoint's signing secret (apps/api/stripe.js)
//   STRIPE_PORTAL_CONFIG   the customer portal's configuration, from tools/stripe-setup.mjs
//   STRIPE_MANAGED=0       sells without Managed Payments (Stripe as the seller, taxes included)
//   STRIPE_API             another server to call instead, as tools/stripe-stub.mjs for tests

import { createHmac, timingSafeEqual } from 'node:crypto';

// Managed Payments needs this version or later. Since it, a subscription's
// period is on its items.
const VERSION = '2025-03-31.basil';
const TOLERANCE = 300;            // seconds a webhook's signature stays good

export const stripeReady = () => !!process.env.STRIPE_SECRET_KEY;
export const managed = () => process.env.STRIPE_MANAGED !== '0';

// { a: { b: 1 }, c: [{ d: 2 }] } -> a[b]=1&c[0][d]=2, as Stripe takes it
function form(value, name = '', out = new URLSearchParams()) {
  if (value === undefined || value === null) return out;
  if (typeof value !== 'object') out.append(name, String(value));
  else for (const [k, v] of Object.entries(value)) form(v, name ? `${name}[${k}]` : k, out);
  return out;
}

export class StripeError extends Error {
  constructor(status, error) {
    super(`stripe ${status} ${error?.code || error?.type || ''}: ${error?.message || ''}`);
    this.status = status;
    this.code = error?.code;
  }
}

export async function stripe(method, path, params) {
  const query = form(params);
  const res = await fetch(`${process.env.STRIPE_API || 'https://api.stripe.com'}/v1/${path}${method === 'GET' && query.size ? `?${query}` : ''}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'Stripe-Version': VERSION },
    body: method === 'POST' ? query : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new StripeError(res.status, body.error);
  return body;
}

// The event in a webhook's raw body, or null when the signature is wrong or
// too old. The header is t=<time>,v1=<hmac>, with more than one v1 while a
// secret is being replaced.
export function webhookEvent(raw, header, now = Date.now()) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return null;
  const parts = header.split(',').map(p => p.trim().split('='));
  const time = parts.find(([k]) => k === 't')?.[1];
  if (!/^\d+$/.test(time || '') || Math.abs(now / 1000 - time) > TOLERANCE) return null;
  const want = createHmac('sha256', secret).update(`${time}.${raw}`).digest();
  const good = parts.some(([k, v]) => {
    const got = k === 'v1' ? Buffer.from(v || '', 'hex') : null;
    return got?.length === want.length && timingSafeEqual(got, want);
  });
  if (!good) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
