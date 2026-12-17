// The base map, as an infrared camera sees a street at night: black ground,
// gray roads and no color, so the cameras are the only color on it. It leaves
// out buildings and points of interest to spare the car's GPU.

const name = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
const INK = '#17181b', HALO = '#101113';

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

const FLOCK = '#ff5347', OTHER = '#ffc24d';
export const COLORS = { flock: FLOCK, other: OTHER };
export const CLOSE = 8;      // from this zoom on, each camera has its own dot

const nothing = { type: 'FeatureCollection', features: [] };
const byMaker = ['case', ['get', 'f'], FLOCK, OTHER];

export const mapStyle = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
    grid: { type: 'geojson', data: nothing },
    ring: { type: 'geojson', data: nothing },
    cams: { type: 'geojson', data: nothing },
  },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': INK } },
    {
      id: 'water', type: 'fill', source: 'base', 'source-layer': 'water',
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: { 'fill-color': '#0a0b0c' },
    },
    road('street', ['minor', 'service'], 13, [13, 0.6, 17, 7], '#2b2d31'),
    road('road', ['secondary', 'tertiary'], 10, [10, 0.5, 13, 1.6, 17, 11], '#34373c'),
    road('road-main', ['primary'], 8, [8, 0.5, 13, 2.2, 17, 13], '#3f4348'),
    road('road-big', ['motorway', 'trunk'], 4, [4, 0.4, 8, 1, 13, 3.2, 17, 16], '#54595f'),
    {
      id: 'border', type: 'line', source: 'base', 'source-layer': 'boundary',
      filter: ['<=', ['coalesce', ['get', 'admin_level'], 99], 4],
      paint: { 'line-color': '#5c6167', 'line-width': 0.8, 'line-dasharray': [3, 2] },
    },
    {
      id: 'road-name', type: 'symbol', source: 'base', 'source-layer': 'transportation_name', minzoom: 12.5,
      layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11.5 },
      paint: { 'text-color': '#a3a8ae', 'text-halo-color': HALO, 'text-halo-width': 1.4 },
    },
    // Zoomed out: one dot for each square that has cameras, bigger for more
    {
      id: 'grid', type: 'circle', source: 'grid', maxzoom: CLOSE,
      paint: {
        'circle-color': byMaker, 'circle-opacity': 0.5,
        'circle-radius': ['interpolate', ['linear'], ['zoom'],
          2.6, ['interpolate', ['linear'], ['ln', ['get', 'n']], 0, 0.6, 6, 2.6],
          8, ['interpolate', ['linear'], ['ln', ['get', 'n']], 0, 2.5, 6, 14]],
      },
    },
    { id: 'ring', type: 'line', source: 'ring', minzoom: CLOSE, paint: { 'line-color': '#f3f4ef', 'line-opacity': 0.45, 'line-width': 1.2, 'line-dasharray': [4, 4] } },
    // The way each camera points. How far a camera can read isn't known, so
    // the cone shows direction only and keeps one size on screen.
    {
      id: 'cone', type: 'symbol', source: 'cams', minzoom: 11.5, filter: ['has', 'd'],
      layout: {
        'icon-image': ['case', ['get', 'f'], 'cone-flock', 'cone-other'], 'icon-anchor': 'bottom', 'icon-rotate': ['get', 'd'],
        'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.4, 14, 0.9, 17, 1.6],
      },
    },
    {
      id: 'dot', type: 'circle', source: 'cams', minzoom: CLOSE, filter: ['!', ['has', 'd']],
      paint: {
        'circle-color': byMaker, 'circle-stroke-color': HALO,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 1.8, 12, 4, 17, 8],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 0.3, 12, 1.2],
      },
    },
    label('village', 'village', 11, 15, 11.5, '#8d9298'),
    label('town', 'town', 8.5, 15, 12.5, '#a3a8ae'),
    label('city', 'city', 5, 14, 14, '#d4d7da'),
    label('state', 'state', 4, 7, 11, '#7d8288', { 'text-transform': 'uppercase', 'text-letter-spacing': 0.1 }),
  ],
};
