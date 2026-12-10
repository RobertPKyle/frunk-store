// Drawing Night Drive on a 2D canvas.
//
// Everything that never moves is painted once into three offscreen layers at
// the screen's scale: the playfield with every light off ("base"), the same
// lights switched on with their glow ("lit", transparent elsewhere), and what
// sits above the balls ("over": the ramp and the apron). A frame then copies
// the base, copies the lit pieces it needs out of "lit", draws the few moving
// parts (flippers, targets, spinner, plunger, balls) and lays "over" on top.
// No blur or gradient is built per frame, which keeps the car's Atom happy.

import { R } from './physics.js';
import { buildTable, W, H, CX } from './table.js';

const TAU = Math.PI * 2;
const PINK = '#ff3ea5', PINK2 = '#ff7ac6', CYAN = '#29e6ff', AMBER = '#ffb627', LIME = '#7dff6b', VIOLET = '#a56bff';

const T = buildTable();

function layer(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function poly(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
}

// ---------- the lights ----------
// Each light: a box (table units) and a draw(ctx, on, k) that paints it.

function glow(ctx, k, color, blur = 14) {
  ctx.shadowColor = color;
  ctx.shadowBlur = blur * k;
}
function noGlow(ctx) { ctx.shadowBlur = 0; ctx.shadowColor = 'transparent'; }

function arrowPath(ctx, x, y, ang, len, wid) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(len / 2, 0);
  ctx.lineTo(-len / 2 + 4, -wid / 2);
  ctx.lineTo(-len / 2 + 12, 0);
  ctx.lineTo(-len / 2 + 4, wid / 2);
  ctx.closePath();
  ctx.restore();
}

function insert(ctx, on, k, color, shape) {
  ctx.save();
  if (on) {
    glow(ctx, k, color, 16);
    ctx.fillStyle = color;
    shape();
    ctx.fill();
    noGlow(ctx);
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#fff';
    ctx.globalCompositeOperation = 'lighter';
    shape();
    ctx.fill();
  } else {
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = color;
    shape();
    ctx.fill();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    shape();
    ctx.stroke();
  }
  ctx.restore();
}

function label(ctx, text, x, y, size, color, align = 'center', ang = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.font = `800 ${size}px system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function buildLights() {
  const L = T.lights, list = [];
  const circle = (id, x, y, r, color, text, textColor = '#0b0620') => list.push({
    id, box: [x - r - 12, y - r - 12, 2 * r + 24, 2 * r + 24],
    draw(ctx, on, k) {
      insert(ctx, on, k, color, () => { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); });
      if (text) label(ctx, text, x, y + 0.5, r * 0.9, on ? textColor : color);
    },
  });
  const arrow = (id, x, y, ang, len, wid, color) => list.push({
    id, box: [x - len / 2 - 14, y - len / 2 - 14, len + 28, len + 28],
    draw(ctx, on, k) { insert(ctx, on, k, color, () => arrowPath(ctx, x, y, ang, len, wid)); },
  });
  const pill = (id, x, y, w, h, color, text) => list.push({
    id, box: [x - w / 2 - 12, y - h / 2 - 12, w + 24, h + 24],
    draw(ctx, on, k) {
      insert(ctx, on, k, color, () => { ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2); });
      ctx.save();
      ctx.font = `800 ${h * 0.62}px system-ui, sans-serif`;
      const tw = ctx.measureText(text).width;
      ctx.restore();
      // shrink the words to fit the pill
      label(ctx, text, x, y + 0.5, h * 0.62 * Math.min(1, (w - h * 0.7) / tw), on ? '#0b0620' : color);
    },
  });

  L.lanes.forEach(([x, y], i) => circle('lane' + i, x, y, 10, CYAN));
  for (const [key, [x, y]] of Object.entries(L.inout)) circle(key, x, y, 8, PINK);
  arrow('kickback', L.kickback[0], L.kickback[1], -Math.PI / 2, 40, 22, AMBER);
  arrow('ramp', L.ramp.x, L.ramp.y, L.ramp.ang, 54, 30, CYAN);
  pill('jackpot', 160, 742, 72, 15, AMBER, 'JACKPOT');
  arrow('orbit', L.orbit.x, L.orbit.y, L.orbit.ang, 46, 26, PINK);
  pill('combo', 92, 712, 62, 15, PINK, 'COMBO');
  arrow('saucer', L.saucer.x, L.saucer.y, L.saucer.ang, 40, 26, AMBER);
  pill('super', 246, 528, 60, 15, AMBER, 'SUPER');
  pill('supercharge', 253, 553, 100, 15, LIME, 'SUPERCHARGE');
  circle('extra', 284, 470, 13, PINK, 'EB');
  arrow('drops', L.drops.x, L.drops.y, L.drops.ang, 44, 26, VIOLET);
  // battery: five cells
  const bx = L.battery.x, by = L.battery.y;
  for (let i = 0; i < 5; i++) {
    const x = bx - 68 + i * 28;
    list.push({
      id: 'cell' + i, box: [x - 12, by - 28, 48, 56],
      draw(ctx, on, k) { insert(ctx, on, k, i < 2 ? AMBER : LIME, () => { ctx.beginPath(); ctx.roundRect(x, by - 15, 24, 30, 4); }); },
    });
  }
  // bonus multiplier 2x..6x
  for (let i = 0; i < 5; i++) {
    const x = L.mult.x - 68 + i * 34, y = L.mult.y + Math.abs(i - 2) * 5;
    circle('mult' + (i + 2), x, y, 13, VIOLET, i + 2 + 'X', '#2a1060');
  }
  pill('shootAgain', L.shootAgain[0], L.shootAgain[1], 118, 20, PINK, 'SHOOT AGAIN');
  // bumpers and slingshots flash too
  const bumperColors = [CYAN, PINK, AMBER];
  T.bumpers.forEach((b, i) => list.push({
    id: b.tag, box: [b.x - b.r - 20, b.y - b.r - 20, 2 * b.r + 40, 2 * b.r + 40],
    draw(ctx, on, k) { drawBumper(ctx, b, bumperColors[i], on, k); },
  }));
  T.slings.forEach((s, i) => {
    const pts = [s.a, s.b, i === 0 ? [108, 937] : [452, 937]];
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    list.push({
      id: s.tag, box: [Math.min(...xs) - 18, Math.min(...ys) - 18, Math.max(...xs) - Math.min(...xs) + 36, Math.max(...ys) - Math.min(...ys) + 36],
      draw(ctx, on, k) { drawSling(ctx, s, pts, on, k); },
    });
  });
  return list;
}

function drawBumper(ctx, b, color, on, k) {
  ctx.save();
  // skirt
  ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 3, 0, TAU);
  ctx.fillStyle = '#14102a'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = on ? '#fff' : 'rgba(255,255,255,.35)'; ctx.stroke();
  // cap
  if (on) glow(ctx, k, color, 22);
  ctx.beginPath(); ctx.arc(b.x, b.y, b.r - 3, 0, TAU);
  const g = ctx.createRadialGradient(b.x - 6, b.y - 8, 2, b.x, b.y, b.r);
  g.addColorStop(0, on ? '#fff' : '#c9c2e8');
  g.addColorStop(0.45, color);
  g.addColorStop(1, on ? color : '#2a1850');
  ctx.fillStyle = g; ctx.fill();
  noGlow(ctx);
  // a star of road lines on the cap
  ctx.strokeStyle = on ? 'rgba(255,255,255,.9)' : 'rgba(10,6,32,.55)';
  ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.arc(b.x, b.y, b.r * 0.42, 0, TAU); ctx.stroke();
  for (let i = 0; i < 6; i++) {
    const a = (i * TAU) / 6 + 0.3;
    ctx.beginPath();
    ctx.moveTo(b.x + Math.cos(a) * b.r * 0.55, b.y + Math.sin(a) * b.r * 0.55);
    ctx.lineTo(b.x + Math.cos(a) * b.r * 0.82, b.y + Math.sin(a) * b.r * 0.82);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSling(ctx, s, pts, on, k) {
  ctx.save();
  poly(ctx, pts); ctx.closePath();
  ctx.fillStyle = on ? 'rgba(255,62,165,.75)' : 'rgba(255,62,165,.28)';
  if (on) glow(ctx, k, PINK, 20);
  ctx.fill();
  noGlow(ctx);
  ctx.lineWidth = 2; ctx.strokeStyle = on ? '#fff' : PINK2; ctx.stroke();
  // the rubber along the kicking face
  ctx.beginPath(); ctx.moveTo(s.a[0], s.a[1]); ctx.lineTo(s.b[0], s.b[1]);
  ctx.lineCap = 'round';
  ctx.lineWidth = 7; ctx.strokeStyle = '#0d0b14'; ctx.stroke();
  ctx.lineWidth = 3; ctx.strokeStyle = on ? '#fff' : '#e9e4ff'; ctx.stroke();
  ctx.restore();
}

// ---------- static artwork ----------

function tableShape(ctx) {
  // inside of the outer wall
  ctx.beginPath();
  ctx.moveTo(20, H);
  ctx.lineTo(20, 300);
  ctx.arc(300, 300, 280, Math.PI, 0);
  ctx.lineTo(580, H);
  ctx.closePath();
}

function paintBase(ctx, k, lights) {
  // cabinet around the playfield
  ctx.fillStyle = '#06040f';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  tableShape(ctx);
  ctx.clip();

  // night sky to asphalt
  let g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1d0b46');
  g.addColorStop(0.34, '#2b0d55');
  g.addColorStop(0.36, '#150a33');
  g.addColorStop(1, '#07061a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // stars
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  ctx.fillStyle = '#fff';
  for (let i = 0; i < 70; i++) {
    const x = 30 + rnd() * 540, y = 30 + rnd() * 380;
    ctx.globalAlpha = 0.25 + rnd() * 0.6;
    ctx.fillRect(x, y, 1.6, 1.6);
  }
  ctx.globalAlpha = 1;

  // the sun behind the bumpers, striped like an old poster
  const sx = 342, sy = 318, sr = 150;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, W, 452); ctx.clip();
  g = ctx.createLinearGradient(0, sy - sr, 0, sy + sr);
  g.addColorStop(0, '#ffd23f');
  g.addColorStop(0.5, '#ff6b5b');
  g.addColorStop(1, '#ff2fa8');
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(sx, sy, sr, 0, TAU); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#250c4f';
  for (let i = 0; i < 7; i++) {
    const y = sy + 18 + i * 18, h = 3 + i * 1.6;
    ctx.fillRect(sx - sr, y, sr * 2, h);
  }
  ctx.restore();

  // mountains on the horizon
  ctx.fillStyle = '#12082c';
  ctx.beginPath();
  ctx.moveTo(20, 452);
  const peaks = [[20, 402], [70, 360], [118, 398], [160, 372], [210, 420], [250, 436], [300, 446], [440, 430], [480, 384], [520, 404], [560, 360], [580, 380], [580, 452]];
  for (const [x, y] of peaks) ctx.lineTo(x, y);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(255,122,198,.5)'; ctx.lineWidth = 1.5; ctx.stroke();

  // horizon and the grid running toward the player
  const hy = 452;
  ctx.strokeStyle = PINK2; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(20, hy); ctx.lineTo(580, hy); ctx.stroke();
  ctx.strokeStyle = 'rgba(41,230,255,.16)'; ctx.lineWidth = 1.5;
  for (let i = 1; i < 16; i++) {
    const y = hy + (i * i * 3.2);
    if (y > H) break;
    ctx.beginPath(); ctx.moveTo(20, y); ctx.lineTo(580, y); ctx.stroke();
  }
  for (let i = -10; i <= 10; i++) {
    ctx.beginPath(); ctx.moveTo(CX + i * 18, hy); ctx.lineTo(CX + i * 150, H); ctx.stroke();
  }

  // the road: from the horizon down between the slingshots
  ctx.fillStyle = 'rgba(8,6,22,.82)';
  ctx.beginPath();
  ctx.moveTo(CX - 14, hy); ctx.lineTo(CX + 14, hy); ctx.lineTo(CX + 150, H); ctx.lineTo(CX - 150, H);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(255,122,198,.65)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(CX - 14, hy); ctx.lineTo(CX - 150, H); ctx.moveTo(CX + 14, hy); ctx.lineTo(CX + 150, H); ctx.stroke();
  ctx.fillStyle = 'rgba(255,214,63,.55)';
  for (let i = 0; i < 14; i++) {
    const y0 = hy + 8 + i * i * 4.6, y1 = y0 + 4 + i * 2.6;
    if (y0 > 1100) break;
    const w = 1 + (y0 - hy) / 160;
    ctx.fillRect(CX - w, y0, 2 * w, y1 - y0);
  }

  // title on the road
  ctx.save();
  ctx.translate(CX, 620);
  ctx.transform(1, 0, -0.18, 1, 0, 0);
  ctx.font = 'italic 900 40px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  glow(ctx, k, PINK, 18);
  ctx.fillStyle = PINK2;
  ctx.fillText('NIGHT', 0, -22);
  glow(ctx, k, CYAN, 18);
  ctx.fillStyle = CYAN;
  ctx.fillText('DRIVE', 8, 18);
  noGlow(ctx);
  ctx.restore();
  label(ctx, 'BATTERY', T.lights.battery.x, T.lights.battery.y + 28, 10, 'rgba(255,255,255,.55)');
  // battery outline around the cells
  ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(T.lights.battery.x - 74, T.lights.battery.y - 20, 148, 40, 7); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,.4)';
  ctx.fillRect(T.lights.battery.x + 74, T.lights.battery.y - 8, 6, 16);
  label(ctx, 'BONUS', T.lights.mult.x, T.lights.mult.y + 30, 10, 'rgba(255,255,255,.55)');

  // shooter lane floor
  ctx.fillStyle = 'rgba(4,3,12,.75)';
  ctx.fillRect(540, 300, 40, H);
  // ramp entrance floor and orbit lane
  ctx.fillStyle = 'rgba(41,230,255,.07)';
  poly(ctx, T.walls.find(w => w.kind === 'ramp').pts); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(255,62,165,.06)';
  ctx.fillRect(20, 300, 46, 312);

  // lane labels
  ['R', 'U', 'N'].forEach((c, i) => label(ctx, c, 280 + i * 60, 160, 13, 'rgba(41,230,255,.6)'));
  label(ctx, 'ORBIT', 43, 610, 9, 'rgba(255,122,198,.6)', 'center', -Math.PI / 2);
  label(ctx, 'RAMP', T.lights.ramp.x - 4, T.lights.ramp.y + 30, 9, 'rgba(41,230,255,.6)');
  label(ctx, 'KICK', 41, 1068, 8, 'rgba(255,182,39,.7)');

  for (const l of lights) l.draw(ctx, false, k);

  // the charger (saucer)
  const s = T.pits[0];
  ctx.beginPath(); ctx.arc(s.x, s.y, s.r + 4, 0, TAU);
  ctx.fillStyle = '#9aa3b8'; ctx.fill();
  ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, TAU);
  g = ctx.createRadialGradient(s.x, s.y - 4, 2, s.x, s.y, s.r);
  g.addColorStop(0, '#000'); g.addColorStop(1, '#2a2640');
  ctx.fillStyle = g; ctx.fill();
  label(ctx, 'CHARGER', s.x, s.y - s.r - 12, 9, 'rgba(255,182,39,.85)');
  // lightning bolt
  ctx.fillStyle = 'rgba(255,182,39,.5)';
  poly(ctx, [[s.x + 2, s.y - 11], [s.x - 6, s.y + 2], [s.x, s.y + 2], [s.x - 3, s.y + 12], [s.x + 7, s.y - 3], [s.x + 1, s.y - 3]]);
  ctx.closePath(); ctx.fill();

  // drop target slots
  ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 9; ctx.lineCap = 'butt';
  for (const d of T.drops) { ctx.beginPath(); ctx.moveTo(...d.a); ctx.lineTo(...d.b); ctx.stroke(); }

  ctx.restore();   // end of the playfield clip

  // walls
  for (const w of T.walls) {
    if (w.kind === 'rail' || w.kind === 'guide') {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      poly(ctx, w.pts); ctx.strokeStyle = '#05040c'; ctx.lineWidth = 9; ctx.stroke();
      poly(ctx, w.pts); ctx.strokeStyle = '#8d93a8'; ctx.lineWidth = 5; ctx.stroke();
      poly(ctx, w.pts); ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.4; ctx.stroke();
    } else if (w.kind === 'ramp' || w.kind === 'laneGuide' || w.kind === 'dropHousing') {
      const color = w.kind === 'laneGuide' ? CYAN : w.kind === 'ramp' ? CYAN : VIOLET;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      poly(ctx, w.pts); ctx.strokeStyle = '#05040c'; ctx.lineWidth = 9; ctx.stroke();
      glow(ctx, k, color, 10);
      poly(ctx, w.pts); ctx.strokeStyle = color; ctx.lineWidth = 4; ctx.stroke();
      noGlow(ctx);
      poly(ctx, w.pts); ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 1.2; ctx.stroke();
    } else if (w.kind === 'gate') {
      poly(ctx, w.pts); ctx.strokeStyle = '#c9cede'; ctx.lineWidth = 2.5; ctx.stroke();
    }
  }
  // the drop target housing
  const dh = T.walls.find(w => w.kind === 'dropHousing');
  ctx.fillStyle = 'rgba(165,107,255,.2)';
  poly(ctx, [...dh.pts, [540, dh.pts[2][1]]]); ctx.closePath(); ctx.fill();

  // posts
  for (const p of T.posts) {
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 1.5, 0, TAU);
    ctx.fillStyle = p.mat === 'rubber' ? '#0d0b14' : '#6d7388'; ctx.fill();
    ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(1.5, p.r - 2), 0, TAU);
    ctx.fillStyle = p.mat === 'rubber' ? '#f2eefc' : '#d9dde8'; ctx.fill();
  }

  // spinner bracket
  ctx.strokeStyle = '#8d93a8'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(20, 560); ctx.lineTo(66, 560); ctx.stroke();

  // kickback housing
  ctx.fillStyle = '#3b3552';
  ctx.fillRect(26, 1146, 30, 12);
}

function paintOver(ctx, k) {
  // the ramp: a clear plastic band above the table with a shadow under it
  const pts = T.rails.ramp.pts;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.save();
  ctx.translate(10, 14);
  poly(ctx, pts); ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 40; ctx.stroke();
  ctx.restore();
  poly(ctx, pts); ctx.strokeStyle = 'rgba(41,230,255,.13)'; ctx.lineWidth = 40; ctx.stroke();
  glow(ctx, k, CYAN, 8);
  ctx.strokeStyle = 'rgba(41,230,255,.85)'; ctx.lineWidth = 2.2;
  for (const off of [-19, 19]) {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const x = pts[i][0] - (dy / l) * off, y = pts[i][1] + (dx / l) * off;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.stroke();
  }
  noGlow(ctx);
  // the apron at the bottom: the ball drains under it
  ctx.save();
  tableShape(ctx); ctx.clip();
  const ay = 1168;
  const g = ctx.createLinearGradient(0, ay, 0, H);
  g.addColorStop(0, '#2a2442'); g.addColorStop(1, '#0d0b18');
  ctx.fillStyle = g;
  ctx.fillRect(20, ay, 520, H - ay);
  ctx.strokeStyle = PINK2; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(20, ay); ctx.lineTo(540, ay); ctx.stroke();
  label(ctx, 'NIGHT DRIVE', CX, ay + 26, 15, 'rgba(255,255,255,.75)');
  label(ctx, 'frunk.store', CX, ay + 46, 10, 'rgba(41,230,255,.7)');
  ctx.restore();
}

// ---------- moving parts ----------

function makeBallSprite(k) {
  const size = Math.ceil((2 * R + 2) * k * 2) / 2;
  const c = layer(size, size);
  const x = c.getContext('2d');
  const r = size / 2 - 0.5;
  const g = x.createRadialGradient(r * 0.62, r * 0.55, r * 0.08, r, r, r);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.25, '#e3e7f1');
  g.addColorStop(0.62, '#8a92a8');
  g.addColorStop(0.9, '#353a50');
  g.addColorStop(1, '#1a1c2c');
  x.fillStyle = g;
  x.beginPath(); x.arc(size / 2, size / 2, r, 0, TAU); x.fill();
  // neon reflections
  x.lineWidth = Math.max(1, r * 0.13);
  x.lineCap = 'round';
  x.strokeStyle = 'rgba(255,92,182,.8)';
  x.beginPath(); x.arc(size / 2, size / 2, r * 0.8, 2.3, 3.2); x.stroke();
  x.strokeStyle = 'rgba(41,230,255,.85)';
  x.beginPath(); x.arc(size / 2, size / 2, r * 0.8, 0.2, 1.1); x.stroke();
  return c;
}

function drawFlipper(ctx, f, geom) {
  const { dx, dy } = geom;
  const nx = -dy, ny = dx;
  const tx = f.x + dx * f.len, ty = f.y + dy * f.len;
  const ang = Math.atan2(ny, nx);
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(f.x + nx * f.rb, f.y + ny * f.rb);
    ctx.lineTo(tx + nx * f.rt, ty + ny * f.rt);
    ctx.arc(tx, ty, f.rt, ang, ang + Math.PI, true);
    ctx.lineTo(f.x - nx * f.rb, f.y - ny * f.rb);
    ctx.arc(f.x, f.y, f.rb, ang + Math.PI, ang, true);
    ctx.closePath();
  };
  ctx.save();
  ctx.translate(5, 7);
  path(); ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fill();
  ctx.restore();
  path();
  ctx.fillStyle = '#f4f1ff'; ctx.fill();
  ctx.lineWidth = 3.5; ctx.strokeStyle = PINK; ctx.stroke();
  ctx.beginPath(); ctx.arc(f.x, f.y, 4, 0, TAU); ctx.fillStyle = '#8d93a8'; ctx.fill();
}

// ---------- the renderer ----------

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const lights = buildLights();
  const byId = Object.fromEntries(lights.map(l => [l.id, l]));
  let k = 1, dpr = 1, cssW = 1, cssH = 1, view = 'close';
  let base, lit, over, ballSprite;
  let camY = H, offX = 0, viewH = H;
  let spinA = 0;

  function build() {
    base = layer(W * k, H * k);
    lit = layer(W * k, H * k);
    over = layer(W * k, H * k);
    let c = base.getContext('2d'); c.scale(k, k); paintBase(c, k, lights);
    c = lit.getContext('2d'); c.scale(k, k);
    for (const l of lights) l.draw(c, true, k);
    c = over.getContext('2d'); c.scale(k, k); paintOver(c, k);
    ballSprite = makeBallSprite(k);
  }

  function layout() {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const s = view === 'full'
      ? Math.min(cssW / W, cssH / (H - 6))
      : Math.min(cssW / W, cssH / 800);
    k = s * dpr;
    viewH = canvas.height / k;
    offX = Math.round((canvas.width - W * k) / 2);
    build();
  }

  const r = {
    get view() { return view; },
    resize(w, h, ratio, v = view) {
      cssW = Math.max(50, w); cssH = Math.max(50, h); dpr = ratio || 1;
      view = v === 'full' ? 'full' : 'close';
      layout();
    },
    setView(v) { view = v === 'full' ? 'full' : 'close'; layout(); },
    // the screen x (CSS px, in the canvas) of the table's middle line, for the touch split
    middleX() { return (offX + CX * k) / dpr; },
    draw(g, dt) {
      const world = g.world;
      // camera: follow the ball nearest the drain
      let focus = null;
      for (const b of world.balls) if (!focus || b.y > focus.y) focus = b;
      const maxY = H - viewH;
      let target = maxY;
      if (focus && viewH < H) target = Math.max(0, Math.min(maxY, focus.y - viewH * 0.55));
      if (viewH >= H) camY = (H - viewH) / 2;
      else camY += (target - camY) * Math.min(1, dt * 7);
      const oy = -Math.round(camY * k);

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#06040f';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(k, 0, 0, k, offX, oy);
      ctx.drawImage(base, 0, 0, W, H);

      // lights that are on
      const now = g.time;
      const blinkFast = (now * 6) % 1 < 0.5, blinkSlow = (now * 2.5) % 1 < 0.55;
      const flash = name => (g.flash[name] || 0) > now && blinkFast;
      const on = new Set();
      g.lanes.forEach((v, i) => { if (v || flash('lanes') || (g.skillLane === i && blinkFast && g.mode === 'play')) on.add('lane' + i); });
      for (const [key, v] of Object.entries(g.inout)) if (v || flash('inout')) on.add(key);
      if (g.kickback ? true : flash('kickback')) on.add('kickback');
      const combo = now < g.comboUntil;
      if ((g.jackpotLit && blinkFast) || (combo && blinkSlow) || flash('ramp')) on.add('ramp');
      if (g.jackpotLit) on.add('jackpot');
      if ((combo && blinkSlow) || flash('orbit')) on.add('orbit');
      if (combo) on.add('combo');
      if (((g.supercharge || g.superLit || g.extraLit) && blinkFast) || flash('saucer')) on.add('saucer');
      if (g.superLit) on.add('super');
      if (g.supercharge && blinkSlow) on.add('supercharge');
      if (g.extraLit && blinkSlow) on.add('extra');
      if (world.drops.some(d => d.on) && blinkSlow || flash('drops')) on.add('drops');
      const cells = g.multiball ? (blinkSlow ? 5 : 0) : Math.floor(g.battery / 20);
      for (let i = 0; i < cells; i++) on.add('cell' + i);
      for (let m = 2; m <= g.mult; m++) on.add('mult' + m);
      if (g.extra > 0 || (g.ballSave > 0 && (g.ballSave > 3 || blinkFast))) on.add('shootAgain');
      for (const c of world.circles) if (c.bumper && c.flash > 0) on.add(c.tag);
      for (const s of world.segs) if (s.kick && s.flash > 0) on.add(s.tag);
      for (const id of on) {
        const l = byId[id];
        if (!l) continue;
        const [x, y, w, h] = l.box;
        const sx = Math.max(0, x * k), sy = Math.max(0, y * k);
        ctx.drawImage(lit, sx, sy, Math.min(w * k, lit.width - sx), Math.min(h * k, lit.height - sy), sx / k, sy / k, Math.min(w, W - sx / k), Math.min(h, H - sy / k));
      }

      // drop targets still standing
      ctx.lineCap = 'butt';
      world.drops.forEach((d, i) => {
        if (!d.on) return;
        const ox = -d.nx * 3, oy = -d.ny * 3;   // the plate stands just in front of its line
        ctx.beginPath(); ctx.moveTo(d.ax + ox, d.ay + oy); ctx.lineTo(d.bx + ox, d.by + oy);
        ctx.strokeStyle = VIOLET; ctx.lineWidth = 13; ctx.stroke();
        ctx.strokeStyle = '#f4f1ff'; ctx.lineWidth = 10; ctx.stroke();
        label(ctx, T.drops[i].letter, (d.ax + d.bx) / 2 + ox, (d.ay + d.by) / 2 + oy, 10, '#2a1060');
      });

      // spinner
      spinA += g.spin * dt;
      // seen from above, the spinner's plate hangs edge-on at rest
      const sw = Math.abs(Math.sin(spinA));
      ctx.fillStyle = '#d9dde8';
      ctx.fillRect(22, 560 - 1.5 - 7 * sw, 42, 3 + 14 * sw);

      // plunger
      const p = world.plunger;
      ctx.fillStyle = '#8d93a8';
      ctx.fillRect(553, p.ay, 14, H - p.ay);
      ctx.fillStyle = '#f4f1ff';
      ctx.fillRect(543, p.ay, 34, 7);
      ctx.strokeStyle = '#b8bed0'; ctx.lineWidth = 2;
      const coils = 9, top = p.ay + 12, bottom = H - 4;
      ctx.beginPath();
      for (let i = 0; i <= coils; i++) {
        const y = top + ((bottom - top) * i) / coils;
        ctx.moveTo(548, y); ctx.lineTo(572, y + (bottom - top) / coils / 2);
      }
      ctx.stroke();

      // flippers
      for (const f of world.flippers) drawFlipper(ctx, f, world.flipperGeom(f));

      // balls on the table, then everything above them, then balls on the ramp
      const bs = ballSprite, d = 2 * R + 2;
      for (const b of world.balls) {
        if (b.mode === 'rail') continue;
        ctx.globalAlpha = 0.45; ctx.fillStyle = '#000';
        ctx.beginPath(); ctx.ellipse(b.x + 5, b.y + 7, R, R * 0.92, 0, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.drawImage(bs, b.x - d / 2, b.y - d / 2, d, d);
      }
      ctx.drawImage(over, 0, 0, W, H);
      for (const b of world.balls) {
        if (b.mode !== 'rail') continue;
        const lift = 1 + (b.h || 0) / 120, dd = d * lift;
        ctx.globalAlpha = 0.4; ctx.fillStyle = '#000';
        ctx.beginPath(); ctx.ellipse(b.x + 8 + (b.h || 0) * 0.3, b.y + 10 + (b.h || 0) * 0.4, R, R * 0.9, 0, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.drawImage(bs, b.x - dd / 2, b.y - dd / 2, dd, dd);
      }

      // tilt: the playfield lights go dark
      if (g.tilted) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = 'rgba(0,0,0,.45)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    },
  };
  return r;
}

// ---------- the dot matrix display ----------

// 5x7 glyphs, one hex byte per row (bit 4 = left column)
const FONT = {
  '0': '0e11131519110e', '1': '040c040404040e', '2': '0e11010204081f', '3': '1f02040201110e', '4': '02060a121f0202',
  '5': '1f101e0101110e', '6': '0608101e11110e', '7': '1f010204080808', '8': '0e11110e11110e', '9': '0e11110f01020c',
  A: '0e1111111f1111', B: '1e11111e11111e', C: '0e11101010110e', D: '1c12111111121c', E: '1f10101e10101f', F: '1f10101e101010',
  G: '0e11101711110f', H: '1111111f111111', I: '0e04040404040e', J: '0702020202120c', K: '11121418141211',
  L: '1010101010101f', M: '111b1515111111', N: '11111915131111', O: '0e11111111110e', P: '1e11111e101010', Q: '0e11111115120d',
  R: '1e11111e141211', S: '0f10100e01011e', T: '1f040404040404', U: '1111111111110e', V: '11111111110a04',
  W: '1111111515150a', X: '11110a040a1111', Y: '1111110a040404', Z: '1f01020408101f',
  ' ': '00000000000000', '.': '00000000000c0c', ',': '000000000c0408', '-': '0000001f000000', '!': '04040404040004',
  ':': '000c0c000c0c00', '=': '00001f001f0000', '+': '0004041f040400', '/': '00010204081000', "'": '04040800000000',
  '?': '0e110102040004', '%': '18190204081303',
};
const GLYPHS = {};
for (const [ch, hex] of Object.entries(FONT)) {
  const rows = [];
  for (let i = 0; i < 7; i++) rows.push(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  let lo = 5, hi = -1;
  for (const r of rows) for (let c = 0; c < 5; c++) if (r & (16 >> c)) { lo = Math.min(lo, c); hi = Math.max(hi, c); }
  // digits keep a fixed width so a running score doesn't jitter
  if (/[0-9]/.test(ch)) { lo = 0; hi = 4; }
  if (hi < 0) { lo = 0; hi = 2; }
  GLYPHS[ch] = { rows, lo, w: hi - lo + 1 };
}

export function createDmd(canvas) {
  const DW = 128, DH = 32;
  const buf = new Uint8Array(DW * DH);
  const ctx = canvas.getContext('2d');
  let key = '', dot = 1, off = null;

  function textWidth(text, scale) {
    let w = 0;
    for (const ch of text) w += ((GLYPHS[ch] || GLYPHS['?']).w + 1) * scale;
    return Math.max(0, w - scale);
  }
  function text(str, x, y, scale = 1, level = 3, align = 'left') {
    str = String(str).toUpperCase();
    let cx = align === 'center' ? Math.round(x - textWidth(str, scale) / 2) : align === 'right' ? x - textWidth(str, scale) : x;
    for (const ch of str) {
      const gl = GLYPHS[ch] || GLYPHS['?'];
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < gl.w; c++) {
          if (!(gl.rows[r] & (16 >> (c + gl.lo)))) continue;
          for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
            const px = cx + c * scale + sx, py = y + r * scale + sy;
            if (px >= 0 && px < DW && py >= 0 && py < DH) buf[py * DW + px] = level;
          }
        }
      }
      cx += (gl.w + 1) * scale;
    }
  }
  function fitText(str, y, level = 3) {
    // as big as fits
    if (textWidth(str.toUpperCase(), 2) <= DW - 2) text(str, DW / 2, y, 2, level, 'center');
    else text(str, DW / 2, y + 3, 1, level, 'center');
  }
  function bar(x, y, w, h, frac, level) {
    for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) {
      const filled = i < Math.round(w * frac);
      buf[(y + j) * DW + x + i] = filled ? level : (j === 0 || j === h - 1 || i === 0 || i === w - 1 ? 1 : 0);
    }
  }

  function paint() {
    const W2 = canvas.width, H2 = canvas.height;
    dot = Math.min(W2 / DW, H2 / DH);
    if (!off || off.width !== W2 || off.height !== H2) {
      off = layer(W2, H2);
      const o = off.getContext('2d');
      o.fillStyle = '#0c0605'; o.fillRect(0, 0, W2, H2);
      o.fillStyle = '#2a1408';
      for (let y = 0; y < DH; y++) for (let x = 0; x < DW; x++) o.fillRect(x * dot + dot * 0.1, y * dot + dot * 0.1, dot * 0.8, dot * 0.8);
    }
    ctx.drawImage(off, 0, 0);
    const colors = [null, '#5a2a0c', '#b8611a', '#ff9a2a'];
    for (let lv = 1; lv <= 3; lv++) {
      ctx.fillStyle = colors[lv];
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] !== lv) continue;
        const x = i % DW, y = (i / DW) | 0;
        ctx.fillRect(x * dot + dot * 0.08, y * dot + dot * 0.08, dot * 0.84, dot * 0.84);
      }
    }
  }

  const fmt = n => n.toLocaleString('en-US');

  return {
    // draws the display for the game's state; only repaints when it changed
    update(g, extra = {}) {
      const t = g ? g.time : 0;
      let k2;
      const m = g && g.msg && g.msg.until > t ? g.msg : null;
      const blink = m && m.kind === 'big' && (m.until - t) > 0.6 && ((t * 7) % 1 < 0.35);
      if (extra.title) k2 = 'title|' + extra.title + '|' + (extra.sub || '');
      else if (!g) k2 = 'none';
      else if (m) k2 = 'm|' + m.big + '|' + m.small + '|' + blink;
      else k2 = ['s', g.score, g.ball, g.mult, g.mode, Math.floor(g.battery), g.multiball, g.supercharge, g.ballSave > 0 ? Math.ceil(g.ballSave) : 0, g.extra, (t * 2.5) % 1 < 0.55].join('|');
      if (k2 === key && !extra.force) return;
      key = k2;
      buf.fill(0);
      if (extra.title) {
        fitText(extra.title, 4);
        if (extra.sub) text(extra.sub, DW / 2, 23, 1, 2, 'center');
      } else if (g && m) {
        const lv = blink ? 2 : 3;
        if (m.small) { fitText(m.big, 2, lv); text(m.small, DW / 2, 23, 1, 2, 'center'); }
        else fitText(m.big, 9, lv);
      } else if (g) {
        text('BALL ' + g.ball, 0, 0, 1, 2);
        if (g.extra > 0) text('+' + g.extra, 40, 0, 1, 2);
        if (g.mult > 1) text(g.mult + 'X', DW - 1, 0, 1, 2, 'right');
        else if (g.ballSave > 0) text('SAVE ' + Math.ceil(g.ballSave), DW - 1, 0, 1, 2, 'right');
        const s = fmt(g.score);
        if (textWidth(s, 2) <= DW) text(s, DW / 2, 9, 2, 3, 'center');
        else text(s, DW / 2, 12, 1, 3, 'center');
        if (g.multiball) text('MULTIBALL', DW / 2, 25, 1, (t * 2.5) % 1 < 0.55 ? 3 : 1, 'center');
        else if (g.supercharge) text('SUPERCHARGE LIT', DW / 2, 25, 1, (t * 2.5) % 1 < 0.55 ? 3 : 1, 'center');
        else { text('BATTERY', 0, 25, 1, 1); bar(40, 25, 88, 7, g.battery / 100, 3); }
      }
      paint();
    },
    resize(w, h) { canvas.width = w; canvas.height = h; key = ''; off = null; },
  };
}
