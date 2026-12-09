// Link preview images (1200x630 JPEG) for the hub and each app, in hub/og/: what
// X, Facebook, Discord and messengers show under a frunk.store link. Drawn in
// Chrome from the app's icon, name and tagline, with its screenshot from
// hub/featured/ when the hub features it. The output is committed; rerun when
// an app is added or its name, tagline or icon changes.
//
//   npm run build:og            # every app and the hub's own
//   npm run build:og -- doom    # just these
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = root + 'hub/og/';
const catalog = JSON.parse(readFileSync(root + 'hub/catalog.json', 'utf8'));
const only = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const dataUrl = (file, type) => `data:${type};base64,${readFileSync(file).toString('base64')}`;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const icon = app => dataUrl(root + 'apps' + app.icon, 'image/svg+xml');
const font = dataUrl(root + 'hub/fonts/unbounded-latin.woff2', 'font/woff2');
const mark = dataUrl(root + 'hub/brand/frunk-mark-on-dark.svg', 'image/svg+xml');

const style = `
@font-face { font-family: U; src: url(${font}) format('woff2'); font-weight: 200 900; }
* { box-sizing: border-box; margin: 0; }
body { width: 1200px; height: 630px; overflow: hidden; position: relative; background: #0b0d10; color: #eef1f5; font-family: Cantarell, "DejaVu Sans", sans-serif; }
.glow { position: absolute; inset: 0; background: radial-gradient(760px 520px at 20% 46%, rgba(255,181,71,.15), transparent 70%); }
.shot { position: absolute; left: 0; top: 0; width: 1200px; height: 300px; object-fit: cover; }
.fade { position: absolute; left: 0; top: 150px; width: 1200px; height: 152px; background: linear-gradient(rgba(11,13,16,0), #0b0d10); }
.main { position: absolute; left: 72px; right: 72px; top: 64px; bottom: 136px; display: flex; align-items: center; gap: 56px; }
.icon { width: 300px; height: 300px; flex: none; border-radius: 22.9%; filter: drop-shadow(0 18px 36px rgba(0,0,0,.55)); }
.text { flex: 1; min-width: 0; }
h1 { font: 700 68px/1.1 U; letter-spacing: -.02em; margin-bottom: 20px; }
p { font-size: 31px; line-height: 1.38; color: #b9c1cd; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.has-shot .main { top: 222px; bottom: 112px; gap: 40px; }
.has-shot .icon { width: 190px; height: 190px; }
.has-shot h1 { font-size: 56px; margin-bottom: 12px; }
.has-shot p { font-size: 27px; -webkit-line-clamp: 2; }
.foot { position: absolute; left: 72px; right: 72px; bottom: 44px; display: flex; align-items: center; justify-content: space-between; }
.brand { display: flex; align-items: center; gap: 14px; font: 700 38px/1 U; letter-spacing: -.02em; }
.brand img { width: 54px; height: 54px; }
.tld { color: #ffb547; font-weight: 500; }
.chips { display: flex; align-items: center; gap: 14px; font-size: 25px; color: #b9c1cd; }
.chip { border: 2px solid #ffb547; color: #ffb547; border-radius: 999px; padding: 8px 22px; font-weight: 700; }
`;

const brand = `<div class="brand"><img src="${mark}" alt=""><span>frunk<span class="tld">.store</span></span></div>`;

function appCard(app) {
  const shot = catalog.featured?.find(f => f.app === app.id)?.image;
  return `<body class="${shot ? 'has-shot' : ''}">
    <div class="glow"></div>
    ${shot ? `<img class="shot" src="${dataUrl(root + 'hub' + shot, 'image/webp')}" alt=""><div class="fade"></div>` : ''}
    <div class="main"><img class="icon" src="${icon(app)}" alt="">
      <div class="text"><h1>${esc(app.name)}</h1><p>${esc(app.tagline)}</p></div></div>
    <div class="foot">${brand}<div class="chips">${app.tags.includes('Game') ? 'Play it' : 'Open it'} in your Tesla's browser${app.unlisted ? '' : `<span class="chip">${app.tier ? 'Membership' : 'Free'}</span>`}</div></div>
  </body>`;
}

// the hub's own: what a link to frunk.store itself shows
const SITE_ICONS = ['retro', 'doom', 'duke3d', 'wolf3d', 'stockfish', 'mahjong', 'planes', 'weather', 'neverball', 'openttd', 'keen4', 'billiards'];
function siteCard() {
  const icons = SITE_ICONS.map(id => catalog.apps.find(a => a.id === id)).filter(Boolean);
  return `<body>
    <style>
      .site { position: absolute; left: 72px; top: 0; bottom: 0; width: 560px; display: flex; flex-direction: column; justify-content: center; }
      .site .brand { font-size: 76px; gap: 22px; margin-bottom: 34px; }
      .site .brand img { width: 104px; height: 104px; }
      .site h2 { font: 600 40px/1.25 U; letter-spacing: -.01em; margin-bottom: 26px; }
      .site p { font-size: 29px; -webkit-line-clamp: 3; }
      .grid { position: absolute; right: -40px; top: 50%; display: grid; grid-template-columns: repeat(4, 118px); gap: 24px; transform: translateY(-50%) rotate(-8deg); }
      .grid img { width: 118px; height: 118px; border-radius: 22.9%; filter: drop-shadow(0 12px 24px rgba(0,0,0,.5)); }
    </style>
    <div class="glow" style="background: radial-gradient(760px 560px at 78% 50%, rgba(255,181,71,.16), transparent 70%)"></div>
    <div class="grid">${icons.map(app => `<img src="${icon(app)}" alt="">`).join('')}</div>
    <div class="site">${brand}
      <h2>Games and apps made for your Tesla's browser</h2>
      <p>Retro consoles, classic shooters, chess, weather, a live flight radar and more. Nothing to install.</p>
    </div>
  </body>`;
}

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
async function draw(name, body) {
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${style}</style></head>${body}</html>`);
  await page.evaluate(() => document.fonts.ready);
  // a long name gets smaller until it fits in two lines
  await page.evaluate(() => {
    const h1 = document.querySelector('.main h1');
    if (!h1) return;
    let size = parseFloat(getComputedStyle(h1).fontSize);
    while (size > 36 && (h1.scrollWidth > h1.clientWidth || h1.getClientRects().length && h1.offsetHeight > size * 1.1 * 2 + 1)) {
      h1.style.fontSize = `${size -= 2}px`;
    }
  });
  // JPEG: the glow and screenshots make a PNG 200 to 500 KB
  await page.screenshot({ path: `${out}${name}.jpg`, type: 'jpeg', quality: 88 });
}

if (!only.length || only.includes('frunk')) await draw('frunk', siteCard());
for (const app of catalog.apps) {
  if (only.length && !only.includes(app.id)) continue;
  await draw(app.id, appCard(app));
}
await browser.close();
console.log(`build-og: wrote ${only.length ? only.join(', ') : `frunk and ${catalog.apps.length} apps`} to hub/og/`);
