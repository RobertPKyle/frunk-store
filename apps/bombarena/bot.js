// The drivers of empty seats. A bot sees what a player sees (the lot, the
// bombs and how far along their fuses are) and never what a crate hides.
//
// It works out when fire will reach each cell, looks for the cells it can get
// to without meeting any, and then either gets out of the way or picks the
// best of those cells: a power-up, a spot to open crates from, or one that
// catches somebody. It only drops a bomb it can get away from.

import { CELLS, DIRS, FLAME, FUSE, ITEM, SPIRAL, W, at, inside } from './arena.js';

// pace: ticks between new plans. notice: a fuse longer than this goes unseen.
// nerve: how keen on other cars. noise: how far a choice strays from the best.
// room: safe cells it wants within reach before it drops a bomb near another
// car. trap: how many cells away it still looks for a spot that shuts somebody
// in. lazy: how often it lets a chance to drop a bomb go by. shy: it keeps
// away from gremlins. stay: how much it likes to stay on the cell it was after,
// once there. With noise as low as hard's, any would keep it there for good on
// a lot with nothing left to open or pick up.
export const LEVELS = {
  easy: { pace: 34, notice: 72, nerve: 0.2, noise: 5, room: 1, trap: -1, lazy: 0.7, shy: false, stay: 1.2 },
  normal: { pace: 24, notice: 88, nerve: 0.7, noise: 2.8, room: 1, trap: -1, lazy: 0.5, shy: true, stay: 1.2 },
  hard: { pace: 6, notice: 999, nerve: 0.7, noise: 1.5, room: 2, trap: 3, lazy: 0, shy: true, stay: 0 },
};

const WORTH = { [ITEM.BOMB]: 7, [ITEM.RANGE]: 7, [ITEM.SPEED]: 7, [ITEM.KICK]: 5, [ITEM.PIERCE]: 5, [ITEM.SHIELD]: 9, [ITEM.GREMLIN]: -8 };
const LATE = new Float32Array(CELLS);   // how late in the fall order a cell comes, 0..1
SPIRAL.forEach((c, i) => { LATE[c] = i / SPIRAL.length; });

// Where a bomb will be when it goes off: one that rolls, or rides a belt
function restsAt(g, b) {
  if (b.fly) return at(b.fly.x1, b.fly.y1);
  let c = b.c;
  if (b.slide >= 0 && !b.slow) {
    for (;;) {
      const x = c % W + DIRS[b.slide][0], y = Math.floor(c / W) + DIRS[b.slide][1];
      if (!g.free(x, y)) return c;
      c = at(x, y);
    }
  }
  for (let n = Math.floor(b.fuse / 60 * 1.3); n > 0 && g.arena.belt[c] >= 0; n--) {
    const d = DIRS[g.arena.belt[c]], x = c % W + d[0], y = Math.floor(c / W) + d[1];
    if (!g.free(x, y)) break;
    c = at(x, y);
  }
  return c;
}

// When fire is on each cell: a list of [from, to] in ticks from now, or
// undefined. A bomb caught in another's fire goes off with it. extra: a bomb
// that isn't there yet. notice: how long a fuse still goes unseen (but a
// driver, me, knows of its own bombs).
export function forecast(g, extra = null, notice = Infinity, me = -1) {
  const hits = new Array(CELLS);
  const put = (c, from, to) => (hits[c] ||= []).push([from, to]);
  for (let c = 0; c < CELLS; c++) if (g.flame[c]) put(c, 0, g.flame[c]);
  const list = [];
  for (const b of g.bombs) {
    if (b.fuse > notice && b.seat !== me) continue;
    const c = restsAt(g, b);
    if (!inside(c % W, Math.floor(c / W))) continue;
    list.push({ c, range: b.range, pierce: b.pierce, time: b.fuse });
    if (c !== b.c && b.c >= 0) list.push({ c: b.c, range: b.range, pierce: b.pierce, time: b.fuse });
  }
  if (extra) list.push({ ...extra, time: FUSE });
  while (list.length) {
    let i = 0;
    for (let k = 1; k < list.length; k++) if (list[k].time < list[i].time) i = k;
    const b = list.splice(i, 1)[0];
    put(b.c, b.time, b.time + FLAME);
    g.rays(b.c, b.range, b.pierce, n => {
      if (g.crate[n]) return;
      put(n, b.time, b.time + FLAME);
      for (const o of list) if (o.c === n && o.time > b.time) o.time = b.time;
    });
  }
  return hits;
}

const clear = (hits, c, from, to) => {
  const h = hits[c];
  if (h) for (const [a, b] of h) if (a < to && b > from) return false;
  return true;
};

// Ticks from one cell to the next: quicker with a belt, slower against it
function stepTime(g, car, c, n, d) {
  let v = g.speedOf(car);
  for (const b of [g.arena.belt[c], g.arena.belt[n]]) if (b >= 0) v += b === d ? 0.6 : b === (d + 2) % 4 ? -0.65 : -0.35;
  return 60 / Math.max(0.6, v);
}

// Is a cell open to a car that gets there at time t, and clear of fire while
// the car goes through? k: ticks for a cell
function open(g, hits, n, t, k, shy) {
  if (g.solid(n) || g.bombAt[n]) return false;
  if (shy && g.item[n] === ITEM.GREMLIN) return false;
  if (g.fallAt[n] && g.fallAt[n] - g.t < t + k) return false;
  return clear(hits, n, t - k * 0.5 - 3, t + k * 0.5 + 4);
}
// from between two cells a car first has to get back on the lane
const late = (g, car, c) => (Math.abs(car.x - c % W) + Math.abs(car.y - Math.floor(c / W))) * 60 / g.speedOf(car) * 0.7;

// Every cell a car can drive to from `start` without meeting fire, a bomb or
// a falling block, with the time it gets there. wall: a cell to count as shut.
export function search(g, car, start, hits, wall = -1, shy = false) {
  const time = new Float32Array(CELLS).fill(Infinity), from = new Int16Array(CELLS).fill(-1), way = new Int8Array(CELLS).fill(-1);
  time[start] = g.cellOf(car) === start ? late(g, car, start) : 0;
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i], x = c % W, y = Math.floor(c / W);
    for (let d = 0; d < 4; d++) {
      const nx = x + DIRS[d][0], ny = y + DIRS[d][1];
      if (!inside(nx, ny)) continue;
      let n = at(nx, ny);
      const k = stepTime(g, car, c, n, d), t = time[c] + k;
      if (n === wall || !open(g, hits, n, t, k, shy) || (c === start && !clear(hits, c, 0, t - k * 0.5))) continue;
      const twin = g.arena.tunnel[n];
      if (twin >= 0 && twin !== wall && !g.solid(twin) && !g.bombAt[twin]) { if (!open(g, hits, twin, t, k, shy)) continue; n = twin; }
      if (time[n] !== Infinity) continue;
      time[n] = t; from[n] = c; way[n] = d;
      queue.push(n);
    }
  }
  return { time, from, way, cells: queue, k: 60 / g.speedOf(car) };
}

// Good to stay on from time t: no fire to come, and no block about to land
const stays = (g, hits, c, t) => {
  if (g.fallAt[c] && g.fallAt[c] - g.t < t + 80) return false;
  const h = hits[c];
  if (h) for (const [, to] of h) if (to > t - 4) return false;
  return true;
};

export function createBot(level, rng) {
  const L = LEVELS[level] || LEVELS.normal;
  let timer = Math.floor(rng() * 20), last = -1, path = null, goal = -1, scared = false;
  const still = { x: 0, y: 0, bomb: false };
  const go = (d, bomb = false) => ({ x: DIRS[d][0], y: DIRS[d][1], bomb });

  const foes = (g, car) => g.cars.filter(k => k?.alive && k.team !== car.team);
  const friends = (g, car) => g.cars.filter(k => k?.alive && k !== car && k.team === car.team);

  // the way to a cell, as { cell: direction out of it }
  function route(s, to) {
    const steps = new Map();
    for (let c = to; s.from[c] >= 0; c = s.from[c]) steps.set(s.from[c], { d: s.way[c], n: c });
    return steps;
  }

  // Can this car get away from a bomb it drops at c? The number of safe cells within reach
  function ways(g, car, c, hits) {
    const s = search(g, car, c, hits, -1, L.shy);
    let n = 0;
    for (const x of s.cells) if (x !== c && stays(g, hits, x, s.time[x]) && ++n >= 3) break;
    return n;
  }

  // What a bomb at c would do for this car
  function gain(g, car, c, enemies, mates) {
    let crates = 0, score = 0;
    const reach = new Set([c]);
    g.rays(c, car.range, car.pierce, n => {
      reach.add(n);
      if (g.crate[n]) crates++;
      else if (g.item[n] && g.item[n] !== ITEM.GREMLIN) score -= 3;
    });
    score += Math.min(crates, 4) * 2.4;
    for (const e of enemies) if (reach.has(g.cellOf(e))) score += 5 * L.nerve;
    for (const m of mates) if (reach.has(g.cellOf(m))) score -= 12;
    return score;
  }

  // How many cells a car could wait a bomb out on, of those it can reach soon
  function havens(g, e, from, hits, wall) {
    const s = search(g, e, from, hits, wall);
    let n = 0;
    for (const k of s.cells) if (s.time[k] < 110 && stays(g, hits, k, s.time[k])) n++;
    return n;
  }

  // How far a bomb at c shuts the others in: 1 for a car left with no way out
  function squeeze(g, car, c, enemies, before, after) {
    let best = 0;
    const x = c % W, y = Math.floor(c / W);
    for (const e of enemies) {
      if (Math.abs(e.x - x) + Math.abs(e.y - y) > car.range + 3 || e.shield) continue;
      const from = g.cellOf(e);
      if (stays(g, after, from, 0)) continue;
      const left = havens(g, e, from, after, c);
      if (!left) return 1;
      best = Math.max(best, 0.6 * (1 - left / Math.max(left, havens(g, e, from, before, -1))));
    }
    return best;
  }

  function plan(g, car, c) {
    const hits = forecast(g, null, L.notice, car.seat);
    let s = search(g, car, c, hits, -1, L.shy);
    const kept = goal;   // it sticks to what it was after, unless something clearly better turns up
    path = null;
    goal = c;
    scared = !stays(g, hits, c, 0);

    if (scared) {
      // better a gremlin than the fire
      if (L.shy && !s.cells.some(n => stays(g, hits, n, s.time[n]))) s = search(g, car, c, hits);
      // out of the way: the nearest safe cell, better one that isn't a dead end
      let best = Infinity, to = -1;
      for (const n of s.cells) {
        if (!stays(g, hits, n, s.time[n])) continue;
        let exits = 0;
        for (const [dx, dy] of DIRS) if (g.free(n % W + dx, Math.floor(n / W) + dy)) exits++;
        const cost = s.time[n] / s.k - exits * 0.35 - (n === kept ? 2.5 : 0) - (g.hurry ? LATE[n] * 6 : 0) - (g.item[n] && g.item[n] !== ITEM.GREMLIN ? 1.5 : 0) + rng() * L.noise * 0.3;
        if (cost < best) { best = cost; to = n; }
      }
      if (to >= 0) { goal = to; path = route(s, to); return false; }
      // nowhere: shove a bomb if it can, or go where the fire comes last
      if (car.kick) {
        for (let d = 0; d < 4; d++) {
          const x = c % W + DIRS[d][0], y = Math.floor(c / W) + DIRS[d][1];
          if (inside(x, y) && g.bombAt[at(x, y)] && g.free(x + DIRS[d][0], y + DIRS[d][1])) { path = new Map([[c, { d, n: c, shove: true }]]); return false; }
        }
      }
      let latest = -1;
      for (const n of s.cells) {
        const first = Math.min(g.fallAt[n] ? g.fallAt[n] - g.t : 9999, ...(hits[n] || []).map(h => h[0]));
        if (first > latest) { latest = first; to = n; }
      }
      if (to >= 0) { goal = to; path = route(s, to); }
      return false;
    }

    const enemies = foes(g, car), mates = friends(g, car);
    const armed = car.out < car.bombs;
    // power-ups first, then the others
    const nerve = L.nerve * Math.min(1, Math.max(0.25, (car.bombs + car.range + car.speed - 2) / 5));
    const picks = [];
    for (const n of s.cells) {
      if (!stays(g, hits, n, s.time[n])) continue;
      const far = s.time[n] / s.k;
      let base = -far * 0.55 + rng() * L.noise + (n !== kept ? 0 : n === c ? L.stay : 1.2);
      // through where there'll be fire: possible, but better to wait
      for (let i = n; s.from[i] >= 0; i = s.from[i]) if (hits[i] || hits[s.from[i]]) { base -= 5; break; }
      if (g.item[n]) base += WORTH[g.item[n]];
      if (g.hurry) base += LATE[n] * 14;
      let near = 99;
      for (const e of enemies) near = Math.min(near, Math.abs(e.x - n % W) + Math.abs(e.y - Math.floor(n / W)));
      if (near < 99) base -= near * 0.22 * nerve;
      picks.push({ n, score: base, bomb: false });
      if (armed && far < 9 && !g.bombAt[n] && g.arena.tunnel[n] < 0) {
        const bonus = gain(g, car, n, enemies, mates);
        if (bonus > 0) picks.push({ n, score: base + bonus, bomb: true });
        else if (L.trap >= far && near <= car.range + 2) picks.push({ n, score: base, bomb: true });
      }
    }
    // a spot that shuts somebody in beats everything
    if (L.trap >= 0) {
      for (const p of picks) {
        if (!p.bomb || s.time[p.n] / s.k > L.trap) continue;
        const after = forecast(g, { c: p.n, range: car.range, pierce: car.pierce });
        p.score += 18 * squeeze(g, car, p.n, enemies, hits, after);
      }
    }
    picks.sort((a, b) => b.score - a.score);
    let checks = 0;
    for (const p of picks) {
      if (p.bomb) {
        if (checks++ > 8) continue;
        const after = forecast(g, { c: p.n, range: car.range, pierce: car.pierce });
        // the corners cars start in only have one: more is asked when somebody's near
        const crowd = enemies.some(e => Math.abs(e.x - p.n % W) + Math.abs(e.y - Math.floor(p.n / W)) < 5);
        if (ways(g, car, p.n, after) < (crowd ? L.room : 1)) continue;
        if (p.n === c) {
          if (rng() < L.lazy) { timer = 12; return false; }
          return true;
        }
      }
      goal = p.n;
      path = route(s, p.n);
      return false;
    }
    return false;
  }

  // On its way out of the fire: is the way it's on still good? Then it isn't
  // thought over again, as turning round half way is what gets a car caught
  function good(g, car, c, hits) {
    if (!path || goal === c || !path.has(c)) return false;
    let t = late(g, car, c), at = c;
    for (let i = 0; at !== goal; i++) {
      const step = path.get(at);
      if (!step || step.shove || i > 30) return false;
      const k = stepTime(g, car, at, step.n, step.d);
      t += k;
      if (!open(g, hits, step.n, t, k, false)) return false;
      at = step.n;
    }
    return stays(g, hits, goal, t);
  }

  function think(g, car) {
    const c = g.cellOf(car);
    if (g.phase === 'settle') timer = Math.min(timer, L.pace);
    if (--timer <= 0 || c !== last && (scared || c === goal) || !path) {
      timer = L.pace;
      last = c;
      if (scared && good(g, car, c, forecast(g, null, L.notice, car.seat))) { /* on it goes */ }
      else if (plan(g, car, c)) { timer = 1; path = null; return { x: 0, y: 0, bomb: true }; }
    }
    last = c;
    const step = path?.get(c);
    if (step?.shove) return go(step.d);
    if (step) {
      // still clear? What was free when the plan was made may not be now
      const hits = forecast(g, null, L.notice, car.seat);
      const k = 60 / g.speedOf(car);
      const x = c % W + DIRS[step.d][0], y = Math.floor(c / W) + DIRS[step.d][1], n = at(x, y);
      const shut = !g.free(x, y) || !clear(hits, n, k * 0.4, k * 1.2) && (!scared || !clear(hits, n, 0, k * 0.8));
      if (shut) { timer = Math.min(timer, 2); return stays(g, hits, c, 0) ? still : go(step.d); }
      return go(step.d);
    }
    // there: to the middle of the cell, so nothing sticks out into the next one
    const ox = c % W - car.x, oy = Math.floor(c / W) - car.y;
    if (Math.abs(ox) > 0.08) return { x: Math.sign(ox), y: 0, bomb: false };
    if (Math.abs(oy) > 0.08) return { x: 0, y: Math.sign(oy), bomb: false };
    return still;
  }

  return { think, get goal() { return goal; }, get scared() { return scared; } };
}
