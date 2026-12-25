// Road Trip Postcard: turns where the car is into a vintage postcard. The QR
// code holds the card's details, and the phone page draws its own copy, so no
// server stores anything. See card.js.
import { PALETTES, STYLES, drawCard, encode, loadFonts, loadMap, loadRidges } from './card.js';
import { loadForecast } from '../_shared/forecast.js';
import { qr } from '../_shared/qr.js';
import { getPlace, herePlace, locationError, pickPlace, savePlace } from '../_shared/place.js';
import { townAt } from '../_shared/town.js';

const SETTINGS_KEY = 'postcard.settings';
const LINES = ['Wish you were here', 'Made it!', 'Charging up', 'Camping tonight', 'Road trip!', 'Having a great time', 'Greetings from the road'];
const MAX_NAME = 28, MAX_LINE = 42;
const WAIT = 12_000;     // past this, the card goes ahead without what's still on its way
const NO_NAME = 'No connection for the town\'s name. You can type your own.';

const $ = id => document.getElementById(id);
const card = $('card');
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};

const saved = { style: 'g', line: LINES[0], ...store.get(SETTINGS_KEY) };
const spec = {
  lat: 0, lon: 0, name: '', area: '', line: saved.line, style: Object.hasOwn(STYLES, saved.style) ? saved.style : 'g',
  palette: 'day', temp: '', weather: null, date: '',
};
let place = null;
let names = [];          // what this spot could be called
let areas = new Map();   // name -> the state that goes with it; '' -> for a name of your own
let nameChosen = false;  // from the list
let customName = false, customLine = !LINES.includes(saved.line) && !!saved.line, paletteChosen = false;
let mapImage = null, mapKey = '', ridges = null, ridgesKey = '';
let token = 0;
let lookedUp = true;     // false: the town's name or the weather didn't arrive
let nextCheck = 0;       // when the weather is due to be asked for again

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function save() { store.set(SETTINGS_KEY, { style: spec.style, line: spec.line }); }
function setStatus(text) { $('status').textContent = text; }

// ---------- drawing and the QR code ----------

let drawQueued = false;
function redraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    if (!spec.name) return;
    drawCard(card, spec, { mapImage, ridges });
  });
}

let qrTimer = 0;
function updateCode() {
  clearTimeout(qrTimer);
  qrTimer = setTimeout(() => {
    if (!spec.name) return;
    qr($('qr'), `${location.origin}/postcard/view.html#${encode(spec)}`, 152).catch(() => setStatus('Can\'t make the QR code. Check the connection.'));
  }, 150);
}

function changed() {
  redraw();
  updateCode();
  loadAssets();
}

// The Greetings look needs the map and the poster needs the skyline. Each is
// fetched only when that look is showing. What arrives is dropped only if
// another spot was chosen meanwhile: choosing the same one again doesn't
// fetch it again, so it still has to count.
async function loadAssets() {
  const key = `${spec.lat.toFixed(2)},${spec.lon.toFixed(2)}`;
  if (spec.style === 'g' && mapKey !== key) {
    mapKey = key;
    mapImage = null;
    setStatus('Drawing the map…');
    try {
      const image = await loadMap(+spec.lat.toFixed(2), +spec.lon.toFixed(2));
      if (mapKey !== key) return;
      mapImage = image;
      setStatus('');
      redraw();
    } catch (e) {
      if (mapKey !== key) return;
      mapKey = '';
      setStatus('Can\'t load the map. The card still works without it.');
    }
  } else if (spec.style === 'p' && ridgesKey !== key) {
    ridgesKey = key;
    ridges = null;
    try {
      const rows = await loadRidges(+spec.lat.toFixed(2), +spec.lon.toFixed(2));
      if (ridgesKey !== key) return;
      ridges = rows;
      redraw();
    } catch (e) {
      if (ridgesKey !== key) return;
      ridgesKey = '';
    }
  }
}

// ---------- about this spot ----------

// The name people would use, then wider ones. The street address isn't asked
// for: a town is all a postcard needs.
async function lookUpNames(p) {
  const list = [], areas = new Map();
  if (!/^Here\b/.test(p.name)) list.push(p.name);
  let ok = false;
  try {
    const here = await townAt(p.lat, p.lon);
    for (const n of [...here.towns, here.area, here.country]) if (n && !list.includes(n)) list.push(n);
    areas.set('', here.area || here.country);
    here.towns.forEach((n, i) => areas.set(n, here.areas[i] || here.country));
    for (const n of [here.area, here.country]) areas.set(n, '');   // a state or a country goes alone
    ok = true;
  } catch {}
  return { list: list.filter(n => n.length <= MAX_NAME), areas, ok };
}

function setName(name) {
  spec.name = name;
  spec.area = areas.get(name) ?? areas.get('') ?? '';
}

// The same forecast Weather uses (and the same 1 km cell, so often the CDN's
// copy); only its "now" goes on the stamp
const lookUpWeather = p => loadForecast(p, { signal: AbortSignal.timeout(WAIT) });

// Follows Weather's °F/°C choice; until then, the US uses °F
function useFahrenheit() {
  const units = store.get('weather.units');
  return units ? units === 'us' : /-US$/.test(navigator.language);
}

// A palette to suit the hour where the car is
function paletteFor(hour, isDay) {
  if (!isDay) return 'night';
  if (hour < 9) return 'dawn';
  if (hour >= 17) return 'sunset';
  return 'day';
}

function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

async function setPlace(p) {
  if (!p) return;
  place = p;
  const mine = ++token;
  $('placeBtn').textContent = p.name;
  spec.lat = p.lat;
  spec.lon = p.lon;
  spec.date = localDate();
  spec.temp = '';
  spec.weather = null;
  customName = nameChosen = false;
  names = /^Here\b/.test(p.name) || p.name.length > MAX_NAME ? [] : [p.name];
  areas = new Map();
  setName(names[0] || 'The Open Road');
  renderNames();
  changed();
  await lookUp(p, mine);
}

// The town's name and the weather. Run again when a connection comes back; a
// name someone chose or typed stays.
async function lookUp(p, mine) {
  const [found, weather] = await Promise.all([lookUpNames(p), lookUpWeather(p).catch(() => null)]);
  if (mine !== token) return;
  lookedUp = found.ok && !!weather;
  names = found.list;
  areas = found.areas;
  setName(names[0] && !customName && !nameChosen ? names[0] : spec.name);
  if (!found.ok && !names.length) setStatus(NO_NAME);
  else if ($('status').textContent === NO_NAME) setStatus('');
  useWeather(weather);
  renderNames();
  renderLooks();
  changed();
}

function useWeather(weather) {
  const c = weather?.current;
  if (!c) return;
  const f = useFahrenheit();
  spec.temp = `${Math.round(f ? c.temperature_2m * 9 / 5 + 32 : c.temperature_2m)}°${f ? 'F' : 'C'}`;
  spec.weather = c.weather_code;
  // Its time string is local to the spot, which matters for a picked place far away
  spec.date = (c.time || '').slice(0, 10) || spec.date;
  if (!paletteChosen) spec.palette = paletteFor(+(c.time || '').slice(11, 13), !!c.is_day);
  nextCheck = Date.now() + 3600_000;
}

// Left open overnight, a card would still have yesterday's date and weather
setInterval(async () => {
  if (!place || document.hidden || Date.now() < nextCheck) return;
  nextCheck = Date.now() + 600_000;   // with no answer, the next try is in ten minutes
  const mine = token, weather = await lookUpWeather(place).catch(() => null);
  if (!weather || mine !== token) return;
  useWeather(weather);
  renderLooks();
  changed();
}, 60_000);

async function choose(options) {
  const p = await pickPlace(options);
  if (!p) return;
  asked++;
  setPlace(p);
}

// At start, a car with no fix yet uses the saved place. A tap on Here asks.
// A place picked meanwhile wins over a location that arrives late.
let asked = 0;
function useCar(quiet) {
  if (!navigator.geolocation) { choose(); return; }
  const mine = ++asked;
  $('placeBtn').textContent = 'Finding this car…';
  navigator.geolocation.getCurrentPosition(
    pos => {
      if (mine !== asked) return;
      const p = herePlace(pos.coords.latitude, pos.coords.longitude);
      savePlace(p);
      setPlace(p);
    },
    err => {
      if (mine !== asked) return;
      $('placeBtn').textContent = place?.name || 'Set location';
      const had = quiet === true && (place || getPlace());
      if (had) setPlace(had);
      else choose({ required: !place, note: locationError(err) });
    },
    { timeout: 12000, maximumAge: 60_000 },
  );
}

// ---------- choices ----------

function chip(text, pressed, onclick) {
  const b = el('button', { className: 'chip', type: 'button', textContent: text });
  b.setAttribute('aria-pressed', String(pressed));
  b.onclick = onclick;
  return b;
}

// Picking "Type your own" swaps the chip for a text box
function typeBox(value, max, label, onInput) {
  const input = el('input', { className: 'type', type: 'text', value, maxLength: max, enterKeyHint: 'done' });
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => onInput(input.value));
  return input;
}

function renderNames() {
  const box = $('names');
  const parts = names.map(n => chip(n, !customName && spec.name === n, () => {
    customName = false;
    nameChosen = true;
    setName(n);
    renderNames();
    changed();
  }));
  if (customName) {
    const input = typeBox(spec.name, MAX_NAME, 'Name on the card', value => {
      if (!value.trim()) return;
      setName(value);
      changed();
    });
    parts.push(input);
    box.replaceChildren(...parts);
    input.focus();
    return;
  }
  parts.push(chip('Type your own', false, () => { customName = true; renderNames(); }));
  box.replaceChildren(...parts);
}

function renderLines() {
  const box = $('lines');
  const parts = LINES.map(line => chip(line, !customLine && spec.line === line, () => {
    customLine = false;
    spec.line = line;
    save();
    renderLines();
    changed();
  }));
  parts.push(chip('No message', !customLine && !spec.line, () => {
    customLine = false;
    spec.line = '';
    save();
    renderLines();
    changed();
  }));
  if (customLine) {
    const input = typeBox(spec.line, MAX_LINE, 'Message on the card', value => {
      spec.line = value;
      save();
      changed();
    });
    box.replaceChildren(input, ...parts);
    box.scrollLeft = 0;
    return;
  }
  parts.unshift(chip('Type your own', false, () => { customLine = true; spec.line = ''; renderLines(); box.querySelector('input').focus(); }));
  box.replaceChildren(...parts);
}

function renderLooks() {
  const parts = [];
  for (const [key, name] of Object.entries(STYLES)) {
    parts.push(chip(name, spec.style === key, () => {
      spec.style = key;
      save();
      renderLooks();
      changed();
    }));
  }
  parts.push(el('i', { className: 'gap' }));
  for (const [key, pal] of Object.entries(PALETTES)) {
    parts.push(chip(pal.name, spec.palette === key, () => {
      spec.palette = key;
      paletteChosen = true;
      renderLooks();
      changed();
    }));
  }
  $('looks').replaceChildren(...parts);
}

$('placeBtn').onclick = () => choose();
$('hereBtn').onclick = () => useCar();
addEventListener('online', () => {
  if (!place) return;
  if (!lookedUp) lookUp(place, token);
  loadAssets();
});

// ---------- start ----------

renderLines();
renderLooks();

(async () => {
  await loadFonts();
  // This app is about where the car is now, so use the car's location whenever
  // the browser has already been allowed to share it.
  let granted = false;
  try { granted = (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; } catch {}
  const had = getPlace();
  if (granted) useCar(true);
  else if (had) setPlace(had);
  else choose({ required: true });
})();
