// "Get games from phone", shared by Retro Console, Freedoom, Blasphemer,
// Adventure Games, Text Adventures and LibreQuake.
//
// The car opens a session on /api/transfer and shows a QR code with the
// session id and a fresh AES key in the #fragment. The phone uploads games
// encrypted with that key, big ones in pieces; this screen polls, downloads,
// decrypts, joins the pieces and hands each whole file to save().
//
// The page provides the panel's elements: #transfer (the overlay), #qr,
// #transferStatus, #received and #transferDone.

import { openPiece, toBase64Url } from './transfer.js';
import { cleanName } from './roms.js';

const $ = id => document.getElementById(id);

// app: which app the phone page checks files for ('retro', 'doom',
// 'heretic', 'adventure', 'text', 'quake', 'duke3d', 'fheroes2', 'tic80' or
// 'arcade').
// save(name, bytes): saves one file; resolves to its title, or null when it
// isn't a file this app plays. notPlayable() says why, after a null.
// onSaved(): called after each saved file. onClose(): called when the panel
// closes.
export function phonePanel({ app, save, onSaved, onClose = () => {}, notPlayable = () => 'not a game this plays' }) {
  // gen changes when the panel closes, so a code still being fetched is dropped.
  // waiting holds the pieces still to be taken: number -> times it wasn't there.
  // partial holds games still arriving: id -> { name, parts, got: [], item }.
  // done holds the ids of games already saved: a phone that retried an upload
  // can send a piece twice.
  const transfer = { session: null, key: null, stop: null, taken: 0, waiting: new Map(), timer: 0, busy: false, gen: 0, tries: 0, partial: new Map(), done: new Set() };

  async function api(op, params = {}, method = 'GET', signal) {
    const q = new URLSearchParams({ op, ...params });
    return fetch(`/api/transfer?${q}`, { method, cache: 'no-store', signal });
  }

  async function openTransfer() {
    const status = $('transferStatus');
    $('qr').replaceChildren();
    status.textContent = 'Getting a code…';
    const gen = transfer.gen;
    try {
      const raw = crypto.getRandomValues(new Uint8Array(32));
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      // a call that hangs on a weak signal counts as failed
      const res = await fetch('/api/transfer?op=open', { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.status);
      const session = await res.json();
      if (gen !== transfer.gen) {   // closed while waiting
        api('close', { sid: session.sid, token: session.token }, 'POST').catch(() => {});
        return;
      }
      transfer.session = session;
      transfer.key = key;
      transfer.stop = new AbortController();
      transfer.tries = 0;
      transfer.taken = 0;
      transfer.waiting.clear();
      // the last code ran out in the middle of these
      for (const { name, item } of transfer.partial.values()) {
        item.textContent = `${name}: only part of it arrived. Send it again.`;
        item.className = 'bad';
      }
      transfer.partial.clear();
      transfer.done.clear();
      const link = `${location.origin}/send/${app === 'retro' ? '' : `?app=${app}`}#${transfer.session.sid}.${toBase64Url(raw)}`;
      // The code is also a link, so the phone page can be tried on a computer;
      // the car's browser blocks new windows, so tapping it there does nothing
      const a = Object.assign(document.createElement('a'), { href: link, target: '_blank', rel: 'noopener' });
      $('qr').append(a);
      new QRCode(a, { text: link, width: 216, height: 216, correctLevel: QRCode.CorrectLevel.M });
      status.textContent = 'Waiting for your phone…';
      clearInterval(transfer.timer);
      transfer.timer = setInterval(pollTransfer, 2500);
    } catch (e) {
      if (gen !== transfer.gen) return;
      if (/\d{3}|unavailable/.test(String(e.message)) || e instanceof TypeError || e.name === 'TimeoutError') {
        // keeps trying while the panel is open, more slowly each time, so a
        // weak signal needs nothing from the player
        clearInterval(transfer.timer);
        transfer.session = null;
        status.textContent = 'Sending from a phone isn\'t available right now. Check the connection; trying again…';
        setTimeout(() => { if (gen === transfer.gen) openTransfer(); }, Math.min(60000, 5000 * 2 ** transfer.tries++));
      } else {
        status.textContent = String(e.message);
      }
    }
  }

  async function pollTransfer() {
    if (transfer.busy || !transfer.session || document.hidden) return;
    transfer.busy = true;
    const { sid, token } = transfer.session;
    // Closing the panel ends its requests, and one that hangs on a weak signal
    // counts as failed: either would keep the next poll from starting. (Safari
    // before 17.4 has no AbortSignal.any: there, only closing ends them.)
    const within = ms => AbortSignal.any?.([transfer.stop.signal, AbortSignal.timeout(ms)]) ?? transfer.stop.signal;
    try {
      const res = await api('poll', { sid }, 'GET', within(15000));
      if (sid !== transfer.session?.sid) return;                 // closed while waiting
      if (res.status === 410) { await openTransfer(); return; }   // expired: show a fresh code
      if (!res.ok) return;
      const { n } = await res.json();
      while (transfer.taken < n) transfer.waiting.set(++transfer.taken, 0);
      for (const [i, missed] of transfer.waiting) {
        if (sid !== transfer.session?.sid) return;
        // five minutes: a 2 MB piece takes nearly three at 100 kbit/s
        const file = await api('take', { sid, token, i }, 'GET', within(300000));
        // The server counts a piece before it has stored it, so one that isn't
        // there is asked for again on the next polls. One it turned away never comes.
        if (file.status === 404) {
          if (missed < 5) transfer.waiting.set(i, missed + 1); else transfer.waiting.delete(i);
          continue;
        }
        if (!file.ok) break;   // other errors retry
        // The server keeps a piece until it's confirmed here, so one that
        // drops on the way is taken again on the next poll
        let data;
        try {
          data = new Uint8Array(await file.arrayBuffer());
        } catch {
          if (sid === transfer.session?.sid) $('transferStatus').textContent = 'Weak signal. Trying again…';
          break;
        }
        transfer.waiting.delete(i);
        // a lost confirm only leaves the piece on the server until the code expires
        api('confirm', { sid, token, i }, 'POST').catch(() => {});
        await receive(data);
      }
    } catch {
      // offline for a moment; the next poll retries
    } finally {
      transfer.busy = false;
    }
  }

  function received(text, bad) {
    const item = document.createElement('li');
    item.textContent = text;
    if (bad) item.className = 'bad';
    $('received').prepend(item);
    return item;
  }

  async function receive(data) {
    let piece;
    try {
      piece = await openPiece(transfer.key, transfer.session.sid, data);
    } catch {
      received('A file that couldn\'t be opened', true);
      return;
    }
    const { name, id, part, parts, bytes } = piece;
    if (id && transfer.done.has(id)) return;
    let game = { name, parts, got: [bytes] };
    if (parts > 1) {
      game = transfer.partial.get(id) || { name, parts, got: [], item: received('') };
      game.got[part] = bytes;
      transfer.partial.set(id, game);
      const have = game.got.filter(Boolean).length;
      game.item.textContent = `${cleanName(name)}: receiving ${Math.round(100 * have / parts)}%`;
      game.item.className = 'busy';
      $('transferStatus').textContent = 'Receiving…';
      if (have < parts) return;
      transfer.partial.delete(id);
    }
    if (id) transfer.done.add(id);
    // It stopped halfway the first time and was sent again: that try isn't coming
    for (const p of transfer.partial.values()) if (p.name === name) { p.again = true; p.item.remove(); }
    const whole = new Uint8Array(game.got.reduce((n, b) => n + b.length, 0));
    game.got.reduce((at, b) => (whole.set(b, at), at + b.length), 0);
    const item = game.item || received('');
    item.textContent = `${cleanName(name)}: saving…`;
    item.className = 'busy';
    try {
      const title = await save(name, whole);
      if (title) navigator.storage?.persist?.().catch(() => {});   // so the browser doesn't clear the player's games to make room
      item.textContent = title || `${name}: ${notPlayable()}`;
      item.className = title ? '' : 'bad';
    } catch {
      item.textContent = `${name}: couldn't be saved`;
      item.className = 'bad';
    }
    // Done would lose what's still on its way
    const coming = transfer.waiting.size || [...transfer.partial.values()].some(p => !p.again);
    $('transferStatus').textContent = coming ? 'Receiving…' : 'Got it. Send more, or tap Done.';
    onSaved();
  }

  function show() {
    transfer.tries = 0;
    $('received').replaceChildren();
    $('transfer').hidden = false;
    openTransfer();
  }

  function close() {
    transfer.gen++;
    clearInterval(transfer.timer);
    const s = transfer.session;
    transfer.stop?.abort();
    transfer.session = transfer.key = null;
    transfer.partial.clear();
    if (s) api('close', { sid: s.sid, token: s.token }, 'POST').catch(() => {});
    $('transfer').hidden = true;
    onClose();
  }

  $('transferDone').onclick = close;
  return { show, close };
}
