// Plays many Wagon Trail 1848 journeys with a plain sensible player, to check
// the balance: how many arrive, how long it takes, how many die on the way.
// Then checks a few rules, and fails if one is broken.
//
//   node tools/test-wagon.mjs            # 2000 games for each job and month
//   GAMES=200 node tools/test-wagon.mjs
import * as G from '../apps/wagon/game.js';

const GAMES = +process.env.GAMES || 2000;
const NAMES = ['Ada', 'Ben', 'Cora', 'Dan', 'Eve'];

function shop(s, wantFood) {
  const cart = {};
  const price = k => G.storePrice(s, k) / (G.ITEMS[k].per || 1);
  const get = (k, n) => {
    n = Math.max(0, Math.min(n, G.ITEMS[k].max - s[k]));
    const cost = price(k) * n;
    if (cost > s.money) n = Math.floor(s.money / price(k));
    if (n > 0 && G.buy(s, { [k]: n })) cart[k] = n;
  };
  const poor = s.money < 700;
  if (s.oxen < 6) get('oxen', 6 - s.oxen);
  if (poor && s.ammo < 200) get('ammo', Math.ceil((200 - s.ammo) / 20) * 20);
  get('food', Math.ceil(((poor ? wantFood * 0.6 : wantFood) - s.food) / 50) * 50);
  get('clothes', (poor ? 1 : 2) * G.alive(s).length - s.clothes);
  for (const k of G.PARTS) if (!s[k]) get(k, 1);
  if (s.medicine < 2) get('medicine', 2 - s.medicine);
  if (s.ammo < 200) get('ammo', Math.ceil((200 - s.ammo) / 20) * 20);
  return cart;
}

function play(job, month, seed) {
  const s = G.newGame({ job, names: NAMES, month, seed });
  shop(s, 1000);
  s.phase = 'trail';
  s.rations = s.money < 100 ? 2 : 1;
  let guard = 0, brokenDays = 0;
  while (s.phase !== 'end' && guard++ < 600) {
    if (s.phase === 'river') {
      const opts = G.riverOptions(s).filter(o => !o.off);
      const has = h => opts.find(o => o.how === h);
      const how = s.river.depth <= 2.5 ? 'ford' : has('ferry') ? 'ferry' : has('guide') ? 'guide' : s.river.depth > 3.2 ? 'float' : 'ford';
      G.cross(s, how);
      continue;
    }
    if (s.phase === 'raft') {
      // a careful reader picks the clean way most of the time
      const safe = G.RAPIDS[s.rapids.now].ways.indexOf('safe');
      G.runRapid(s, Math.random() < 0.75 ? safe : Math.floor(Math.random() * 3));
      continue;
    }
    if (!s.leg) {
      if (G.STOPS[s.at].store) shop(s, 700);
      const opts = G.choicesAt(s);
      if (opts.length > 1) {
        const via = s.at === 'dalles' ? (s.money >= G.barlowToll(s) ? 'barlow' : 'raft') : opts[Math.floor(Math.random() * 2)].via;
        G.depart(s, via);
      } else G.depart(s);
      continue;
    }
    const people = G.alive(s);
    if (G.partyHealth(s) < 35 && !s.broken) { G.advance(s, 'rest'); continue; }
    if (s.food < people.length * 3 * 12 && s.ammo >= 20) {
      const shot = Math.random() * 300 * G.gameAbout(s);
      G.afterHunt(s, shot, 15);
      continue;
    }
    if ((s.broken && ++brokenDays > 4) || G.pull(s) < 1) {
      const o = G.tradeOffer(s);
      if (o && (o.give === s.broken || o.give === 'oxen')) G.acceptTrade(s, o);
      G.advance(s, 'camp');
      if (!s.broken) brokenDays = 0;
      continue;
    }
    G.advance(s, 'travel');
  }
  return s;
}

const months = [2, 3, 4, 5, 6];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul'];
console.log('job        month  arrived  days  deaths  score');
for (const job of Object.keys(G.JOBS)) {
  for (const month of months) {
    var causes = {};
    let won = 0, days = 0, deaths = 0, score = 0;
    for (let i = 0; i < GAMES; i++) {
      const s = play(job, month, i * 7919 + month);
      if (s.ended === 'won') { won++; days += G.daysOut(s); score += G.score(s).total; }
      deaths += s.deaths.length;
      for (const d of s.deaths) causes[d.cause] = (causes[d.cause] || 0) + 1;
    }
    console.log(`${job.padEnd(10)} ${MONTH[month].padEnd(6)} ${(won / GAMES * 100).toFixed(0).padStart(5)}%  ${(days / Math.max(1, won)).toFixed(0).padStart(4)}  ${(deaths / GAMES).toFixed(2).padStart(6)}  ${(score / Math.max(1, won)).toFixed(0).padStart(5)}  ${Object.entries(causes).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => `${c} ${(n / GAMES).toFixed(2)}`).join(', ')}`);
  }
}

// ---------- the rules ----------

let failed = 0;
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failed++; };
const party = (at, more, seed = 1) => Object.assign(G.newGame({ job: 'farmer', names: NAMES, month: 3, seed }),
  { at, phase: 'trail', oxen: 6, food: 600, clothes: 10, ammo: 100, money: 200, medicine: 2 }, more);
const max = k => G.ITEMS[k].max;
console.log();

// what a wagon holds: a store sells up to a limit, but trades and finds can go past it
{
  const s = party('kearny', { wheel: max('wheel') });
  G.acceptTrade(s, { give: 'wheel', giveN: 1, want: 'food', wantN: 100 });
  check(s.wheel === max('wheel') + 1 && s.food === 500, 'a trade at the limit gives what was paid for');
  const b = party('laramie', { tongue: max('tongue') + 1 });
  G.buy(b, { tongue: 0, food: 50 });
  check(b.tongue === max('tongue') + 1 && b.food === 650, 'shopping leaves what was found on the trail');
  for (const food of [max('food') - 50, max('food') + 80]) {
    const h = party('kearny', { food }), twin = structuredClone(h);
    const limit = G.carryLimit(h), { carried } = G.afterHunt(h, 400, 0);
    G.advance(twin, 'camp');   // the same day without the meat
    check(carried === limit && carried === Math.max(0, max('food') - food) && h.food === twin.food + carried, `with ${food} lb in the wagon, a hunt brings ${carried} lb and keeps it`);
  }
}

// days on the trail: thieves, storms and the miles made
{
  let thefts = 0, twice = 0, sheltered = 0, late = 0, off = 0;
  for (let seed = 0; seed < 4000; seed++) {
    const spare = seed % 2, s = party('kearny', { wheel: spare, axle: spare, tongue: spare }, seed);
    G.depart(s);
    const start = s.miles;
    let hail = 0;
    for (let d = 1; d < 40 && s.leg; d++) {
      for (const { text } of G.advance(s, d % 5 ? 'travel' : 'rest').notes) {
        if (/thief/i.test(text)) {
          const things = text.match(/food|clothing|bullet|medicine|wheel|axle|tongue/g) || [];
          thefts++;
          if (new Set(things).size < things.length) twice++;
        }
        if (/hailstorm/.test(text)) hail = d;
        if (/shelter from the storm/.test(text)) { sheltered++; if (hail !== d - 1) late++; }
      }
      if (s.leg && Math.abs(s.miles - start - s.leg.done) > 1e-6) off++;
    }
  }
  check(thefts && !twice, `a thief's list names each thing once (${thefts} thefts)`);
  check(sheltered && !late, `a storm costs the day after it and no later one (${sheltered} storms)`);
  check(!off, 'the miles traveled are the miles made');
}

check(G.routeMiles({ took: { dalles: 'raft' } }) === G.routeMiles({ took: { dalles: 'barlow' } }), 'the way down the Columbia has its miles');
check(G.score(party('valley', { food: 5, ammo: 1, money: 0.5 })).lines.every(([, points]) => points > 0), 'the score lists nothing worth 0');

console.log(failed ? `\n${failed} check(s) failed` : '\nall rule checks passed');
process.exit(failed ? 1 : 0);
