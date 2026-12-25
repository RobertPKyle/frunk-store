// Pinball physics: one or more balls on a tilted table of walls, posts,
// bumpers, slingshots, flippers, drop targets, sensors, a saucer and a ramp
// the ball rides on a rail. Pure (no DOM), so tools/test-pinball.mjs can run
// thousands of balls in node.
//
// Units: the table is 600 wide and 1260 tall, y grows down the table. Time in
// seconds. The world steps at TICK and splits every tick into substeps short
// enough that no ball moves more than half its radius per substep, so walls a
// few units thick can't be skipped.

export const R = 14;               // ball radius
export const TICK = 1 / 120;       // one physics tick
const GRAVITY = 2050;              // along the table, units/s²
const DRAG = 0.12;                 // rolling loss per second
const MAX_SPEED = 5200;
const FLIP_UP = 36;                // flipper speed, rad/s
const FLIP_DOWN = 15;
const STILL_SPEED = 9;             // slower than this counts as resting

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// A wall made of segments from a polyline. Material sets restitution (e) and
// how much the surface drags along it (f).
const MATERIAL = {
  metal: { e: 0.42, f: 0.012 },
  plastic: { e: 0.5, f: 0.015 },
  rubber: { e: 0.78, f: 0.03 },
  gate: { e: 0.3, f: 0.01 },
  target: { e: 0.5, f: 0.02 },
};

function segment(ax, ay, bx, by, props) {
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
  const ux = dx / len, uy = dy / len;
  // normal pointing to the left of a->b in screen space (y down): (uy, -ux)
  return { ax, ay, bx, by, ux, uy, len, nx: uy, ny: -ux, on: true, ...MATERIAL[props.mat || 'metal'], ...props };
}

export function createWorld(table, rng = Math.random) {
  const segs = [];
  const circles = [];
  const sensors = [];
  const events = [];

  for (const w of table.walls) {
    for (let i = 0; i + 1 < w.pts.length; i++) {
      const [ax, ay] = w.pts[i], [bx, by] = w.pts[i + 1];
      segs.push(segment(ax, ay, bx, by, { mat: w.mat, tag: w.tag, oneWay: w.oneWay, layer: w.layer }));
    }
  }
  for (const p of table.posts) circles.push({ ...p, ...MATERIAL[p.mat || 'rubber'], on: true });
  for (const b of table.bumpers) circles.push({ ...b, e: 0.6, f: 0.02, kick: 1500, tag: b.tag, bumper: true, on: true, cool: 0 });
  for (const s of table.slings) {
    segs.push(segment(s.a[0], s.a[1], s.b[0], s.b[1], { mat: 'rubber', tag: s.tag, kick: 1150, minHit: 140, cool: 0 }));
  }
  const drops = table.drops.map((d, i) => {
    const seg = segment(d.a[0], d.a[1], d.b[0], d.b[1], { mat: 'target', tag: 'drop', index: i, drop: true, minHit: 40 });
    segs.push(seg);
    return seg;
  });
  for (const s of table.sensors) {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    sensors.push({ ...s, ax: s.a[0], ay: s.a[1], dx, dy, cool: 0 });
  }
  const pits = table.pits.map(p => ({ ...p }));
  const rails = table.rails;

  const flippers = table.flippers.map(f => ({
    ...f, a: f.rest, w: 0, held: false, on: true,
  }));

  const pl = table.plunger;
  const plunger = segment(pl.x0, pl.y, pl.x1, pl.y, { mat: 'metal', tag: 'plunger' });
  plunger.pull = 0;
  plunger.held = false;
  segs.push(plunger);

  const world = {
    balls: [], flippers, drops, sensors, pits, segs, circles, events, plunger, rails,
    time: 0, nextId: 1,
    pull: 0,            // plunger pull 0..1, for drawing
    flippersOn: true,   // off after a tilt
    bounds: table.bounds,
  };

  world.addBall = (x, y, vx = 0, vy = 0) => {
    const b = { id: world.nextId++, x, y, vx, vy, mode: 'play', still: 0, flipT: 0, pitIgnore: 0, rail: null, h: 0, sensorCool: {} };
    world.balls.push(b);
    return b;
  };
  world.ballInLane = () => world.balls.find(b => b.mode === 'play' && b.x > pl.x0 && b.y > pl.laneTop);
  world.laneClear = () => !world.balls.some(b => b.mode === 'play' && b.x > pl.x0 - R && b.y > pl.laneTop - 60);
  world.restingOnPlunger = b => b && b.x > pl.x0 && Math.abs(b.y + R - plunger.ay) < 6 && Math.abs(b.vy) < 120;

  world.setFlipper = (side, held) => {
    for (const f of flippers) if (f.side === side) f.held = held && world.flippersOn;
  };
  world.setPull = held => { plunger.held = held; };

  // Fire the plunger at a power 0..1; true if a ball was sitting on it. A ball
  // follows a plunger being drawn back in small hops, up to 5 units off it and
  // at up to 210 a second: that counts too, or letting go would do nothing.
  world.launch = power => {
    const b = world.balls.find(b => b.mode === 'play' && b.x > pl.x0 && Math.abs(b.y + R - plunger.ay) < 8 && Math.abs(b.vy) < 300);
    plunger.pull = 0;
    syncPlunger();
    if (!b) return false;
    b.vy = -(pl.min + (pl.max - pl.min) * clamp(power, 0, 1)) * (1 + (rng() - 0.5) * 0.02);
    b.y -= 2;
    events.push({ type: 'launch', power, ball: b });
    return true;
  };

  world.nudge = (dx, dy) => {
    for (const b of world.balls) if (b.mode === 'play' && b.x < pl.x0) { b.vx += dx; b.vy += dy; }
  };

  world.eject = (b, vx, vy) => {
    b.mode = 'play'; b.vx = vx; b.vy = vy; b.pitIgnore = 0.5; b.still = 0;
  };

  world.resetDrops = () => { for (const d of drops) d.on = true; };

  function syncPlunger() {
    plunger.ay = plunger.by = pl.y + plunger.pull * pl.travel;
    // the plunger springs back faster than any step: carry a ball sitting
    // below its new place up with it, so the ball never ends up underneath
    for (const b of world.balls) {
      if (b.mode === 'play' && b.x > pl.x0 && b.y > plunger.ay - R) { b.y = plunger.ay - R; if (b.vy > 0) b.vy = 0; }
    }
  }

  // ---------- collision ----------

  function resolve(b, nx, ny, pen, e, f, svx, svy) {
    b.x += nx * pen; b.y += ny * pen;
    const rvx = b.vx - svx, rvy = b.vy - svy;
    const vn = rvx * nx + rvy * ny;
    if (vn >= 0) return 0;
    const tvx = rvx - vn * nx, tvy = rvy - vn * ny;
    const bounce = -vn < 70 ? 0 : e;   // no bounce when nearly resting: stops jitter
    const j = -(1 + bounce) * vn;
    b.vx += j * nx - f * tvx;
    b.vy += j * ny - f * tvy;
    return -vn;
  }

  function hitSegment(b, s) {
    let px = b.x - s.ax, py = b.y - s.ay;
    let t = px * s.ux + py * s.uy;
    if (t < 0) t = 0; else if (t > s.len) t = s.len;
    const qx = s.ax + s.ux * t, qy = s.ay + s.uy * t;
    let dx = b.x - qx, dy = b.y - qy;
    const d2 = dx * dx + dy * dy;
    if (d2 >= R * R) return;
    if (s.oneWay) {
      // only blocks a ball on its normal side
      if ((b.x - s.ax) * s.nx + (b.y - s.ay) * s.ny < 0) return;
    }
    let d = Math.sqrt(d2), nx, ny;
    if (d < 1e-6) { nx = s.nx; ny = s.ny; d = 0; } else { nx = dx / d; ny = dy / d; }
    const impact = resolve(b, nx, ny, R - d, s.e, s.f, 0, 0);
    if (s.drop) {
      if (impact > s.minHit) { s.on = false; events.push({ type: 'drop', index: s.index, x: qx, y: qy }); }
      else if (impact > 0) events.push({ type: 'wall', impact, x: qx, y: qy });
      return;
    }
    if (s.kick && impact > s.minHit && s.cool <= 0) {
      // slingshot: kick the ball away along the face's normal
      const side = (b.x - s.ax) * s.nx + (b.y - s.ay) * s.ny >= 0 ? 1 : -1;
      b.vx += s.nx * side * s.kick; b.vy += s.ny * side * s.kick;
      s.cool = 0.12; s.flash = 0.12;
      events.push({ type: 'sling', tag: s.tag, x: qx, y: qy });
      return;
    }
    if (impact > 260) events.push({ type: 'wall', impact, x: qx, y: qy });
  }

  function hitCircle(b, c) {
    const dx = b.x - c.x, dy = b.y - c.y, rr = c.r + R;
    const d2 = dx * dx + dy * dy;
    if (d2 >= rr * rr) return;
    const d = Math.sqrt(d2) || 1e-6, nx = dx / d, ny = dy / d;
    const impact = resolve(b, nx, ny, rr - d, c.e, c.f, 0, 0);
    if (c.bumper) {
      if (c.cool <= 0) {
        // pop bumper: whatever came in, leave at kick speed
        const vn = b.vx * nx + b.vy * ny;
        if (vn < c.kick) { b.vx += nx * (c.kick - vn); b.vy += ny * (c.kick - vn); }
        c.cool = 0.08; c.flash = 0.14;
        events.push({ type: 'bumper', tag: c.tag, x: c.x, y: c.y });
      }
      return;
    }
    if (impact > 260) events.push({ type: 'wall', impact, x: c.x, y: c.y });
  }

  function flipperGeom(f) {
    const dx = Math.cos(f.a) * f.side, dy = Math.sin(f.a);
    return { dx, dy, tx: f.x + dx * f.len, ty: f.y + dy * f.len };
  }
  world.flipperGeom = flipperGeom;

  function hitFlipper(b, f) {
    const { dx, dy } = flipperGeom(f);
    const px = b.x - f.x, py = b.y - f.y;
    if (px * px + py * py > (f.len + f.rb + R) ** 2) return;
    let t = (px * dx + py * dy) / f.len;
    t = clamp(t, 0, 1);
    const qx = f.x + dx * f.len * t, qy = f.y + dy * f.len * t;
    const rr = f.rb + (f.rt - f.rb) * t;
    const ex = b.x - qx, ey = b.y - qy;
    const d2 = ex * ex + ey * ey, lim = rr + R;
    if (d2 >= lim * lim) return;
    const d = Math.sqrt(d2) || 1e-6, nx = ex / d, ny = ey / d;
    // surface speed at the contact point from the flipper's swing
    const cx = qx + nx * rr - f.x, cy = qy + ny * rr - f.y;
    const ww = f.w * f.side;
    const svx = -ww * cy, svy = ww * cx;
    const impact = resolve(b, nx, ny, lim - d, f.e, 0.02, svx, svy);
    b.flipT = 0.3;
    if (impact > 260 && f.w === 0) events.push({ type: 'wall', impact, x: qx, y: qy, soft: true });
  }

  function hitBalls() {
    const bs = world.balls;
    for (let i = 0; i < bs.length; i++) {
      const a = bs[i];
      if (a.mode !== 'play') continue;
      for (let j = i + 1; j < bs.length; j++) {
        const c = bs[j];
        if (c.mode !== 'play') continue;
        const dx = c.x - a.x, dy = c.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 >= 4 * R * R) continue;
        const d = Math.sqrt(d2) || 1e-6, nx = dx / d, ny = dy / d, pen = (2 * R - d) / 2;
        a.x -= nx * pen; a.y -= ny * pen; c.x += nx * pen; c.y += ny * pen;
        const vn = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
        if (vn < 0) {
          const j2 = -vn * 0.95;
          a.vx -= nx * j2; a.vy -= ny * j2; c.vx += nx * j2; c.vy += ny * j2;
          if (-vn > 200) events.push({ type: 'wall', impact: -vn, x: a.x + nx * R, y: a.y + ny * R });
        }
      }
    }
  }

  // ---------- sensors ----------

  function crossings(b, ox, oy) {
    const mx = b.x - ox, my = b.y - oy;
    for (const s of sensors) {
      // side of the old and new centre against the sensor line
      const so = (ox - s.ax) * s.dy - (oy - s.ay) * s.dx;
      const sn = (b.x - s.ax) * s.dy - (b.y - s.ay) * s.dx;
      if ((so < 0) === (sn < 0)) continue;
      // where along the sensor the path crossed
      const den = mx * s.dy - my * s.dx;
      if (Math.abs(den) < 1e-9) continue;
      const u = ((ox - s.ax) * my - (oy - s.ay) * mx) / -den;
      if (u < -0.02 || u > 1.02) continue;
      const dir = sn > 0 ? 1 : -1;
      const key = s.tag;
      if ((b.sensorCool[key] || 0) > world.time) continue;
      b.sensorCool[key] = world.time + (s.cool || 0.15);
      if (s.rail && dir === s.railDir && b.mode === 'play') {
        enterRail(b, s.rail);
        events.push({ type: 'rail', tag: s.rail, ball: b });
        return;
      }
      const speed = Math.hypot(b.vx, b.vy);
      events.push({ type: 'cross', tag: s.tag, dir, speed, vx: b.vx, vy: b.vy, ball: b, x: b.x, y: b.y });
    }
  }

  function pitPull(b, h) {
    if (b.pitIgnore > 0) return;
    for (const p of pits) {
      const dx = p.x - b.x, dy = p.y - b.y, d = Math.hypot(dx, dy);
      if (d > p.r) continue;
      // a dip: pulls toward the middle and soaks up speed
      const k = p.pull * (1 - d / p.r);
      if (d > 1e-6) { b.vx += (dx / d) * k * h; b.vy += (dy / d) * k * h; }
      const damp = 1 - p.damp * h;
      b.vx *= damp; b.vy *= damp;
      if (d < 6 && Math.hypot(b.vx, b.vy) < p.hold) {
        b.mode = 'held'; b.x = p.x; b.y = p.y; b.vx = b.vy = 0; b.pit = p.tag;
        events.push({ type: 'capture', tag: p.tag, ball: b });
        return;
      }
    }
  }

  // ---------- rails ----------

  function enterRail(b, name) {
    const r = rails[name];
    if (!r.cum) {
      r.cum = [0];
      for (let i = 1; i < r.pts.length; i++) {
        r.cum.push(r.cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
      }
      r.length = r.cum[r.cum.length - 1];
    }
    b.mode = 'rail';
    b.rail = { name, s: 0, v: clamp(Math.hypot(b.vx, b.vy) * 0.8, r.minSpeed, r.maxSpeed) };
  }

  function railPoint(r, s) {
    let i = 1;
    while (i < r.cum.length - 1 && r.cum[i] < s) i++;
    const s0 = r.cum[i - 1], s1 = r.cum[i];
    const t = s1 > s0 ? clamp((s - s0) / (s1 - s0), 0, 1) : 0;
    const [x0, y0, h0 = 0] = r.pts[i - 1], [x1, y1, h1 = 0] = r.pts[i];
    return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, h: h0 + (h1 - h0) * t, dx: (x1 - x0) / (s1 - s0 || 1), dy: (y1 - y0) / (s1 - s0 || 1) };
  }

  function stepRail(b, dt) {
    const r = rails[b.rail.name];
    const rb = b.rail;
    rb.v = Math.max(r.minSpeed * 0.8, rb.v - r.decel * dt);
    rb.s += rb.v * dt;
    const p = railPoint(r, Math.min(rb.s, r.length));
    b.x = p.x; b.y = p.y; b.h = p.h;
    if (rb.s >= r.length) {
      b.mode = 'play'; b.h = 0; b.rail = null;
      b.vx = p.dx * r.exitSpeed; b.vy = p.dy * r.exitSpeed;
      b.still = 0;
      events.push({ type: 'railEnd', tag: r.tag || 'ramp', ball: b });
    }
  }

  // ---------- step ----------

  world.step = (dt = TICK) => {
    world.time += dt;
    // plunger
    if (plunger.held) plunger.pull = Math.min(1, plunger.pull + dt / pl.pullTime);
    syncPlunger();
    world.pull = plunger.pull;

    for (const c of circles) { if (c.cool > 0) c.cool -= dt; if (c.flash > 0) c.flash -= dt; }
    for (const s of segs) { if (s.cool > 0) s.cool -= dt; if (s.flash > 0) s.flash -= dt; }

    let fastest = 0;
    for (const b of world.balls) if (b.mode === 'play') fastest = Math.max(fastest, Math.hypot(b.vx, b.vy));
    const n = clamp(Math.ceil((fastest * dt) / (R * 0.45)), 3, 14);
    const h = dt / n;

    for (let k = 0; k < n; k++) {
      for (const f of flippers) {
        const held = f.held && world.flippersOn;
        if (held && f.a > f.up) { f.w = -FLIP_UP; f.a = Math.max(f.up, f.a + f.w * h); if (f.a === f.up) f.w = 0; }
        else if (!held && f.a < f.rest) { f.w = FLIP_DOWN; f.a = Math.min(f.rest, f.a + f.w * h); if (f.a === f.rest) f.w = 0; }
        else f.w = 0;
      }
      for (const b of world.balls) {
        if (b.mode !== 'play') continue;
        const ox = b.x, oy = b.y;
        b.vy += GRAVITY * h;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp > MAX_SPEED) { b.vx *= MAX_SPEED / sp; b.vy *= MAX_SPEED / sp; }
        const drag = 1 - DRAG * h;
        b.vx *= drag; b.vy *= drag;
        b.x += b.vx * h; b.y += b.vy * h;
        for (let it = 0; it < 2; it++) {
          for (const s of segs) if (s.on) hitSegment(b, s);
          for (const c of circles) if (c.on) hitCircle(b, c);
          for (const f of flippers) hitFlipper(b, f);
        }
        pitPull(b, h);
        if (b.mode === 'play') crossings(b, ox, oy);
      }
      hitBalls();
    }

    for (const b of [...world.balls]) {
      if (b.mode === 'rail') { stepRail(b, dt); continue; }
      if (b.pitIgnore > 0) b.pitIgnore -= dt;
      if (b.flipT > 0) b.flipT -= dt;
      if (b.mode !== 'play') continue;
      // drained
      if (b.y > world.bounds.drain) {
        world.balls.splice(world.balls.indexOf(b), 1);
        events.push({ type: 'drain', ball: b });
        continue;
      }
      // left the table through a gap (should never happen; the test counts it)
      if (b.x < -40 || b.x > world.bounds.w + 40 || b.y < -60) {
        world.balls.splice(world.balls.indexOf(b), 1);
        events.push({ type: 'escaped', ball: b, x: b.x, y: b.y });
        continue;
      }
      // a ball resting somewhere it shouldn't: the machine "searches" and kicks it
      const speed = Math.hypot(b.vx, b.vy);
      if (speed < STILL_SPEED && b.flipT <= 0 && b.x < pl.x0) b.still += dt; else b.still = 0;
      if (b.still > 2.5) {
        b.still = 0;
        b.vx = (rng() - 0.5) * 500; b.vy = -500 - rng() * 300;
        events.push({ type: 'stuck', x: b.x, y: b.y, ball: b });
      }
    }
  };

  world.takeEvents = () => events.splice(0, events.length);
  return world;
}
