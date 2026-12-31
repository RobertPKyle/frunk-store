// Cable Climb's rules on top of the physics: height, falls and saves, zones
// reached, checkpoints, the clock, winning, and a run that can be put away and
// picked up again exactly as it was. No page code: node tests play it too.

import { R, TICK, createCar, createWorld, place, step } from './physics.js';
import { ZONES, buildLevel } from './level.js';

export { TICK };
export const MODES = ['climb', 'safe'];     // no checkpoints; with checkpoints
export const BIG = 8;                       // meters: a drop this long counts as a fall
const TOW_BELOW = 10;                       // this far under its checkpoint, the car is towed back up

export const heightOf = y => Math.max(0, Math.round(y - R));

export function createGame({ mode = 'climb', from = null, on = () => {} } = {}) {
  const level = buildLevel(), world = createWorld(level);
  const start = level.posts[0];
  const car = createCar(start.x, start.y + R + 0.01);

  const g = {
    level, world, car, mode,
    time: 0, moved: false,          // the clock starts with the first throw
    falls: 0, saves: 0, biggest: 0, fallen: 0, best: 0, zone: 0, throws: 0,
    high: car.y, falling: 0,        // meters dropped so far in the fall under way
    beat: 0,                        // the height to pass again after a fall for a new best
    tow: 0, won: false,
  };

  if (from) restore(g, from);
  place(world, car.t);

  function ev(name, data) {
    if (name === 'fire') { g.moved = true; g.throws++; }
    on(name, data);
  }

  function landed() {
    if (g.falling < BIG) return;
    const m = Math.round(g.falling);
    g.falls++; g.fallen += m; g.biggest = Math.max(g.biggest, m);
    g.beat = Math.max(g.beat, g.best);
    on('fallEnd', m);
  }

  g.tick = input => {
    if (g.won) return;
    if (g.tow > 0) {
      g.tow -= TICK;
      if (g.tow <= 0) toPost();
      return;
    }
    step(world, car, input, ev);
    if (g.moved) g.time += TICK;
    const c = car.cable, resting = car.rest > 0.2, hanging = c.mode === 'on' && c.on > 0.3;

    if (resting || hanging) {
      if (resting) landed();
      else if (g.falling >= BIG) { g.saves++; on('saved', Math.round(g.falling)); }
      g.high = car.y; g.falling = 0;
      const h = heightOf(car.y);
      if (h > g.best) {
        g.best = h;
        if (g.beat && h > g.beat) { g.beat = 0; on('best', h); }
      }
    } else {
      g.high = Math.max(g.high, car.y);
      g.falling = g.high - car.y;
    }

    if (resting) {
      while (g.zone + 1 < ZONES.length && car.y > ZONES[g.zone + 1].y) { g.zone++; on('zone', g.zone); }
      if (car.y > level.top.y) { g.won = true; on('win'); return; }
    }
    if (mode === 'safe' && car.y < level.posts[g.zone].y - TOW_BELOW && (resting || g.falling > 25)) {
      if (!resting) landed();
      g.tow = 0.7;
      on('tow');
    }
  };

  function toPost() {
    const p = level.posts[g.zone], t = car.t;
    Object.assign(car, createCar(p.x, p.y + R + 0.01, t));
    g.high = car.y; g.falling = 0; g.tow = 0;
  }

  // Everything a run needs, small enough for localStorage
  g.save = () => {
    const c = car.cable;
    return {
      v: 1, mode, x: car.x, y: car.y, vx: car.vx, vy: car.vy, t: car.t, high: g.high, falling: g.falling, beat: g.beat,
      time: g.time, moved: g.moved, falls: g.falls, saves: g.saves, biggest: g.biggest, fallen: g.fallen, best: g.best, zone: g.zone, throws: g.throws,
      hang: c.mode === 'on' ? { len: c.len, on: c.on, piv: c.piv.map(p => [p.b.id, p.x, p.y, p.side]) } : null,
    };
  };
  return g;
}

export function goodSave(s) {
  return !!s && s.v === 1 && MODES.includes(s.mode) && [s.x, s.y, s.vx, s.vy, s.t, s.time].every(Number.isFinite) && s.y > -1 && s.zone >= 0 && s.zone < ZONES.length;
}

function restore(g, s) {
  const { car, world } = g;
  for (const k of ['x', 'y', 'vx', 'vy', 't']) car[k] = s[k];
  for (const k of ['high', 'falling', 'beat', 'time', 'moved', 'falls', 'saves', 'biggest', 'fallen', 'best', 'zone', 'throws']) if (s[k] !== undefined) g[k] = s[k];
  const h = s.hang, piv = h?.piv?.map(([id, x, y, side]) => ({ b: world.bodies[id], x, y, side }));
  if (piv?.length && piv.every(p => p.b)) Object.assign(car.cable, { mode: 'on', len: h.len, on: h.on, rate: 0, blocked: 0, piv });
}
