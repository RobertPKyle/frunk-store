// Headless checks for Pinball (apps/pinball): the physics and rules run in
// node with a simple bot at the flippers.
//
//   node tools/test-pinball.mjs            all checks
//   GAMES=50 node tools/test-pinball.mjs   more bot games
//   SHOTS=1 node tools/test-pinball.mjs    also print the flipper shot map
//
// Fails if a ball ever leaves the table through a wall, if the numbers go
// bad (NaN), if a ball sits still somewhere for long, or if a shot the rules
// count on (ramp, orbit, charger, drop targets, top lanes) is never made.

import { createGame, TICK } from '../apps/pinball/game.js';
import { createWorld, R } from '../apps/pinball/physics.js';
import { buildTable } from '../apps/pinball/table.js';
import { rngFrom } from '../apps/pinball/game.js';

let failed = 0;
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failed++; };

// ---------- 1. the plunger: every power gets the ball out of the lane or back down ----------
{
  const rows = [];
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const t = buildTable();
    const w = createWorld(t, rngFrom(1));
    const b = w.addBall(t.ball.x, t.ball.y);
    for (let i = 0; i < 60; i++) w.step(TICK);
    const fired = w.launch(p);
    let top = 1e9, out = false, esc = false;
    for (let i = 0; i < 600; i++) {
      w.step(TICK);
      for (const e of w.takeEvents()) if (e.type === 'escaped') esc = true;
      top = Math.min(top, b.y);
      if (b.x < 535) out = true;
    }
    rows.push(`power ${p}: fired ${fired}, highest y ${top.toFixed(0)}, into play ${out}`);
    check(fired && !esc, `plunger power ${p} fires and stays on the table`);
    if (p >= 0.75) check(out, `plunger power ${p} reaches the playfield`);
  }
  console.log('     ' + rows.join('\n     '));
}

// ---------- 2. the shot map: a ball dropped onto each flipper, flipped at different moments ----------
{
  const hits = { ramp: 0, orbit: 0, saucer: 0, drop: 0, lane: 0, bumper: 0 };
  const lines = [];
  for (const side of [1, -1]) {
    for (let k = 0; k < 80; k++) {
      const t = buildTable();
      const w = createWorld(t, rngFrom(7 + k));
      const f = w.flippers.find(x => x.side === side);
      // ball rolls down the inlane onto the flipper
      const x0 = side > 0 ? 85 : 475;
      const b = w.addBall(x0, 880, 0, 120);
      w.setFlipper(side, true);   // cradle first
      let i = 0;
      for (; i < 240 && b.mode === 'play'; i++) w.step(TICK);
      w.setFlipper(side, false);
      // let it roll down the flipper, flip at a moment that varies with k
      const wait = 10 + k;
      for (let j = 0; j < wait; j++) w.step(TICK);
      w.takeEvents();
      w.setFlipper(side, true);
      const got = new Set();
      for (let j = 0; j < 360; j++) {
        w.step(TICK);
        if (j === 40) w.setFlipper(side, false);
        for (const e of w.takeEvents()) {
          if (e.type === 'rail') got.add('ramp');
          if (e.type === 'cross' && e.tag === 'orbitTop' && e.dir > 0) got.add('orbit');
          if (e.type === 'cross' && e.tag === 'spinner' && e.dir > 0) got.add('spinner');
          if (e.type === 'capture') got.add('saucer');
          if (e.type === 'drop') got.add('drop');
          if (e.type === 'cross' && /^lane\d/.test(e.tag)) got.add('lane');
          if (e.type === 'bumper') got.add('bumper');
          if (e.type === 'escaped') got.add('ESCAPED');
        }
        if (b.mode !== 'play' || !w.balls.includes(b)) break;
      }
      for (const g of got) if (g in hits) hits[g]++;
      check(!got.has('ESCAPED'), `shot ${side > 0 ? 'L' : 'R'}${k} stays on the table`);
      lines.push(`${side > 0 ? 'L' : 'R'} wait ${wait}: ${[...got].join(' ') || '-'}`);
    }
  }
  if (process.env.SHOTS) console.log('     ' + lines.join('\n     '));
  console.log('     shot map totals ' + JSON.stringify(hits));
  check(hits.ramp > 0, 'the ramp can be made from a flipper');
  check(hits.orbit > 0 || hits.saucer > 0, 'the orbit or the charger can be made from a flipper');
  check(hits.drop > 0, 'the drop targets can be hit from a flipper');
}

// ---------- 3. bot games ----------
{
  const GAMES = +(process.env.GAMES || 20);
  let escaped = 0, nan = 0, stuck = 0, longest = 0, totalTime = 0;
  const scores = [];
  const tally = { ramps: 0, orbits: 0, banks: 0, multiballs: 0, jackpots: 0, lanes: 0, saucer: 0, kickback: 0, skill: 0 };
  // this bot downs all five drop targets in about one game of 25: the games from 100 on have some
  for (let n = 100; n < 100 + GAMES; n++) {
    const sounds = [];
    const g = createGame({ seed: 1000 + n, sound: s => sounds.push(s) });
    const rng = rngFrom(99 + n);
    let ticks = 0, pullFor = 0;
    const holdL = { until: 0 }, holdR = { until: 0 };
    while (!g.over && ticks < 120 * 60 * 30) {
      ticks++;
      const w = g.world;
      // plunger: pull for a random time, then let go
      if (g.ballWaiting() && !g.pulling()) { g.pull(true); pullFor = 20 + Math.floor(rng() * 90); }
      if (g.pulling() && --pullFor <= 0) g.pull(false);
      // flippers: flip when a ball comes near, with some random timing
      for (const b of w.balls) {
        if (b.mode !== 'play') continue;
        for (const f of w.flippers) {
          const dx = b.x - f.x, dy = b.y - f.y;
          const near = dy > -70 && dy < 40 && dx * f.side > -10 && dx * f.side < f.len + 10;
          const hold = f.side > 0 ? holdL : holdR;
          if (near && b.vy > -50 && ticks > hold.until && rng() < 0.18) hold.until = ticks + 18;
        }
      }
      g.flip(1, ticks < holdL.until);
      g.flip(-1, ticks < holdR.until);
      g.tick();
      for (const b of g.world.balls) {
        if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.vx)) nan++;
        if (b.y > -60 && (b.x < 0 || b.x > 600)) escaped++;
      }
    }
    for (const s of sounds) {
      if (s === 'kickback') tally.kickback++;
      if (s === 'saucerIn') tally.saucer++;
      if (s === 'skillShot') tally.skill++;
    }
    scores.push(g.score);
    tally.ramps += g.stats.ramps; tally.orbits += g.stats.orbits; tally.banks += g.stats.banks;
    tally.multiballs += g.stats.multiballs; tally.jackpots += g.stats.jackpots;
    totalTime += ticks * TICK;
    longest = Math.max(longest, ticks * TICK);
    if (!g.over) console.log(`     game ${n} still running after 30 minutes`);
    stuck += sounds.filter(s => s === 'stuck').length;
  }
  scores.sort((a, b) => a - b);
  console.log(`     ${GAMES} games: median score ${scores[GAMES >> 1]}, best ${scores[GAMES - 1]}, average ${(totalTime / GAMES).toFixed(0)} s, longest ${longest.toFixed(0)} s`);
  console.log('     totals ' + JSON.stringify(tally));
  check(escaped === 0, 'no ball ever left the table');
  check(nan === 0, 'no NaN positions');
  check(tally.ramps > 0 && tally.banks > 0 && tally.saucer > 0, 'bots made ramps, drop banks and the charger');
}

// ---------- 4. resting balls: a ball dropped anywhere ends up moving or drained ----------
{
  const t = buildTable();
  let worst = 0, where = '';
  const rng = rngFrom(5);
  for (let k = 0; k < 400; k++) {
    const w = createWorld(t, rng);
    const x = 30 + rng() * 500, y = 40 + rng() * 1050;
    const b = w.addBall(x, y, (rng() - 0.5) * 600, (rng() - 0.5) * 600);
    let still = 0, maxStill = 0;
    for (let i = 0; i < 120 * 8 && w.balls.includes(b); i++) {
      w.step(TICK);
      for (const e of w.takeEvents()) if (e.type === 'stuck') { maxStill = 99; where = `${x.toFixed(0)},${y.toFixed(0)} -> ${b.x.toFixed(0)},${b.y.toFixed(0)}`; }
      if (b.mode === 'held') { w.eject(b, 300, -200); }
      const v = Math.hypot(b.vx, b.vy);
      still = v < 9 && b.x < 540 ? still + 1 : 0;
      if (still / 120 > maxStill) { maxStill = still / 120; if (maxStill > worst) where = `${x.toFixed(0)},${y.toFixed(0)} -> ${b.x.toFixed(0)},${b.y.toFixed(0)}`; }
    }
    worst = Math.max(worst, maxStill);
  }
  check(worst < 2, `no resting spots on the playfield (worst ${worst.toFixed(1)} s ${where})`);
}

// ---------- 5. rules ----------
{
  const run = (g, sec, each) => { for (let i = 0; i < sec / TICK; i++) { if (each) each(); g.tick(); } };
  const launch = g => { run(g, 0.3); g.pull(true); run(g, 0.8); g.pull(false); };
  const drainAll = g => { for (const b of g.world.balls) b.y = 1300; run(g, 0.05); };
  // lose every ball (none saved) and wait for the next ball or the end
  const loseBall = g => {
    g.ballSave = 0; g.autoQueue = 0;
    for (let i = 0; i < 1200 && g.mode === 'play'; i++) {
      for (const b of g.world.balls) { if (b.mode === 'held') g.world.eject(b, 0, 0); b.mode = 'play'; b.y = 1300; }
      g.tick();
    }
    run(g, 3.2);
  };
  const intoSaucer = g => { const s = g.table.pits[0]; g.world.addBall(s.x + 3, s.y - 3, 0, 0); };

  // multiball from a full battery, then a jackpot on the ramp
  {
    const sounds = [];
    const g = createGame({ seed: 3, sound: s => sounds.push(s) });
    launch(g); run(g, 1.5);
    g.world.balls.length = 0;            // the player's ball is "in the charger" instead
    g.battery = 95;
    g.world.events.push({ type: 'cross', tag: 'orbitTop', dir: 1, ball: { orbitArm: g.time }, speed: 900, x: 300, y: 40 });
    run(g, 0.05);
    check(g.supercharge, 'a full battery lights supercharge');
    intoSaucer(g);
    run(g, 0.1);
    check(g.multiball && sounds.includes('multiball'), 'the charger starts multiball when supercharge is lit');
    let most = 0;
    run(g, 8, () => { most = Math.max(most, g.world.balls.length + g.autoQueue); g.flip(1, true); g.flip(-1, true); });
    check(most >= 3, `multiball puts three balls in play (saw ${most})`);
    const before = g.score;
    g.world.events.push({ type: 'railEnd', tag: 'ramp', ball: g.world.balls[0] });
    run(g, 0.05);
    check(g.score - before >= 50000 && g.jackpots === 1, 'a ramp during multiball scores a jackpot');
  }

  // a ball the machine fires into multiball and another ball knocks back down the lane is fired again
  {
    let fired = 0;
    const g = createGame({ seed: 3, sound: s => { if (s === 'launch') fired++; } });
    launch(g); run(g, 1.5);
    g.world.balls.length = 0; g.autoQueue = 1; g.multiball = true;
    fired = 0;
    for (let i = 0; i < 600 && !fired; i++) g.tick();
    Object.assign(g.world.balls[0], { x: 560, y: 1000, vx: 0, vy: 300 });
    g.autoQueue = 2;                     // the next ones wait for the lane to clear
    run(g, 3);
    check(fired >= 2, `the machine fires a ball that rolls back down the lane again (fired ${fired} times)`);
  }

  // ball save: a ball lost right after the launch comes back
  {
    const g = createGame({ seed: 4 });
    launch(g); run(g, 1);
    check(g.ballSave > 5, `a launched ball gets a ball save (${g.ballSave.toFixed(1)} s)`);
    drainAll(g);
    run(g, 1.0);
    check(g.ball === 1 && g.mode === 'play' && g.world.balls.length === 1 && g.world.balls[0].x > 540, 'the saved ball is served again on the same ball');
  }

  // the plunger: letting go fires the ball however far it is drawn back
  {
    const duds = [];
    for (let ticks = 1; ticks <= 130; ticks++) {
      let fired = false;
      const g = createGame({ seed: 5, sound: s => { if (s === 'launch') fired = true; } });
      run(g, 0.5);
      g.pull(true); for (let i = 0; i < ticks; i++) g.tick(); g.pull(false); g.tick();
      if (!fired) duds.push(ticks);
    }
    check(!duds.length, `every length of pull fires the ball${duds.length ? ` (${duds.length} of 130 did nothing: ${duds})` : ''}`);
  }

  // a launch that rolls back down the lane doesn't use up the ball save or the skill shot
  {
    let rolledBack = 0, lost = 0;
    for (let ticks = 20; ticks < 40; ticks++) {
      const g = createGame({ seed: 5 });
      run(g, 0.5);
      g.pull(true); for (let i = 0; i < ticks; i++) g.tick(); g.pull(false);
      let highest = 9999;
      run(g, 3, () => { highest = Math.min(highest, g.world.balls[0]?.y ?? 0); });
      if (!g.ballWaiting() || highest > 420) continue;
      rolledBack++;
      run(g, 12); launch(g); run(g, 0.6);
      if (!(g.ballSave > 9) || !g.skillOpen) lost++;
    }
    check(rolledBack > 0 && lost === 0, `a launch that rolls back keeps the ball save and skill shot for the next (${lost} of ${rolledBack} lost them)`);
  }

  // the skill shot's lane stops flashing once it's too late for it
  {
    const g = createGame({ seed: 5 });
    launch(g); run(g, 0.6);
    const open = g.skillOpen && g.skillLane >= 0;
    g.world.balls[0].mode = 'held';
    run(g, 4.5);
    check(open && !g.skillOpen && g.skillLane === -1, 'the skill shot lane goes out after 4 seconds');
  }

  // a tilt while the saved ball is on its way back: nothing on the table, but the game goes on
  {
    const g = createGame({ seed: 5 });
    launch(g); run(g, 1);
    drainAll(g);
    check(!g.world.balls.length && g.autoQueue === 1, 'a saved ball waits to be served again');
    for (let i = 0; i < 4; i++) g.nudge();
    run(g, 4);
    check(g.ball === 2 && g.mode === 'play' && !g.tilted && g.ballWaiting(), 'a tilt with no ball on the table ends the ball');
  }

  // tilt: flippers die, no bonus, next ball
  {
    const g = createGame({ seed: 5 });
    launch(g); run(g, 1);
    g.miles = 50;
    for (let i = 0; i < 4; i++) { g.nudge(); run(g, 0.1); }
    check(g.tilted && !g.world.flippersOn, 'nudging too much tilts the table and kills the flippers');
    g.ballSave = 0;
    const before = g.score;
    drainAll(g); run(g, 3.2);
    check(g.score === before && g.ball === 2 && !g.tilted && g.world.flippersOn, 'a tilted ball pays no bonus and the next ball plays normally');
  }

  // extra ball from the charger, then shoot again; game over after the last ball
  {
    const g = createGame({ seed: 6 });
    launch(g); run(g, 1);
    g.extraLit = true;
    intoSaucer(g); run(g, 0.1);
    check(g.extra === 1, 'the charger awards a lit extra ball');
    loseBall(g);
    check(g.ball === 1 && g.extra === 0 && g.mode === 'play', 'an extra ball replays the same ball');
    for (let n = 0; n < 3 && !g.over; n++) { launch(g); run(g, 0.5); loseBall(g); }
    check(g.over && g.mode === 'over', 'the game ends after the last ball');
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall pinball checks passed');
process.exit(failed ? 1 : 0);
