// Draws Cable Climb on one 2D canvas. The mountain never changes, so it's
// painted once into strips 8 m tall and only copied after that; the sky, the
// moving pieces, the cable, the car and the dust are drawn every frame.
//
// It's made to be watched as well as played, often through a phone pointed at
// the car's screen: thick outlines, few small details, and one color for each
// thing that matters (green cable, blue glass, orange rust, white car).

import { R, RANGE, WEAK_TIME, aim, gust, pivotX, pivotY } from './physics.js';
import { ZONES } from './level.js';

const HALF = 14;            // meters of mountain either side of the middle
const STRIP = 8;            // meters in one painted strip
const KEEP = 14;            // strips kept
const TALL = 15.6, WIDE = 15; // meters the view shows: at least this tall, or this wide on an upright screen
const OUT = '#140f1f';
const COLORS = { red: '#e2484f', blue: '#3f7fe0', teal: '#17a398', yellow: '#efb02e', white: '#d9e0ea', orange: '#ee7a30' };
export const GREEN = '#46ffa1';

// the sky's top and bottom at the foot of each zone and at the summit
const SKY = [
  ['#3b2747', '#d9783a'], ['#33244f', '#b8524f'], ['#23285a', '#7a5f98'], ['#16284f', '#3f8390'],
  ['#0f1f52', '#3a6db4'], ['#120f35', '#8a4034'], ['#050a20', '#17486a'], ['#02040f', '#123a55'],
];
const STOPS = [...ZONES.map(z => z.y), 262];

const mix = (a, b, k) => {
  const p = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * k)).join(',')})`;
};
const shade = (c, k) => mix(c, k < 0 ? '#000000' : '#ffffff', Math.abs(k));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// the same "random" numbers for the same piece every time it's painted
const dice = seed => { let a = (seed * 2654435761) >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; };

function skyAt(y) {
  let i = 0;
  while (i < STOPS.length - 2 && y > STOPS[i + 1]) i++;
  const k = clamp((y - STOPS[i]) / (STOPS[i + 1] - STOPS[i]), 0, 1);
  // each zone keeps its own sky for a while, then turns into the next
  const e = clamp((k - 0.55) / 0.45, 0, 1);
  return [mix(SKY[i][0], SKY[i + 1][0], e), mix(SKY[i][1], SKY[i + 1][1], e)];
}

// ---------- the pieces, each in meters about its middle, y down ----------

function box(c, w, h, fill, line = 0.1) {
  c.fillStyle = fill;
  c.fillRect(-w / 2, -h / 2, w, h);
  if (line) { c.lineWidth = line; c.strokeStyle = OUT; c.strokeRect(-w / 2 + line / 2, -h / 2 + line / 2, w - line, h - line); }
}

const ART = {
  ground(c, b) {
    box(c, b.w, b.h, '#2b2734', 0);
    c.fillStyle = '#4a4456'; c.fillRect(-b.w / 2, -b.h / 2, b.w, 0.22);
    c.fillStyle = '#e8e2f0';
    for (let x = -13; x < 14; x += 2.6) c.fillRect(x, -b.h / 2 + 0.3, 0.12, 1.1);
  },
  container(c, b, rnd) {
    const col = COLORS[b.color], { w, h } = b;
    box(c, w, h, col, 0);
    for (let x = -w / 2 + 0.3; x < w / 2 - 0.3; x += 0.44) {
      c.fillStyle = shade(col, -0.2); c.fillRect(x, -h / 2 + 0.28, 0.2, h - 0.56);
    }
    c.fillStyle = shade(col, 0.22); c.fillRect(-w / 2, -h / 2, w, 0.24);
    c.fillStyle = shade(col, -0.35); c.fillRect(-w / 2, h / 2 - 0.26, w, 0.26);
    c.fillStyle = shade(col, -0.45);
    for (const x of [-w / 2, w / 2 - 0.26]) c.fillRect(x, -h / 2, 0.26, h);
    c.fillStyle = 'rgba(255,255,255,.82)';
    c.font = '800 0.62px system-ui, sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText('FRNK ' + (100 + Math.floor(rnd() * 900)), -w / 2 + 0.55, -h / 2 + 0.78);
    c.lineWidth = 0.1; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, h - 0.1);
  },
  cube(c, b, rnd) {
    const col = COLORS[b.color], { w, h } = b;
    box(c, w, h, shade(col, -0.12), 0);
    c.fillStyle = shade(col, 0.14); c.fillRect(-w / 2, -h / 2, w, 0.16);
    // squashed: creases, a window and a lamp
    c.strokeStyle = shade(col, -0.45); c.lineWidth = 0.07;
    for (let i = 0; i < 4; i++) {
      const y = -h / 2 + h * (0.24 + i * 0.2);
      c.beginPath(); c.moveTo(-w / 2, y); c.lineTo(-w / 4, y + (rnd() - 0.5) * 0.3); c.lineTo(w / 6, y + (rnd() - 0.5) * 0.3); c.lineTo(w / 2, y + (rnd() - 0.5) * 0.2); c.stroke();
    }
    c.fillStyle = '#20293a'; c.fillRect(-w * 0.2, -h * 0.3, w * 0.42, h * 0.2);
    c.fillStyle = '#fff2b0'; c.fillRect(w / 2 - 0.34, 0.02, 0.2, 0.2);
    c.lineWidth = 0.1; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, h - 0.1);
  },
  bus(c, b) {
    const { w, h } = b;
    box(c, w, h, '#f2b01e', 0);
    c.fillStyle = '#ffd766'; c.fillRect(-w / 2, -h / 2, w, 0.22);
    c.fillStyle = '#1e2636';
    for (let x = -w / 2 + 0.4; x < w / 2 - 1; x += 1.25) c.fillRect(x, -h / 2 + 0.45, 0.95, 0.75);
    c.fillStyle = OUT; c.fillRect(-w / 2, 0.22, w, 0.12);
    for (const x of [-w * 0.3, w * 0.3]) {
      c.fillStyle = OUT; c.beginPath(); c.arc(x, h / 2 - 0.42, 0.42, 0, 7); c.fill();
      c.fillStyle = '#8b93a5'; c.beginPath(); c.arc(x, h / 2 - 0.42, 0.18, 0, 7); c.fill();
    }
    c.lineWidth = 0.1; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, h - 0.1);
  },
  girder(c, b) {
    const { w, h } = b;
    box(c, w, h, '#8793aa', 0);
    c.fillStyle = '#b9c4d8'; c.fillRect(-w / 2, -h / 2, w, 0.13);
    c.strokeStyle = '#535d74'; c.lineWidth = 0.09;
    c.beginPath();
    for (let x = -w / 2; x < w / 2 - 0.05; x += 0.5) { c.moveTo(x, h / 2 - 0.08); c.lineTo(Math.min(x + 0.25, w / 2), -h / 2 + 0.14); c.lineTo(Math.min(x + 0.5, w / 2), h / 2 - 0.08); }
    c.stroke();
    c.fillStyle = '#ffcf3f';
    for (const x of [-w / 2, w / 2 - 0.3]) c.fillRect(x, -h / 2, 0.3, h);
    c.lineWidth = 0.09; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.045, -h / 2 + 0.045, w - 0.09, h - 0.09);
  },
  plank(c, b) {
    const { w, h } = b;
    box(c, w, h, '#b77a45', 0);
    c.fillStyle = '#dba26a'; c.fillRect(-w / 2, -h / 2, w, 0.1);
    c.fillStyle = '#7d4d28';
    for (let x = -w / 2 + 0.9; x < w / 2 - 0.3; x += 1.1) c.fillRect(x, -h / 2, 0.06, h);
    c.lineWidth = 0.08; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.04, -h / 2 + 0.04, w - 0.08, h - 0.08);
  },
  glass(c, b) {
    const { w, h } = b;
    box(c, w, h, '#1f9be8', 0);
    c.fillStyle = '#0d5fae';
    if (w > h) for (let x = -w / 2 + 0.5; x < w / 2; x += 0.5) c.fillRect(x, -h / 2, 0.05, h);
    else for (let y = -h / 2 + 0.5; y < h / 2; y += 0.5) c.fillRect(-w / 2, y, w, 0.05);
    c.fillStyle = '#c9f3ff';
    if (w > h) c.fillRect(-w / 2, -h / 2, w, 0.11); else { c.fillRect(-w / 2, -h / 2, 0.08, h); c.fillRect(w / 2 - 0.08, -h / 2, 0.08, h); }
    c.lineWidth = 0.06; c.strokeStyle = '#e9fbff'; c.strokeRect(-w / 2 + 0.03, -h / 2 + 0.03, w - 0.06, h - 0.06);
  },
  rust(c, b, rnd) {
    const { w, h } = b;
    box(c, w, h, '#c65a1e', 0);
    for (let i = 0; i < 9; i++) { c.fillStyle = i % 2 ? '#8a3510' : '#e88538'; c.fillRect(-w / 2 + rnd() * (w - 0.4), -h / 2 + rnd() * (h - 0.14), 0.2 + rnd() * 0.3, 0.1); }
    c.fillStyle = OUT;
    for (let x = -w / 2 + 0.45; x < w / 2 - 0.2; x += 0.62) { c.beginPath(); c.arc(x, 0.02, 0.09, 0, 7); c.fill(); }
    c.lineWidth = 0.09; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.045, -h / 2 + 0.045, w - 0.09, h - 0.09);
    c.setLineDash([0.22, 0.16]); c.lineWidth = 0.08; c.strokeStyle = '#ffd08a'; c.strokeRect(-w / 2 + 0.045, -h / 2 + 0.045, w - 0.09, h - 0.09); c.setLineDash([]);
  },
  tire(c, b) {
    const { r } = b;
    c.fillStyle = OUT; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill();
    c.strokeStyle = '#3a3548'; c.lineWidth = 0.16; c.setLineDash([0.2, 0.2]); c.beginPath(); c.arc(0, 0, r - 0.09, 0, 7); c.stroke(); c.setLineDash([]);
    c.fillStyle = '#2a2536'; c.beginPath(); c.arc(0, 0, r * 0.82, 0, 7); c.fill();
    c.strokeStyle = '#ff5f8d'; c.lineWidth = 0.13; c.beginPath(); c.arc(0, 0, r * 0.68, 0, 7); c.stroke();
    c.fillStyle = '#c3cbd9'; c.beginPath(); c.arc(0, 0, r * 0.42, 0, 7); c.fill();
    c.fillStyle = OUT; for (let i = 0; i < 5; i++) { const a = i * 1.2566; c.beginPath(); c.arc(Math.cos(a) * r * 0.25, Math.sin(a) * r * 0.25, r * 0.07, 0, 7); c.fill(); }
  },
  board(c, b) {
    const { w, h } = b;
    box(c, w, h, '#0f7a4a', 0);
    c.lineWidth = 0.12; c.strokeStyle = '#f2fff7'; c.strokeRect(-w / 2 + 0.2, -h / 2 + 0.2, w - 0.4, h - 0.4);
    const size = Math.min(h * 0.44, (w - 0.8) / (b.text.length * 0.62));
    c.fillStyle = '#fff'; c.font = `800 ${size}px system-ui, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(b.text, 0, 0.04, w - 0.7);
    c.lineWidth = 0.1; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, h - 0.1);
  },
  hook(c, b) {
    const { w, h } = b;
    c.strokeStyle = '#9aa6bd'; c.lineWidth = 0.1; c.beginPath(); c.moveTo(-0.3, -h / 2); c.lineTo(0, -h / 2 - 1.2); c.lineTo(0.3, -h / 2); c.stroke();
    box(c, w, h, '#ffcf3f', 0);
    c.save(); c.beginPath(); c.rect(-w / 2, -h / 2, w, h); c.clip();
    c.fillStyle = OUT; for (let x = -w; x < w; x += 0.6) { c.beginPath(); c.moveTo(x, h / 2); c.lineTo(x + h, -h / 2); c.lineTo(x + h + 0.28, -h / 2); c.lineTo(x + 0.28, h / 2); c.fill(); }
    c.restore();
    c.lineWidth = 0.1; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, h - 0.1);
  },
  mast(c, b) {
    const { w, h } = b;
    box(c, w, h, '#a9dcf5', 0);
    c.fillStyle = '#e9fbff'; c.fillRect(-w / 2 + 0.1, -h / 2, 0.16, h);
    c.fillStyle = '#5ba6cf'; c.fillRect(w / 2 - 0.26, -h / 2, 0.26, h);
    c.lineWidth = 0.08; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.04, -h / 2 + 0.04, w - 0.08, h - 0.08);
  },
  nacelle(c, b) {
    const { w, h } = b;
    box(c, w, h, '#e6ebf3', 0);
    c.fillStyle = '#ffffff'; c.fillRect(-w / 2, -h / 2, w, 0.2);
    c.fillStyle = '#e2484f'; c.fillRect(-w / 2, 0.15, w, 0.24);
    c.lineWidth = 0.1; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, h - 0.1);
  },
  summit(c, b) {
    const { w, h } = b;
    box(c, w, h, '#4d5870', 0);
    c.fillStyle = GREEN; c.fillRect(-w / 2, -h / 2, w, 0.26);
    c.fillStyle = '#39435a'; for (let x = -w / 2 + 0.6; x < w / 2; x += 1.2) c.fillRect(x, -h / 2 + 0.5, 0.5, h - 0.8);
    c.lineWidth = 0.1; c.strokeStyle = OUT; c.strokeRect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, h - 0.1);
  },
};

function paint(c, b) {
  c.save();
  if (b.rot) c.rotate(-b.rot * Math.PI / 180);
  ART[b.kind](c, b, dice(b.id + 1));
  c.restore();
}

// ---------- the renderer ----------

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  let W = 0, H = 0, S = 1, dpr = 1, strips = new Map(), world = null, level = null, safe = false;
  let camX = 0, camY = 6, shake = 0, clock = 0, face = 1, tilt = 0, spin = 0, blink = 0, plug = 0;
  const bits = [], stars = [];
  const far = [];

  function resize(w, h, ratio) {
    dpr = ratio;
    W = canvas.width = Math.max(1, Math.round(w * ratio)); H = canvas.height = Math.max(1, Math.round(h * ratio));
    S = W >= H ? Math.min(H / TALL, W / 18) : W / WIDE;
    strips.clear();
    far.length = 0;
    const rnd = dice(9);
    stars.length = 0;
    for (let i = 0; i < 90; i++) stars.push([rnd() * W, rnd() * H, (0.6 + rnd() * 1.5) * ratio, rnd() * 6]);
    far.push(heap(0.16, 21, 0.62), heap(0.3, 47, 0.8));
  }

  // One repeating picture of the scrap heap behind the climb, dark on clear
  function heap(alpha, seed, size) {
    const cv = document.createElement('canvas'), c = cv.getContext('2d'), rnd = dice(seed);
    cv.width = W; cv.height = Math.round(S * 26);
    c.fillStyle = `rgba(10,6,22,${alpha})`;
    const mid = W / 2, tall = cv.height;
    for (let i = 0; i < 70; i++) {
      const w = S * (1 + rnd() * 4) * size, h = S * (0.5 + rnd() * 2.2) * size, side = (rnd() + rnd() + rnd()) / 1.5 - 1;
      const x = mid + side * W * 0.62 - w / 2, y = rnd() * tall;
      c.save(); c.translate(x + w / 2, y); c.rotate((rnd() - 0.5) * 0.7);
      // drawn twice where it crosses the edge, so the picture repeats without a seam
      if (rnd() < 0.3) { c.beginPath(); c.arc(0, 0, h * 0.7, 0, 7); c.fill(); } else c.fillRect(-w / 2, -h / 2, w, h);
      c.restore();
      if (y < h || y > tall - h) { c.save(); c.translate(x + w / 2, y < h ? y + tall : y - tall); c.fillRect(-w / 2, -h / 2, w, h); c.restore(); }
    }
    return cv;
  }

  function strip(n) {
    let cv = strips.get(n);
    if (cv) return cv;
    if (strips.size >= KEEP) {
      // drop the one farthest from here
      let worst = null, d = -1;
      for (const k of strips.keys()) if (Math.abs(k - n) > d) { d = Math.abs(k - n); worst = k; }
      cv = strips.get(worst); strips.delete(worst);
    } else cv = document.createElement('canvas');
    cv.width = Math.ceil(HALF * 2 * S); cv.height = Math.ceil(STRIP * S) + 1;
    const c = cv.getContext('2d'), y1 = (n + 1) * STRIP, y0 = n * STRIP;
    scaffold(c, y0, y1);
    for (const r of [Math.floor((y0 - 1) / 4), Math.floor(y0 / 4), Math.floor(y0 / 4) + 1, Math.floor((y1 + 1) / 4)]) {
      for (const b of world.rows.get(r) || []) {
        if (b.move || b.painted === n) continue;
        b.painted = n;
        put(c, b, y1, 0, 0);
      }
    }
    for (const b of world.bodies) b.painted = null;
    for (const p of level.posts) if (p.y < y1 + 1 && p.y + 4 > y0) post(c, p, y1);
    strips.set(n, cv);
    return cv;
  }

  function put(c, b, y1) {
    c.save();
    c.translate((b.x + HALF) * S, (y1 - b.y) * S);
    c.scale(S, S);
    paint(c, b);
    c.restore();
  }

  // Poles and braces behind the pieces, so they hang on something
  function scaffold(c, y0, y1) {
    const z = [...ZONES].reverse().find(q => y0 + 4 >= q.y) || ZONES[0];
    c.lineCap = 'butt';
    // thin and see-through: nobody should mistake it for steel to grab
    {
      c.strokeStyle = `hsl(${z.hue} 24% 12% / .42)`; c.lineWidth = 0.13 * S;
      c.beginPath();
      for (const x of [-10.4, -3.6, 3.6, 10.4]) { c.moveTo((x + HALF) * S, 0); c.lineTo((x + HALF) * S, STRIP * S + 2); }
      if (y0 >= 0) for (let y = Math.ceil(y0 / 4) * 4; y < y1; y += 4) {
        const Y = (y1 - y) * S;
        if (y > 0) { c.moveTo((HALF - 10.4) * S, Y); c.lineTo((HALF + 10.4) * S, Y); }
        const k = (y / 4) % 2 ? 1 : -1;
        for (const x of [-7, 7]) { c.moveTo((x - 3.4 * k + HALF) * S, Y); c.lineTo((x + 3.4 * k + HALF) * S, Y - 4 * S); }
      }
      c.stroke();
    }
  }

  function post(c, p, y1) {
    const X = (p.x + HALF) * S, Y = (y1 - p.y) * S, n = p.zone;
    c.save(); c.translate(X, Y); c.scale(S, S);
    c.fillStyle = OUT; c.fillRect(-0.13, -3, 0.26, 3);
    const name = `${n + 1}  ${ZONES[n].name.toUpperCase()}`;
    c.font = '800 0.62px system-ui, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'left';
    const w = c.measureText(name).width + 0.7, x = clamp(-w / 2, -HALF + 1.6 - p.x, HALF - 1.6 - p.x - w);
    c.fillStyle = OUT; c.fillRect(x - 0.1, -3.9, w + 0.2, 1.2);
    c.fillStyle = safe ? '#0c6a43' : '#5b3fd1'; c.fillRect(x, -3.8, w, 1);
    c.fillStyle = '#fff'; c.fillText(name, x + 0.35, -3.28);
    c.restore();
  }

  const px = x => (x - camX) * S + W / 2;
  const py = y => H / 2 - (y - camY) * S;

  // ---------- dust, sparks and the rest ----------

  function burst(x, y, n, o) {
    for (let i = 0; i < n && bits.length < 130; i++) {
      const a = (o.a ?? Math.PI / 2) + (Math.random() - 0.5) * (o.spread ?? 6.28), v = (o.v ?? 4) * (0.4 + Math.random() * 0.8);
      bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: (o.life ?? 0.5) * (0.6 + Math.random() * 0.6), age: 0, size: (o.size ?? 0.12) * (0.6 + Math.random() * 0.9), color: Array.isArray(o.color) ? o.color[i % o.color.length] : o.color, g: o.g ?? 9 });
    }
  }

  function drawBits(dt) {
    for (let i = bits.length - 1; i >= 0; i--) {
      const b = bits[i];
      b.age += dt;
      if (b.age > b.life) { bits.splice(i, 1); continue; }
      b.vy -= b.g * dt; b.x += b.vx * dt; b.y += b.vy * dt;
      ctx.globalAlpha = 1 - b.age / b.life;
      ctx.fillStyle = b.color;
      const s = b.size * S;
      ctx.fillRect(px(b.x) - s / 2, py(b.y) - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- the cable ----------

  function drawCable(g) {
    const s = g.car, c = s.cable;
    if (c.mode === 'off') return;
    const pts = [];
    if (c.mode === 'fly') pts.push([px(c.x), py(c.y)]);
    else for (const p of c.piv) pts.push([px(pivotX(p)), py(pivotY(p))]);
    const X = px(s.x), Y = py(s.y), end = pts.at(-1);
    // hanging slack between the last corner and the car
    const gap = c.mode === 'on' ? Math.max(0, c.len - Math.hypot(end[0] - X, end[1] - Y) / S) : 0;
    const line = () => {
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (const p of pts.slice(1)) ctx.lineTo(...p);
      ctx.quadraticCurveTo((end[0] + X) / 2, (end[1] + Y) / 2 + Math.min(3, gap) * S * 0.7, X, Y);
      ctx.stroke();
    };
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = OUT; ctx.lineWidth = 0.3 * S; line();
    ctx.strokeStyle = GREEN; ctx.lineWidth = 0.16 * S; line();
    if (c.mode === 'on') {
      ctx.strokeStyle = '#eafff4'; ctx.lineWidth = 0.09 * S; ctx.setLineDash([0.3 * S, 0.7 * S]); ctx.lineDashOffset = clock * S * (c.rate > 1 ? -6 : -1); line(); ctx.setLineDash([]);
    }
    // the clamp
    const [ex, ey] = pts[0];
    ctx.fillStyle = OUT; ctx.beginPath(); ctx.arc(ex, ey, 0.3 * S, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ex, ey, 0.19 * S, 0, 7); ctx.fill();
    // a rusty plate about to go: a ring that runs out
    if (c.mode === 'on' && c.piv[0].b.mat === 'weak') {
      const k = clamp(1 - c.on / WEAK_TIME, 0, 1);
      ctx.strokeStyle = k > 0.4 ? '#ffcf3f' : '#ff4d5e'; ctx.lineWidth = 0.18 * S;
      ctx.beginPath(); ctx.arc(ex, ey, 0.62 * S, -Math.PI / 2, -Math.PI / 2 + k * 6.283); ctx.stroke();
    }
  }

  // ---------- the car ----------

  function drawCar(g, dt, gold) {
    const s = g.car, c = s.cable, v = Math.hypot(s.vx, s.vy);
    const down = s.touch < 0.08;
    if (c.mode !== 'off') { const p = c.mode === 'fly' ? c.x - s.x : pivotX(c.piv.at(-1)) - s.x; if (Math.abs(p) > 0.4) face = p < 0 ? -1 : 1; }
    // on the ground it sits flat; in the air it tumbles the way it's thrown
    if (down) {
      const flat = Math.atan2(-s.nx, Math.max(0.2, s.ny));
      let d = (flat - tilt) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
      tilt += d * Math.min(1, dt * 12); spin = -s.vx * 0.5;
    } else if (c.mode === 'on') {
      const p = c.piv.at(-1), want = Math.atan2(pivotY(p) - s.y, pivotX(p) - s.x) - (face > 0 ? 0.5 : Math.PI - 0.5);
      let d = (want - tilt) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
      tilt += d * Math.min(1, dt * 5); spin = d * 2;
    } else tilt += clamp(spin, -5, 5) * dt;
    const X = px(s.x), Y = py(s.y), scared = g.falling > 5;
    ctx.save();
    ctx.translate(X, Y); ctx.rotate(-tilt); ctx.scale(S * face, S);
    const body = gold ? '#ffcb3d' : '#f7f9fc', dark = gold ? '#c98a12' : '#b9c3d3';
    // body: a rounded little hatchback, 1.5 m long
    ctx.lineJoin = 'round';
    const shell = () => { ctx.beginPath(); ctx.moveTo(-0.76, 0.3); ctx.lineTo(-0.78, -0.06); ctx.quadraticCurveTo(-0.62, -0.58, -0.12, -0.6); ctx.quadraticCurveTo(0.32, -0.6, 0.5, -0.16); ctx.quadraticCurveTo(0.8, -0.1, 0.8, 0.12); ctx.lineTo(0.78, 0.3); ctx.closePath(); };
    shell(); ctx.lineWidth = 0.22; ctx.strokeStyle = OUT; ctx.stroke(); ctx.fillStyle = body; ctx.fill();
    ctx.fillStyle = dark; ctx.fillRect(-0.74, 0.14, 1.5, 0.16);
    ctx.fillStyle = '#e2484f'; ctx.fillRect(-0.77, 0.04, 1.55, 0.09);
    // the window, with two eyes in it
    ctx.fillStyle = '#1c2436'; ctx.beginPath(); ctx.moveTo(-0.52, -0.08); ctx.quadraticCurveTo(-0.42, -0.48, -0.1, -0.49); ctx.quadraticCurveTo(0.24, -0.49, 0.37, -0.08); ctx.closePath(); ctx.fill();
    blink = blink <= 0 ? 2 + Math.random() * 3 : blink - dt;
    const open = scared ? 1.35 : blink < 0.12 ? 0.15 : 1;
    const ax = c.mode !== 'off' ? 0.05 : clamp(s.vx * face * 0.01, -0.04, 0.04), ay = scared ? 0.05 : c.mode !== 'off' ? -0.05 : 0;
    for (const e of [-0.04, 0.2]) {
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.ellipse(e, -0.25, 0.1, 0.12 * open, 0, 0, 7); ctx.fill();
      if (open > 0.5) { ctx.fillStyle = OUT; ctx.beginPath(); ctx.arc(e + ax, -0.25 + ay, scared ? 0.035 : 0.055, 0, 7); ctx.fill(); }
    }
    ctx.fillStyle = '#fff2b0'; ctx.fillRect(0.68, -0.05, 0.12, 0.1);
    for (const w of [-0.44, 0.46]) {
      ctx.fillStyle = OUT; ctx.beginPath(); ctx.arc(w, 0.32, 0.25, 0, 7); ctx.fill();
      ctx.fillStyle = '#c3cbd9'; ctx.beginPath(); ctx.arc(w, 0.32, 0.12, 0, 7); ctx.fill();
    }
    ctx.restore();
    if (v > 15 && s.vy < 0) {
      ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 0.07 * S; ctx.beginPath();
      for (let i = 0; i < 7; i++) { const x = X + (i - 3) * 0.5 * S + Math.sin(i * 9 + clock * 40) * 5, l = (v - 12) * 0.09 * S; ctx.moveTo(x, Y - S * (1 + (i * 7 % 3) * 0.4)); ctx.lineTo(x, Y - S * (1 + (i * 7 % 3) * 0.4) - l); }
      ctx.stroke();
    }
  }

  // ---------- a frame ----------

  // view: { aimAt: angle or null, best, gold }
  function draw(g, dt, view = {}) {
    if (g.world !== world || (g.mode === 'safe') !== safe) { world = g.world; level = g.level; safe = g.mode === 'safe'; strips.clear(); camY = g.car.y + 3; camX = 0; bits.length = 0; plug = 0; }
    clock += dt;
    const s = g.car;
    // the camera looks up while climbing and down in a fall
    const wantY = s.y + (g.falling > 4 ? -3.2 : 2.2), k = 1 - Math.exp(-dt * (g.falling > 4 ? 9 : 5));
    camY += (wantY - camY) * k;
    camY = clamp(camY, s.y - H / S * 0.36, s.y + H / S * 0.36);
    camY = Math.max(camY, H / S / 2 - (W >= H ? 2.2 : 5));   // an upright screen's hint is taller
    const reach = Math.max(0, HALF + 0.8 - W / S / 2);
    camX += (clamp(s.x, -reach, reach) - camX) * (1 - Math.exp(-dt * 5));
    shake = Math.max(0, shake - dt * 2.4);
    const cy0 = camY, cx0 = camX;
    if (shake) { camY += Math.sin(clock * 71) * shake * 0.3; camX += Math.sin(clock * 57) * shake * 0.2; }

    const [top, low] = skyAt(camY), sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, top); sky.addColorStop(1, low);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    const night = clamp((camY - 120) / 90, 0, 1);
    if (night) {
      ctx.fillStyle = '#fff';
      for (const [x, y, r, p] of stars) { ctx.globalAlpha = night * (0.45 + 0.4 * Math.sin(clock * 1.3 + p)); ctx.fillRect(x, y, r, r); }
      ctx.globalAlpha = 1;
    }
    far.forEach((cv, i) => {
      let y = (camY * S * (0.35 + i * 0.25)) % cv.height;
      for (y -= cv.height; y < H; y += cv.height) ctx.drawImage(cv, 0, Math.round(y));
    });

    const y0 = camY - H / S / 2, y1 = camY + H / S / 2;
    // what the hooks hang from, behind everything
    ctx.strokeStyle = 'rgba(190,202,222,.4)'; ctx.lineWidth = 0.1 * S; ctx.beginPath();
    for (const b of world.movers) if (b.y0 < y1 && b.y1 > y0 - 14) { const x = px(b.x + b.ox); ctx.moveTo(x, py(b.y + b.oy + b.h / 2 + 1.2)); ctx.lineTo(px(b.x + b.ox * 0.4), py(b.y + 14)); }
    ctx.stroke();
    const left = Math.round(px(-HALF));
    for (let n = Math.floor(y0 / STRIP); n <= Math.floor(y1 / STRIP); n++) ctx.drawImage(strip(n), left, Math.round(py((n + 1) * STRIP)));
    // paint one strip ahead, so a fast fall never waits for several at once
    const next = Math.floor((s.vy < 0 ? y0 - STRIP : y1 + STRIP) / STRIP);
    if (next >= -1 && !strips.has(next)) strip(next);

    for (const b of world.bodies) if (b.kind === 'nacelle' && b.y > y0 - 8 && b.y < y1 + 8) blades(b);
    for (const b of world.movers) {
      if (b.y1 < y0 - 14 || b.y0 > y1 + 2) continue;
      ctx.save(); ctx.translate(px(b.x + b.ox), py(b.y + b.oy)); ctx.scale(S, S); paint(ctx, b); ctx.restore();
    }
    for (const w of world.winds) if (w.y0 < y1 && w.y1 > y0) breeze(w, g, y0, y1);

    // the highest point so far
    if (view.best > 12 && view.best + R > y0 && view.best + R < y1 && view.best - s.y > 3) {
      const Y = py(view.best + R);
      ctx.strokeStyle = '#ffcf3f'; ctx.lineWidth = 0.09 * S; ctx.setLineDash([0.5 * S, 0.35 * S]); ctx.beginPath(); ctx.moveTo(0, Y); ctx.lineTo(W, Y); ctx.stroke(); ctx.setLineDash([]);
      label(`Best ${view.best} m`, 0.6 * S, Y - 0.5 * S, '#ffcf3f');
    }
    charger(g, dt);

    // how far the cable reaches, while the car sits and thinks
    if (s.cable.mode === 'off' && s.rest > 0.35 && !g.won) {
      ctx.globalAlpha = clamp((s.rest - 0.35) * 2, 0, 1) * 0.3;
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 0.07 * S; ctx.setLineDash([0.12 * S, 0.5 * S]); ctx.beginPath(); ctx.arc(px(s.x), py(s.y), RANGE * S, Math.PI, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    if (view.aimAt != null && s.cable.mode === 'off' && !g.won) aimLine(s, view.aimAt);

    drawCable(g);
    if (g.tow > 0) ctx.globalAlpha = clamp(g.tow / 0.7, 0, 1);
    drawCar(g, dt, view.gold);
    ctx.globalAlpha = 1;
    drawBits(dt);
    camY = cy0; camX = cx0;
  }

  function label(text, x, y, color) {
    ctx.font = `800 ${0.62 * S}px system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 0.2 * S; ctx.strokeStyle = OUT; ctx.lineJoin = 'round'; ctx.strokeText(text, x, y); ctx.fillStyle = color; ctx.fillText(text, x, y);
  }

  function aimLine(s, a) {
    const h = aim(world, s, a), x = h ? h.x : s.x + Math.cos(a) * RANGE, y = h ? h.y : s.y + Math.sin(a) * RANGE;
    const col = !h ? 'rgba(255,255,255,.55)' : h.mat === 'slick' ? '#ff6b7a' : GREEN;
    ctx.strokeStyle = col; ctx.lineWidth = 0.12 * S; ctx.lineCap = 'round'; ctx.setLineDash([0.04 * S, 0.34 * S]);
    ctx.beginPath(); ctx.moveTo(px(s.x), py(s.y)); ctx.lineTo(px(x), py(y)); ctx.stroke(); ctx.setLineDash([]);
    ctx.lineWidth = 0.13 * S; ctx.beginPath();
    if (h && h.mat !== 'slick') ctx.arc(px(x), py(y), 0.32 * S, 0, 7);
    else { const r = 0.24 * S, X = px(x), Y = py(y); ctx.moveTo(X - r, Y - r); ctx.lineTo(X + r, Y + r); ctx.moveTo(X + r, Y - r); ctx.lineTo(X - r, Y + r); }
    ctx.stroke();
  }

  function blades(b) {
    const X = px(b.x), Y = py(b.y);
    ctx.save(); ctx.translate(X, Y); ctx.scale(S, S); ctx.rotate(clock * 0.9 + b.id);
    ctx.fillStyle = 'rgba(214,226,240,.34)';
    for (let i = 0; i < 3; i++) { ctx.rotate(2.0944); ctx.beginPath(); ctx.moveTo(-0.3, 0); ctx.lineTo(-0.12, -6.4); ctx.lineTo(0.14, -6.4); ctx.lineTo(0.45, -1); ctx.lineTo(0.3, 0); ctx.fill(); }
    ctx.restore();
  }

  function breeze(w, g, y0, y1) {
    const p = gust(w, g.car.t), k = Math.abs(p) / Math.abs(w.push);
    if (k < 0.05) return;
    ctx.strokeStyle = `rgba(255,255,255,${0.35 * k})`; ctx.lineWidth = 0.08 * S; ctx.lineCap = 'round'; ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const y = w.y0 + ((i * 7.31) % (w.y1 - w.y0));
      if (y < y0 || y > y1) continue;
      const x = ((i * 5.7 + g.car.t * 14 * Math.sign(p)) % 30 + 30) % 30 - 15, l = 1.4 + (i % 3) * 0.7;
      ctx.moveTo(px(x), py(y)); ctx.lineTo(px(x - l * Math.sign(p)), py(y));
    }
    ctx.stroke();
  }

  function charger(g, dt) {
    const { x, y } = level.top;
    if (y > camY + H / S / 2 + 6 || y < camY - H / S / 2 - 6) return;
    if (g.won) plug = Math.min(1, plug + dt * 1.4);
    ctx.save(); ctx.translate(px(x), py(y)); ctx.scale(S, S);
    const glow = 3.4 + plug * 4 + 0.25 * Math.sin(clock * 3), light = ctx.createRadialGradient(0, -1.7, 0.3, 0, -1.7, glow);
    light.addColorStop(0, `rgba(70,255,161,${0.5 + plug * 0.25})`); light.addColorStop(1, 'rgba(70,255,161,0)');
    ctx.fillStyle = light; ctx.fillRect(-glow, -1.7 - glow, glow * 2, glow * 2);
    ctx.fillStyle = OUT; ctx.fillRect(-0.62, -3.3, 1.24, 3.3);
    ctx.fillStyle = '#f7f9fc'; ctx.fillRect(-0.5, -3.18, 1, 3.1);
    ctx.fillStyle = '#16202e'; ctx.fillRect(-0.32, -2.9, 0.64, 1.1);
    ctx.fillStyle = GREEN; ctx.beginPath(); ctx.moveTo(0.1, -2.8); ctx.lineTo(-0.2, -2.3); ctx.lineTo(-0.02, -2.3); ctx.lineTo(-0.1, -1.9); ctx.lineTo(0.2, -2.42); ctx.lineTo(0.02, -2.42); ctx.fill();
    ctx.restore();
    if (plug) {
      const X = px(x - 0.4), Y = py(y + 1.4), cx = px(g.car.x), cy = py(g.car.y), k = plug;
      ctx.lineCap = 'round';
      for (const [col, w] of [[OUT, 0.3], [GREEN, 0.16]]) { ctx.strokeStyle = col; ctx.lineWidth = w * S; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.quadraticCurveTo((X + cx) / 2, Math.max(Y, cy) + 0.7 * S, cx + (X - cx) * k, cy + (Y - cy) * k); ctx.stroke(); }
      if (Math.random() < 0.5) burst(g.car.x + (Math.random() - 0.5) * 12, g.car.y + 7, 2, { color: [GREEN, '#ffcf3f', '#ff5f8d', '#58b7ff'], v: 2, life: 2.2, size: 0.24, g: 4 });
    }
  }

  // Things that happened, as the game tells them
  function event(name, data, g) {
    const s = g.car;
    if (name === 'grab') burst(s.cable.x, s.cable.y, 7, { color: ['#fff', GREEN], v: 5, life: 0.3, size: 0.1 });
    else if (name === 'slick') burst(s.cable.x, s.cable.y, 9, { color: ['#c9f3ff', '#fff'], v: 5, life: 0.45, size: 0.12 });
    else if (name === 'snap') burst(s.x, s.y + 1, 14, { color: ['#c65a1e', '#8a3510', '#e88538'], v: 5, life: 0.7, size: 0.2 });
    else if (name === 'bump' || name === 'boing') {
      if (data.v > 3) burst(data.x, data.y, Math.min(12, Math.round(data.v)), { color: ['rgba(255,255,255,.8)', 'rgba(190,180,200,.8)'], a: Math.atan2(data.ny, data.nx), spread: 2.6, v: Math.min(6, data.v * 0.4), life: 0.4, size: 0.16, g: 5 });
      if (data.v > 12) shake = Math.min(1, data.v / 26);
    } else if (name === 'fallEnd') shake = Math.min(1, 0.3 + data / 60);
  }

  return {
    resize, draw, event,
    // the screen's own pixels (CSS) to the angle from the car
    angleTo: (g, x, y) => Math.atan2(py(g.car.y) - y * dpr, x * dpr - px(g.car.x)),
    where: (x, y) => [px(x) / dpr, py(y) / dpr],
    get scale() { return S / dpr; },
  };
}
