// The mountain, bottom to top: seven zones of scrap, about 260 m. Every piece
// is a convex shape; `kind` is how render.js draws it and `mat` how it behaves:
//   grip   steel, concrete: holds the cable
//   slick  glass: the cable glances off, and the car slides
//   tire   holds the cable, throws the car back
//   weak   rust: holds the cable for about a second
// tools/test-cableclimb.mjs climbs it with a bot after every change, so
// moving a piece can't leave a gap nobody can cross.

const rad = d => d * Math.PI / 180;

export const ZONES = [
  { y: 0, name: 'Scrapyard', hue: 24 },
  { y: 36, name: 'Tire Towers', hue: 350 },
  { y: 72, name: 'Container Canyon', hue: 200 },
  { y: 112, name: 'Sign Alley', hue: 145 },
  { y: 150, name: 'Solar Farm', hue: 220 },
  { y: 188, name: 'Rust Bridge', hue: 14 },
  { y: 224, name: 'Wind Farm', hue: 185 },
];

export function buildLevel() {
  const bodies = [], posts = [];
  const add = (kind, mat, pts, extra = {}) => { bodies.push({ kind, mat, pts, ...extra }); return bodies.at(-1); };

  // a box by its middle and its top, turned by rot degrees about its middle
  const box = (kind, mat, x, top, w, h, { rot = 0, ...extra } = {}) => {
    const c = Math.cos(rad(rot)), s = Math.sin(rad(rot)), y = top - h / 2;
    const pts = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([a, b]) => [x + a * c - b * s, y + a * s + b * c]);
    return add(kind, mat, pts, { x, y, w, h, rot, ...extra });
  };
  const container = (x, top, color, o = {}) => box('container', 'grip', x, top, o.w || 6, o.h || 2.5, { color, ...o });
  const cube = (x, top, color, o = {}) => box('cube', 'grip', x, top, o.w || 1.9, o.h || 1.2, { color, ...o });
  const girder = (x, top, w, o = {}) => box('girder', 'grip', x, top, w, o.h || 0.65, o);
  const plank = (x, top, w, o = {}) => box('plank', 'grip', x, top, w, 0.45, o);
  const glass = (x, top, w, o = {}) => box('glass', 'slick', x, top, w, o.h || 0.35, o);
  const rust = (x, top, w, o = {}) => box('rust', 'weak', x, top, w, o.h || 0.5, o);
  const round = (kind, mat, x, y, r, o = {}) => {
    const n = o.n || 16;
    return add(kind, mat, Array.from({ length: n }, (_, i) => [x + r * Math.cos(2 * Math.PI * (i + 0.5) / n), y + r * Math.sin(2 * Math.PI * (i + 0.5) / n)]), { x, y, r, ...o });
  };
  const tire = (x, y, r = 1.1, o) => round('tire', 'tire', x, y, r, o);
  // the start of a zone: its name on a post, and where a checkpoint puts the car
  const post = (x, y) => posts.push({ x, y, zone: posts.length });

  // ---------- 0 Scrapyard ----------
  box('ground', 'grip', 0, 0, 40, 8);
  post(-10.5, 0);
  cube(-7.9, 1.2, 'white', { w: 1.6 }); container(-4.1, 2.5, 'red');
  cube(5.4, 1.2, 'blue'); cube(7.5, 1.2, 'yellow'); cube(6.5, 2.4, 'white');
  container(5, 7, 'teal');
  cube(6.6, 8.2, 'red');
  container(-4.8, 11, 'yellow');
  tire(-9.4, 9.6, 1);
  container(4, 15.4, 'blue', { w: 5 });
  girder(-3.4, 19.4, 5);
  cube(-4.4, 20.6, 'teal');
  container(5.2, 23.4, 'red', { rot: 4 });
  box('bus', 'grip', -5.4, 27.6, 8, 2.6);
  girder(2.6, 31.4, 4.4);

  // ---------- 1 Tire Towers ----------
  container(-5, 36, 'white', { w: 7 });
  post(-7.2, 36);
  tire(3.4, 37.4, 1.3); tire(3.8, 40, 1.3);
  plank(5.4, 43, 4);
  tire(-6.4, 41.4, 1.2); tire(-6, 43.8, 1.2);
  plank(-4.6, 47, 3.6);
  tire(1, 49.6, 1.3);
  plank(6.4, 50.8, 3.6);
  tire(8.6, 53.4, 1.2);
  tire(-1.8, 53.2, 1.2);
  plank(-6, 55.4, 3.6);
  tire(-8.8, 58, 1.2);
  tire(1.8, 58, 1.5);
  plank(5.6, 60.6, 3.4);
  tire(-2.8, 62.4, 1.2);
  plank(-6.6, 64.8, 3.2);
  tire(3.4, 66, 1.2);
  girder(-0.6, 69, 3.4);

  // ---------- 2 Container Canyon: a shaft, open at the bottom ----------
  container(5.4, 73, 'orange', { w: 6.4 });
  post(7.4, 73);
  girder(3.4, 77.4, 2.6);
  const L = -6.4, Rt = 6.4;   // the walls' middles: 6.8 m of air between them
  const walls = ['blue', 'red', 'white', 'teal', 'yellow', 'orange', 'blue', 'red', 'teal', 'white', 'orange', 'blue'];
  for (let i = 0; i < 12; i++) container(L - 0.3 + (i % 3) * 0.3, 78.5 + i * 2.55, walls[i]);
  for (let i = 0; i < 9; i++) container(Rt + 0.2 - (i % 2) * 0.4, 84 + i * 2.55 + 2.55, walls[(i + 5) % 12]);
  plank(-3, 80.4, 1.8);
  plank(2.9, 85.2, 1.9);
  glass(-3.35, 87.6, 0.3, { h: 3.2 });
  plank(-3, 90.6, 1.7);
  glass(3.3, 93.6, 0.3, { h: 3.2 });
  plank(2.9, 95.8, 1.8);
  plank(-3, 100.6, 1.8);
  plank(2.9, 105, 1.8);
  // the right wall has a glass roof, tilted into the shaft
  glass(6.6, 109.4, 6.6, { rot: 13 });
  box('hook', 'grip', 0, 108.6, 1.6, 0.8, { move: { ax: 2.2, period: 6 } });

  // ---------- 3 Sign Alley ----------
  girder(-5.4, 112, 7);
  post(-7.6, 112);
  box('board', 'grip', 4.4, 116.4, 5.4, 2.4, { text: 'TURN BACK' });
  girder(7.8, 119.6, 3);
  box('board', 'grip', -0.6, 122, 5, 1.8, { text: 'EXIT 121' });
  girder(-7.6, 124.8, 3.4);
  box('board', 'grip', -1.4, 128.6, 4, 2.2, { text: 'STILL HERE?' });
  girder(4.6, 131.8, 3);
  box('board', 'grip', 8.6, 136, 3.4, 2, { text: 'OOPS AHEAD' });
  girder(2.4, 139, 2.4);
  box('hook', 'grip', -2.6, 142.4, 1.8, 0.8, { move: { ax: 2.4, period: 7 } });
  girder(-8, 144.4, 3.6);

  // ---------- 4 Solar Farm ----------
  girder(0, 150, 6);
  post(-2, 150);
  glass(6.4, 153, 4.4, { rot: 16 }); girder(9.4, 155, 2);
  glass(-5.8, 155, 4.4, { rot: -16 }); girder(-9, 156.6, 1.8);
  girder(-0.4, 157.8, 2.6);
  glass(4, 161.4, 4.4, { rot: 14 });
  girder(-6.4, 162.6, 2.4);
  glass(-1.8, 166.4, 4, { rot: -14 });
  girder(4.6, 167.4, 2);
  glass(8.6, 171, 3.6, { rot: -20 });
  girder(-2.4, 171.8, 2);
  glass(-7.6, 174.6, 4, { rot: 18 });
  girder(4, 176.4, 2.2);
  glass(0, 179.6, 3.4, { rot: 12 });
  girder(-5, 181.6, 2.2);
  girder(2.4, 184.6, 2);

  // ---------- 5 Rust Bridge ----------
  container(-5.6, 188.6, 'orange', { w: 5.4 });
  post(-7.2, 188.6);
  rust(1.4, 192.4, 3); girder(6.8, 193.6, 2.4);
  rust(1.6, 197.4, 2.6); girder(-4.4, 198.6, 2.2);
  rust(-9, 201.4, 2.6); rust(0.8, 202.8, 2.4);
  girder(6, 204.2, 2.2);
  rust(1.6, 208.2, 2.4); rust(-3.4, 210.4, 2.4);
  girder(-8.2, 211.6, 2.2);
  rust(-2.8, 215.6, 2.4); rust(2.8, 217.2, 2.4);
  girder(7.4, 218.4, 2.2);

  // ---------- 6 Wind Farm ----------
  container(0.6, 224, 'white', { w: 5 });
  post(-1, 224);
  box('mast', 'slick', 7.6, 240, 0.9, 16); box('nacelle', 'grip', 7.2, 241.6, 3, 1.6);
  girder(5.2, 228.4, 1.8);
  girder(-5.4, 230.6, 2.2);
  box('hook', 'grip', 0.4, 233.8, 1.6, 0.8, { move: { ax: 3, period: 7 } });
  box('mast', 'slick', -7.8, 251, 0.9, 16); box('nacelle', 'grip', -7.4, 252.6, 3, 1.6);
  girder(-4.6, 238.4, 1.8);
  girder(1.4, 243.8, 1.8);
  box('hook', 'grip', 2.6, 248.4, 1.6, 0.8, { move: { ay: 1.6, period: 6 } });
  girder(-2.4, 254.6, 2);
  box('summit', 'grip', 4.6, 260, 6.4, 1.6);

  const winds = [
    { y0: 226, y1: 244, push: 5, period: 9 },
    { y0: 244, y1: 258, push: -5.5, period: 8 },
  ];
  // the charger at the top: reach it and the climb is won
  return { bodies, posts, winds, top: { x: 6.4, y: 260 } };
}
