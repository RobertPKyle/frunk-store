// Police Tech Near You: which surveillance technology the police around the car
// are on record as using, from the Atlas of Surveillance. The panel counts the
// kinds used by agencies within 10 miles and by the county's and the state's.
// The map shades counties when zoomed out and marks each town close up. The
// whole country's index loads at once, so this site never gets the car's
// exact location.
import { Map as MapView, Marker } from '../planes/maplibre/maplibre-gl.mjs';
import { amount, CLOSE, COLORS, countyFill, mapStyle } from './map-style.js';
import { countyAt, unpackCounties } from './counties.js';
import { KINDS } from './kinds.js';
import { countyName, stateOf } from './states.js';
import { getPlace, herePlace, locationError, pickPlace, savePlace } from '../_shared/place.js';
import { setMiles, useMiles } from '../_shared/units.js';
import { qr } from '../_shared/qr.js';
import { fetchBlock } from '../_shared/gamepage.js';

const RETRY = 15_000;
const START_ZOOM = 10, MIN_ZOOM = 1.6, MAX_ZOOM = 15;
const COUNTRY = [[-125, 24.3], [-66.8, 49.6]];
const FIRST = 8;                    // nearby agencies listed before "Show all"
const TOP = 30;                     // agencies in the whole country's list
const ZOOM_KEY = 'policetech.zoom';
const R = 6371_000, DEG = Math.PI / 180;
const LOCAL = 0, COUNTY = 1, STATE = 2;   // an agency's level

const $ = id => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

let miles = useMiles();
let place = null;                   // where the car is, or the place picked
let map = null, styled = false, noMap = false, baseRetry = 0;
let you = null, ring = null;        // markers for the car and the chosen town
let data = null;                    // { places, agencies, counties }, once loaded
let failed = false;
let locating = '';                  // what the status line says about finding the car
let picked = -1;                    // the kind of technology picked, or -1 for all
let town = null, agency = null;     // what's open in the panel, if not the overview
let before = null;                  // the map as it was when an agency in the list was tapped, for the way back
let showAll = false;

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

// Agencies are placed at their town's center, so tenths would promise too much
function distance(m) {
  const n = Math.round(miles ? m / 1609.344 : m / 1000), unit = miles ? 'mi' : 'km';
  return n < 1 ? `under 1 ${unit}` : `${n.toLocaleString('en-US')} ${unit}`;
}

const isHere = p => /^Here\b/.test(p.name);   // as herePlace() names it
const near = () => (miles ? { m: 10 * 1609.344, text: '10 miles' } : { m: 16_000, text: '16 km' });
const number = n => n.toLocaleString('en-US');
const agencies = n => `${number(n)} ${n === 1 ? 'agency' : 'agencies'}`;
const bits = mask => { let n = 0; for (; mask; mask &= mask - 1) n++; return n; };
const has = a => picked < 0 || a.mask & 1 << picked;
const capital = s => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- the records ----------

// These files are big for a weak signal, so one has failed when nothing more
// arrives, however long it takes
const json = async name => JSON.parse(new TextDecoder().decode(await fetchBlock(`data/${name}.json`, false, 1)));

async function load() {
  failed = false;
  renderStatus();
  try {
    const [index, shapes] = await Promise.all([json('index'), json('counties')]);
    const places = index.places.map(([name, state, lat, lon]) => ({ name, state, lat, lon, agencies: [] }));
    const list = index.agencies.map(([name, at, level, county, mask], id) => {
      const a = { id, name, place: places[at], level, county, mask, kinds: bits(mask) };
      a.place.agencies.push(a);
      return a;
    });
    for (const p of places) p.agencies.sort((a, b) => b.kinds - a.kinds || a.name.localeCompare(b.name));
    data = { places, agencies: list, counties: unpackCounties(shapes) };
    $('asOf').textContent = `, as of ${new Date(`${index.at}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
    paint();
    if (map && !countyHere()) showCountry();
  } catch {
    failed = true;
    setTimeout(load, RETRY);
  }
  render();
}

// What each agency's records say, by state
const texts = new Map();
function details(state) {
  if (!texts.has(state)) texts.set(state, json(state).catch(e => { texts.delete(state); throw e; }));
  return texts.get(state);
}

const countyHere = () => place && data && countyAt(data.counties, place.lat, place.lon);

// The agencies around a spot: those based nearby, then the county's and the
// state's, however far off their offices are
let lastAround = null;
function around(ref) {
  const key = `${ref.lat},${ref.lon},${miles}`;
  if (lastAround?.key === key) return lastAround;
  const { m } = near(), county = countyAt(data.counties, ref.lat, ref.lon);
  const nearby = [], countys = [], states = [];
  for (const a of data.agencies) {
    if (county && a.level === COUNTY && a.county === county.id) countys.push(a);
    else if (county && a.level === STATE && a.county.slice(0, 2) === county.id.slice(0, 2)) states.push(a);
    // another state's agencies don't police this one, even with their office next door
    else if (a.level !== STATE && Math.abs(a.place.lat - ref.lat) < 0.2) {
      const d = haversine(ref.lat, ref.lon, a.place.lat, a.place.lon);
      if (d <= m) nearby.push([d, a]);
    }
  }
  nearby.sort((a, b) => a[0] - b[0] || b[1].kinds - a[1].kinds);
  const most = (a, b) => b.kinds - a.kinds || a.name.localeCompare(b.name);
  return (lastAround = { key, county, nearby: nearby.map(([, a]) => a), countys: countys.sort(most), states: states.sort(most) });
}

// ---------- the map's own data ----------

// k is how many kinds are on record, t0 to t11 how many agencies have each
function tally(list) {
  const props = {};
  let mask = 0;
  for (const a of list) {
    mask |= a.mask;
    for (let i = 0; i < KINDS.length; i++) if (a.mask & 1 << i) props[`t${i}`] = (props[`t${i}`] || 0) + 1;
  }
  return { ...props, k: bits(mask) };
}

function paint() {
  if (!styled || !data) return;
  const byCounty = new Map();
  for (const a of data.agencies) {
    if (a.level === STATE) continue;   // a state's agencies would light up the capital's county
    if (!byCounty.has(a.county)) byCounty.set(a.county, []);
    byCounty.get(a.county).push(a);
  }
  map.getSource('counties').setData({
    type: 'FeatureCollection',
    features: data.counties.map(c => ({ type: 'Feature', properties: tally(byCounty.get(c.id) || []), geometry: { type: 'MultiPolygon', coordinates: c.polygons } })),
  });
  map.getSource('towns').setData({
    type: 'FeatureCollection',
    features: data.places.map((p, i) => ({ type: 'Feature', properties: { i, ...tally(p.agencies) }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })),
  });
  paintKind();
}

// Only what's drawn for the kind picked changes, not the shapes
function paintKind() {
  if (!styled) return;
  map.setPaintProperty('county', 'fill-opacity', countyFill(picked));
  const some = picked < 0 ? null : ['has', `t${picked}`];
  map.setFilter('dot', some);
  map.setFilter('marker', some);
  map.setLayoutProperty('marker', 'text-field', ['to-string', amount(picked)]);
  map.setLayoutProperty('marker', 'symbol-sort-key', ['-', 0, amount(picked)]);
}

// The outline of the county the panel is about
let outlined = null;
function outline(county) {
  if (!styled || outlined === county) return;
  outlined = county;
  map.getSource('mine').setData({ type: 'FeatureCollection', features: county ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: county.polygons.flat() } }] : [] });
}

function tent() {
  const w = 60, h = 48, c = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
  c.beginPath();
  c.moveTo(11, 3);
  c.lineTo(w - 11, 3);
  c.lineTo(w - 3, h - 3);
  c.lineTo(3, h - 3);
  c.closePath();
  c.lineJoin = 'round';
  c.lineWidth = 4;
  c.strokeStyle = '#101820';
  c.stroke();
  c.fillStyle = COLORS.mark;
  c.fill();
  return c.getImageData(0, 0, w, h);
}

// ---------- the panel ----------

const closeUp = () => map && map.getZoom() >= CLOSE;

// The panel is about the car while it's on the map, and the map's center after that
function reference() {
  if (place) {
    const pt = map.project([place.lon, place.lat]), box = map.getContainer();
    if (pt.x >= 0 && pt.y >= 0 && pt.x <= box.clientWidth && pt.y <= box.clientHeight) return { lat: place.lat, lon: place.lon, you: true };
  }
  const c = map.getCenter();
  return { lat: c.lat, lon: ((c.lng + 540) % 360) - 180, you: false };
}

const tiles = KINDS.map((kind, i) => {
  const count = el('em'), button = el('button', { className: 'kind', type: 'button' });
  button.innerHTML = kind.icon;
  button.append(count, el('span', { textContent: kind.tile }));
  button.onclick = () => pick(picked === i ? -1 : i);
  $('kinds').append(button);
  return { button, count };
});

function renderKinds(list) {
  $('kinds').classList.toggle('picking', picked >= 0);
  tiles.forEach(({ button, count }, i) => {
    const n = list.filter(a => a.mask & 1 << i).length;
    button.classList.toggle('on', n > 0);
    button.setAttribute('aria-pressed', String(i === picked));
    button.setAttribute('aria-label', `${KINDS[i].tile}: ${n ? agencies(n) : 'none on record'}`);
    count.textContent = n ? (n < 1000 ? n : `${(n / 1000).toFixed(1)}k`) : '';
  });
  $('about').hidden = picked < 0;
  $('about').textContent = picked < 0 ? '' : KINDS[picked].about;
}

// from says which town an agency is in, for lists that aren't about one county or town
function row(a, ref, from) {
  const where = a.level === STATE ? stateOf(a.county).name : a.level === COUNTY && !from ? countyOf(a) : `${a.place.name}, ${a.place.state}`;
  const far = ref && a.level !== STATE ? `${distance(haversine(ref.lat, ref.lon, a.place.lat, a.place.lon))}, ` : '';
  const what = KINDS.filter((_, i) => a.mask & 1 << i).map(k => k.tile.toLowerCase()).join(', ');
  const button = el('button', { className: 'row', type: 'button' },
    el('div', { className: 'tent', textContent: a.kinds }),
    el('div', {}, el('b', { textContent: a.name }), ...(town ? [] : [el('span', { textContent: capital(far + where) })]), el('span', { textContent: capital(what) })));
  button.onclick = () => openAgency(a);
  return button;
}

const shapeOf = id => data.counties.find(c => c.id === id);
function countyOf(a) {
  const shape = shapeOf(a.county);
  return shape ? `${countyName(shape.id, shape.name)}, ${a.place.state}` : a.place.state;
}

const heading = text => el('h2', { textContent: text });
const none = text => el('p', { className: 'none', textContent: text });
const BLANK = 'That can mean nobody has looked into it, not that it isn\'t used.';

function renderCountry() {
  const list = data.agencies.filter(has);
  $('count').textContent = number(list.length);
  $('sumTop').textContent = picked < 0 ? 'US police agencies on record' : `US agencies on record with ${KINDS[picked].text}`;
  $('sumNote').textContent = 'Tap the map to see one area up close.';
  renderKinds(data.agencies);
  const top = [...list].sort((a, b) => b.kinds - a.kinds || a.name.localeCompare(b.name)).slice(0, TOP);
  $('list').replaceChildren(heading('Most kinds on record'), ...top.map(a => row(a, null, true)));
  outline(null);
}

function renderAround() {
  const ref = reference(), { county, nearby, countys, states } = around(ref), { text } = near();
  const everyone = [...nearby, ...countys, ...states];
  const kinds = bits(everyone.reduce((mask, a) => mask | a.mask, 0));
  const name = !ref.you ? 'the map\'s center' : isHere(place) ? 'you' : place.name;
  renderKinds(everyone);
  outline(county);
  if (!county && !nearby.length) {
    $('count').textContent = '–';
    $('sumTop').textContent = `No records around ${name}`;
    $('sumNote').textContent = 'The records cover the United States only.';
    $('list').replaceChildren();
    return;
  }
  const state = county ? stateOf(county.id).name : '', full = county && countyName(county.id, county.name);
  if (picked < 0) {
    $('count').textContent = kinds;
    $('sumTop').textContent = `of ${KINDS.length} kinds of police tech on record around ${name}`;
  } else {
    const n = everyone.filter(has).length;
    $('count').textContent = n;
    $('sumTop').textContent = `${n === 1 ? 'agency' : 'agencies'} around ${name} on record with ${KINDS[picked].text}`;
  }
  $('sumNote').textContent = `Agencies within ${text}${full ? `, ${full}'s and the state's` : ''}`;

  const parts = [], close = nearby.filter(has), shown = showAll ? close : close.slice(0, FIRST);
  const section = (title, list, empty) => {
    if (!list.length && !empty) return;
    parts.push(heading(title), ...(list.length ? list.map(a => row(a, ref)) : [none(empty)]));
  };
  section(`Within ${text}`, shown, `None on record. ${BLANK}`);
  if (close.length > shown.length) {
    const more = el('button', { className: 'btn more', type: 'button', textContent: `Show all ${number(close.length)}` });
    more.onclick = () => { showAll = true; render(); };
    parts.push(more);
  }
  section(full, countys.filter(has));
  section(state, states.filter(has));
  $('list').replaceChildren(...parts);
}

function renderTown() {
  const list = town.agencies.filter(has);
  $('detail').replaceChildren(
    el('h1', { textContent: `${town.name}, ${town.state}` }),
    el('p', { className: 'where', textContent: `${agencies(list.length)} based here${picked < 0 ? '' : ` on record with ${KINDS[picked].text}`}` }),
    ...list.map(a => row(a, null, true)),
  );
}

// A source can't be opened here: the hub doesn't let apps open other sites. So
// each one shows a code for a phone.
function source([name, year, link]) {
  const text = `${name}${year ? `, ${year}` : ''}`;
  if (!link) return el('p', { className: 'fine', textContent: `Source: ${text}` });
  const button = el('button', { className: 'btn src', type: 'button', textContent: `Source: ${text}` });
  button.setAttribute('aria-expanded', 'false');
  let code = null;
  button.onclick = () => {
    button.setAttribute('aria-expanded', String(!code));
    if (code) { code.remove(); code = null; return; }
    const box = el('div');
    const { hostname } = new URL(link);
    code = el('div', { className: 'code' }, box, el('span', { textContent: `Scan to read it on your phone: ${hostname.replace(/^www\./, '')}` }));
    button.after(code);
    // No room for a very long address in a code this size
    qr(box, link, 240).catch(() => { box.remove(); code?.replaceChildren(link); });
    code.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  };
  return button;
}

function whereabouts(a) {
  const covers = a.level === STATE ? stateOf(a.county).name : a.level === COUNTY ? countyOf(a) : '';
  const far = place && a.level !== STATE ? `, ${distance(haversine(place.lat, place.lon, a.place.lat, a.place.lon))} away` : '';
  return `${covers ? `Covers ${covers}. ` : ''}Based in ${a.place.name}, ${a.place.state}${far}. ${a.kinds} of ${KINDS.length} kinds on record.`;
}

async function renderAgency() {
  const a = agency, section = $('detail');
  const body = el('div', {}, none('Loading the records…'));
  section.replaceChildren(el('h1', { textContent: a.name }), el('p', { className: 'where', textContent: whereabouts(a) }), body);
  let entries;
  try {
    entries = (await details(a.place.state))[a.id];
  } catch {
    const again = el('button', { className: 'btn', type: 'button', textContent: 'Try again' });
    again.onclick = () => renderAgency();
    body.replaceChildren(none('Can\'t load the records. Check the connection.'), again);
    return;
  }
  if (agency !== a) return;   // another one was opened meanwhile
  const groups = KINDS.map((kind, i) => [kind, entries.filter(e => e[0] === i)]).filter(([, list]) => list.length);
  if (picked >= 0) groups.sort(([x], [y]) => (y === KINDS[picked]) - (x === KINDS[picked]));
  body.replaceChildren(...groups.map(([kind, list]) => {
    const icon = el('i');
    icon.innerHTML = kind.icon;
    return el('article', { className: 'entry' }, el('h3', {}, icon, kind.tile), el('p', { className: 'fine', textContent: kind.about }),
      ...list.flatMap(([, vendor, text, sources]) => [
        el('p', { textContent: text }),
        ...(vendor ? [el('p', { className: 'fine', textContent: `Vendor: ${vendor}` })] : []),
        ...sources.map(source),
      ]));
  }), el('p', { className: 'fine', textContent: 'Researchers and volunteers logged this from news and public records. It may have changed since, and the agency may use tools that aren\'t on record.' }));
}

function renderStatus() {
  const s = $('status');
  s.className = failed || noMap ? 'bad' : '';
  s.textContent = noMap ? 'The map can\'t start on this browser right now. Close other tabs, then open this app again.'
    : failed ? 'Can\'t load the records. Trying again.' : locating || (data ? '' : 'Loading the records…');
}

function renderLegend() {
  const close = closeUp(), kind = KINDS[picked];
  $('key').className = close ? 'tent' : '';
  $('keyText').textContent = close
    ? (kind ? `Agencies with ${kind.text}` : 'Kinds of tech on record in a town')
    : (kind ? `Agencies with ${kind.text}, by county` : `Kinds of tech on record, 0 to ${KINDS.length}, by county`);
}

// Everything but an open town or agency, which only a tap changes
function render() {
  renderStatus();
  renderLegend();
  // A place picked by name is right on that town's marker, so close up it gets a ring
  you?.getElement().classList.toggle('around', closeUp() && !isHere(place));
  if (!map || !data || town || agency) return;
  if (closeUp()) renderAround(); else renderCountry();
}

function pick(kind) {
  picked = kind;
  showAll = false;
  paintKind();
  render();
}

// Swaps the panel between the overview and an open town or agency
let overviewAt = 0;
function open(nextTown, nextAgency) {
  const was = town || agency, scroll = $('scroll');
  if (!was) overviewAt = scroll.scrollTop;
  town = nextTown;
  agency = nextAgency;
  const inside = !!(town || agency);
  for (const id of ['head', 'overview']) $(id).hidden = inside;
  for (const id of ['backHead', 'detail']) $(id).hidden = !inside;
  ring?.remove();
  ring = null;
  const spot = agency?.place || town;
  if (spot) ring = new Marker({ element: el('div', { className: 'picked' }) }).setLngLat([spot.lon, spot.lat]).addTo(map);
  if (agency) renderAgency(); else if (town) renderTown(); else render();
  scroll.scrollTop = inside ? 0 : overviewAt;
}

function openAgency(a) {
  if (!town && !agency) before = { center: map.getCenter(), zoom: map.getZoom() };
  open(town, a);
  const pt = map.project([a.place.lon, a.place.lat]), box = map.getContainer();
  const hidden = pt.x < 30 || pt.y < 30 || pt.x > box.clientWidth - 30 || pt.y > box.clientHeight - 30;
  if (!closeUp() || hidden) go({ center: [a.place.lon, a.place.lat], zoom: Math.max(map.getZoom(), START_ZOOM) });
}

// Back to the list as it was left: a tap on a row can take the map far off, and
// from there the list would be about another place
function back() {
  if (agency && town) { open(town, null); return; }
  if (before) map.jumpTo(before);
  before = null;
  open(null, null);
}

function tapAt(point) {
  if (!data) return;
  before = null;
  if (!closeUp()) { go({ center: map.unproject(point), zoom: Math.max(CLOSE + 1, map.getZoom() + 2.5) }); return; }
  const reach = 22;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: ['dot', 'marker'] });
  let best = null, bestD = Infinity;
  for (const f of found) {
    const p = data.places[f.properties.i], at = map.project([p.lon, p.lat]);
    const d = Math.hypot(at.x - point.x, at.y - point.y);
    if (d < bestD) { best = p; bestD = d; }
  }
  const list = best ? best.agencies.filter(has) : [];
  if (list.length === 1) open(null, list[0]); else open(list.length ? best : null, null);
}

// ---------- map and place ----------

const go = to => (reduceMotion ? map.jumpTo(to) : map.easeTo({ ...to, duration: 500 }));

function showCountry() {
  before = null;
  open(null, null);
  map.fitBounds(COUNTRY, { padding: 10, animate: false });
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
    outlined = null;
    if (!map.hasImage('marker')) map.addImage('marker', tent(), { pixelRatio: 2 });
    paint();
    render();
  });
  map.on('click', e => tapAt(e.point));
  map.on('dragstart', () => { before = null; });
  map.on('moveend', () => {
    if (closeUp()) write(ZOOM_KEY, map.getZoom().toFixed(2));
    render();
  });
  // The base map's index not arriving would leave it blank for good, so ask again
  map.on('error', e => {
    if (baseRetry || !/openfreemap\.org\/planet/.test(e.error?.url || e.error?.message || '')) return;
    baseRetry = setTimeout(retryBase, 30_000);
  });
  you = new Marker({ element: el('div', { className: 'you' }) }).setLngLat([place.lon, place.lat]).addTo(map);
}

function setPlace(p) {
  if (!p) return;
  place = p;
  before = null;
  showAll = false;
  $('placeBtn').textContent = p.name;
  // The car's location can arrive while someone reads about an agency. That
  // stays open and in view, and Back leads to the car.
  const reading = !!(town || agency);
  if (!map) startMap();
  else {
    you.setLngLat([p.lon, p.lat]);
    if (!reading) map.jumpTo(atPlace());
    else {
      before = atPlace();
      if (agency) $('detail').querySelector('.where').textContent = whereabouts(agency);
    }
  }
  if (map && data && !reading && !countyHere()) showCountry();
  render();
}

const atPlace = () => ({ center: [place.lon, place.lat], zoom: closeUp() ? map.getZoom() : START_ZOOM });

// The picker. A fix still on its way must not replace what's picked there.
async function choose(options) {
  const p = await pickPlace(options);
  if (!p) return;
  asked++;
  locating = '';
  if (town || agency) open(null, null);
  setPlace(p);
}

// At start (quiet), a car with no fix stays on the saved place; a tap on Here
// opens the picker instead
let asked = 0;
function useCar(quiet) {
  if (!navigator.geolocation) { choose({ required: !place }); return; }
  const mine = ++asked;
  locating = 'Finding this car…';
  renderStatus();
  navigator.geolocation.getCurrentPosition(({ coords: { latitude, longitude } }) => {
    if (mine !== asked) return;
    locating = '';
    const p = herePlace(latitude, longitude);
    savePlace(p);
    setPlace(p);
  }, err => {
    if (mine !== asked) return;
    locating = '';
    renderStatus();
    if (!quiet || !place) choose({ required: !place, note: locationError(err) });
  }, { timeout: 12_000, maximumAge: 60_000 });
}

function showUnits() {
  $('unitsBtn').textContent = miles ? 'mi' : 'km';
  $('unitsBtn').setAttribute('aria-label', miles ? 'Distances in miles. Switch to kilometres' : 'Distances in kilometres. Switch to miles');
}

$('unitsBtn').onclick = () => {
  miles = !miles;
  setMiles(miles);
  showUnits();
  render();
};
$('placeBtn').onclick = () => choose();
$('hereBtn').onclick = () => useCar();
$('backBtn').onclick = back;
$('inBtn').onclick = () => map?.zoomIn({ duration: reduceMotion ? 0 : 250 });
$('outBtn').onclick = () => map?.zoomOut({ duration: reduceMotion ? 0 : 250 });
$('allBtn').onclick = () => { if (map) showCountry(); };
$('youBtn').onclick = () => { if (map && place) { before = null; open(null, null); map.jumpTo(atPlace()); } };
addEventListener('online', () => { if (baseRetry) retryBase(); });

// ---------- start ----------

showUnits();
load();

// This app is about where the car is now, so use the car's location whenever
// the browser has already been allowed to share it.
(async () => {
  let granted = false;
  try { granted = (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; } catch {}
  const saved = getPlace();
  if (saved) setPlace(saved);
  if (granted) useCar(true);
  else if (!saved) choose({ required: true });
})();
