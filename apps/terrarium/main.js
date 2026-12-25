import { createLoop, QUALITY } from './engine/loop.js';
import { createInput } from './engine/input.js';
import { autoResize } from './engine/canvas.js';
import { createStore } from './engine/save.js';
import { createIdle } from './engine/idle.js';
import { createSim } from './sim.js';
import { createRenderer } from './render.js';
import { createUI } from './ui.js';
import { catchUp, offlineDaysFor } from './offline.js';

var WORLD_HEIGHT = 1000;   // the tank is always this tall in sim units

var canvas = document.getElementById('tank');
var overlay = document.getElementById('overlay');

var store = createStore('tesla.terrarium', 3);
var saved = store.read();

// One seed, resolved once. Deriving it twice would mean the tank we simulate
// and the seed we persist disagree on every fresh start.
var seedValue = saved && typeof saved.seed === 'number'
  ? saved.seed
  : Math.floor(Math.random() * 1e9);
var sim = createSim(seedValue);

var renderer = createRenderer(canvas);
var fit = 1;
var viewW = 0, viewH = 0;

var idle = createIdle({
  delayMs: 20000,
  onEnterAmbient: function () {
    ui.setChrome(false);
    ui.hideAll();
  },
  onExitAmbient: function () {
    ui.setChrome(true);
  }
});

var ui = createUI(overlay, {
  onFeed: function () {
    idle.poke();
    var before = sim.state.food.length;
    // Scatter across the tank rather than at a point: this button is the
    // "I don't know where to touch" affordance.
    for (var i = 0; i < 4; i++) {
      sim.feed(sim.rng.range(80, sim.state.w - 80), sim.rng.range(80, sim.state.h * 0.7), 7);
    }
    // The tank holds only so much food, and so many darters. A press that added
    // none is not something that happened, so it is not written down.
    if (sim.state.food.length > before) sim.note('fed', 'You scattered food across the water.');
  },
  onDarter: function () {
    idle.poke();
    var before = sim.state.darters.length;
    sim.addDarter();
    if (sim.state.darters.length > before) sim.note('darter', 'A darter slipped into the tank.');
  },
  onJournal: function () {
    idle.poke();
    ui.showJournal(sim.state.journal, sim.state);
  }
});

// ---------------------------------------------------------------------------
// Layout: the world's aspect always matches the viewport, so a single uniform
// scale maps between screen and sim coordinates in both directions.
// ---------------------------------------------------------------------------

autoResize(canvas, function (w, h, dpr) {
  viewW = w; viewH = h;
  var worldW = Math.round(WORLD_HEIGHT * (w / h));
  sim.resize(worldW, WORLD_HEIGHT);
  fit = h / WORLD_HEIGHT;
  renderer.resize(w, h, dpr);
});

function toWorld(px, py) {
  var p = renderer.toScene(px, py);
  return { x: p.x / fit, y: p.y / fit };
}

// ---------------------------------------------------------------------------
// Load: replay the time we were gone before the first frame is ever drawn.
// ---------------------------------------------------------------------------

var awaySummary = null;

// Null when too little time passed to have changed anything.
function makeUp(hours) {
  var days = offlineDaysFor(hours);
  if (days <= 0.15) return null;
  var t0 = performance.now();
  var summary = catchUp(sim, days);
  var cost = Math.round(performance.now() - t0);
  if (window.console && window.console.info) {
    window.console.info('[terrarium] caught up ' + days.toFixed(1) +
                        ' tank days in ' + cost + 'ms');
  }
  return summary;
}

if (saved && saved.sim) {
  sim.deserialize(saved.sim);
  awaySummary = makeUp(store.elapsedHours(saved));
} else {
  sim.seed(26);
  sim.note('start', 'The tank was filled.');
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

createInput(canvas, {
  onDown: function () {
    idle.poke();
    ui.setChrome(true);
    ui.hideAway();
  },
  onMove: function (p) {
    idle.poke();
    // Only a real stroke makes a current; a resting finger shouldn't stir
    // the water.
    var speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
    if (speed < 1.5) return;
    var w = toWorld(p.x, p.y);
    sim.pushCurrent(w.x, w.y, p.vx / fit, p.vy / fit);
  },
  onTap: function (p) {
    idle.poke();
    var w = toWorld(p.x, p.y);
    var hit = sim.creatureAt(w.x, w.y, 34 / fit);
    if (hit) {
      // Tapping an animal asks about it; tapping water feeds it.
      ui.showInspect(hit);
    } else {
      ui.hideInspect();
      sim.feed(w.x, w.y, 14);
    }
  },
  onLongPress: function (p) {
    idle.poke();
    var w = toWorld(p.x, p.y);
    var hit = sim.creatureAt(w.x, w.y, 60 / fit);
    if (!hit) return false;
    ui.showInspect(hit);
  }
});

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------

var clock = 0;

var loop = createLoop({
  // Explicit because it is a choice, not a fallback: the tank simulates at 30Hz
  // and is drawn every frame with interpolation. budgetMs is deliberately not
  // set — the loop derives it from the display's measured period.
  hz: 30,
  step: function (dt) {
    clock += dt;
    sim.step(dt);
    idle.update(dt);
  },
  draw: function (alpha, quality) {
    renderer.draw(sim, {
      quality: quality,
      time: clock,
      dt: 1 / 30,
      ambient: idle.blend()
    });
    if (!idle.isAmbient()) ui.updateReadout(sim);
  },
  onQuality: function (q) {
    renderer.applyQuality(q);
    if (window.console && window.console.info) {
      window.console.info('[terrarium] quality tier -> ' + q);
    }
  }
});

renderer.applyQuality(QUALITY.FULL);
ui.setChrome(true);
loop.start();

// A tank is for leaving running, so the screen stays on. Loaded apart from the
// rest, so that a missing file can never stop the tank.
import('/_shared/awake.js').then(function (m) { m.keepAwake(true); })['catch'](function () {});

// Reading a card counts as being here: the journal shouldn't fade mid-scroll
overlay.addEventListener('pointerdown', function () { idle.poke(); }, true);
overlay.addEventListener('scroll', function () { idle.poke(); }, true);

function tellAway(summary) {
  ui.showAway(summary);
  var obs = summary.observations;
  for (var i = 0; i < obs.length; i++) sim.note('away', obs[i]);
}

if (awaySummary) tellAway(awaySummary);

// The page can also sit hidden for hours without being closed, the browser put
// away for a drive, say. It gets no frames, so the tank stands still, and the
// loop only picks up where it stopped. Those hours are made up on the way back,
// just as they are when the tank is opened again.
var hiddenAt = Date.now();
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
  var summary = makeUp(store.elapsedHours({ savedAt: hiddenAt }));
  if (!summary) return;
  idle.poke();   // the idle timer ran out hours ago, and would take the card away at once
  ui.hideAll();  // a journal left open would cover half of it
  tellAway(summary);
});

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

store.autosave(function () {
  return { seed: seedValue, sim: sim.serialize() };
}, 10000);

// Exposed for the headless test harness; harmless in the car.
window.__terrarium = {
  sim: sim, loop: loop, store: store, idle: idle,
  awaySummary: awaySummary
};
