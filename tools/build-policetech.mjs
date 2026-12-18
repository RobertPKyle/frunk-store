// Police Tech Near You's data, in apps/policetech/data: which police agencies
// are on record as using which surveillance technology. The output is
// committed. Rerun and deploy now and then, as the app has no other source.
//
//   npm run build:policetech            # downloads what isn't in tools/.policetech-build
//   npm run build:policetech -- fresh   # downloads the records again first
//
// The records are the Atlas of Surveillance's, by the Electronic Frontier
// Foundation and the University of Nevada, Reno (CC BY). They name a city, not
// a spot, so each agency goes at its city's center (GeoNames, CC BY). County
// shapes are the US Census Bureau's, from the npm package us-atlas.
//
//   index.json     { at, records, places: [[name, state, lat, lon], ...],
//                    agencies: [[name, place, level, county, kinds], ...] }
//   CA.json        { agency number: [[kind, vendor, text, [[source, year, link], ...]], ...] }
//   counties.json  TopoJSON, county names and shapes
//
// level is 0 for a city's, campus's or other local agency, 1 for a county's,
// 2 for a state's. kinds has one bit for each kind of technology, in KINDS'
// order, which is also the app's (apps/policetech/kinds.js).
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { countyAt, unpackCounties } from '../apps/policetech/counties.js';
import { STATES } from '../apps/policetech/states.js';

const KINDS = ['Body-worn Cameras', 'Drones', 'Camera Registry', 'Video Analytics', 'Automated License Plate Readers', 'Face Recognition',
  'Cell-site Simulator', 'Gunshot Detection', 'Real-Time Crime Center', 'Third-party Investigative Platforms', 'Software-Directed Policing', 'Fusion Center'];
const LEAST = 12_000;        // fewer records than this is a broken download
const STATE_FIXES = { NB: 'NE', PS: 'MO' };   // typos in the records: Kearney and Lincoln, Nebraska; Des Peres, Missouri

const work = fileURLToPath(new URL('.policetech-build/', import.meta.url));
const out = fileURLToPath(new URL('../apps/policetech/data/', import.meta.url));
mkdirSync(work, { recursive: true });

async function download(file, url, fresh = false) {
  if (!fresh && existsSync(work + file)) return;
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  writeFileSync(work + file, Buffer.from(await res.arrayBuffer()));
}
const fresh = process.argv.includes('fresh');
await Promise.all([
  download('atlas.csv', 'https://atlasofsurveillance.org/download.csv', fresh),
  download('methodology.html', 'https://atlasofsurveillance.org/methodology', fresh),
  download('US.zip', 'https://download.geonames.org/export/dump/US.zip'),
  download('counties-10m.json', 'https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/counties-10m.json'),
]);
if (!existsSync(work + 'US.txt')) execFileSync('unzip', ['-oq', 'US.zip', 'US.txt'], { cwd: work });

// ---------- the records ----------

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const head = rows.shift();
  return rows.filter(r => r.length === head.length).map(r => Object.fromEntries(r.map((v, i) => [head[i], clean(v)])));
}
// Curly quotes and invisible marks keep the same agency from matching itself
const clean = s => s.replace(/[\u200b-\u200f\u2028-\u202e\ufeff]/g, '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();

const records = parseCsv(readFileSync(work + 'atlas.csv', 'utf8').replace(/^\ufeff/, ''));
if (records.length < LEAST) throw new Error(`only ${records.length} records`);
const strange = new Set(records.map(r => r.Technology).filter(t => !KINDS.includes(t)));
if (strange.size) throw new Error(`the Atlas has kinds this tool doesn't know: ${[...strange].join(', ')}`);
const updated = readFileSync(work + 'methodology.html', 'utf8').match(/last updated on\s+(\w+ \d+, \d{4})/i);
if (!updated) throw new Error('no date on the methodology page');
const at = new Date(`${updated[1]} UTC`).toISOString().slice(0, 10);

// ---------- counties and towns ----------

const atlas = JSON.parse(readFileSync(work + 'counties-10m.json', 'utf8'));
const fipsOf = new Map(STATES.map(([code, fips]) => [code, fips]));
const known = new Set(fipsOf.values());
atlas.objects = { counties: { ...atlas.objects.counties, geometries: atlas.objects.counties.geometries.filter(g => known.has(g.id.slice(0, 2))) } };
delete atlas.bbox;
const counties = unpackCounties(atlas);

const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\bsaint\b/g, 'st').replace(/\bsainte\b/g, 'ste').replace(/\bmount\b/g, 'mt').replace(/\bfort\b/g, 'ft').replace(/[^a-z0-9]/g, '');
const countyKey = s => plain(s.split(/[,/]/)[0].replace(/\s+(c[oun]+t?h?[nt]*y|pari?r?si?h|borough|municipality|census area|island)\W*$/i, ''));
const countyByName = new Map();
for (const c of counties) {
  const key = `${c.id.slice(0, 2)}|${plain(c.name)}`;
  // Virginia has a Richmond County and a city of Richmond: the county goes by its name here
  if (!countyByName.has(key) || +countyByName.get(key).id.slice(2) >= 510) countyByName.set(key, c);
}
// Cities that belong to no county, as in Virginia
const freeCities = new Map(counties.filter(c => +c.id.slice(2) >= 510 && ['24', '29', '32', '51'].includes(c.id.slice(0, 2))).map(c => [`${c.id.slice(0, 2)}|${plain(c.name)}`, c]));
const middle = c => {
  const ring = c.polygons.map(p => p[0]).reduce((a, b) => (b.length > a.length ? b : a));
  return { lat: ring.reduce((s, p) => s + p[1], 0) / ring.length, lon: ring.reduce((s, p) => s + p[0], 0) / ring.length };
};

// Town names as the records spell them
const townKey = s => plain(s.replace(/,\s*[A-Z]{2}$/, '').replace(/,\s*D\.C\.$/, '').split(/[,;/]/)[0].replace(/^(town|city|village|borough|township|charter township)( and \w+)? of /i, '').replace(/ (charter township|township|twp\.?|town|borough|village|city)$/i, ''));
const wantedTowns = new Set(records.map(r => `${STATE_FIXES[r.State] || r.State}|${townKey(r.City)}`));
const towns = new Map();
for await (const line of createInterface({ input: createReadStream(work + 'US.txt') })) {
  const f = line.split('\t');
  if (f[6] !== 'P' && !(f[6] === 'A' && /^ADM[345]$/.test(f[7]))) continue;
  if (/^PPL[HQW]$/.test(f[7])) continue;   // gone
  const key = `${f[10]}|${townKey(f[1])}`;
  if (!wantedTowns.has(key)) continue;
  if (!towns.has(key)) towns.set(key, []);
  // A town proper comes before a township of that name, and that before a part of a town
  towns.get(key).push({ lat: +f[4], lon: +f[5], people: +f[14], rank: f[6] === 'P' && f[7] !== 'PPLX' ? 0 : f[6] === 'A' ? 1 : 2 });
}

const km = (a, b) => Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.3 * Math.cos(a.lat * Math.PI / 180));
const REACH = 70;            // km from the middle of the county the record names
const BIG = 20_000;          // people. A record that has Houston in Houston County means the city.
const misses = [];
function locate(state, city, county) {
  const found = towns.get(`${state}|${townKey(city)}`) || [];
  const order = (a, b) => a.rank - b.rank || b.people - a.people;
  let best = null;
  if (county) {
    const here = found.filter(t => countyAt([county], t.lat, t.lon)).sort(order);
    const mid = middle(county), wide = Math.max(REACH, km({ lat: county.box[1], lon: county.box[0] }, { lat: county.box[3], lon: county.box[2] }) / 2);
    best = here[0] || found.filter(t => km(mid, t) < wide).sort((a, b) => a.rank - b.rank || km(mid, a) - km(mid, b))[0];
    best ||= found.filter(t => t.rank === 0 && t.people >= BIG).sort(order)[0];
    if (!best) { misses.push(`${city}, ${state} (${county.name})`); best = mid; }
  } else {
    best = [...found].sort(order)[0];
  }
  return best && { lat: +best.lat.toFixed(4), lon: +best.lon.toFixed(4) };
}

// The county the record names, unless its town turned out to be well outside
function countyOf(county, spot) {
  const there = countyAt(counties, spot.lat, spot.lon);
  return county && (!there || countyAt([county], spot.lat, spot.lon) || km(middle(county), spot) < REACH) ? county : there;
}

// ---------- agencies ----------

const yearOf = date => {
  const years = date.match(/(?:19|20)\d\d(?!\d)/g);
  if (years) return +years.at(-1);
  const short = date.match(/\/(\d\d)$/);
  return short ? 2000 + +short[1] : 0;
};
const levelOf = r => (/^(statewide|state|territory)$/i.test(r['Type of Juris']) ? 2 : /^(county|parish)$/i.test(r['Type of Juris']) ? 1 : 0);

const places = new Map(), byName = new Map(), lost = [];
for (const r of records) {
  const state = STATE_FIXES[r.State] || r.State, fips = fipsOf.get(state);
  if (!fips) { lost.push(`${r.State}: ${r.Agency}`); continue; }
  const level = levelOf(r);
  // A few records have the county where the city goes
  let county = countyByName.get(`${fips}|${countyKey(r.County || (/ (county|parish)$/i.test(r.City) ? r.City : ''))}`);
  if (level === 0) county = freeCities.get(`${fips}|${townKey(r.City)}`) || county;
  // GeoNames keeps the territories' towns elsewhere, so theirs go by county
  if (!county && +fips > 56) county = countyByName.get(`${fips}|${countyKey(r.City)}`) || counties.find(c => c.id.startsWith(fips));
  const city = r.City.replace(/,\s*(?:[A-Z]{2})?$/, '');
  const placeKey = `${state}|${townKey(city)}|${county?.id || ''}`;
  let place = places.get(placeKey);
  if (!place) {
    const spot = locate(state, city, county);
    if (!spot) { lost.push(`${state}: ${r.Agency} (${city || 'no city'})`); continue; }
    places.set(placeKey, place = { name: city || county.name, state, ...spot, county: countyOf(county, spot) });
  }
  county = place.county;
  // One agency can be entered under two towns of its county, or once with its
  // county and once without. Towns that share a name are told apart by distance.
  const name = `${state}|${plain(r.Agency)}`, same = byName.get(name) || byName.set(name, []).get(name);
  let agency = same.find(a => level === 2 && a.levels.includes(2) || a.place.county?.id === county?.id ||
    townKey(a.place.name) === townKey(place.name) && km(a.place, place) < 15);
  if (!agency) same.push(agency = { name: r.Agency, place, levels: [], state, entries: [] });
  agency.levels.push(level);
  const kind = KINDS.indexOf(r.Technology);
  if (agency.entries.some(e => e.kind === kind && e.text === r.Summary)) continue;   // entered twice
  const sources = [1, 2, 3].map(n => [r[`Link ${n} Source`], yearOf(r[`Link ${n} Date`]), r[`Link ${n}`]])
    .filter(([name, , link]) => name || link)
    .map(([name, year, link]) => [name || new URL(/^https?:/.test(link) ? link : 'https://source').hostname.replace(/^www\./, ''), year, /^https?:\/\//.test(link) ? link : '']);
  agency.entries.push({ kind, vendor: r.Vendor, text: r.Summary, sources });
}

// ---------- the files ----------

// The level most of an agency's records give. A police department named after
// its town is the town's, even where a record says county.
function settle({ name, place, levels }) {
  const count = n => levels.filter(l => l === n).length;
  const level = [0, 1, 2].reduce((a, b) => (count(b) > count(a) ? b : a));
  const countyWide = /\b(county|parish|sheriff)/i.test(name);
  if (level === 0 && count(1) === count(0) && countyWide) return 1;
  return level === 1 && !countyWide && plain(name).startsWith(townKey(place.name)) ? 0 : level;
}

const list = [...byName.values()].flat().sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name) || a.place.name.localeCompare(b.place.name));
const used = [...new Set(list.map(a => a.place))];
const number = new Map(used.map((p, i) => [p, i]));
const details = new Map();
list.forEach((a, i) => {
  if (!details.has(a.state)) details.set(a.state, {});
  details.get(a.state)[i] = a.entries.sort((x, y) => x.kind - y.kind).map(e => [e.kind, e.vendor, e.text, e.sources]);
});
const files = {
  index: {
    at, records: records.length - lost.length,
    places: used.map(p => [p.name, p.state, p.lat, p.lon]),
    agencies: list.map(a => [a.name, number.get(a.place), settle(a), a.place.county?.id || '', a.entries.reduce((bits, e) => bits | 1 << e.kind, 0)]),
  },
  counties: atlas,
  ...Object.fromEntries(details),
};
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let bytes = 0;
for (const [name, data] of Object.entries(files)) {
  const text = JSON.stringify(data);
  writeFileSync(`${out}${name}.json`, text);
  bytes += text.length;
}
console.log(`${records.length} records as of ${at}, ${list.length} agencies in ${used.length} places, ${(bytes / 1e6).toFixed(1)} MB`);
if (misses.length) console.log(`${misses.length} places put at the middle of their county: ${misses.slice(0, 60).join('; ')}`);
if (lost.length) console.log(`${lost.length} records left out: ${lost.join('; ')}`);
