// Makes apps/_shared/towns/: towns of the world in 10° cells, for naming the
// spot a car is at (apps/_shared/town.js) without asking another site.
//
//   npm run build:towns
//
// From GeoNames (https://www.geonames.org, CC BY 4.0): every populated place
// with over 1000 people, with its state or region and country. The output is
// committed; run it again only to update it.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CELL, cellName } from '../apps/_shared/town.js';

const work = fileURLToPath(new URL('.towns-build/', import.meta.url));
const out = fileURLToPath(new URL('../apps/_shared/towns/', import.meta.url));
mkdirSync(work, { recursive: true });
for (const file of ['cities1000.zip', 'admin1CodesASCII.txt', 'countryInfo.txt']) {
  const res = await fetch(`https://download.geonames.org/export/dump/${file}`);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  writeFileSync(work + file, Buffer.from(await res.arrayBuffer()));
}
execFileSync('unzip', ['-oq', 'cities1000.zip'], { cwd: work });

const rows = file => readFileSync(work + file, 'utf8').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t'));
const states = new Map(rows('admin1CodesASCII.txt').map(([code, name]) => [code, name]));
const countries = new Map(rows('countryInfo.txt').map(r => [r[0], r[4]]));

// Parts of a town (a Chicago neighborhood) would win over the town itself;
// gone and historical places aren't there
const SKIP = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH']);
const cells = new Map();
let n = 0;
for (const r of rows('cities1000.txt')) {
  const [, name, , , lat, lon, , kind, country] = r;
  if (SKIP.has(kind)) continue;
  const key = cellName(+lat, +lon);
  const cell = cells.get(key) ?? cells.set(key, { areas: [], towns: [] }).get(key);
  const area = `${states.get(`${country}.${r[10]}`) ?? ''}|${countries.get(country) ?? ''}`;
  let i = cell.areas.indexOf(area);
  if (i < 0) i = cell.areas.push(area) - 1;
  // hundredths of a degree (about 1 km) and hundreds of people are plenty
  cell.towns.push([name, Math.round(lat * 100), Math.round(lon * 100), Math.round(r[14] / 100), i]);
  n++;
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let total = 0, biggest = 0;
for (const [key, cell] of cells) {
  const text = JSON.stringify(cell);
  writeFileSync(`${out}${key}.json`, text);
  total += text.length;
  biggest = Math.max(biggest, text.length);
}
writeFileSync(`${out}NOTICE`, `Towns of the world from GeoNames (https://www.geonames.org), licensed under
Creative Commons Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/).
Changed: populated places over 1000 people only, rounded to 0.01 degrees and
split into ${CELL} degree cells by tools/build-towns.mjs.
`);
console.log(`${n} towns in ${cells.size} cells, ${(total / 1e6).toFixed(1)} MB, biggest ${(biggest / 1e3).toFixed(0)} kB`);
