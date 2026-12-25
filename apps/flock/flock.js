// Flock Camera Map: the license plate readers around the car, from the
// locations volunteers have put on OpenStreetMap. Close up, each camera is a
// dot with a cone for the way it points; zoomed out, dots show how many there
// are. Cameras load by the 2 degree square (data/), so this site never
// gets the car's exact location.
import { Map as MapView, Marker } from '../planes/maplibre/maplibre-gl.mjs';
import { CLOSE, COLORS, mapStyle } from './map-style.js';
import { getPlace, herePlace, locationError, pickPlace, savePlace } from '../_shared/place.js';
import { setMiles, useMiles } from '../_shared/units.js';
import { keepAwake } from '../_shared/awake.js';

const CELL = 2;                     // degrees, as in tools/build-flock.mjs
const WAIT = 15_000;                // a request that hasn't answered by now has failed
const RETRY = 20_000;
const LIST_MAX = 40;
const START_ZOOM = 12.2, MIN_ZOOM = 2.4, MAX_ZOOM = 17;
const COUNTRY = { center: [-95.5, 39], zoom: 2.6 };
const MOVE_EVERY = 2_000;           // ms between updates of the panel while driving
const SAVE_AFTER = 1_000;           // m driven before the shared saved place moves too
const MAKER_KEY = 'flock.maker', ZOOM_KEY = 'flock.zoom';
const R = 6371_000, DEG = Math.PI / 180;
const FLOCK = 'Flock Safety';

const $ = id => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

let miles = useMiles();
let flockOnly = read(MAKER_KEY) === 'flock';
let place = null;                   // where the car is, or the place picked
let map = null, styled = false, noMap = false;
let cells = new Map();              // "32_-86" -> its cameras
let cams = [];                      // every camera in the loaded cells
let country = null;                 // the zoomed-out map's counts
let selected = null;
let before = null;                  // the map as it was when a camera in the list was tapped, for the way back
let follow = false, watching = null, saved = null;
let loading = false, failed = false, retryTimer = 0, baseRetry = 0;
let locating = '';                  // what the status line says about finding the car
let you = null, ring = null;        // markers for the car and the chosen camera

function read(key) { try { return localStorage.getItem(key); } catch { return null; } }
function write(key, value) { try { localStorage.setItem(key, value); } catch {} }

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// ---------- geometry and wording ----------

function haversine(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * DEG, p2 = lat2 * DEG, dl = (lon2 - lon1) * DEG;
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function bearing(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * DEG, p2 = lat2 * DEG, dl = (lon2 - lon1) * DEG;
  return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / DEG + 360) % 360;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS_WORDS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const octant = deg => Math.round(deg / 45) % 8;

function distance(m) {
  if (miles) {
    const mi = m / 1609.344;
    return mi < 0.1 ? `${Math.round(m * 3.28084 / 10) * 10} ft` : `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
  }
  return m < 950 ? `${Math.round(m / 10) * 10} m` : `${m < 10_000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km`;
}

const isHere = p => /^Here\b/.test(p.name);   // as herePlace() names it
const near = () => (miles ? { m: 5 * 1609.344, text: '5 miles' } : { m: 10_000, text: '10 km' });
const number = n => n.toLocaleString('en-US');
const makerColor = cam => (cam.flock ? COLORS.flock : COLORS.other);

const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
function facing(cam) {
  const words = [...new Set(cam.dirs.map(d => COMPASS_WORDS[octant(d)]))];
  if (!words.length) return '';
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

// ---------- camera data ----------

// Panning asks again before the last answer is in, so requests are shared
const asked = new Map();
function piece(key) {
  if (!asked.has(key)) asked.set(key, ask(key).finally(() => asked.delete(key)));
  return asked.get(key);
}
async function ask(key) {
  const res = await fetch(`data/${key}.json`, { signal: AbortSignal.timeout(WAIT) });
  if (res.status === 404) return { at: '', brands: [], operators: [], mounts: [], cams: [] };   // no cameras there
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function unpack({ at, brands, operators, mounts, cams: rows }) {
  showDate(at);
  return rows.map(([lat, lon, dirs, brand, operator, mount, edited]) => ({
    lat, lon, dirs, edited, brand: brands[brand] || '', operator: operators[operator] || '', mount: mounts[mount] || '', flock: brands[brand] === FLOCK,
  }));
}

let newest = '';
function showDate(at) {
  if (!at || at <= newest) return;
  newest = at;
  $('asOf').textContent = `, as of ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

// The squares the map shows, plus those the count around the car needs
function wanted() {
  const b = map.getBounds(), ref = reference(), keys = new Set();
  const reach = near().m / 111_000, wide = reach / Math.max(0.1, Math.cos(ref.lat * DEG));
  const add = (south, north, west, east) => {
    for (let la = Math.floor(south / CELL); la <= Math.floor(north / CELL); la++) {
      for (let lo = Math.floor(west / CELL); lo <= Math.floor(east / CELL); lo++) {
        const lon = ((lo * CELL + 540) % 360) - 180;
        if (Math.abs(la * CELL) < 90) keys.add(`${la * CELL}_${lon}`);
      }
    }
  };
  add(b.getSouth(), b.getNorth(), b.getWest(), b.getEast());
  add(ref.lat - reach, ref.lat + reach, ref.lon - wide, ref.lon + wide);
  return keys;
}

const closeUp = () => map && map.getZoom() >= CLOSE;

async function load() {
  clearTimeout(retryTimer);
  if (!map) return;
  if (!closeUp()) {
    if (country) settled();
    else await attempt(async () => { country = unpackCountry(await piece('all')); paint(); });
    return;
  }
  const keys = wanted(), missing = [...keys].filter(k => !cells.has(k));
  if (!missing.length) { settled(); return; }
  const got = await attempt(async () => {
    const pieces = await Promise.all(missing.map(async k => [k, unpack(await piece(k))]));
    // The map may have moved on meanwhile, so keep what it needs now
    const now = closeUp() ? wanted() : keys;
    for (const [k, list] of pieces) cells.set(k, list);
    cells = new Map([...cells].filter(([k]) => now.has(k)));
    cams = [...cells.values()].flat();
    paint();
  });
  if (got && closeUp() && [...wanted()].some(k => !cells.has(k))) load();
}

// All that the map shows is here, so an older load that fails has nothing to report
function settled() {
  turn++;
  if (!loading && !failed) return;
  loading = failed = false;
  render();
}

let turn = 0;
async function attempt(job) {
  const mine = ++turn;
  loading = true;
  render();
  let got = true;
  try { await job(); } catch { got = false; }
  if (mine !== turn) return got;   // a newer load reports for itself
  loading = false;
  failed = !got;
  if (failed) retryTimer = setTimeout(load, RETRY);
  render();
  return got;
}

function unpackCountry({ at, total, flock, grid }) {
  showDate(at);
  const squares = [];
  for (let i = 0; i < grid.length; i += 4) squares.push(grid.slice(i, i + 4));
  return { total, flock, squares };
}

// ---------- the map's own data ----------

const point = (lat, lon, properties) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [lon, lat] } });
const shown = cam => !flockOnly || cam.flock;

function paint() {
  if (!styled) return;
  if (country) {
    map.getSource('grid').setData({
      type: 'FeatureCollection',
      features: country.squares.filter(([, , , f]) => !flockOnly || f)
        .map(([lat, lon, n, f]) => point(lat, lon, { n: flockOnly ? f : n, f: flockOnly || f * 2 >= n })),
    });
  }
  const features = [];
  cams.forEach((cam, i) => {
    if (!shown(cam)) return;
    features.push(point(cam.lat, cam.lon, { i, f: cam.flock }));
    for (const d of cam.dirs) features.push(point(cam.lat, cam.lon, { i, f: cam.flock, d }));
  });
  map.getSource('cams').setData({ type: 'FeatureCollection', features });
}

// The circle the count is for
function paintRing() {
  if (!styled || !place) return;
  const { m } = near(), lat = m / 111_195, lon = lat / Math.max(0.05, Math.cos(place.lat * DEG));
  const coordinates = Array.from({ length: 65 }, (_, i) => {
    const t = i / 64 * 2 * Math.PI;
    return [place.lon + lon * Math.sin(t), place.lat + lat * Math.cos(t)];
  });
  map.getSource('ring').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
}

// A cone of light, narrow end at the camera, fading out
function cone(color) {
  const size = 96, c = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('2d');
  const fade = c.createRadialGradient(size / 2, size, 0, size / 2, size, size);
  fade.addColorStop(0, color + 'd0');
  fade.addColorStop(1, color + '00');
  c.fillStyle = fade;
  c.beginPath();
  c.moveTo(size / 2, size);
  c.arc(size / 2, size, size, -Math.PI / 2 - 0.46, -Math.PI / 2 + 0.46);
  c.fill();
  return c.getImageData(0, 0, size, size);
}

// ---------- the panel ----------

// Distances are from the car while it's on the map, and from the map's center after that
function reference() {
  if (place) {
    const pt = map.project([place.lon, place.lat]), box = map.getContainer();
    if (pt.x >= 0 && pt.y >= 0 && pt.x <= box.clientWidth && pt.y <= box.clientHeight) return { lat: place.lat, lon: place.lon, you: true };
  }
  const c = map.getCenter();
  return { lat: c.lat, lon: ((c.lng + 540) % 360) - 180, you: false };
}

const rows = [];
function row(i) {
  if (rows[i]) return rows[i];
  const parts = { name: el('b'), far: el('span', { className: 'far' }), who: el('span', { className: 'who' }), dir: el('span', { className: 'dir' }) };
  const button = el('button', { className: 'row', type: 'button' }, parts.name, parts.far, parts.who, parts.dir);
  button.onclick = () => select(rows[i].cam, true);
  $('list').append(button);
  return (rows[i] = { button, ...parts });
}

// A row must not change under a finger that's about to tap it
let touchingList = false;
$('list').addEventListener('pointerdown', () => { touchingList = true; }, { passive: true });
for (const type of ['pointerup', 'pointercancel']) {
  addEventListener(type, () => { if (touchingList) { touchingList = false; setTimeout(render); } }, { passive: true });
}

function renderPlate(top, count, note) {
  $('plateTop').textContent = top;
  $('count').textContent = count;
  $('plateBottom').textContent = `${flockOnly ? 'Flock camera' : 'License plate reader'}${count === '1' ? '' : 's'}`;
  $('note').textContent = note;
}

function renderList() {
  let list = [];
  if (!closeUp()) {
    if (country) {
      renderPlate('US and Canada', number(flockOnly ? country.flock : country.total),
        `${flockOnly ? '' : `${number(country.flock)} of them are made by Flock Safety. `}These are the cameras volunteers have found so far. Tap the map to see one area up close.`);
    } else {
      renderPlate('US and Canada', '–', '');
    }
  } else {
    const ref = reference(), { m, text } = near();
    const ready = [...wanted()].every(k => cells.has(k));
    for (const cam of cams) if (shown(cam)) list.push([haversine(ref.lat, ref.lon, cam.lat, cam.lon), cam]);
    list.sort((a, b) => a[0] - b[0]);
    const count = list.filter(([d]) => d <= m).length;
    renderPlate(`Within ${text} of ${!ref.you ? 'the map\'s center' : isHere(place) ? 'you' : place.name}`, ready ? number(count) : '–',
      ready && !list.length ? `No ${flockOnly ? 'Flock ' : ''}cameras are mapped around here. This map covers the US and Canada, and volunteers add cameras as they find them.` : '');
    list = list.slice(0, LIST_MAX).map(([d, cam]) => [d, cam, bearing(ref.lat, ref.lon, cam.lat, cam.lon)]);
  }
  list.forEach(([d, cam, dir], i) => {
    const r = row(i);
    r.cam = cam;
    r.button.hidden = false;
    r.button.style.setProperty('--maker', makerColor(cam));
    r.name.textContent = cam.brand || 'Unknown maker';
    r.far.textContent = distance(d);
    r.who.textContent = cam.operator || (cam.dirs.length ? `Faces ${facing(cam)}` : 'Direction not mapped');
    r.dir.textContent = COMPASS[octant(dir)];
  });
  for (let i = list.length; i < rows.length; i++) rows[i].button.hidden = true;
}

function renderStatus() {
  const s = $('status');
  s.className = failed || noMap ? 'bad' : '';
  s.textContent = noMap ? 'The map can\'t start on this browser right now. Close other tabs, then open this app again.'
    : failed ? 'Can\'t load cameras. Trying again.' : locating || (loading ? 'Loading cameras…' : '');
}

function renderDetail() {
  const cam = selected, section = $('detail');
  section.style.setProperty('--maker', makerColor(cam));
  const dl = el('dl');
  const line = (name, value) => { if (value) dl.append(el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value }))); };
  if (place) {
    const d = haversine(place.lat, place.lon, cam.lat, cam.lon);
    line(isHere(place) ? 'From you' : 'Where', `${distance(d)} ${COMPASS_WORDS[octant(bearing(place.lat, place.lon, cam.lat, cam.lon))]}${isHere(place) ? '' : ` of ${place.name}`}`);
  }
  line('Faces', capital(facing(cam)) || 'Not mapped');
  line('Run by', cam.operator || 'Not known');
  line('Mounted on', cam.mount && `${/^[aeiou]/.test(cam.mount) ? 'An' : 'A'} ${cam.mount}`);
  line('Map entry', cam.edited && `Updated ${new Date(Date.UTC(Math.floor(cam.edited / 100), cam.edited % 100 - 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`);
  section.replaceChildren(
    el('h1', { textContent: cam.brand || 'Unknown maker' }), dl,
    el('p', { textContent: cam.flock
      ? 'Flock cameras photograph each passing vehicle and log its license plate, with the time and place. They also note its make, color and marks such as a roof rack, so it can be searched for later.'
      : 'License plate readers photograph each passing vehicle and log its license plate, with the time and place.' }),
    el('p', { className: 'fine', textContent: 'A volunteer mapped this camera. It may have been moved or removed since.' }),
  );
}

let lastRender = 0, renderTimer = 0;
function render() {
  clearTimeout(renderTimer);
  lastRender = Date.now();
  renderStatus();
  if (!map || touchingList) return;
  if (selected) renderDetail(); else renderList();
}
// While the car moves
function renderSoon() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, Math.max(0, MOVE_EVERY - (Date.now() - lastRender)));
}

function select(cam, show = false) {
  selected = cam || null;
  for (const id of ['head', 'overview', 'list']) $(id).hidden = !!selected;
  for (const id of ['detailHead', 'detail']) $(id).hidden = !selected;
  ring?.remove();
  ring = null;
  if (selected) {
    ring = new Marker({ element: el('div', { className: 'picked' }) }).setLngLat([selected.lon, selected.lat]).addTo(map);
    $('detail').scrollTop = 0;
    if (show) {
      before = { center: map.getCenter(), zoom: map.getZoom(), follow };
      setFollow(false);
      go({ center: [selected.lon, selected.lat], zoom: Math.max(map.getZoom(), 15) });
    }
  }
  render();
}

// Back to the list as it was left. The map went to the camera, and from there
// the list would start over around another place, with the car lost from view.
function back() {
  if (before) {
    const { center, zoom, follow: was } = before;
    if (was && watching !== null) setFollow(true);
    map.jumpTo({ center: follow ? [place.lon, place.lat] : center, zoom });
    before = null;
  }
  select(null);
}

function tapAt(point) {
  before = null;
  if (!closeUp()) {
    if (country) { setFollow(false); go({ center: map.unproject(point), zoom: Math.max(CLOSE + 2, map.getZoom() + 3) }); }
    return;
  }
  const reach = 22;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: ['dot'] });
  let best = null, bestD = Infinity;
  for (const f of found) {
    // For a moment after more cameras load, the dots still have their numbers in the old list
    const [lon, lat] = f.geometry.coordinates, same = c => c && Math.abs(c.lon - lon) < 1e-4 && Math.abs(c.lat - lat) < 1e-4;
    const cam = same(cams[f.properties.i]) ? cams[f.properties.i] : cams.find(same);
    if (!cam) continue;
    const at = map.project([cam.lon, cam.lat]), d = Math.hypot(at.x - point.x, at.y - point.y);
    if (d < bestD) { best = cam; bestD = d; }
  }
  select(best);
}

// ---------- map and place ----------

const go = to => (reduceMotion ? map.jumpTo(to) : map.easeTo({ ...to, duration: 500 }));

function setFollow(on) {
  follow = on;
  $('youBtn').setAttribute('aria-pressed', String(on));
}

function retryBase() {
  clearTimeout(baseRetry);
  baseRetry = 0;
  styled = false;
  map?.setStyle(mapStyle, { diff: false });
}

function startMap() {
  const zoom = +read(ZOOM_KEY);
  try {
    map = new MapView({
      container: 'map',
      style: mapStyle,
      center: [place.lon, place.lat],
      zoom: zoom >= CLOSE && zoom <= MAX_ZOOM ? zoom : START_ZOOM,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      attributionControl: false,   // credited at the bottom of the side panel
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false,
      maxPitch: 0,
      fadeDuration: 0,
      pixelRatio: Math.min(devicePixelRatio || 1, 1.5),
      canvasContextAttributes: { antialias: false, powerPreference: 'low-power' },
    });
  } catch {
    map = null;
    noMap = true;
    return;
  }
  noMap = false;
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  // Also after the style is loaded again
  map.on('style.load', () => {
    styled = true;
    for (const [id, color] of [['cone-flock', COLORS.flock], ['cone-other', COLORS.other]]) if (!map.hasImage(id)) map.addImage(id, cone(color), { pixelRatio: 2 });
    paint();
    paintRing();
  });
  map.on('click', e => tapAt(e.point));
  map.on('dragstart', () => { before = null; setFollow(false); });
  map.on('moveend', () => {
    if (closeUp() && !selected) write(ZOOM_KEY, map.getZoom().toFixed(2));   // not the closer look at one camera
    load();
    if (Date.now() - lastRender > MOVE_EVERY || !follow) render(); else renderSoon();
  });
  // The base map's index not arriving would leave it blank for good, so ask again
  map.on('error', e => {
    if (baseRetry || !/openfreemap\.org\/planet/.test(e.error?.url || e.error?.message || '')) return;
    baseRetry = setTimeout(retryBase, 30_000);
  });
  you = new Marker({ element: el('div', { className: 'you' }) }).setLngLat([place.lon, place.lat]).addTo(map);
  load();
}

function setPlace(p) {
  if (!p) return;
  place = p;
  $('placeBtn').textContent = p.name;
  if (!map) { startMap(); render(); return; }
  you.setLngLat([p.lon, p.lat]);
  paintRing();
}

// A place from the picker: the map goes there, and the car is no longer followed
function choose(p) {
  if (!p) return;
  stopWatching();
  saved = null;
  setPlace(p);
  if (map) map.jumpTo({ center: [p.lon, p.lat], zoom: closeUp() ? map.getZoom() : START_ZOOM });
}

function stopWatching() {
  if (watching !== null) navigator.geolocation.clearWatch(watching);
  watching = null;
  locating = '';
  setFollow(false);
}

function onMove({ coords: { latitude, longitude } }) {
  locating = '';
  const p = herePlace(latitude, longitude);
  // The place every app shares moves with the car, but not at every fix
  if (!saved || haversine(saved.lat, saved.lon, p.lat, p.lon) > SAVE_AFTER) { savePlace(p); saved = p; }
  setPlace(p);
  if (!map) return;
  // Fixes come about once a second and move the map a few pixels, so it steps:
  // sliding would keep the car's GPU drawing the whole time. A step would also
  // end a zoom halfway, so that finishes first.
  if (follow && !map.isZooming()) map.jumpTo({ center: [p.lon, p.lat], zoom: closeUp() ? map.getZoom() : START_ZOOM });
  renderSoon();
}

// Follows the car from here on. At start (quiet), a car with no fix yet stays
// on the saved place; a tap on Here asks for one instead.
function useCar(quiet) {
  if (!navigator.geolocation) { pickPlace({ required: !place }).then(choose); return; }
  stopWatching();
  locating = 'Finding this car…';
  setFollow(true);
  render();
  watching = navigator.geolocation.watchPosition(onMove, err => {
    if (!locating) return;   // it had a fix before: keep the last one and wait for the next
    stopWatching();
    render();
    if (!quiet || !place) pickPlace({ required: !place, note: locationError(err) }).then(choose);
  }, { timeout: 12_000, maximumAge: 10_000, enableHighAccuracy: true });
}

function showUnits() {
  $('unitsBtn').textContent = miles ? 'mi' : 'km';
  $('unitsBtn').setAttribute('aria-label', miles ? 'Distances in miles. Switch to kilometres' : 'Distances in kilometres. Switch to miles');
}

function showMaker() {
  $('everyBtn').setAttribute('aria-pressed', String(!flockOnly));
  $('flockBtn').setAttribute('aria-pressed', String(flockOnly));
  $('otherKey').hidden = flockOnly;
}

function setMaker(only) {
  flockOnly = only;
  write(MAKER_KEY, only ? 'flock' : 'all');
  showMaker();
  paint();
  render();
}

$('everyBtn').onclick = () => setMaker(false);
$('flockBtn').onclick = () => setMaker(true);
$('unitsBtn').onclick = () => {
  miles = !miles;
  setMiles(miles);
  showUnits();
  paintRing();
  load();   // 10 km reaches further than 5 miles
  render();
};
$('placeBtn').onclick = () => pickPlace().then(choose);
$('hereBtn').onclick = () => useCar();
$('backBtn').onclick = back;
$('inBtn').onclick = () => map?.zoomIn({ duration: reduceMotion ? 0 : 250 });
$('outBtn').onclick = () => map?.zoomOut({ duration: reduceMotion ? 0 : 250 });
$('allBtn').onclick = () => { if (map) { before = null; setFollow(false); select(null); map.jumpTo(COUNTRY); } };
$('youBtn').onclick = () => {
  if (!map || !place) return;
  if (watching !== null) setFollow(true);
  map.jumpTo({ center: [place.lon, place.lat], zoom: closeUp() ? map.getZoom() : START_ZOOM });
};
addEventListener('online', () => {
  if (failed) load();
  if (baseRetry) retryBase();
});

// ---------- start ----------

showUnits();
showMaker();
keepAwake(true);

// This app is about where the car is now, so use the car's location whenever
// the browser has already been allowed to share it.
(async () => {
  let granted = false;
  try { granted = (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; } catch {}
  const last = getPlace();
  if (last) setPlace(last);
  if (granted) useCar(true);
  else if (!last) choose(await pickPlace({ required: true }));
})();
