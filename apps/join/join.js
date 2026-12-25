// The membership page on a phone, opened by the QR code on a car's locked
// screen (_shared/members.js): pay for a plan, show a wallet that holds
// $FRUNK, or sign in with a member code or a gift code. Any of them opens the
// car's screen.
// After that it's where a member opens more screens and manages the plan.
//
//   ?link=<id>     the car screen that was scanned
//   ?from=<app>    someone joining on the device they play on; goes back there
//   ?done=<id>     back from Stripe's payment page
//   ?back=1        back from Stripe's portal

import { HOLD, PLANS } from '../_shared/plans.js';
import { base64, cancelled, findWallets, short, walletLinks } from '../_shared/wallets.js';

const $ = id => document.getElementById(id);
const PASS = 'frunk.phone';
const HUB = location.hostname === '127.0.0.1' ? `http://localhost:${Number(location.port) - 1}` : 'https://frunk.store';
const params = new URLSearchParams(location.search);
let link = params.get('link');      // null once its screen is open
const count = n => Math.ceil(n).toLocaleString('en-US');

// Back from Stripe in the same tab, the app to return to is still known
let from = params.get('from');
try { from ? sessionStorage.setItem('from', from) : from = sessionStorage.getItem('from'); } catch {}
if (!/^\w+$/.test(from || '')) from = null;

let pass = null;
try { pass = localStorage.getItem(PASS); } catch {}
function remember(p) {
  pass = p;
  try { p ? localStorage.setItem(PASS, p) : localStorage.removeItem(PASS); } catch {}
}

function say(text, ok) {
  $('msg').textContent = text;
  $('msg').className = ok ? 'ok' : '';
}

async function api(op, data) {
  let res;
  // an iPhone on iOS 15 has no AbortSignal.timeout, and goes without the limit
  try {
    res = await fetch(`/api/members?op=${op}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}), cache: 'no-store', signal: AbortSignal.timeout?.(30000),
    });
  } catch { throw new Error('No connection. Try again.'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || 'That didn\'t work. Try again.'), { status: res.status });
  return body;
}

// Runs a button's work, with every button off meanwhile
let busy = false;
async function work(fn) {
  if (busy) return;
  busy = true;
  const off = [...document.querySelectorAll('button:enabled')];
  off.forEach(b => { b.disabled = true; });
  try { await fn(); } catch (e) { say(e.message); } finally {
    off.forEach(b => { b.disabled = false; });
    busy = false;
  }
}

// ---------- the car's screen ----------

function screenNote(...parts) {
  $('screen').hidden = !parts.length;
  $('screen').replaceChildren(...parts);
}

async function greet() {
  if (!link) return;
  const r = await api('hello', { lid: link }).catch(() => null);
  if (r?.short) {
    screenNote('This opens the screen showing the code ', Object.assign(document.createElement('b'), { textContent: r.short }), '. Check that it\'s yours.');
  } else if (r) {
    link = null;
    screenNote('That screen\'s code has run out. Show a new one there and scan it.');
  }
}

function screenOpened() {
  link = null;
  screenNote();
  // reloading must not start over with a used code
  history.replaceState(null, '', location.pathname);
}

// ---------- someone who isn't a member ----------

for (const [tier, plan] of Object.entries(PLANS)) {
  $(`${tier}Name`).textContent = plan.name;
  $(`${tier}Usd`).textContent = `$${plan.usd}`;
  const names = Object.values(plan.apps).join(', ');
  $(`${tier}Apps`).textContent = tier === 'full' ? `Everything in ${PLANS.basic.name}, plus ${names}. New apps open here first.` : names + '.';
  const button = document.querySelector(`[data-plan="${tier}"]`);
  button.textContent = `Join ${plan.name} for $${plan.usd} a month`;
  button.onclick = () => work(async () => {
    say('Opening Stripe\'s payment page…', true);
    location.href = (await api('checkout', { tier, lid: link })).url;
  });
}

// $FRUNK isn't offered to Chinese readers, as on the hub
const offerHold = !/^zh/i.test(navigator.language || '');
$('hold').hidden = !offerHold;
$('mint').textContent = HOLD.mint;

async function showHold() {
  const now = await fetch('/api/members?op=hold').then(r => r.ok ? r.json() : null).catch(() => null);
  $('holdText').textContent = `${PLANS[HOLD.tier].name} is included while your wallet holds $${HOLD.usd} of $FRUNK${now ? `, about ${count(now.tokens)} right now` : ''}. ` +
    'Once you\'re in, only the number of tokens counts: you stay in while you keep them, even if the price falls.';
}

function showPlans() {
  $('plans').hidden = false;
  $('member').hidden = true;
  if (offerHold) showHold();
}

async function walletSignIn(signer) {
  say('Connecting to your wallet…', true);
  try {
    const address = await signer.connect();
    const { message } = await api('nonce', { address });
    say('Sign the message in your wallet.', true);
    const signature = base64(new Uint8Array(await signer.sign(message)));
    say('Checking your $FRUNK…', true);
    await signedIn(await api('wallet', { message, signature, lid: link }));
  } catch (e) {
    throw cancelled(e) ? new Error('You closed the wallet\'s request. Try again when you\'re ready.') : e;
  }
}

if (offerHold) {
  findWallets(wallets => {
    $('wallets').replaceChildren(...wallets.map(w => {
      const b = Object.assign(document.createElement('button'), { className: 'btn', type: 'button', textContent: w.name ? `Sign in with ${w.name}` : 'Sign in with your wallet' });
      b.onclick = () => work(() => walletSignIn(w.signer));
      return b;
    }));
    $('noWallet').hidden = !!wallets.length;
    Object.assign($('phantom'), { href: walletLinks().phantom });
    Object.assign($('solflare'), { href: walletLinks().solflare });
  });
}

$('codeForm').onsubmit = e => {
  e.preventDefault();
  work(async () => signedIn(await api('code', { code: $('code').value, lid: link })));
};

// A pass for this phone; the server has opened the scanned screen too
async function signedIn(r) {
  remember(r.pass);
  const opened = !!link;
  if (opened) screenOpened();
  await showMember();
  if (from) say(`You're in. ${PLANS[r.tier].name} is open.`, true);
  else say(opened ? 'You\'re in. The car\'s screen opens by itself.' : 'You\'re in. Scan the code on a locked app in your car to open its screen.', true);
}

// ---------- a member ----------

const hubPage = () => from ? `${HUB}/app/${from}` : HUB;
const date = ms => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

async function showMember() {
  let me;
  try { me = await api('me', { pass }); } catch (e) {
    if (e.status === 401) { remember(null); return showPlans(); }
    throw e;
  }
  if (!me.ok) {
    if (me.kind !== 'wallet') remember(null);
    showPlans();
    say(me.kind === 'wallet' ? `Your wallet holds ${count(me.tokens)} $FRUNK now. ${PLANS[HOLD.tier].name} needs ${count(me.need)}.`
      : me.kind === 'gift' ? 'Your gift membership has ended. Join to keep the apps open.'
      : 'Your membership has ended. Join again to open the apps.');
    return;
  }
  const card = me.kind === 'card', gift = me.kind === 'gift';
  $('plans').hidden = true;
  $('member').hidden = false;
  $('haveName').textContent = PLANS[me.tier].name;
  $('haveText').textContent = card ? 'Thank you for keeping frunk.store going.' : gift ? 'A gift from frunk.store. Enjoy the apps.' : 'Thank you for holding $FRUNK.';
  $('openScreen').hidden = !link;
  $('openScreen').textContent = from ? 'Open this screen' : 'Open the car\'s screen';
  // Someone on one device goes back to the app. Its frame has storage of its
  // own there, and gets its pass through the link like a car does.
  $('backToHub').hidden = !from || !!link;
  $('backToHub').href = hubPage();
  $('codeCard').hidden = !me.code;
  $('myCode').textContent = me.code || '';
  const facts = card ? [
    ['Plan', `${PLANS[me.tier].name}, $${PLANS[me.tier].usd} a month`],
    me.status === 'past_due' ? ['Payment', 'The last one failed. Change your card to keep your plan.'] : [me.ends ? 'Ends on' : 'Renews on', date(me.until)],
  ] : gift ? [
    ['Plan', `${PLANS[me.tier].name}, a gift`],
    me.forever ? ['Ends', 'Never'] : ['Ends on', date(me.until)],
  ] : [['Wallet', short(me.address)], ['Holds', me.tokens === undefined ? 'Can\'t check right now' : `${count(me.tokens)} $FRUNK`], ['Keep at least', `${count(me.need)} $FRUNK`]];
  facts.push(['Screens open', `${me.screens} of 5`]);
  $('facts').replaceChildren(...facts.flatMap(([k, v]) => [
    Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: v })]));
  $('upgrade').hidden = !card || me.tier === 'full' || me.ends;
  $('upgrade').textContent = `Change to ${PLANS.full.name}, $${PLANS.full.usd} a month`;
  $('manage').hidden = !card;
  $('clear').hidden = !me.screens;
  $('clear').textContent = me.screens === 1 ? 'Lock the open screen' : `Lock all ${me.screens} screens`;
}

$('openScreen').onclick = () => work(async () => {
  await api('approve', { pass, lid: link });
  screenOpened();
  if (from) { location.href = hubPage(); return; }
  await showMember();
  say('The car\'s screen opens by itself.', true);
});
$('copyCode').onclick = async () => {
  try { await navigator.clipboard.writeText($('myCode').textContent); say('Copied.', true); } catch { say('Hold the code to copy it.'); }
};
const portal = upgrade => work(async () => {
  say('Opening Stripe…', true);
  location.href = (await api('portal', { pass, upgrade })).url;
});
$('upgrade').onclick = () => portal(true);
$('manage').onclick = () => portal(false);
$('clear').onclick = () => work(async () => {
  await api('clear', { pass });
  await showMember();
  say('Locked. Scan a code to open a screen again.', true);
});
$('signOut').onclick = () => work(async () => {
  await api('leave', { pass });
  remember(null);
  showPlans();
  say('Signed out on this phone. Your car\'s screens stay open.', true);
});

// ---------- start ----------

for (const a of document.querySelectorAll('a[href^="https://frunk.store/"]')) a.href = a.href.replace('https://frunk.store', HUB);

// Back from paying: Stripe may need a moment to finish
async function finish(session) {
  say('Finishing your payment…', true);
  for (let tries = 0; ; tries++) {
    try {
      const r = await api('finish', { session, lid: link });
      history.replaceState(null, '', location.pathname + (link ? `?link=${link}` : ''));
      return signedIn(r);
    } catch (e) {
      if (e.status && e.status !== 409 && e.status !== 503 || tries >= 20) throw e;
      await new Promise(r => setTimeout(r, 3000));
    }
  }
}

async function start() {
  try {
    if (params.get('done')) return await finish(params.get('done'));
    await greet();
    if (pass) await showMember();
    else showPlans();
  } catch (e) {
    // No answer, which isn't a no. The plans would offer a member, or someone
    // back from paying, to pay a second time, so they get to ask again instead.
    const paid = params.get('done');
    if ((pass || paid) && (!e.status || e.status === 409 || e.status === 429 || e.status === 503)) {
      const why = !e.status ? 'No connection.' : e.status === 409 ? 'The payment hasn\'t gone through yet.' : e.message;
      say(paid ? `${why} You don't need to pay again: this page picks up where it stopped.` : why);
      $('retry').hidden = false;
      return;
    }
    showPlans();
    say(e.message);
  }
}
start();
$('retry').onclick = () => location.reload();
addEventListener('online', () => { if (!$('retry').hidden) location.reload(); });
// Back from a wallet app or Stripe's page with the browser's back button,
// where the page is as it was left
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
