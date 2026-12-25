// Places within walking distance, for Pit Stop: restrooms, coffee, food,
// shops and parks from OpenStreetMap, through the Overpass API.
//
//   GET ?lat=38.575&lon=-109.550&r=1000   -> { places: [...], osm: date, via? }
//
// The Overpass server is Private.coffee's, whose terms allow commercial
// projects (read 2026-12-04). The main server, overpass-api.de, doesn't allow
// them, so it isn't used. When Private.coffee is down and GEOAPIFY_KEY is set,
// Geoapify's Places API answers from the same OpenStreetMap data. Its free
// plan allows commercial use, 3000 credits a day (about 15 an answer here),
// with a credit to it on the page: that's the answer's "via".
//
// Private.coffee asks for a User-Agent that names the site and how to reach
// it, which the car's browser can't set, so this function asks on its behalf.
//
// lat and lon must already be snapped to a 0.005° grid (about 500 m), and r
// must be one of the app's distances. That keeps the number of distinct URLs
// small, so Vercel's CDN answers most requests from its cache and Overpass
// sees few queries. Each query reaches out 450 m further than r, which covers
// any point in the grid cell; the app measures from the car itself.

import { fail, json, limited, redis } from './_lib.js';

export const maxDuration = 60;

const STEP = 0.005;
const RADII = [500, 1000, 2000];
// Closest places kept per group, so a city's restaurants don't crowd out the restrooms
const KEEP = { toilets: 200, cafe: 100, food: 200, shop: 100, outdoors: 100 };
const PER_IP_PER_HOUR = 40;      // queries that miss the CDN cache
const PER_DAY = 3000;            // all users together
const AGENT = 'frunk.store Pit Stop (https://frunk.store; frunkstore@protonmail.com)';
const OVERPASS = 'https://overpass.private.coffee/api/interpreter';
const TRIES = 3;
const BACKUP_AFTER = 6_000;      // ms before Geoapify is asked as well
const DEADLINE = 45_000;
const GEOAPIFY = 'https://api.geoapify.com/v2/places';
const GEOAPIFY_PER_DAY = 190;    // answers, to stay in its free plan

const AMENITY = {
  toilets: 'toilets', cafe: 'cafe', restaurant: 'restaurant', fast_food: 'fast_food', food_court: 'food_court',
  ice_cream: 'ice_cream', pharmacy: 'pharmacy', drinking_water: 'water', fuel: 'fuel',
};
const SHOP = { supermarket: 'supermarket', convenience: 'convenience', bakery: 'bakery', coffee: 'cafe' };
const LEISURE = { park: 'park', playground: 'playground', dog_park: 'dog_park' };
const GROUP = {
  toilets: 'toilets', cafe: 'cafe', restaurant: 'food', fast_food: 'food', food_court: 'food', ice_cream: 'food', bakery: 'food',
  supermarket: 'shop', convenience: 'shop', pharmacy: 'shop', fuel: 'shop', park: 'outdoors', playground: 'outdoors', dog_park: 'outdoors', water: 'outdoors',
};
const re = map => `^(${Object.keys(map).join('|')})$`;

const snap = v => (Math.round(v / STEP) * STEP).toFixed(3);

function query(lat, lon, r) {
  const around = `(around:${r},${lat},${lon})`;
  return `[out:json][timeout:20];
(
  nwr${around}[amenity~"${re(AMENITY)}"];
  nwr${around}[shop~"${re(SHOP)}"];
  nwr${around}[leisure~"${re(LEISURE)}"];
);
out center tags;`;
}

async function overpass(q, signal) {
  const res = await fetch(OVERPASS, {
    method: 'POST',
    headers: { 'User-Agent': AGENT, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ data: q }),
    signal,
  });
  if (!res.ok) throw new Error(`overpass HTTP ${res.status}`);
  // A server with no database, or a query that runs out of time or memory,
  // still answers 200: with a web page, or with a remark
  const text = await res.text();
  if (!text.startsWith('{')) throw new Error(`overpass: ${/Error<\/strong>:([^<]{1,120})/.exec(text)?.[1].trim() ?? 'not JSON'}`);
  const data = JSON.parse(text);
  if (data.remark && /error/i.test(data.remark)) throw new Error(`overpass: ${data.remark}`);
  return { elements: data.elements || [], osm: data.osm3s?.timestamp_osm_base || '' };
}

// Geoapify's answer holds each place's own OpenStreetMap tags, so it can be
// read as Overpass's is. Two requests, so a city's restaurants don't crowd
// out the restrooms.
const CATEGORIES = [
  ['amenity.toilet,amenity.drinking_water,leisure.park,leisure.playground,pet.dog_park', 100],
  ['catering.cafe,catering.restaurant,catering.fast_food,catering.food_court,catering.ice_cream,commercial.supermarket,commercial.convenience,' +
    'commercial.food_and_drink.bakery,commercial.food_and_drink.coffee_and_tea,healthcare.pharmacy,service.vehicle.fuel', 200],
];
async function geoapify(lat, lon, r, signal) {
  const key = `places:geoapify:${new Date().toISOString().slice(0, 10)}`;
  const [n] = await redis(['INCR', key], ['EXPIRE', key, 86400 * 2, 'NX']);
  if (n > GEOAPIFY_PER_DAY) throw new Error('geoapify: the day\'s share is used up');
  const answers = await Promise.all(CATEGORIES.map(async ([categories, limit]) => {
    const query = new URLSearchParams({ categories, filter: `circle:${lon},${lat},${r}`, bias: `proximity:${lon},${lat}`, limit });
    const res = await fetch(`${GEOAPIFY}?${query}`, { headers: { 'x-api-key': process.env.GEOAPIFY_KEY, 'User-Agent': AGENT }, signal });
    if (!res.ok) throw new Error(`geoapify HTTP ${res.status}`);
    return (await res.json()).features || [];
  }));
  const TYPE = { n: 'node', w: 'way', r: 'relation' };
  const elements = answers.flat().map(({ properties: p }) => {
    const { osm_id, osm_type, ...tags } = p.datasource?.raw || {};
    return TYPE[osm_type] && { type: 'node', kind: TYPE[osm_type], id: Math.abs(osm_id), lat: p.lat, lon: p.lon, tags };
  }).filter(Boolean);
  return { elements, osm: '', via: 'Geoapify' };
}

// Resolves after ms, or right away when the signal aborts
const wait = (ms, signal) => new Promise(r => {
  const t = setTimeout(r, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
});

// First good answer wins; the other request is cancelled
async function find(lat, lon, r) {
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(DEADLINE)]);
  const errors = [];
  let gaveUp;
  const failed = new Promise(resolve => { gaveUp = resolve; });
  const main = (async () => {
    for (let n = 1; ; n++) {
      try { return await overpass(query(lat, lon, r), signal); }
      catch (e) {
        errors.push(e.message);
        if (n === TRIES || signal.aborted) { gaveUp(); throw e; }
      }
      await wait(1_000 * n, signal);
    }
  })();
  const backup = (async () => {
    if (!process.env.GEOAPIFY_KEY) throw new Error('no backup');
    await Promise.race([wait(BACKUP_AFTER, signal), failed]);
    if (signal.aborted) throw new Error('not needed');
    try { return await geoapify(lat, lon, r, signal); }
    catch (e) { errors.push(e.message); throw e; }
  })();
  try {
    return await Promise.any([main, backup]);
  } catch {
    throw new Error(errors.join('; '));
  } finally {
    stop.abort();
  }
}

const DEG = Math.PI / 180;
function dist(lat1, lon1, lat2, lon2) {
  const x = (lon2 - lon1) * DEG * Math.cos((lat1 + lat2) / 2 * DEG), y = (lat2 - lat1) * DEG;
  return 6371_000 * Math.hypot(x, y);
}

function place(e, lat, lon) {
  const t = e.tags || {};
  const kind = AMENITY[t.amenity] || SHOP[t.shop] || LEISURE[t.leisure];
  const at = e.type === 'node' ? e : e.center;
  if (!kind || !at) return null;
  if (t.access === 'private' || t.access === 'no') return null;
  if (kind === 'park' && !t.name) return null;   // unnamed parks are mostly lawns and verges
  const p = { id: (e.kind || e.type)[0] + e.id, kind, lat: +at.lat.toFixed(6), lon: +at.lon.toFixed(6), d: Math.round(dist(lat, lon, at.lat, at.lon)) };
  const keep = {
    name: t.name, brand: t.brand, hours: t.opening_hours, fee: t.fee, access: t.access,
    wheelchair: t.wheelchair, changing: t.changing_table, cuisine: t.cuisine,
    toilets: kind === 'toilets' ? undefined : t.toilets, seats: t.indoor_seating, drive: t.drive_through,
  };
  // 255 is the most OpenStreetMap stores. Hours cut any shorter can still read as hours, but the wrong ones.
  for (const [k, v] of Object.entries(keep)) if (v) p[k] = String(v).slice(0, 255);
  return p;
}

async function overLimit(request) {
  try {
    if (await limited('places', request, PER_IP_PER_HOUR, 3600)) return 'Too many searches from here. Try again in a while.';
    const key = `places:day:${new Date().toISOString().slice(0, 10)}`;
    const [n] = await redis(['INCR', key], ['EXPIRE', key, 86400 * 2, 'NX']);
    if (n > PER_DAY) return 'Pit Stop is very busy today. Try again tomorrow.';
  } catch (e) {
    // The limits protect the servers asked; if storage is down, keep serving
    console.error('places: limit check failed:', e.message);
  }
  return '';
}

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  const lat = q.get('lat') || '', lon = q.get('lon') || '', r = +q.get('r');
  const la = +lat, lo = +lon;
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 85 || Math.abs(lo) > 180 ||
      snap(la) !== lat || snap(lo) !== lon || !RADII.includes(r)) {
    return fail(400, 'Bad location.');
  }
  const busy = await overLimit(request);
  if (busy) return fail(429, busy);
  try {
    const data = await find(lat, lon, r + 450);
    const count = {};
    const places = data.elements.map(e => place(e, la, lo)).filter(Boolean)
      .sort((a, b) => a.d - b.d)
      .filter(p => (count[GROUP[p.kind]] = (count[GROUP[p.kind]] || 0) + 1) <= KEEP[GROUP[p.kind]]);
    return json({ places, osm: data.osm, via: data.via }, 200, {
      // Shops and hours change slowly; the CDN keeps a copy for a day
      'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
    });
  } catch (e) {
    console.error('places:', e.message);
    return fail(503, 'OpenStreetMap is busy right now. Try again in a minute.');
  }
}
