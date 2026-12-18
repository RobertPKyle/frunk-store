// The map: back roads at night, dark green and quiet, so the signs on it stand
// out as road signs do in headlights. Towns that lean on fines have a white
// sign, from any distance. The others have a small green one, close up only.
// It leaves out buildings and points of interest to spare the car's GPU.

const name = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
const HALO = '#0a1611';
export const CLOSE = 7.5;    // from this zoom on, every town is on the map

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

const nothing = { type: 'FeatureCollection', features: [] };
const signs = (id, size, extra) => ({
  id, type: 'symbol', source: 'towns',
  layout: { 'icon-image': ['get', 'sign'], 'icon-size': ['interpolate', ['linear'], ['zoom'], ...size], 'icon-padding': 1, 'symbol-sort-key': ['-', 0, ['get', 'share']] },
  ...extra,
});

export const mapStyle = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
    reach: { type: 'geojson', data: nothing },
    towns: { type: 'geojson', data: nothing },
  },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': '#14231c' } },
    {
      id: 'water', type: 'fill', source: 'base', 'source-layer': 'water',
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: { 'fill-color': '#0b1714' },
    },
    road('street', ['minor', 'service'], 13, [13, 0.6, 17, 7], '#24382e'),
    road('road', ['secondary', 'tertiary'], 10, [10, 0.5, 13, 1.6, 17, 11], '#2b4236'),
    road('road-main', ['primary'], 7.5, [7.5, 0.5, 13, 2.2, 17, 13], '#365243'),
    road('road-big', ['motorway', 'trunk'], 5, [5, 0.5, 8, 1.2, 13, 3.2, 17, 16], '#4b6b5a'),
    {
      id: 'border', type: 'line', source: 'base', 'source-layer': 'boundary',
      filter: ['<=', ['coalesce', ['get', 'admin_level'], 99], 4],
      paint: { 'line-color': '#6d8c7c', 'line-width': 0.9 },
    },
    { id: 'reach', type: 'line', source: 'reach', minzoom: 6, paint: { 'line-color': '#ffffff', 'line-opacity': 0.4, 'line-width': 1.3, 'line-dasharray': [4, 4] } },
    label('state', 'state', 3.4, 7, 11, '#a9c2b5', { 'text-transform': 'uppercase', 'text-letter-spacing': 0.1 }),
    label('village', 'village', 11, 15, 11.5, '#86a294', { 'text-offset': [0, 1.7] }),
    label('town', 'town', 9, 15, 12.5, '#a3bcaf', { 'text-offset': [0, 1.7] }),
    label('city', 'city', 5.5, 14, 14, '#dfeae4', { 'text-offset': [0, 1.7] }),
    // Signs that would overlap wait until there's room, so each town also has a
    // dot that's always there
    {
      id: 'dot', type: 'circle', source: 'towns', minzoom: CLOSE, filter: ['!', ['get', 'ticket']],
      paint: { 'circle-color': '#4fae8a', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7.5, 1.3, 11, 3], 'circle-stroke-color': HALO, 'circle-stroke-width': 0.6 },
    },
    {
      id: 'ticket-dot', type: 'circle', source: 'towns', filter: ['get', 'ticket'],
      paint: { 'circle-color': '#ffffff', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 1.7, 8, 3.4], 'circle-stroke-color': HALO, 'circle-stroke-width': 0.8 },
    },
    signs('town-sign', [8.5, 0.62, 12, 0.9], { minzoom: 8.5, filter: ['!', ['get', 'ticket']] }),
    signs('ticket-sign', [3, 0.62, 8, 0.95, 12, 1.15], { filter: ['get', 'ticket'] }),
  ],
};
