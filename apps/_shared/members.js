// The membership lock: apps in a plan (plans.js) await memberGate() before
// they start, and it lets them through on a member's screen. Elsewhere it
// covers the page with how to become one.
//
// A phone does the paying or the wallet signing (apps/join): this screen
// shows a QR code, and gets a pass once the phone is done. The pass is kept
// in localStorage, so it's shared by every app on this origin, with what it
// opened at the last check. An app starts at once on a screen checked in the
// last two weeks, so it works with no connection too; the check itself runs
// behind it, at most every 10 minutes. A membership that has ended never
// stops a game being played: the next app opened finds the screen locked.
//
// This locks the pages, not the files: the engines and games are static
// files, and most of their source is public.

import { HOLD, PLANS, covers, tierOf } from './plans.js';
import { qr } from './qr.js';

const KEY = 'frunk.member';            // { pass, tier, kind, at }
const LINK = 'frunk.member.link';      // the code on show, so a reload doesn't lose a phone halfway through
const WHY = 'frunk.member.why';        // sessionStorage: why this screen just locked
const RECHECK = 10 * 60e3;
const OFFLINE = 14 * 86400e3;          // a screen not checked for this long needs a connection first
const POLL = 4000;

export const member = {
  get() { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } },
  set(v) {
    try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch {}
    tellHub();
  },
};

// The hub, on another origin, keeps the plan to leave the locks off its cards
export function tellHub() {
  if (parent !== window) parent.postMessage({ frunk: 'member', tier: member.get()?.tier ?? null }, '*');
}

export async function membersApi(op, data) {
  const res = await fetch(`/api/members?op=${op}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}), cache: 'no-store', signal: AbortSignal.timeout?.(15000),   // iOS 15 has no timeout()
  });
  return res.json();
}

// Asks whether this screen is still a member's. null: couldn't ask.
export async function recheck() {
  const m = member.get();
  if (!m) return null;
  const r = await membersApi('check', { pass: m.pass }).catch(() => null);
  if (r?.ok) member.set({ ...m, tier: r.tier, kind: r.kind, at: Date.now() });
  if (r?.ok === false) {
    member.set(null);
    try { sessionStorage.setItem(WHY, r.error); } catch {}
  }
  return r?.ok ?? null;
}

// Resolves once this screen may use the app
export async function memberGate(id) {
  const need = tierOf(id);
  if (!need) return;
  const m = member.get();
  const age = Date.now() - (m?.at || 0);
  if (m && covers(m.tier, need) && age < OFFLINE) {
    tellHub();
    if (age > RECHECK) recheck();
    return;
  }
  // a Basic screen may have gone Full since
  if (m && await recheck() && covers(member.get().tier, need)) return;
  const name = document.title.split(/ [·—-] /)[0] || 'This app';
  const box = document.createElement('section');
  box.id = 'memberLock';
  document.body.append(box);
  await joinPanel(box, { need, from: id, title: `${name} comes with ${PLANS[need].name}` });
  box.remove();
}

// ---------- the panel: a code to scan, and what it gets ----------

const STYLE = `
  #memberLock { position: fixed; inset: 0; z-index: 1000; overflow-y: auto; display: grid; place-items: center; padding: 68px 20px 20px; background: #0b0d10; }
  .mj, .mj * { box-sizing: border-box; }
  /* set in full, so an app's own styles don't carry over */
  .mj { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 26px; align-items: center; width: min(720px, 100%); color: #eef1f5;
    font: 400 16px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; letter-spacing: normal; text-align: left; text-transform: none; text-shadow: none; user-select: none; -webkit-user-select: none; }
  .mj h2 { margin: 0 0 12px; font: 700 23px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; letter-spacing: -.01em; color: #eef1f5; text-transform: none; text-wrap: balance; }
  .mj p { margin: 0; font-size: 15px; color: #aab2bf; }
  .mj-code { display: grid; place-items: center; width: 240px; height: 240px; border-radius: 18px; background: #fff; }
  .mj-code a { display: block; }
  .mj-code img, .mj-code canvas { display: block; width: 212px; height: 212px; image-rendering: pixelated; }
  .mj-code button { min-height: 56px; padding: 10px 18px; border: 0; border-radius: 12px; background: #15181d; color: #eef1f5; font: 600 16px/1.2 system-ui, sans-serif; cursor: pointer; }
  .mj-short { margin: 10px 0 0 !important; text-align: center; }
  .mj-short b { color: #eef1f5; font-variant-numeric: tabular-nums; letter-spacing: .08em; }
  .mj-plans { display: grid; gap: 8px; margin: 0 0 14px; padding: 0; list-style: none; }
  .mj-plans li { display: grid; grid-template-columns: 74px minmax(0, 1fr); gap: 2px 14px; align-items: baseline; padding: 11px 14px; border-radius: 14px; background: #15181d; border: 1px solid #262b34; font-size: 15px; color: #c3cad6; }
  .mj-plans li.mj-off { opacity: .45; }
  .mj-plans b { font-size: 17px; color: #ffb547; }
  .mj-plans strong { font-weight: 600; color: #eef1f5; }
  .mj-status { min-height: 21px; margin: 0 0 4px !important; color: #eef1f5 !important; font-weight: 600; }
  .mj .mj-fine { font-size: 13px; }
  .mj-here { min-height: 48px; margin: 12px 0 0; padding: 8px 16px; border: 1px solid #262b34; border-radius: 12px; background: transparent; color: #eef1f5; font: 600 15px/1.2 system-ui, sans-serif; cursor: pointer; }
  .mj-here:disabled { opacity: .5; }
  .mj button:focus-visible { outline: 3px solid #ffb547; outline-offset: 2px; }
  /* a phone: it can't scan itself */
  @media (max-width: 620px) {
    .mj { grid-template-columns: 1fr; }
    .mj-scan, .mj .mj-fine, .mj .mj-phone { display: none; }
    .mj-here { width: 100%; min-height: 54px; background: #ffb547; border-color: transparent; color: #111418; font-size: 17px; }
  }
`;

function el(tag, props = {}, ...children) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
}

// $FRUNK isn't offered to Chinese readers, as on the hub
const offerHold = () => !/^zh/i.test(navigator.language || '');

const about = {
  basic: () => `${Object.keys(PLANS.basic.apps).length} more games`,
  full: () => 'every app, and new ones first',
};

const keep = link => { try { link ? localStorage.setItem(LINK, JSON.stringify(link)) : localStorage.removeItem(LINK); } catch {} };
// The code from before a reload, or from before this device went to the
// membership page and came back. The server gives a scanned code an hour.
function kept() {
  try {
    const link = JSON.parse(localStorage.getItem(LINK));
    return link && Date.now() < link.until + 3600e3 ? link : null;
  } catch { return null; }
}

// Fills box with the panel and resolves when a phone has opened this screen
// to the plan needed (any plan when need is empty). from is the app to come
// back to for someone who joins on this device.
export function joinPanel(box, { need = null, from, title }) {
  if (!document.getElementById('mjStyle')) document.head.append(el('style', { id: 'mjStyle', textContent: STYLE }));
  let why = null;
  try { why = sessionStorage.getItem(WHY); sessionStorage.removeItem(WHY); } catch {}
  const code = el('div', { className: 'mj-code' });
  const short = el('p', { className: 'mj-short' });
  const status = el('p', { className: 'mj-status' });
  status.setAttribute('aria-live', 'polite');
  const here = el('button', { className: 'mj-here', type: 'button', textContent: 'Join on this device', disabled: true });
  const plans = el('ul', { className: 'mj-plans' }, ...Object.entries(PLANS).map(([tier, plan]) =>
    el('li', { className: covers(tier, need ?? tier) ? '' : 'mj-off' }, el('b', { textContent: plan.name }),
      el('span', {}, el('strong', { textContent: `$${plan.usd} a month` }), `, ${about[tier]()}`,
        ...(tier === HOLD.tier && offerHold() ? [el('br'), 'or free while you hold ', el('strong', { textContent: `$${HOLD.usd} of $FRUNK` })] : [])))));
  box.replaceChildren(el('div', { className: 'mj' },
    el('div', { className: 'mj-scan' }, code, short),
    el('div', {}, el('h2', { textContent: title }), plans, status,
      el('p', { className: 'mj-fine', textContent: 'Scan the code with your phone to join, or to open this screen if you\'re a member. Cancel any time.' }), here)));
  const say = (text, phone) => { status.textContent = text; status.classList.toggle('mj-phone', !!phone); };

  return new Promise(resolve => {
    let timer = 0;
    const later = (fn, ms) => { clearTimeout(timer); timer = setTimeout(fn, ms); };

    // A screen that has a pass opens without a code once its member goes
    // Full, or once there's a connection to check it with
    const opens = async () => {
      if (!member.get() || !await recheck() || !covers(member.get().tier, need)) return false;
      keep(null);   // a later lock starts with a new code
      return true;
    };

    async function fresh() {
      if (!box.isConnected) return;   // gone back from it, with no connection
      if (need && await opens()) return resolve();
      say(why || 'Getting a code…');
      let link = kept();
      const old = !!link;
      if (!link) {
        link = await membersApi('open').catch(() => null);
        if (!link?.lid) {
          say(link?.error || 'No connection. Trying again…');
          return later(fresh, 10000);
        }
        link.until = Date.now() + link.ttl * 1000;
        keep(link);
      }
      await qr(code, `${location.origin}/join/?link=${link.lid}`, 212).catch(() => {});
      short.replaceChildren('Code ', el('b', { textContent: link.short }));
      here.disabled = false;
      here.onclick = () => {
        // the hub's frame can't open pages itself
        if (parent !== window) parent.postMessage({ frunk: 'join', lid: link.lid, from }, '*');
        else location.href = `/join/?link=${link.lid}&from=${from}`;
      };
      if (!why) say('Waiting for your phone…', true);
      why = null;
      let seen = false, asked = 0;

      const ask = async () => {
        if (!box.isConnected) return;
        if (document.hidden) return later(ask, POLL);
        const r = await membersApi('poll', link).catch(() => null);
        if (r?.ok) {
          keep(null);
          const had = member.get()?.pass;
          member.set({ pass: r.pass, tier: r.tier, kind: r.kind, at: Date.now() });
          // or this screen's old pass goes on counting as one more open screen
          if (had && had !== r.pass) membersApi('leave', { pass: had }).catch(() => {});
          if (covers(r.tier, need ?? r.tier)) return resolve();
          why = `This screen has ${PLANS[r.tier].name} now. This app needs ${PLANS[need].name}.`;
          return fresh();
        }
        if (r?.ok === false) { keep(null); why = r.error; return fresh(); }
        if (r?.seen && !seen) { seen = true; say('Phone connected. Finish there.', true); }
        if (seen && need && ++asked % 5 === 0 && await opens()) return resolve();
        if (r?.expired && old) { keep(null); return fresh(); }
        // Nobody scanned it: stop asking until someone wants a new one
        if (r?.expired || (!seen && Date.now() > link.until)) {
          keep(null);
          here.disabled = true;
          const again = el('button', { type: 'button', textContent: 'Show a new code' });
          again.onclick = fresh;
          code.replaceChildren(again);
          short.replaceChildren();
          return say('The code has run out.');
        }
        later(ask, POLL);
      };
      ask();
    }
    fresh();
  });
}
