// Cable Climb's physics: one round car, a mountain of convex shapes and a
// cable. Pure (no DOM), so tools/test-cableclimb.mjs can climb it in node.
//
// Units are meters and seconds, y points up, and the ground is y = 0. A tick
// is 1/120 s. The car has no motor: it only moves by throwing its cable,
// being reeled in, swinging, and letting go.
//
// Input for a tick: { hold, angle, ux, uy }. Holding throws the cable towards
// angle and then reels the car in; letting go drops the cable. While it hangs,
// ux (-1..1) swings it and uy < 0 lets cable out.

export const TICK = 1 / 120;
export const R = 0.55;              // the car, as the mountain feels it
export const RANGE = 9;             // the cable's length

const G = 18;
const CABLE_V = 48;                 // how fast the clamp flies
const REEL = 11.5, REEL_UP = 36;    // winch: top speed, and how fast it gets there
const PAY = 5;                      // letting cable out
const SWING = 12;                   // push along the swing
const MISS_WAIT = 0.35;             // winding in after a miss
const SHORT = R + 0.15;             // as close as the winch pulls
const MAX_V = 32;
const WEAK_TIME = 1.1;              // a rusty plate holds the cable this long
const WALL = 12.6;                  // the edges of the world
const ROW = 4;
const MU = { grip: 0.62, weak: 0.62, slick: 0.04, tire: 0.7 };
const ASSIST = [0, 1.5, -1.5, 3, -3, 4.5, -4.5].map(d => d * Math.PI / 180);

const sign = v => (v < 0 ? -1 : 1);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------- the mountain ----------

// level: { bodies: [{ kind, mat, pts: [[x, y], ...], move? }], winds, top }
// pts are counterclockwise and convex; move is { ax, ay, period, phase }
export function createWorld(level) {
  const rows = new Map();
  const bodies = level.bodies.map((b, id) => {
    const n = b.pts.length, xs = b.pts.map(p => p[0]), ys = b.pts.map(p => p[1]);
    const nx = [], ny = [], d = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ex = xs[j] - xs[i], ey = ys[j] - ys[i], l = Math.hypot(ex, ey);
      nx.push(ey / l); ny.push(-ex / l); d.push((xs[i] * ey - ys[i] * ex) / l);
    }
    const mx = Math.abs(b.move?.ax || 0), my = Math.abs(b.move?.ay || 0);
    const body = {
      ...b, id, n, xs, ys, nx, ny, d, mat: b.mat || 'grip', stamp: 0,
      x0: Math.min(...xs) - mx, x1: Math.max(...xs) + mx, y0: Math.min(...ys) - my, y1: Math.max(...ys) + my,
      ox: 0, oy: 0, vx: 0, vy: 0,
    };
    for (let r = Math.floor(body.y0 / ROW); r <= Math.floor(body.y1 / ROW); r++) {
      if (!rows.has(r)) rows.set(r, []);
      rows.get(r).push(body);
    }
    return body;
  });
  return { bodies, rows, movers: bodies.filter(b => b.move), winds: level.winds || [], top: level.top, stamp: 0, at: -1 };
}

// Moving pieces go back and forth on a fixed clock, so a climb can be saved
// and picked up, or replayed, from the time alone
export function place(w, t) {
  if (w.at === t) return;
  w.at = t;
  for (const b of w.movers) {
    const k = 2 * Math.PI / b.move.period, a = k * t + (b.move.phase || 0);
    b.ox = (b.move.ax || 0) * Math.sin(a); b.oy = (b.move.ay || 0) * Math.sin(a);
    b.vx = (b.move.ax || 0) * k * Math.cos(a); b.vy = (b.move.ay || 0) * k * Math.cos(a);
  }
}

const found = [];
function near(w, y0, y1) {
  found.length = 0;
  const s = ++w.stamp;
  for (let r = Math.floor(y0 / ROW); r <= Math.floor(y1 / ROW); r++) {
    const row = w.rows.get(r);
    if (row) for (const b of row) if (b.stamp !== s) { b.stamp = s; if (b.y1 >= y0 && b.y0 <= y1) found.push(b); }
  }
  return found;
}

// The first shape on the way from (x, y) to (x2, y2): { b, t, out, nx, ny }
// with t and out from 0 to 1, or null. from > 0 skips shapes left before it.
const hit = { b: null, t: 0, out: 0, nx: 0, ny: 0 };
export function cast(w, x, y, x2, y2, minDepth = 0) {
  const dx = x2 - x, dy = y2 - y, len = Math.hypot(dx, dy);
  hit.b = null; hit.t = 2;
  const x0 = Math.min(x, x2), x1 = Math.max(x, x2);
  for (const b of near(w, Math.min(y, y2), Math.max(y, y2))) {
    if (b.x1 < x0 || b.x0 > x1) continue;
    const px = x - b.ox, py = y - b.oy;
    let t0 = 0, t1 = 1, e = -1;
    for (let i = 0; i < b.n; i++) {
      const dist = b.nx[i] * px + b.ny[i] * py - b.d[i], sp = b.nx[i] * dx + b.ny[i] * dy;
      if (Math.abs(sp) < 1e-12) { if (dist > 0) { t1 = -1; break; } continue; }
      const t = -dist / sp;
      if (sp < 0) { if (t > t0) { t0 = t; e = i; } } else if (t < t1) t1 = t;
      if (t0 > t1) break;
    }
    if (t0 > t1 || (t1 - t0) * len <= minDepth) continue;
    if (minDepth === 0 && e < 0) continue;   // it starts inside: not a surface it can see
    if (t0 < hit.t) { hit.b = b; hit.t = t0; hit.out = t1; hit.nx = e < 0 ? 0 : b.nx[e]; hit.ny = e < 0 ? 0 : b.ny[e]; }
  }
  return hit.b ? hit : null;
}

// ---------- the car ----------

export function createCar(x, y, t = 0) {
  return {
    x, y, vx: 0, vy: 0, t, touch: 9, rest: 0, ground: null, nx: 0, ny: 1, air: y, armed: false,
    cable: { mode: 'off', wait: 0, x, y, dx: 0, dy: 0, len: 0, rate: 0, on: 0, blocked: 0, piv: [] },
  };
}
export function cloneCar(s) {
  return { ...s, cable: { ...s.cable, piv: s.cable.piv.map(p => ({ ...p })) } };
}

export const pivotX = p => p.x + p.b.ox;
export const pivotY = p => p.y + p.b.oy;

// Where a throw at this angle would land: { x, y, mat } or null. A throw that
// only just misses (or would glance off glass) is nudged onto what it nearly hit.
export function aim(w, s, angle) {
  let first = null;
  for (const off of ASSIST) {
    const a = angle + off, dx = Math.cos(a), dy = Math.sin(a);
    const h = cast(w, s.x, s.y, s.x + dx * RANGE, s.y + dy * RANGE);
    if (!h) continue;
    const r = { a, x: s.x + dx * RANGE * h.t, y: s.y + dy * RANGE * h.t, mat: h.b.mat, b: h.b };
    if (h.b.mat !== 'slick') return r;
    first ??= r;
  }
  return first;
}

function letGo(s, wait) {
  const c = s.cable;
  c.mode = 'off'; c.wait = wait; c.piv.length = 0; c.rate = 0;
}

function cable(w, s, inp, ev) {
  const c = s.cable;
  if (c.wait > 0) c.wait -= TICK;
  if (!inp.hold) {
    if (c.mode === 'on') ev?.('release');
    if (c.mode !== 'off') letGo(s, 0.05);
    s.armed = true;
    return;
  }
  if (c.mode === 'off' && s.armed && c.wait <= 0) {
    s.armed = false;
    const a = aim(w, s, inp.angle)?.a ?? inp.angle;
    c.mode = 'fly'; c.x = s.x; c.y = s.y; c.dx = Math.cos(a); c.dy = Math.sin(a); c.len = 0;
    ev?.('fire');
  }
  if (c.mode !== 'fly') return;
  const x = c.x + c.dx * CABLE_V * TICK, y = c.y + c.dy * CABLE_V * TICK;
  const h = cast(w, c.x, c.y, x, y);
  if (h) {
    const hx = c.x + (x - c.x) * h.t, hy = c.y + (y - c.y) * h.t;
    if (h.b.mat === 'slick') { c.x = hx; c.y = hy; ev?.('slick', h.b); letGo(s, MISS_WAIT); return; }
    c.mode = 'on'; c.on = 0; c.rate = 0; c.blocked = 0; c.side = 0;
    c.piv.push({ b: h.b, x: hx + h.nx * 0.02 - h.b.ox, y: hy + h.ny * 0.02 - h.b.oy, side: 0 });
    c.len = Math.hypot(s.x - hx, s.y - hy);
    c.x = hx; c.y = hy;
    ev?.('grab', h.b);
    return;
  }
  c.x = x; c.y = y;
  if (Math.hypot(x - s.x, y - s.y) > RANGE) { ev?.('miss'); letGo(s, MISS_WAIT); }
}

// Bend the cable round a corner it has swung into, and straighten it again
// when the car swings back
function wrap(w, s, px, py, ev) {
  const c = s.cable;
  for (let k = 0; k < 3 && c.piv.length > 1; k++) {
    const p = c.piv[c.piv.length - 1], q = c.piv[c.piv.length - 2];
    const x = pivotX(p), y = pivotY(p), qx = pivotX(q), qy = pivotY(q);
    if (((x - qx) * (s.y - y) - (y - qy) * (s.x - x)) * p.side >= 0) break;
    c.piv.pop();
    c.len += Math.hypot(x - qx, y - qy);
  }
  for (let k = 0; k < 2; k++) {
    const p = c.piv[c.piv.length - 1], x = pivotX(p), y = pivotY(p);
    const h = cast(w, x, y, s.x, s.y, 0.06);
    if (!h) { c.blocked = 0; return; }
    const b = h.b, ox = px - x, oy = py - y, nx = s.x - x, ny = s.y - y;
    const side = sign(ox * ny - oy * nx), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    let best = null, least = 9;
    for (let i = 0; i < b.n; i++) {
      const vx = b.xs[i] + b.ox - x, vy = b.ys[i] + b.oy - y, l = Math.hypot(vx, vy);
      if (l < 0.08 || vx * nx + vy * ny <= 0) continue;
      if ((ox * vy - oy * vx) * side < -0.03 * l || (nx * vy - ny * vx) * side > 0.001 * l) continue;
      const turn = Math.abs(Math.atan2(ox * vy - oy * vx, ox * vx + oy * vy));
      if (turn < least) { least = turn; best = i; }
    }
    if (best === null) {
      // no corner to go round (a piece moved through the cable): it tears loose
      c.blocked += TICK;
      if (c.blocked > 0.25) { ev?.('release'); letGo(s, 0.05); }
      return;
    }
    const e = Math.hypot(b.xs[best] - cx, b.ys[best] - cy) || 1;
    const v = { b, x: b.xs[best] + (b.xs[best] - cx) / e * 0.03, y: b.ys[best] + (b.ys[best] - cy) / e * 0.03, side };
    c.len = Math.max(0.3, c.len - Math.hypot(pivotX(v) - x, pivotY(v) - y));
    c.piv.push(v);
    px = s.x; py = s.y;
  }
}

function pull(s, inp) {
  const c = s.cable, p = c.piv[c.piv.length - 1];
  const x = pivotX(p), y = pivotY(p);
  let dx = s.x - x, dy = s.y - y, d = Math.hypot(dx, dy) || 1e-6;
  dx /= d; dy /= d;
  const ux = inp.ux || 0, uy = inp.uy || 0;
  // push along the swing
  if (ux) { const a = ux * SWING * TICK * Math.abs(dy); s.vx += -dy * sign(-dy) * a; s.vy += dx * sign(-dy) * a; }
  if (uy < -0.4) { c.rate = 0; c.len = Math.min(RANGE + 1, c.len + PAY * TICK * -uy); }
  else if (Math.abs(ux) > 0.5 && uy < 0.4) c.rate = Math.max(0, c.rate - REEL_UP * TICK);   // only swinging: the winch rests
  else c.rate = Math.min(REEL, c.rate + REEL_UP * TICK);
  if (c.rate > 0) c.len = Math.max(SHORT, c.len - c.rate * TICK);
  if (d > c.len) {
    s.x = x + dx * c.len; s.y = y + dy * c.len;
    const rate = c.len > SHORT ? c.rate : 0;
    const v = (s.vx - p.b.vx) * dx + (s.vy - p.b.vy) * dy;
    if (v > -rate) { s.vx += dx * (-rate - v); s.vy += dy * (-rate - v); }
  }
}

function collide(w, s, ev) {
  let ground = null, gy = -2;
  s.touch += TICK;
  for (const b of near(w, s.y - R - 0.05, s.y + R + 0.05)) {
    if (s.x + R < b.x0 || s.x - R > b.x1) continue;
    const px = s.x - b.ox, py = s.y - b.oy;
    let deep = -1e9, e = 0;
    for (let i = 0; i < b.n; i++) { const v = b.nx[i] * px + b.ny[i] * py - b.d[i]; if (v > deep) { deep = v; e = i; } }
    if (deep >= R) continue;
    let nx = b.nx[e], ny = b.ny[e], dist = deep;
    if (deep > 0) {
      // outside: the nearest point may be a corner
      const j = (e + 1) % b.n, ex = b.xs[j] - b.xs[e], ey = b.ys[j] - b.ys[e];
      const k = clamp(((px - b.xs[e]) * ex + (py - b.ys[e]) * ey) / (ex * ex + ey * ey), 0, 1);
      const qx = px - b.xs[e] - ex * k, qy = py - b.ys[e] - ey * k;
      dist = Math.hypot(qx, qy);
      if (dist >= R) continue;
      nx = qx / dist; ny = qy / dist;
    }
    s.x += nx * (R - dist); s.y += ny * (R - dist);
    let rx = s.vx - b.vx, ry = s.vy - b.vy;
    const vn = rx * nx + ry * ny;
    if (vn < 0) {
      const tire = b.mat === 'tire';
      const back = tire ? (vn < -2.5 ? 0.82 : 0) : vn < -4 ? 0.16 : 0;
      const jn = -vn * (1 + back);
      rx += nx * jn; ry += ny * jn;
      const vt = rx * -ny + ry * nx, f = MU[b.mat] * Math.min(jn, 6);
      const cut = Math.abs(vt) <= f ? vt : f * sign(vt);
      rx += ny * cut; ry -= nx * cut;
      s.vx = rx + b.vx; s.vy = ry + b.vy;
      if (vn < -1.6) ev?.(tire ? 'boing' : 'bump', { v: -vn, x: s.x - nx * R, y: s.y - ny * R, nx, ny, b });
    }
    s.touch = 0;
    if (ny > gy) { gy = ny; ground = b; s.nx = nx; s.ny = ny; }
  }
  s.ground = ground;
}

export function step(w, s, inp, ev) {
  s.t += TICK;
  place(w, s.t);
  cable(w, s, inp, ev);
  s.vy -= G * TICK;
  for (const g of w.winds) if (s.y > g.y0 && s.y < g.y1) s.vx += gust(g, s.t) * TICK;
  const px = s.x, py = s.y, c = s.cable;
  const v = Math.hypot(s.vx, s.vy);
  if (v > MAX_V) { s.vx *= MAX_V / v; s.vy *= MAX_V / v; }
  s.x += s.vx * TICK; s.y += s.vy * TICK;
  if (c.mode === 'on') pull(s, inp);
  collide(w, s, ev);
  if (s.x < -WALL) { s.x = -WALL; if (s.vx < 0) s.vx *= -0.2; }
  if (s.x > WALL) { s.x = WALL; if (s.vx > 0) s.vx *= -0.2; }
  if (c.mode === 'on') {
    wrap(w, s, px, py, ev);
    if (c.mode === 'on') {
      // held back by the mountain: the winch slips instead of winding up slack
      const p = c.piv[c.piv.length - 1], d = Math.hypot(s.x - pivotX(p), s.y - pivotY(p));
      if (d > c.len + 0.04) { c.len = d - 0.04; c.rate = Math.min(c.rate, 3); }
      c.on += TICK;
      if (c.piv[0].b.mat === 'weak' && c.on > WEAK_TIME) { ev?.('snap', c.piv[0].b); letGo(s, 0.2); }
    }
  }
  const still = s.touch < 0.05 && c.mode !== 'on' && Math.hypot(s.vx - (s.ground?.vx || 0), s.vy - (s.ground?.vy || 0)) < 0.35;
  s.rest = still ? s.rest + TICK : 0;
}

// Wind comes and goes: g.push is its strongest, in m/s², and its sign the way it blows
export function gust(g, t) {
  const k = Math.sin(2 * Math.PI * t / g.period + (g.phase || 0));
  return k > 0 ? g.push * k : 0;
}
export { WEAK_TIME };
