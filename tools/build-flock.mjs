// Flock Camera Map's data, in apps/flock/data: license plate reader locations
// cut into the pieces the app loads. The output is committed. Rerun and deploy
// now and then, as the app has no other source.
//
//   npm run build:flock
//
// The data is OpenStreetMap's (ODbL), mapped by volunteers, most of them
// through DeFlock. DeFlock's own map publishes it once a day as two files,
// one for the US and one for Canada. Its server refuses Vercel (HTTP 403, seen
// 2026-12-17), so a function can't fetch them for the app.
//
//   all.json     { at, total, flock, grid: [lat, lon, cameras, Flock ones, ...] }
//   32_-86.json  { at, brands, operators, mounts, cams: [[lat, lon, directions,
//                  brand, operator, mount, edited], ...] }
//
// A cell is 2 degrees on a side, named by its south-west corner. directions
// is a list of compass degrees; brand, operator and mount are text indexes or
// -1; edited is the month of the last change in OpenStreetMap, as 202612.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SOURCES = ['https://data.dontgetflocked.com/cameras.geojson.gz', 'https://data.dontgetflocked.com/cameras-ca.geojson.gz'];
const CELL = 2;
const GRID = 10;             // squares per degree on the zoomed-out map
const LEAST = 50_000;        // fewer cameras than this is a broken download, not good news

// Volunteers type the maker by hand. Only spellings of the same company are joined.
const BRANDS = [
  [/^flock\b/i, 'Flock Safety'], [/^motorola\b/i, 'Motorola Solutions'], [/^axis\b/i, 'Axis Communications'], [/^rekor\b/i, 'Rekor'],
  [/^axon\b/i, 'Axon'], [/^ubicquia\b/i, 'Ubicquia'], [/^verkada\b/i, 'Verkada'], [/^ekin\b/i, 'Ekin'], [/^neology\b/i, 'Neology'],
  [/^(unknown|other|none|n\/a|\?+)$/i, ''],
];
const brandOf = s => {
  const text = String(s || '').trim();
  const known = BRANDS.find(([re]) => re.test(text));
  return known ? known[1] : text.slice(0, 60);
};

// Only the words a driver would use; anything else is left out
const MOUNTS = {
  pole: 'pole', post: 'pole', 'utility pole': 'utility pole', utility_pole: 'utility pole', street_lamp: 'street light', lamp_post: 'street light',
  traffic_signals: 'traffic signal', traffic_signal: 'traffic signal', wall: 'wall', building: 'building', gantry: 'overhead gantry',
  bridge: 'bridge', trailer: 'trailer', ceiling: 'ceiling',
};

async function download() {
  const files = await Promise.all(SOURCES.map(async url => {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`camera data HTTP ${res.status}`);
    return (await res.json()).features;
  }));
  const features = files.flat();
  if (features.length < LEAST) throw new Error(`camera data has only ${features.length} cameras`);
  return features;
}

const cellOf = (lat, lon) => `${Math.floor(lat / CELL) * CELL}_${Math.floor(lon / CELL) * CELL}`;

// Every piece, as JSON text by name
function cut(features) {
  const cells = new Map(), grid = new Map();
  let at = '', total = 0, flock = 0;
  for (const { geometry, properties: p } of features) {
    const [lon, lat] = geometry?.coordinates || [];
    // A "way" here is a road someone tagged by mistake, not a camera
    if (p.osmType !== 'node' || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    let brand = brandOf(p.brand), operator = String(p.operator || '').trim().slice(0, 100);
    // Flock named as the one running its own camera says who made it, not who uses it
    if (/^flock\b/i.test(operator)) { brand ||= 'Flock Safety'; operator = ''; }
    total++;
    if (brand === 'Flock Safety') flock++;
    if (p.osmTimestamp > at) at = p.osmTimestamp;

    const key = cellOf(lat, lon);
    let cell = cells.get(key);
    if (!cell) cells.set(key, cell = { brands: new Map(), operators: new Map(), mounts: new Map(), cams: [] });
    const index = (list, text) => {
      if (!text) return -1;
      if (!list.has(text)) list.set(text, list.size);
      return list.get(text);
    };
    const directions = (p.directions || [p.direction]).filter(Number.isFinite).map(d => ((Math.round(d) % 360) + 360) % 360);
    cell.cams.push([
      +lat.toFixed(5), +lon.toFixed(5), directions, index(cell.brands, brand), index(cell.operators, operator),
      index(cell.mounts, MOUNTS[String(p.mountType || '').toLowerCase()]), +String(p.osmTimestamp || '').slice(0, 7).replace('-', '') || 0,
    ]);
    const square = `${Math.floor(lat * GRID)},${Math.floor(lon * GRID)}`;
    if (!grid.has(square)) grid.set(square, [0, 0]);
    const counts = grid.get(square);
    counts[0]++;
    if (brand === 'Flock Safety') counts[1]++;
  }
  const pieces = new Map();
  for (const [key, c] of cells) {
    pieces.set(key, JSON.stringify({ at, brands: [...c.brands.keys()], operators: [...c.operators.keys()], mounts: [...c.mounts.keys()], cams: c.cams }));
  }
  const flat = [...grid].flatMap(([square, counts]) => [...square.split(',').map(v => +((+v + 0.5) / GRID).toFixed(2)), ...counts]);
  pieces.set('all', JSON.stringify({ at, total, flock, grid: flat }));
  return pieces;
}

const out = fileURLToPath(new URL('../apps/flock/data/', import.meta.url));
const pieces = cut(await download());
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let bytes = 0;
for (const [key, text] of pieces) {
  writeFileSync(`${out}${key}.json`, text);
  bytes += text.length;
}
const { at, total, flock } = JSON.parse(pieces.get('all'));
console.log(`${total} cameras (${flock} Flock Safety), last edit ${at}, ${pieces.size} files, ${(bytes / 1e6).toFixed(1)} MB`);
