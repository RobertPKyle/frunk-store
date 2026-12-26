// Makes apps/_shared/placenames/: the world's towns, parks, lakes, mountains
// and islands by the first two letters of their names, for the search in the
// place picker (apps/_shared/placesearch.js).
//
//   npm run build:placenames
//
// From GeoNames (https://www.geonames.org, CC BY 4.0), a download of about
// 630 MB that stays in tools/.placenames-build; delete that folder for newer
// lists. The output is committed; run it again only to update it.

import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { fileOf, words } from '../apps/_shared/placesearch.js';

const work = fileURLToPath(new URL('.placenames-build/', import.meta.url));
const out = fileURLToPath(new URL('../apps/_shared/placenames/', import.meta.url));
mkdirSync(work, { recursive: true });
await Promise.all(['allCountries.zip', 'alternateNamesV2.zip', 'admin1CodesASCII.txt', 'countryInfo.txt'].map(async file => {
  if (existsSync(work + file)) return;
  const res = await fetch(`https://download.geonames.org/export/dump/${file}`);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(`${work}${file}.part`));
  renameSync(`${work}${file}.part`, work + file);
}));

const table = file => readFileSync(work + file, 'utf8').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t'));
const states = new Map(table('admin1CodesASCII.txt').map(([code, name]) => [code, name]));
const countries = new Map(table('countryInfo.txt').map(r => [r[0], { name: r[4], languages: r[15].split(',').map(l => l.split('-')[0]) }]));

// Calls each(columns) for every line of a list, read straight from its zip
async function scan(name, each) {
  const unzip = spawn('unzip', ['-p', `${work}${name}.zip`, `${name}.txt`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise((resolve, reject) => unzip.on('close', code => (code ? reject(new Error(`unzip ${name}: ${code}`)) : resolve())));
  for await (const line of createInterface({ input: unzip.stdout, crlfDelay: Infinity })) each(line.split('\t'));
  await done;
}

// ---------- which places ----------

// What has an article in the English Wikipedia is known well enough to look for: id -> its title
const known = new Map();
await scan('alternateNamesV2', ([, id, language, name]) => {
  if (language !== 'link' || !name.includes('//en.wikipedia.org/wiki/')) return;
  let title = name.slice(name.indexOf('/wiki/') + 6);
  try { title = decodeURIComponent(title); } catch {}
  known.set(id, title.replaceAll('_', ' ').replace(/ *\([^)]*\)$/, ''));
});

// Parts of a town, and gone and historical places, aren't there
const NOT_TOWNS = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH']);
const PARKS = new Set(['PRK', 'RES', 'RESN', 'RESW', 'RESF', 'FRST']);
const NATURE = new Set(['LK', 'LKS', 'RSV', 'BAY', 'FLLS', 'GYSR', 'SPNG', 'MT', 'MTS', 'PK', 'VLC', 'HLL', 'ISL', 'ISLS', 'ATOL', 'PEN', 'CAPE', 'VAL', 'CNYN',
  'GRGE', 'DSRT', 'BCH', 'PASS', 'MESA', 'CRTR', 'ARCH', 'DUNE', 'OAS', 'FJD', 'RGN', 'RK']);
// Small towns count more where people drive for days between them
const EVERY_TOWN = new Set(['US', 'CA']);
const NATIONAL = /\bnational (park|monument|seashore|lakeshore|recreation)|nationalpark|nasjonalpark|nationaal park|parc national|parque nacional|parco nazionale/i;
const STATE = /\b(state|provincial|territorial|tribal) (natural |historic |scenic |marine |recreation )?(park|beach|recreation|reserve|area)/i;

const places = new Map();
await scan('allCountries', r => {
  const [id, name, , , lat, lon, group, kind, country] = r;
  const people = +r[14] || 0, everyTown = EVERY_TOWN.has(country);
  let type;
  if (group === 'P') {
    if (NOT_TOWNS.has(kind) || (people < 500 && !(everyTown && (people || known.has(id))))) return;
    type = 'town';
  } else if (PARKS.has(kind)) {
    type = NATIONAL.test(name) ? 'national park' : 'park';
    if (!known.has(id) && !(everyTown && (type === 'national park' || STATE.test(name)))) return;
  } else if (NATURE.has(kind) && known.has(id) && country !== 'AQ') {   // Antarctica's thousands are out of a car's reach
    type = 'nature';
  } else return;
  places.set(id, { title: known.get(id), name: name.replace(/ *\([^)]*\)$/, '').replace(/ National Park of Canada$/, ' National Park'), type, people, country, lat: Math.round(lat * 100), lon: Math.round(lon * 100),
    zone: r[17] === 'Asia/Urumqi' ? 'Asia/Shanghai' : r[17],   // all of China keeps Beijing's time
    area: `${states.get(`${country}.${r[10]}`) ?? ''}|${countries.get(country)?.name ?? ''}`, names: [], tongues: new Set() });
});

// ---------- their other names ----------

// A place goes by its names in English and in the languages spoken there, and a
// big city also by those in the hub's languages and a few more
const FOREIGN = new Set(['de', 'fr', 'es', 'nl', 'no', 'nb', 'zh', 'it', 'pt', 'sv', 'da', 'fi', 'ja', 'ko', 'pl', 'tr']);
const ENGLISH = new Set(['US', 'CA', 'GB', 'IE', 'AU', 'NZ']);
await scan('alternateNamesV2', ([, id, tag, name, preferred, , slang, historic]) => {
  const place = places.get(id);
  if (!place || !tag || historic === '1') return;
  const language = tag.split('-')[0];
  if (language === 'abbr' ? place.people < 500_000 : language.length > 3 || slang === '1') return;   // NYC counts; links, post codes and nicknames don't
  place.tongues.add(language);
  const local = countries.get(place.country)?.languages.includes(language) && (place.people >= 5000 || place.type !== 'town');
  if (language === 'en' || language === 'abbr' || local || (FOREIGN.has(language) && place.people >= 100_000)) place.names.push({ language, name, preferred: preferred === '1' });
});

const same = (a, b) => a !== undefined && b !== undefined && words(a).join('') === words(b).join('');
for (const [id, place] of places) {
  // What comes first in a search: a town by its people, in hundreds, and the rest by how many languages name it
  const n = place.tongues.size;
  if (place.type === 'nature' && n < 2 && !EVERY_TOWN.has(place.country)) { places.delete(id); continue; }
  place.weight = { town: Math.max(Math.round(place.people / 100), Math.min(n, 20)), 'national park': 200 + n * 40, park: 10 + n * 5, nature: n > 3 ? n * 10 : n }[place.type];
  // The English name is the one shown, as the picker is in English
  if (ENGLISH.has(place.country)) continue;
  const english = place.names.filter(n => n.language === 'en');
  const best = english.find(n => n.preferred) ?? english.find(n => n.name === place.name) ?? english.find(n => same(n.name, place.title)) ?? english[0];
  if (!best || best.name === place.name) continue;
  place.names.push({ language: '', name: place.name });
  place.name = best.name;
}

// ---------- the files ----------

// Words that say nothing about which place it is
const COMMON = new Set(('national state provincial park parks city town county district area region site field village township heights grove the and of de del della des du la le les los las el ' +
  'san santa santo saint sainte sankt jose maria juan pedro antonio cruz am an der die das den im in on upon sur sous en aux bei auf ob north south east west new old upper lower great grande little big head ' +
  'mount mountain mountains peak peaks hill hills range ridge butte knob rock rocks lake lakes river creek pond reservoir dam bay cove beach island islands isle cay key point cape peninsula valley hollow canyon ' +
  'pass falls spring springs forest wildlife refuge natural nature marine conservation recreation reserve preserve monument memorial historic historical wilderness nationalpark parc parque parco nacional shan see').split(' '));
const PARK_WORDS = / (national|state|provincial) (historical |historic |natural |marine |recreation )?(park|monument|forest|recreation area|seashore|lakeshore|beach|reserve|preserve)( and preserve)?$/i;
const files = new Map();
for (let a = 97; a < 123; a++) for (let b = 97; b < 123; b++) files.set(String.fromCharCode(a, b), new Map());   // all there, so a search never asks for one that isn't
let entries = 0;
function put(key, place, isName) {
  if (key.length < 2) return;
  const file = files.get(fileOf(key)) ?? files.set(fileOf(key), new Map()).get(fileOf(key));
  // one of each: namesakes in the same state would look the same in the picker
  const id = `${key}|${place.name}|${place.area}`;
  if ((file.get(id)?.place.weight ?? -1) >= place.weight) return;
  if (!file.has(id)) entries++;
  file.set(id, { key: isName ? undefined : key, place });
}
for (const place of places.values()) {
  const own = words(place.name), keys = new Set([own.join('')]);
  put(own.join(''), place, true);
  // "zion" is Zion National Park's name as much as Zion's, Illinois
  if (place.type.endsWith('park')) keys.add(words(place.name.replace(PARK_WORDS, '')).join(''));
  // Las Vegas is under Vegas too
  if (place.people >= 5000 || place.type !== 'town') {
    own.forEach((w, i) => { if (i && w.length > 2 && !COMMON.has(w)) keys.add(own.slice(i).join('')); });
  }
  for (const { name } of place.names) keys.add(words(name).join(''));
  for (const key of [...keys].slice(1)) put(key, place, false);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let total = 0;
const sizes = [], zonesSeen = new Set();
for (const [file, list] of files) {
  const areas = new Map(), zones = new Map();
  const number = (map, value) => map.get(value) ?? map.set(value, map.size).get(value);
  const rows = [...list.values()].sort((a, b) => b.place.weight - a.place.weight || (a.place.name < b.place.name ? -1 : 1)).map(({ key, place: p }) => {
    if (p.zone) zonesSeen.add(p.zone);
    // a sea or a mountain on a border may have no time zone
    return [p.name, p.lat, p.lon, p.weight, number(areas, p.area), p.zone ? number(zones, p.zone) : -1, ...(key === undefined ? [] : [key])];
  });
  const text = JSON.stringify({ areas: [...areas.keys()], zones: [...zones.keys()], places: rows });
  writeFileSync(`${out}${file}.json`, text);
  total += Buffer.byteLength(text);
  sizes.push([file, Buffer.byteLength(text), rows.length]);
}
for (const timeZone of zonesSeen) new Intl.DateTimeFormat('en', { timeZone });   // throws on one browsers wouldn't know
writeFileSync(`${out}NOTICE`, `Towns, parks, lakes, mountains and islands of the world from GeoNames
(https://www.geonames.org), licensed under Creative Commons Attribution 4.0
(https://creativecommons.org/licenses/by/4.0/). Changed: a selection of the
places, rounded to 0.01 degrees, with some of their names in other languages,
split into files by the first two letters by tools/build-placenames.mjs.
`);
sizes.sort((a, b) => b[1] - a[1]);
console.log(`${places.size} places under ${entries} names in ${files.size} files, ${(total / 1e6).toFixed(1)} MB; biggest ${sizes.slice(0, 5).map(([f, s, n]) => `${f} ${Math.round(s / 1e3)} kB (${n})`).join(', ')}`);
