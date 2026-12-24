// Drawing Bomb Arena on a 2D canvas, in the look of a toy set seen from above.
//
// What never moves (ground, walls, the rim) is painted once a round into a
// layer the size of the screen. Everything else is a small picture made once
// at the screen's scale and copied each frame: crates, bombs, power-ups, cars,
// and fire for each shape and age. No blur or gradient is built per frame,
// which keeps the car's Atom happy.
//
// Units are cells: 0,0 is the middle of the top left one.

import { CELLS, DIRS, FLAME, H, ITEM, W, at } from './arena.js';
import { rimAt } from './game.js';

const TAU = Math.PI * 2;
export const COLORS = ['#ffb547', '#4cc2ff', '#ff6b8b', '#6ee7a8'];   // the phones' colors, by slot (hub/padwire.js)
const DARK = ['#b56a08', '#0f6ea6', '#b3214a', '#1d8f56'];
const RIM = 0.76;                          // width of the track around the lot
const TALL = 0.16;                         // how far a block's top stands above its foot

const THEMES = {
  lot: { a: '#66758a', b: '#5f6e82', line: 'rgba(255,255,255,.17)', rim: '#6fae58', rim2: '#5d9a49', curb: '#eef1ec', top: '#f4f7fa', front: '#a9b6c4', edge: '#8795a5', crate: ['#d99a50', '#a9692a', '#f0bd7a'], block: ['#c9ced6', '#858d99'] },
  wash: { a: '#4a9db3', b: '#4394aa', line: 'rgba(255,255,255,.2)', rim: '#256781', rim2: '#1e5970', curb: '#d9f3f7', top: '#ff7f9a', front: '#c23d61', edge: '#a52f50', crate: ['#f1c453', '#b98618', '#ffe08c'], block: ['#d5e3e8', '#8aa3ad'] },
  tunnels: { a: '#454b66', b: '#40465f', line: 'rgba(255,255,255,.08)', rim: '#272b40', rim2: '#1f2335', curb: '#717a9c', top: '#c07a5c', front: '#7d4431', edge: '#693626', crate: ['#c98f4e', '#8f5b26', '#e6b67c'], block: ['#a5abc0', '#686e85'] },
  desert: { a: '#e6bd82', b: '#e0b578', line: 'rgba(120,70,20,.09)', rim: '#cf9a5c', rim2: '#bf8a4d', curb: '#f5dcae', top: '#c9714a', front: '#8f4429', edge: '#7a3720', crate: ['#a8743f', '#6f4720', '#c99a63'], block: ['#d8c9b2', '#9a8a72'] },
};

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
const rr = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, r); };
const disc = (c, x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, TAU); };
const poly = (c, pts) => { c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); };
// the same scatter every time, for stains and pebbles
const spread = seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

// ---------- the small pictures (drawn around 0,0, one cell wide) ----------

// a box with its front side showing, as high as TALL
function box(c, top, front, edge, size = 0.94, r = 0.12) {
  const s = size / 2;
  c.fillStyle = 'rgba(10,14,24,.28)';
  rr(c, -s + 0.05, -s + TALL + 0.05, size, size - TALL + 0.02, r); c.fill();
  c.fillStyle = front;
  rr(c, -s, -s + TALL * 0.4, size, size - TALL * 0.4, r); c.fill();
  c.fillStyle = top;
  rr(c, -s, -s - TALL * 0.4, size, size - TALL * 0.6, r); c.fill();
  c.strokeStyle = edge; c.lineWidth = 0.03;
  rr(c, -s, -s - TALL * 0.4, size, size - TALL * 0.6, r); c.stroke();
}
const TOP = -0.08 - TALL * 0.2;   // middle of a box's top side

function crateArt(c, [face, dark, light]) {
  box(c, face, dark, dark, 0.92, 0.08);
  c.strokeStyle = dark; c.lineWidth = 0.035;
  for (const x of [-0.2, 0, 0.2]) { c.beginPath(); c.moveTo(x, -0.44); c.lineTo(x, 0.26); c.stroke(); }
  c.fillStyle = light;
  c.fillRect(-0.42, -0.47, 0.84, 0.1); c.fillRect(-0.42, 0.19, 0.84, 0.1);
  c.save();
  c.translate(0, TOP - 0.01); c.rotate(-0.66);
  c.fillRect(-0.4, -0.055, 0.8, 0.11);
  c.restore();
  c.fillStyle = dark;
  for (const [x, y] of [[-0.36, -0.42], [0.36, -0.42], [-0.36, 0.24], [0.36, 0.24]]) { disc(c, x, y, 0.022); c.fill(); }
}

function bolt(c, s, color) {
  c.fillStyle = color;
  poly(c, [[0.08, -0.5], [-0.3, 0.08], [-0.04, 0.08], [-0.1, 0.5], [0.3, -0.12], [0.04, -0.12]].map(([x, y]) => [x * s, y * s]));
  c.fill();
}

function wallArt(c, id, t, n) {
  box(c, t.top, t.front, t.edge, 0.96, id === 'desert' ? 0.26 : 0.14);
  c.save();
  c.translate(0, TOP);
  if (id === 'lot') {   // a charging post
    c.fillStyle = '#263241'; rr(c, -0.25, -0.24, 0.5, 0.44, 0.08); c.fill();
    c.translate(0, -0.02); bolt(c, 0.36, '#5ff0a0');
  } else if (id === 'wash') {   // a brush
    c.strokeStyle = '#ffd0da'; c.lineWidth = 0.05; c.lineCap = 'round';
    for (let a = 0; a < 12; a++) { const q = a / 12 * TAU; c.beginPath(); c.moveTo(Math.cos(q) * 0.13, Math.sin(q) * 0.11); c.lineTo(Math.cos(q) * 0.33, Math.sin(q) * 0.27); c.stroke(); }
    c.fillStyle = '#fff'; disc(c, 0, 0, 0.1); c.fill();
  } else if (id === 'tunnels') {   // a roof
    c.fillStyle = '#d99a7c'; rr(c, -0.36, -0.32, 0.72, 0.6, 0.06); c.fill();
    c.fillStyle = '#8d9ab8'; rr(c, -0.24 + (n % 2) * 0.22, -0.2, 0.26, 0.2, 0.03); c.fill();
    c.fillStyle = '#5f6b88'; for (const x of [0, 0.08, 0.16]) c.fillRect(-0.21 + (n % 2) * 0.22 + x, -0.16, 0.04, 0.12);
    c.fillStyle = '#ffe08a'; c.fillRect(0.12 - (n % 2) * 0.34, 0.06, 0.12, 0.12);
  } else {   // a rock
    c.fillStyle = 'rgba(255,214,170,.35)'; poly(c, [[-0.3, -0.2], [0.02, -0.3], [0.2, -0.12], [-0.08, 0.0]]); c.fill();
    c.strokeStyle = 'rgba(70,25,8,.35)'; c.lineWidth = 0.03;
    c.beginPath(); c.moveTo(-0.32, 0.1); c.lineTo(-0.06, 0.02); c.lineTo(0.1, 0.18); c.lineTo(0.32, 0.08); c.stroke();
  }
  c.restore();
}

function blockArt(c, [top, front]) {
  box(c, top, front, front, 0.98, 0.05);
  c.fillStyle = '#ffcb3d'; c.save(); rr(c, -0.4, TOP - 0.1, 0.8, 0.2, 0.03); c.clip(); c.fillRect(-0.4, TOP - 0.1, 0.8, 0.2);
  c.fillStyle = '#2b2f38';
  for (let x = -0.5; x < 0.5; x += 0.22) { poly(c, [[x, TOP + 0.1], [x + 0.11, TOP + 0.1], [x + 0.23, TOP - 0.1], [x + 0.12, TOP - 0.1]]); c.fill(); }
  c.restore();
}

function bombArt(c, hot) {
  const g = c.createRadialGradient(-0.12, -0.16, 0.02, 0, 0, 0.38);
  if (hot) { g.addColorStop(0, '#ffc4a8'); g.addColorStop(0.4, '#ff5a36'); g.addColorStop(1, '#8f1408'); }
  else { g.addColorStop(0, '#7f8cb0'); g.addColorStop(0.4, '#2c334b'); g.addColorStop(1, '#0c0f19'); }
  c.fillStyle = g; disc(c, 0, 0.03, 0.34); c.fill();
  c.save(); c.translate(0.2, -0.24); c.rotate(0.7);
  c.fillStyle = hot ? '#a02a18' : '#434c68'; rr(c, -0.1, -0.06, 0.2, 0.12, 0.03); c.fill();
  c.restore();
  c.strokeStyle = '#f5e2b8'; c.lineWidth = 0.055; c.lineCap = 'round';
  c.beginPath(); c.moveTo(0.23, -0.28); c.quadraticCurveTo(0.27, -0.42, 0.38, -0.4); c.stroke();
  c.fillStyle = 'rgba(255,255,255,.85)';
  c.save(); c.translate(-0.14, -0.12); c.rotate(-0.7); c.beginPath(); c.ellipse(0, 0, 0.085, 0.05, 0, 0, TAU); c.fill(); c.restore();
}

const BADGE = { [ITEM.BOMB]: '#4c62d9', [ITEM.RANGE]: '#ff7a2f', [ITEM.SPEED]: '#18a36b', [ITEM.KICK]: '#d64a9a', [ITEM.PIERCE]: '#7a4be0', [ITEM.SHIELD]: '#1f9ed8', [ITEM.GREMLIN]: '#3f2a55' };
export function itemArt(c, item) {
  c.fillStyle = 'rgba(10,14,24,.3)'; rr(c, -0.33, -0.27, 0.7, 0.68, 0.17); c.fill();
  c.fillStyle = '#fff'; rr(c, -0.36, -0.36, 0.72, 0.72, 0.17); c.fill();
  c.fillStyle = BADGE[item]; rr(c, -0.3, -0.3, 0.6, 0.6, 0.13); c.fill();
  c.fillStyle = 'rgba(255,255,255,.16)'; rr(c, -0.3, -0.3, 0.6, 0.27, 0.13); c.fill();
  c.lineCap = c.lineJoin = 'round';
  c.fillStyle = c.strokeStyle = '#fff';
  if (item === ITEM.BOMB) {
    c.fillStyle = '#12162a'; disc(c, -0.03, 0.05, 0.17); c.fill();
    c.strokeStyle = '#ffe08a'; c.lineWidth = 0.05; c.beginPath(); c.moveTo(0.08, -0.08); c.quadraticCurveTo(0.12, -0.2, 0.2, -0.17); c.stroke();
    c.fillStyle = 'rgba(255,255,255,.8)'; disc(c, -0.09, -0.01, 0.04); c.fill();
  } else if (item === ITEM.RANGE) {
    c.fillStyle = '#fff3c0';
    c.beginPath(); c.moveTo(0.01, -0.24); c.bezierCurveTo(0.05, -0.1, 0.2, -0.04, 0.18, 0.1); c.bezierCurveTo(0.17, 0.2, 0.09, 0.24, 0, 0.24);
    c.bezierCurveTo(-0.1, 0.24, -0.18, 0.18, -0.18, 0.07); c.bezierCurveTo(-0.18, -0.02, -0.1, -0.05, -0.09, -0.13); c.bezierCurveTo(-0.03, -0.1, 0.01, -0.15, 0.01, -0.24); c.fill();
    c.fillStyle = '#ff4d1c'; c.beginPath(); c.ellipse(0, 0.13, 0.07, 0.09, 0, 0, TAU); c.fill();
  } else if (item === ITEM.SPEED) {
    c.save(); c.scale(0.5, 0.5); bolt(c, 0.95, '#fff36b'); c.restore();
  } else if (item === ITEM.KICK) {   // a boot
    c.beginPath(); c.moveTo(-0.14, -0.2); c.lineTo(0.03, -0.2); c.lineTo(0.03, 0.0); c.quadraticCurveTo(0.2, 0.02, 0.21, 0.14); c.lineTo(-0.14, 0.14); c.closePath(); c.fill();
    c.fillStyle = '#ffd34d'; rr(c, -0.17, 0.13, 0.4, 0.07, 0.03); c.fill();
  } else if (item === ITEM.PIERCE) {   // fire right through a box
    c.lineWidth = 0.05; rr(c, -0.12, -0.15, 0.24, 0.3, 0.03); c.stroke();
    c.strokeStyle = '#ffcf4d'; c.lineWidth = 0.075; c.beginPath(); c.moveTo(-0.22, 0); c.lineTo(0.18, 0); c.moveTo(0.08, -0.1); c.lineTo(0.2, 0); c.lineTo(0.08, 0.1); c.stroke();
  } else if (item === ITEM.SHIELD) {
    c.beginPath(); c.moveTo(0, -0.22); c.quadraticCurveTo(0.1, -0.14, 0.19, -0.15); c.quadraticCurveTo(0.2, 0.12, 0, 0.23); c.quadraticCurveTo(-0.2, 0.12, -0.19, -0.15); c.quadraticCurveTo(-0.1, -0.14, 0, -0.22); c.fill();
    c.fillStyle = BADGE[item]; c.beginPath(); c.moveTo(0, -0.13); c.quadraticCurveTo(0.06, -0.09, 0.11, -0.09); c.quadraticCurveTo(0.11, 0.07, 0, 0.14); c.fill();
  } else gremlin(c, 0.2);
}
// a small round troublemaker with big ears
function gremlin(c, r) {
  c.fillStyle = '#8bdc4f';
  for (const s of [-1, 1]) { poly(c, [[s * r * 0.55, -r * 0.35], [s * r * 1.35, -r * 1.05], [s * r * 0.9, r * 0.25]]); c.fill(); }
  disc(c, 0, r * 0.1, r * 0.85); c.fill();
  c.fillStyle = '#fff'; for (const s of [-1, 1]) { disc(c, s * r * 0.33, 0, r * 0.27); c.fill(); }
  c.fillStyle = '#2a1238'; for (const s of [-1, 1]) { disc(c, s * r * 0.28, r * 0.05, r * 0.13); c.fill(); }
  c.strokeStyle = '#2a1238'; c.lineWidth = r * 0.14; c.beginPath(); c.arc(0, r * 0.35, r * 0.38, 0.25, Math.PI - 0.25); c.stroke();
}

// A toy car seen from above, facing right. Each seat has its own body, so the
// cars differ in more than color.
export function carArt(c, seat, lid = false) {
  const body = COLORS[seat], dark = DARK[seat];
  c.fillStyle = '#171b26';
  for (const x of [-0.25, 0.22]) for (const y of [-0.33, 0.21]) { rr(c, x - 0.1, y, 0.2, 0.12, 0.04); c.fill(); }
  c.fillStyle = body; c.strokeStyle = dark; c.lineWidth = 0.035;
  c.beginPath();
  c.moveTo(-0.4, -0.2); c.quadraticCurveTo(-0.4, -0.29, -0.3, -0.29); c.lineTo(0.24, -0.28); c.quadraticCurveTo(0.45, -0.26, 0.45, 0);
  c.quadraticCurveTo(0.45, 0.26, 0.24, 0.28); c.lineTo(-0.3, 0.29); c.quadraticCurveTo(-0.4, 0.29, -0.4, 0.2); c.closePath();
  c.fill(); c.stroke();
  c.fillStyle = 'rgba(255,255,255,.28)'; rr(c, -0.32, -0.255, 0.56, 0.07, 0.035); c.fill();
  c.fillStyle = '#e8313a'; for (const y of [-0.22, 0.12]) { rr(c, -0.42, y, 0.05, 0.1, 0.02); c.fill(); }
  // the cabin
  c.fillStyle = '#1c2636';
  if (seat === 1) rr(c, -0.1, -0.21, 0.3, 0.42, 0.08);          // pickup: cab in front, bed behind
  else if (seat === 3) rr(c, -0.36, -0.22, 0.54, 0.44, 0.07);   // van
  else rr(c, -0.29, -0.21, 0.47, 0.42, 0.12);
  c.fill();
  c.fillStyle = '#9fd6f2'; poly(c, [[0.09, -0.18], [0.17, -0.15], [0.17, 0.15], [0.09, 0.18]]); c.fill();
  if (seat === 1) { c.fillStyle = dark; rr(c, -0.35, -0.2, 0.22, 0.4, 0.04); c.fill(); c.fillStyle = 'rgba(0,0,0,.28)'; for (const y of [-0.12, 0, 0.12]) c.fillRect(-0.33, y - 0.012, 0.18, 0.024); }
  c.fillStyle = body;
  if (seat === 1) rr(c, -0.07, -0.16, 0.15, 0.32, 0.05);
  else if (seat === 3) rr(c, -0.32, -0.18, 0.4, 0.36, 0.05);
  else rr(c, -0.2, -0.16, 0.28, 0.32, 0.08);
  c.fill();
  if (seat === 2) { c.fillStyle = '#fff'; c.fillRect(-0.39, -0.05, 0.19, 0.035); c.fillRect(-0.39, 0.02, 0.19, 0.035); c.fillRect(0.2, -0.05, 0.22, 0.035); c.fillRect(0.2, 0.02, 0.22, 0.035); }
  // the frunk
  if (lid) {
    c.fillStyle = '#2a1a10'; rr(c, 0.2, -0.19, 0.2, 0.38, 0.06); c.fill();
    c.fillStyle = body; c.strokeStyle = dark; rr(c, 0.13, -0.22, 0.09, 0.44, 0.03); c.fill(); c.stroke();
  } else { c.strokeStyle = dark; c.lineWidth = 0.02; c.beginPath(); c.moveTo(0.22, -0.2); c.quadraticCurveTo(0.38, -0.17, 0.4, 0); c.quadraticCurveTo(0.38, 0.17, 0.22, 0.2); c.stroke(); }
  // headlights for eyes
  for (const y of [-0.17, 0.17]) { c.fillStyle = '#fff'; disc(c, 0.36, y, 0.085); c.fill(); c.fillStyle = '#171b26'; disc(c, 0.39, y, 0.042); c.fill(); }
}

function fireArt(c, bits, age) {   // age 0..3: bursting, full, thinning, last wisps
  const wide = [0.62, 0.8, 0.6, 0.28][age], tint = [['#fff', '#fff6c8', '#ffd95e'], ['#ff7a1f', '#ffd24a', '#fffbe0'], ['#e84a12', '#ffa832', '#ffe88a'], ['#9c2f10', '#e8661c', '#ffb84a']][age];
  tint.forEach((color, i) => {
    const h = wide * [0.5, 0.36, 0.18][i], tip = 0.5 - i * 0.07;
    c.fillStyle = color;
    const arms = [0, 1, 2, 3].filter(d => bits & (1 << d));
    for (const d of arms) {
      c.save(); c.rotate((d - 1) * TAU / 4);
      if (arms.length === 1) {   // the end of the reach: a rounded flame
        c.beginPath(); c.moveTo(0.57, -h); c.quadraticCurveTo(-0.15, -h * 1.15, -0.34 + i * 0.12, 0); c.quadraticCurveTo(-0.15, h * 1.15, 0.57, h); c.closePath(); c.fill();
      } else c.fillRect(-0.02, -h, 0.59, h * 2);
      c.restore();
    }
    if (arms.length > 2 || !arms.length) { disc(c, 0, 0, Math.min(0.5, h * 1.3)); c.fill(); }
    else if (arms.length === 2) { c.fillRect(-Math.min(h, tip), -Math.min(h, tip), Math.min(h, tip) * 2, Math.min(h, tip) * 2); }
  });
}

// ---------- the renderer ----------

export function createRenderer(el) {
  const ctx = el.getContext('2d', { alpha: false });
  let S = 40, ox = 0, oy = 0, vw = 0, vh = 0, base = null, baseFor = '', pics = new Map();
  const bits = [], pops = [], wrecks = [], rings = [];
  const look = Array.from({ length: 4 }, () => ({ a: 0, lid: 0, rim: 0 }));
  let shake = 0, banner = null, clock = 0;
  const theme = g => THEMES[g.arena.id];

  function resize(w, h, dpr) {
    vw = Math.max(1, Math.round(w * dpr)); vh = Math.max(1, Math.round(h * dpr));
    el.width = vw; el.height = vh;
    S = Math.max(8, Math.floor(Math.min(vw / (W + 2 * RIM), vh / (H + 2 * RIM))));
    ox = Math.round((vw - S * (W - 1)) / 2); oy = Math.round((vh - S * (H - 1)) / 2);
    pics = new Map(); base = null;
  }

  // a picture of `paint`, drawn once; size in cells
  function pic(key, paint, size = 1.2) {
    let p = pics.get(key);
    if (!p) {
      const n = Math.ceil(size * S / 2) * 2;
      p = canvas(n, n);
      const c = p.getContext('2d');
      c.setTransform(S, 0, 0, S, n / 2, n / 2);
      paint(c);
      pics.set(key, p);
    }
    return p;
  }
  const px = x => ox + x * S, py = y => oy + y * S;
  function put(p, x, y, scale = 1, angle = 0, alpha = 1) {
    if (alpha !== 1) ctx.globalAlpha = alpha;
    if (angle || scale !== 1) {
      ctx.setTransform(scale * Math.cos(angle), scale * Math.sin(angle), -scale * Math.sin(angle), scale * Math.cos(angle), px(x), py(y));
      ctx.drawImage(p, -p.width / 2, -p.height / 2);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else ctx.drawImage(p, Math.round(px(x) - p.width / 2), Math.round(py(y) - p.height / 2));
    if (alpha !== 1) ctx.globalAlpha = 1;
  }

  function paintBase(g) {
    const t = theme(g), id = g.arena.id, r = spread(id.length * 977 + 5);
    base = canvas(vw, vh);
    const c = base.getContext('2d');
    c.fillStyle = t.rim2; c.fillRect(0, 0, vw, vh);
    c.setTransform(S, 0, 0, S, ox, oy);
    const L = -0.5 - RIM, w = W + 2 * RIM, h = H + 2 * RIM;
    c.fillStyle = t.rim; rr(c, L, L, w, h, 0.3); c.fill();
    // the rim's dressing: tufts, foam, lit windows, pebbles
    for (let i = 0; i < 130; i++) {
      const side = i % 4, u = r(), v = r() * RIM * 0.9;
      const x = side === 0 || side === 2 ? L + u * w : side === 1 ? W - 0.5 + v : L + v, y = side === 1 || side === 3 ? L + u * h : side === 0 ? L + v : H - 0.5 + v;
      if (id === 'tunnels') { c.fillStyle = r() < 0.4 ? 'rgba(255,214,120,.5)' : 'rgba(255,255,255,.07)'; c.fillRect(x, y, 0.1, 0.13); }
      else { c.fillStyle = id === 'wash' ? 'rgba(255,255,255,.22)' : r() < 0.5 ? t.rim2 : 'rgba(255,255,255,.12)'; disc(c, x, y, 0.04 + r() * 0.09); c.fill(); }
    }
    c.fillStyle = t.curb; rr(c, -0.62, -0.62, W + 0.24, H + 0.24, 0.12); c.fill();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { c.fillStyle = (x + y) % 2 ? t.a : t.b; c.fillRect(x - 0.5, y - 0.5, 1.01, 1.01); }
    c.strokeStyle = t.line; c.lineWidth = 0.04;
    if (id === 'lot') {
      c.lineWidth = 0.06;
      for (let y = 0; y < H; y += 2) for (let x = 1; x < W - 1; x += 2) { c.beginPath(); c.moveTo(x - 0.5, y - 0.36); c.lineTo(x - 0.5, y + 0.36); c.moveTo(x + 0.5, y - 0.36); c.lineTo(x + 0.5, y + 0.36); c.stroke(); }
    } else if (id !== 'desert') {
      c.beginPath();
      for (let x = 0; x <= W; x++) { c.moveTo(x - 0.5, -0.5); c.lineTo(x - 0.5, H - 0.5); }
      for (let y = 0; y <= H; y++) { c.moveTo(-0.5, y - 0.5); c.lineTo(W - 0.5, y - 0.5); }
      c.stroke();
    }
    for (let i = 0; i < 34; i++) {   // oil, puddles, pebbles
      c.fillStyle = id === 'desert' ? (i % 3 ? 'rgba(140,85,35,.22)' : 'rgba(255,240,205,.45)') : id === 'wash' ? 'rgba(255,255,255,.13)' : 'rgba(12,16,28,.13)';
      c.beginPath(); c.ellipse(r() * (W - 1), r() * (H - 1), 0.05 + r() * (id === 'desert' ? 0.05 : 0.2), 0.04 + r() * (id === 'desert' ? 0.03 : 0.12), r() * 3, 0, TAU); c.fill();
    }
    for (let k = 0; k < CELLS; k++) {
      const x = k % W, y = Math.floor(k / W);
      if (g.arena.belt[k] >= 0) { c.fillStyle = '#23333f'; c.fillRect(x - 0.5, y - 0.5, 1.01, 1.01); c.fillStyle = '#33495a'; const flat = g.arena.belt[k] % 2; flat ? c.fillRect(x - 0.5, y - 0.4, 1.01, 0.8) : c.fillRect(x - 0.4, y - 0.5, 0.8, 1.01); }
      if (g.arena.tunnel[k] >= 0) {
        const hue = Math.min(k, g.arena.tunnel[k]) % W < 6 ? '#ffb547' : '#57d5ff';
        c.fillStyle = 'rgba(0,0,0,.3)'; disc(c, x + 0.03, y + 0.05, 0.47); c.fill();
        c.fillStyle = hue; disc(c, x, y, 0.45); c.fill();
        c.fillStyle = '#141726'; disc(c, x, y, 0.35); c.fill();
        c.fillStyle = '#05060c'; disc(c, x, y + 0.04, 0.25); c.fill();
      }
    }
    for (let k = 0; k < CELLS; k++) if (g.arena.wall[k]) {
      c.save(); c.translate(k % W, Math.floor(k / W)); wallArt(c, id, t, k); c.restore();
    }
  }

  // ---------- what happens: sparks, splinters, rings ----------

  function burst(x, y, n, colors, speed, life, size, up = 0) {
    for (let i = 0; i < n && bits.length < 170; i++) {
      const a = Math.random() * TAU, v = speed * (0.35 + Math.random() * 0.65);
      bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - up, t: 0, n: life * (0.6 + Math.random() * 0.4), s: size * (0.6 + Math.random() * 0.7), c: colors[i % colors.length], g: up ? 6 : 0 });
    }
  }
  function happen(e, g) {
    const t = theme(g);
    if (e.type === 'boom') { shake = Math.min(1, shake + 0.22 + e.size * 0.03); rings.push({ x: e.x, y: e.y, t: 0 }); burst(e.x, e.y, 5, ['#fff3b0', '#ff9a3a'], 5, 0.35, 0.09); }
    else if (e.type === 'crate') burst(e.x, e.y, 6, t.crate, 4, 0.55, 0.14, 3);
    else if (e.type === 'drop') look[e.seat].lid = 0.22;
    else if (e.type === 'item') pops.push({ x: e.x, y: e.y, t: 0, item: e.item });
    else if (e.type === 'curse') { pops.push({ x: e.x, y: e.y, t: 0, item: ITEM.GREMLIN }); burst(e.x, e.y, 8, ['#8bdc4f', '#5b2f80'], 3, 0.6, 0.1); }
    else if (e.type === 'shield') { rings.push({ x: e.x, y: e.y, t: 0, c: '#7fdcff' }); burst(e.x, e.y, 12, ['#fff', '#7fdcff'], 5, 0.5, 0.08); }
    else if (e.type === 'out') { wrecks.push({ seat: e.seat, x: e.x, y: e.y, t: 0, a: look[e.seat].a }); burst(e.x, e.y, 16, [COLORS[e.seat], '#2a2f3d', '#ff9a3a'], 5, 0.8, 0.13, 2); shake = Math.min(1, shake + 0.4); }
    else if (e.type === 'tunnel' || e.type === 'tunnelOut') rings.push({ x: e.x, y: e.y, t: 0, c: '#fff' });
    else if (e.type === 'block') { shake = Math.min(1, shake + 0.12); burst(e.x, e.y + 0.3, 4, ['#d8d2c4', '#9a948a'], 3, 0.4, 0.1); }
    else if (e.type === 'fizzle') burst(e.x, e.y, 6, ['#cfd6e4', '#8b93a6'], 2, 0.5, 0.12);
    else if (e.type === 'count') banner = { text: String(e.n), t: 0, n: 0.95 };
    else if (e.type === 'go') banner = { text: 'GO!', t: 0, n: 0.8 };
    else if (e.type === 'hurry') banner = { text: 'Blocks are falling!', t: 0, n: 2, small: true, c: '#ff8a5c' };
    else if (e.type === 'round') { bits.length = pops.length = wrecks.length = rings.length = 0; banner = null; shake = 0; for (const [i, car] of g.cars.entries()) if (car) look[i] = { a: (car.dir - 1) * TAU / 4, lid: 0, rim: 0 }; }
    else if (e.type === 'roundWin' || e.type === 'matchWin') {
      for (const i of g.winner || []) { const k = g.cars[i]; if (k?.alive) burst(k.x, k.y, 30, [COLORS[i], '#fff', '#ffe08a', '#c79bff'], 7, 1.2, 0.12, 4); }
    }
  }

  // ---------- a frame ----------

  const seen = (v, max) => (v < 0 ? v * 0.88 : v > max ? max + (v - max) * 0.88 : v);   // the rim is narrower than a cell

  function draw(g, dt, { tags = null } = {}) {
    clock += dt;
    const t = theme(g), id = g.arena.id;
    const want = `${id}:${S}`;
    if (!base || baseFor !== want) { paintBase(g); baseFor = want; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    const mx = ox, my = oy;
    if (shake > 0.02) { ox += Math.round(Math.sin(clock * 71) * shake * S * 0.07); oy += Math.round(Math.cos(clock * 57) * shake * S * 0.07); shake *= Math.exp(-dt * 7); }
    ctx.drawImage(base, ox - mx, oy - my);
    if (ox !== mx || oy !== my) {   // the strip a shaken picture leaves open
      ctx.fillStyle = t.rim2;
      if (ox > mx) ctx.fillRect(0, 0, ox - mx, vh); else ctx.fillRect(vw + ox - mx, 0, mx - ox, vh);
      if (oy > my) ctx.fillRect(0, 0, vw, oy - my); else ctx.fillRect(0, vh + oy - my, vw, my - oy);
    }

    // belts run
    if (id === 'wash') {
      const arrow = pic('belt', c => { c.strokeStyle = 'rgba(190,236,250,.75)'; c.lineWidth = 0.09; c.lineCap = c.lineJoin = 'round'; c.beginPath(); c.moveTo(-0.1, -0.17); c.lineTo(0.08, 0); c.lineTo(-0.1, 0.17); c.stroke(); }, 0.6);
      const run = (g.t / 60 * 1.3) % 1 - 0.5;
      for (let k = 0; k < CELLS; k++) {
        const d = g.arena.belt[k];
        if (d < 0 || g.block[k]) continue;
        put(arrow, k % W + DIRS[d][0] * run, Math.floor(k / W) + DIRS[d][1] * run, 1, (d - 1) * TAU / 4, 1 - Math.abs(run) * 1.2);
      }
    }

    const crate = pic('crate' + id, c => crateArt(c, t.crate)), block = pic('block' + id, c => blockArt(c, t.block));
    for (let k = 0; k < CELLS; k++) {
      const x = k % W, y = Math.floor(k / W);
      if (g.item[k]) {
        const age = (g.t - g.itemAt[k]) / 60, item = g.item[k];
        put(pic('item' + item, c => itemArt(c, item)), x, y + Math.sin(clock * 4 + x) * 0.035, age < 0.25 ? 0.4 + age * 2.4 : 1);
      }
      if (g.crate[k]) put(crate, x, y);
      if (g.flame[k]) {
        const left = g.flame[k] / FLAME, age = left > 0.86 ? 0 : left > 0.45 ? 1 : left > 0.18 ? 2 : 3, b = g.flameBits[k];
        put(pic(`fire${b}:${age}`, c => fireArt(c, b, age), 1.16), x, y);
      }
    }

    // where a block is about to land
    if (g.hurry) {
      for (let k = 0; k < CELLS; k++) {
        const x = k % W, y = Math.floor(k / W);
        if (g.block[k]) { put(block, x, y); continue; }
        const left = g.fallAt[k] ? (g.fallAt[k] - g.t) / 60 : 9;
        if (left > 1) continue;
        ctx.fillStyle = `rgba(20,8,8,${0.5 * (1 - left)})`;
        const s = (0.3 + 0.7 * (1 - left)) * S;
        ctx.fillRect(px(x) - s / 2, py(y) - s / 2, s, s);
        if (left < 0.3) put(block, x, y - left * 14, 1 + left);
      }
    }

    const cold = pic('bomb', c => bombArt(c, false)), hot = pic('bombhot', c => bombArt(c, true)), dim = pic('shade', c => { c.fillStyle = 'rgba(8,10,20,.32)'; c.beginPath(); c.ellipse(0, 0, 0.34, 0.2, 0, 0, TAU); c.fill(); });
    const spark = pic('spark', c => { for (const [r, color] of [[0.17, 'rgba(255,170,40,.45)'], [0.1, '#ffd34d'], [0.05, '#fff']]) { c.fillStyle = color; disc(c, 0, 0, r); c.fill(); } }, 0.5);
    for (const b of g.bombs) {
      const left = b.fuse / 60, beat = 1 + Math.sin(b.fuse * (left < 0.6 ? 0.55 : 0.2)) * 0.07;
      let lift = 0, x = b.x, y = b.y;
      if (b.fly) { const k = b.fly.t / b.fly.n; lift = Math.sin(k * Math.PI) * (b.fly.hop ? 0.45 : 1.3); x = seen(x, W - 1); y = seen(y, H - 1); }
      put(dim, x, y + 0.26, 1 - lift * 0.25);
      put(left < 0.6 && b.fuse % 10 < 5 ? hot : cold, x, y - lift, beat, b.slide >= 0 && !b.slow ? b.x * 2 + b.y * 2 : 0);
      if (!(b.slide >= 0 && !b.slow)) put(spark, x + 0.39 * beat, y - lift - 0.41 * beat, 0.8 + Math.random() * 0.5);
    }

    for (const car of g.cars) if (car) drawCar(g, car, dt, tags);

    for (let i = wrecks.length - 1; i >= 0; i--) {
      const w = wrecks[i];
      w.t += dt;
      const k = w.t / 0.9;
      if (k >= 1) { wrecks.splice(i, 1); continue; }
      put(pic('car' + w.seat, c => carArt(c, w.seat)), w.x, w.y - Math.sin(k * Math.PI) * 1.1, 1 + Math.sin(k * Math.PI) * 0.5 - k * 0.35, w.a + k * 14, k > 0.6 ? (1 - k) / 0.4 : 1);
    }

    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      r.t += dt;
      const k = r.t / 0.32;
      if (k >= 1) { rings.splice(i, 1); continue; }
      ctx.globalAlpha = 1 - k; ctx.strokeStyle = r.c || '#fff1b8'; ctx.lineWidth = S * 0.16 * (1 - k);
      disc(ctx, px(r.x), py(r.y), S * (0.3 + k * 0.9)); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i];
      b.t += dt;
      if (b.t >= b.n) { bits[i] = bits[bits.length - 1]; bits.pop(); continue; }
      b.vy += b.g * dt * 2; b.x += b.vx * dt; b.y += b.vy * dt;
      const s = b.s * S * (1 - b.t / b.n * 0.6);
      ctx.fillStyle = b.c;
      ctx.fillRect(px(b.x) - s / 2, py(b.y) - s / 2, s, s);
    }
    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i];
      p.t += dt;
      if (p.t > 0.8) { pops.splice(i, 1); continue; }
      put(pic('item' + p.item, c => itemArt(c, p.item)), p.x, p.y - 0.5 - p.t * 0.9, 0.75, 0, Math.min(1, (0.8 - p.t) * 3));
    }

    ox = mx; oy = my;
    if (banner) {
      banner.t += dt;
      const k = banner.t / banner.n;
      if (k >= 1) banner = null;
      else say(banner.text, (H - 1) / 2, banner.small ? 1.05 : 3 * (1.35 - Math.min(0.35, banner.t * 2)), k > 0.75 ? (1 - k) * 4 : 1, banner.c);
    }
  }

  function say(text, y, size, alpha, color = '#fff') {
    ctx.globalAlpha = alpha;
    ctx.font = `900 ${Math.round(size * S)}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    ctx.lineWidth = size * S * 0.16; ctx.strokeStyle = 'rgba(12,14,26,.85)';
    ctx.strokeText(text, px((W - 1) / 2), py(y));
    ctx.fillStyle = color; ctx.fillText(text, px((W - 1) / 2), py(y));
    ctx.globalAlpha = 1;
  }

  function drawCar(g, car, dt, tags) {
    const l = look[car.seat], i = car.seat;
    let x = car.x, y = car.y, scale = 1, to = (car.dir - 1) * TAU / 4;
    if (!car.alive) {
      if (!car.rim || g.t - car.rim.from < 50) return;
      const p = rimAt(car.rim.s);
      x = seen(p.x, W - 1); y = seen(p.y, H - 1); scale = 0.7;
      to = [1, 2, 3, 0][p.side] * TAU / 4;   // nose to the lot
    } else if (Math.abs(car.mx) + Math.abs(car.my) > 1e-4) to = Math.atan2(car.my, car.mx);
    const turn = Math.atan2(Math.sin(to - l.a), Math.cos(to - l.a));
    l.a += turn * Math.min(1, dt * 18);
    l.lid = Math.max(0, l.lid - dt);
    const lid = l.lid > 0 || (!car.alive && car.rim.cool === 0);
    put(pic('carshade', c => { c.fillStyle = 'rgba(8,10,20,.34)'; rr(c, -0.42, -0.29, 0.84, 0.58, 0.14); c.fill(); }), x + 0.05, y + 0.09, scale, l.a);
    put(pic(`car${i}${lid ? 'o' : ''}`, c => carArt(c, i, lid)), x, y, scale * (car.curse ? 1 + Math.sin(clock * 22) * 0.05 : 1), l.a, car.alive && car.safe > 0 && car.safe % 10 < 4 ? 0.4 : 1);
    if (!car.alive) return;
    if (car.shield) put(pic('bubble', c => { c.strokeStyle = 'rgba(127,220,255,.95)'; c.lineWidth = 0.05; c.fillStyle = 'rgba(127,220,255,.18)'; disc(c, 0, 0, 0.52); c.fill(); c.stroke(); }), x, y, 1 + Math.sin(clock * 5) * 0.03);
    if (car.curse) put(pic('grem', c => gremlin(c, 0.24)), x, y - 0.52 + Math.sin(clock * 12) * 0.05);
    const tag = tags?.[i];
    if (tag) {
      const under = y < 0.8;   // no room above it in the top row
      put(pic(`tag${i}${tag}${under}`, c => {
        c.scale(1 / 40, 1 / 40);
        c.font = '800 15px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
        const w = c.measureText(tag).width + 14;
        c.fillStyle = 'rgba(12,14,26,.88)'; rr(c, -w / 2, -12, w, 24, 7); c.fill();
        poly(c, under ? [[-5, -11], [5, -11], [0, -18]] : [[-5, 11], [5, 11], [0, 18]]); c.fill();
        c.fillStyle = COLORS[i]; c.fillText(tag, 0, 1);
      }, 4), x, (under ? y + 0.92 : y - 0.86) + Math.sin(clock * 6) * 0.05);
    }
  }

  return { resize, draw, happen, get cell() { return S; } };
}

// A picture as an image for the page around the game (the seats, the legend)
export function picture(paint, size, dpr = Math.min(2, devicePixelRatio || 1), span = 1) {
  const n = Math.round(size * dpr), c = canvas(n, n), x = c.getContext('2d');
  x.setTransform(n / span, 0, 0, n / span, n / 2, n / 2);
  paint(x);
  c.style.width = c.style.height = size + 'px';
  return c;
}
