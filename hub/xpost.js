// "Post to X" on the hub: a button at the end of the Recent row, for the app
// used last. It shows a code that opens /post/ on a phone, which has the post
// and does the rest with apps/api/x.js, so nobody types an X password on the
// car's screen. A phone that has the hub itself open goes straight there.

import { loadQr } from './padlink.js';

const NOT = new Set(['member', 'mydata']);   // nothing to tell X about
const PHONE = matchMedia('(pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 500px)');
const $ = id => document.getElementById(id);

let opts = null, open = false, from = null;

export const postSheetOpen = () => open;
export const canPost = app => !!app && !app.url && !app.unlisted && !NOT.has(app.id);

// o: { lang(), t(key, vars), appName(app) }
export function initPost(o) {
  if (opts) return;   // the hub's init runs again after a failed catalog load
  opts = o;
  $('postClose').addEventListener('click', close);
  $('postSheet').addEventListener('pointerdown', e => { if (e.target === $('postSheet')) close(); });
  document.addEventListener('keydown', e => { if (open && e.key === 'Escape') close(); });
}

export function postButton(app) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'post-btn', textContent: opts.t('postTitle') });
  b.dataset.app = app.id;
  b.setAttribute('aria-haspopup', 'dialog');
  b.addEventListener('click', () => show(app, b));
  return b;
}

async function show(app, button) {
  const link = `${location.origin}/post/?${new URLSearchParams({ app: app.id, l: opts.lang() })}`;
  if (PHONE.matches) { location.href = link; return; }
  open = true;
  from = button;
  $('postHow').textContent = opts.t('postHow', { app: opts.appName(app) });
  $('postStatus').textContent = '';
  $('postQr').replaceChildren();
  $('postSheet').hidden = false;
  $('postClose').focus();
  try {
    await loadQr();
  } catch {
    if (open) $('postStatus').textContent = opts.t('postError');
    return;
  }
  if (!open) return;
  const a = Object.assign(document.createElement('a'), { href: link, target: '_blank', rel: 'noopener', tabIndex: -1 });
  $('postQr').replaceChildren(a);
  new QRCode(a, { text: link, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M });
}

function close() {
  if (!open) return;
  open = false;
  $('postSheet').hidden = true;
  if (from?.isConnected) from.focus({ preventScroll: true });
}
