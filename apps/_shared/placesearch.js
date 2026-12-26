// Finds a town, park, lake or mountain by its name, in the lists in
// placenames/ (GeoNames, CC BY 4.0, made by tools/build-placenames.mjs). They
// are split by the first two letters of a name, so a search loads one file from
// this site and asks no other. Once loaded, it works with no connection too.
//
//   await findPlaces('moab ut')
//   -> [{ name: 'Moab', detail: 'Utah, United States', lat: 38.57, lon: -109.55, tz: 'America/Denver' }]

const LETTERS = new Map(Object.entries({ ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h' }));
const SHORT = new Map(Object.entries({ st: 'saint', ste: 'sainte', ft: 'fort', mt: 'mount', n: 'north', s: 'south', e: 'east', w: 'west' }));

// The codes people type after a town, where they aren't how the name begins
const CODES = new Map(('ak alaska|az arizona|ct connecticut|dc district of columbia|ga georgia|hi hawaii|ia iowa|ks kansas|ky kentucky|la louisiana|' +
  'md maryland|mn minnesota|mo missouri|ms mississippi|mt montana|nc north carolina|nd north dakota|nh new hampshire|nj new jersey|nm new mexico|' +
  'nv nevada|ny new york|pa pennsylvania|ri rhode island|sc south carolina|sd south dakota|tn tennessee|tx texas|va virginia|vt vermont|wv west virginia|' +
  'bc british columbia|mb manitoba|nb new brunswick|nl newfoundland|ns nova scotia|nt northwest territories|nu nunavut|pe prince edward island|' +
  'pei prince edward island|qc quebec|sk saskatchewan|yt yukon|nsw new south wales|qld queensland|sa south australia|act australian capital territory|' +
  'uk united kingdom|us united states|usa united states|nz new zealand|uae united arab emirates').split('|').map(c => [c.slice(0, c.indexOf(' ')), c.slice(c.indexOf(' '))]));

// A name as words in plain small letters: "Coeur d'Alene" is coeur dalene, and
// "St. Louis" saint louis
export function words(name) {
  const plain = name.normalize('NFKC').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[ßøæœłđðþıħ]/g, c => LETTERS.get(c)).replace(/['’‘ʻʼ`´]/g, '');
  const list = plain.match(/[\p{L}\p{N}]+/gu) || [];
  return list.map((w, i) => (i < list.length - 1 && SHORT.get(w)) || w);
}

// The file that has the names beginning like this one. Other scripts go by
// blocks of 256 letters.
export const fileOf = key => (/^[a-z0-9]{2}/.test(key) ? key.slice(0, 2) : `_${(key.codePointAt(0) >> 8).toString(16)}`);

const files = new Map();
function load(file) {
  if (!files.has(file)) {
    files.set(file, fetch(`/_shared/placenames/${file}.json`, { signal: AbortSignal.timeout(15000) }).then(async res => {
      if (res.status === 404) return prepare({ areas: [], zones: [], places: [] });   // no name begins like this
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return prepare(await res.json());
    }).catch(e => { files.delete(file); throw e; }));
  }
  return files.get(file);
}

// places: [name, lat, lon, weight, area, zone, key?], in hundredths of a degree.
// The key is what the place is filed under, when that isn't its name: another
// name (Köln), or a later word of its own (Vegas).
export const prepare = ({ areas, zones, places }) => ({
  areas, zones, places,
  keys: places.map(p => p[6] ?? words(p[0]).join('')),
  areaWords: areas.map(a => ` ${words(a).join(' ')}`),
});

// How many letters to change, add, leave out or swap for a to be how b begins
function slips(a, b) {
  let before = [], last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    [before, last] = [last, row];
  }
  return Math.min(...last);
}

// How much a match counts: [the whole key, only its beginning]. The weight it's
// multiplied by is a town's people in hundreds, or something like it. A place's
// own name goes before another it has ("san fran" isn't Quito, San Francisco de
// Quito in full), and that before a later word of it.
const OWN = [30, 1], OTHER = [3, 0.1], LATER = [0.1, 0.1];
function kindOf([name, , , , , , key]) {
  if (key === undefined) return OWN;
  const own = words(name).join('');
  return own.startsWith(key) ? OWN : own.endsWith(key) ? LATER : OTHER;   // Zion National Park is under "zion" too
}

export async function findPlaces(text, read = load) {
  const typed = words(text), whole = typed.join('');
  if (whole.length < 2) return [];
  const { areas, zones, places, keys, areaWords } = await read(fileOf(whole));
  // The last words may say where it is: "springfield il", "paris texas"
  const splits = typed.map((_, i) => ({ head: typed.slice(0, typed.length - i).join(''), where: typed.slice(typed.length - i) }));
  const isIn = (area, where) => where.every(w => areaWords[area].includes(` ${w}`) || (CODES.has(w) && areaWords[area].includes(CODES.get(w))));

  const find = (fits, kinds) => {
    const found = [];
    places.forEach((p, i) => {
      const at = splits.findIndex(s => fits(s.head, keys[i]) && isIn(p[4], s.where));
      if (at < 0) return;
      const kind = kindOf(p), whole = keys[i] === splits[at].head;
      if (kinds.includes(kind)) found.push({ p, rank: (p[3] + 1) * kind[whole ? 0 : 1] * (at && !whole ? 0.1 : 1) });
    });
    return found.sort((a, b) => b.rank - a.rank);
  };
  let found = find((head, key) => key.startsWith(head), [OWN, OTHER, LATER]);
  if (!found.length) {
    // a slip of the finger: one letter off, or two in a long name
    found = find((head, key) => {
      const most = head.length > 7 ? 2 : 1;
      return head.length > 3 && slips(head, key.slice(0, head.length + most)) <= most;
    }, [OWN, OTHER]);
  }

  const seen = new Set(), results = [];
  for (const { p: [name, lat, lon, , area, zone] } of found) {
    const detail = [...new Set(areas[area].split('|'))].filter(a => a && a !== name).join(', ');
    if (seen.has(`${name}|${detail}`)) continue;
    seen.add(`${name}|${detail}`);
    results.push({ name, detail, lat: lat / 100, lon: lon / 100, tz: zones[zone] });
    if (results.length === 12) break;
  }
  return results;
}
