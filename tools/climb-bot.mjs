// A bot that climbs Cable Climb's mountain (apps/cableclimb), used by
// tools/test-cableclimb.mjs. From every place the car has come to rest it
// tries random throws, keeps every new place it lands on, and goes on from the
// highest. What it finds is a list of moves that can be played back tick by tick.

import { cloneCar, createCar, step } from '../apps/cableclimb/physics.js';

export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}

const deg = Math.PI / 180;

// One move: up to three throws without landing in between. Each: aim, how
// long to hold, how to swing in the first part of that, and a pause after.
export function randomMove(rnd) {
  const n = rnd() < 0.45 ? 1 : rnd() < 0.7 ? 2 : 3, throws = [];
  for (let i = 0; i < n; i++) {
    throws.push({
      a: (rnd() < 0.85 ? 10 + rnd() * 160 : rnd() * 360) * deg,
      hold: 14 + Math.floor(rnd() * 110),
      ux: rnd() < 0.6 ? 0 : rnd() < 0.5 ? -1 : 1, uy: rnd() < 0.8 ? 1 : 0, swing: Math.floor(rnd() * 90),
      gap: 3 + Math.floor(rnd() * 45),
    });
  }
  return throws;
}

// The input for tick k of a move, or null once it's over
export function moveInput(move, k) {
  for (const m of move) {
    if (k < m.hold) return k < m.swing ? { hold: true, angle: m.a, ux: m.ux, uy: m.ux ? m.uy : 0 } : { hold: true, angle: m.a, ux: 0, uy: 0 };
    k -= m.hold;
    if (k < m.gap) return { hold: false, angle: 0, ux: 0, uy: 0 };
    k -= m.gap;
  }
  return null;
}

const IDLE = { hold: false, angle: 0, ux: 0, uy: 0 };
export function play(w, from, move, { max = 700, ev, each } = {}) {
  const s = cloneCar(from);
  for (let k = 0; k < max; k++) {
    const inp = moveInput(move, k);
    step(w, s, inp || IDLE, ev);
    each?.(s);
    if (s.y < from.y - 14) return s;
    if (!inp && s.rest > 0.15) return s;
  }
  return s;
}

const key = s => `${Math.round(s.x)},${Math.round(s.y * 2)}`;

// Climb from a start to a height. Returns { path: [{ from, move, to }], best, seen }
export function climb(w, { x, y, t = 0, goal, seed = 1, tries = 160, budget = 4e5, log } ) {
  const rnd = rng(seed);
  const start = createCar(x, y + 0.56, t);
  for (let i = 0; i < 60; i++) step(w, start, IDLE);
  const nodes = new Map([[key(start), { s: start, parent: null, move: null, used: 0 }]]);
  let best = nodes.values().next().value, played = 0;
  while (played < budget) {
    // the highest place that hasn't had its share of tries; each pass allows more
    let pick = null, score = -1e9;
    for (const n of nodes.values()) { const v = n.s.y - n.used / tries * 5; if (v > score) { score = v; pick = n; } }
    for (let i = 0; i < 40; i++) {
      const move = randomMove(rnd), s = play(w, pick.s, move);
      played++;
      if (s.rest <= 0.15) continue;
      const k = key(s);
      if (nodes.has(k)) continue;
      const n = { s, parent: pick, move, used: 0 };
      nodes.set(k, n);
      if (s.y > best.s.y) { best = n; log?.(best.s.y, played); }
    }
    pick.used += 40;
    if (best.s.y >= goal) break;
  }
  const path = [];
  for (let n = best; n.parent; n = n.parent) path.unshift({ from: n.parent.s, move: n.move, to: n.s });
  return { path, best: best.s, played, nodes };
}

// How forgiving a hop is: how often it still gets as high when the aim is off
// by a few degrees and the fingers by a few hundredths of a second
export function forgiving(w, hop, seed = 5, n = 60) {
  const rnd = rng(seed), g = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;
  let ok = 0;
  for (let i = 0; i < n; i++) {
    const move = hop.move.map(m => ({ ...m, a: m.a + g() * 4 * deg, hold: Math.max(4, Math.round(m.hold + g() * 8)), gap: Math.max(3, Math.round(m.gap + g() * 8)) }));
    if (play(w, hop.from, move).y >= hop.to.y - 0.6) ok++;
  }
  return ok / n;
}

// A made-up person: looks at a few throws from where the car is, takes the one
// that gets highest even when it's done a little wrong, and does it with a
// shaky hand. In the air it looks again after every throw, as people do.
// `looks` is how many throws it thinks of, `shake` how far off its hand is
// (1 = up to 4 degrees and 0.07 s).
export function person(w, game, { looks = 12, shake = 1, seed = 1, minutes = 60, each }) {
  const rnd = rng(seed), g = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;
  const off = move => move.map(m => ({ ...m, a: m.a + g() * 4 * deg * shake, hold: Math.max(4, Math.round(m.hold + g() * 8 * shake)), gap: Math.max(3, Math.round(m.gap + g() * 8 * shake)) }));
  const go = (n, inp) => { for (let k = 0; k < n && !game.won; k++) { game.tick(inp); each?.(game); } };
  const choose = n => {
    let best = null, top = -1e9;
    for (let i = 0; i < n; i++) {
      const move = randomMove(rnd), a = play(w, game.car, move, { max: 380 }).y;
      if (a <= top) continue;
      const v = Math.min(a, play(w, game.car, off(move), { max: 380 }).y);
      if (v > top) { top = v; best = move; }
    }
    return best;
  };
  while (!game.won && game.time < minutes * 60) {
    // in the air there's time for a glance only
    const air = game.car.rest < 0.1, [m] = off(choose(air ? Math.ceil(looks / 2) : looks) ?? randomMove(rnd));
    for (let k = 0; k < m.hold && !game.won; k++) { game.tick(k < m.swing ? { hold: true, angle: m.a, ux: m.ux, uy: m.ux ? m.uy : 0 } : { hold: true, angle: m.a, ux: 0, uy: 0 }); each?.(game); }
    go(m.gap, IDLE);
    if (game.car.touch < 0.1) { for (let k = 0; k < 120 && game.car.rest < 0.2 && !game.won; k++) go(1, IDLE); if (game.car.rest > 0.1) go(60 + Math.floor(rnd() * 100), IDLE); }
  }
}
