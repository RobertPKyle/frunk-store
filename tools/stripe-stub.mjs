// A pretend Stripe for the local dev server and the e2e checks: just the
// calls apps/api/_stripe.js makes, a payment page with a Pay button, a
// customer portal, and signed webhooks to /api/stripe. No card, no network,
// nothing kept. tools/dev.mjs runs it when no STRIPE_SECRET_KEY is set.

import { createServer } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

export const SECRET = 'whsec_stub';
const PRICES = { basic: 1000, full: 2500 };
const MONTH = 30 * 86400;

export function startStripeStub(port, webhook) {
  const base = `http://127.0.0.1:${port}`;
  const sessions = new Map(), subs = new Map(), portals = new Map();
  const id = kind => `${kind}_${randomBytes(12).toString('hex')}`;
  const price = tier => ({ id: `price_stub_${tier}`, lookup_key: `frunk_${tier}_monthly`, unit_amount: PRICES[tier], metadata: { frunk_tier: tier } });
  const tierOf = priceId => priceId.replace('price_stub_', '');
  const now = () => Math.floor(Date.now() / 1000);

  async function send(type, object) {
    const raw = JSON.stringify({ id: id('evt'), type, data: { object } });
    const t = now();
    const v1 = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
    await fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=${v1}` }, body: raw })
      .catch(e => console.error('stripe stub webhook:', e.message));
  }

  // a[b][c]=d -> { a: { b: { c: 'd' } } }
  function parse(text) {
    const out = {};
    for (const [key, value] of new URLSearchParams(text)) {
      const path = key.split(/[[\]]+/).filter(Boolean);
      let at = out;
      path.slice(0, -1).forEach(k => { at = at[k] ??= {}; });
      at[path.at(-1)] = value;
    }
    return out;
  }

  const page = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font:17px/1.5 system-ui;max-width:420px;margin:40px auto;padding:0 16px}button{font:inherit;padding:12px 20px;margin:6px 0;width:100%}</style>
<p><b>Pretend Stripe</b>: no money moves here.</p><h1>${title}</h1>${body}`;

  createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = parse(Buffer.concat(chunks).toString());
    const json = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const html = text => res.writeHead(200, { 'Content-Type': 'text/html' }).end(text);
    const go = to => res.writeHead(303, { Location: to }).end();
    const missing = () => json({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such thing' } }, 404);
    const [, v1, kind, a, b] = url.pathname.split('/');

    if (v1 === 'v1') {
      if (!req.headers.authorization) return json({ error: { type: 'auth' } }, 401);
      if (kind === 'prices') return json({ data: Object.keys(PRICES).map(price) });
      if (kind === 'checkout' && req.method === 'POST') {
        const s = {
          id: id('cs_test'), status: 'open', created: now(), metadata: body.metadata, subscription: null, customer: null,
          _tier: tierOf(body.line_items[0].price), _sub: body.subscription_data, _success: body.success_url, _cancel: body.cancel_url, managed_payments: body.managed_payments,
        };
        s.url = `${base}/pay/${s.id}`;
        sessions.set(s.id, s);
        return json(s);
      }
      if (kind === 'checkout') return sessions.has(b) ? json(sessions.get(b)) : missing();
      if (kind === 'subscriptions' && a === 'search') {
        const code = /frunk_code'\]:'([^']+)'/.exec(url.searchParams.get('query'))?.[1];
        return json({ data: [...subs.values()].filter(s => s.metadata.frunk_code === code) });
      }
      if (kind === 'subscriptions') return subs.has(a) ? json(subs.get(a)) : missing();
      if (kind === 'billing_portal') {
        const p = { id: id('bps'), customer: body.customer, back: body.return_url, flow: body.flow_data };
        portals.set(p.id, p);
        return json({ url: `${base}/portal/${p.id}` });
      }
      return missing();
    }

    // The payment page. ?stay=1 pays but never goes back to the site, as a
    // phone that loses its connection there
    if (v1 === 'pay') {
      const s = sessions.get(kind);
      if (!s) return missing();
      if (req.method === 'GET') {
        return html(page(`${s._tier === 'full' ? 'Full' : 'Basic'}, $${PRICES[s._tier] / 100} a month`,
          `<form method="post"><button id="pay">Pay</button></form><p><a id="cancel" href="${s._cancel.replace(/"/g, '')}">Back</a></p>`));
      }
      const sub = {
        id: id('sub'), status: 'active', customer: id('cus'), metadata: s._sub.metadata, description: s._sub.description, cancel_at_period_end: false,
        items: { data: [{ id: id('si'), price: price(s._tier), current_period_end: now() + MONTH }] },
      };
      subs.set(sub.id, sub);
      Object.assign(s, { status: 'complete', payment_status: 'paid', subscription: sub.id, customer: sub.customer });
      await send('checkout.session.completed', s);
      return url.searchParams.get('stay') ? html(page('Paid', '')) : go(s._success.replace('{CHECKOUT_SESSION_ID}', s.id));
    }

    if (v1 === 'portal') {
      const p = portals.get(kind);
      const sub = p && [...subs.values()].find(s => s.customer === p.customer);
      if (!sub) return missing();
      if (req.method === 'GET') {
        return html(page(p.flow ? 'Change to Full' : 'Your membership', p.flow
          ? '<form method="post"><button id="confirm" name="do" value="upgrade">Confirm</button></form>'
          : `<form method="post"><button id="end" name="do" value="end">Cancel at the end of the month</button><button id="stop" name="do" value="stop">Cancel now</button></form><p><a id="back" href="${p.back}">Back</a></p>`));
      }
      if (body.do === 'upgrade') sub.items.data[0].price = price('full');
      if (body.do === 'end') sub.cancel_at_period_end = true;
      if (body.do === 'stop') sub.status = 'canceled';
      await send(body.do === 'stop' ? 'customer.subscription.deleted' : 'customer.subscription.updated', sub);
      return go(p.back);
    }
    return missing();
  }).listen(port, '127.0.0.1', () => console.log(`pretend Stripe: ${base} (set STRIPE_SECRET_KEY in .env.local for the real one)`));
  return base;
}
