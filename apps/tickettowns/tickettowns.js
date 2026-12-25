// Ticket Towns: how much of the money each US town raises itself comes from
// fines, from what towns told the Census Bureau. The panel compares the towns
// within 25 miles; the map marks those that lean on fines with a white road
// sign. The whole country's amounts load at once, so this site never gets the
// car's exact location.
import { Map as MapView, Marker } from '../planes/maplibre/maplibre-gl.mjs';
import { CLOSE, mapStyle } from './map-style.js';
import { countyAt as stateAt, unpackCounties as unpackStates } from '../policetech/counties.js';
import { STATES } from '../policetech/states.js';
import { getPlace, herePlace, locationError, pickPlace, savePlace } from '../_shared/place.js';
import { setMiles, useMiles } from '../_shared/units.js';
import { fetchBlock } from '../_shared/gamepage.js';

const RETRY = 15_000;
const START_ZOOM = 9, MIN_ZOOM = 1.6, MAX_ZOOM = 14;
const COUNTRY = [[-125, 24.3], [-66.8, 49.6]];
const TICKET = 0.1, LEAST = 50;     // a ticket town: this share from fines, and at least this many thousand dollars
const CROWD = 100;                  // residents a town needs to be ranked by fines per resident
const FIRST = 8;                    // towns listed before "Show all"
const TOP = 40;                     // towns in the whole country's list
const IN_STATE = 5;
const ZOOM_KEY = 'tickettowns.zoom', SORT_KEY = 'tickettowns.sort';
const R = 6371_000, DEG = Math.PI / 180;

// The parts of a town's own revenue, in the order of data/towns.json, and
// their shades in the dollar bar
const PARTS = [['Fines', '#ffffff'], ['Property tax', '#7cc9ac'], ['Sales taxes', '#4fae8a'], ['Other taxes and licenses', '#2f8f6d'],
  ['Water, power and other utilities', '#8fb8d6'], ['Charges for services', '#5f8fb3'], ['Everything else', '#0c2f23']];

const $ = id => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const stateNames = new Map(STATES.map(([code, , name]) => [code, name]));
const codeOf = new Map(STATES.map(([code, fips]) => [fips, code]));

let miles = useMiles();
let place = null;                   // where the car is, or the place picked
let map = null, styled = false, noMap = false, baseRetry = 0;
let you = null, ring = null;        // markers for the car and the open town
let data = null;                    // { towns, tickets, shapes, typical }, once loaded
let failed = false;
let locating = '';                  // what the status line says about finding the car
let sort = ['share', 'each', 'total'].includes(read(SORT_KEY)) ? read(SORT_KEY) : 'share';
let town = null;                    // the town open in the panel, if not the overview
let before = null;                  // the map as it was when a town in the list was tapped, for the way back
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
const WAYS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
function heading(from, to) {
  const y = (to.lon - from.lon) * Math.cos((from.lat + to.lat) / 2 * DEG), x = to.lat - from.lat;
  return WAYS[Math.round(Math.atan2(y, x) / DEG / 45 + 8) % 8];
}
const away = (ref, t) => haversine(ref.lat, ref.lon, t.lat, t.lon);

// Towns are measured to their middle, so tenths would promise too much
function distance(m) {
  const n = Math.round(miles ? m / 1609.344 : m / 1000), unit = miles ? 'mi' : 'km';
  return n < 1 ? `< 1 ${unit}` : `${n.toLocaleString('en-US')} ${unit}`;
}

const isHere = p => /^Here\b/.test(p.name);   // as herePlace() names it
const near = () => (miles ? { m: 25 * 1609.344, text: '25 miles' } : { m: 40_000, text: '40 km' });
const number = n => n.toLocaleString('en-US');
const count = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

function percent(share) {
  const p = share * 100;
  // Just under 10% is rounded down, as on the signs: only a share of 10% says 10
  return p >= 10 ? `${Math.round(p)}%` : p < 0.1 ? '<0.1%' : `${Math.min(9.9, p).toFixed(1)}%`;
}
// Amounts are in thousands of dollars
const cut = (n, digits) => String(+n.toFixed(digits));
function money(k) {
  if (k >= 999_500) return `$${cut(k / 1e6, 2)} billion`;
  return k >= 1000 ? `$${cut(k / 1000, k < 99_950 ? 2 : 0)} million` : `$${number(k * 1000)}`;
}
const shortMoney = k => (k >= 999_500 ? `$${cut(k / 1e6, 1)}B` : k >= 1000 ? `$${cut(k / 1000, k < 99_950 ? 1 : 0)}M` : `$${k}k`);
const dollars = n => (n < 1 ? 'under $1' : `$${number(Math.round(n))}`);

// ---------- the amounts ----------

// These files are big for a weak signal, so one has failed when nothing more
// arrives, however long it takes
const json = async name => JSON.parse(new TextDecoder().decode(await fetchBlock(`data/${name}.json`, false, 1)));

const order = {
  share: (a, b) => b.share - a.share,
  each: (a, b) => b.each - a.each,
  total: (a, b) => b.fines - a.fines,
};

async function load() {
  failed = false;
  renderStatus();
  try {
    const [all, shapes] = await Promise.all([json('towns'), json('states')]);
    const towns = [];
    for (const [state, { counties, towns: list }] of Object.entries(all.states)) {
      for (const [name, county, lat, lon, people, year, fines, policing, ...rest] of list) {
        // A minus (a loss on investments, say) isn't money raised. Counted, the other parts would add up to more than the whole.
        const parts = [fines, ...rest].map(k => Math.max(0, k)), own = parts.reduce((a, b) => a + b, 0), share = fines / own;
        towns.push({ id: towns.length, name, state, county: counties[county], lat, lon, people, year, fines, policing, parts, share, each: people ? fines * 1000 / people : 0, ticket: share >= TICKET && fines >= LEAST });
      }
    }
    // Ranked: the towns whose fines add up to something
    towns.filter(t => t.fines >= LEAST).sort(order.share).forEach((t, i) => { t.rank = i + 1; });
    data = { towns, tickets: towns.filter(t => t.ticket).sort(order.share), shapes: unpackStates(shapes), typical: all.typical };
    paint();
    if (map && !stateHere()) showCountry();
  } catch {
    failed = true;
    setTimeout(load, RETRY);
  }
  render();
}

const stateFor = spot => codeOf.get(stateAt(data.shapes, spot.lat, spot.lon)?.id);
const stateHere = () => place && data && stateFor(place);

// The towns around a spot, the closest first, and the closest ticket town
// anywhere
let lastAround = null;
function around(ref) {
  const key = `${ref.lat},${ref.lon},${miles}`;
  if (lastAround?.key === key) return lastAround;
  const { m } = near(), nearby = [];
  for (const t of data.towns) {
    if (Math.abs(t.lat - ref.lat) > 0.4) continue;
    const d = away(ref, t);
    if (d <= m) nearby.push([d, t]);
  }
  nearby.sort((a, b) => a[0] - b[0]);
  let closest = null, least = Infinity;
  for (const t of data.tickets) {
    const d = away(ref, t);
    if (d < least) { closest = t; least = d; }
  }
  return (lastAround = { key, state: stateFor(ref), nearby: nearby.map(([, t]) => t), closest });
}

// The towns to rank: a handful of tickets can't put a town on top
const ranked = list => list.filter(t => t.fines >= LEAST && (sort !== 'each' || t.people >= CROWD)).sort(order[sort]);

// ---------- the map's own data ----------

// A whole number, so under 10% is rounded down: only a share of 10% says 10
const signName = t => (t.ticket ? `w${Math.round(t.share * 100)}` : `g${Math.floor(t.share * 100)}`);

function paint() {
  if (!styled || !data) return;
  for (const name of new Set(data.towns.map(signName))) if (!map.hasImage(name)) map.addImage(name, sign(name), { pixelRatio: 2 });
  map.getSource('towns').setData({
    type: 'FeatureCollection',
    features: data.towns.map(t => ({ type: 'Feature', properties: { id: t.id, ticket: t.ticket, share: t.share, sign: signName(t) }, geometry: { type: 'Point', coordinates: [t.lon, t.lat] } })),
  });
}

// A small road sign: white for a ticket town, green for the others
function sign(name) {
  const white = name[0] === 'w', text = name.slice(1) === '0' ? '<1' : name.slice(1);
  const w = 68, h = 54, c = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
  const plate = (inset, radius) => { c.beginPath(); c.roundRect(inset, inset, w - 2 * inset, h - 2 * inset, radius); };
  plate(1, 10); c.fillStyle = '#0a1611'; c.fill();
  plate(3, 8); c.fillStyle = white ? '#fff' : '#005a40'; c.fill();
  plate(6.5, 5); c.lineWidth = white ? 3 : 2; c.strokeStyle = white ? '#101010' : '#fff'; c.stroke();
  c.fillStyle = white ? '#101010' : '#fff';
  c.textBaseline = 'alphabetic';
  c.font = '800 28px Overpass, sans-serif';
  const wide = c.measureText(text).width;
  c.font = '800 15px Overpass, sans-serif';
  const left = (w - wide - c.measureText('%').width) / 2;
  c.fillText('%', left + wide + 1, 29);
  c.font = '800 28px Overpass, sans-serif';
  c.fillText(text, left, 37);
  return c.getImageData(0, 0, w, h);
}

// The circle the panel is about
let reachKey = '';
function drawReach(ref) {
  const key = ref ? `${ref.lat},${ref.lon},${miles}` : '';
  if (!styled || key === reachKey) return;
  reachKey = key;
  const points = [];
  if (ref) {
    const d = near().m / R / DEG;
    for (let i = 0; i <= 72; i++) {
      const a = i * 5 * DEG;
      points.push([ref.lon + d * Math.sin(a) / Math.cos(ref.lat * DEG), ref.lat + d * Math.cos(a)]);
    }
  }
  map.getSource('reach').setData({ type: 'FeatureCollection', features: ref ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: points } }] : [] });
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

function limit(share) {
  const text = percent(share).slice(0, -1), b = el('b', { className: text.length > 2 ? 'long' : '' }, text, el('i', { textContent: '%' }));
  return el('div', { className: 'limit' }, el('span', { textContent: 'FINES' }), b);
}
const line = text => el('p', { textContent: text });
const title = text => el('h2', { textContent: text });

function row(t, ref, withState) {
  const what = sort === 'each' ? `${dollars(t.each)} per resident, ${shortMoney(t.fines)}` : `${shortMoney(t.fines)}, ${dollars(t.each)} per resident`;
  const button = el('button', { className: 'row', type: 'button' },
    el('div', { className: `plate${t.ticket ? '' : ' low'}`, textContent: percent(t.share) }),
    el('div', {}, el('b', { textContent: withState ? `${t.name}, ${t.state}` : t.name }), el('span', { textContent: what })),
    el('em', { textContent: ref ? distance(away(ref, t)) : '' }));
  button.onclick = () => {
    before = { center: map.getCenter(), zoom: map.getZoom() };
    openTown(t);
  };
  return button;
}
const board = rows => el('div', { className: 'sign' }, ...rows);

function renderCountry() {
  const top = data.tickets[0];
  $('sum').replaceChildren(limit(top.share), el('div', {},
    line(`of the money ${top.name}, ${top.state} raised itself came from fines. That's the most in the country.`),
    line(`${number(data.tickets.length)} ticket towns got 10% or more this way. A typical town gets ${percent(data.typical)}.`)));
  const titles = { share: 'Most reliant on fines', each: 'Most fines per resident', total: 'Most fines in all' };
  $('list').replaceChildren(title(titles[sort]), board(ranked(data.towns).slice(0, TOP).map(t => row(t, null, true))));
  drawReach(null);
}

function renderAround() {
  const ref = reference(), { state, nearby, closest } = around(ref), { text } = near();
  const who = !ref.you ? 'the map\'s center' : isHere(place) ? 'you' : place.name;
  drawReach(ref);
  if (!state && !nearby.length) {
    $('sum').replaceChildren(el('div', {}, line(`No US towns around ${who}.`), line('This map covers the United States only.')));
    $('list').replaceChildren();
    return;
  }
  const tickets = nearby.filter(t => t.ticket).sort(order.share), top = tickets[0] || [...nearby].sort(order.share)[0];
  const far = `${distance(away(ref, closest))} ${heading(ref, closest)}`;
  if (tickets.length) {
    $('sum').replaceChildren(limit(top.share), el('div', {},
      line(`of the money ${top.name}, ${top.state} raised itself came from fines.`),
      line(`${count(tickets.length, 'ticket town')} within ${text} of ${who}. A typical US town gets ${percent(data.typical)}.`)));
  } else if (top) {
    $('sum').replaceChildren(limit(top.share), el('div', {},
      line(`of the money ${top.name}, ${top.state} raised itself came from fines, the most within ${text} of ${who}.`),
      line(`The closest ticket town is ${closest.name}, ${closest.state}, ${far}.`)));
  } else {
    $('sum').replaceChildren(el('div', {}, line(`No town within ${text} of ${who} reported any fines.`), line(`The closest ticket town is ${closest.name}, ${closest.state}, ${far}.`)));
  }

  const parts = [], many = state !== top?.state || nearby.some(t => t.state !== top.state);
  if (!tickets.length) parts.push(title('Closest ticket town'), board([row(closest, ref, true)]));
  if (nearby.length) {
    const list = [...nearby].sort(order[sort]), shown = showAll ? list : list.slice(0, FIRST);
    parts.push(title('Closest town'), board([row(nearby[0], ref, many)]), title(`Within ${text}`), board(shown.map(t => row(t, ref, many))));
    if (list.length > shown.length) {
      const more = el('button', { className: 'btn more', type: 'button', textContent: `Show all ${number(list.length)}` });
      more.onclick = () => { showAll = true; render(); };
      parts.push(more);
    }
  }
  const home = state ? ranked(data.towns.filter(t => t.state === state)).slice(0, IN_STATE) : [];
  if (home.length > 1) parts.push(title(`Top of ${stateNames.get(state)}`), board(home.map(t => row(t, ref))));
  $('list').replaceChildren(...parts);
}

const whereabouts = t => [t.county, t.state === 'DC' ? '' : stateNames.get(t.state), place && `${distance(away(place, t))} away`].filter(Boolean).join(', ');

function renderTown() {
  const t = town, total = t.parts.reduce((a, b) => a + b, 0), state = stateNames.get(t.state);
  const facts = [], fact = (big, text) => facts.push(el('li', {}, el('b', { textContent: big }), text));
  fact(money(t.fines), `in fines in fiscal year ${t.year}.`);
  if (t.people) fact(dollars(t.each), `for each of its ${count(t.people, 'resident')}. People driving through pay fines too, so this isn't what each resident paid.`);
  if (t.policing > 0) {
    const ratio = t.fines / t.policing;
    fact(money(t.policing), `spent on police and courts. ${ratio >= 1.05 ? `Fines brought in ${ratio < 1.95 ? `${Math.round(ratio * 100)}% of that` : `${cut(ratio, 1)} times that`}.` : `Fines were equal to ${percent(ratio)} of that.`}`);
  }
  if (t.rank) {
    const peers = data.towns.filter(o => o.rank && o.state === t.state), all = data.towns.filter(o => o.rank).length;
    const place = peers.filter(o => o.rank < t.rank).length + 1;
    fact(`No. ${number(t.rank)} of ${number(all)}`, `in the US by share, and no. ${number(place)} of ${number(peers.length)} in ${state}. Only towns with $50,000 or more in fines are ranked.`);
  }
  const bar = el('div', { className: 'dollar' }), list = el('ul', { className: 'parts' });
  bar.setAttribute('aria-hidden', 'true');
  t.parts.forEach((k, i) => {
    if (k <= 0) return;
    const [name, color] = PARTS[i], piece = el('i'), item = el('li', {}, el('span', { textContent: name }), el('span', { textContent: percent(k / total) }));
    piece.style.cssText = `flex: ${k / total} 0 0; --c: ${color}`;
    item.style.setProperty('--c', color);
    bar.append(piece);
    list.append(item);
  });
  $('detail').replaceChildren(
    el('h1', { textContent: t.name }),
    el('p', { className: 'where', textContent: whereabouts(t) }),
    el('div', { className: 'sum' }, limit(t.share), el('div', {},
      line(`of the money ${t.name} raised itself came from fines.`),
      line(`A typical US town gets ${percent(data.typical)}.`))),
    title(`Where its ${money(total)} came from`), bar, list,
    title('The fines'), el('ul', { className: 'facts' }, ...facts),
    el('p', { className: 'fine', textContent: `These are ${t.name}'s answers to the US Census Bureau, which doesn't vouch for any single town's numbers, so they can have mistakes. Money it raised itself leaves out aid from the state and the federal government. Fines are more than traffic tickets: they include parking, code violations, court fees after a conviction and forfeited bail.` }),
  );
}

function renderStatus() {
  const s = $('status');
  s.className = failed || noMap ? 'bad' : '';
  s.textContent = noMap ? 'The map can\'t start on this browser right now. Close other tabs, then open this app again.'
    : failed ? 'Can\'t load the amounts. Trying again.' : locating || (data ? '' : 'Loading the amounts…');
}

// Everything but an open town, which only a tap changes
function render() {
  renderStatus();
  for (const id of ['lowKey', 'lowText']) $(id).hidden = !closeUp();
  // A place picked by name is right on that town's sign, so close up it gets a ring
  you?.getElement().classList.toggle('around', closeUp() && !isHere(place));
  for (const b of $('sorts').children) b.setAttribute('aria-pressed', String(b.dataset.sort === sort));
  $('sorts').hidden = !data;
  if (!map || !data || town) return;
  if (closeUp()) renderAround(); else renderCountry();
}

// Swaps the panel between the overview and an open town
let overviewAt = 0;
function open(next) {
  const scroll = $('scroll');
  if (!town) overviewAt = scroll.scrollTop;
  town = next;
  for (const id of ['head', 'overview']) $(id).hidden = !!town;
  for (const id of ['backHead', 'detail']) $(id).hidden = !town;
  ring?.remove();
  ring = town && new Marker({ element: el('div', { className: 'picked' }) }).setLngLat([town.lon, town.lat]).addTo(map);
  if (town) renderTown(); else render();
  scroll.scrollTop = town ? 0 : overviewAt;
}

function openTown(t) {
  open(t);
  const pt = map.project([t.lon, t.lat]), box = map.getContainer();
  const hidden = pt.x < 30 || pt.y < 30 || pt.x > box.clientWidth - 30 || pt.y > box.clientHeight - 30;
  if (!closeUp() || hidden) go({ center: [t.lon, t.lat], zoom: Math.max(map.getZoom(), START_ZOOM) });
}

// Back to the list as it was left: a tap on a row can take the map far off, and
// from there the list would be about another place
function back() {
  if (before) map.jumpTo(before);
  before = null;
  open(null);
}

function tapAt(point) {
  if (!data) return;
  before = null;
  const reach = 22;
  const found = map.queryRenderedFeatures([[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]], { layers: ['dot', 'ticket-dot', 'town-sign', 'ticket-sign'] });
  let best = null, bestD = Infinity;
  for (const f of found) {
    const t = data.towns[f.properties.id], at = map.project([t.lon, t.lat]);
    const d = Math.hypot(at.x - point.x, at.y - point.y);
    if (d < bestD) { best = t; bestD = d; }
  }
  // Far out, signs are too close together to pick one
  if (!closeUp()) go({ center: best ? [best.lon, best.lat] : map.unproject(point), zoom: Math.max(CLOSE + 1, map.getZoom() + 2.5) });
  else if (best) openTown(best);
  else if (town) open(null);
}

// ---------- map and place ----------

const go = to => (reduceMotion ? map.jumpTo(to) : map.easeTo({ ...to, duration: 500 }));

function showCountry() {
  before = null;
  open(null);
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
  // Also after the style is loaded again. The signs are drawn with the app's font.
  map.on('style.load', async () => {
    await document.fonts.load('800 28px Overpass').catch(() => {});
    styled = true;
    reachKey = '';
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
  if (!map) startMap();
  else {
    you.setLngLat([p.lon, p.lat]);
    if (!town) map.jumpTo(atPlace());
    else {
      // The car's location can arrive while someone reads about a town. That
      // stays open and in view, and Back leads to the car.
      before = atPlace();
      $('detail').querySelector('.where').textContent = whereabouts(town);
    }
  }
  if (map && data && !town && !stateHere()) showCountry();
  render();
}

const atPlace = () => ({ center: [place.lon, place.lat], zoom: closeUp() ? map.getZoom() : START_ZOOM });

// The picker. A fix still on its way must not replace what's picked there.
async function choose(options) {
  const p = await pickPlace(options);
  if (!p) return;
  asked++;
  locating = '';
  if (town) open(null);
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
$('sorts').onclick = e => {
  const next = e.target.closest('button')?.dataset.sort;
  if (!next) return;
  sort = next;
  write(SORT_KEY, sort);
  render();
};
$('placeBtn').onclick = () => choose();
$('hereBtn').onclick = () => useCar();
$('backBtn').onclick = back;
$('inBtn').onclick = () => map?.zoomIn({ duration: reduceMotion ? 0 : 250 });
$('outBtn').onclick = () => map?.zoomOut({ duration: reduceMotion ? 0 : 250 });
$('allBtn').onclick = () => { if (map) showCountry(); };
$('youBtn').onclick = () => { if (map && place) { before = null; open(null); map.jumpTo(atPlace()); } };
addEventListener('online', () => { if (baseRetry) retryBase(); });

// ---------- start ----------

showUnits();
render();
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
