// Where every card goes, in pixels inside the board, for the board's size and
// the state of the game. The page only slides cards to where this says, so
// nothing here reads or writes the page.
//
// Cards are as big as the width allows, but no taller than lets a long column
// fit at its usual spacing. A column longer still closes up, down to the
// strip at the top of each face-up card that shows its rank and suit (the
// top quarter of the card in cards.js), and only past that do cards shrink.
import { ROW, COL } from './pyramid.js';
import { free } from './tripeaks.js';

const PAD = 8;
const RATIO = 1.4;            // cards.js draws cards 5:7
const MAX_W = 128;            // past this a card only looks clumsy
const UP = 0.3, UP_MIN = 0.25;          // face-up spacing in a column, as a share of card height
const DOWN = 0.12, DOWN_MIN = 0.06;     // face-down spacing
const ROW_GAP = 0.14;                   // between the top row and the columns

const round = Math.round;

// Card width that fits `cols` cards and gaps across, and `rows` card heights down
function fit(W, H, cols, rows, gapShare = 0.1) {
  const byWidth = (W - 2 * PAD) / (cols + (cols - 1) * gapShare);
  const byHeight = (H - 2 * PAD) / rows / RATIO;
  return Math.max(18, Math.floor(Math.min(byWidth, byHeight, MAX_W)));
}
const gapFor = (cw, share = 0.1) => Math.max(3, round(cw * share));

function base(cw) {
  return { cw, ch: cw * RATIO, cards: [], slots: [], rects: {}, labels: [] };
}

// A squared-up pile. Cards two or more under the top can't be seen, so
// they're hidden: nothing to paint, and no stacked shadows.
function stack(L, s, pile, x, y) {
  const p = s.piles[pile];
  p.forEach((id, i) => L.cards.push({ id, pile, i, x: round(x), y: round(y), z: i + 1, up: true, hide: i < p.length - 2 }));
}
function rect(L, pile, x, y, w = L.cw, h = L.ch) {
  L.rects[pile] = { x, y, w, h };
}

// ---------- Klondike, Spider and FreeCell: a top row over columns ----------

// How tall a column is, in card heights, at the given spacing
const columnRows = (n, down, up, downStep) => (n ? 1 + down * downStep + Math.max(0, n - down - 1) * up : 1);

// The steps down a column in whole pixels, so every strip keeps its share
// once on screen: the usual spacing, or closed up as far as the index strips
// allow when the column is long. fits: whether it then stays on the board.
function steps(n, down, ch, room) {
  const ups = Math.max(0, n - down - 1);
  let up = round(UP * ch), dn = round(DOWN * ch);
  if (down * dn + ups * up > room) {
    up = Math.max(Math.ceil(UP_MIN * ch), ups ? Math.floor((room - down * dn) / ups) : up);
    if (down * dn + ups * up > room && down) dn = Math.max(Math.ceil(DOWN_MIN * ch), Math.floor((room - ups * up) / down));
  }
  return { up, dn, fits: down * dn + ups * up <= room };
}

function columnGame(s, W, H, cfg) {
  const { cols, tableau } = cfg;
  const topOf = ch => round(PAD + ch * (1 + ROW_GAP));
  const roomFor = ch => H - PAD - topOf(ch) - ch;
  // tall enough for the usual long column at the usual spacing, then a
  // pixel smaller at a time until the longest column now fits closed up
  let cw = fit(W, H, cols, 1 + ROW_GAP + columnRows(cfg.usual[0] + cfg.usual[1], cfg.usual[0], UP, DOWN));
  while (cw > 18 && !tableau.every(t => steps(s.piles[t].length, s.down[t] || 0, cw * RATIO, roomFor(cw * RATIO)).fits)) cw--;
  const L = base(cw);
  const { ch } = L;
  const gap = gapFor(cw);
  const x0 = (W - cols * cw - (cols - 1) * gap) / 2;
  const colX = c => round(x0 + c * (cw + gap));
  const y1 = topOf(ch);
  cfg.top(L, colX, PAD);

  tableau.forEach((t, c) => {
    const x = colX(c), p = s.piles[t], down = s.down[t] || 0;
    const { up, dn } = steps(p.length, down, ch, roomFor(ch));
    let y = y1;
    p.forEach((id, i) => {
      L.cards.push({ id, pile: t, i, x, y, z: i + 1, up: i >= down });
      y += i < down ? dn : up;
    });
    L.slots.push({ pile: t, x, y: y1, kind: cfg.emptyKind || 'col' });
    // a drop anywhere down the column counts
    rect(L, t, x, y1, cw, H - y1);
  });
  return L;
}

function klondike(s, W, H) {
  return columnGame(s, W, H, {
    cols: 7,
    tableau: ['t0', 't1', 't2', 't3', 't4', 't5', 't6'],
    usual: [6, 8],
    emptyKind: 'king',
    top(L, colX, y) {
      const { cw } = L;
      const stockX = colX(0), wasteX = colX(1);
      stack(L, s, 'stock', stockX, y);
      for (const c of L.cards) c.up = false;
      L.slots.push({ pile: 'stock', x: stockX, y, kind: s.piles.waste.length ? 'stock' : 'spent' });
      rect(L, 'stock', stockX, y);
      // the waste: the last cards turned fan out to the right, when turning three
      const w = s.piles.waste;
      const fan = s.opt === 3 ? Math.min(3, Math.max(1, s.k.fan || 0), w.length) : 1;
      const step = round(cw * 0.26);
      w.forEach((id, i) => {
        const k = i - (w.length - fan);
        L.cards.push({ id, pile: 'waste', i, x: wasteX + (k > 0 ? k * step : 0), y, z: i + 1, up: true, hide: k < -1 });
      });
      L.slots.push({ pile: 'waste', x: wasteX, y, kind: 'waste' });
      rect(L, 'waste', wasteX, y, cw + 2 * step);
      ['f0', 'f1', 'f2', 'f3'].forEach((f, k) => {
        stack(L, s, f, colX(3 + k), y);
        L.slots.push({ pile: f, x: colX(3 + k), y, kind: 'found' });
        rect(L, f, colX(3 + k), y);
      });
    },
  });
}

function spider(s, W, H) {
  return columnGame(s, W, H, {
    cols: 10,
    tableau: ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'],
    usual: [5, 9],
    top(L, colX, y) {
      const { cw } = L;
      // the stock in its deals, ten cards each, side by side
      const deals = s.piles.stock.length / 10;
      const step = round(cw * 0.16);
      s.piles.stock.forEach((id, i) => {
        L.cards.push({ id, pile: 'stock', i, x: colX(0) + Math.floor(i / 10) * step, y, z: i + 1, up: false, hide: i % 10 < 8 });
      });
      L.slots.push({ pile: 'stock', x: colX(0), y, kind: 'spent' });
      rect(L, 'stock', colX(0), y, cw + 4 * step);
      if (deals) L.labels.push({ x: colX(0) + (deals - 1) * step, y: round(y + L.ch * 0.62), w: cw, text: deals === 1 ? '1 deal' : `${deals} deals`, pill: true });
      // finished runs, king on top, from the right
      const done = s.piles.done;
      for (let g = 0; g < 8; g++) {
        const x = colX(2 + g);
        L.slots.push({ pile: `done${g}`, x, y, kind: 'run' });
        done.slice(g * 13, g * 13 + 13).forEach((id, k) => {
          L.cards.push({ id, pile: 'done', i: g * 13 + k, x, y, z: k + 1, up: true, hide: k < 11 });
        });
      }
    },
  });
}

function freecell(s, W, H) {
  return columnGame(s, W, H, {
    cols: 8,
    tableau: ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'],
    usual: [0, 13],
    top(L, colX, y) {
      ['c0', 'c1', 'c2', 'c3'].forEach((c, k) => {
        stack(L, s, c, colX(k), y);
        L.slots.push({ pile: c, x: colX(k), y, kind: 'cell' });
        rect(L, c, colX(k), y);
      });
      ['f0', 'f1', 'f2', 'f3'].forEach((f, k) => {
        stack(L, s, f, colX(4 + k), y);
        L.slots.push({ pile: f, x: colX(4 + k), y, kind: 'found' });
        rect(L, f, colX(4 + k), y);
      });
    },
  });
}

// ---------- Pyramid ----------

const PYR_STEP = 0.42;   // each row down shows this much of the row above

function pyramid(s, W, H) {
  const cw = fit(W, H, 7, 1 + 6 * PYR_STEP);
  const L = base(cw);
  const { ch } = L;
  const gap = gapFor(cw);
  const unit = cw + gap;
  const height = ch * (1 + 6 * PYR_STEP);
  const y0 = round(Math.max(PAD, (H - height) / 2));
  const mid = W / 2;
  const colX = c => round(mid - 3.5 * cw - 3 * gap + c * unit);
  for (let i = 0; i < 28; i++) {
    const r = ROW[i], c = COL[i], pile = `p${i}`;
    const x = round(mid - cw / 2 - r * unit / 2 + c * unit), y = round(y0 + r * PYR_STEP * ch);
    rect(L, pile, x, y);
    for (const id of s.piles[pile]) L.cards.push({ id, pile, i: 0, x, y, z: r + 1, up: true });
  }
  stack(L, s, 'stock', colX(0), y0);
  for (const c of L.cards) if (c.pile === 'stock') c.up = false;
  L.slots.push({ pile: 'stock', x: colX(0), y: y0, kind: s.k.pass < 3 ? 'stock' : 'spent' });
  rect(L, 'stock', colX(0), y0);
  L.labels.push({ x: colX(0), y: y0 + ch, w: cw, text: `Round ${s.k.pass} of 3` });
  stack(L, s, 'waste', colX(1), y0);
  L.slots.push({ pile: 'waste', x: colX(1), y: y0, kind: 'waste' });
  rect(L, 'waste', colX(1), y0);
  stack(L, s, 'done', colX(6), y0);
  L.slots.push({ pile: 'done', x: colX(6), y: y0, kind: 'discard' });
  rect(L, 'done', colX(6), y0);
  return L;
}

// ---------- TriPeaks ----------

const PEAK_STEP = 0.5;

function tripeaks(s, W, H) {
  const rows = 1 + 3 * PEAK_STEP + ROW_GAP * 2 + 1 + 0.3;
  const cw = fit(W, H, 10, rows, 0.06);
  const L = base(cw);
  const { ch } = L;
  const gap = gapFor(cw, 0.06);
  const unit = cw + gap;
  const height = ch * rows;
  const x0 = (W - 10 * cw - 9 * gap) / 2;
  const y0 = round(Math.max(PAD, (H - height) / 2));
  const place = [];
  for (let p = 0; p < 3; p++) place[p] = [3 * p + 1.5, 0];
  for (let j = 0; j < 6; j++) place[3 + j] = [3 * Math.floor(j / 2) + (j % 2) + 1, 1];
  for (let k = 0; k < 9; k++) place[9 + k] = [k + 0.5, 2];
  for (let k = 0; k < 10; k++) place[18 + k] = [k, 3];
  place.forEach(([u, r], i) => {
    const pile = `t${i}`, x = round(x0 + u * unit), y = round(y0 + r * PEAK_STEP * ch);
    rect(L, pile, x, y);
    // a card shows its face once nothing covers it
    for (const id of s.piles[pile]) L.cards.push({ id, pile, i: 0, x, y, z: r + 1, up: free(s, pile) });
  });
  const yb = round(y0 + ch * (1 + 3 * PEAK_STEP + ROW_GAP * 2));
  const stockX = round(W / 2 - cw - gap * 3), wasteX = round(W / 2 + gap * 3);
  stack(L, s, 'stock', stockX, yb);
  for (const c of L.cards) if (c.pile === 'stock') c.up = false;
  L.slots.push({ pile: 'stock', x: stockX, y: yb, kind: 'spent' });
  rect(L, 'stock', stockX, yb);
  L.labels.push({ x: stockX, y: yb + ch, w: cw, text: `${s.piles.stock.length} left` });
  stack(L, s, 'waste', wasteX, yb);
  L.slots.push({ pile: 'waste', x: wasteX, y: yb, kind: 'waste' });
  rect(L, 'waste', wasteX, yb);
  return L;
}

const LAYOUTS = { klondike, spider, freecell, pyramid, tripeaks };

export function layout(s, W, H) {
  return LAYOUTS[s.game](s, W, H);
}
