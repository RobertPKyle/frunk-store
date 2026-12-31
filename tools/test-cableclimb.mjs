// Headless checks for Cable Climb (apps/cableclimb): the physics, the
// mountain and the rules run in node, with no page and no drawing.
//
//   node tools/test-cableclimb.mjs            all checks, a few seconds
//   PEOPLE=1 node tools/test-cableclimb.mjs   also hour-long climbs by made-up
//                                             players, to see how hard it is

import { TICK, R, cast, createCar, createWorld, step } from '../apps/cableclimb/physics.js';
import { ZONES, buildLevel } from '../apps/cableclimb/level.js';
import { createGame, goodSave } from '../apps/cableclimb/game.js';
import { climb, forgiving, moveInput, person, play, randomMove, rng } from './climb-bot.mjs';

let failed = 0;
function check(name, fn) {
  const t = Date.now();
  try { const note = fn(); console.log(`ok   ${name}${note ? `: ${note}` : ''} (${((Date.now() - t) / 1000).toFixed(1)} s)`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
}
const must = (ok, text) => { if (!ok) throw new Error(text); };
const near = (a, b, d = 1e-9) => Math.abs(a - b) <= d;
const IDLE = { hold: false, angle: 0, ux: 0, uy: 0 };
const UP = { hold: true, angle: Math.PI / 2, ux: 0, uy: 0 };
const square = (x, y, w, h, mat) => ({ kind: 'cube', mat, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
const FLOOR = square(-20, -4, 40, 4, 'grip');
// the hand is off the cable for a tick first, as a throw takes a new press
const run = (w, s, n, inp, ev) => { if (s.cable.mode === 'off') step(w, s, IDLE); for (let i = 0; i < n; i++) step(w, s, typeof inp === 'function' ? inp(i) : inp, ev); return s; };

const level = buildLevel(), world = createWorld(level);

check('every piece is a proper shape, and the sides stay open for a long fall', () => {
  for (const b of world.bodies) {
    must(b.n >= 3, `piece ${b.id} (${b.kind}) has ${b.n} corners`);
    for (let i = 0; i < b.n; i++) {
      const j = (i + 1) % b.n, k = (i + 2) % b.n;
      const turn = (b.xs[j] - b.xs[i]) * (b.ys[k] - b.ys[j]) - (b.ys[j] - b.ys[i]) * (b.xs[k] - b.xs[j]);
      must(turn > 0, `piece ${b.id} (${b.kind}) at ${b.y0.toFixed(0)} m isn't convex and counterclockwise`);
    }
    if (b.kind !== 'ground') must(b.x0 > -11 && b.x1 < 11, `${b.kind} at ${b.y0.toFixed(0)} m reaches into the gap at the side`);
  }
  must(level.posts.length === ZONES.length, 'a zone has no sign');
  level.posts.forEach((p, i) => must(near(p.y, i ? p.y : 0) && p.y >= ZONES[i].y && p.y < ZONES[i].y + 2, `the sign of zone ${i + 1} is at ${p.y} m`));
  return `${world.bodies.length} pieces`;
});

check('the car rests on every sign\'s platform', () => {
  for (const p of level.posts) {
    const s = run(world, createCar(p.x, p.y + R + 0.01), 240, IDLE);
    must(s.rest > 0.5 && near(s.y, p.y + R, 0.05), `zone ${p.zone + 1}: at ${s.x.toFixed(1)}, ${s.y.toFixed(1)} after 2 s`);
  }
});

check('glass refuses the cable, rust lets go, tires throw the car back', () => {
  const w = createWorld({ bodies: [FLOOR, square(-9, 6, 4, 1, 'slick'), square(-2, 6, 4, 1, 'weak'), square(5, 6, 4, 1, 'grip'), square(12, 0, 4, 1, 'tire')] });
  const seen = [], ev = n => seen.push(n);
  run(w, createCar(-7, R), 60, UP, ev);
  must(seen.includes('slick') && !seen.includes('grab'), `glass: ${seen}`);
  seen.length = 0;
  run(w, createCar(0, R), 240, UP, ev);
  must(seen.includes('grab') && seen.includes('snap'), `rust: ${seen}`);
  seen.length = 0;
  const s = run(w, createCar(7, R), 480, UP, ev);
  must(s.cable.mode === 'on' && s.y > 4.5, `steel: ${s.cable.mode} at ${s.y}`);
  const t = createCar(14, 6);
  let top = 0;
  run(w, t, 100, IDLE);
  for (let i = 0; i < 120; i++) { step(w, t, IDLE); top = Math.max(top, t.y); }
  must(top > 3.2, `bounced to ${top.toFixed(1)} m only`);
});

check('the cable bends round a corner and straightens again, and stays as long', () => {
  const w = createWorld({ bodies: [FLOOR, square(-6, 14, 3, 1, 'grip'), square(-2, 9, 2, 1, 'grip')] });
  const s = createCar(-4.2, 7);
  // hang from the high piece and swing right, into the low one
  const c = s.cable, hang = { hold: true, angle: Math.PI / 2, ux: 0, uy: 0 };
  s.vx = 0;
  run(w, s, 30, hang);
  must(c.mode === 'on', 'not hanging');
  c.rate = 0;
  const total = () => c.len + c.piv.slice(1).reduce((n, p, i) => n + Math.hypot(p.x - c.piv[i].x, p.y - c.piv[i].y), 0);
  let bent = 0, was = null, jump = 0;
  s.vx = 12;
  for (let i = 0; i < 900; i++) {
    step(w, s, { ...hang, ux: 0.6, uy: 0 });
    bent = Math.max(bent, c.piv.length);
    if (was !== null) jump = Math.max(jump, Math.abs(total() - was) );
    was = total();
    must(Number.isFinite(s.x + s.y), 'lost');
  }
  must(bent >= 2, 'it never bent');
  must(jump < 0.45, `its length jumped by ${jump.toFixed(2)} m`);
});

check('an hour of random throws never gets the car inside a piece, or lost', () => {
  const rnd = rng(3);
  let worst = 0;
  for (let k = 0; k < 24; k++) {
    const z = level.posts[k % level.posts.length], s = createCar(z.x, z.y + R + 0.01, rnd() * 50);
    for (let n = 0; n < 30; n++) {
      const move = randomMove(rnd);
      for (let i = 0; i < 600; i++) {
        const inp = moveInput(move, i);
        step(world, s, inp || IDLE);
        must(Number.isFinite(s.x + s.y + s.vx + s.vy), 'not a number');
        must(s.y > R - 0.2 && Math.abs(s.x) < 13, `at ${s.x.toFixed(1)}, ${s.y.toFixed(1)}`);
        for (const b of world.rows.get(Math.floor(s.y / 4)) || []) {
          let deep = -9;
          for (let e = 0; e < b.n; e++) deep = Math.max(deep, b.nx[e] * (s.x - b.ox) + b.ny[e] * (s.y - b.oy) - b.d[e]);
          worst = Math.max(worst, R - Math.max(deep, 0) - (deep > 0 ? R : 0));
          must(deep > 0, `inside a ${b.kind} at ${s.y.toFixed(0)} m`);
        }
        if (!inp && s.rest > 0.1) break;
      }
    }
  }
});

let hops = [];
check('a bot climbs every zone, by throws a person could copy', () => {
  const notes = [];
  for (const p of level.posts) {
    const goal = (level.posts[p.zone + 1]?.y ?? level.top.y) + 0.3;
    const r = climb(world, { x: p.x, y: p.y, goal, budget: 40000 });
    must(r.best.y >= goal, `zone ${p.zone + 1} stops at ${r.best.y.toFixed(1)} m of ${goal}`);
    notes.push(r.played);
    hops = hops.concat([...r.nodes.values()].map(n => n.s));
  }
  return `throws tried per zone ${notes.join(', ')}`;
});

check('no place the car comes to rest is a trap', () => {
  const rnd = rng(8);
  for (const s of hops) {
    if (s.y > level.top.y - 1) continue;
    let out = false;
    for (let i = 0; i < 900 && !out; i++) { const e = play(world, s, randomMove(rnd)); out = e.y > s.y + 0.8 || Math.hypot(e.x - s.x, e.y - s.y) > 2.5; }
    must(out, `stuck at ${s.x.toFixed(1)}, ${s.y.toFixed(1)}`);
  }
  return `${hops.length} places`;
});

check('the whole climb in one go: height, zones, the clock and the win', () => {
  const p = level.posts[0], r = climb(world, { x: p.x, y: 0, goal: level.top.y + 0.3, budget: 90000 });
  must(r.best.y > level.top.y, `the bot got to ${r.best.y.toFixed(1)} m`);
  const seen = [], g = createGame({ on: (n, d) => { if (['zone', 'win'].includes(n)) seen.push(n === 'zone' ? d : n); } });
  for (let i = 0; i < 60; i++) g.tick(IDLE);
  for (const { move } of r.path) for (let k = 0; k < 700 && !g.won; k++) { const inp = moveInput(move, k); g.tick(inp || IDLE); if (!inp && g.car.rest > 0.15) break; }
  for (let i = 0; i < 60; i++) g.tick(IDLE);
  must(g.won, `played back, it ends at ${g.car.y.toFixed(1)} m`);
  must(seen.at(-1) === 'win' && seen.at(-2) === ZONES.length - 1, `events ${seen}`);
  must(g.best === 260 && g.time > 20, `best ${g.best}, ${g.time.toFixed(0)} s`);
  return `${r.path.length} moves, ${g.time.toFixed(0)} s, ${g.falls} falls`;
});

check('a climb put away in mid-air or hanging goes on exactly as it was', () => {
  const rnd = rng(12);
  let hung = 0, fell = 0;
  for (let k = 0; k < 150; k++) {
    const a = createGame({}), p = level.posts[k % level.posts.length];
    Object.assign(a.car, { x: p.x, y: p.y + R + 0.01 });
    a.tick(IDLE);
    const move = randomMove(rnd), stop = 20 + Math.floor(rnd() * 200), at = n => moveInput(move, n) || IDLE;
    for (let i = 0; i < stop; i++) a.tick(at(i));
    if (a.car.cable.mode === 'fly') continue;   // a cable on its way out is wound in
    const kept = JSON.parse(JSON.stringify(a.save()));
    must(goodSave(kept), 'not a good save');
    a.car.cable.mode === 'on' ? hung++ : fell++;
    const b = createGame({ mode: 'climb', from: kept });
    // the winch starts again from nothing, so both hang still for this
    a.car.cable.rate = 0; b.car.armed = a.car.armed; b.car.cable.wait = a.car.cable.wait;
    b.car.touch = a.car.touch; b.car.rest = a.car.rest;
    for (let i = stop; i < stop + 300; i++) { a.tick(at(i)); b.tick(at(i)); }
    must(near(a.car.x, b.car.x, 1e-6) && near(a.car.y, b.car.y, 1e-6), `${k}: ${a.car.x}, ${a.car.y} against ${b.car.x}, ${b.car.y}`);
  }
  must(hung > 5 && fell > 5, `only ${hung} hanging and ${fell} loose`);
  for (const bad of [null, {}, { v: 1, mode: 'climb', x: null }, { ...createGame({}).save(), zone: 99 }]) must(!goodSave(bad), 'took a bad save');
});

check('falls and catches are counted, and a checkpoint tows the car back', () => {
  const drop = (mode, y) => {
    const seen = [], g = createGame({ mode, on: (n, d) => seen.push([n, d]) });
    Object.assign(g.car, { x: 12, y }); g.high = y; g.zone = ZONES.findLastIndex(z => z.y < y); g.moved = true;
    return { g, seen, n: name => seen.filter(e => e[0] === name) };
  };
  let t = drop('climb', 60);
  for (let i = 0; i < 1500; i++) t.g.tick(IDLE);
  must(t.g.falls === 1 && t.g.biggest > 52 && t.g.car.y < 8, `${t.g.falls} falls, ${t.g.biggest} m, at ${t.g.car.y.toFixed(0)} m`);
  t = drop('safe', 60);
  for (let i = 0; i < 1500; i++) t.g.tick(IDLE);
  must(t.n('tow').length === 1 && near(t.g.car.y, level.posts[1].y + R, 0.1), `towed ${t.n('tow').length} times, at ${t.g.car.y.toFixed(1)} m`);
  // caught: fall beside the canyon's wall, then throw at it
  t = drop('climb', 107);
  for (let i = 0; i < 130; i++) t.g.tick(IDLE);
  for (let i = 0; i < 90; i++) t.g.tick({ hold: true, angle: Math.PI, ux: 0, uy: 0 });
  must(t.g.saves === 1 && t.g.falls === 0, `${t.g.saves} catches, ${t.g.falls} falls, cable ${t.g.car.cable.mode}`);
});

if (process.env.PEOPLE) {
  for (const [name, looks, shake] of [['good', 24, 0.6], ['okay', 12, 1], ['new', 6, 1.4]]) for (const seed of [1, 2, 3]) {
    const g = createGame({ mode: process.env.MODE || 'climb' });
    person(g.world, g, { looks, shake, seed, minutes: 60 });
    console.log(`     ${name}: ${g.won ? 'top' : `${g.best} m`} in ${(g.time / 60).toFixed(0)} min, ${g.falls} falls, the biggest ${g.biggest} m, ${g.saves} catches`);
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall cable climb checks passed');
process.exit(failed ? 1 : 0);
