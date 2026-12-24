// Bomb Arena's four lots: where the walls stand, where crates may go, and
// what's special about each, with the few numbers the rules and the bots
// share. No page code, so the checks can load it in node.
//
// A map is 11 rows of 13:
//   .  open, may get a crate      #  wall, nothing breaks it
//   _  open, never a crate        1-4  a car's starting spot
//   < > ^ v  conveyor belt        a b  tunnel mouths, in pairs with the same letter

export const W = 13, H = 11, CELLS = W * H;
export const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];   // up, right, down, left
export const UP = 0, RIGHT = 1, DOWN = 2, LEFT = 3;

export const FUSE = 150, FLAME = 32;   // a bomb's fuse and its fire, in ticks of 1/60 s
export const ITEM = { BOMB: 1, RANGE: 2, SPEED: 3, KICK: 4, PIERCE: 5, SHIELD: 6, GREMLIN: 7 };

export const at = (x, y) => y * W + x;
export const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H;

export const ARENAS = [
  {
    id: 'lot', name: 'Charger Lot', note: 'The classic grid. A good place to start.',
    crates: 0.8,
    map: [
      '1_........._2',
      '_#.#.#.#.#.#_',
      '.............',
      '.#.#.#.#.#.#.',
      '.............',
      '.#.#.#.#.#.#.',
      '.............',
      '.#.#.#.#.#.#.',
      '.............',
      '_#.#.#.#.#.#_',
      '3_........._4',
    ],
  },
  {
    id: 'wash', name: 'Car Wash', note: 'Belts carry cars and bombs along.',
    crates: 0.75,
    map: [
      '1_........._2',
      '_#.#.#.#.#.#_',
      '..>>>>>>>>v..',
      '.#^#.#.#.#v#.',
      '..^.......v..',
      '.#^#.#.#.#v#.',
      '..^.......v..',
      '.#^#.#.#.#v#.',
      '..^<<<<<<<<..',
      '_#.#.#.#.#.#_',
      '3_........._4',
    ],
  },
  {
    id: 'tunnels', name: 'Tunnel Town', note: 'Drive into a tunnel and come out of its twin.',
    crates: 0.75,
    map: [
      '1_....#...._2',
      '_#.#.###.#.#_',
      '..a_....._b..',
      '.#_#.#.#_#.#.',
      '....#...#....',
      '##...._....##',
      '....#...#....',
      '.#_#.#.#_#.#.',
      '..b_....._a..',
      '_#.#.###.#.#_',
      '3_....#...._4',
    ],
  },
  {
    id: 'desert', name: 'Desert Stop', note: 'Few walls and long blasts. Nowhere to hide.',
    crates: 0.62,
    start: { range: 3 },
    map: [
      '1_........._2',
      '_..#.....#.._',
      '..#...#...#..',
      '....#...#....',
      '.#.........#.',
      '...#.._..#...',
      '.#.........#.',
      '....#...#....',
      '..#...#...#..',
      '_..#.....#.._',
      '3_........._4',
    ],
  },
];

// A map read into arrays the rules use
export function readArena(id) {
  const a = ARENAS.find(x => x.id === id) || ARENAS[0];
  const wall = new Uint8Array(CELLS), crateOk = new Uint8Array(CELLS);
  const belt = new Int8Array(CELLS).fill(-1), tunnel = new Int16Array(CELLS).fill(-1);
  const starts = [], mouths = {};
  a.map.forEach((row, y) => {
    if (row.length !== W) throw new Error(`${a.id} row ${y} is ${row.length} wide`);
    [...row].forEach((ch, x) => {
      const c = at(x, y);
      if (ch === '#') wall[c] = 1;
      else if (ch === '.') crateOk[c] = 1;
      else if ('^>v<'.includes(ch)) belt[c] = '^>v<'.indexOf(ch);
      else if (ch >= '1' && ch <= '4') starts[ch - 1] = { x, y };
      else if (ch !== '_') (mouths[ch] ||= []).push(c);
    });
  });
  for (const [p, q] of Object.values(mouths)) { tunnel[p] = q; tunnel[q] = p; }
  return { ...a, wall, crateOk, belt, tunnel, starts };
}

// The order blocks fall in once time is up: around the edge, then inwards
export const SPIRAL = (() => {
  const out = [];
  let x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1;
  while (x0 <= x1 && y0 <= y1) {
    for (let x = x0; x <= x1; x++) out.push(at(x, y0));
    for (let y = y0 + 1; y <= y1; y++) out.push(at(x1, y));
    if (y1 > y0) for (let x = x1 - 1; x >= x0; x--) out.push(at(x, y1));
    if (x1 > x0) for (let y = y1 - 1; y > y0; y--) out.push(at(x0, y));
    x0++; y0++; x1--; y1--;
  }
  return out;
})();
