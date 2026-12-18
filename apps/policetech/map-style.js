// The map: streets at dusk, with the records on it in the yellow of the
// numbered markers police set beside evidence. Far out, each county is filled
// by how much is on record there; close up, each town has a marker. It leaves
// out buildings and points of interest to spare the car's GPU.

const name = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
const GROUND = '#18222d', HALO = '#101820', MARK = '#ffd60a';
export const COLORS = { mark: MARK, ink: '#14110a' };
export const CLOSE = 7.5;    // from this zoom on, each town has its own marker

const road = (id, classes, minzoom, width, color) => ({
  id, type: 'line', source: 'base', 'source-layer': 'transportation', minzoom,
  filter: ['match', ['get', 'class'], classes, true, false],
  layout: { 'line-cap': 'round', 'line-join': 'round' },
  paint: { 'line-color': color, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], ...width] },
});

const label = (id, cls, minzoom, maxzoom, size, color, extra = {}) => ({
  id, type: 'symbol', source: 'base', 'source-layer': 'place', minzoom, maxzoom,
  filter: ['==', ['get', 'class'], cls],
  layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': size, 'text-max-width': 8, ...extra },
  paint: { 'text-color': color, 'text-halo-color': HALO, 'text-halo-width': 1.4 },
});

// What depends on the kind picked (-1 for all): a county or town has k, how
// many kinds are on record, and t0 to t11, how many agencies have each kind.
export const amount = kind => ['coalesce', ['get', kind < 0 ? 'k' : `t${kind}`], 0];
export function countyFill(kind) {
  const n = amount(kind);
  const shade = ['case', ['==', n, 0], 0, kind < 0
    ? ['interpolate', ['linear'], n, 1, 0.07, 10, 0.8]
    : ['interpolate', ['linear'], ['ln', n], 0, 0.14, 3.4, 0.8]];
  return ['interpolate', ['linear'], ['zoom'], CLOSE - 0.5, shade, CLOSE + 1, 0];
}

const nothing = { type: 'FeatureCollection', features: [] };

export const mapStyle = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
    counties: { type: 'geojson', data: nothing, tolerance: 0.5 },
    mine: { type: 'geojson', data: nothing },
    towns: { type: 'geojson', data: nothing },
  },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': GROUND } },
    { id: 'county', type: 'fill', source: 'counties', maxzoom: CLOSE + 1, paint: { 'fill-color': MARK, 'fill-opacity': countyFill(-1), 'fill-antialias': false } },
    { id: 'county-line', type: 'line', source: 'counties', minzoom: 4.5, paint: { 'line-color': '#8fa3b5', 'line-opacity': 0.22, 'line-width': 0.7 } },
    {
      id: 'water', type: 'fill', source: 'base', 'source-layer': 'water',
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: { 'fill-color': '#0b1118' },
    },
    road('street', ['minor', 'service'], 13, [13, 0.6, 17, 7], '#273441'),
    road('road', ['secondary', 'tertiary'], 10, [10, 0.5, 13, 1.6, 17, 11], '#2d3b49'),
    road('road-main', ['primary'], 8, [8, 0.5, 13, 2.2, 17, 13], '#354554'),
    road('road-big', ['motorway', 'trunk'], 6, [6, 0.5, 8, 1, 13, 3.2, 17, 16], '#465869'),
    {
      id: 'border', type: 'line', source: 'base', 'source-layer': 'boundary',
      filter: ['<=', ['coalesce', ['get', 'admin_level'], 99], 4],
      paint: { 'line-color': '#7c90a2', 'line-width': 0.9 },
    },
    { id: 'mine', type: 'line', source: 'mine', minzoom: CLOSE, paint: { 'line-color': '#eef2f5', 'line-opacity': 0.6, 'line-width': 1.6, 'line-dasharray': [4, 3] } },
    label('state', 'state', 3.4, 7, 11, '#c3cfd9', { 'text-transform': 'uppercase', 'text-letter-spacing': 0.1 }),
    label('village', 'village', 11, 15, 11.5, '#8b9bab'),
    label('town', 'town', 8.5, 15, 12.5, '#a5b4c2', { 'text-offset': [0, 1.6] }),
    label('city', 'city', 5.5, 14, 14, '#dbe3ea', { 'text-offset': [0, 1.6] }),
    // Markers that would overlap are left out until there's room, so each town
    // also has a dot that's always there
    {
      id: 'dot', type: 'circle', source: 'towns', minzoom: CLOSE,
      paint: { 'circle-color': MARK, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7.5, 1.6, 11, 3.5], 'circle-stroke-color': HALO, 'circle-stroke-width': 0.8 },
    },
    {
      id: 'marker', type: 'symbol', source: 'towns', minzoom: CLOSE,
      layout: {
        'icon-image': 'marker', 'icon-size': ['interpolate', ['linear'], ['zoom'], 7.5, 0.72, 11, 1], 'icon-padding': 1,
        'text-field': ['to-string', amount(-1)], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 7.5, 11, 11, 15], 'text-padding': 0,
        'symbol-sort-key': ['-', 0, amount(-1)],
      },
      paint: { 'text-color': COLORS.ink },
    },
  ],
};
