// Headless checks for Bomb Arena (apps/bombarena): the rules and the bots run
// in node, with no page.
//
//   node tools/test-bombarena.mjs              all checks
//   MATCHES=200 node tools/test-bombarena.mjs  more bot matches per comparison
//   ONLY="hard bots" node tools/test-bombarena.mjs  just the checks with that in their name
//
// The bot matches run side by side in worker threads, a few matches to a job.
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { ARENAS, CELLS, DIRS, FLAME, FUSE, H, ITEM, SPIRAL, W, at, inside, readArena } from '../apps/bombarena/arena.js';
import { RIM, createGame, rimAt } from '../apps/bombarena/game.js';

let failed = 0;
async function check(name, fn) {
  if (!isMainThread || (process.env.ONLY && !name.includes(process.env.ONLY))) return;
  try { const note = await fn(); console.log(`ok   ${name}${note ? `: ${note}` : ''}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${process.env.VERBOSE ? e.stack : e.message}`); }
}
const must = (ok, what) => { if (!ok) throw new Error(what); };
const MATCHES = +process.env.MATCHES || 40;

const human = { kind: 'human' }, off = { kind: 'off' }, bot = level => ({ kind: 'bot', level });
const run = (g, n) => { for (let i = 0; i < n; i++) g.tick(); };
// a round under way in an empty lot, for checks of one rule at a time
function bare(opts = {}) {
  const g = createGame({ arena: 'lot', seats: [human, human, off, off], teams: 'solo', wins: 3, time: 600, revenge: true, seed: 5, ...opts });
  while (g.phase === 'ready') g.tick();
  g.crate.fill(0); g.hidden.fill(0);
  g.take();
  return g;
}
const place = (g, i, x, y) => Object.assign(g.cars[i], { x, y });
const drop = (g, i) => { g.input(i, 0, 0, true); g.tick(); g.input(i, 0, 0, false); };

await check('every lot is 13 by 11 with four starts, and each start has room to get away from a bomb', () => {
  for (const a of ARENAS) {
    const r = readArena(a.id);
    must(a.map.length === H, `${a.id}: ${a.map.length} rows`);
    must(r.starts.length === 4 && r.starts.every(Boolean), `${a.id}: starts`);
    for (const s of r.starts) {
      const sx = s.x ? -1 : 1, sy = s.y ? -1 : 1;
      for (const c of [at(s.x + sx, s.y), at(s.x, s.y + sy)]) must(!r.wall[c] && !r.crateOk[c], `${a.id}: start ${s.x},${s.y} is shut in`);
    }
    // with the crates gone, every open cell can be reached
    const seen = new Set([at(0, 0)]), queue = [at(0, 0)];
    for (const c of queue) for (const [dx, dy] of DIRS) {
      const x = c % W + dx, y = Math.floor(c / W) + dy, n = at(x, y);
      if (inside(x, y) && !r.wall[n] && !seen.has(n)) { seen.add(n); queue.push(n); }
    }
    must(seen.size === CELLS - r.wall.reduce((a, b) => a + b, 0), `${a.id}: a cell can't be reached`);
    r.tunnel.forEach((t, c) => { if (t >= 0) must(r.tunnel[t] === c, `${a.id}: tunnel ${c}`); });
  }
  must(new Set(SPIRAL).size === CELLS, 'the fall order misses a cell');
});

await check('a car keeps to the lanes, stops at walls and turns a corner taken early', () => {
  const g = bare();
  const car = g.cars[0];
  g.input(0, 0, 1, false);
  run(g, 60);
  must(car.x === 0 && car.y > 3, `down: ${car.x},${car.y}`);
  place(g, 0, 0, 0);
  g.input(0, 1, 0, false); run(g, 5);
  const x = car.x;
  g.input(0, 0, 1, false); run(g, 40);   // under it is a wall at x = 1: it goes back to the open lane
  must(x > 0 && car.x === 0 && car.y > 1, `turn: ${car.x},${car.y}`);
  for (let i = 0; i < 4000; i++) {   // any steering at all
    if (i % 7 === 0) { const a = g.rng() * 7; g.input(0, Math.cos(a), Math.sin(a), false); }
    g.tick();
    must(Math.abs(car.x - Math.round(car.x)) < 1e-6 || Math.abs(car.y - Math.round(car.y)) < 1e-6, `off the lanes at ${car.x},${car.y}`);
    must(!g.solid(g.cellOf(car)) && car.x >= 0 && car.y >= 0 && car.x <= W - 1 && car.y <= H - 1, `in a wall at ${car.x},${car.y}`);
  }
});

await check('a bomb goes off on time, breaks one crate each way, sets off the next bomb and knocks cars out', () => {
  const g = bare();
  place(g, 0, 2, 2); place(g, 1, 12, 10);
  g.cars[0].range = 4;
  g.crate[at(4, 2)] = 1; g.crate[at(5, 2)] = 1; g.hidden[at(4, 2)] = ITEM.RANGE;
  drop(g, 0);
  must(g.bombs.length === 1 && g.cars[0].out === 1, 'no bomb');
  drop(g, 0);
  must(g.bombs.length === 1, 'two bombs on one cell');
  place(g, 0, 0, 0);
  run(g, FUSE - 3);
  must(g.bombs.length === 1, 'too early');
  run(g, 3);
  must(!g.bombs.length && g.cars[0].out === 0, 'not gone off');
  must(!g.crate[at(4, 2)] && g.crate[at(5, 2)], 'crates');
  must(g.flame[at(2, 6)] && !g.flame[at(2, 7)] && g.flame[at(0, 2)], 'reach');
  must(!g.item[at(4, 2)], 'the power-up is in the fire');
  run(g, FLAME + 1);
  must(g.item[at(4, 2)] === ITEM.RANGE, 'no power-up');
  // a chain: the second bomb goes with the first
  place(g, 0, 2, 2); place(g, 1, 2, 4);
  drop(g, 0); run(g, 60); drop(g, 1);
  place(g, 0, 0, 10); place(g, 1, 12, 10);
  run(g, FUSE - 60);
  must(!g.bombs.length, 'no chain');
  run(g, FLAME + 1);
  place(g, 0, 2, 2); place(g, 1, 2, 3);
  drop(g, 0); place(g, 0, 0, 0);
  run(g, FUSE);
  must(!g.cars[1].alive && g.cars[0].alive && g.kos[0] === 1, 'nobody out');
  run(g, 70);
  must(g.phase === 'over' && g.winner.join() === '0' && g.wins[0] === 1, `round: ${g.phase}`);
});

await check('a shield takes one hit, a draw gives nobody the round', () => {
  const g = bare();
  place(g, 0, 2, 2); place(g, 1, 12, 10);
  g.cars[0].shield = true;
  drop(g, 0); run(g, FUSE + 2);
  must(g.cars[0].alive && !g.cars[0].shield, 'shield');
  run(g, 120);
  must(g.cars[0].alive, 'out of the same fire');
  place(g, 1, 2, 4);
  drop(g, 0); run(g, FUSE + 80);
  must(g.phase === 'over' && g.winner === null && g.wins.every(w => !w), 'draw');
});

await check('a kicked bomb rolls to the next obstacle; belts and tunnels carry cars', () => {
  const g = bare();
  place(g, 0, 2, 2); place(g, 1, 12, 10);
  drop(g, 0);
  place(g, 0, 0, 2);
  g.input(0, 1, 0, false); run(g, 60);
  must(g.bombs[0].c === at(2, 2) && g.cars[0].x === 1, `without the kick: ${g.cars[0].x}`);
  g.cars[0].kick = true;
  g.crate[at(8, 2)] = 1;
  run(g, 2); g.input(0, 0, 0, false); run(g, 70);
  must(g.bombs[0]?.c === at(7, 2) && g.bombs[0].x === 7, `rolled to ${g.bombs[0]?.x}`);
  const w = bare({ arena: 'wash' });
  place(w, 0, 3, 2); place(w, 1, 12, 10);
  run(w, 60);
  must(w.cars[0].x > 4 && w.cars[0].y === 2, `belt: ${w.cars[0].x}`);
  const t = bare({ arena: 'tunnels' });
  place(t, 0, 0, 2); place(t, 1, 12, 10);
  t.input(0, 1, 0, false);
  for (let i = 0; i < 60 && t.cars[0].tunnel < 0; i++) t.tick();
  must(g.cellOf(t.cars[0]) === at(10, 8), `tunnel: ${t.cars[0].x},${t.cars[0].y}`);
  t.input(0, 0, 0, false); run(t, 30);
  must(g.cellOf(t.cars[0]) === at(10, 8), 'it went straight back');
});

await check('time up: blocks fall over the whole lot and the round ends', () => {
  const g = bare({ time: 5 });
  place(g, 0, 6, 4); place(g, 1, 6, 6);
  for (let i = 0; i < 60 * 60 && g.phase !== 'over'; i++) g.tick();
  must(g.hurry && g.phase === 'over', g.phase);
});

await check('the last block on two cars: the round goes to the one with more knock-outs', () => {
  const g = bare({ time: 5 });
  g.cars[1].ko = 2;
  for (const c of [0, 1]) place(g, c, 6, 5);
  for (let i = 0; i < 60 * 60 && g.phase !== 'over'; i++) g.tick();
  must(g.winner?.join() === '1' && g.onKos, `winner ${g.winner}`);
});

await check('a player who is out drives round the rim and throws bombs back in', () => {
  const g = bare({ seats: [human, human, human, off] });
  place(g, 0, 0, 0); place(g, 1, 12, 10); place(g, 2, 12, 0);
  drop(g, 0); run(g, FUSE + 2);
  must(!g.cars[0].alive && g.cars[0].rim, 'no rim');
  const seen = new Set();
  // the stick follows the side it's on, all the way round
  for (let i = 0; i < 60 * 12; i++) {
    const p = rimAt(g.cars[0].rim.s);
    seen.add(p.side);
    g.input(0, [1, 0, -1, 0][p.side], [0, 1, 0, -1][p.side], false);
    g.tick();
    if (seen.size === 4 && p.side === 0 && p.x > 3) break;
  }
  must(seen.size === 4, `sides seen: ${[...seen]}`);
  g.input(0, 0, 0, false); g.cars[0].rim.cool = 0; g.cars[0].rim.s = 5;
  g.tick();
  drop(g, 0);
  must(g.bombs.length === 1 && g.bombs[0].fly, 'no throw');
  run(g, 40);
  must(g.bombs[0].c === at(4, 2), `landed on ${g.bombs[0].x},${g.bombs[0].y}`);
  must(RIM === 2 * (W + 1 + H + 1), 'rim length');
});

await check('a player takes over a bot in mid-round and leaves again', () => {
  const g = bare({ seats: [human, bot('hard'), bot('easy'), off] });
  g.setSeat(1, { kind: 'human' });
  must(g.cars[1].human && !g.cars[1].bot, 'still a bot');
  g.setSeat(1, { kind: 'bot' });
  run(g, 60);
  must(g.cars[1].bot, 'no bot');
});

await check('a bot that takes over from a player with turned-round steering does not get it', () => {
  const g = bare();
  g.cars[0].curse = { type: 'swap', t: 300 };
  g.setSeat(0, bot('hard'));
  must(g.cars[0].curse?.type === 'slow', `it has ${g.cars[0].curse?.type}`);
});

await check('only cars of the other side count as knock-outs', () => {
  const g = bare({ teams: 'pairs', seats: [human, human, human, human] });
  place(g, 0, 2, 2); place(g, 1, 2, 4); place(g, 2, 4, 2); place(g, 3, 12, 10);
  drop(g, 0); place(g, 0, 0, 10);
  run(g, FUSE + 1);
  must(!g.cars[1].alive && !g.cars[2].alive, 'both in the fire');
  must(g.kos[0] === 1 && g.cars[0].ko === 1, `counted ${g.kos[0]}`);
});

await check('a hard bot goes on driving when nothing is left to open or pick up', () => {
  const g = bare({ seats: [bot('hard'), human, off, off] });
  place(g, 0, 2, 2); place(g, 1, 12, 10);
  let c = -1, still = 0, most = 0;
  for (let i = 0; i < 60 * 30 && g.phase === 'play'; i++) {
    g.tick();
    const now = g.cellOf(g.cars[0]);
    still = now === c ? still + 1 : 0;
    c = now;
    most = Math.max(most, still);
  }
  must(most < 60 * 8, `it stood on one cell for ${Math.round(most / 60)} s`);
});

// ---------- bots against bots ----------

function match(opts, limit = 60 * 60 * 60) {
  const g = createGame({ arena: 'all', teams: 'solo', wins: 3, time: 90, revenge: true, ...opts });
  const seen = { ticks: 0, rounds: 1, outs: 0, own: 0, blocks: 0, hurries: 0, draws: 0, ms: 0, worst: 0 };
  while (g.phase !== 'match') {
    if (seen.ticks++ > limit) throw new Error('the match never ended');
    const from = performance.now();
    g.tick();
    const ms = performance.now() - from;
    seen.ms += ms; seen.worst = Math.max(seen.worst, ms);
    for (const e of g.take()) {
      if (e.type === 'out') { seen.outs++; if (e.by === e.seat) seen.own++; if (e.by < 0) seen.blocks++; }
      if (e.type === 'hurry') seen.hurries++;
    }
    for (const car of g.cars) {
      if (car?.alive && g.solid(g.cellOf(car))) throw new Error(`a car inside something solid at ${car.x},${car.y}`);
      if (car?.out > 0 && !g.bombs.some(b => b.seat === car.seat)) throw new Error('a bomb was never given back');
    }
    if (g.phase === 'over') { seen.rounds++; if (!g.winner) seen.draws++; g.nextRound(); }
  }
  return { ...seen, champion: g.champion, wins: g.wins };
}

if (!isMainThread) {
  parentPort.on('message', ({ id, opts }) => {
    try { parentPort.postMessage({ id, out: opts.map(o => match(o)) }); }
    catch (e) { parentPort.postMessage({ id, error: e.message }); }
  });
}
const pool = [], waiting = new Map();
let jobs = 0;
// Plays matches, one per entry of opts, shared out over the workers
async function play(opts) {
  if (!pool.length) {
    for (let i = Math.max(1, Math.min(8, availableParallelism() >> 1)); i > 0; i--) {
      const w = new Worker(new URL(import.meta.url));
      w.on('message', ({ id, out, error }) => { const { ok, no } = waiting.get(id); waiting.delete(id); error ? no(new Error(error)) : ok(out); });
      pool.push(w);
    }
  }
  const parts = [];
  for (let i = 0; i < opts.length; i += 4) {
    const id = jobs++;
    parts.push(new Promise((ok, no) => waiting.set(id, { ok, no })));
    pool[id % pool.length].postMessage({ id, opts: opts.slice(i, i + 4) });
  }
  return (await Promise.all(parts)).flat();
}
const times = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const total = (list, k) => list.reduce((a, m) => a + m[k], 0);
const share = (a, b) => `${Math.round(100 * a / b)}%`;
function summary(list) {
  const rounds = total(list, 'rounds'), outs = total(list, 'outs'), ticks = total(list, 'ticks');
  return `${rounds} rounds of ${(ticks / rounds / 60).toFixed(0)} s, ${total(list, 'draws')} draws, outs ${share(total(list, 'own'), outs)} by their own bomb and ${share(total(list, 'blocks'), outs)} by blocks, time up in ${share(total(list, 'hurries'), rounds)}, ${(total(list, 'ms') / ticks).toFixed(3)} ms a tick (worst ${Math.max(...list.map(m => m.worst)).toFixed(1)})`;
}

await Promise.all([
  check('the same seed gives the same match', async () => {
    const o = { seats: [bot('hard'), bot('normal'), bot('easy'), bot('hard')], seed: 77 };
    const [a, b] = await play([o, o]);
    must(a.ticks === b.ticks && a.wins.join() === b.wins.join(), `${a.ticks} and ${b.ticks} ticks`);
  }),
  ...['easy', 'normal', 'hard'].map(level => check(`four ${level} bots play whole matches`, async () =>
    summary(await play(times(Math.ceil(MATCHES / 6), i => ({ seats: times(4, () => bot(level)), seed: 100 + i })))))),
  ...[['normal', 'easy', 0.6, 1], ['hard', 'normal', 0.53, 2]].map(([good, bad, least, more]) => check(`${good} bots beat ${bad} ones`, async () => {
    // seats swapped every other match; counted in rounds, as there are more of them.
    // Hard and normal are closer together, so that takes twice the matches to tell
    const opts = times(MATCHES * more, i => ({ seats: times(4, k => bot(k % 2 === i % 2 ? good : bad)), seed: 1000 + i }));
    let won = 0, all = 0;
    (await play(opts)).forEach((m, i) => m.wins.forEach((n, k) => { all += n; if (opts[i].seats[k].level === good) won += n; }));
    must(won / all >= least, `won ${won} of ${all} rounds`);
    return `${won} of ${all} rounds`;
  })),
  ...ARENAS.map(a => check(`bots cope with ${a.name}`, async () =>
    summary(await play(times(8, i => ({ arena: a.id, seats: [bot('hard'), bot('hard'), bot('normal'), bot('normal')], seed: 300 + i })))))),
  check('teams: two against two, and players against bots', async () => {
    for (const m of await play(times(6, i => ({ teams: 'pairs', seats: [bot('hard'), bot('hard'), bot('normal'), bot('normal')], seed: 500 + i })))) {
      must(['0,1', '2,3'].includes(m.champion.join()), `champion ${m.champion}`);
    }
    const g = createGame({ arena: 'lot', teams: 'humans', seats: [human, bot('easy'), human, bot('easy')], wins: 1, seed: 1 });
    must(g.cars[0].team === g.cars[2].team && g.cars[1].team === g.cars[3].team && g.cars[0].team !== g.cars[1].team, 'sides');
    const all = createGame({ arena: 'lot', teams: 'humans', seats: [human, human, human, human], wins: 1, seed: 1 });
    must(new Set(all.cars.map(c => c.team)).size === 4, 'four players and no bots play for themselves');
  }),
]);

if (isMainThread) {
  console.log(failed ? `\n${failed} check(s) failed` : '\nall Bomb Arena checks passed');
  process.exit(failed ? 1 : 0);
}
