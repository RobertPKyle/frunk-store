// Ticket Towns' data, in apps/tickettowns/data: how much of the money each US
// town raises itself comes from fines. The output is committed. Rerun and
// deploy when the Census Bureau posts another year, as the app has no other
// source.
//
//   npm run build:tickettowns            # downloads what isn't in tools/.tickettowns-build
//   npm run build:tickettowns -- fresh   # downloads everything again first
//
// The amounts are what governments told the Census Bureau's survey of state
// and local government finances (public domain). 2022 was a full census; the
// years since ask only some towns. Each town gets its newest year that it
// answered itself: an amount the Bureau had to estimate is left out. Places
// are the Bureau's Gazetteer points, and state shapes are from the npm package
// us-atlas.
//
//   towns.json   { years, typical, states: { OH: { counties: [name, ...], towns: [[
//                  name, county, lat, lon, people, year, fines, policing,
//                  property, sales, other taxes, utilities, charges, other], ...] } } }
//   states.json  TopoJSON, shaped like the county file counties.js unpacks
//
// Amounts are in thousands of dollars. policing is what the town spent on
// police and courts: 0 for nothing, -1 if the Bureau had to estimate it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { STATES, countyName } from '../apps/policetech/states.js';

const YEARS = [2022, 2023, 2024];
const LEAST = 10_000;        // fewer towns than this is a broken download
const GUESSED = 0.05;        // a town is left out if more of its revenue than this is the Bureau's estimate
const OVERSPENT = 1.5;       // or if it spent more than this many times everything it lists as revenue,
const BARE = 25;             // or raised less than this many dollars a resident besides fines,
const RELIANT = 0.1;         // or leans this much on fines but lists no spending on police or courts
const ANSWERED = 'RSA';      // reported, from another source, corrected by an analyst. Not I, imputed.

const work = fileURLToPath(new URL('.tickettowns-build/', import.meta.url));
const out = fileURLToPath(new URL('../apps/tickettowns/data/', import.meta.url));
if (process.argv.includes('fresh')) rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

async function download(file, url) {
  if (existsSync(work + file)) return;
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  writeFileSync(work + file, Buffer.from(await res.arrayBuffer()));
}
const FINANCES = 'https://www2.census.gov/programs-surveys/gov-finances/tables/';
const GAZETTEER = 'https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2022_Gazetteer/2022_Gaz_';
await Promise.all([
  ...YEARS.map(y => download(`${y}.zip`, `${FINANCES}${y}/${y}_Individual_Unit_File${y === 2022 ? '' : 's'}.zip`)),
  ...['place', 'cousubs'].map(kind => download(`${kind}.zip`, `${GAZETTEER}${kind}_national.zip`)),
  download('states-10m.json', 'https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/states-10m.json'),
]);
// -j: all of a zip's files in one folder, whatever its own folders are called
function unpacked(zip) {
  const dir = `${work}${zip}/`;
  if (!existsSync(dir)) execFileSync('unzip', ['-joq', `${work}${zip}.zip`, '-d', dir]);
  return pattern => {
    const name = readdirSync(dir).find(f => pattern.test(f));
    if (!name) throw new Error(`${zip}.zip has no ${pattern}`);
    return readFileSync(dir + name, 'latin1').split(/\r?\n/);
  };
}

// ---------- where towns are, and how their names are written ----------

const codeOf = new Map(STATES.map(([code, fips]) => [fips, code]));
const KIND = / (city and borough|metro(?:politan)? government|metro township|(?:unified|consolidated) government|urban county|charter township|municipality|corporation|city|town|village|borough|township|plantation|gore|grant)$/i;
// Governments the survey and the Gazetteer number differently, the short names
// of cities that merged with their county, and one whose name ends in City
const CODES = { 1303436: '1303440', 1517000: '1571550', 2148003: '2148006', 4752004: '4752006', 3011390: '3011397', 2540675: '2540710', 2501185: '2501260', 2573405: '2573440', 4251794: '4251696', 4259040: '4259032' };
const NAMES = { 1303440: 'Athens', 1304204: 'Augusta', 1349008: 'Macon', 1571550: 'Honolulu', 2146027: 'Lexington', 2148006: 'Louisville', 3209700: 'Carson City', 4752006: 'Nashville' };
const spots = { place: new Map(), cousubs: new Map() };
for (const [kind, map] of Object.entries(spots)) {
  const [head, ...lines] = unpacked(kind)(/\.txt$/);
  const at = Object.fromEntries(head.split('\t').map((name, i) => [name.trim(), i]));
  for (const line of lines) {
    const f = line.split('\t');
    if (f.length < 5) continue;
    const id = f[at.GEOID], full = Buffer.from(f[at.NAME], 'latin1').toString('utf8').replace(/ \(balance\)$/, '');
    const word = (full.match(KIND)?.[1] || '').toLowerCase();
    // Towns go by state and code here: a county subdivision's has its county in between
    map.set(id.slice(0, 2) + id.slice(-5), {
      name: NAMES[id.slice(0, 2) + id.slice(-5)] || full.replace(KIND, '').replace(word === 'city' ? / Town$/ : '', '').replace(/^.+ \((.+)\)$/, '$1'), word, lat: +(+f[at.INTPTLAT]).toFixed(3), lon: +(+f[at.INTPTLONG]).toFixed(3),
    });
  }
}

// ---------- the amounts ----------

// What a town raised itself: taxes (T), charges and utilities (A) and the rest
// (U), so not aid from the state or the federal government
const PARTS = ['property', 'sales', 'taxes', 'utilities', 'charges', 'other'];
function part(code) {
  if (code === 'T01') return 'property';
  if (code === 'T09' || /^T1/.test(code)) return 'sales';
  if (code[0] === 'T') return 'taxes';
  if (/^A9[1-4]$/.test(code)) return 'utilities';
  return code[0] === 'A' ? 'charges' : 'other';
}

const unsure = [];
const found = new Map();     // by government, from the newest year it answered
for (const year of YEARS) {
  const read = unpacked(String(year)), sums = new Map();
  for (const line of read(/^\d{4}FinEstDAT.*\.txt$/i)) {
    if (line[2] !== '2' && line[2] !== '3') continue;   // cities, villages and such, and townships
    const id = line.slice(0, 12), code = line.slice(12, 15), amount = +line.slice(15, 27), answered = ANSWERED.includes(line[31]);
    if (!/^[A-ETU]\d\d$/.test(code)) continue;
    let t = sums.get(id);
    if (!t) sums.set(id, t = { fines: 0, answered: false, own: 0, guessed: 0, aid: 0, spent: 0, policing: 0, ...Object.fromEntries(PARTS.map(p => [p, 0])) });
    if (/[BCD]/.test(code[0])) { t.aid += amount; continue; }
    if (code[0] === 'E') {
      t.spent += amount;
      if (code === 'E62' || code === 'E25') t.policing = answered && t.policing >= 0 ? t.policing + amount : amount ? -1 : t.policing;
      continue;
    }
    t.own += amount;
    if (!answered) t.guessed += amount;
    if (code === 'U30') { t.fines = amount; t.answered = answered; } else t[part(code)] += amount;
  }
  for (const line of read(/^Fin_PID.*\.txt$/i)) {
    const id = line.slice(0, 12), t = sums.get(id);
    if (!t || !t.answered || t.fines <= 0 || t.own < t.fines || t.guessed > GUESSED * t.own) continue;
    const label = line.slice(12, 76).trim(), people = +line.slice(116, 125) || 0;
    if (t.spent > OVERSPENT * (t.own + t.aid) || 1000 * (t.own - t.fines) < BARE * people || (t.fines >= RELIANT * t.own && !t.policing)) {
      if (t.fines >= RELIANT * t.own) unsure.push(`${label} ${id.slice(0, 2)} ${year}`);
      continue;
    }
    // Half the revenue gone since the last answer is more likely a half-filled form
    if (found.has(id) && t.own < found.get(id).own / 2) continue;
    found.set(id, { ...t, id, year, label, county: line.slice(76, 111).trim(), code: line.slice(111, 116), people });
  }
}

// ---------- names ----------

const lost = [], towns = [];
for (const t of found.values()) {
  const fips = t.id.slice(0, 2), state = codeOf.get(fips), key = CODES[fips + t.code] || fips + t.code;
  const order = t.id[2] === '3' ? ['cousubs', 'place'] : ['place', 'cousubs'];
  const spot = spots[order[0]].get(key) || spots[order[1]].get(key);
  if (!state || !spot) { lost.push(`${t.label} (${state || fips}, $${t.fines}k)`); continue; }
  towns.push({ ...t, ...spot, state, county: state === 'DC' || t.county === `${spot.name} City` ? '' : countyName(t.id.slice(0, 2) + t.id.slice(3, 6), t.county) });
}
const big = s => s.charAt(0).toUpperCase() + s.slice(1);
const sharing = new Map();
for (const t of towns) sharing.set(`${t.state}|${t.name}`, (sharing.get(`${t.state}|${t.name}`) || 0) + 1);
for (const t of towns) {
  // A township is called one. New York's towns and villages often share a name.
  if (/township/.test(t.word)) t.title = `${t.name} Township`;
  else t.title = sharing.get(`${t.state}|${t.name}`) > 1 && t.word ? `${t.name} ${big(t.word)}` : t.name;
}
if (towns.length < LEAST) throw new Error(`only ${towns.length} towns`);

// ---------- the files ----------

const share = t => t.fines / t.own;
const states = {};
for (const [code] of STATES) {
  const list = towns.filter(t => t.state === code).sort((a, b) => share(b) - share(a));
  if (!list.length) continue;
  const counties = [...new Set(list.map(t => t.county))].sort();
  states[code] = {
    counties,
    towns: list.map(t => [t.title, counties.indexOf(t.county), t.lat, t.lon, t.people, t.year, t.fines, t.policing, ...PARTS.map(p => t[p])]),
  };
}
const shares = towns.map(share).sort((a, b) => a - b);
const shapes = JSON.parse(readFileSync(work + 'states-10m.json', 'utf8'));
shapes.objects = { counties: shapes.objects.states };
delete shapes.bbox;

mkdirSync(out, { recursive: true });
let bytes = 0;
for (const [name, data] of Object.entries({ towns: { years: YEARS, typical: +shares[shares.length >> 1].toFixed(4), states }, states: shapes })) {
  const text = JSON.stringify(data);
  writeFileSync(`${out}${name}.json`, text);
  bytes += text.length;
}
const byYear = YEARS.map(y => `${towns.filter(t => t.year === y).length} from ${y}`).join(', ');
console.log(`${towns.length} towns (${byYear}), typical share ${(100 * shares[shares.length >> 1]).toFixed(2)}%, ${(bytes / 1e6).toFixed(1)} MB`);
if (lost.length) console.log(`${lost.length} left out, no place found: ${lost.slice(0, 40).join('; ')}`);
if (unsure.length) console.log(`${unsure.length} answers left out that lean on fines but look incomplete: ${unsure.join('; ')}`);
