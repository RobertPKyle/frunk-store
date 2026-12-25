// The table: draws the game, takes taps and drags, and keeps the clock, the
// statistics and the settings. The rules live in one module per game (see
// core.js); the game is saved after every move, so reopening the app carries
// on from the same card.
import { installCards, sound, shortName, cardName, newSeed, BACKS } from '../_shared/cards.js';
import { memberGate } from '../_shared/members.js';
import * as core from './core.js';
import { GAMES, ORDER, TIP, statKey, optionName, STAT_KEYS } from './games.js';
import { layout } from './layout.js';
import { randomDeal, MAX_DEAL } from './freecell.js';

await memberGate('solitaire');

const GAME_KEY = 'frunk.solitaire.game', PREFS_KEY = 'frunk.solitaire.prefs', STATS_KEY = 'frunk.solitaire.stats';
const $ = id => document.getElementById(id);
const load = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
const setHTML = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };
const still = matchMedia('(prefers-reduced-motion: reduce)');

const prefs = { fourColor: false, back: 'blue', sound: true, auto: true, deal: '', ...load(PREFS_KEY) };
const stats = load(STATS_KEY) || {};

let s = loadGame();
let G = s && GAMES[s.game].rules;

const board = $('board');
let W = 0, H = 0;           // the board's size, from a ResizeObserver: never read during a move
let L = null;               // the last layout
const els = new Map();      // card number -> its element
const where = new Map();    // card number -> its place in the last layout
let sel = null;             // Pyramid: the card picked first, { pile, i, options }
let marked = null;          // the hint on show: { ids: Set, pile }
let advice;                 // the hint for this position, worked out after each move (undefined: not yet)
let ending;                 // the moves that finish the game from here, or null
let press = null;           // the pointer now down on the board

function loadGame() {
  const g = load(GAME_KEY);
  if (!g || g.v !== core.VERSION || !GAMES[g.game] || !g.piles || !Array.isArray(g.undo)) return null;
  return g;
}

// Saved after every move. A game with a very long undo list that won't fit
// gives up its oldest steps rather than not being saved.
let written = null;   // the game as this page last saved it
function save() {
  if (!s) return;
  for (;;) {
    const json = JSON.stringify(s);
    try {
      localStorage.setItem(GAME_KEY, json);
      written = json;
      return;
    } catch {
      if (s.undo.length <= 10) return;
      s.undo.splice(0, s.undo.length >> 1);
    }
  }
}
// The clock's saves between moves, and the last one on leaving, only write
// over the game this page saved: something else may have put another there
// since (a backup restored by My Data)
function saveTime() {
  try { if (s && localStorage.getItem(GAME_KEY) === written) save(); } catch {}
}
try { if (s) written = localStorage.getItem(GAME_KEY); } catch {}
const savePrefs = () => store(PREFS_KEY, prefs);
const saveStats = () => store(STATS_KEY, stats);

const record = key => (stats[key] ??= { played: 0, won: 0, best: 0, streak: 0, top: 0 });
const keyOf = g => statKey(g.game, g.opt);

function fmt(ms) {
  const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

// ---------- the clock ----------

// The clock runs from the first move until the win, while the table is on
// screen. clock() banks the time so far; it's called before anything that
// could stop or start it.
let tickAt = performance.now(), ticks = 0;
const sheetOpen = () => ['start', 'rules', 'stats', 'settings'].some(id => !$(id).hidden);
const running = () => !!s && s.counted && !s.over && !document.hidden && !sheetOpen();
function clock() {
  const now = performance.now();
  if (running()) s.time += now - tickAt;
  tickAt = now;
}
function showClock() {
  const t = fmt(s ? s.time : 0);
  if ($('time')._t !== t) { $('time')._t = t; $('time').textContent = t; }
}
setInterval(() => {
  clock();
  showClock();
  // now and then, so a closed app doesn't lose much time
  if (running() && ++ticks % 20 === 0) saveTime();
}, 500);
// On coming back the clock starts from now: a hidden page's timers are slowed
// or stopped, so the last tick can be a long time ago
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clock(); saveTime(); } else tickAt = performance.now();
});
addEventListener('pagehide', () => { clock(); saveTime(); });
// The hub's Apps button unloads this page. The hub asks first, so the clock
// can be saved; it waits up to a second.
addEventListener('message', e => {
  if (e.source !== parent || e.data?.frunk !== 'close') return;
  clock();
  saveTime();
  e.source.postMessage({ frunk: 'closed' }, e.origin);
});
if (parent !== window) parent.postMessage({ frunk: 'save-on-close' }, '*');

// ---------- drawing ----------

function flags(c) {
  let f = '';
  if (marked?.ids.has(c.id)) f += ' hint';
  if (sel) {
    if (sel.pile === c.pile && c.i === s.piles[c.pile].length - 1) f += ' sel';
    else if (sel.options.includes(c.pile) && c.i === s.piles[c.pile].length - 1) f += ' opt';
  }
  if (s.game === 'pyramid' && c.pile[0] === 'p' && !G.canLift(s, c.pile, 0)) f += ' dim';
  if (c.hide) f += ' gone';
  return f;
}

// Slides a card from where it was to where it is now. The card's own
// transform already says the end, so a dropped animation changes nothing.
function slide(el, from, to, delay) {
  if (still.matches) return;
  el._anim?.cancel();
  el.style.zIndex = 300 + el._z;
  const a = el.animate([{ transform: from }, { transform: to }], { duration: 200, delay, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards' });
  el._anim = a;
  const end = () => { if (el._anim === a) { el._anim = null; el.style.zIndex = el._z; } };
  a.onfinish = end;
  a.oncancel = end;
}
// A card turning face up where it lies: a quick squeeze through edge-on
function turn(el, at, delay) {
  if (still.matches || el._anim) return;
  el.animate([{ transform: `${at} scaleX(.05)` }, { transform: at }], { duration: 160, delay, easing: 'ease-out', fill: 'backwards' });
}

// Puts every card where the layout says. anim: { delays: Map } slides the
// cards that moved; without it they jump (a resize, a fresh deal).
function render(anim = null) {
  if (!s || !W) return;
  L = layout(s, W, H);
  if (board._cw !== L.cw) { board._cw = L.cw; board.style.setProperty('--cw', `${L.cw}px`); }
  const slotHTML = L.slots.map(t => `<div class="slot k-${t.kind}${marked?.pile === t.pile ? ' hint' : ''}" data-pile="${t.pile}" style="transform:translate(${t.x}px,${t.y}px)"></div>`).join('');
  setHTML($('slots'), slotHTML);
  setHTML($('labels'), L.labels.map(t => `<div class="label${t.pill ? ' pill' : ''}" style="width:${t.w}px;transform:translate(${t.x}px,${t.y}px)"><span>${t.text}</span></div>`).join(''));
  where.clear();
  const seen = new Set();
  for (const c of L.cards) {
    seen.add(c.id);
    where.set(c.id, c);
    let el = els.get(c.id);
    if (!el) {
      el = document.createElement('i');
      el.dataset.id = c.id;
      el._z = -1;
      board.append(el);
      els.set(c.id, el);
    }
    const cls = `card c${c.id % 52}${c.up ? '' : ' down'}${flags(c)}`;
    const turned = el._cls !== undefined && el._up === false && c.up;
    if (el._cls !== cls) {
      el.className = cls;
      el._cls = cls;
      if (el._up !== c.up) el.setAttribute('aria-label', c.up ? cardName(c.id) : 'face down');
      el._up = c.up;
    }
    if (el.dataset.pile !== c.pile) el.dataset.pile = c.pile;
    if (el._z !== c.z) {
      el._z = c.z;
      if (!el._anim) el.style.zIndex = c.z;
    }
    const pos = `translate(${c.x}px,${c.y}px)`;
    const delay = anim?.delays?.get(c.id) ?? 0;
    if (el._pos !== pos) {
      const from = el._pos;
      el.style.transform = pos;
      el._pos = pos;
      if (anim && from) slide(el, from, pos, delay);
    } else if (anim && turned) turn(el, pos, delay);
  }
  for (const [id, el] of els) if (!seen.has(id)) { el.remove(); els.delete(id); }
  showRail();
}

function showRail() {
  const g = GAMES[s.game];
  const opt = s.game === 'freecell' ? `Deal ${s.seed}` : optionName(s.game, s.opt);
  if ($('gameName')._t !== g.name) { $('gameName')._t = g.name; $('gameName').textContent = g.name; }
  if ($('gameOpt')._t !== opt) { $('gameOpt')._t = opt; $('gameOpt').textContent = opt; }
  const moves = `${s.moves} ${s.moves === 1 ? 'move' : 'moves'}`;
  if ($('moves')._t !== moves) { $('moves')._t = moves; $('moves').textContent = moves; }
  $('undoBtn').disabled = !s.undo.length || s.over === 'won';
  $('hintBtn').disabled = !!s.over;
  showClock();
}

// The deal: every card flies out from the stock, a few at a time
function dealIn() {
  if (still.matches || !L) return;
  const from = L.cards.find(c => c.pile === 'stock') || { x: L.cards[0].x, y: L.cards[0].y };
  const gap = Math.min(14, 650 / L.cards.length);
  const order = [...L.cards].sort((a, b) => (a.pile === 'stock') - (b.pile === 'stock') || a.y - b.y || a.x - b.x);
  order.forEach((c, k) => {
    if (c.pile === 'stock') return;
    slide(els.get(c.id), `translate(${from.x}px,${from.y}px)`, `translate(${c.x}px,${c.y}px)`, k * gap);
  });
}

// ---------- notes at the foot of the board ----------

let noteTimer = 0, notePinned = false;
// A line with buttons: [[label, fn, quiet], ...]. ms 0 keeps it up until the next move.
function note(text, buttons = [], ms = 3200) {
  clearTimeout(noteTimer);
  const box = $('note');
  box.innerHTML = `<p>${text}</p>${buttons.map(([label, , quiet], k) => `<button type="button" data-k="${k}"${quiet ? ' class="quiet"' : ''}>${label}</button>`).join('')}`;
  box.classList.toggle('bare', !buttons.length);
  box._buttons = buttons;
  box.hidden = false;
  notePinned = !ms;
  // a pinned note it took the place of comes back
  if (ms) noteTimer = setTimeout(() => { hideNote(); think(); }, ms);
}
function hideNote() {
  clearTimeout(noteTimer);
  $('note').hidden = true;
  notePinned = false;
}
$('note').addEventListener('click', e => {
  const b = e.target.closest('[data-k]');
  if (b) $('note')._buttons[b.dataset.k][1]();
});

// After a move, once the screen has caught up: is there a way on, or a
// finish to offer? Worked out late so a tap answers first.
function think() {
  requestAnimationFrame(() => setTimeout(() => {
    if (!s || s.over) return;
    if (advice === undefined) advice = G.hint(s);
    if (ending === undefined) ending = core.finishes(G, s);
    if (ending?.length) note('Every card left can go up by itself.', [['Finish', finish]], 0);
    else if (advice === null) note('No useful move found.', [['Undo', undo, true], ['New deal', () => newDeal(true)]], 0);
    else if (notePinned) hideNote();
  }, 0));
}

// ---------- moves ----------

// The card numbers in each pile, to see what a move changed
function placeOf() {
  const m = new Map();
  for (const id in s.piles) for (const c of s.piles[id]) m.set(c, id);
  return m;
}

// Plays one move with whatever goes up by itself after it, as one step of
// undo. Returns false if the move did nothing (an empty stock).
function play(move) {
  clock();
  hideHint();
  sel = null;
  const before = placeOf();
  const after = [];       // cards moved by the automatic moves, in order
  let r;
  core.record(s, () => {
    s.moves++;
    r = core.apply(G, s, move);
    if (r === false || !prefs.auto) return;
    for (let m, n = 0; n < 60 && (m = G.safe(s)); n++) {
      after.push(s.piles[m.pile][m.i]);
      core.apply(G, s, m);
    }
  });
  if (r === false) { core.undo(s); render(); return false; }
  // a stock turn fans its cards out one after another
  const delays = new Map();
  if (move.stock) {
    let k = 0;
    for (const id in s.piles) s.piles[id].forEach(c => { if (before.get(c) === 'stock' && id !== 'stock') delays.set(c, 45 * k++); });
  }
  after.forEach((c, k) => delays.set(c, 170 + 110 * k));
  moved(delays, r);
  return true;
}

// Everything after a move: sound, saving, the win, the next advice
function moved(delays, r = {}) {
  // a deal counts as played from its first move
  if (!s.counted) {
    s.counted = true;
    record(keyOf(s)).played++;
    saveStats();
  }
  advice = undefined;
  ending = undefined;
  const turned = (r?.turned?.length ?? (r?.turned >= 0 ? 1 : 0)) > 0;
  sound.play(r?.cleared ? 'deal' : 'place');
  if (turned) setTimeout(() => sound.play('flip'), 120);
  if (r?.cleared) note('A run of one suit is complete.');
  if (G.won(s)) win(Math.max(0, ...delays.values()));
  save();
  render({ delays });
  if (!s.over) think();
}

function undo() {
  if (!s || !s.undo.length || s.over === 'won') return;
  clock();
  hideHint();
  hideNote();
  sel = null;
  core.undo(s);
  advice = undefined;
  ending = undefined;
  save();
  render({});
  sound.play('place');
  think();
}

function stockTap() {
  if (s.game === 'spider' && !G.canDeal(s)) {
    if (s.piles.stock.length) note('Every column needs a card before you deal.');
    return;
  }
  if (!play({ stock: true })) {
    if (s.game === 'pyramid' && s.piles.waste.length) note('That was the last round through the stock.');
    else if (s.game === 'tripeaks') note('The stock is used up.');
  }
}

// The cards a tap or drag picks up: the card and everything on it
const liftOf = (pile, i) => s.piles[pile].slice(i);

function nudge(ids) {
  if (still.matches) return;
  for (const id of ids) {
    const el = els.get(id);
    if (!el || el._anim) continue;
    const at = el._pos;
    el.animate([{ transform: at }, { transform: `${at} translateX(-5px)` }, { transform: `${at} translateX(5px)` }, { transform: at }], { duration: 200 });
  }
}

function tap(ref) {
  if (ref.pile === 'stock') { stockTap(); return; }
  if (sel) {
    const pick = sel;
    sel = null;
    if (pick.pile === ref.pile) { render(); return; }
    if (G.canDrop(s, pick.pile, pick.i, ref.pile)) { play({ pile: pick.pile, i: pick.i, to: ref.pile }); return; }
    render();
  }
  if (ref.i < 0) return;   // an empty place
  const to = G.tapTarget(s, ref.pile, ref.i);
  if (typeof to === 'string') play({ pile: ref.pile, i: ref.i, to });
  else if (Array.isArray(to)) {
    sel = { pile: ref.pile, i: ref.i, options: to };
    hideHint();
    render();
  } else nudge(liftOf(ref.pile, ref.i));
}

// ---------- dragging ----------

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

board.addEventListener('pointerdown', e => {
  if (e.button > 0 || !s || press || s.over) return;
  const card = e.target.closest('.card'), slot = e.target.closest('.slot');
  let ref = null;
  if (card) ref = where.get(Number(card.dataset.id));
  else if (slot) ref = { pile: slot.dataset.pile, i: -1 };
  if (!ref) { if (sel) { sel = null; render(); } return; }
  const box = board.getBoundingClientRect();
  press = {
    ref, id: e.pointerId, x: e.clientX, y: e.clientY, bx: box.left, by: box.top,
    lift: ref.i >= 0 && ref.pile !== 'stock' && G.canLift(s, ref.pile, ref.i), drag: null,
  };
  board.setPointerCapture(e.pointerId);
});

let frame = 0;
board.addEventListener('pointermove', e => {
  if (!press || e.pointerId !== press.id) return;
  const dx = e.clientX - press.x, dy = e.clientY - press.y;
  if (!press.drag) {
    if (!press.lift || dx * dx + dy * dy < 81) return;
    hideHint();
    const ids = liftOf(press.ref.pile, press.ref.i);
    press.drag = ids.map((id, k) => {
      const el = els.get(id), c = where.get(id);
      el._anim?.cancel();
      el.classList.add('lift');
      el.style.zIndex = 600 + k;
      return { el, x: c.x, y: c.y };
    });
  }
  press.dx = dx;
  press.dy = dy;
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    if (!press?.drag) return;
    for (const d of press.drag) d.el.style.transform = `translate(${d.x + press.dx}px,${d.y + press.dy}px)`;
  });
});

function endPress(e, cancelled) {
  if (!press || e.pointerId !== press.id) return;
  const p = press;
  press = null;
  if (!p.drag) { if (!cancelled) tap(p.ref); return; }
  // where the lifted card is now, against every place it may go
  const lead = p.drag[0];
  const card = { x: lead.x + p.dx, y: lead.y + p.dy, w: L.cw, h: L.ch };
  const point = { x: e.clientX - p.bx, y: e.clientY - p.by, w: 1, h: 1 };
  let best = null, most = 0;
  if (!cancelled) {
    for (const [pile, r] of Object.entries(L.rects)) {
      if (!G.canDrop(s, p.ref.pile, p.ref.i, pile)) continue;
      const area = overlap(card, r) + (overlap(point, r) ? L.cw * L.ch : 0);
      if (area > most) { most = area; best = pile; }
    }
  }
  for (const d of p.drag) {
    d.el.classList.remove('lift');
    d.el._cls = d.el.className;
    d.el._pos = `translate(${d.x + p.dx}px,${d.y + p.dy}px)`;
    d.el.style.zIndex = d.el._z;
  }
  if (best) {
    sel = null;
    play({ pile: p.ref.pile, i: p.ref.i, to: best });
  } else render({});
}
board.addEventListener('pointerup', e => endPress(e, false));
board.addEventListener('pointercancel', e => endPress(e, true));

// ---------- hint ----------

function hideHint() {
  if (!marked) return;
  marked = null;
  clearTimeout(hideHint.timer);
  if (s) render();
}

function say(h) {
  const card = s.piles[h.pile][h.i], n = s.piles[h.pile].length - h.i;
  const what = n > 1 ? `The ${shortName(card)} and the ${n - 1 === 1 ? 'card' : `${n - 1} cards`} on it` : `The ${shortName(card)}`;
  const t = core.top(s, h.to);
  if (s.game === 'pyramid') return h.to === 'done' ? `The ${shortName(card)} comes off by itself.` : `Pair the ${shortName(card)} with the ${shortName(t)}.`;
  if (h.to === 'waste') return `${what} onto the ${shortName(t)}.`;
  if (h.to[0] === 'f') return `${what} up to its foundation.`;
  if (h.to[0] === 'c') return `${what} into a free cell.`;
  return t < 0 ? `${what} into the empty column.` : `${what} onto the ${shortName(t)}.`;
}

function hint() {
  if (!s || s.over) return;
  sel = null;
  if (advice === undefined) advice = G.hint(s);
  const h = advice;
  if (!h) {
    note('No useful move found.', [['Undo', undo, true], ['New deal', () => newDeal(true)]], 0);
    return;
  }
  if (h.stock) {
    const top = s.piles.stock.at(-1);
    marked = { ids: new Set(top === undefined ? [] : [top]), pile: 'stock' };
    note(s.game === 'spider' ? 'Deal a card onto every column.' : s.piles.stock.length ? 'Turn over a card from the stock.' : 'Turn the waste back over to go through the stock again.');
  } else {
    const ids = new Set(liftOf(h.pile, h.i));
    const t = core.top(s, h.to);
    if (t >= 0) ids.add(t);
    marked = { ids, pile: h.to };
    note(say(h));
  }
  render();
  clearTimeout(hideHint.timer);
  hideHint.timer = setTimeout(hideHint, 3200);
}

// ---------- the end ----------

function finish() {
  if (!s || s.over) return;
  const list = ending ?? core.finishes(G, s);
  if (!list?.length) return;
  clock();
  hideNote();
  hideHint();
  const delays = new Map();
  const step = Math.min(90, 2600 / list.length);
  core.record(s, () => {
    s.moves++;
    list.forEach((m, k) => {
      const before = placeOf();
      core.apply(G, s, m);
      for (const id in s.piles) for (const c of s.piles[id]) if (before.get(c) !== id) delays.set(c, k * step);
    });
  });
  moved(delays);
}

function win(after) {
  clock();
  s.over = 'won';
  const r = record(keyOf(s));
  r.won++;
  r.played = Math.max(r.played, r.won);   // cleared since this game's first move
  r.streak++;
  r.top = Math.max(r.top, r.streak);
  const best = !r.best || s.time < r.best;
  if (best) r.best = Math.max(1, Math.round(s.time));   // 0 means no best yet
  saveStats();
  hideNote();
  win.timer = setTimeout(() => {
    sound.play('deal');
    showWin(best, true);
  }, after + 260);
}

function showWin(best, party) {
  $('win')?.remove();
  const r = record(keyOf(s));
  const box = document.createElement('section');
  box.id = 'win';
  const pct = r.played ? Math.round(100 * r.won / r.played) : 0;
  box.innerHTML = `<h2>You won!</h2>`
    + `<p><b>${fmt(s.time)}</b> and <b>${s.moves}</b> ${s.moves === 1 ? 'move' : 'moves'}</p>`
    + (best && r.won > 1 ? '<p class="best">Your best time</p>' : `<p>Best time ${fmt(r.best)}</p>`)
    + `<p>Won ${r.won} of ${r.played} (${pct}%) · streak ${r.streak}</p>`
    + `<div class="acts"><button type="button" data-win="games">Games</button><button type="button" class="go" data-win="new">New deal</button></div>`;
  $('wrap').append(box);
  if (party && !still.matches) {
    const colors = ['#ffbe55', '#ff6b5e', '#69d2ff', '#9be27a', '#f7f0dd', '#c58cff'];
    let html = '';
    for (let k = 0; k < 30; k++) {
      const x = Math.round(Math.random() * W), dx = Math.round((Math.random() - .5) * 160);
      html += `<i style="--x:${x}px;--dx:${dx}px;--d:${Math.round(Math.random() * 700)}ms;--t:${1800 + Math.round(Math.random() * 900)}ms;--r:${Math.round(Math.random() * 720 - 360)}deg;--c:${colors[k % colors.length]}"></i>`;
    }
    const rain = document.createElement('div');
    rain.className = 'confetti';
    rain.innerHTML = html;
    $('wrap').append(rain);
    setTimeout(() => rain.remove(), 3600);
  }
}
$('wrap').addEventListener('click', e => {
  const b = e.target.closest('[data-win]');
  if (!b) return;
  if (b.dataset.win === 'new') newDeal(true);
  else openStart();
});

// ---------- starting games ----------

// A game left half played counts as lost: its streak ends
function abandon() {
  if (s && s.counted && !s.over) {
    record(keyOf(s)).streak = 0;
    saveStats();
  }
}

function startGame(game, opt, seed) {
  clock();
  abandon();
  const R = GAMES[game].rules;
  if (seed === undefined) seed = game === 'freecell' ? randomDeal(Math.random) : newSeed();
  s = R.deal(opt, seed);
  G = R;
  savePrefs();   // the FreeCell deal number last typed
  sel = null;
  marked = null;
  advice = undefined;
  ending = undefined;
  hideNote();
  clearTimeout(win.timer);   // New tapped before the last game's panel came up
  $('win')?.remove();
  for (const el of els.values()) el.remove();
  els.clear();
  closeSheets();
  save();
  render();
  dealIn();
  sound.play('deal');
  think();
}

let sure = null;   // the button waiting for a second tap to give up a game
function unsure() {
  clearTimeout(confirmFirst.timer);
  if (!sure) return;
  sure.classList.remove('sure');
  sure.lastChild.textContent = sure._label;
  sure = null;
}
function confirmFirst(button, label, then) {
  const again = sure === button;
  unsure();
  if (!s || !s.counted || s.over || again) { then(); return; }
  sure = button;
  button._label ??= button.lastChild.textContent;
  button.lastChild.textContent = label;
  button.classList.add('sure');
  confirmFirst.timer = setTimeout(unsure, 3000);
}

function newDeal(now = false) {
  if (!s) { openStart(); return; }
  if (now) { startGame(s.game, s.opt); return; }
  confirmFirst($('newBtn'), 'Sure?', () => startGame(s.game, s.opt));
}

// ---------- sheets ----------

function closeSheets() {
  clock();
  for (const id of ['start', 'rules', 'stats', 'settings']) $(id).hidden = true;
  $('menu').hidden = true;
}
function openSheet(id) {
  clock();
  $('menu').hidden = true;
  $(id).hidden = false;
  $(id).scrollTop = 0;
}

function renderStart() {
  setHTML($('games'), ORDER.map(game => {
    const g = GAMES[game];
    const fan = g.show.map((c, k) => `<i class="card c${c}" style="--i:${k}"></i>`).join('');
    let row;
    if (game === 'freecell') {
      row = `<button type="button" class="play" data-play="freecell">Random deal</button>`
        + `<button type="button" class="how" data-how="freecell" aria-label="How to play FreeCell">?</button>`
        + `<form class="deal-no" data-deal><input id="dealNo" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="7" placeholder="Deal number" aria-label="FreeCell deal number"><button type="submit" class="play">Play deal</button></form>`;
    } else {
      const opts = g.options.length ? g.options : [[0, 'Play']];
      row = opts.map(([v, label]) => `<button type="button" class="play" data-play="${game}" data-opt="${v}">${label}</button>`).join('')
        + `<button type="button" class="how" data-how="${game}" aria-label="How to play ${g.name}">?</button>`;
    }
    return `<section class="game${s?.game === game && !s.over ? ' now' : ''}" data-game="${game}"><div class="fan">${fan}</div>`
      + `<h2>${g.name}</h2><p>${g.blurb}</p><div class="row">${row}</div></section>`;
  }).join(''));
  if (prefs.deal) $('dealNo').value = prefs.deal;
  $('keepBtn').hidden = !s || !!s.over;
}

function openStart() {
  renderStart();
  openSheet('start');
}

$('games').addEventListener('click', e => {
  const how = e.target.closest('[data-how]');
  if (how) { openRules(how.dataset.how); return; }
  const b = e.target.closest('[data-play]');
  if (!b) return;
  const game = b.dataset.play;
  // there is one game on the table at a time: a new one gives up the one in progress
  confirmFirst(b, 'Sure?', () => startGame(game, Number(b.dataset.opt ?? 0)));
});
$('games').addEventListener('submit', e => {
  e.preventDefault();
  const input = $('dealNo');
  const n = Number(input.value.replace(/\D/g, ''));
  if (!n || n < 1 || n > MAX_DEAL) {
    input.value = '';
    input.placeholder = `1 to ${MAX_DEAL.toLocaleString('en-US')}`;
    input.focus();
    return;
  }
  input.blur();
  confirmFirst(e.target.querySelector('.play'), 'Sure?', () => {
    prefs.deal = String(n);
    startGame('freecell', 0, n);
  });
});
$('keepBtn').addEventListener('click', () => { closeSheets(); render(); think(); });
$('statsBtn').addEventListener('click', openStats);
$('settingsBtn').addEventListener('click', openSettings);

function openRules(game = s?.game ?? 'klondike') {
  const g = GAMES[game];
  $('rulesBox').innerHTML = `<h2>How to play ${g.name}</h2><ol>${g.how.map(p => `<li>${p}</li>`).join('')}</ol>`
    + `<p class="fine">${TIP}</p><div class="row-end"><button type="button" class="big" data-close>Close</button></div>`;
  $('rules').hidden = false;
  clock();
  $('rules').scrollTop = 0;
}

function openStats() {
  const rows = STAT_KEYS.map(([key, label]) => {
    const r = stats[key];
    if (!r?.played) return `<tr><td>${label}</td><td class="none">0</td><td class="none">0</td><td class="none">–</td><td class="none">–</td><td class="none hide-narrow">0</td><td class="none">0</td></tr>`;
    return `<tr><td>${label}</td><td>${r.played}</td><td>${r.won}</td><td>${Math.round(100 * r.won / r.played)}%</td>`
      + `<td>${r.best ? fmt(r.best) : '–'}</td><td class="hide-narrow">${r.top}</td><td>${r.streak}</td></tr>`;
  }).join('');
  $('statsBox').innerHTML = `<h2>Statistics</h2><table><thead><tr><th>Game</th><th>Played</th><th>Won</th><th>Win %</th><th>Best time</th><th class="hide-narrow">Best streak</th><th>Streak</th></tr></thead><tbody>${rows}</tbody></table>`
    + `<p class="fine">A game counts as played from its first move. Leaving a game unfinished for a new one ends the streak.</p>`
    + `<div class="row-end"><button type="button" class="plain" data-reset>Clear statistics</button><button type="button" class="big" data-close>Close</button></div>`;
  openSheet('stats');
}
$('stats').addEventListener('click', e => {
  const reset = e.target.closest('[data-reset]');
  if (reset) {
    if (reset.dataset.reset !== 'sure') { reset.dataset.reset = 'sure'; reset.textContent = 'Tap again to clear'; return; }
    for (const k of Object.keys(stats)) delete stats[k];
    saveStats();
    openStats();
  }
});

function pick(group, value, label, on) {
  return `<button type="button" class="pick${on ? ' on' : ''}" data-set="${group}" data-value="${value}">${label}</button>`;
}
function openSettings() {
  const backs = Object.entries(BACKS).map(([name, [deep, , accent]]) =>
    `<button type="button" class="pick swatch${prefs.back === name ? ' on' : ''}" data-set="back" data-value="${name}" aria-label="${name} back"><i style="background:${deep};border-color:${accent}"></i></button>`).join('');
  $('settingsBox').innerHTML = `<h2>Settings</h2><div class="set">`
    + `<span>Card colors<small>Four colors tell the suits apart at a glance.</small></span><div class="picks">${pick('fourColor', 0, 'Two', !prefs.fourColor)}${pick('fourColor', 1, 'Four', prefs.fourColor)}</div>`
    + `<span>Card back</span><div class="picks">${backs}</div>`
    + `<span>Sound</span><div class="picks">${pick('sound', 1, 'On', prefs.sound)}${pick('sound', 0, 'Off', !prefs.sound)}</div>`
    + `<span>Cards go up by themselves<small>In Klondike and FreeCell, a card no other card could need goes to its foundation on its own.</small></span><div class="picks">${pick('auto', 1, 'On', prefs.auto)}${pick('auto', 0, 'Off', !prefs.auto)}</div>`
    + `</div><div class="row-end"><button type="button" class="big" data-close>Done</button></div>`;
  if ($('settings').hidden) openSheet('settings');
}
$('settings').addEventListener('click', e => {
  const b = e.target.closest('[data-set]');
  if (!b) return;
  const { set, value } = b.dataset;
  prefs[set] = set === 'back' ? value : value === '1';
  savePrefs();
  applyPrefs();
  openSettings();
});

function applyPrefs() {
  installCards({ fourColor: prefs.fourColor, back: prefs.back });
  sound.on = prefs.sound;
}

// Closing a sheet over the table, by its button or a tap beside its box
for (const id of ['rules', 'stats', 'settings']) {
  $(id).addEventListener('click', e => {
    if (!e.target.closest('[data-close]') && e.target !== $(id)) return;
    $(id).hidden = true;
    clock();
    if (!s && $('start').hidden) openStart();
  });
}

// ---------- the menu ----------

function renderMenu(confirming = '') {
  const items = [
    ['new', confirming === 'new' ? 'Tap again for a new deal' : 'New deal'],
    ['restart', confirming === 'restart' ? 'Tap again to start over' : 'Restart this deal'],
    ['games', 'Choose a game'],
    ['rules', 'How to play'],
    ['stats', 'Statistics'],
    ['settings', 'Settings'],
  ];
  $('menu').innerHTML = items.map(([k, label]) => `<button type="button" data-menu="${k}"${confirming === k ? ' class="sure"' : ''}>${label}</button>`).join('');
}
$('menuBtn').addEventListener('click', () => {
  renderMenu();
  $('menu').hidden = !$('menu').hidden;
});
$('menu').addEventListener('click', e => {
  const k = e.target.closest('[data-menu]')?.dataset.menu;
  if (!k) return;
  const live = s && s.counted && !s.over;
  if (k === 'new' || k === 'restart') {
    if (live && !e.target.closest('.sure')) { renderMenu(k); return; }
    $('menu').hidden = true;
    if (k === 'new') newDeal(true);
    else startGame(s.game, s.opt, s.seed);
    return;
  }
  $('menu').hidden = true;
  if (k === 'games') openStart();
  if (k === 'rules') openRules();
  if (k === 'stats') openStats();
  if (k === 'settings') openSettings();
});
document.addEventListener('pointerdown', e => {
  if (!$('menu').hidden && !e.target.closest('#menu, #menuBtn')) $('menu').hidden = true;
});

$('hintBtn').addEventListener('click', hint);
$('undoBtn').addEventListener('click', undo);
$('newBtn').addEventListener('click', () => newDeal());

addEventListener('keydown', e => {
  if (e.target.closest?.('input')) return;
  if (e.key === 'Escape') { if (sheetOpen() && s) closeSheets(); $('menu').hidden = true; return; }
  if (sheetOpen() || !s) return;
  if ((e.key === 'z' && (e.ctrlKey || e.metaKey)) || e.key === 'u') { e.preventDefault(); undo(); }
  else if (e.key === 'h') hint();
});

// ---------- start ----------

applyPrefs();
new ResizeObserver(([entry]) => {
  const box = entry.contentRect;
  if (box.width === W && box.height === H) return;
  W = box.width;
  H = box.height;
  render();
}).observe(board);

if (s) {
  if (s.over === 'won') requestAnimationFrame(() => showWin(false, false));
  else think();
} else openStart();
