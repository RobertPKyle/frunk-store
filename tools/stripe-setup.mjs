// Makes what memberships need in a Stripe account: a product and a monthly
// price for each plan in apps/_shared/plans.js, and the customer portal's
// settings (cancel, change card, move between the plans). Run it once per
// account and mode; running it again finds what's there and changes nothing.
//
//   node tools/stripe-setup.mjs          with a test key in .env.local
//   node tools/stripe-setup.mjs --live   asks for the live key, without showing it
//
// With a test key it prints the STRIPE_PORTAL_CONFIG line for .env.local. With
// a live one it also checks that the account can sell, makes the webhook and
// puts the settings on the Vercel project frunk-apps (Production), where the
// next deploy picks them up. The live key is never shown or written to a file.
// It can be a restricted key (rk_live_…) with what NEEDS lists and no more.
// --new-webhook replaces the webhook and its secret.
//
// A new price for a plan later on: change plans.js and run this again. The new
// price takes over the plan's lookup key, and members on the old one keep it.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { stripe } from '../apps/api/_stripe.js';
import { PLANS } from '../apps/_shared/plans.js';

// "Video Games - downloaded - subscription - with conditional rights", one
// that Managed Payments takes
const TAX_CODE = 'txcd_10201002';

const WEBHOOK = 'https://frunk-apps.vercel.app/api/stripe';
const EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'customer.subscription.updated', 'customer.subscription.deleted'];

// What a restricted key must be allowed, for this script and for the site. An
// empty request tells: Stripe checks the key first, so it answers 403 without
// the permission and 400 (something is missing) with it, and makes nothing.
const NEEDS = [
  ['Products: Write', 'POST', 'products'],
  ['Prices: Write', 'POST', 'prices'],
  ['Checkout Sessions: Write', 'POST', 'checkout/sessions'],
  ['Customer portal: Write', 'POST', 'billing_portal/configurations'],
  ['Subscriptions: Read', 'GET', 'subscriptions'],
  ['Webhook Endpoints: Write', 'POST', 'webhook_endpoints'],
];

const live = process.argv.includes('--live');
const env = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env)) process.loadEnvFile(env);

function stop(message) {
  console.error(`\nStopped: ${message}`);
  process.exit(1);
}

// Reads a line without showing it
function askSecret(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) stop('run this in a terminal, so it can ask for the key');
  stdin.setRawMode(true);        // first, so nothing typed early shows
  stdout.write(question);
  return new Promise(resolve => {
    let text = '';
    stdin.on('data', function read(data) {
      for (const c of String(data)) {
        if (c === '\x03') { stdin.setRawMode(false); stop('nothing was changed'); }
        if (c === '\r' || c === '\n') {
          stdin.off('data', read);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write('\n');
          return resolve(text);
        }
        text = c === '\x7f' ? text.slice(0, -1) : text + c;
      }
    });
  });
}

// Puts one setting on the Vercel project. The value goes in over stdin, so it
// isn't in the process list.
function setOnVercel(name, value) {
  const cwd = fileURLToPath(new URL('../apps', import.meta.url));
  const { status, stderr, error } = spawnSync('vercel', ['env', 'add', name, 'production', '--force', '--yes', '--sensitive'], { cwd, input: value, encoding: 'utf8' });
  if (status !== 0) throw new Error(`Vercel didn't take ${name}: ${(error?.message || stderr || '').replaceAll(value, '…').trim().slice(-400)}`);
  console.log(`Vercel: ${name} is set`);
}

if (live) {
  const key = (await askSecret('Paste the live key, sk_live_… or rk_live_… (it stays hidden), then press Enter: ')).replace(/[^A-Za-z0-9_]/g, '');
  if (!/^(sk|rk)_live_/.test(key)) stop('that isn\'t a live key. It starts with rk_live_ or sk_live_.');
  process.env.STRIPE_SECRET_KEY = key;
  const missing = [];
  for (const [name, method, path] of NEEDS) {
    await stripe(method, path, method === 'GET' ? { limit: 1 } : {}).catch(e => {
      if (e.status === 403) missing.push(name);
      else if (e.status !== 400) stop(e.message);
    });
  }
  if (missing.length) stop(`this key isn't allowed enough. Edit it at https://dashboard.stripe.com/apikeys and set:\n  ${missing.join('\n  ')}\nThen run this again.`);
  console.log('Key: has the permissions it needs');
  // a restricted key may not be allowed to see the account itself
  const account = await stripe('GET', 'account').catch(e => e.status === 403 ? null : stop(e.message));
  if (account) {
    const { settings, business_profile: about } = account;
    console.log(`
Account:     ${settings?.dashboard?.display_name || '(no name)'} (${account.id})
Public name: ${about?.name || '(none)'}
Statements:  ${settings?.payments?.statement_descriptor || '(none)'}
Can charge:  ${account.charges_enabled ? 'yes' : 'NO'}
Can pay out: ${account.payouts_enabled ? 'yes' : 'NO'}
`);
    if (!account.charges_enabled) stop('this account can\'t charge yet. Finish its setup at https://dashboard.stripe.com');
  } else console.log('\nThis key can\'t show which account it belongs to. Check in the dashboard that you copied it from the right one.\n');
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const yes = await ask.question('Set up memberships in this account? (y/n) ');
  ask.close();
  if (!/^y/i.test(yes.trim())) stop('nothing was changed');
} else if (!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY || '')) {
  stop('put STRIPE_SECRET_KEY=sk_test_… in .env.local first. A live key goes in with --live only.');
}

const products = (await stripe('GET', 'products', { active: true, limit: 100 })).data;
const prices = {};
for (const [tier, plan] of Object.entries(PLANS)) {
  const name = `frunk.store ${plan.name}`;
  const apps = tier === 'full' ? 'Every app on frunk.store, and new ones first.' : `${Object.keys(plan.apps).length} more apps on frunk.store.`;
  const product = products.find(p => p.metadata.frunk_tier === tier)
    ?? await stripe('POST', 'products', { name, description: apps, tax_code: TAX_CODE, metadata: { frunk_tier: tier } });
  const lookup_key = `frunk_${tier}_monthly`;
  const [old] = (await stripe('GET', 'prices', { lookup_keys: [lookup_key], active: true })).data;
  const price = old?.unit_amount === plan.usd * 100 ? old : await stripe('POST', 'prices', {
    product: product.id, currency: 'usd', unit_amount: plan.usd * 100, recurring: { interval: 'month' }, tax_behavior: 'exclusive',
    lookup_key, transfer_lookup_key: true, metadata: { frunk_tier: tier },
  });
  prices[tier] = { product: product.id, price: price.id };
  console.log(`${plan.name}: $${plan.usd} a month, ${product.id}, ${price.id}${price === old ? ' (already there)' : ''}`);
}

const configs = (await stripe('GET', 'billing_portal/configurations', { active: true, limit: 100 })).data;
const settings = {
  business_profile: { headline: 'Your frunk.store membership' },
  features: {
    customer_update: { enabled: false },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: 'at_period_end' },
    subscription_update: {
      enabled: true, default_allowed_updates: ['price'], proration_behavior: 'always_invoice',
      products: Object.values(prices).map(p => ({ product: p.product, prices: [p.price] })),
    },
  },
  metadata: { frunk_members: 1 },
};
const had = configs.find(c => c.metadata.frunk_members);
const config = await stripe('POST', `billing_portal/configurations${had ? `/${had.id}` : ''}`, settings);
if (!live) {
  console.log(`\nPut this in .env.local:\nSTRIPE_PORTAL_CONFIG=${config.id}`);
  process.exit();
}

// Opens a payment page as the site does and closes it again: it fails here,
// and not for the first buyer, when Managed Payments is off
try {
  const { id } = await stripe('POST', 'checkout/sessions', {
    mode: 'subscription', line_items: [{ price: prices.basic.price, quantity: 1 }], managed_payments: { enabled: true },
    success_url: 'https://frunk-apps.vercel.app/join/',
  });
  await stripe('POST', `checkout/sessions/${id}/expire`);
  console.log('Managed Payments: on');
} catch (e) {
  stop(`Stripe wouldn't open a payment page. Is Managed Payments on?\nhttps://dashboard.stripe.com/settings/managed-payments\n${e.message}`);
}

const hooks = (await stripe('GET', 'webhook_endpoints', { limit: 100 })).data.filter(h => h.url === WEBHOOK);
try {
  setOnVercel('STRIPE_SECRET_KEY', process.env.STRIPE_SECRET_KEY);
  setOnVercel('STRIPE_PORTAL_CONFIG', config.id);
  setOnVercel('STRIPE_MANAGED', '1');
  if (process.env.GEOAPIFY_KEY) setOnVercel('GEOAPIFY_KEY', process.env.GEOAPIFY_KEY);
  if (hooks.length && !process.argv.includes('--new-webhook')) console.log('Webhook: already there');
  else {
    // Stripe shows the secret this once, so a webhook whose secret didn't reach Vercel is of no use
    const hook = await stripe('POST', 'webhook_endpoints', { url: WEBHOOK, enabled_events: EVENTS, description: 'frunk.store memberships' });
    try { setOnVercel('STRIPE_WEBHOOK_SECRET', hook.secret); }
    catch (e) { await stripe('DELETE', `webhook_endpoints/${hook.id}`); throw e; }
    for (const old of hooks) await stripe('DELETE', `webhook_endpoints/${old.id}`);
    console.log(`Webhook: made, for ${WEBHOOK}`);
  }
} catch (e) {
  stop(`${e.message}\nRunning this again is safe.`);
}
console.log('\nDone. The next deploy of apps/ uses these settings.');
