// Night Drive: the table's shape. Everything physical (walls, posts,
// bumpers, slingshots, flippers, drop targets, sensors, the saucer, the ramp
// rail) and where the lights sit. physics.js and render.js both read it.
//
// The table is 600 x 1260, y down. The shooter lane runs up the right side
// (x 540-580), so the playfield's middle is x = 280 and the right side mirrors
// the left with x' = 560 - x.

export const W = 600, H = 1260, CX = 280;
const mx = x => 2 * CX - x;

// points on a circle, angles in degrees counterclockwise from +x (y up)
function arc(cx, cy, r, a0, a1, steps) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = ((a0 + ((a1 - a0) * i) / steps) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy - r * Math.sin(a)]);
  }
  return pts;
}

// which side of the line a->b a point is on, in physics.js's sign convention
function side(a, b, p) {
  return (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]) > 0 ? 1 : -1;
}

export function buildTable() {
  const walls = [], posts = [], sensors = [];

  // ---- outside: left wall, the dome, the shooter lane ----
  const dome = arc(300, 300, 280, 180, 0, 40);
  walls.push({ pts: [[20, 1262], ...dome, [580, 1262]], mat: 'metal', kind: 'rail' });
  walls.push({ pts: [[540, 1262], [540, 345]], mat: 'metal', kind: 'rail' });
  // one-way gate at the top of the shooter lane: out yes, back in no
  walls.push({ pts: [[540, 345], [580, 300]], mat: 'gate', kind: 'gate', oneWay: true });

  // ---- left orbit: a lane up the left wall that carries on round the dome ----
  const orbitArc = arc(300, 300, 234, 180, 125, 14);
  // its bottom flares out to the right, a funnel for shots from the right flipper
  walls.push({ pts: [[98, 652], [66, 568], ...orbitArc], mat: 'metal', kind: 'rail' });
  posts.push({ x: 98, y: 652, r: 5, mat: 'rubber' });

  // ---- the ramp's entrance lane (the ramp itself is a rail above the table) ----
  const m0 = [178, 610], m1 = [140, 474];
  const len = Math.hypot(m1[0] - m0[0], m1[1] - m0[1]);
  const ux = (m1[0] - m0[0]) / len, uy = (m1[1] - m0[1]) / len;
  const px = -uy, py = ux;            // across the lane
  const half = 36;
  const rl0 = [m0[0] - px * half, m0[1] - py * half], rl1 = [m1[0] - px * half, m1[1] - py * half];
  const rr0 = [m0[0] + px * half, m0[1] + py * half], rr1 = [m1[0] + px * half, m1[1] + py * half];
  // the order of the cap's ends makes its top slope shed a resting ball
  walls.push({ pts: [rl0, rl1, rr1, rr0], mat: 'plastic', kind: 'ramp' });
  posts.push({ x: rl0[0], y: rl0[1], r: 4, mat: 'metal' }, { x: rr0[0], y: rr0[1], r: 4, mat: 'metal' });
  const rs = 34;                       // the rail takes the ball this far below the cap
  const rampA = [rl1[0] - ux * rs, rl1[1] - uy * rs], rampB = [rr1[0] - ux * rs, rr1[1] - uy * rs];
  sensors.push({ tag: 'ramp', a: rampA, b: rampB, rail: 'ramp', railDir: side(rampA, rampB, m1) });
  const rampMouthA = [rl0[0] + ux * 10, rl0[1] + uy * 10], rampMouthB = [rr0[0] + ux * 10, rr0[1] + uy * 10];
  sensors.push({ tag: 'rampMouth', a: rampMouthA, b: rampMouthB, cool: 0.5 });

  // ---- bottom: inlane guides, slingshots, posts ----
  const guideL = [[62, 860], [62, 960], [182, 1045]];   // ends on the flipper's top, so no pocket at its base
  walls.push({ pts: guideL, mat: 'metal', kind: 'guide' });
  walls.push({ pts: guideL.map(([x, y]) => [mx(x), y]), mat: 'metal', kind: 'guide' });
  posts.push({ x: 62, y: 860, r: 4, mat: 'rubber' }, { x: mx(62), y: 860, r: 4, mat: 'rubber' });

  const slingL = { t: [108, 850], b: [108, 937], c: [152, 971] };
  const slingR = { t: [mx(108), 850], b: [mx(108), 937], c: [mx(152), 971] };
  const slings = [];
  for (const [s, tag] of [[slingL, 'slingL'], [slingR, 'slingR']]) {
    walls.push({ pts: [s.c, s.b, s.t], mat: 'plastic', kind: 'slingBody' });
    slings.push({ a: s.c, b: s.t, tag });
    for (const p of [s.t, s.b, s.c]) posts.push({ x: p[0], y: p[1], r: 5, mat: 'rubber' });
  }

  // ---- top lanes ----
  const laneX = [250, 310, 370, 430];
  for (const x of laneX) walls.push({ pts: [[x, 150], [x, 205]], mat: 'plastic', kind: 'laneGuide' });
  for (const x of laneX) posts.push({ x, y: 150, r: 4, mat: 'metal' }, { x, y: 205, r: 4, mat: 'metal' });
  for (let i = 0; i < 3; i++) sensors.push({ tag: 'lane' + i, a: [laneX[i] + 4, 178], b: [laneX[i + 1] - 4, 178], cool: 0.4 });

  // ---- pop bumpers ----
  const bumpers = [
    { x: 292, y: 292, r: 27, tag: 'b0' },
    { x: 392, y: 292, r: 27, tag: 'b1' },
    { x: 342, y: 378, r: 27, tag: 'b2' },
  ];

  // ---- drop targets D-R-I-V-E, in a housing on the right ----
  const dA = [468, 500], dB = [528, 650];
  const dl = Math.hypot(dB[0] - dA[0], dB[1] - dA[1]);
  const du = [(dB[0] - dA[0]) / dl, (dB[1] - dA[1]) / dl];
  const dn = [du[1], -du[0]];          // toward the back (up-right)
  const gap = 4, tl = (dl - gap * 4) / 5;
  const drops = [];
  for (let i = 0; i < 5; i++) {
    const s0 = i * (tl + gap), s1 = s0 + tl;
    drops.push({ a: [dA[0] + du[0] * s0, dA[1] + du[1] * s0], b: [dA[0] + du[0] * s1, dA[1] + du[1] * s1], letter: 'DRIVE'[i] });
  }
  const back0 = [dA[0] + dn[0] * 9, dA[1] + dn[1] * 9];
  const back1 = [dB[0] + dn[0] * 9, dB[1] + dn[1] * 9];
  const backEnd = [540, back0[1] + ((540 - back0[0]) * (back1[1] - back0[1])) / (back1[0] - back0[0])];
  walls.push({ pts: [[540, 464], back0, backEnd], mat: 'plastic', kind: 'dropHousing' });
  walls.push({ pts: [dB, [540, dB[1] + 6]], mat: 'plastic', kind: 'dropHousing' });
  posts.push({ x: dA[0], y: dA[1], r: 4, mat: 'metal' }, { x: dB[0], y: dB[1], r: 4, mat: 'metal' });

  // ---- sensors: in/out lanes, spinner, orbit, shooter lane, kickback ----
  sensors.push(
    { tag: 'outL', a: [20, 905], b: [62, 905], cool: 0.6 },
    { tag: 'inL', a: [62, 905], b: [108, 905], cool: 0.6 },
    { tag: 'inR', a: [mx(108), 905], b: [mx(62), 905], cool: 0.6 },
    { tag: 'outR', a: [mx(62), 905], b: [540, 905], cool: 0.6 },
    { tag: 'spinner', a: [20, 560], b: [66, 560], cool: 0.05 },
    { tag: 'orbitTop', a: [300, 10], b: [300, 84], cool: 0.6 },
    { tag: 'laneExit', a: [540, 420], b: [580, 420], cool: 0.5 },
    { tag: 'kickback', a: [20, 1005], b: [118, 1005], cool: 0.4 },
  );

  // ---- flippers ----
  const flippers = [
    { x: 179, y: 1060, side: 1, len: 84, rb: 13, rt: 7, rest: 0.5, up: -0.42, e: 0.25 },
    { x: mx(179), y: 1060, side: -1, len: 84, rb: 13, rt: 7, rest: 0.5, up: -0.42, e: 0.25 },
  ];

  // ---- saucer: the "charger" that holds the ball ----
  const pits = [{ tag: 'saucer', x: 232, y: 420, r: 27, pull: 7000, damp: 8, hold: 650 }];

  // ---- the ramp's rail: from the top of the entrance lane, over the table,
  // down the right side into the right inlane. Third number = height (drawing).
  const rails = {
    ramp: {
      tag: 'ramp',
      pts: [
        [m1[0] - ux * 20, m1[1] - uy * 20, 4], [124, 400, 10], [118, 330, 16], [132, 250, 22], [170, 170, 28],
        [230, 118, 32], [300, 98, 34], [380, 104, 34], [450, 138, 32], [500, 200, 30], [522, 280, 28], [522, 370, 26],
        [514, 450, 22], [504, 540, 18], [492, 640, 13], [482, 740, 8], [476, 812, 3], [475, 840, 0],
      ],
      minSpeed: 700, maxSpeed: 1500, decel: 250, exitSpeed: 360,
    },
  };

  const plunger = { x0: 540, x1: 580, y: 1150, travel: 56, min: 900, max: 4150, pullTime: 0.85, laneTop: 360 };

  // ---- lights (drawn only) ----
  const lights = {
    lanes: [[280, 236], [340, 236], [400, 236]],
    inout: { outL: [41, 935], inL: [85, 925], inR: [mx(85), 925], outR: [mx(41), 935] },
    ramp: { x: 196, y: 668, ang: Math.atan2(uy, ux) },
    orbit: { x: 43, y: 668, ang: -Math.PI / 2 },
    saucer: { x: 232, y: 482, ang: -Math.PI / 2 },
    drops: { x: 446, y: 540, ang: Math.atan2(dn[1], dn[0]) + Math.PI },
    battery: { x: CX, y: 735 },
    mult: { x: CX, y: 830 },
    shootAgain: [CX, 1128],
    kickback: [41, 1040],
  };

  return {
    W, H, CX, walls, posts, bumpers, slings, drops, sensors, flippers, pits, rails, plunger, lights,
    bounds: { w: W, drain: 1250 },
    ball: { x: 560, y: plunger.y - 14 },
  };
}
