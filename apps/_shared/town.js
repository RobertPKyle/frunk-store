// The town a spot is in or near, worked out in the browser from the lists in
// towns/ (GeoNames, CC BY 4.0, made by tools/build-towns.mjs), so no other
// site is asked where the car is.
//
//   await townAt(38.57, -109.55)  -> { towns: ['Moab'], areas: ['Utah'], area: 'Utah', country: 'United States' }
//
// areas goes with towns: across a border, the closest town can be in another state

export const CELL = 10;             // degrees
const REACH = 0.6;                  // degrees around the spot that count
const FAR = 45;                     // km; with nothing closer, only the area is named

export const cellName = (lat, lon) => `${Math.floor(Math.min(lat, 89.99) / CELL) * CELL}_${Math.floor((((lon + 180) % 360 + 360) % 360 - 180) / CELL) * CELL}`;

const cells = new Map();
function load(name) {
  if (!cells.has(name)) {
    cells.set(name, fetch(`/_shared/towns/${name}.json`, { signal: AbortSignal.timeout(15000) }).then(res => {
      if (res.status === 404) return { areas: [], towns: [] };   // open sea
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }).catch(e => { cells.delete(name); throw e; }));
  }
  return cells.get(name);
}

// How far from its center a town reaches, in km, if about 3000 people live
// on each square km. It keeps the north side of a big city from being named
// after a small suburb whose center is closer.
const radius = hundreds => Math.max(2, Math.sqrt(hundreds * 100 / 3000 / Math.PI));

export async function townAt(lat, lon) {
  const wide = Math.min(20, REACH / Math.max(0.05, Math.cos(lat * Math.PI / 180)));
  const names = new Set([[0, 0], [-REACH, -wide], [-REACH, wide], [REACH, -wide], [REACH, wide]].map(([a, b]) => cellName(Math.max(-90, Math.min(90, lat + a)), lon + b)));
  const near = [];
  for (const cell of await Promise.all([...names].map(load))) {
    for (const [name, la, lo, people, area] of cell.towns) {
      const y = (la / 100 - lat) * 111.2, x = (((lo / 100 - lon + 540) % 360) - 180) * 111.3 * Math.cos(lat * Math.PI / 180);
      const km = Math.hypot(x, y);
      if (km < FAR) near.push({ name, km, rank: (km + 1) / radius(people), area: cell.areas[area] });
    }
  }
  if (!near.length) return { towns: [], areas: [], area: '', country: '' };
  const best = near.reduce((a, b) => b.rank < a.rank ? b : a), closest = near.reduce((a, b) => b.km < a.km ? b : a);
  const [area, country] = best.area.split('|');
  const found = best.name === closest.name ? [best] : [best, closest];
  return { towns: found.map(t => t.name), areas: found.map(t => t.area.split('|')[0]), area, country };
}
