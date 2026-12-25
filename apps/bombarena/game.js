// Bomb Arena's rules: a match of rounds between up to four cars, moved on in
// fixed ticks of 1/60 s. No page code: app.js feeds it the players' input and
// draws what it holds, and the checks run it in node.
//
// Distances are in cells, with a cell's middle at whole numbers. A car is
// always in the middle of a row or a column (or both), never off both, which
// is what keeps it on the lanes between the walls.

import { ARENAS, CELLS, DIRS, FLAME, FUSE, H, ITEM, SPIRAL, W, at, inside, readArena } from './arena.js';
import { createBot } from './bot.js';

export const TICK = 1 / 60;
export const SEATS = 4;
const SECOND = 60;
const READY = 3 * SECOND;       // 3, 2, 1
const SETTLE = 55;              // after the last knock-out: the winner can still be caught, for a draw
const FALL_WAIT = 2 * SECOND;   // from the alarm to the first block
const FALL_GAP = 15;            // ticks from one block to the next
const ALONE = 15 * SECOND;      // no player left, only bots: the clock drops to this
const SPEED = 3.4, SPEED_STEP = 0.45, SPEED_MAX = 6;
const BOMBS_MAX = 8, RANGE_MAX = 10;
const SLIDE = 7.5, BELT = 1.3;  // cells a second
const CURSE = 9 * SECOND;
const RIM_SPEED = 6, RIM_COOL = 4 * SECOND, RIM_FUSE = 105, RIM_RANGE = 2;

// What the crates of a round hide
const HIDDEN = [[ITEM.BOMB, 10], [ITEM.RANGE, 9], [ITEM.SPEED, 7], [ITEM.KICK, 3], [ITEM.PIERCE, 1], [ITEM.SHIELD, 2], [ITEM.GREMLIN, 3]];

export function rngFrom(seed) {   // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The rim: a track around the lot, one cell out, for cars that are out of the
// round. s runs clockwise from the top left corner.
const RW = W + 1, RH = H + 1;
export const RIM = 2 * (RW + RH);
export function rimAt(s) {
  s = ((s % RIM) + RIM) % RIM;
  if (s < RW) return { x: -1 + s, y: -1, side: 0 };
  if (s < RW + RH) return { x: W, y: -1 + s - RW, side: 1 };
  if (s < 2 * RW + RH) return { x: W - (s - RW - RH), y: H, side: 2 };
  return { x: -1, y: H - (s - 2 * RW - RH), side: 3 };
}
const ALONG = [[1, 0], [0, 1], [-1, 0], [0, -1]];   // clockwise, on each side
const INWARD = [2, 3, 0, 1];                         // direction into the lot from each side
const CORNERS = [0, RW, RW + RH, 2 * RW + RH, RIM];

// opts: { arena, seats: [{ kind: 'human' | 'bot' | 'off', level }], teams: 'solo' | 'humans' | 'pairs',
//         wins, time (s), revenge, seed }
export function createGame(opts) {
  const rng = rngFrom(opts.seed ?? Math.floor(Math.random() * 2 ** 32));
  const events = [];
  const g = {
    opts, rng, round: 0, t: 0, phase: 'ready', left: 0, clock: 0, hurry: false,
    arena: null, crate: null, block: null, hidden: null, item: null, itemAt: null,
    flame: null, flameBits: null, flameSeat: null, fallAt: null, broke: null,
    bombs: [], bombAt: null, cars: [], winner: null, champion: null, onKos: false,
    wins: new Array(SEATS).fill(0), kos: new Array(SEATS).fill(0),
    tick, input, setSeat, nextRound, cellOf, solid, take, speedOf, free,
  };
  const seats = Array.from({ length: SEATS }, (_, i) => ({ kind: 'off', level: 'normal', ...opts.seats[i] }));
  g.seats = seats;
  let nextId = 1;

  const emit = (type, x, y, more) => { if (events.length < 400) events.push({ type, x, y, ...more }); };
  function take() { return events.splice(0); }

  // ---------- setting up ----------

  function teamsNow() {
    const on = seats.map((s, i) => (s.kind === 'off' ? -1 : i));
    const by = opts.teams === 'humans' ? i => (seats[i].kind === 'human' ? 0 : 1) : opts.teams === 'pairs' ? i => i >> 1 : i => i;
    const team = on.map(i => (i < 0 ? -1 : by(i)));
    // one side only (four friends and no bots, say): everyone for themselves
    return new Set(team.filter(x => x >= 0)).size > 1 ? team : on;
  }

  function nextRound() {
    g.round++;
    g.t = 0;
    g.phase = 'ready';
    g.left = READY;
    g.clock = Math.round((opts.time || 120) * SECOND);
    g.hurry = false;
    g.winner = null;
    g.onKos = false;
    // "All lots" goes through them in turn
    const id = opts.arena === 'all' ? ARENAS[(g.round - 1) % ARENAS.length].id : opts.arena;
    const a = g.arena = readArena(id);
    g.crate = new Uint8Array(CELLS); g.block = new Uint8Array(CELLS); g.hidden = new Uint8Array(CELLS);
    g.item = new Uint8Array(CELLS); g.itemAt = new Int32Array(CELLS);
    g.flame = new Uint8Array(CELLS); g.flameBits = new Uint8Array(CELLS); g.flameSeat = new Int8Array(CELLS).fill(-1);
    g.fallAt = new Int32Array(CELLS); g.broke = new Int32Array(CELLS).fill(-1);
    g.bombs = []; g.bombAt = new Array(CELLS).fill(null);
    const crates = [];
    for (let c = 0; c < CELLS; c++) if (a.crateOk[c] && rng() < a.crates) { g.crate[c] = 1; crates.push(c); }
    for (let i = crates.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [crates[i], crates[j]] = [crates[j], crates[i]]; }
    for (const [item, n] of HIDDEN) for (let i = 0; i < n && crates.length; i++) g.hidden[crates.pop()] = item;
    const team = teamsNow();
    g.cars = seats.map((s, i) => (s.kind === 'off' ? null : {
      seat: i, team: team[i], human: s.kind === 'human', bot: s.kind === 'bot' ? createBot(s.level, rngFrom(Math.floor(rng() * 2 ** 32))) : null,
      x: a.starts[i].x, y: a.starts[i].y, dir: i % 2 ? 3 : 1, mx: 0, my: 0,
      alive: true, bombs: 1, out: 0, range: 2, speed: 0, kick: false, pierce: false, shield: false, ...a.start,
      safe: 0, curse: null, tunnel: -1, got: [],
      in: { x: 0, y: 0, bomb: false }, was: true, want: 0,   // was: a button held from before the round isn't a press
      rim: null, outAt: 0, by: -1, ko: 0,
    }));
    emit('round', 0, 0, { round: g.round });
  }

  // A player joining or leaving in mid-match: the car goes on with a new driver
  function setSeat(i, seat) {
    Object.assign(seats[i], seat);
    const car = g.cars[i];
    if (!car) return;
    car.human = seats[i].kind === 'human';
    car.bot = seats[i].kind === 'bot' ? createBot(seats[i].level, rngFrom(Math.floor(rng() * 2 ** 32))) : null;
    car.in = { x: 0, y: 0, bomb: false };
    car.was = true;
    if (car.bot && car.curse?.type === 'swap') car.curse.type = 'slow';   // as in curse()
    if (!car.alive) car.rim = car.human && opts.revenge !== false ? car.rim || newRim(car) : null;
  }

  function input(i, x, y, bomb) {
    const car = g.cars[i];
    if (!car?.human) return;
    car.in.x = x; car.in.y = y; car.in.bomb = bomb;
  }

  // ---------- questions ----------

  function cellOf(o) { return at(Math.round(o.x), Math.round(o.y)); }
  function solid(c) { return !!(g.arena.wall[c] || g.crate[c] || g.block[c]); }
  // open to a bomb: nothing solid and no other bomb
  function free(x, y) { return inside(x, y) && !solid(at(x, y)) && !g.bombAt[at(x, y)]; }
  function enters(car, x, y) {
    if (!inside(x, y)) return false;
    const c = at(x, y);
    return !solid(c) && (!g.bombAt[c] || cellOf(car) === c);
  }
  function speedOf(car) {
    return car.curse?.type === 'slow' ? 1.9 : SPEED + SPEED_STEP * car.speed;
  }

  // ---------- driving ----------

  // Move a car up to `budget` cells in direction d. Off a lane it first slides
  // onto the nearest one that's open that way, so a turn taken a little early
  // or late still works. Returns how far it went.
  function drive(car, d, budget) {
    const [dx, dy] = DIRS[d], flat = dx !== 0, sign = dx + dy;
    const start = budget;
    let cx = Math.round(car.x), cy = Math.round(car.y);
    const off = flat ? car.y - cy : car.x - cx;
    if (Math.abs(off) > 1e-6) {
      const s = Math.sign(off);
      let lane;
      if (enters(car, cx + dx, cy + dy)) lane = 0;
      else if (enters(car, cx + (flat ? dx : s), cy + (flat ? s : dy)) && enters(car, cx + (flat ? 0 : s), cy + (flat ? s : 0))) lane = s;
      else return 0;
      const target = (flat ? cy : cx) + lane;
      const gap = target - (flat ? car.y : car.x), step = Math.min(budget, Math.abs(gap));
      const now = step === Math.abs(gap) ? target : (flat ? car.y : car.x) + Math.sign(gap) * step;
      if (flat) car.y = now; else car.x = now;
      budget -= step;
      if (budget <= 1e-9 || now !== target) return start - budget;
      cx = Math.round(car.x); cy = Math.round(car.y);
    }
    const before = ((flat ? cx : cy) - (flat ? car.x : car.y)) * sign;   // to the cell's middle
    if (enters(car, cx + dx, cy + dy)) {
      if (flat) car.x += sign * budget; else car.y += sign * budget;
      return start;
    }
    if (before > 1e-9) {
      if (before <= budget) { if (flat) car.x = cx; else car.y = cy; budget -= before; }
      else { if (flat) car.x += sign * budget; else car.y += sign * budget; budget = 0; }
      if (budget <= 0) return start;
    }
    // up against a bomb with the kick: off it goes
    const b = car.kick && inside(cx + dx, cy + dy) ? g.bombAt[at(cx + dx, cy + dy)] : null;
    if (b && !b.fly && (b.slide < 0 || b.slow) && roll(b, d)) emit('kick', b.x, b.y, { seat: car.seat });
    return start - budget;
  }

  function steer(car) {
    let { x, y } = car.in;
    if (car.curse?.type === 'swap') { x = -x; y = -y; }
    const ax = Math.abs(x), ay = Math.abs(y);
    if (Math.max(ax, ay) < 0.35) return [];
    const h = x > 0 ? 1 : 3, v = y > 0 ? 2 : 0;
    if (ay < 0.35 || ax > ay * 1.6) return ay < 0.35 ? [h] : [h, v];
    if (ax < 0.35 || ay > ax * 1.6) return ax < 0.35 ? [v] : [v, h];
    return car.dir % 2 ? [v, h] : [h, v];   // both held: take the turn if there is one
  }

  function moveCar(car) {
    const x = car.x, y = car.y;
    const ways = steer(car), budget = speedOf(car) * TICK;
    for (const d of ways) {
      if (drive(car, d, budget) > budget * 0.1) { car.dir = d; break; }
      if (d === ways[0]) car.dir = d;
    }
    car.mx = car.x - x; car.my = car.y - y;
    const belt = g.arena.belt[cellOf(car)];
    if (belt >= 0) drive(car, belt, BELT * TICK);
    // into a tunnel at its middle; the car has to leave a mouth before using it again
    const c = cellOf(car);
    if (car.tunnel >= 0 && car.tunnel !== c) car.tunnel = -1;
    const twin = g.arena.tunnel[c];
    if (twin >= 0 && car.tunnel < 0 && Math.abs(car.x - Math.round(car.x)) + Math.abs(car.y - Math.round(car.y)) < 0.12 && !solid(twin) && !g.bombAt[twin]) {
      emit('tunnel', car.x, car.y, { seat: car.seat });
      car.x = twin % W; car.y = Math.floor(twin / W);
      car.tunnel = twin;
      emit('tunnelOut', car.x, car.y, { seat: car.seat });
    }
  }

  // ---------- bombs ----------

  function drop(car) {
    const x = Math.round(car.x), y = Math.round(car.y), c = at(x, y);
    if (car.out >= car.bombs || g.bombAt[c] || solid(c) || g.flame[c]) return false;
    const b = { id: nextId++, x, y, c, seat: car.seat, range: car.range, pierce: car.pierce, fuse: FUSE, slide: -1, slow: false, fly: null, rim: false };
    g.bombs.push(b);
    g.bombAt[c] = b;
    car.out++;
    emit('drop', x, y, { seat: car.seat });
    return true;
  }

  const carIn = c => g.cars.some(k => k?.alive && cellOf(k) === c);
  const rollsTo = (b, d) => {
    const x = b.c % W + DIRS[d][0], y = Math.floor(b.c / W) + DIRS[d][1];
    return free(x, y) && !carIn(at(x, y));
  };
  function roll(b, d, slow = false) {
    if (!rollsTo(b, d)) return false;
    b.x = b.c % W; b.y = Math.floor(b.c / W);
    b.slide = d; b.slow = slow;
    return true;
  }

  function moveBomb(b) {
    if (b.fly) { flyBomb(b); return; }
    if (b.slide < 0) {
      const belt = g.arena.belt[b.c];
      if (belt < 0 || !roll(b, belt, true)) return;
    }
    const [dx, dy] = DIRS[b.slide], step = (b.slow ? BELT : SLIDE) * TICK;
    const mx = b.c % W, my = Math.floor(b.c / W);
    const past = (b.x - mx) * dx + (b.y - my) * dy;   // from the cell's middle, forwards
    if (past < 0 ? past + step >= 0 : past === 0) {
      // at the middle: on, or stop here. On a belt it's asked again at each cell
      if ((b.slow && past < 0) || !rollsTo(b, b.slide)) { b.x = mx; b.y = my; b.slide = -1; b.slow = false; return; }
    }
    b.x += dx * step; b.y += dy * step;
    const x = Math.round(b.x), y = Math.round(b.y), c = at(x, y);
    if (c === b.c) return;
    if (!free(x, y)) { b.x = mx; b.y = my; b.slide = -1; b.slow = false; return; }   // someone was quicker
    g.bombAt[b.c] = null;
    g.bombAt[c] = b;
    b.c = c;
  }

  // Thrown in from the rim: three cells, then hops on over anything in the way
  function flyBomb(b) {
    const f = b.fly;
    f.t++;
    const k = f.t / f.n;
    b.x = f.x0 + (f.x1 - f.x0) * k; b.y = f.y0 + (f.y1 - f.y0) * k;
    if (f.t < f.n) return;
    const x = f.x1, y = f.y1;
    if (free(x, y)) {
      b.fly = null; b.x = x; b.y = y; b.c = at(x, y);
      g.bombAt[b.c] = b;
      emit('land', x, y, { seat: b.seat });
      return;
    }
    const [dx, dy] = DIRS[f.d];
    if (!inside(x + dx, y + dy)) { g.bombs.splice(g.bombs.indexOf(b), 1); emit('fizzle', x, y); return; }
    emit('bounce', x, y);
    b.fly = { x0: x, y0: y, x1: x + dx, y1: y + dy, t: 0, n: 13, d: f.d, hop: true };
  }

  // Where a bomb's fire goes: visit(cell, direction, last) for each cell but
  // its own. Returns the directions it got anywhere in, as bits.
  function rays(c, range, pierce, visit) {
    const x = c % W, y = Math.floor(c / W);
    const shut = (nx, ny) => !inside(nx, ny) || g.arena.wall[at(nx, ny)] || g.block[at(nx, ny)];
    let ways = 0;
    for (let d = 0; d < 4; d++) {
      for (let i = 1; i <= range; i++) {
        const nx = x + DIRS[d][0] * i, ny = y + DIRS[d][1] * i;
        if (shut(nx, ny)) break;
        const n = at(nx, ny);
        const crate = g.crate[n] || g.broke[n] === g.t;
        const stop = (crate && !pierce) || !!g.bombAt[n] || (!crate && !!g.item[n]) || i === range;
        ways |= 1 << d;
        visit(n, d, stop || shut(nx + DIRS[d][0], ny + DIRS[d][1]));
        if (stop) break;
      }
    }
    return ways;
  }
  g.rays = rays;

  function burn(c, bits, seat) {
    if (!g.flame[c]) g.flameBits[c] = 0;
    g.flame[c] = FLAME;
    g.flameBits[c] |= bits;
    g.flameSeat[c] = seat;
  }

  function removeBomb(b) {
    g.bombs.splice(g.bombs.indexOf(b), 1);
    if (!b.fly && g.bombAt[b.c] === b) g.bombAt[b.c] = null;
    if (!b.rim && g.cars[b.seat]) g.cars[b.seat].out = Math.max(0, g.cars[b.seat].out - 1);
  }

  function explode(first) {
    const queue = [...first], done = new Set();
    while (queue.length) {
      const b = queue.shift();
      if (done.has(b)) continue;
      done.add(b);
      removeBomb(b);
      emit('boom', b.c % W, Math.floor(b.c / W), { size: b.range, seat: b.seat });
      const ways = rays(b.c, b.range, b.pierce, (n, d, stop) => {
        const back = 1 << ((d + 2) % 4);
        const other = g.bombAt[n];
        if (other) queue.push(other);
        if (g.crate[n]) {
          g.crate[n] = 0;
          g.broke[n] = g.t;
          emit('crate', n % W, Math.floor(n / W));
        } else if (g.item[n] && g.broke[n] !== g.t) {
          g.item[n] = 0;
          emit('burn', n % W, Math.floor(n / W));
        }
        burn(n, stop ? back : back | (1 << d), b.seat);
      });
      burn(b.c, ways, b.seat);
    }
  }

  // ---------- cars, hit and picking up ----------

  function hit(car, by) {
    if (car.safe > 0 || !car.alive) return;
    if (car.shield) {
      car.shield = false;
      car.safe = 90;
      emit('shield', car.x, car.y, { seat: car.seat });
      return;
    }
    knockOut(car, by);
  }

  function knockOut(car, by) {
    car.alive = false;
    car.outAt = g.t;
    car.by = by;
    if (by >= 0 && g.cars[by].team !== car.team) { g.kos[by]++; g.cars[by].ko++; }   // not itself, nor its own side
    emit('out', car.x, car.y, { seat: car.seat, by });
    // some of what it had is up for grabs again
    const spots = [];
    for (let c = 0; c < CELLS; c++) if (!solid(c) && !g.bombAt[c] && !g.item[c] && !g.flame[c] && !carIn(c) && g.arena.tunnel[c] < 0) spots.push(c);
    for (let n = Math.min(4, Math.ceil(car.got.length / 2)); n > 0 && spots.length && car.got.length; n--) {
      const item = car.got.splice(Math.floor(rng() * car.got.length), 1)[0];
      const c = spots.splice(Math.floor(rng() * spots.length), 1)[0];
      g.item[c] = item;
      g.itemAt[c] = g.t;
    }
    car.curse = null;
    if (car.human && opts.revenge !== false) car.rim = newRim(car);
    if (!g.hurry && g.clock > ALONE && !g.cars.some(k => k?.alive && k.human) && g.cars.some(k => k?.human)) g.clock = ALONE;
  }

  // out of the round: onto the track around the lot, at the nearest spot
  function newRim(car) {
    let best = 0, near = Infinity;
    for (let s = 0; s < RIM; s += 0.5) {
      const p = rimAt(s), d = Math.hypot(p.x - car.x, p.y - car.y);
      if (d < near) { near = d; best = s; }
    }
    return { s: best, cool: 90, from: g.t };
  }

  function driveRim(car) {
    const r = car.rim, { x, y } = car.in;
    const p = rimAt(r.s);
    const pull = side => x * ALONG[side][0] + y * ALONG[side][1];
    let v = pull(p.side);
    if (Math.abs(v) < 0.35) {
      // round the corner: the stick already points along the next side
      const toEnd = CORNERS[p.side + 1] - r.s, toStart = r.s - CORNERS[p.side];
      if (toEnd < 0.7) v = pull((p.side + 1) % 4);
      else if (toStart < 0.7) v = pull((p.side + 3) % 4);
    }
    if (Math.abs(v) >= 0.35) r.s = (r.s + Math.sign(v) * RIM_SPEED * TICK + RIM) % RIM;
    if (r.cool > 0) r.cool--;
    if (pressed(car) && r.cool === 0) {
      const now = rimAt(r.s), d = INWARD[now.side], flat = now.side % 2 === 1;
      const x0 = flat ? now.x : Math.max(0, Math.min(W - 1, Math.round(now.x)));
      const y0 = flat ? Math.max(0, Math.min(H - 1, Math.round(now.y))) : now.y;
      g.bombs.push({
        id: nextId++, x: x0, y: y0, c: -1, seat: car.seat, range: RIM_RANGE, pierce: false, fuse: RIM_FUSE, slide: -1, slow: false, rim: true,
        fly: { x0, y0, x1: x0 + DIRS[d][0] * 3, y1: y0 + DIRS[d][1] * 3, t: 0, n: 32, d },
      });
      r.cool = RIM_COOL;
      emit('throw', x0, y0, { seat: car.seat });
    }
  }

  // a press counts for a few ticks, so one a hair before the next cell isn't lost
  function pressed(car) {
    const now = car.in.bomb;
    if (now && !car.was) car.want = 9;
    car.was = now;
    if (car.want > 0) { car.want--; return true; }
    return false;
  }

  const CURSES = ['slow', 'swap', 'leak'];
  function curse(car, type) {
    // bots steer by the map, so for them turned-round steering is just slow
    car.curse = { type: type === 'swap' && !car.human ? 'slow' : type, t: CURSE };
    emit('curse', car.x, car.y, { seat: car.seat, curse: car.curse.type });
  }

  function pickUp(car) {
    const c = cellOf(car), item = g.item[c];
    if (!item) return;
    g.item[c] = 0;
    if (item === ITEM.GREMLIN) { curse(car, CURSES[Math.floor(rng() * CURSES.length)]); return; }
    if (item === ITEM.BOMB) car.bombs = Math.min(BOMBS_MAX, car.bombs + 1);
    else if (item === ITEM.RANGE) car.range = Math.min(RANGE_MAX, car.range + 1);
    else if (item === ITEM.SPEED) car.speed = Math.min(SPEED_MAX, car.speed + 1);
    else if (item === ITEM.KICK) car.kick = true;
    else if (item === ITEM.PIERCE) car.pierce = true;
    else if (item === ITEM.SHIELD) car.shield = true;
    if (item !== ITEM.SHIELD) car.got.push(item);
    emit('item', car.x, car.y, { seat: car.seat, item });
  }

  // ---------- time up: blocks fall ----------

  function startHurry() {
    g.hurry = true;
    let t = g.t + FALL_WAIT;
    for (const c of SPIRAL) {
      if (g.arena.wall[c]) continue;
      g.fallAt[c] = t;
      t += FALL_GAP;
    }
    emit('hurry', 0, 0);
  }

  function land(c) {
    g.fallAt[c] = 0;
    g.block[c] = 1;
    g.crate[c] = g.item[c] = g.hidden[c] = g.flame[c] = 0;
    if (g.bombAt[c]) removeBomb(g.bombAt[c]);
    emit('block', c % W, Math.floor(c / W));
    for (const car of g.cars) if (car?.alive && cellOf(car) === c) knockOut(car, -1);
  }

  // ---------- a tick ----------

  function tick() {
    g.t++;
    if (g.phase === 'over' || g.phase === 'match') return;
    if (g.phase === 'ready') {
      if (g.left % SECOND === 0) emit('count', 0, 0, { n: g.left / SECOND });
      for (const car of g.cars) if (car) car.was = car.in.bomb;
      if (--g.left <= 0) { g.phase = 'play'; emit('go', 0, 0); }
      return;
    }

    for (let c = 0; c < CELLS; c++) {
      if (!g.flame[c]) continue;
      if (--g.flame[c] === 0) {
        g.flameSeat[c] = -1;
        // a crate gives up what it hid once its fire is out
        if (g.hidden[c] && !g.crate[c]) { g.item[c] = g.hidden[c]; g.hidden[c] = 0; g.itemAt[c] = g.t; }
      }
    }

    for (const car of g.cars) {
      if (!car) continue;
      if (car.alive && car.bot) {
        const w = car.bot.think(g, car);
        car.in.x = w.x; car.in.y = w.y;
        if (w.bomb) car.want = 2;
      }
      if (!car.alive) {
        if (car.rim && (g.phase === 'play')) driveRim(car);
        continue;
      }
      if (car.safe > 0) car.safe--;
      if (car.curse && --car.curse.t <= 0) car.curse = null;
      moveCar(car);
      const press = car.bot ? car.want-- > 0 : pressed(car);
      if ((press || car.curse?.type === 'leak') && drop(car)) car.want = 0;
      pickUp(car);
    }
    // a gremlin goes over to any car that touches the one it's on
    for (const a of g.cars) {
      if (!a?.alive || !a.curse || a.curse.t > CURSE - 45) continue;
      for (const b of g.cars) {
        if (b?.alive && b !== a && !b.curse && Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 0.6) curse(b, a.curse.type);
      }
    }

    for (const b of [...g.bombs]) moveBomb(b);
    const now = g.bombs.filter(b => !b.fly && (--b.fuse <= 0 || g.flame[b.c]));
    if (now.length) explode(now);

    for (const car of g.cars) if (car?.alive && g.flame[cellOf(car)]) hit(car, g.flameSeat[cellOf(car)]);

    if (g.hurry) { for (const c of SPIRAL) if (g.fallAt[c] && g.fallAt[c] <= g.t) land(c); }
    else if (g.phase === 'play' && --g.clock <= 0) startHurry();

    const left = new Set(g.cars.filter(k => k?.alive).map(k => k.team));
    if (g.phase === 'play' && left.size < 2) { g.phase = 'settle'; g.left = SETTLE; }
    else if (g.phase === 'settle' && --g.left <= 0) finish(left);
  }

  function finish(left) {
    let team = left.size ? [...left][0] : null;
    if (team === null) {
      // the falling blocks got the last ones all at once: it goes to the side
      // with the most knock-outs this round, if there is one
      const last = Math.max(...g.cars.map(k => k?.outAt ?? 0));
      const under = g.cars.filter(k => k?.outAt === last);
      if (under.every(k => k.by < 0)) {
        const score = new Map();
        for (const k of under) score.set(k.team, g.cars.reduce((n, o) => n + (o?.team === k.team ? o.ko : 0), 0));
        const [a, b] = [...score].sort((x, y) => y[1] - x[1]);
        if (a && b && a[1] > b[1]) { team = a[0]; g.onKos = true; }
      }
    }
    g.winner = team === null ? null : g.cars.filter(k => k && k.team === team).map(k => k.seat);
    for (const i of g.winner || []) g.wins[i]++;
    g.phase = 'over';
    if (g.winner && g.wins[g.winner[0]] >= opts.wins) { g.phase = 'match'; g.champion = g.winner; }
    else if (g.winner) {
      const most = g.winner.filter(i => g.wins[i] >= opts.wins);   // a seat that changed sides may get there first
      if (most.length) { g.phase = 'match'; g.champion = most; }
    }
    emit(g.phase === 'match' ? 'matchWin' : g.winner ? 'roundWin' : 'draw', 0, 0);
  }

  nextRound();
  return g;
}
