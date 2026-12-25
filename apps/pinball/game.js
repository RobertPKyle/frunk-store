// Night Drive's rules: scoring, lights, modes, balls. Drives the physics
// world one tick at a time and turns its events into points, sounds and
// display messages. Pure (no DOM), so the headless test can play it.
//
// The rules in short:
// - Top lanes (3): light all for +1 bonus multiplier (up to 6x). The flippers
//   move the lit lanes. The flashing lane right after a launch is the skill shot.
// - In and out lanes (4): light all to light the kickback in the left outlane.
// - Drop targets D-R-I-V-E: each bank charges the battery; every third bank
//   lights Extra Ball at the charger (the saucer).
// - Ramp, orbit, drop banks and the charger charge the battery. A full
//   battery lights Supercharge at the charger: three-ball multiball. During
//   multiball every ramp is a jackpot; three jackpots light the super jackpot
//   at the charger.
// - An inlane lights a 2x combo for the ramp and orbit for 3 seconds.
// - Miles add up from every shot and pay out as the end-of-ball bonus.

import { createWorld, TICK } from './physics.js';
import { buildTable } from './table.js';

export const BALLS = 3;
export { TICK };

export function rngFrom(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fmt = n => n.toLocaleString('en-US');

// What one ball hands on to the next; the rest starts afresh with each ball
const CARRY = ['score', 'ball', 'extra', 'inout', 'banks', 'battery', 'supercharge', 'kickback', 'extraLit', 'ramps', 'orbits', 'stats'];

// onBall(carry) comes as each ball after the first is served, with what a
// later createGame({ from: carry }) needs to go on from that ball, and as
// onBall(null) when the game is over.
export function createGame({ seed = (Math.random() * 2 ** 32) >>> 0, sound = () => {}, onBall = () => {}, from = null } = {}) {
  const rng = rngFrom(seed);
  const table = buildTable();
  const world = createWorld(table, rng);
  const g = {
    table, world, seed,
    mode: 'play',          // play | bonus | over
    time: 0,
    score: 0, ball: 1, extra: 0,
    lanes: [0, 0, 0], skillLane: -1, skillUntil: 0, skillOpen: false,
    inout: { outL: 0, inL: 0, inR: 0, outR: 0 },
    banks: 0, battery: 0, supercharge: false,
    multiball: false, jackpots: 0, jackpotLit: false, superLit: false,
    kickback: true, extraLit: false,
    mult: 1, miles: 0, ramps: 0, orbits: 0, bumps: 0,
    comboUntil: 0,
    ballSave: 0, saveArmed: true,
    tiltMeter: 0, tiltWarned: false, tilted: false,
    autoQueue: 0, nextAuto: 0,
    msg: null,             // { big, small, until, kind }
    flash: {},             // light name -> time it lights until (for blinks)
    spin: 0,               // spinner angle speed, for drawing
    stats: { ramps: 0, orbits: 0, jackpots: 0, multiballs: 0, banks: 0 },
    timers: [],
    over: false,
  };
  if (from) for (const k of CARRY) if (typeof from[k] === typeof g[k]) g[k] = structuredClone(from[k]);

  const after = (sec, fn) => g.timers.push({ at: g.time + sec, fn });
  const show = (big, small = '', sec = 1.6, kind = '') => { g.msg = { big, small, until: g.time + sec, kind }; };
  const add = pts => { if (!g.tilted) g.score += pts; };
  const blink = (name, sec = 0.6) => { g.flash[name] = g.time + sec; };
  const pan = x => Math.max(-1, Math.min(1, (x - table.CX) / 300));

  function charge(pct) {
    if (g.multiball || g.supercharge) return;
    g.battery = Math.min(100, g.battery + pct);
    if (g.battery >= 100) {
      g.supercharge = true;
      show('SUPERCHARGE', 'SHOOT THE CHARGER', 2.2, 'big');
      sound('targetBank');
    }
  }

  function serve(auto = false) {
    const b = world.addBall(table.ball.x, table.ball.y);
    // a ball save and a skill shot only for the ball the player launches
    g.saveArmed = !auto;
    g.skillLane = auto ? -1 : Math.floor(rng() * 3);
    g.skillOpen = false;
    // the machine fires a served ball itself once it sits on the plunger
    if (auto) { b.auto = true; b.autoAt = g.time + 0.45; }
    return b;
  }

  // ---------- input ----------

  g.flip = (side, down) => {
    if (g.mode !== 'play' || g.tilted) { world.setFlipper(side, false); return; }
    const was = world.flippers.find(f => f.side === side)?.held;
    world.setFlipper(side, down);
    if (down && !was) {
      sound('flipperUp', { pan: side > 0 ? -0.5 : 0.5 });
      // lane change: the lit top lanes and in/out lanes move with the flipper
      if (side > 0) { g.lanes.push(g.lanes.shift()); if (g.skillLane >= 0 && !g.skillOpen) g.skillLane = (g.skillLane + 2) % 3; }
      else { g.lanes.unshift(g.lanes.pop()); if (g.skillLane >= 0 && !g.skillOpen) g.skillLane = (g.skillLane + 1) % 3; }
    } else if (!down && was) sound('flipperDown', { pan: side > 0 ? -0.5 : 0.5 });
  };

  let pulling = false;
  g.pull = held => {
    if (g.mode !== 'play') held = false;
    if (held && !pulling) { pulling = true; world.setPull(true); }
    else if (!held && pulling) {
      pulling = false;
      world.setPull(false);
      const p = world.plunger.pull;
      if (!world.launch(p)) world.plunger.pull = 0;
      sound('plunger', null);
    }
  };
  g.pulling = () => pulling;

  g.nudge = () => {
    if (g.mode !== 'play' || g.tilted) return;
    world.nudge((rng() - 0.5) * 160, -190);
    g.tiltMeter += 1;
    sound('wall', { gain: 0.6 });
    if (g.tiltMeter > 3.2) {
      g.tilted = true;
      world.flippersOn = false;
      world.setFlipper(1, false); world.setFlipper(-1, false);
      g.ballSave = 0; g.autoQueue = 0;
      show('TILT', '', 4, 'big');
      sound('tilt');
      // a saved ball on its way back is lost too, and with none left on the
      // table there's no drain to end the ball
      if (!world.balls.length) endBall();
    } else if (g.tiltMeter > 2.1 && !g.tiltWarned) {
      g.tiltWarned = true;
      show('DANGER', 'CAREFUL', 1.2);
      sound('tiltWarn');
    }
  };

  g.ballWaiting = () => !!world.balls.find(b => !b.auto && world.restingOnPlunger(b)) && g.autoQueue === 0;

  // ---------- events ----------

  function crossed(e) {
    const b = e.ball;
    switch (e.tag) {
      case 'lane0': case 'lane1': case 'lane2': {
        const i = +e.tag[4];
        sound('rollover', { pan: pan(e.x) });
        add(1000); g.miles += 1;
        if (g.skillOpen && g.time < g.skillUntil) {
          g.skillOpen = false;
          if (i === g.skillLane) {
            add(25000);
            show('SKILL SHOT', fmt(25000), 2, 'big');
            sound('skillShot');
          }
          g.skillLane = -1;
        }
        if (!g.lanes[i]) {
          g.lanes[i] = 1;
          if (g.lanes.every(Boolean)) {
            g.mult = Math.min(6, g.mult + 1);
            add(10000);
            show('BONUS ' + g.mult + 'X', 'LANES COMPLETE', 1.8);
            blink('lanes', 1);
            after(1, () => { g.lanes = [0, 0, 0]; });
          }
        }
        break;
      }
      case 'inL': case 'inR': case 'outL': case 'outR': {
        if (e.vy < 0) break;      // only a ball rolling down the lane
        sound('rollover', { pan: pan(e.x) });
        const out = e.tag.startsWith('out');
        add(out ? 2000 : 500);
        g.miles += 1;
        if (!out) { g.comboUntil = g.time + 3; blink('combo', 3); }
        g.inout[e.tag] = 1;
        if (Object.values(g.inout).every(Boolean)) {
          after(0.8, () => { g.inout = { outL: 0, inL: 0, inR: 0, outR: 0 }; });
          if (g.kickback) { add(25000); show('25,000', 'LANES COMPLETE', 1.5); }
          else { g.kickback = true; show('KICKBACK', 'IS LIT', 1.6); }
          blink('inout', 0.8);
        }
        break;
      }
      case 'spinner': {
        if (e.dir > 0) b.orbitArm = g.time;
        const spins = Math.max(1, Math.min(18, Math.round(e.speed / 150)));
        add(100 * spins);
        g.spin = Math.min(60, g.spin + spins * 6);
        sound('spinner', { pan: -0.9 });
        break;
      }
      case 'orbitTop': {
        if (e.dir > 0 && b.orbitArm && g.time - b.orbitArm < 1.8) {
          b.orbitArm = 0;
          const combo = g.time < g.comboUntil ? 2 : 1;
          add(4000 * combo);
          g.orbits++; g.stats.orbits++; g.miles += 3;
          charge(20);
          show(combo > 1 ? 'COMBO ORBIT' : 'ORBIT', fmt(4000 * combo), 1.4);
          blink('orbit', 0.8);
          sound('orbit');
        }
        break;
      }
      case 'laneExit':
        if (e.dir > 0 && g.saveArmed) {
          g.saveArmed = false;
          b.launched = true;
          if (!g.multiball && !g.tilted) g.ballSave = Math.max(g.ballSave, 10);
          if (g.skillLane >= 0) { g.skillOpen = true; g.skillUntil = g.time + 4; }
        }
        break;
      case 'kickback':
        if (e.dir < 0 && g.kickback && b.x < 70 && !g.tilted) {
          g.kickback = false;
          b.vx = 25; b.vy = -2650;
          add(1000);
          show('KICKBACK', '', 1.2);
          blink('kickback', 0.8);
          sound('kickback');
        }
        break;
    }
  }

  function rampMade() {
    g.ramps++; g.stats.ramps++; g.miles += 5;
    if (g.multiball && g.jackpotLit) {
      g.jackpots++; g.stats.jackpots++;
      const v = 50000 * g.jackpots;
      add(v);
      show('JACKPOT', fmt(v), 2, 'big');
      sound('jackpot');
      if (g.jackpots >= 3 && !g.superLit) {
        g.superLit = true;
        after(2, () => { if (g.superLit) show('SUPER JACKPOT', 'IS LIT AT THE CHARGER', 2); });
      }
      return;
    }
    const combo = g.time < g.comboUntil ? 2 : 1;
    const v = Math.min(20000, 5000 + 1000 * (g.ramps - 1)) * combo;
    add(v);
    charge(25);
    show(combo > 1 ? 'COMBO RAMP' : 'RAMP', fmt(v), 1.4);
    blink('ramp', 0.8);
    sound('rampMade');
  }

  function ejectLater(b, sec) {
    after(sec, () => {
      if (!world.balls.includes(b)) return;
      world.eject(b, 420 + rng() * 60, -380 - rng() * 60);
      sound('saucerOut', { pan: pan(b.x) });
    });
  }

  function captured(b) {
    sound('saucerIn', { pan: pan(b.x) });
    add(2500);
    blink('saucer', 0.8);
    if (g.tilted) { ejectLater(b, 0.6); return; }
    if (g.superLit) {
      g.superLit = false; g.jackpots = 0;
      add(250000);
      show('SUPER JACKPOT', fmt(250000), 2.6, 'big');
      sound('superJackpot');
      ejectLater(b, 2.2);
    } else if (g.supercharge && !g.multiball) {
      g.supercharge = false; g.battery = 0;
      g.multiball = true; g.jackpotLit = true; g.jackpots = 0;
      g.stats.multiballs++;
      g.ballSave = 15;
      g.autoQueue = 2;
      g.nextAuto = g.time + 1.4;
      show('MULTIBALL', 'RAMP = JACKPOT', 2.6, 'big');
      sound('multiball');
      ejectLater(b, 2.4);
    } else if (g.extraLit) {
      g.extraLit = false; g.extra++;
      show('EXTRA BALL', '', 2.2, 'big');
      sound('extraBall');
      ejectLater(b, 1.6);
    } else {
      charge(15);
      show('CHARGER', fmt(2500), 1.1);
      ejectLater(b, 0.9);
    }
  }

  function dropped(e) {
    add(1000); g.miles += 1;
    sound('target', { pan: pan(e.x) });
    if (world.drops.every(d => !d.on)) {
      g.banks++; g.stats.banks++;
      const v = 10000 * g.banks;
      add(v);
      show('D-R-I-V-E', fmt(v), 1.6);
      charge(25);
      if (g.banks % 3 === 0 && !g.extraLit) { g.extraLit = true; after(1.7, () => { if (g.extraLit) show('EXTRA BALL', 'IS LIT', 1.6); }); }
      sound('targetBank');
      blink('drops', 1.2);
      after(1.2, () => { world.resetDrops(); sound('target', { gain: 0.5 }); });
    }
  }

  function drained(b) {
    // two balls can drain in the same tick: the ball ends once
    if (g.mode !== 'play') return;
    const left = world.balls.length;
    if (g.ballSave > 0 && !g.tilted) {
      show('BALL SAVED', '', 1.6);
      sound('ballSave');
      g.autoQueue++;
      if (g.nextAuto < g.time + 0.6) g.nextAuto = g.time + 0.6;
      return;
    }
    if (left + g.autoQueue > 0) {
      if (g.multiball && left + g.autoQueue <= 1) {
        g.multiball = false; g.jackpotLit = false; g.superLit = false;
        show('MULTIBALL OVER', '', 1.4);
      }
      return;
    }
    sound('drain');
    endBall();
  }

  function endBall() {
    g.mode = 'bonus';
    world.setFlipper(1, false); world.setFlipper(-1, false);
    g.multiball = false; g.jackpotLit = false; g.superLit = false;
    const bonus = g.tilted ? 0 : g.miles * 100 * g.mult;
    show('BONUS ' + fmt(g.miles * 100) + (g.mult > 1 ? ' X' + g.mult : ''), g.tilted ? 'TILTED' : '= ' + fmt(bonus), 2.6);
    after(1.4, () => { g.score += bonus; });
    after(2.8, () => {
      g.miles = 0; g.mult = 1; g.lanes = [0, 0, 0];
      g.tilted = false; g.tiltMeter = 0; g.tiltWarned = false; world.flippersOn = true;
      if (g.extra > 0) {
        g.extra--;
        show('SHOOT AGAIN', 'BALL ' + g.ball, 1.8, 'big');
      } else if (g.ball >= BALLS) {
        g.mode = 'over'; g.over = true;
        onBall(null);
        show('GAME OVER', fmt(g.score), 6, 'big');
        sound('gameOver');
        return;
      } else {
        g.ball++;
        show('BALL ' + g.ball, '', 1.4);
      }
      g.mode = 'play';
      serve();
      onBall(structuredClone(Object.fromEntries(CARRY.map(k => [k, g[k]]))));
    });
  }

  function handle(e) {
    switch (e.type) {
      case 'bumper': add(300); g.bumps++; if (g.bumps % 5 === 0) g.miles++; sound('bumper', { pan: pan(e.x) }); break;
      case 'sling': add(50); sound('sling', { pan: pan(e.x) }); break;
      case 'drop': dropped(e); break;
      case 'cross': crossed(e); break;
      case 'rail': sound('ramp'); break;
      case 'railEnd': rampMade(); break;
      case 'capture': captured(e.ball); break;
      case 'launch': sound('launch', { gain: 0.4 + 0.6 * e.power, pan: 0.9 }); break;
      case 'wall': sound('wall', { gain: Math.min(1, e.impact / 2200), pan: pan(e.x) }); break;
      case 'drain': case 'escaped': drained(e.ball); break;
    }
  }

  // ---------- tick ----------

  g.tick = () => {
    g.time += TICK;
    world.step(TICK);
    for (const e of world.takeEvents()) handle(e);
    if (g.timers.length) {
      const due = g.timers.filter(t => t.at <= g.time);
      g.timers = g.timers.filter(t => t.at > g.time);
      for (const t of due) t.fn();
    }
    // a launch too weak to leave the lane rolls back onto the plunger: the next
    // one gets the ball save and the skill shot
    const back = !g.saveArmed && world.balls.find(b => b.launched && world.restingOnPlunger(b));
    if (back) { back.launched = false; g.saveArmed = true; g.skillOpen = false; g.ballSave = 0; }
    // too late for the skill shot: its lane stops flashing
    if (g.skillOpen && g.time >= g.skillUntil) { g.skillOpen = false; g.skillLane = -1; }
    if (g.ballSave > 0 && !g.saveArmed) g.ballSave = Math.max(0, g.ballSave - TICK);
    if (g.tiltMeter > 0) g.tiltMeter = Math.max(0, g.tiltMeter - TICK * 0.55);
    if (g.tiltMeter < 1) g.tiltWarned = false;
    if (g.spin > 0) g.spin = Math.max(0, g.spin - TICK * 25);
    if (pulling) sound('plunger', world.plunger.pull);
    for (const b of world.balls) {
      if (b.auto && g.time >= b.autoAt && world.restingOnPlunger(b) && !pulling) {
        b.autoAt = g.time + 0.45;   // fired again if another ball knocks it back down the lane
        world.launch(0.78 + rng() * 0.08);
      }
    }
    // balls waiting to be fed into the shooter lane and fired
    if (g.autoQueue > 0 && g.time >= g.nextAuto && world.laneClear() && g.mode === 'play') {
      g.autoQueue--;
      serve(true);
      g.nextAuto = g.time + 1.3;
    }
  };

  // the game starts with a ball in the shooter lane
  serve();
  show('BALL ' + g.ball, 'PULL THE PLUNGER', 2.4);
  sound('gameStart');
  return g;
}
