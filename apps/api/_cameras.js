// License plate reader locations, cut into the pieces Flock Camera Map loads.
// Used by the function (cameras.js) and by tools/build-flock.mjs, which saves
// the same pieces as files for when the source can't be reached.
//
// The data is OpenStreetMap's (ODbL), mapped by volunteers, most of them
// through DeFlock. DeFlock's own map publishes it once a day as two files,
// one for the US and one for Canada.
//
//   "all"     -> { at, total, flock, grid: [lat, lon, cameras, Flock ones, ...] }
//   "32_-86"  -> { at, brands, operators, mounts, cams: [[lat, lon, directions, brand,
//                  operator, mount, edited], ...] }
//
// A cell is 2 degrees on a side, named by its south-west corner. directions
// is a list of compass degrees; brand, operator and mount are text indexes or
// -1; edited is the month of the last change in OpenStreetMap, as 202612.

const SOURCES = ['https://data.dontgetflocked.com/cameras.geojson.gz', 'https://data.dontgetflocked.com/cameras-ca.geojson.gz'];
export const CELL = 2;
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

export async function download() {
  const files = await Promise.all(SOURCES.map(async url => {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`camera data HTTP ${res.status}`);
    return (await res.json()).features;
  }));
  const features = files.flat();
  if (features.length < LEAST) throw new Error(`camera data has only ${features.length} cameras`);
  return features;
}

export const cellOf = (lat, lon) => `${Math.floor(lat / CELL) * CELL}_${Math.floor(lon / CELL) * CELL}`;

// Every piece, as JSON text by name
export function cut(features) {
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

export const emptyCell = at => JSON.stringify({ at, brands: [], operators: [], mounts: [], cams: [] });
