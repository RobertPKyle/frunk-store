// Checks the membership API against the pretend Stripe and made-up wallets,
// with no browser. The dev server must be running with them:
//
//   FRUNK_FAKE=1 npm run dev      and then      npm run test:members
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';

const APPS = process.env.APPS_BASE || 'http://127.0.0.1:5174';
let ip = 1;
const call = async (op, body, method = 'POST') => {
  const res = await fetch(`${APPS}/api/members?op=${op}`, {
    method, headers: { 'Content-Type': 'application/json', 'x-real-ip': `10.0.0.${ip}` }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  });
  return { status: res.status, ...(await res.json()) };
};
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes) {
  let n = BigInt('0x' + Buffer.from(bytes).toString('hex')), s = '';
  for (; n > 0n; n /= 58n) s = ALPHABET[Number(n % 58n)] + s;
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}
function newWallet() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { address: base58(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)), sign: text => sign(null, Buffer.from(text), privateKey).toString('base64') };
}
async function signIn(wallet, lid, by = wallet) {
  const { message } = await call('nonce', { address: wallet.address });
  return call('wallet', { message, signature: by.sign(message), lid });
}
async function pay(tier, { lid, stay } = {}) {
  const { url } = await call('checkout', { tier, lid });
  const res = await fetch(url + (stay ? '?stay=1' : ''), { method: 'POST', redirect: 'manual' });
  const back = res.headers.get('location');
  return back ? new URL(back).searchParams : null;
}
const inPortal = async (pass, what, upgrade) => {
  const { url } = await call('portal', { pass, upgrade });
  await fetch(url, { method: 'POST', body: new URLSearchParams({ do: what }), redirect: 'manual' });
};
const car = () => call('open');

let failed = 0;
async function check(name, fn) {
  ip++;
  try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, '\n    ', e.message); }
}

const probe = await call('dev-wallet', {}).catch(() => null);
if (!probe?.ok) { console.error('start the dev server with FRUNK_FAKE=1 first'); process.exit(2); }

await check('paying opens the car that was scanned, once', async () => {
  const c = await car();
  assert.deepEqual((await call('poll', c)).seen, false);
  assert.equal((await call('hello', { lid: c.lid })).short, c.short);
  assert.equal((await call('poll', c)).seen, true);
  const back = await pay('basic', { lid: c.lid });
  const phone = await call('finish', { session: back.get('done'), lid: back.get('link') });
  assert.equal(phone.tier, 'basic');
  const open = await call('poll', c);
  assert.equal(open.tier, 'basic');
  assert.equal((await call('poll', c)).pass, open.pass, 'the same pass when asked again');
  assert.equal((await call('check', { pass: open.pass })).ok, true);
  const me = await call('me', { pass: phone.pass });
  assert.equal(me.kind, 'card');
  assert.equal(me.screens, 1, 'the webhook and the page together made one pass');
  assert.match(me.code, /^([2-9A-HJKMNP-TV-Z]{4}-?){3}$/);
});

await check('a phone that never comes back from Stripe still opens the car', async () => {
  const c = await car();
  await pay('full', { lid: c.lid, stay: true });
  assert.equal((await call('poll', c)).tier, 'full');
});

await check('an unpaid checkout opens nothing', async () => {
  const c = await car();
  const { url } = await call('checkout', { tier: 'full', lid: c.lid });
  const r = await call('finish', { session: url.split('/').pop(), lid: c.lid });
  assert.equal(r.status, 409);
  assert.equal((await call('poll', c)).pass, undefined);
  assert.equal((await call('finish', { session: 'cs_test_nothing_like_it' })).status, 400);
  assert.equal((await call('checkout', { tier: 'constructor' })).status, 400);
});

await check('the car\'s secret is needed to collect its pass', async () => {
  const c = await car();
  await pay('full', { lid: c.lid });
  assert.equal((await call('poll', { lid: c.lid, secret: 'x'.repeat(32) })).expired, true);
  assert.equal((await call('poll', { lid: c.lid })).expired, true);
});

await check('going Full, cancelling at the month\'s end, and cancelling now', async () => {
  const back = await pay('basic');
  const { pass } = await call('finish', { session: back.get('done') });
  const c = await car();
  await call('approve', { pass, lid: c.lid });
  const { pass: screen } = await call('poll', c);
  await inPortal(pass, 'upgrade', true);
  assert.equal((await call('check', { pass: screen })).tier, 'full');
  await inPortal(pass, 'end');
  const me = await call('me', { pass });
  assert.equal(me.ends, true);
  assert.equal(me.ok, true, 'paid until the month ends');
  await inPortal(pass, 'stop');
  const gone = await call('check', { pass: screen });
  assert.equal(gone.ok, false);
  assert.match(gone.error, /ended/);
  assert.equal((await call('approve', { pass, lid: (await car()).lid })).status, 403);
});

await check('a member code signs another phone in', async () => {
  const back = await pay('basic');
  const first = await call('finish', { session: back.get('done') });
  const { code } = await call('me', { pass: first.pass });
  const c = await car();
  const second = await call('code', { code: ` ${code.toLowerCase().replaceAll('-', ' ')}`, lid: c.lid });
  assert.equal(second.tier, 'basic');
  assert.equal((await call('poll', c)).tier, 'basic');
  assert.equal((await call('code', { code: 'AAAA-AAAA-AAAA' })).status, 404);
  for (let i = 0; i < 10; i++) await call('code', { code: 'AAAA-AAAA-AAAA' });
  assert.equal((await call('code', { code })).status, 429);
});

await check('a car\'s pass can\'t manage the membership', async () => {
  const back = await pay('basic');
  const { pass } = await call('finish', { session: back.get('done') });
  const c = await car();
  await call('approve', { pass, lid: c.lid });
  const { pass: screen } = await call('poll', c);
  for (const op of ['portal', 'me', 'approve', 'clear']) assert.equal((await call(op, { pass: screen, lid: c.lid })).status, 401, op);
  await call('clear', { pass });
  assert.equal((await call('check', { pass: screen })).ok, false);
});

await check('the sixth screen pushes out the first', async () => {
  const back = await pay('full');
  const { pass } = await call('finish', { session: back.get('done') });
  const opened = [];
  for (let i = 0; i < 6; i++) {
    const c = await car();
    await call('approve', { pass, lid: c.lid });
    opened.push((await call('poll', c)).pass);
    await new Promise(r => setTimeout(r, 5));
  }
  const ok = await Promise.all(opened.map(async p => (await call('check', { pass: p })).ok));
  assert.deepEqual(ok, [false, true, true, true, true, true]);
});

await check('a wallet with $100 of $FRUNK opens Full, and less doesn\'t', async () => {
  await call('dev-wallet', { price: 0.0005 });   // $100 is 200,000
  const w = newWallet(), c = await car();
  await call('dev-wallet', { address: w.address, tokens: 150000 });
  const no = await signIn(w, c.lid);
  assert.equal(no.status, 403);
  assert.match(no.error, /holds 150,000 .* about 200,000/);
  assert.equal((await call('poll', c)).pass, undefined);
  await call('dev-wallet', { address: w.address, tokens: 200000 });
  assert.equal((await signIn(w, c.lid)).tier, 'full');
  assert.equal((await call('poll', c)).kind, 'wallet');
  assert.equal((await call('hold', null, 'GET')).tokens, 200000);
});

await check('a holder stays in while the tokens stay, whatever the price does', async () => {
  await call('dev-wallet', { price: 0.0005 });
  const w = newWallet();
  await call('dev-wallet', { address: w.address, tokens: 200000 });
  const { pass } = await signIn(w);
  await call('dev-wallet', { price: 0.00005 });
  assert.equal((await call('check', { pass })).ok, true, 'price down 10x');
  await call('dev-wallet', { address: w.address, tokens: 199000 });
  const out = await call('check', { pass });
  assert.equal(out.ok, false, 'sold some while down');
  assert.match(out.error, /199,000/);
  await call('dev-wallet', { price: 0.0005, address: w.address, tokens: 200000 });
  assert.equal((await call('check', { pass })).ok, true, 'bought back');
  await call('dev-wallet', { price: 0.005, address: w.address, tokens: 20000 });
  assert.equal((await call('check', { pass })).ok, true, 'price up 10x, sold all but $100');
  await call('dev-wallet', { address: w.address, tokens: 0 });
  assert.equal((await call('check', { pass })).ok, false);
  await call('dev-wallet', { price: 0.0005 });
});

await check('a holder\'s screen that locked no longer counts as open', async () => {
  const w = newWallet();
  await call('dev-wallet', { price: 0.0005, address: w.address, tokens: 200000 });
  const phone = await signIn(w);
  for (let i = 0; i < 2; i++) {
    await call('dev-wallet', { address: w.address, tokens: 200000 });
    const c = await car();
    await call('approve', { pass: phone.pass, lid: c.lid });
    const { pass } = await call('poll', c);
    assert.equal((await call('me', { pass: phone.pass })).screens, 1);
    await call('dev-wallet', { address: w.address, tokens: 5 });
    assert.equal((await call('check', { pass })).ok, false);
  }
});

await check('a signature must be the wallet\'s own, on this site\'s message, once', async () => {
  const w = newWallet(), thief = newWallet();
  await call('dev-wallet', { address: w.address, tokens: 1e6 });
  assert.equal((await signIn(w, undefined, thief)).status, 403);
  const { message } = await call('nonce', { address: w.address });
  const signature = w.sign(message);
  const changed = message.replace(w.address, thief.address);
  assert.equal((await call('wallet', { message: changed, signature: thief.sign(changed) })).status, 410);
  const again = (await call('nonce', { address: w.address })).message;
  assert.equal((await call('wallet', { message: again, signature: w.sign(again) })).tier, 'full');
  assert.equal((await call('wallet', { message: again, signature: w.sign(again) })).status, 410, 'used twice');
  assert.equal((await call('wallet', { message, signature })).status, 410, 'its nonce went with the changed message');
});

await check('a webhook needs Stripe\'s signature, and a recent one', async () => {
  const raw = JSON.stringify({ type: 'customer.subscription.updated', data: { object: { id: 'sub_x', metadata: {} } } });
  const send = (t, secret) => fetch(`${APPS}/api/stripe`, {
    method: 'POST', body: raw, headers: { 'Stripe-Signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` },
  }).then(r => r.status);
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await send(now, 'whsec_stub'), 200);
  assert.equal(await send(now, 'whsec_other'), 400);
  assert.equal(await send(now - 3600, 'whsec_stub'), 400);
  assert.equal((await fetch(`${APPS}/api/stripe`, { method: 'POST', body: raw })).status, 400);
});

await check('a gift code opens its plan from the first time it\'s typed, for its days', async () => {
  const g = await call('dev-gift', { tier: 'full', days: 30, note: 'test' });
  const c = await car();
  const phone = await call('code', { code: g.code.toLowerCase().replaceAll('-', ' '), lid: c.lid });
  assert.equal(phone.tier, 'full');
  assert.equal((await call('poll', c)).kind, 'gift');
  const me = await call('me', { pass: phone.pass });
  assert.equal(me.kind, 'gift');
  assert.equal(me.code, undefined, 'a gift code isn\'t shown back');
  const days = (me.until - Date.now()) / 86400e3;
  assert.ok(days > 29.99 && days <= 30, `ends in ${days} days`);
  const other = await call('code', { code: g.code });
  assert.equal((await call('me', { pass: other.pass })).until, me.until, 'a second phone doesn\'t restart the days');
});

await check('a gift ends by itself, and a master code doesn\'t', async () => {
  const brief = await call('dev-gift', { tier: 'basic', days: 1 / 86400 });   // one second
  const { pass } = await call('code', { code: brief.code });
  assert.equal((await call('check', { pass })).tier, 'basic');
  await new Promise(r => setTimeout(r, 1200));
  assert.equal((await call('check', { pass })).ok, false);
  assert.equal((await call('me', { pass })).ok, false);
  assert.equal((await call('code', { code: brief.code })).status, 403);
  const master = await call('dev-gift', { forever: true, note: 'master' });
  const me = await call('me', { pass: (await call('code', { code: master.code })).pass });
  assert.equal(me.tier, 'full');
  assert.equal(me.forever, true);
});

await check('taking a gift back signs out its phones and screens', async () => {
  const g = await call('dev-gift', {});
  const c = await car();
  const phone = await call('code', { code: g.code, lid: c.lid });
  const screen = (await call('poll', c)).pass;
  assert.equal((await call('dev-gift', { revoke: g.id.slice(0, 8) })).gift.id, g.id);
  assert.equal((await call('check', { pass: screen })).ok, false);
  assert.equal((await call('me', { pass: phone.pass })).status, 401);
  assert.equal((await call('code', { code: g.code })).status, 404);
});

console.log(failed ? `\n${failed} failed` : '\nall membership checks passed');
process.exit(failed ? 1 : 0);
