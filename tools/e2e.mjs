// End-to-end check of the hub and every sample app, at the Model 3 browser
// viewport. Uses the system Chrome through playwright-core. The dev server
// needs FRUNK_FAKE=1 when .env.local has real keys, for the membership checks.
//
//   node tools/e2e.mjs                       # against `npm run dev`
//   node tools/e2e.mjs https://frunk.store   # against production
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://localhost:5173';
const dev = base.includes('localhost');
// the apps are on the port after the hub's, as tools/dev.mjs serves them
const appsBase = process.env.APPS_BASE || (dev ? `http://127.0.0.1:${Number(new URL(base).port) + 1}` : 'https://frunk-apps.vercel.app');
// The car's screen is 1.53, but Chrome 159 lays a page's frames out at the
// wrong size when that is emulated, so the checks run at 1 (SCALE=1.53 for the other)
const SCALE = Number(process.env.SCALE) || 1;
const shots = new URL('../.e2e/', import.meta.url).pathname;
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
// The checks run on a screen that has the Full membership, just checked, so
// the apps that come with it open. The membership checks use outsider().
const asMember = host => {
  try { if (location.host === host) localStorage.setItem('frunk.member', JSON.stringify({ pass: 'e2e', tier: 'full', kind: 'card', at: Date.now() })); } catch {}
};
const outsider = options => newContext(options);
const newContext = browser.newContext.bind(browser);
browser.newContext = async options => {
  const context = await newContext(options);
  await context.addInitScript(asMember, new URL(appsBase).host);
  return context;
};
const newPage = browser.newPage.bind(browser);
browser.newPage = async options => {
  const page = await newPage(options);
  await page.addInitScript(asMember, new URL(appsBase).host);
  return page;
};
const page = await browser.newPage({ viewport: { width: 773, height: 601 }, deviceScaleFactor: SCALE, hasTouch: true });

// Serve CelesTrak orbit data from a local copy refreshed at most once a day:
// CelesTrak blocks clients that download the same data too often.
async function celestrak(group) {
  const file = `${shots}celestrak-${group}.json`;
  try { if (Date.now() - statSync(file).mtimeMs < 86400_000) return readFileSync(file, 'utf8'); } catch {}
  const body = await (await fetch(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=json`)).text();
  JSON.parse(body); // throws on CelesTrak's plain-text rate-limit note
  writeFileSync(file, body);
  return body;
}
await page.route('https://celestrak.org/**', async route => {
  const group = new URL(route.request().url()).searchParams.get('GROUP');
  route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: await celestrak(group) });
});

const errors = [];
page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
page.on('console', m => {
  if (m.type() !== 'error') return;
  // Pit Stop asks again when OpenStreetMap is busy; the check below fails if it never answers
  if (m.location().url.includes('/api/places') && m.text().includes('status of 503')) return;
  // The Audiobooks check cuts the connection to a chapter on purpose
  if (m.location().url.includes('archive.org/download/') && m.text().includes('ERR_FAILED')) return;
  // My Data's restore check drops the car's first download of a piece on purpose
  if (m.location().url.includes('/api/transfer?op=take') && m.text().includes('ERR_FAILED')) return;
  errors.push(`console: ${m.text()}`);
});

let failed = 0;
// ONLY=freedoom node tools/e2e.mjs runs just the checks with that in their name (a|b for several)
const only = process.env.ONLY;
async function check(name, fn) {
  if (only && !only.split('|').some(o => name.includes(o)) && name !== 'no console or page errors') return;
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) {
    if (e.message.startsWith('SKIP: ')) { console.log(`skip ${name}\n     ${e.message.slice(6)}`); return; }
    failed++; console.log(`FAIL ${name}\n     ${process.env.VERBOSE === "2" ? e.stack : process.env.VERBOSE ? e.message : e.message.split("\n")[0]}`); }
}
const appFrame = () => page.frameLocator('#frame');
// A click that leads to something. At this scale factor the first click after
// a screenshot sometimes never reaches the app's frame, so it's tried again.
async function clickTo(button, target) {
  for (let tries = 0; ; tries++) {
    await button.click();
    try { return await target.waitFor({ timeout: 8000 }); } catch (e) { if (tries === 2) throw e; }
  }
}
// Until the apps' cache has these files. waitForFunction can't ask that: it
// takes an async function's promise for a yes, and doesn't wait.
async function untilCached(target, ...paths) {
  for (const end = Date.now() + 15000; ; ) {
    const missing = await target.evaluate(async paths => {
      const out = [];
      for (const path of paths) if (!(await caches.match(path))) out.push(path);
      return out;
    }, paths);
    if (!missing.length) return;
    if (Date.now() > end) throw new Error(`never cached: ${missing.join(', ')}`);
    await new Promise(r => setTimeout(r, 200));
  }
}
// what the hub's grid shows: the listed apps, then the partner games (partner entries with tags)
const gridApps = catalog => [...catalog.apps.filter(app => !app.unlisted), ...(catalog.partners ?? []).filter(p => p.tags)];
async function openFromHub(name) {
  await page.goto(base + '/');
  await page.waitForSelector('.card');
  // by title, as a tagline may name other apps
  // the first card: an app on the New shelf has a second one further down
  await page.locator('#grid .card').filter({ has: page.locator('h2', { hasText: name }) }).first().click();
  await page.waitForSelector('#loading', { state: 'hidden' });
}

await check('hub lists every catalog app', async () => {
  await page.goto(base + '/');
  await page.waitForSelector('.card');
  const catalog = await (await fetch(base + '/catalog.json')).json();
  // on shelves, so an app on the New shelf has two cards: count the apps
  const want = gridApps(catalog).map(app => app.id).sort();
  const shown = [...new Set(await page.locator('#grid .card').evaluateAll(cards => cards.map(c => c.dataset.app)))].sort();
  if (shown.join() !== want.join()) throw new Error(`expected ${want.length} apps, got ${shown.length}: missing ${want.filter(id => !shown.includes(id)).join(', ') || 'none'}`);
  // every app is on a genre shelf, and every shelf in the catalog lists only real apps
  const shelved = new Set(catalog.shelves.flatMap(shelf => shelf.apps));
  const loose = want.filter(id => !shelved.has(id));
  if (loose.length) throw new Error(`not on any shelf: ${loose.join(', ')}`);
  const unknown = [...shelved].filter(id => !want.includes(id));
  if (unknown.length) throw new Error(`shelves list unknown apps: ${unknown.join(', ')}`);
  if (!(await page.evaluate(() => crossOriginIsolated))) throw new Error('hub not cross-origin isolated');
  await page.screenshot({ path: shots + 'hub.png' });
});

await check('hub partners sit on top and link out', async () => {
  await page.goto(base + '/');
  await page.waitForSelector('#partners .partner');
  const partners = (await (await fetch(base + '/catalog.json')).json()).partners ?? [];
  const links = await page.locator('#partners .partner').evaluateAll(cards => cards.map(a => [a.dataset.partner, a.href, a.target, a.querySelector('img').naturalWidth, a.querySelector('.partner-go').textContent]));
  if (links.length !== partners.length) throw new Error(`expected ${partners.length} partners, got ${links.length}`);
  for (const [i, [id, href, target, width, button]] of links.entries()) {
    if (id !== partners[i].id || new URL(href).href !== new URL(partners[i].url).href) throw new Error(`partner ${id} links to ${href}`);
    if (target !== '_blank') throw new Error(`partner ${id} doesn't open a new tab`);
    if (!width) throw new Error(`partner ${id}'s icon didn't load`);
    if (!button.startsWith(partners[i].action === 'play' ? 'Play on' : 'Visit')) throw new Error(`partner ${id}'s button says "${button}"`);
  }
  // first thing on the page, above the title, two to a row
  const above = await page.evaluate(() => document.getElementById('partners').getBoundingClientRect().bottom <= document.querySelector('h1').getBoundingClientRect().top);
  if (!above) throw new Error('partners not above the title');
  const tops = await page.locator('#partners .partner').evaluateAll(cards => cards.map(a => a.getBoundingClientRect().top));
  if (tops.length > 1 && tops[0] !== tops[1]) throw new Error(`partner cards not side by side: tops ${tops.join(', ')}`);
  // partner games are on the grid too, linking out to the same page in a new tab
  for (const p of partners.filter(p => p.tags)) {
    const card = page.locator(`#grid .card[data-app="${p.id}"]`);
    const [href, target, width, chip] = await card.evaluate(a => [a.href, a.target, a.querySelector('img').naturalWidth, a.querySelector('.partner-tag')?.textContent]);
    if (new URL(href).href !== new URL(p.url).href || target !== '_blank') throw new Error(`grid card for ${p.id} links to ${href} (${target})`);
    if (!width) throw new Error(`grid card for ${p.id}: icon didn't load`);
    if (chip !== 'Partner') throw new Error(`grid card for ${p.id} not marked as a partner's`);
  }
  await page.screenshot({ path: shots + 'partners.png' });
});

await check('hub featured banner shows its apps and opens one', async () => {
  await page.goto(base + '/');
  await page.waitForSelector('#featured .slide');
  const featured = (await (await fetch(base + '/catalog.json')).json()).featured ?? [];
  await page.waitForFunction(() => [...document.querySelectorAll('#featured .slide img')].every(img => img.complete), null, { timeout: 10000 });
  const slides = await page.locator('#featured .slide').evaluateAll(s => s.map(n => [n.dataset.featured, n.querySelector('img')?.naturalWidth ?? 0]));
  if (slides.map(([id]) => id).join() !== featured.map(f => f.app).join()) throw new Error(`slides ${slides.map(([id]) => id).join(', ')}`);
  const blank = slides.filter(([, w]) => !w).map(([id]) => id);
  if (blank.length) throw new Error(`slide pictures didn't load: ${blank.join(', ')}`);
  // above the title, below the partners
  const order = await page.evaluate(() => {
    const y = sel => document.querySelector(sel).getBoundingClientRect();
    return y('#partners').bottom <= y('#featured').top && y('#featured').bottom <= y('h1').top;
  });
  if (!order) throw new Error('banner not between the partners and the title');
  const first = featured[0].app;
  await page.locator(`#featured .slide[data-featured="${first}"]`).click();
  await page.waitForSelector('#loading', { state: 'hidden' });
  if (new URL(page.url()).pathname !== `/app/${first}`) throw new Error(`slide opened ${page.url()}`);
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('fractal renders with worker threads', async () => {
  await openFromHub(/Fractal Explorer/);
  const info = appFrame().locator('#info');
  await info.filter({ hasText: /ms/ }).waitFor({ timeout: 15000 });
  const text = await info.textContent();
  if (!/threads/.test(text)) throw new Error(`not multi-threaded: "${text}"`);
  const frame = page.frames().find(f => f.url().includes('/fractal/'));
  if (!(await frame.evaluate(() => crossOriginIsolated))) throw new Error('app frame not cross-origin isolated');
  console.log(`     ${text}`);
  await page.screenshot({ path: shots + 'fractal.png' });
});

await check('home button closes app', async () => {
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  if (new URL(page.url()).pathname !== '/') throw new Error(`URL not reset: ${page.url()}`);
});

await check('an app closed just before another one opens still finishes its save', async () => {
  await openFromHub(/Brick Breaker/);
  // stands in for a game that needs a moment to save
  await page.frames().find(f => f.url().includes('/breakout/')).evaluate(() => {
    localStorage.removeItem('e2e.saved');
    parent.postMessage({ frunk: 'save-on-close' }, '*');
    addEventListener('message', e => {
      if (e.data?.frunk === 'close') setTimeout(() => { localStorage.setItem('e2e.saved', '1'); parent.postMessage({ frunk: 'closed' }, '*'); }, 400);
    });
  });
  await page.waitForTimeout(100);
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await page.locator('#grid').getByRole('button', { name: /Retro Console/ }).click();
  await page.waitForSelector('#loading', { state: 'hidden' });
  await page.waitForFunction(() => document.querySelectorAll('iframe').length === 1, null, { timeout: 3000 });
  const saved = await page.frames().find(f => f.url().includes('/retro/')).evaluate(() => {
    const was = localStorage.getItem('e2e.saved');
    localStorage.removeItem('e2e.saved');
    return was;
  });
  if (!saved) throw new Error('its save was cut off');
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('home button closes apps opened one after another', async () => {
  // Unloading a frame by navigating it used to add history entries, so the
  // second app's home button only moved its frame back a page
  const before = await page.evaluate(() => history.length);
  for (const name of [/Brick Breaker/, /Retro Console/, /Brick Breaker/]) {
    await page.locator('#grid').getByRole('button', { name }).click();
    await page.waitForSelector('#loading', { state: 'hidden' });
    await page.click('#home');
    await page.waitForSelector('#runner', { state: 'hidden', timeout: 3000 });
  }
  const after = await page.evaluate(() => history.length);
  if (after > before + 1) throw new Error(`history grew from ${before} to ${after}`);
});

await check('hub shows recent apps and filters by category', async () => {
  // the apps opened above, newest first
  const recent = await page.locator('#recent .recent-app').allTextContents();
  if (recent[0] !== 'Brick Breaker' || recent[1] !== 'Retro Console') throw new Error(`recent row: ${recent.join(', ')}`);
  await page.getByRole('button', { name: 'Games', exact: true }).click();
  const games = await page.locator('#grid .card h2').allTextContents();
  if (!games.includes('Retro Console') || games.includes('Weather')) throw new Error(`Games shows ${games.join(', ')}`);
  await page.reload();
  await page.waitForSelector('#grid .card');
  if (await page.locator('#grid .card').count() !== games.length) throw new Error('the filter wasn\'t remembered');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.locator('#recent').getByRole('button', { name: 'Retro Console' }).click();
  await page.waitForSelector('#loading', { state: 'hidden' });
  if (!page.frames().some(f => f.url().includes('/retro/'))) throw new Error('recent app didn\'t open');
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('hub search finds apps and arrow keys move between cards', async () => {
  await page.goto(base + '/');
  await page.waitForSelector('#grid .card');
  await page.fill('#query', 'puzz');
  const found = await page.locator('#grid .card h2').allTextContents();
  if (!found.includes('Logic Puzzles') || found.includes('Weather')) throw new Error(`"puzz" finds ${found.join(', ')}`);
  await page.fill('#query', 'zzzz');
  if (!(await page.locator('#grid .empty').isVisible())) throw new Error('no "no apps match" note');
  await page.fill('#query', 'brick');
  await page.keyboard.press('Enter');   // the keyboard's Search key opens the first app found
  await page.waitForSelector('#loading', { state: 'hidden' });
  if (!(await page.title()).startsWith('Brick Breaker')) throw new Error(`Enter opened "${await page.title()}"`);
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await page.getByRole('button', { name: 'All', exact: true }).click();   // a chip clears the search
  if (await page.inputValue('#query')) throw new Error('the chip left the search in place');
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  // the second card on the first shelf, and its name
  const [focused, want, name] = await page.evaluate(() => {
    const second = document.querySelector('#grid .shelf-row').querySelectorAll('.card')[1];
    return [document.activeElement.dataset.app, second.dataset.app, second.querySelector('h2').textContent];
  });
  if (focused !== want) throw new Error(`down, right focused ${focused}, not ${want}`);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#loading', { state: 'hidden' });
  if (!(await page.title()).startsWith(name)) throw new Error(`Enter opened "${await page.title()}"`);
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('hub cards say whether an app plays best by touch or with a controller', async () => {
  await page.goto(base + '/');
  await page.waitForSelector('#grid .card');
  const catalog = await (await fetch(base + '/catalog.json')).json();
  const bad = gridApps(catalog).filter(app => !['touch', 'controller', 'both'].includes(app.input) || app.tags.some(tag => tag === 'Controller' || tag === 'Touch'));
  if (bad.length) throw new Error(`catalog input missing or old tags: ${bad.map(app => app.id).join(', ')}`);
  const labels = await page.locator('#grid .card').evaluateAll(cards => cards.map(card => [card.dataset.app, card.querySelector('.tag.input')?.textContent]));
  const want = { touch: 'Touch', controller: 'Best with a controller', both: 'Touch or controller' };
  const wrong = labels.filter(([id, text]) => text !== want[gridApps(catalog).find(app => app.id === id).input]);
  if (wrong.length) throw new Error(`cards with the wrong label: ${wrong.map(w => w.join('=')).join(', ')}`);
  // a search finds them by the label (taglines may say it too, so only these are counted)
  await page.fill('#query', 'touch or controller');
  const found = await page.locator('#grid .card').evaluateAll(cards => cards.map(card => card.dataset.app));
  const lost = gridApps(catalog).filter(app => app.input === 'both' && !found.includes(app.id));
  if (lost.length) throw new Error(`"touch or controller" misses ${lost.map(app => app.id).join(', ')}`);
  await page.fill('#query', '');
});

await check('hub favorites: a star puts an app on its own shelf, by touch and controller, and it stays', async () => {
  await page.goto(base + '/');
  await page.evaluate(() => localStorage.removeItem('hub.favorites'));
  await page.reload();
  await page.waitForSelector('#grid .card');
  if (await page.locator('.shelf[data-shelf="favorites"]').count()) throw new Error('an empty Favorites shelf shows');
  const firstShelf = () => page.evaluate(() => {
    const s = document.querySelector('#grid .shelf');
    return [s.dataset.shelf, s.querySelector('.shelf-title').textContent, [...s.querySelectorAll('.card')].map(c => c.dataset.app).join()];
  });
  // starred on a shelf further down, which stays put on the screen as Favorites comes in above it
  const shooters = page.locator('.shelf[data-shelf="shooters"]');
  await shooters.scrollIntoViewIfNeeded();
  const before = await shooters.evaluate(s => s.getBoundingClientRect().top);
  await shooters.locator('.card[data-app="duke3d"] + .star').click();
  if (await page.locator('#runner').isVisible()) throw new Error('the star opened the app');
  const after = await shooters.evaluate(s => s.getBoundingClientRect().top);
  if (Math.abs(after - before) > 1) throw new Error(`the Shooters shelf moved from ${before} to ${after} px`);
  let [id, title, apps] = await firstShelf();
  if (id !== 'favorites' || title !== 'Favorites' || apps !== 'duke3d') throw new Error(`first shelf ${id} "${title}": ${apps}`);
  const pressed = await page.locator('.card[data-app="duke3d"] + .star').evaluateAll(stars => stars.map(s => s.getAttribute('aria-pressed')));
  if (pressed.length < 2 || pressed.some(p => p !== 'true')) throw new Error(`duke3d's stars: ${pressed.join(', ')}`);
  await page.reload();
  await page.waitForSelector('#grid .card');
  [id, , apps] = await firstShelf();
  if (id !== 'favorites' || apps !== 'duke3d') throw new Error(`after a reload the first shelf is ${id}: ${apps}`);
  // a controller's Y stars the card in focus, and the focus stays on it
  await page.evaluate(() => {
    window.testPad = { mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), connected: true, index: 0, id: 'test pad' };
    navigator.getGamepads = () => [window.testPad];
    dispatchEvent(new Event('gamepadconnected'));
  });
  const pressY = async () => {
    await page.evaluate(() => { window.testPad.buttons[3].pressed = true; });
    await page.waitForTimeout(200);
    await page.evaluate(() => { window.testPad.buttons[3].pressed = false; });
    await page.waitForTimeout(200);
  };
  await page.keyboard.press('ArrowDown');   // lights the controller's ring
  await page.evaluate(() => {
    const card = document.querySelector('.shelf[data-shelf="puzzles"] .card[data-app="mahjong"]');
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'center', inline: 'nearest' });
  });
  await pressY();
  [, , apps] = await firstShelf();
  if (apps !== 'mahjong,duke3d') throw new Error(`Y left Favorites as ${apps}`);
  const focused = await page.evaluate(() => `${document.activeElement.closest('.shelf')?.dataset.shelf}/${document.activeElement.dataset.app}`);
  if (focused !== 'puzzles/mahjong') throw new Error(`focus went to ${focused}`);
  if (await page.evaluate(() => getComputedStyle(document.activeElement.nextElementSibling, '::after').content) !== '"Y"') throw new Error('no Y on the focused card\'s star');
  await page.screenshot({ path: shots + 'hub-favorites.png' });
  await pressY();
  [, , apps] = await firstShelf();
  if (apps !== 'duke3d') throw new Error(`a second Y left Favorites as ${apps}`);
  // unstarred by touch on the Favorites shelf itself: the shelf goes once it's empty
  await page.locator('.shelf[data-shelf="favorites"] .star').click();
  if (await page.locator('.shelf[data-shelf="favorites"]').count()) throw new Error('the Favorites shelf stayed when empty');
  const kept = await page.evaluate(() => localStorage.getItem('hub.favorites'));
  if (kept !== '[]') throw new Error(`favorites kept as ${kept}`);
});

await check('hub fits a phone, with the phone controller\'s banner and sheet', async () => {
  const context = await outsider({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
  try {
    const phone = await context.newPage();
    for (const lang of ['en', 'de', 'nl', 'ja']) {
      await phone.addInitScript(lang => { try { localStorage.setItem('hub.lang', JSON.stringify(lang)); } catch {} }, lang);
      await phone.goto(base + '/');
      await phone.waitForSelector('#grid .card');
      await phone.locator('#padPromoHide').waitFor();
      const [wide, close] = await phone.evaluate(() => [document.documentElement.scrollWidth, document.getElementById('padPromoHide').getBoundingClientRect().right]);
      if (wide > 360 || close > 360) throw new Error(`${lang}: the page is ${wide} px wide, the banner's × ends at ${close}`);
      if (lang === 'en') await phone.screenshot({ path: shots + 'hub-phone.png' });
      await phone.click('#padBtn');
      const over = await phone.evaluate(() => { const c = document.querySelector('.pad-card'); return c.scrollWidth - c.clientWidth; });
      if (over > 0) throw new Error(`${lang}: the phone controller's sheet is ${over} px too wide`);
    }
  } finally {
    await context.close();
  }
});

await check('Post to X: a code on the car, one post from the phone', async () => {
  const contexts = [await outsider({ viewport: { width: 773, height: 601 }, hasTouch: true }), await outsider({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true })];
  try {
    for (const c of contexts) c.setDefaultTimeout(10000);
    const [car, phone] = await Promise.all(contexts.map(c => c.newPage()));
    const wrong = [];
    for (const p of [car, phone]) p.on('pageerror', e => wrong.push(e.message));
    // the newest app that's something to post about: My Data isn't
    await car.addInitScript(() => localStorage.setItem('hub.recent', JSON.stringify(['mydata', 'pinball', 'weather'])));
    await car.goto(base + '/');
    await car.locator('#recent .post-btn').click();
    const code = car.locator('#postQr a');
    await code.locator('img').waitFor();   // the library draws on a hidden canvas, and shows it as an image
    if (!(await car.locator('#postHow').textContent()).includes('Pinball')) throw new Error('the sheet names another app');
    await car.screenshot({ path: shots + 'post-car.png' });
    const link = await code.getAttribute('href');
    await car.keyboard.press('Escape');
    await car.locator('#postSheet').waitFor({ state: 'hidden' });

    await phone.goto(link);
    await phone.locator('#picture').waitFor();
    await phone.waitForFunction(() => document.getElementById('picture').naturalWidth === 1200);
    const text = await phone.locator('#text').textContent();
    if (!text.includes('playing Pinball') || /\w\.\w/.test(text)) throw new Error(`the post says "${text}"`);   // a link would cost more
    const write = await phone.locator('#write').getAttribute('href');
    if (!write.startsWith('https://x.com/intent/post?text=Parked%20') || !write.endsWith('app%2Fpinball')) throw new Error(`the link to write it: ${write}`);
    await phone.screenshot({ path: shots + 'post-phone.png' });
    if (!dev) return;   // no real posts from here

    const log = async () => (await fetch(`http://127.0.0.1:${Number(new URL(appsBase).port) + 2}/log`)).json();
    const had = (await log()).posts.length;
    const send = async choice => {
      await phone.goto(link);
      await phone.locator('#form button').click();
      await phone.locator(choice).click();
      await phone.locator('#msg').waitFor();
    };
    await send('#cancel');
    if (!phone.url().includes('e=no') || (await log()).posts.length !== had) throw new Error('refusing at X still posted');
    await send('#allow');
    const now = await log();
    if (had === 0) {   // the pretend X, as the real one, takes the same words once
      if (now.posts.length !== 1 || now.posts[0].text !== text) throw new Error(`it posted ${JSON.stringify(now.posts)}`);
      if (await phone.locator('#see').getAttribute('href') !== `https://x.com/i/status/${now.posts[0].id}`) throw new Error('no link to the post');
      await phone.screenshot({ path: shots + 'post-done.png' });
      await send('#allow');
    }
    if (!phone.url().includes('e=same') || await phone.locator('#form').isVisible()) throw new Error('the same post again was not turned down');
    if ((await log()).live) throw new Error('a sign-in was not handed back');
    // a sign-in begun in another browser ends here with nothing
    await phone.goto(`${appsBase}/api/x?state=abc&code=def`);
    await phone.locator('#msg').waitFor();
    if (!phone.url().startsWith(`${base}/post/`) || !phone.url().includes('e=old')) throw new Error(`a stray sign-in went to ${phone.url()}`);
    if (wrong.length) throw new Error(wrong.join('; '));
    for (const lang of ['de', 'nl', 'nb', 'ja', 'ko', 'zh-Hans', 'zh-Hant']) {
      await phone.goto(`${base}/post/?app=pinball&l=${lang}`);
      await phone.locator('#form button').waitFor();
      const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
      if (wide > 390 || await phone.locator('#form button').textContent() === 'Sign in to X and post') throw new Error(`${lang}: ${wide} px wide, or not translated`);
    }
  } finally {
    for (const c of contexts) await c.close();
  }
});

await check('hub footer links open in the same tab', async () => {
  await page.goto(base + '/');
  await page.waitForSelector('#grid .card');
  // a new tab may be a dead tap in the car's browser, in any language
  const links = await page.locator('.foot a[href^="https:"]').evaluateAll(as => as.map(a => [a.href, a.target]));
  if (links.length < 3 || links.some(([, target]) => target)) throw new Error(`footer links: ${links.map(l => l.join(' ')).join(', ')}`);
  for (const code of ['zh-Hant', 'zh-Hans', 'de', 'nb', 'nl', 'ja', 'ko']) {
    const ui = (await (await fetch(`${base}/lang/${code}.json`)).json()).ui;
    if (/target=/.test(ui.follow + ui.referral)) throw new Error(`${code}'s footer links open a new tab`);
  }
  await page.route('https://buymeacoffee.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>coffee</title>' }));
  let popup = false;
  const onPage = () => { popup = true; };
  page.context().on('page', onPage);
  try {
    await page.click('a.coffee');
    await page.waitForURL('https://buymeacoffee.com/frunkstore', { timeout: 5000 });
    if (popup) throw new Error('it opened a new tab');
    await page.goBack();
    await page.waitForSelector('#grid .card');
  } finally {
    page.context().off('page', onPage);
    await page.unroute('https://buymeacoffee.com/**');
  }
});

await check('hub badges a new app until it is opened', async () => {
  // Brick Breaker made new today, so the check doesn't depend on the catalog's real dates
  const today = new Date().toLocaleDateString('sv');
  // on the context, so it reaches the hub's service worker too
  await page.context().route('**/catalog.json', async route => {
    const catalog = await (await route.fetch()).json();
    catalog.apps.find(app => app.id === 'breakout').added = today;
    route.fulfill({ json: catalog });
  });
  try {
    await page.evaluate(() => localStorage.removeItem('hub.opened'));
    await page.reload();
    // new today, so it's on the New shelf as well as its own: two cards
    const card = page.locator('#grid .card[data-app="breakout"]');
    await card.first().locator('.badge', { hasText: 'New' }).waitFor({ timeout: 3000 });
    if (await card.count() !== 2) throw new Error(`breakout has ${await card.count()} cards, not 2 (New shelf)`);
    await card.first().click();
    await page.waitForSelector('#loading', { state: 'hidden' });
    await page.click('#home');
    await page.waitForSelector('#runner', { state: 'hidden' });
    if (await card.locator('.badge').count()) throw new Error('badge still shown after opening');
    await page.reload();
    await page.waitForSelector('#grid .card');
    if (await card.locator('.badge').count()) throw new Error('badge back after a reload');
  } finally {
    await page.context().unroute('**/catalog.json');
  }
});

await check('hub switches language and remembers it', async () => {
  const zh = await (await fetch(base + '/lang/zh-Hant.json')).json();
  await page.goto(base + '/');
  await page.waitForSelector('#grid .card');
  await page.click('#langBtn');
  await page.getByRole('menuitemradio', { name: '繁體中文' }).click();
  await page.locator('h1', { hasText: zh.ui.title }).waitFor({ timeout: 3000 });
  const names = await page.locator('#grid .card h2').allTextContents();
  if (!names.includes(zh.apps.breakout.name)) throw new Error(`cards not translated: ${names.join(', ')}`);
  // partners marked hideLangs "zh" (real-money betting) stay out of the Chinese hub
  const hidden = ((await (await fetch(base + '/catalog.json')).json()).partners ?? []).filter(p => p.hideLangs?.includes('zh')).map(p => p.id);
  for (const id of hidden) {
    if (await page.locator(`#partners [data-partner="${id}"], #grid .card[data-app="${id}"]`).count()) throw new Error(`partner ${id} shows in the Chinese hub`);
  }
  await page.reload();
  await page.locator('h1', { hasText: zh.ui.title }).waitFor({ timeout: 3000 });
  const state = await page.evaluate(() => ({ lang: document.documentElement.lang, waiting: document.documentElement.classList.contains('i18n-wait') }));
  if (state.lang !== 'zh-Hant' || state.waiting) throw new Error(`after reload: ${JSON.stringify(state)}`);
  await page.click('#langBtn');
  await page.getByRole('menuitemradio', { name: 'English' }).click();
  await page.locator('h1', { hasText: "Apps for your car's browser" }).waitFor({ timeout: 3000 });
  if (!(await page.locator('#grid .card h2').allTextContents()).includes('Brick Breaker')) throw new Error('cards not back in English');
});

await check('hub footer shows live token cards', async () => {
  const mints = ['CBsg6Nr9UoTPsLhqNHTbaFt4c6qcNgrnbntwabdQpump', 'roNinuSrZUqNcsqVT4tkRdBR5nswruJxQEN3MqSqWYy'];
  await page.goto(base + '/');
  await page.waitForSelector('#grid .card');
  // Before their prices come, the cards still sit in the footer (a class
  // clash once laid them over the top of the page until it was scrolled)
  const misplaced = await page.evaluate(() => [...document.querySelectorAll('.coin')]
    .filter(c => getComputedStyle(c).position !== 'static' || c.getBoundingClientRect().top < document.querySelector('.foot').getBoundingClientRect().top).length);
  if (misplaced) throw new Error(`${misplaced} token card(s) out of the footer before loading`);
  await page.locator('.token').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => !document.querySelector('.coin-waiting'), null, { timeout: 20000 });
  const cards = await page.evaluate(() => [...document.querySelectorAll('.coin')].map(c => ({
    ca: c.querySelector('code').textContent,
    price: c.querySelector('.coin-value').textContent,
    line: c.querySelector('.coin-line').getAttribute('d') || '',
    stats: [...c.querySelectorAll('dd')].map(d => d.textContent),
  })));
  if (JSON.stringify(cards.map(c => c.ca)) !== JSON.stringify(mints)) throw new Error(`addresses: ${cards.map(c => c.ca).join(', ')}`);
  for (const c of cards) {
    if (!c.price.startsWith('$') || c.stats.some(v => v === '–')) throw new Error(`no numbers for ${c.ca}: ${c.price} ${c.stats.join(' ')}`);
    if ((c.line.match(/L/g) || []).length < 2) throw new Error(`no price line for ${c.ca}`);
  }
  await page.click('.token-ranges [data-range="1h"]');
  await page.waitForFunction(() => !document.querySelector('.coin-waiting'), null, { timeout: 20000 });
  if (await page.getAttribute('.token-ranges [data-range="1h"]', 'aria-pressed') !== 'true') throw new Error('range button not pressed');
  await page.locator('.token').screenshot({ path: shots + 'hub-tokens.png' });
  await page.evaluate(() => localStorage.removeItem('hub.tokenRange'));
  // the tokens stay out of the Chinese hub
  await page.evaluate(() => localStorage.setItem('hub.lang', '"zh-Hans"'));
  await page.reload();
  await page.waitForSelector('#grid .card');
  if (await page.locator('.token').isVisible()) throw new Error('tokens show in the Chinese hub');
  await page.evaluate(() => localStorage.removeItem('hub.lang'));
});

await check('referral shows only in the Americas and Europe', async () => {
  const cases = [
    ['America/Denver', 'en', true],
    ['America/Toronto', 'en', true],
    ['Pacific/Honolulu', 'en', true],
    ['Europe/Berlin', 'de', true],
    ['America/Los_Angeles', 'zh-Hant', true],
    ['Asia/Taipei', 'zh-Hant', false],
    ['Asia/Hong_Kong', 'en', false],
    ['Asia/Singapore', 'zh-Hans', false],
    ['Asia/Tokyo', 'ja', false],
    ['Australia/Sydney', 'en', false],
    ['UTC', 'en', true],
    ['UTC', 'zh-Hant', false],
  ];
  for (const [timezoneId, code, referral] of cases) {
    const context = await browser.newContext({ viewport: { width: 773, height: 601 }, timezoneId });
    try {
      const p = await context.newPage();
      await p.addInitScript(c => localStorage.setItem('hub.lang', JSON.stringify(c)), code);
      await p.goto(base + '/');
      await p.waitForSelector('.card');
      const shown = await p.locator('.referral').isVisible();
      if (shown !== referral) throw new Error(`${timezoneId} in ${code}: referral ${shown}`);
    } finally {
      await context.close();
    }
  }
});

await check('every language has every string', async () => {
  // compares each language's file with the English on the page: every key,
  // the same links and markup, the same {placeholders}, every app and tag
  const problems = await page.evaluate(async () => {
    const { LANGS, EN_UI } = await import('/i18n.js');
    const catalog = await (await fetch('/catalog.json')).json();
    const en = { ...EN_UI };
    for (const node of document.querySelectorAll('[data-i18n]')) en[node.dataset.i18n] = node.innerHTML;
    for (const node of document.querySelectorAll('[data-i18n-label]')) en[node.dataset.i18nLabel] = node.getAttribute('aria-label');
    for (const node of document.querySelectorAll('[data-i18n-title]')) en[node.dataset.i18nTitle] = node.title;
    const shape = html => {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const tags = [...tpl.content.querySelectorAll('*')].map(n => n.tagName + ' ' + (n.getAttribute('href') ?? ''));
      return [...tags, ...(html.match(/\{\w+\}/g) ?? [])].sort().join(', ');
    };
    const tags = new Set(catalog.apps.flatMap(app => app.tags));
    const problems = [];
    for (const [code] of LANGS.slice(1)) {
      const file = await (await fetch(`/lang/${code}.json`)).json();
      for (const key of Object.keys(en)) {
        if (!(key in file.ui)) problems.push(`${code}: no ${key}`);
        else if (shape(file.ui[key]) !== shape(en[key])) problems.push(`${code}: ${key} has "${shape(file.ui[key])}", English has "${shape(en[key])}"`);
      }
      for (const key of Object.keys(file.ui)) if (!(key in en)) problems.push(`${code}: unused ${key}`);
      for (const app of catalog.apps) if (!file.apps[app.id]?.tagline) problems.push(`${code}: no tagline for ${app.id}`);
      for (const p of catalog.partners ?? []) if (!file.apps[p.id]?.tagline || !file.apps[p.id]?.about) problems.push(`${code}: no tagline or about for partner ${p.id}`);
      for (const tag of tags) if (!file.tags[tag]) problems.push(`${code}: no tag ${tag}`);
    }
    return problems;
  });
  if (problems.length) throw new Error(problems.join('\n'));
});

await check('breakout runs and launches', async () => {
  await openFromHub(/Brick Breaker/);
  const frame = page.frames().find(f => f.url().includes('/breakout/'));
  await frame.waitForFunction(() => document.title.includes('fps'), null, { timeout: 10000 });
  await page.mouse.click(386, 400);
  await page.waitForTimeout(600);
  const msg = await appFrame().locator('#msg').textContent();
  if (msg.trim()) throw new Error(`still showing message after launch: "${msg}"`);
  console.log(`     ${await frame.title()}`);
  await page.screenshot({ path: shots + 'breakout.png' });
});

await check('old ?app= link redirects to /app/ path', async () => {
  await page.goto(base + '/?app=breakout');
  await page.waitForFunction(() => location.pathname === '/app/breakout');
});

await check('app pages have their own link previews, and the sitemap lists them', async () => {
  const catalog = await (await fetch(base + '/catalog.json')).json();
  const head = async path => {
    const res = await fetch(base + path);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    const html = await res.text();
    const tag = (attr, name) => html.match(new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`))?.[1];
    return { html, title: tag('property', 'og:title'), image: tag('property', 'og:image'), canonical: html.match(/<link rel="canonical" href="([^"]*)"/)?.[1] };
  };
  // each app names itself and has its own image (npm run build:og after adding one)
  for (const app of catalog.apps) {
    const page = await head(`/app/${app.id}`);
    if (!page.title?.startsWith(app.name.replace(/&/g, '&amp;').replace(/"/g, '&quot;'))) throw new Error(`/app/${app.id} og:title is "${page.title}"`);
    if (page.canonical !== `https://frunk.store/app/${app.id}`) throw new Error(`/app/${app.id} canonical is ${page.canonical}`);
    if (page.image !== `https://frunk.store/og/${app.id}.jpg`) throw new Error(`/app/${app.id} has no preview image of its own: run npm run build:og`);
    if (!!app.unlisted !== page.html.includes('name="robots" content="noindex"')) throw new Error(`/app/${app.id} noindex should be ${!!app.unlisted}`);
  }
  const image = await fetch(base + '/og/doom.jpg');
  if (!image.ok || image.headers.get('content-type') !== 'image/jpeg') throw new Error(`/og/doom.jpg: ${image.status} ${image.headers.get('content-type')}`);
  const home = await head('/');
  if (home.canonical !== 'https://frunk.store/' || !(await fetch(base + new URL(home.image).pathname)).ok) throw new Error('home page preview is wrong');
  // an id the catalog doesn't have still gets the hub, which goes home
  if ((await head('/app/no-such-app')).canonical !== 'https://frunk.store/') throw new Error('unknown /app/ id did not get the home page');
  const sitemap = await (await fetch(base + '/sitemap.xml')).text();
  const listed = catalog.apps.filter(a => !a.unlisted);
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  if (locs.length !== listed.length + 3 || listed.some(a => !locs.includes(`https://frunk.store/app/${a.id}`))) throw new Error(`sitemap has ${locs.length} pages for ${listed.length} apps`);
  if (!(await (await fetch(base + '/robots.txt')).text()).includes('Sitemap: https://frunk.store/sitemap.xml')) throw new Error('robots.txt has no sitemap');
  // the page keeps its fuller title with the app open, and the hub's own once it closes
  await page.goto(base + '/app/breakout');
  await page.waitForSelector('#loading', { state: 'hidden' });
  if (await page.title() !== 'Brick Breaker · Tesla browser game · frunk.store') throw new Error(`title with the app open: ${await page.title()}`);
  await page.click('#home');
  await page.waitForFunction(() => document.title === 'frunk.store · Games and apps for your Tesla\'s browser');
});

await check('probe deep link + isolation inside frame', async () => {
  await page.goto(base + '/app/probe');
  const frame = await (async () => {
    for (let i = 0; i < 50; i++) {
      const f = page.frames().find(f => f.url().includes('/probe/'));
      if (f) return f;
      await page.waitForTimeout(100);
    }
    throw new Error('probe frame never loaded');
  })();
  await frame.waitForFunction(() => document.getElementById('status').textContent.startsWith('Probe done'));
  const json = JSON.parse(await frame.locator('#json').textContent());
  if (json.Compute.crossOriginIsolated !== true) throw new Error('probe reports crossOriginIsolated false');
  await page.screenshot({ path: shots + 'probe.png' });
});

await check('sleep sounds preset starts audio', async () => {
  await openFromHub(/Sleep Sounds/);
  await appFrame().getByRole('button', { name: 'Rainy night' }).click();
  await appFrame().locator('.tile.on').nth(1).waitFor({ timeout: 5000 });
  const frame = page.frames().find(f => f.url().includes('/sleep/'));
  const running = await frame.evaluate(() => new Promise(r => setTimeout(() => r(document.querySelectorAll('.tile.on').length), 300)));
  if (running !== 2) throw new Error(`expected 2 active sounds, got ${running}`);
  await appFrame().getByRole('button', { name: 'Stop all' }).click();
  await page.screenshot({ path: shots + 'sleep.png' });
});

await check('campfire renders', async () => {
  await openFromHub(/Campfire/);
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 8000 });
  console.log(`     ${await appFrame().locator('#fps').textContent()}`);
  await page.screenshot({ path: shots + 'campfire.png' });
});

await check('star map draws after picking a place', async () => {
  await openFromHub(/Star Map/);
  const picker = appFrame().locator('.fp-picker');
  if (await picker.isVisible()) await appFrame().getByRole('button', { name: 'Moab' }).click();
  await appFrame().locator('#when').filter({ hasText: /Now ·/ }).waitFor({ timeout: 8000 });
  await page.screenshot({ path: shots + 'stars.png' });
});

await check('weather loads a forecast and tonight\'s sky', async () => {
  await openFromHub(/Weather/);
  // Change place through the shared picker's search (it opens by itself
  // when this browser has no place yet)
  const picker = appFrame().locator('.fp-picker');
  await Promise.race([picker.waitFor({ timeout: 5000 }), appFrame().locator('#temp').filter({ hasText: /°/ }).waitFor({ timeout: 5000 })]).catch(() => {});
  if (!(await picker.isVisible())) await appFrame().locator('#placeBtn').click();
  await picker.locator('.fp-search').fill('Moab');
  // Search results carry a time zone
  await picker.getByRole('button', { name: /Moab.*Utah/ }).first().click();
  const frame0 = page.frames().find(f => f.url().includes('/weather/'));
  const picked = await frame0.evaluate(() => JSON.parse(localStorage.getItem('frunk.place')));
  if (picked.tz !== 'America/Denver') throw new Error(`Moab saved without its time zone: ${JSON.stringify(picked)}`);
  await appFrame().locator('#temp').filter({ hasText: /°/ }).waitFor({ timeout: 15000 });
  // The forecast function takes only 1 km cells, so nearby cars share the CDN's copy
  if ((await fetch(appsBase + '/api/forecast?lat=38.571&lon=-109.55')).status !== 400) throw new Error('off-grid forecast location not rejected');
  const sky = await appFrame().locator('#sky').textContent();
  if (!/Moon/.test(sky)) throw new Error(`sky card missing Moon: "${sky}"`);
  const hours = await appFrame().locator('.hr').count(), days = await appFrame().locator('.day').count();
  if (hours < 24 || days !== 7) throw new Error(`expected 24+ hours and 7 days, got ${hours} and ${days}`);
  console.log(`     ${(await appFrame().locator('#temp').textContent())} ${await appFrame().locator('#desc').textContent()}`);
  // Wind follows the mi/km choice of Pit Stop and What's Around Me, whatever °F/°C says
  const facts = () => appFrame().locator('#facts').textContent();
  if (!/\d mph/.test(await facts())) throw new Error(`wind isn't in mph: ${await facts()}`);
  const frame = page.frames().find(f => f.url().includes('/weather/'));
  await frame.evaluate(() => localStorage.setItem('units.distance', 'km'));
  for (let i = 0; i < 2; i++) {
    await appFrame().locator('#unitBtn').click();
    if (!/\d km\/h/.test(await facts())) throw new Error(`wind isn't in km/h with ${await appFrame().locator('#unitBtn').textContent()}: ${await facts()}`);
  }
  await frame.evaluate(() => localStorage.removeItem('units.distance'));
  await page.screenshot({ path: shots + 'weather.png' });
});

await check('satellite tracker predicts passes', async () => {
  await openFromHub(/Satellite Tracker/);
  const frame = page.frames().find(f => f.url().includes('/satellites/'));
  await frame.waitForFunction(() => !document.getElementById('hero').textContent.includes('Loading')
    && !document.getElementById('hero').textContent.includes('Working'), null, { timeout: 30000 });
  await appFrame().getByRole('button', { name: 'All bright' }).click();
  await appFrame().locator('.pass').first().waitFor({ timeout: 30000 });
  console.log(`     ${(await appFrame().locator('#hero').innerText()).replace(/\s+/g, ' ')} · ${await appFrame().locator('.pass').count()} passes listed`);
  await appFrame().getByRole('button', { name: 'Highlights' }).click();
  await page.screenshot({ path: shots + 'satellites.png' });
});

await check('sky events lists the year ahead', async () => {
  await openFromHub(/Sky Events/);
  const picker = appFrame().locator('.fp-picker');
  if (await picker.isVisible()) await appFrame().getByRole('button', { name: 'Moab' }).click();
  await appFrame().locator('.ev').first().waitFor({ timeout: 15000 });
  const highlights = await appFrame().locator('.ev').count();
  const titles = (await appFrame().locator('.ev h3').allTextContents()).join(' | ');
  for (const want of [/Full .*Moon/, /meteor shower/, /solstice|equinox/]) {
    if (!want.test(titles)) throw new Error(`no ${want} in highlights`);
  }
  if (await appFrame().locator('.pl').count() !== 5) throw new Error('tonight panel missing planets');
  await page.screenshot({ path: shots + 'skyevents.png' });
  await appFrame().getByRole('button', { name: 'Eclipses' }).click();
  const eclipses = await appFrame().locator('.ev').count();
  if (eclipses < 10) throw new Error(`only ${eclipses} eclipses in 5 years`);
  console.log(`     ${highlights} highlights, ${eclipses} eclipses in 5 years`);
  await page.screenshot({ path: shots + 'skyevents-eclipses.png' });
  await appFrame().getByRole('button', { name: 'Highlights' }).click();
});

await check('what\'s around me lists places and opens an article', async () => {
  await openFromHub(/What's Around Me/);
  const picker = appFrame().locator('.fp-picker');
  if (await picker.isVisible()) await appFrame().getByRole('button', { name: 'Moab' }).click();
  await appFrame().locator('.item').first().waitFor({ timeout: 20000 });
  console.log(`     ${await appFrame().locator('#summary').textContent()}`);
  await appFrame().getByRole('button', { name: 'Best known' }).click();
  await appFrame().locator('.item').first().click();
  await appFrame().locator('#article .credit').waitFor({ timeout: 15000 });
  const paras = await appFrame().locator('#article p').count();
  if (paras < 2) throw new Error(`article has ${paras} paragraphs`);
  console.log(`     ${await appFrame().locator('#article h1').textContent()}: ${paras} paragraphs`);
  await page.screenshot({ path: shots + 'nearby.png' });
  await appFrame().getByRole('button', { name: 'Show map' }).click();
  await page.screenshot({ path: shots + 'nearby-map.png' });
});

await check('pit stop lists places with hours and directions', async () => {
  await openFromHub(/Pit Stop/);
  const picker = appFrame().locator('.fp-picker');
  if (await picker.isVisible()) await appFrame().getByRole('button', { name: 'Moab' }).click();
  // A spot the CDN hasn't cached waits on OpenStreetMap's busy servers
  await appFrame().locator('.item').first().waitFor({ timeout: 130000 });
  console.log(`     ${await appFrame().locator('#summary').textContent()}`);
  // Miles or kilometres: the other unit, then back (the choice is shared with the other apps)
  const unit = await appFrame().locator('#unitsBtn').textContent();
  const other = unit === 'mi' ? 'km' : 'mi';
  await appFrame().locator('#unitsBtn').click();
  await appFrame().locator('#unitsBtn').filter({ hasText: other }).waitFor();
  await appFrame().locator('#radii').filter({ hasText: other === 'km' ? '1 km' : '½ mi' }).waitFor();
  await appFrame().locator('.item .dist b').first().filter({ hasText: other === 'km' ? / (m|km)$/ : / (ft|mi)$/ }).waitFor({ timeout: 10000 });
  await appFrame().locator('#unitsBtn').click();
  await appFrame().locator('#unitsBtn').filter({ hasText: unit }).waitFor();
  await appFrame().locator('[data-group="food"]').click();
  await appFrame().locator('.item').first().click();
  await appFrame().locator('#detail .qr canvas').waitFor({ state: 'attached', timeout: 5000 });
  console.log(`     ${await appFrame().locator('#detail h1').textContent()}: ${await appFrame().locator('#detail .sub').textContent()}`);
  await page.screenshot({ path: shots + 'pitstop.png' });
  await appFrame().getByRole('button', { name: 'Show map' }).click();
  await appFrame().locator('[data-group="all"]').click();
  await page.screenshot({ path: shots + 'pitstop-map.png' });
});

await check('planes overhead shows planes, details and only routes that fit', async () => {
  // The function itself, against adsb.lol: it rejects spots off its grid, and answers on it
  if ((await fetch(appsBase + '/api/planes?lat=34.05&lon=-118.2&r=60')).status !== 400) throw new Error('off-grid location not rejected');
  if ((await fetch(appsBase + '/api/planes?lat=34.0&lon=-118.2&r=61')).status !== 400) throw new Error('unknown radius not rejected');
  const live = await fetch(appsBase + '/api/planes?lat=34.0&lon=-118.2&r=30');
  if (live.status === 200) {
    const { now, ac } = await live.json();
    if (!now || !Array.isArray(ac)) throw new Error('unexpected answer from the function');
    if (ac.length && ac[0].length !== 13) throw new Error(`expected 13 fields per plane, got ${ac[0].length}`);
    console.log(`     ${ac.length} planes within 30 nm of Los Angeles, live`);
  } else if (live.status !== 503) throw new Error(`function answered ${live.status}`);

  // The app, with planes placed around whatever spot it asks about. The first
  // sits exactly on the car, so a tap at the map's center finds it.
  let home = null;
  const planes = route => {
    const q = new URL(route.request().url()).searchParams, la = home?.lat ?? +q.get('lat'), lo = home?.lon ?? +q.get('lon');
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        now: Date.now(),
        ac: [
          ['aaaaaa', 'UAL100', la, lo, 12000, 0, 90, 1200, 'B738', 'N12345', 'A3', 0.5, 0],
          ['bbbbbb', 'SKW3883', la + 0.05, lo + 0.05, 30000, 400, 45, 0, 'E75L', 'N241SY', 'A3', 0.5, 0],
        ],
      }),
    });
  };
  const cors = { 'Access-Control-Allow-Origin': '*' };
  const callsign = route => {
    const fits = route.request().url().endsWith('UAL100');
    const stop = (iata_code, municipality, latitude, longitude) => ({ iata_code, municipality, latitude, longitude });
    route.fulfill({
      status: 200, contentType: 'application/json', headers: cors,
      body: JSON.stringify({
        response: {
          flightroute: fits
            ? { airline: { name: 'United Airlines' }, origin: stop('AAA', 'South City/Elsewhere', home.lat - 5, home.lon), destination: stop('BBB', 'North City', home.lat + 5, home.lon) }
            : { airline: { name: 'SkyWest Airlines' }, origin: stop('CCC', 'Far City', home.lat + 40, home.lon + 60), destination: stop('DDD', 'Farther City', home.lat + 42, home.lon + 66) },
        },
      }),
    });
  };
  const aircraft = route => route.fulfill({
    status: 200, contentType: 'application/json', headers: cors,
    body: JSON.stringify({ response: { aircraft: { manufacturer: 'Boeing', type: '737-824', registered_owner: 'United Airlines' } } }),
  });
  let tiles = 0;
  const countTiles = r => { if (r.url().includes('tiles.openfreemap.org/planet/') && r.ok()) tiles++; };
  page.on('response', countTiles);
  await page.route('**/api/planes?*', planes);
  await page.route('https://api.adsbdb.com/v0/callsign/*', callsign);
  await page.route('https://api.adsbdb.com/v0/aircraft/*', aircraft);
  try {
    await openFromHub(/Planes Overhead/);
    const picker = appFrame().locator('.fp-picker');
    await picker.or(appFrame().locator('#map canvas')).first().waitFor();
    if (await picker.isVisible()) await appFrame().getByRole('button', { name: 'Los Angeles' }).click();
    await appFrame().locator('#map canvas').waitFor();
    const frame = page.frames().find(f => f.url().includes('/planes/'));
    home = await frame.evaluate(() => JSON.parse(localStorage.getItem('frunk.place')));

    // The list shows plain names, closest first, and sorts out on the next answer
    // (with a saved place, the first answer came before home was known, so the
    // corrected positions need their 1.5 s slide before the tap below)
    await frame.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(2000);
    await appFrame().locator('.row').filter({ hasText: 'United 100' }).waitFor();
    await appFrame().locator('.row').filter({ hasText: 'SkyWest 3883' }).waitFor();
    await appFrame().locator('#summary').filter({ hasText: '2 planes on this map' }).waitFor();
    const first = await appFrame().locator('.row').first().innerText();
    if (!first.includes('United 100') || !first.includes('Boeing 737-800')) throw new Error(`list starts with ${first}`);
    // The map fetched its tiles under the site's COEP headers
    for (let i = 0; i < 40 && !tiles; i++) await page.waitForTimeout(250);
    if (!tiles) throw new Error('no map tiles loaded');

    // A tap at the map's center lands on the plane above the car
    const box = await appFrame().locator('#map').boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await appFrame().locator('#detail h1').filter({ hasText: 'United 100' }).waitFor();
    await appFrame().locator('#detail .route').filter({ hasText: 'AAA' }).filter({ hasText: 'BBB' }).waitFor();
    const text = await appFrame().locator('#detail').innerText();
    if (!text.includes('Boeing 737-824')) throw new Error('full aircraft type missing');
    if (!text.includes('almost straight up')) throw new Error(`no look direction in: ${text}`);
    if (text.includes('Elsewhere')) throw new Error('long town list not shortened');
    await page.screenshot({ path: shots + 'planes-detail.png' });

    // The other plane's flight number points at a route far from where it is
    await appFrame().locator('#backBtn').click();
    await appFrame().locator('.row').filter({ hasText: 'SkyWest 3883' }).click();
    await appFrame().locator('#detail .noroute').filter({ hasText: 'Route not known' }).waitFor();
    if (await appFrame().locator('#detail .route').count()) throw new Error('route that does not fit was shown');
    await appFrame().locator('#backBtn').click();

    // Miles or kilometres, shared with the other apps
    const unit = await appFrame().locator('#unitsBtn').textContent();
    const other = unit === 'mi' ? 'km' : 'mi';
    await appFrame().locator('#unitsBtn').click();
    await appFrame().locator('.row .far').last().filter({ hasText: other }).waitFor();
    await appFrame().locator('#unitsBtn').click();
    await appFrame().locator('.row .far').last().filter({ hasText: unit }).waitFor();
    await page.screenshot({ path: shots + 'planes.png' });
  } finally {
    page.off('response', countTiles);
    await page.unroute('**/api/planes?*', planes);
    await page.unroute('https://api.adsbdb.com/v0/callsign/*', callsign);
    await page.unroute('https://api.adsbdb.com/v0/aircraft/*', aircraft);
  }
});

await check('flock camera map shows cameras, details and the whole country', async () => {
  const home = { lat: 34.05, lon: -118.24, name: 'Los Angeles' };
  const cameras = route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(route.request().url().endsWith('/34_-120.json') ? {
      at: '2026-12-01T00:00:00Z', brands: ['Flock Safety', 'Genetec'], operators: ['Test Police Department'], mounts: ['pole'],
      // one on the car, so a tap at the map's center finds it, one 0.7 miles north, one far off
      cams: [[home.lat, home.lon, [0, 180], 0, 0, 0, 202611], [home.lat + 0.01, home.lon, [270], 1, -1, -1, 202604], [35.9, -119.9, [], -1, -1, -1, 0]],
    } : { at: '2026-12-01T00:00:00Z', brands: [], operators: [], mounts: [], cams: [] }),
  });
  const frame = () => page.frames().find(f => f.url().includes('/flock/'));
  // on the context, so it reaches the apps' service worker too
  await page.context().route('**/flock/data/*.json', cameras);
  try {
    await openFromHub(/Flock Camera Map/);
    await appFrame().locator('.fp-picker, #map canvas').first().waitFor();
    const before = await frame().evaluate(place => {
      const was = localStorage.getItem('frunk.place');
      localStorage.setItem('frunk.place', JSON.stringify(place));
      for (const key of ['flock.zoom', 'flock.maker']) localStorage.removeItem(key);
      return was;
    }, home);
    await openFromHub(/Flock Camera Map/);
    const count = appFrame().locator('#count');
    await count.filter({ hasText: /^2$/ }).waitFor();
    const rows = appFrame().locator('.row:visible');
    if (!/Flock Safety[^]*Test Police Department/.test(await rows.first().innerText())) throw new Error(`list starts with ${await rows.first().innerText()}`);
    if (!/Genetec[^]*Faces west[^]*N/.test(await rows.nth(1).innerText())) throw new Error(`second row is ${await rows.nth(1).innerText()}`);

    // Other makers can be hidden
    await appFrame().locator('#flockBtn').click();
    await count.filter({ hasText: /^1$/ }).waitFor();
    await appFrame().locator('#everyBtn').click();
    await count.filter({ hasText: /^2$/ }).waitFor();

    // A tap on the camera's dot, once the map has drawn it
    const map = appFrame().locator('#map'), detail = appFrame().locator('#detail');
    const { width, height } = await map.boundingBox();
    for (let i = 0; i < 20 && !(await detail.isVisible()); i++) {
      await map.click({ position: { x: width / 2, y: height / 2 }, force: true });
      await page.waitForTimeout(500);
    }
    await detail.filter({ hasText: 'North and south' }).filter({ hasText: 'Test Police Department' }).filter({ hasText: 'November 2026' }).waitFor();
    await appFrame().locator('#backBtn').click();

    // The real data
    await page.context().unroute('**/flock/data/*.json', cameras);
    await openFromHub(/Flock Camera Map/);
    await count.filter({ hasText: /^\d{2,}$/ }).waitFor();
    await page.screenshot({ path: shots + 'flock.png' });
    await clickTo(appFrame().locator('#allBtn'), count.filter({ hasText: /^1\d\d,\d{3}$/ }));
    await page.screenshot({ path: shots + 'flock-country.png' });
    await frame().evaluate(was => { if (was) localStorage.setItem('frunk.place', was); }, before);
  } finally {
    await page.context().unroute('**/flock/data/*.json', cameras);
  }
});

await check('police tech shows kinds, agencies, sources and the whole country', async () => {
  const home = { lat: 34.05, lon: -118.24, name: 'Los Angeles' };
  const app = appFrame(), frame = () => page.frames().find(f => f.url().includes('/policetech/'));
  const count = app.locator('#count'), rows = app.locator('.row:visible'), tile = name => app.locator('.kind').filter({ hasText: name });
  await openFromHub(/Police Tech Near You/);
  await app.locator('.fp-picker, #map canvas').first().waitFor();
  const before = await frame().evaluate(place => {
    const was = localStorage.getItem('frunk.place');
    localStorage.setItem('frunk.place', JSON.stringify(place));
    localStorage.removeItem('policetech.zoom');
    return was;
  }, home);
  try {
    await openFromHub(/Police Tech Near You/);
    await count.filter({ hasText: /^(9|1[0-2])$/ }).waitFor();
    if (!/Los Angeles Police Department/.test(await rows.first().innerText())) throw new Error(`list starts with ${await rows.first().innerText()}`);
    await app.locator('h2').filter({ hasText: 'Los Angeles County' }).waitFor();
    await app.locator('h2').filter({ hasText: /^California$/ }).waitFor();
    await page.screenshot({ path: shots + 'policetech.png' });

    // One kind: the count is now agencies, and every one listed has it
    await clickTo(tile('Drones'), app.locator('#about').filter({ hasText: 'aircraft' }));
    const drones = await tile('Drones').locator('em').innerText();
    if (await count.innerText() !== drones) throw new Error(`tile says ${drones}, the count ${await count.innerText()}`);
    for (const text of await rows.allInnerTexts()) if (!/drones/i.test(text)) throw new Error(`no drones in ${text}`);

    // An agency, its records and a source's code; the kind picked comes first
    await clickTo(rows.first(), app.locator('.entry').first());
    if (!/Drones/.test(await app.locator('.entry h3').first().innerText())) throw new Error('the kind picked is not first');
    // the QR library draws a canvas, then hides it behind an image of itself
    await clickTo(app.locator('.src').first(), app.locator('.code img:visible, .code canvas:visible').first());
    await page.screenshot({ path: shots + 'policetech-agency.png' });
    await clickTo(app.locator('#backBtn'), app.locator('#kinds'));
    await tile('Drones').click();
    await count.filter({ hasText: /^(9|1[0-2])$/ }).waitFor();

    await clickTo(app.locator('#allBtn'), count.filter({ hasText: /^\d,\d{3}$/ }));
    await page.screenshot({ path: shots + 'policetech-country.png' });

    // Outside the US it says so, and shows the whole country
    await frame().evaluate(() => localStorage.setItem('frunk.place', JSON.stringify({ lat: 51.51, lon: -0.13, name: 'London' })));
    await openFromHub(/Police Tech Near You/);
    await count.filter({ hasText: /^\d,\d{3}$/ }).waitFor();
    await app.locator('#youBtn').click();
    await app.locator('#sumNote').filter({ hasText: 'United States only' }).waitFor();
  } finally {
    await frame()?.evaluate(was => { if (was) localStorage.setItem('frunk.place', was); else localStorage.removeItem('frunk.place'); }, before);
  }
});

await check('ticket towns shows the towns nearby, one town and the whole country', async () => {
  const app = appFrame(), frame = () => page.frames().find(f => f.url().includes('/tickettowns/'));
  const sum = app.locator('#sum'), board = name => app.locator('h2').filter({ hasText: name }).locator('+ .sign .row');
  const at = place => frame().evaluate(p => localStorage.setItem('frunk.place', JSON.stringify(p)), place);
  await openFromHub(/Ticket Towns/);
  await app.locator('.fp-picker, #map canvas').first().waitFor();
  const before = await frame().evaluate(() => {
    const was = localStorage.getItem('frunk.place');
    for (const key of ['tickettowns.zoom', 'tickettowns.sort']) localStorage.removeItem(key);
    return was;
  });
  try {
    await at({ lat: 41.4993, lon: -81.6944, name: 'Cleveland' });
    await openFromHub(/Ticket Towns/);
    await sum.filter({ hasText: /95.*Linndale, OH raised itself/s }).waitFor();
    const first = board('Within 25 miles').first();
    if (!/Linndale/.test(await first.innerText())) throw new Error(`list starts with ${await first.innerText()}`);
    await board('Top of Ohio').first().waitFor();
    await page.screenshot({ path: shots + 'tickettowns.png' });

    // The parts of a town's dollar add up, and its facts are there
    await clickTo(first, app.locator('.facts li').first());
    const parts = await app.locator('.parts li span:last-child').allInnerTexts(), whole = parts.reduce((a, t) => a + parseFloat(t), 0);
    if (Math.abs(whole - 100) > 1) throw new Error(`the parts add up to ${whole}%: ${parts.join(', ')}`);
    await app.locator('.facts').filter({ hasText: /\$8,542.*144 residents.*No\. 1 of/s }).waitFor();
    await page.screenshot({ path: shots + 'tickettowns-town.png' });
    await clickTo(app.locator('#backBtn'), sum);

    await clickTo(app.locator('#allBtn'), app.locator('h2').filter({ hasText: 'Most reliant on fines' }));
    await clickTo(app.locator('[data-sort=total]'), app.locator('h2').filter({ hasText: 'Most fines in all' }));
    if (!/New York, NY/.test(await board('Most fines in all').first().innerText())) throw new Error('New York is not first by total');
    await page.screenshot({ path: shots + 'tickettowns-country.png' });

    // With no ticket town around, it says where the closest is
    await at({ lat: 34.05, lon: -118.24, name: 'Los Angeles' });
    await openFromHub(/Ticket Towns/);
    await sum.filter({ hasText: /The closest ticket town is .+ mi \w+\./ }).waitFor();

    // Outside the US it says so, and shows the whole country
    await at({ lat: 51.51, lon: -0.13, name: 'London' });
    await openFromHub(/Ticket Towns/);
    await sum.filter({ hasText: 'the most in the country' }).waitFor();
    await app.locator('#youBtn').click();
    await sum.filter({ hasText: 'United States only' }).waitFor();
  } finally {
    await frame()?.evaluate(was => {
      for (const key of ['tickettowns.zoom', 'tickettowns.sort']) localStorage.removeItem(key);
      if (was) localStorage.setItem('frunk.place', was); else localStorage.removeItem('frunk.place');
    }, before);
  }
});

await check('audiobooks streams a book, survives a lost connection and remembers the place', async () => {
  await openFromHub(/Audiobooks/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/audiobooks/'));
  await app.locator('.book').first().waitFor();
  await frame().evaluate(() => localStorage.removeItem('audiobooks.progress'));
  await openFromHub(/Audiobooks/);
  await app.locator('.book').first().waitFor();
  const firstScreen = await app.locator('.book').count();
  if (firstScreen < 30 || firstScreen > 100) throw new Error(`${firstScreen} covers on the first screen`);

  // Shelves, then the whole catalog through search. The hub allows no adult content.
  await app.locator('.chip').filter({ hasText: 'Under an hour' }).click();
  await app.locator('#shelves h2').filter({ hasText: 'Under an hour' }).waitFor();
  await app.locator('.book').first().waitFor();
  await app.locator('#search').fill('kama sutra');
  await app.locator('#shelves h2').filter({ hasText: 'Nothing matches' }).waitFor();
  await app.locator('#search').fill('tom sawyer');
  await app.locator('#shelves h2').filter({ hasText: 'tom sawyer' }).waitFor();
  await app.locator('.book[aria-label*="Tom Sawyer"]').first().click();

  // The real Archive: chapters, then audio that plays under the site's COEP headers
  await app.locator('.ch').first().waitFor({ timeout: 30000 });
  const chapters = await app.locator('.ch').count();
  if (chapters < 5) throw new Error(`only ${chapters} chapters`);
  const seconds = () => frame().evaluate(() => document.getElementById('audio').currentTime);
  const playedPast = async (t, timeout = 45000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const state = await frame().evaluate(() => { const a = document.getElementById('audio'); return { t: a.currentTime, err: a.error?.message || '', paused: a.paused, status: document.getElementById('status').textContent }; });
      if (state.t > t && !state.paused) return state.t;
      if (Date.now() > end) throw new Error(`audio stuck: ${JSON.stringify(state)}`);
      await page.waitForTimeout(300);
    }
  };
  await app.locator('#playBtn').click();
  await playedPast(1);
  await app.locator('#fwdSkip').click();
  await playedPast(30);

  // Speed, kept as the book plays; then back to normal for the next run
  const startSpeed = await app.locator('#speedBtn').textContent();
  await app.locator('#speedBtn').click();
  const rate = await frame().evaluate(() => document.getElementById('audio').playbackRate);
  if (rate === 1 && startSpeed === '1×') throw new Error('speed button did nothing');
  while (await app.locator('#speedBtn').textContent() !== '1×') await app.locator('#speedBtn').click();

  // Sleep timer: on, then off again
  await app.locator('#sleepBtn').click();
  await app.locator('#sleepBtn').filter({ hasText: /15 min|14 min/ }).waitFor();
  for (let i = 0; i < 4; i++) await app.locator('#sleepBtn').click();
  await app.locator('#sleepBtn').filter({ hasText: 'off' }).waitFor();

  // A chapter that can't load says so, then plays once the connection is back
  const cut = route => route.abort();
  await page.route('**/*.archive.org/**', cut);
  await page.route('https://archive.org/download/**', cut);
  await app.locator('.ch').nth(2).click();
  await app.locator('#status').filter({ hasText: 'Waiting for a connection' }).waitFor({ timeout: 15000 });
  await page.unroute('**/*.archive.org/**', cut);
  await page.unroute('https://archive.org/download/**', cut);
  await playedPast(1, 60000);
  if (await app.locator('.ch').nth(2).getAttribute('aria-current') !== 'true') throw new Error('chapter 3 not marked as playing');

  // The library shows what's playing, and keeps the book for next time
  await app.locator('#backBtn').click();
  await app.locator('#bar').waitFor();
  await app.locator('#shelves h2').filter({ hasText: 'Keep listening' }).first().waitFor({ timeout: 1000 }).catch(() => {});
  await app.locator('#barPlay').click();
  await app.locator('#barPlay[aria-label="Play"]').waitFor();
  const saved = await frame().evaluate(() => JSON.parse(localStorage.getItem('audiobooks.progress')));
  const entry = Object.values(saved)[0];
  if (!entry || entry.ch !== 2 || !(entry.t > 0)) throw new Error(`saved place: ${JSON.stringify(saved)}`);
  await openFromHub(/Audiobooks/);
  await app.locator('#shelves h2').filter({ hasText: 'Keep listening' }).waitFor();
  await page.screenshot({ path: shots + 'audiobooks.png' });
  await app.locator('.book[aria-label*="Tom Sawyer"]').first().click();
  await app.locator('.ch[aria-current="true"]').waitFor({ timeout: 30000 });
  if (await app.locator('.ch').nth(2).getAttribute('aria-current') !== 'true') throw new Error('did not reopen at chapter 3');
  await app.locator('#playBtn').click();
  const at = await playedPast(Math.max(0.5, entry.t - 6));
  await app.locator('#playBtn').click();
  console.log(`     ${chapters} chapters, picked up at ${at.toFixed(1)} s after saving ${entry.t.toFixed(1)} s`);
  await page.screenshot({ path: shots + 'audiobooks-book.png' });
  await frame().evaluate(() => localStorage.removeItem('audiobooks.progress'));
});

await check('beach conditions shows the sea near a place', async () => {
  await openFromHub(/Beach Conditions/);
  const app = appFrame();
  const frame = page.frames().find(f => f.url().includes('/beach/'));
  const savedPlace = await frame.evaluate(() => localStorage.getItem('frunk.place'));
  const go = async name => {
    if (!(await app.locator('.fp-picker').isVisible())) await app.locator('#placeBtn').click();
    await app.getByRole('button', { name, exact: true }).click();
  };
  await app.locator('.fp-picker, .row').first().waitFor({ timeout: 30000 });
  await go('San Diego');

  // Real readings through the function, real tides from NOAA, all under COEP
  await app.locator('#title').filter({ hasText: 'Near San Diego' }).waitFor({ timeout: 30000 });
  await app.locator('#waveBig').filter({ hasText: /^\d+\.\d (ft|m)$/ }).waitFor({ timeout: 30000 });
  const water = await app.locator('#waterBig').textContent();
  if (!/^-?\d+°[FC]$/.test(water)) throw new Error(`water reads ${water}`);
  await app.locator('#sandText').filter({ hasText: /Tide (rising|falling)/ }).waitFor({ timeout: 30000 });
  const rows = await app.locator('.row').count();
  if (rows < 6) throw new Error(`only ${rows} rows`);
  console.log(`     ${water}, ${await app.locator('#waveBig').textContent()}: ${(await app.locator('#waveWords').textContent())}`);
  console.log(`     ${(await app.locator('#sandText').innerText()).replace(/\n+/g, ' | ')}`);

  // The waves really roll, at the measured period, and the buoy rides them
  const motion = await frame.evaluate(() => [...document.querySelectorAll('.wave, .float')].map(n => ({
    name: n.id, playing: n.getAnimations().some(a => a.playState === 'running'), seconds: getComputedStyle(n).animationDuration,
  })));
  if (motion.length < 2 || !motion.filter(m => m.name.startsWith('wave')).every(m => m.playing)) throw new Error(`no motion: ${JSON.stringify(motion)}`);

  // Units are shared with the other apps
  const unit = await app.locator('#unitsBtn').textContent();
  await app.locator('#unitsBtn').click();
  await app.locator('#waveBig').filter({ hasText: unit === 'mi' ? / m$/ : / ft$/ }).waitFor();
  await app.locator('#unitsBtn').click();
  const degrees = await app.locator('#tempBtn').textContent();
  await app.locator('#tempBtn').click();
  await app.locator('#waterBig').filter({ hasText: degrees === '°F' ? /°C$/ : /°F$/ }).waitFor();
  await app.locator('#tempBtn').click();

  // A station shows only its own numbers; a missing one says so instead of reading as zero
  const partial = await frame.evaluate(() => [...document.querySelectorAll('.row')].slice(1)
    .findIndex(r => !/°/.test(r.querySelector('span').textContent)));
  if (partial >= 0) {
    await app.locator('.row').nth(partial + 1).click();
    await app.locator('#waterBig').filter({ hasText: 'No reading' }).waitFor();
    await app.locator('#waterWords').filter({ hasText: 'from this station' }).waitFor();
    if (await app.locator('.row[aria-pressed="true"]').count() !== 1) throw new Error('station not marked');
    await app.locator('.row').first().click();
    await app.locator('#title').filter({ hasText: 'Near San Diego' }).waitFor();
  }

  // Far from any water, the app says so and drops the local-only numbers
  await go('Moab');
  await app.locator('#where').filter({ hasText: "isn't your local water" }).waitFor({ timeout: 30000 });
  await app.locator('#pickBeach').waitFor();
  if (/ air|wind/.test(await app.locator('#air').innerText())) throw new Error('air or wind from far away');
  if (await app.locator('#alertNote').textContent()) throw new Error('an all-clear far from the water');

  // Outside the US there are readings but no tide times
  await go('London');
  await app.locator('#title').filter({ hasText: 'Near London' }).waitFor({ timeout: 30000 });
  await app.locator('#sandText').filter({ hasText: 'US coasts only' }).waitFor({ timeout: 30000 });

  // Last, as a click right after a screenshot can miss the app
  await go('San Diego');
  await app.locator('#sandText').filter({ hasText: /Tide (rising|falling)/ }).waitFor({ timeout: 30000 });
  const markers = await app.locator('#marker').count();
  if (markers !== 1) throw new Error(`${markers} buoys and piers in the picture`);
  await frame.evaluate(v => { if (v) localStorage.setItem('frunk.place', v); else localStorage.removeItem('frunk.place'); }, savedPlace);
  await page.screenshot({ path: shots + 'beach.png' });
});

await check("what's under me shows the rock layers, fossils and the map", async () => {
  let tiles = 0;
  const countTiles = r => { if (r.url().includes('tiles.macrostrat.org/carto/') && r.ok()) tiles++; };
  page.on('response', countTiles);
  try {
    await openFromHub(/What's Under Me/);
    const app = appFrame();
    const frame = page.frames().find(f => f.url().includes('/under/'));
    const savedPlace = await frame.evaluate(() => localStorage.getItem('frunk.place'));
    const go = async name => {
      if (!(await app.locator('.fp-picker').isVisible())) await app.locator('#placeBtn').click();
      await app.locator('.fp-picker').getByRole('button', { name }).click();
    };
    const picker = app.locator('.fp-picker');
    await picker.or(app.locator('#rockPanel h1')).first().waitFor({ timeout: 30000 });
    await go('Moab');

    // Real data: the surface here, then the layers below it, oldest last
    await app.locator('#rockPanel .where').filter({ hasText: 'At the surface' }).waitFor({ timeout: 30000 });
    const layers = await app.locator('.layer').count();
    if (layers < 5) throw new Error(`only ${layers} layers at Moab`);
    const top = await app.locator('#rockPanel').innerText();
    if (!/years old/.test(top) || !/one day/.test(top) || !/The world back then/.test(top)) throw new Error(`missing words: ${top}`);
    console.log(`     ${layers} layers at Moab, surface ${await app.locator('#rockPanel h1').textContent()}`);

    // A deep layer explains itself, including where the plates had this spot
    await app.locator('.layer').nth(4).click();
    await app.locator('#rockPanel .where').filter({ hasText: 'Deeper in this region' }).waitFor();
    // (the GPlates service is sometimes down; the app then leaves that line out)
    const plates = await fetch('https://gws.gplates.org/reconstruct/reconstruct_points/?points=-109.55,38.57&time=150&model=MULLER2022', { signal: AbortSignal.timeout(10000) }).then(r => r.ok, () => false);
    if (plates) await app.locator('#driftLine').filter({ hasText: /this spot/ }).waitFor({ timeout: 15000 });
    console.log(`     ${plates ? await app.locator('#driftLine').textContent() : 'GPlates is down, so where the plates had this spot wasn\'t checked'}`);

    // Height above sea level follows the mi/km choice shared with other apps
    const unit = await app.locator('#unitsBtn').textContent();
    await app.locator('#unitsBtn').click();
    await app.locator('#groundLine').filter({ hasText: unit === 'mi' ? / m above/ : / ft above/ }).waitFor();
    await app.locator('#unitsBtn').click();
    await app.locator('#groundLine').filter({ hasText: unit === 'mi' ? / ft above/ : / m above/ }).waitFor();

    // Fossils near Moab include dinosaurs
    await app.locator('#tabFossils').click();
    await app.locator('.group h3').filter({ hasText: 'Dinosaurs' }).waitFor({ timeout: 30000 });
    console.log(`     ${await app.locator('#tabFossils').textContent()}: ${(await app.locator('.group').first().innerText()).replace(/\n+/g, ' | ')}`);
    await page.screenshot({ path: shots + 'under-fossils.png' });

    // The map loads Macrostrat's tiles under the site's COEP headers; a tap looks somewhere else
    await app.locator('#tabMap').click();
    await app.locator('#map canvas').waitFor({ timeout: 15000 });
    for (let i = 0; i < 60 && !tiles; i++) await page.waitForTimeout(250);
    if (!tiles) throw new Error('no geologic map tiles loaded');
    await app.locator('#mapNote').filter({ hasText: 'Tap anywhere' }).waitFor();
    await page.waitForTimeout(1500);
    const box = await app.locator('#map').boundingBox();
    await page.touchscreen.tap(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await app.locator('#backRow').waitFor({ timeout: 5000 });
    await app.locator('#tabRock').click();
    await app.locator('#rockPanel h1').waitFor({ timeout: 30000 });
    await app.locator('#backBtn').click();
    await app.locator('#backRow').waitFor({ state: 'hidden' });
    await app.locator('#rockPanel .where').filter({ hasText: 'under you' }).waitFor({ timeout: 30000 });
    await page.screenshot({ path: shots + 'under.png' });

    // Outside North America there's no deep column, and the app says so
    await go('London');
    await app.locator('.coreEnd').filter({ hasText: 'mostly North America' }).waitFor({ timeout: 30000 });
    console.log(`     London: ${await app.locator('#rockPanel h1').textContent()}`);
    await frame.evaluate(v => { if (v) localStorage.setItem('frunk.place', v); else localStorage.removeItem('frunk.place'); }, savedPlace);
  } finally {
    page.off('response', countTiles);
  }
});

await check('road trip postcard draws a card and hands it to the phone', async () => {
  await openFromHub(/Road Trip Postcard/);
  const app = appFrame();
  const picker = app.locator('.fp-picker');
  await picker.or(app.locator('#qr a')).first().waitFor({ timeout: 20000 });
  if (!(await picker.isVisible())) await app.locator('#placeBtn').click();
  await picker.getByRole('button', { name: 'Moab' }).click();

  // The name comes from the place chosen, the map fills the letters, and the code follows
  await app.locator('#names .chip[aria-pressed="true"]').filter({ hasText: 'Moab' }).waitFor({ timeout: 20000 });
  await app.locator('#names .chip').filter({ hasText: 'Utah' }).waitFor({ timeout: 20000 });
  // The status line empties once the map has been drawn into the letters.
  // The map's tiles come from outside; late in a full run they can take
  // over 40 seconds, so allow 90.
  for (let i = 0; ; i++) {
    if (!(await app.locator('#status').textContent())) break;
    if (i > 450) throw new Error(`stuck on: ${await app.locator('#status').textContent()}`);
    await page.waitForTimeout(200);
  }
  const link = async () => decodeURIComponent((await app.locator('#qr a').getAttribute('href')).replace(/\+/g, ' '));
  const linkHas = async text => {
    for (let i = 0; i < 40; i++) { if ((await link()).includes(text)) return; await page.waitForTimeout(100); }
    throw new Error(`link lacks ${text}: ${await link()}`);
  };
  await linkHas('n=Moab');
  await linkHas('la=38.57');   // about 1 km, not the exact spot
  // Most of a real card is many colors. A blank or failed canvas isn't.
  const colors = () => page.frames().find(f => f.url().includes('/postcard/')).evaluate(() => {
    const c = document.getElementById('card'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, seen = new Set();
    for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | d[i + 2] >> 3);
    return seen.size;
  });
  await page.waitForTimeout(400);
  const n = await colors();
  if (n < 60) throw new Error(`card looks blank: ${n} colors`);
  await page.screenshot({ path: shots + 'postcard.png' });

  // Choices reach the card and the code
  await app.locator('#lines .chip').filter({ hasText: 'Made it!' }).click();
  await linkHas('m=Made it!');
  await app.locator('#looks .chip').filter({ hasText: 'Park poster' }).click();
  await linkHas('s=p');
  await app.locator('#looks .chip').filter({ hasText: 'Night' }).click();
  await linkHas('c=night');
  await app.locator('#names .chip').filter({ hasText: 'Type your own' }).click();
  await app.locator('#names input').fill('Dead Horse Point');
  await linkHas('n=Dead Horse Point');
  const posterLink = await app.locator('#qr a').getAttribute('href');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shots + 'postcard-poster.png' });
  // Back to the usual look, for whoever opens it next
  await app.locator('#looks .chip').filter({ hasText: 'Greetings' }).click();

  // The phone page draws the full-size card from the link alone
  const phone = await browser.newPage({ viewport: { width: 390, height: 780 } });
  const phoneErrors = [];
  phone.on('pageerror', e => phoneErrors.push(e.message));
  try {
    await phone.goto(posterLink);
    await phone.locator('#picture').waitFor({ timeout: 40000 });
    const size = await phone.locator('#picture').evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; });
    if (size[0] !== 1600 || size[1] !== 1000) throw new Error(`picture is ${size}`);
    await phone.screenshot({ path: shots + 'postcard-phone.png' });
    // A link that isn't a card says so, instead of drawing something odd
    await phone.goto(new URL(posterLink).origin + '/postcard/view.html#la=999&n=x');
    await phone.reload();
    await phone.locator('#wait').filter({ hasText: "doesn't hold a postcard" }).waitFor({ timeout: 10000 });
    if (phoneErrors.length) throw new Error(phoneErrors.join('; '));
  } finally {
    await phone.close();
  }
});

await check('chess puzzle renders a board', async () => {
  await openFromHub(/Chess Puzzle/);
  const frame = page.frames().find(f => f.url().includes('/chess/'));
  await frame.waitForFunction(() => {
    const n = document.getElementById('board').children.length;
    const s = document.getElementById('status').textContent;
    return n === 64 || s.includes("Couldn't");
  }, null, { timeout: 15000 });
  console.log(`     ${await frame.locator('#status').textContent()}`);
  // Next puzzle brings a different one
  const first = await frame.locator('#sub').textContent();
  await appFrame().getByRole('button', { name: 'Next puzzle' }).click();
  await frame.waitForFunction(was => {
    const sub = document.getElementById('sub').textContent;
    return (sub !== was && /Puzzle #/.test(sub)) || document.getElementById('status').textContent.includes("Couldn't");
  }, first, { timeout: 15000 });
  const status = await frame.locator('#status').textContent();
  if (status.includes("Couldn't")) throw new Error(status);
  console.log(`     next: ${await frame.locator('#sub').textContent()}`);
  await page.screenshot({ path: shots + 'chess.png' });
});

await check('chess vs stockfish plays, takes back, hints, promotes and resumes', async () => {
  await openFromHub(/Chess vs Stockfish/);
  const app = appFrame();
  const tap = sq => app.locator(`[data-sq="${sq}"]`).click();
  const moves = () => app.locator('#moves i').count();
  const until = (fn, arg) => page.frames().find(f => f.url().includes('/stockfish/')).waitForFunction(fn, arg, { timeout: 30000 });
  const statusIs = text => until(t => document.getElementById('status').textContent.includes(t), text);
  const saved = list => page.frames().find(f => f.url().includes('/stockfish/')).evaluate(l => {
    localStorage.setItem('frunk.stockfish.game', JSON.stringify(l));
    location.reload();
  }, list);

  // first visit: pick a level and side, and the engine answers a move
  await app.locator('#setup').waitFor();
  if (await app.locator('#cancel').isVisible()) throw new Error('nothing to go back to, yet Keep playing shows');
  await app.locator('[data-level="3"]').click();
  await app.locator('[data-color="w"]').click();
  if (await app.locator('[data-level="3"].on').count() !== 1) throw new Error('the level was not picked');
  await app.locator('#play').click();
  await tap('e2');
  if (await app.locator('.sq.tgt').count() !== 2) throw new Error('e2 should offer two moves');
  await tap('e4');
  await until(() => document.querySelectorAll('#moves i').length === 2);
  await statusIs('Your move');
  const box = await app.locator('#board').boundingBox();
  console.log(`     board ${Math.round(box.width)}x${Math.round(box.height)}`);
  if (box.width !== box.height || box.width < 500) throw new Error(`board is ${box.width}x${box.height}`);

  // a hint marks a move's two squares
  await app.locator('#hint').click();
  await until(() => document.querySelectorAll('.sq.hint').length === 2);
  await statusIs('Your move');

  // take back undoes both sides' moves, and a move can be taken back while the engine thinks
  await app.locator('#back').click();
  if (await moves() !== 0) throw new Error('take back left moves on the board');
  await tap('d2');
  await tap('d4');
  await app.locator('#back').click();
  if (await moves() !== 0) throw new Error('take back during the reply left moves on the board');
  await page.waitForTimeout(600);   // the called-off reply must not land
  if (await moves() !== 0) throw new Error('a called-off reply was played');

  // a promotion asks which piece, and an underpromotion is played as chosen
  await saved({ moves: ['a2a4', 'b7b5', 'a4b5', 'a7a6', 'b5a6', 'g8f6', 'a6a7', 'f6g8'], you: 'w', level: 0 });
  await app.locator('[data-sq="a7"]').waitFor();
  await tap('a7');
  await tap('b8');
  await app.locator('[data-promote="n"]').click();
  await until(() => document.getElementById('moves').textContent.includes('axb8=N'));

  // a saved game on the engine's turn carries on, and mate ends the game
  await saved({ moves: ['f2f3', 'e7e5', 'g2g4'], you: 'w', level: 7 });
  await statusIs('Checkmate. Stockfish wins.');
  if (!(await app.locator('#hint').isDisabled())) throw new Error('hint is on after the game ended');
  await until(() => document.querySelectorAll('.sq.check').length === 1);

  // a mate by the player ends it too: the engine isn't asked for an answer
  await saved({ moves: ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6'], you: 'w', level: 0 });
  await until(() => document.querySelectorAll('#moves i').length === 6);
  await tap('h5');
  await tap('f7');
  await statusIs('Checkmate. You win!');
  await page.waitForTimeout(1500);
  const end = await app.locator('#status').textContent();
  if (!end.includes('Checkmate. You win!')) throw new Error(`after a mate by the player it says "${end}"`);

  // playing Black: the board turns round and the engine moves first
  await app.locator('#new').click();
  await app.locator('[data-color="b"]').click();
  await app.locator('[data-level="7"]').click();
  await app.locator('#play').click();
  if (await app.locator('.sq').first().getAttribute('data-sq') !== 'h1') throw new Error('board not turned for Black');
  await until(() => document.querySelectorAll('#moves i').length === 1);
  await statusIs('Your move');
  // Screenshots come last: right after one, Chrome can give a click to the hub's iframe element instead of the app
  await page.screenshot({ path: shots + 'stockfish.png' });
  await app.locator('#new').click();
  await app.locator('#cancel').waitFor();
  await page.screenshot({ path: shots + 'stockfish-setup.png' });
});

await check('chess vs stockfish plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/stockfish/`);
    // the service worker fetches them after the page loads
    const urls = ['/stockfish/', '/stockfish/app.js', '/stockfish/engine/stockfish-19-lite-single.js', '/stockfish/engine/stockfish-19-lite-single.wasm', '/chess/chess.min.js', '/chess/pieces.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('#play').click();
    await p.locator('[data-sq="e2"]').click();
    await p.locator('[data-sq="e4"]').click();
    await p.waitForFunction(() => document.querySelectorAll('#moves i').length === 2, null, { timeout: 30000 });
  } finally {
    await context.close();
  }
});

await check('mahjong plays a hand, scores a win, saves, resumes and speaks Chinese', async () => {
  await openFromHub(/^Mahjong$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/mahjong/'));
  const game = () => frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.mahjong.game')));
  const put = state => frame().evaluate(st => {
    localStorage.setItem('frunk.mahjong.game', JSON.stringify(st));
    localStorage.setItem('frunk.mahjong.prefs', JSON.stringify({ fast: true, sound: false, numbers: true }));
    location.reload();
  }, state);

  // first visit: Taiwan's 16 tiles, played with fast bots
  await app.locator('[data-group="rules"][data-value="tw"]').click();
  await app.locator('[data-group="level"][data-value="0"]').click();
  await app.locator('#startBtn').click();
  await app.locator('#hand [data-i]').first().waitFor();
  await put(await game());
  await app.locator('#hand [data-i]').first().waitFor();

  // New game asks for a second tap, which opens the setup sheet, in the middle of a game too
  await app.locator('#menuBtn').click();
  await app.locator('[data-menu="new"]').click();
  if (!await app.locator('#menu').isVisible()) throw new Error('the first tap on New game closed the menu');
  await app.locator('[data-menu="new"]').click();
  await app.locator('#keepBtn').click();
  await app.locator('#hand [data-i]').first().waitFor();

  // play to the end of the hand, throwing the newest tile and passing on every claim
  const started = Date.now();
  let turns = 0, handAt = null;
  for (;;) {
    if (Date.now() - started > 90000) throw new Error('the hand did not finish');
    if (await app.locator('[data-next]').isVisible()) break;
    if (await app.locator('[data-act="pass"]').count()) { await app.locator('[data-act="pass"]').click().catch(() => {}); continue; }
    if (await app.locator('[data-act="win"]').count()) { await app.locator('[data-act="win"]').click().catch(() => {}); continue; }
    const drawn = app.locator('#hand .drawn');
    if (await drawn.count()) {
      // Taiwan's 17 tiles fit on screen. Clicks below can't catch this, as Playwright
      // scrolls a tile into view; the page has no scrolling for a player to do that.
      if (turns === 0) {
        const off = await frame().evaluate(() => [...document.querySelectorAll('#hand [data-i]')].filter(t => {
          const r = t.getBoundingClientRect();
          return r.left < 0 || r.right > innerWidth;
        }).length);
        if (off) throw new Error(`${off} tiles of the Taiwan hand are off screen`);
      }
      // the state survives a reload at the same tile
      if (turns === 3) {
        const before = await game();
        handAt = before.players[0].hand.join();
        await frame().evaluate(() => location.reload());
        await app.locator('#hand .drawn').waitFor();
        const after = await game();
        if (after.players[0].hand.join() !== handAt) throw new Error('reloading changed the hand');
        if (after.wall.length !== before.wall.length) throw new Error('reloading changed the wall');
      }
      turns++;
      const tiles = app.locator('#hand [data-i]');
      const n = await tiles.count();
      await tiles.nth(n - 1).click().catch(() => {});
      await tiles.nth(n - 1).click().catch(() => {});
      continue;
    }
    await page.waitForTimeout(30);
  }
  const played = await game();
  if (played.scores.reduce((a, b) => a + b, 0) !== 0) throw new Error(`scores don't add to zero: ${played.scores}`);
  if (played.players.some(p => p.melds.length * 3 + p.hand.length > 17 + 3)) throw new Error('a hand holds too many tiles');

  // a set hand: Hong Kong, half flush 3, red dragons 1, concealed 1, self-draw 1
  const start = await frame().evaluate(async () => {
    const { newGame, newCfg } = await import('/mahjong/game.js');
    const s = newGame(newCfg({ rules: 'hk', level: 1, minFan: 3 }));
    s.dealer = 1;
    s.discards = 5;
    s.noCalls = false;
    s.players[0].hand = [0, 1, 2, 3, 4, 5, 6, 7, 8, 31, 31, 31, 0, 0];
    s.players[0].melds = [];
    s.players[0].flowers = [36];   // not this seat's own flower
    s.turn = 0;
    s.drawn = 0;
    s.phase = 'discard';
    s.afterClaim = false;
    return s;
  });
  await put(start);
  await app.locator('[data-act="win"]').click();
  const box = app.locator('#resultBox');
  await box.locator('[data-next]').waitFor();
  const text = await box.textContent();
  for (const word of ['You win', 'Self-drawn', 'One suit with honors', 'Self-draw', 'Nothing taken from others', 'Pung of red dragons', '6', 'faan']) {
    if (!text.includes(word)) throw new Error(`result has no "${word}": ${text}`);
  }
  const won = await game();
  if (won.result.total !== 6) throw new Error(`worth ${won.result.total} faan, expected 6`);
  if (won.scores[0] !== 48) throw new Error(`self-draw at 6 faan should pay 16 from each, got ${won.scores}`);
  await page.waitForTimeout(800);
  await page.screenshot({ path: shots + 'mahjong-result.png' });

  // a complete hand under the minimum says why it can't win
  await frame().evaluate(async () => {
    const { newGame, newCfg } = await import('/mahjong/game.js');
    const s = newGame(newCfg({ rules: 'hk', level: 1, minFan: 3 }));
    s.dealer = 1;
    s.discards = 5;
    s.noCalls = false;
    s.players[0].hand = [0, 1, 2, 12, 13, 14, 19, 20, 21, 3, 4, 5, 9, 9];
    s.players[0].melds = [{ type: 'chow', tile: 15, from: 3 }];
    s.players[0].hand.splice(9, 3);
    s.players[0].flowers = [36];   // not this seat's own flower
    s.turn = 0;
    s.drawn = 9;
    s.phase = 'discard';
    s.afterClaim = false;
    localStorage.setItem('frunk.mahjong.game', JSON.stringify(s));
    location.reload();
  });
  await app.locator('#bar .note').waitFor();
  const note = await app.locator('#bar .note').textContent();
  if (!/needs 3/.test(note)) throw new Error(`no minimum note: ${note}`);
  if (await app.locator('[data-act="win"]').count()) throw new Error('a win was offered under the minimum');

  // the hint marks a tile, and tapping a tile twice throws it
  await app.locator('[data-act="hint"]').click();
  await app.locator('#hand .hinted').waitFor();
  await page.screenshot({ path: shots + 'mahjong-table.png' });

  // the rules screen lists what scores
  await app.locator('#menuBtn').click();
  await app.locator('[data-menu="rules"]').click();
  await app.locator('#rulesBox .values li').first().waitFor();
  if (await app.locator('#rulesBox .values li').count() < 25) throw new Error('the scoring table is short');
  await app.locator('[data-close-rules]').click();
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });

  // the hub tells the app its language, and the claim words follow the rules played
  await page.evaluate(() => localStorage.setItem('hub.lang', '"zh-Hant"'));
  await page.goto(base + '/');
  await page.locator('#grid .card').filter({ has: page.locator('h2', { hasText: '麻將' }) }).click();
  await page.waitForSelector('#loading', { state: 'hidden' });
  await app.locator('#menuBtn').filter({ hasText: '選單' }).waitFor();
  if (!frame().url().endsWith('#lang=zh-Hant')) throw new Error(`no language in ${frame().url()}`);
  await page.evaluate(() => localStorage.removeItem('hub.lang'));
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('mahjong plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/mahjong/`);
    const urls = ['/mahjong/', '/mahjong/app.js', '/mahjong/rules.js', '/mahjong/game.js', '/mahjong/bot.js', '/mahjong/tiles.js', '/mahjong/glyphs.js', '/mahjong/i18n.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('#startBtn').click();
    await p.locator('#hand [data-i]').first().waitFor();
  } finally {
    await context.close();
  }
});

await check('wagon trail sets out, crosses a river, hunts, resumes and finishes down the Columbia', async () => {
  await openFromHub(/Wagon Trail 1848/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/wagon/'));
  const state = () => frame().evaluate(() => { const s = window.wagonTest.state(); return s && { phase: s.phase, at: s.at, leg: !!s.leg, ammo: s.ammo, food: s.food, oxen: s.oxen, ended: s.ended }; });
  await frame().evaluate(() => { localStorage.removeItem('wagon1848.save'); window.wagonTest.speed(30); });
  await app.locator('#newBtn').click();
  if (await app.locator('#dialog').isVisible()) await app.locator('#dlgBtns button', { hasText: 'Start a new one' }).click();
  await app.locator('.pick', { hasText: 'Merchant' }).click();
  await app.locator('button', { hasText: 'Next' }).click();
  await app.locator('.pick', { hasText: 'April' }).click();
  // the store: six oxen, 1000 lb of food, ten sets of clothing, ten boxes of bullets
  const plus = async (row, n) => { for (let i = 0; i < n; i++) await app.locator('.good').nth(row).locator('button').nth(1).click(); };
  await plus(0, 6); await plus(1, 20); await plus(2, 10); await plus(3, 10);
  if ((await app.locator('#storeTotal').textContent()) !== 'Bill: $500.00') throw new Error(`bill ${await app.locator('#storeTotal').textContent()}`);
  await app.locator('#storeBuy').click();
  let s = await state();
  if (s.phase !== 'trail' || s.oxen !== 6 || s.food !== 1000 || s.ammo !== 200) throw new Error(`after the store: ${JSON.stringify(s)}`);

  // roll on to the Kansas River, answering what happens on the way
  const closeDialogs = async () => { while (await app.locator('#dialog').isVisible()) await app.locator('#dlgBtns button').first().click(); };
  for (let i = 0; ; i++) {
    if (i > 300) throw new Error('never reached the river');
    s = await state();
    if (s.phase === 'river') break;
    if (await app.locator('#dialog').isVisible()) { await app.locator('#dlgBtns button').first().click(); continue; }
    const go = app.locator('#go');
    // (the button can go between the two questions, as the wagon reaches the river)
    if (await go.isVisible() && !(await go.textContent({ timeout: 500 }).catch(() => 'Stop')).includes('Stop')) await go.click();
    await page.waitForTimeout(100);
  }
  await closeDialogs();
  await app.locator('#panel .opts button', { hasText: 'Ferry' }).click();
  await closeDialogs();
  s = await state();
  if (s.phase !== 'trail' || s.at !== 'kansas') throw new Error(`after the ferry: ${JSON.stringify(s)}`);
  await page.screenshot({ path: shots + 'wagon.png' });

  // a hunt: five shots, each one a bullet
  await app.locator('#huntBtn').click();
  const field = app.locator('#hunt canvas');
  await field.waitFor();
  for (let i = 0; i < 5; i++) { await field.tap({ position: { x: 150 + i * 100, y: 300 } }); await page.waitForTimeout(150); }
  await app.locator('#huntDone').click();
  await app.locator('#dlgTitle', { hasText: 'Hunting' }).waitFor({ timeout: 5000 });
  await closeDialogs();
  const used = await frame().evaluate(() => window.wagonTest.state().lastHunt.used);
  if (used !== 5) throw new Error(`five taps used ${used} bullets`);

  // it carries on after closing the app
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Wagon Trail 1848/);
  await app.locator('#continue', { hasText: 'Kansas River' }).or(app.locator('#continue', { hasText: 'miles' })).first().click();
  await app.locator('#go', { hasText: 'Leave Kansas River' }).waitFor();

  // skip ahead to The Dalles and raft the Columbia, steering by the river's description
  await frame().evaluate(() => window.wagonTest.set((s, G) => { s.at = 'dalles'; s.leg = null; s.took.southpass = 'bridger'; s.miles = 1857; s.food = 400; }));
  await app.locator('#go', { hasText: 'Choose the way on' }).click();
  await app.locator('#dlgBtns button', { hasText: 'Raft down the Columbia' }).click();
  for (let i = 0; i < 3 && (await state()).phase === 'raft'; i++) {
    const way = await frame().evaluate(() => {
      const t = document.querySelector('#panel .lede').textContent;
      return ['left', 'middle', 'right'].find(w => {
        const G = { 'A rocky island': 'right', 'Boulders show': 'middle', 'The current pulls': 'left', 'Mist rises': 'left', 'Whirlpools spin': 'right', 'A sunken log': 'middle' };
        return Object.entries(G).some(([k, v]) => t.includes(k) && v === w);
      });
    });
    await app.locator('#panel button', { hasText: `Steer ${way}` }).click();
    await closeDialogs();
  }
  s = await state();
  if (s.phase !== 'end' || s.ended !== 'won') throw new Error(`after the rapids: ${JSON.stringify(s)}`);
  await app.locator('#end h2', { hasText: 'Willamette Valley' }).waitFor();
  await app.locator('#end table.score').waitFor();
  await page.screenshot({ path: shots + 'wagon-end.png' });
  await app.locator('#end button', { hasText: 'Best journeys' }).click();
  if (!(await app.locator('#dlgBody table.score tr').count())) throw new Error('no best journey kept');
  await closeDialogs();
});

await check('wagon trail plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/wagon/`);
    const urls = ['/wagon/', '/wagon/app.js', '/wagon/game.js', '/wagon/text.js', '/wagon/scene.js', '/wagon/hunt.js', '/_shared/gamepage.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('#newBtn').click();
    await p.locator('.pick', { hasText: 'Farmer' }).waitFor();
  } finally {
    await context.close();
  }
});

await check('terrarium runs, feeds and catches up after time away', async () => {
  await openFromHub(/Terrarium/);
  const tank = () => page.frames().find(f => f.url().includes('/terrarium/'));
  await tank().waitForFunction(() => window.__terrarium?.loop.stats.fps > 0, null, { timeout: 10000 });
  const food = () => tank().evaluate(() => window.__terrarium.sim.state.food.length);
  const before = await food();
  await appFrame().getByRole('button', { name: 'Scatter food' }).click();
  if (!(await food() > before)) throw new Error('Feed added no food');
  // pretend the tank was left a week ago, and keep its save on the way out
  // from writing over that, then come back
  await tank().evaluate(() => {
    window.__terrarium.store.write({ seed: 1, sim: window.__terrarium.sim.serialize() });
    const save = JSON.parse(localStorage.getItem('tesla.terrarium'));
    save.savedAt -= 7 * 86400e3;
    localStorage.setItem('tesla.terrarium', JSON.stringify(save));
    Storage.prototype.setItem = () => {};
  });
  await openFromHub(/Terrarium/);
  await tank().waitForFunction(() => window.__terrarium?.awaySummary?.days > 1, null, { timeout: 10000 });
  await appFrame().locator('.away.visible').filter({ hasText: 'While you were away' }).waitFor({ timeout: 5000 });
  console.log(`     ${await tank().evaluate(() => `${window.__terrarium.sim.state.creatures.length} alive after ${window.__terrarium.awaySummary.days.toFixed(0)} tank days away`)}`);
});

await check('speed test measures ping and starts the download', async () => {
  await openFromHub(/Speed Test/);
  await appFrame().getByRole('button', { name: 'Start test' }).click();
  await appFrame().locator('#tPing b:not(.na)').waitFor({ timeout: 20000 });
  await appFrame().locator('#phase').filter({ hasText: 'download' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(3000);
  const live = await appFrame().locator('#big').textContent();
  if (!(parseFloat(live) > 0)) throw new Error(`no live download rate: "${live}"`);
  // Stop early to keep the test's data use small
  await appFrame().getByRole('button', { name: 'Stop' }).click();
  await appFrame().locator('#phase').filter({ hasText: 'Stopped' }).waitFor({ timeout: 5000 });
  console.log(`     ping ${await appFrame().locator('#tPing b').textContent()} ms, ${live} Mbps live, ${await appFrame().locator('#server').textContent()}`);
});

await check('transfer keeps a piece until the car confirms it, and carries files car to phone', async () => {
  const api = (op, q = {}, method = 'GET', body) => fetch(`${appsBase}/api/transfer?${new URLSearchParams({ op, ...q })}`, { method, body });
  const { sid, token } = await (await api('open', {}, 'POST')).json();
  const piece = new Uint8Array(64).fill(7);
  if ((await (await api('put', { sid }, 'POST', piece)).json()).n !== 1) throw new Error('put not counted');
  // taking it twice works: a download lost on the way can be taken again
  for (let i = 0; i < 2; i++) {
    const r = await api('take', { sid, token, i: 1 });
    if (!r.ok || (await r.arrayBuffer()).byteLength !== 64) throw new Error(`take ${i + 1}: ${r.status}`);
  }
  if ((await api('confirm', { sid, token: 'wrong', i: 1 }, 'POST')).status !== 403) throw new Error('confirm without the token allowed');
  if (!(await api('confirm', { sid, token, i: 1 }, 'POST')).ok) throw new Error('confirm failed');
  if ((await api('take', { sid, token, i: 1 })).status !== 404) throw new Error('piece still there after confirm');
  // the other way: the car offers, the phone fetches (as often as it needs) and says so
  if ((await api('offer', { sid, token: 'wrong' }, 'POST', piece)).status !== 403) throw new Error('offer without the token allowed');
  if ((await (await api('offer', { sid, token }, 'POST', piece)).json()).n !== 1) throw new Error('offer not counted');
  let poll = await (await api('poll', { sid })).json();
  if (poll.n !== 1 || poll.out !== 1 || poll.got !== 0) throw new Error(`poll: ${JSON.stringify(poll)}`);
  for (let i = 0; i < 2; i++) if ((await (await api('fetch', { sid, i: 1 })).arrayBuffer()).byteLength !== 64) throw new Error('fetch failed');
  await api('fetched', { sid }, 'POST');
  poll = await (await api('poll', { sid })).json();
  if (poll.got !== 1) throw new Error(`poll after fetched: ${JSON.stringify(poll)}`);
  await api('close', { sid, token }, 'POST');
  if ((await api('fetch', { sid, i: 1 })).status !== 410) throw new Error('offered piece kept after close');
});

// Saves, the player's own files and downloads of a few apps, as they store them
async function seedMyData(frame) {
  await frame.evaluate(async () => {
    const put = (name, version, stores, records) => new Promise((resolve, reject) => {
      const r = indexedDB.open(name, version);
      r.onupgradeneeded = () => { for (const [s, opts] of stores) r.result.createObjectStore(s, opts); };
      r.onsuccess = () => {
        const tx = r.result.transaction(stores.map(([s]) => s), 'readwrite');
        for (const [s, value, key] of records) tx.objectStore(s).put(value, key);
        tx.oncomplete = () => { r.result.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      r.onerror = () => reject(r.error);
    });
    const file = (n, fill) => ({ timestamp: new Date(1700000000000), mode: 33188, contents: new Uint8Array(n).fill(fill) });
    localStorage.setItem('doom.last', '{"id":"free:freedoom1"}');
    localStorage.setItem('input.doom', 'pad');
    localStorage.setItem('mystery.thing', 'x'.repeat(500));
    await put('doom', 1, [['wads', { keyPath: 'id' }]], [['wads', { id: 'free:freedoom1', wad: new Uint8Array(300000) }], ['wads', { id: 'g:1', title: 'mini', wad: new Uint8Array(20000) }]]);
    await put('/doom', 21, [['FILE_DATA']], [['FILE_DATA', file(3000, 5), '/doom/free-freedoom1/doomsav0.dsg']]);
    await put('/save', 21, [['FILE_DATA']], [['FILE_DATA', file(1000, 1), '/save/keen1/SAVEGAM0.CK1'], ['FILE_DATA', file(800, 2), '/save/PRINCE.SAV']]);
    await put('keen1', 1, [['blocks']], [['blocks', new Uint8Array(500000), 'v1/0']]);
  });
}

const myDataFrame = () => page.frames().find(f => f.url().includes('/mydata/'));
const idbKeys = (frame, name, store) => frame.evaluate(([name, store]) => new Promise(resolve => {
  indexedDB.databases().then(list => {
    if (!list.some(d => d.name === name)) return resolve(null);
    const r = indexedDB.open(name);
    r.onsuccess = () => {
      const g = r.result.transaction(store).objectStore(store).getAllKeys();
      g.onsuccess = () => { r.result.close(); resolve(g.result.map(String).sort()); };
    };
  });
}), [name, store]);

// ---------- memberships ----------
// Against the dev server's pretend Stripe and made-up wallets (tools/stripe-stub.mjs)

const APPS = appsBase;
const CAR = { viewport: { width: 773, height: 601 }, hasTouch: true };
const PHONE = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };
const pretend = dev && (await fetch(`${APPS}/api/members?op=dev-wallet`, { method: 'POST', body: '{}' }).then(r => r.ok, () => false));
const needPretend = () => { if (!pretend) throw new Error('SKIP: needs the dev server started with FRUNK_FAKE=1'); };

// Runs fn(car, phone) with fresh ones, which aren't members
async function withOutsiders(fn) {
  const contexts = [await outsider(CAR), await outsider(PHONE)];
  const pages = [];
  for (const c of contexts) {
    const p = await c.newPage();
    p.on('pageerror', e => errors.push(`pageerror (membership): ${e.message}`));
    p.on('console', m => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(`console (membership): ${m.text()}`); });
    pages.push(p);
  }
  try { await fn(...pages); } finally { for (const c of contexts) await c.close(); }
}

await check('membership plans match the catalog', async () => {
  const { PLANS, tierOf } = await import('../apps/_shared/plans.js');
  const { apps } = JSON.parse(readFileSync(new URL('../hub/catalog.json', import.meta.url)));
  for (const app of apps) if ((app.tier ?? null) !== tierOf(app.id)) throw new Error(`${app.id}: catalog says ${app.tier}, plans.js ${tierOf(app.id)}`);
  for (const plan of Object.values(PLANS)) {
    for (const [id, name] of Object.entries(plan.apps)) {
      if (apps.find(a => a.id === id)?.name !== name) throw new Error(`${id}: plans.js calls it ${name}`);
    }
  }
});

await check('every membership app is locked for others, and free ones are not', async () => {
  needPretend();
  const { PLANS } = await import('../apps/_shared/plans.js');
  await withOutsiders(async car => {
    for (const plan of Object.values(PLANS)) {
      for (const [id, name] of Object.entries(plan.apps)) {
        await car.goto(`${APPS}/${id}/`);
        const lock = car.locator('#memberLock');
        await lock.getByRole('heading', { name: `comes with ${plan.name}` }).waitFor({ timeout: 10000 }).catch(() => { throw new Error(`${id} isn't locked`); });
        const title = await lock.locator('h2').textContent();
        if (title !== `${name} comes with ${plan.name}`) throw new Error(`${id}: "${title}"`);
        const top = await car.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('#memberLock') !== null && document.elementFromPoint(5, innerHeight - 5)?.id === 'memberLock');
        if (!top) throw new Error(`${id}: something is drawn over the lock`);
        if (id === 'doom') await lock.locator('.mj-code a').waitFor();
      }
    }
    for (const id of ['duke3d', 'chess', 'mydata']) {
      await car.goto(`${APPS}/${id}/`);
      await car.waitForTimeout(500);
      if (await car.locator('#memberLock').count()) throw new Error(`${id} is locked`);
    }
  });
});

await check('paying on a phone opens the car and its hub cards', async () => {
  needPretend();
  await withOutsiders(async (car, phone) => {
    await car.goto(base);
    const card = id => car.locator(`#grid .card[data-app="${id}"]`).first();
    await card('doom').locator('.tag.lock', { hasText: 'Full' }).waitFor();
    await card('mahjong').locator('.tag.lock', { hasText: 'Basic' }).waitFor();
    await car.screenshot({ path: shots + 'member-hub.png' });
    await card('mahjong').click();
    const app = car.frameLocator('#frame');
    await app.getByText('Waiting for your phone').waitFor();
    await car.waitForTimeout(400);
    await car.screenshot({ path: shots + 'member-lock.png' });
    const link = await app.locator('.mj-code a').getAttribute('href');
    const short = await app.locator('.mj-short b').textContent();

    await phone.goto(link);
    await phone.locator('#screen b', { hasText: short }).waitFor();
    await app.getByText('Phone connected').waitFor();
    await phone.locator('#holdText', { hasText: /about 200,000 right now/ }).waitFor();
    await phone.screenshot({ path: shots + 'member-phone-plans.png', fullPage: true });
    await phone.getByRole('button', { name: 'Join Basic for $10 a month' }).click();
    await phone.getByRole('button', { name: 'Pay' }).click();
    await phone.getByText('The car\'s screen opens by itself').waitFor();
    await phone.getByRole('heading', { name: 'You have Basic' }).waitFor();
    await phone.screenshot({ path: shots + 'member-phone.png', fullPage: true });
    if (/done=|link=/.test(phone.url())) throw new Error(`the payment is still in the address: ${phone.url()}`);

    // the car: Mahjong runs, and the hub knows
    await app.locator('#memberLock').waitFor({ state: 'detached' });
    await car.locator('#home').click();
    await card('mahjong').locator('.tag.lock').waitFor({ state: 'detached' });
    if (!await card('doom').locator('.tag.lock').count()) throw new Error('Basic took the lock off a Full app');
    await car.locator('#memberBtn b', { hasText: 'Basic' }).waitFor();

    // a Full app still asks, and opens by itself once the phone has changed plans
    await card('doom').click();
    await app.getByRole('heading', { name: 'Freedoom comes with Full' }).waitFor();
    await phone.goto(await app.locator('.mj-code a').getAttribute('href'));
    await phone.getByRole('button', { name: 'Change to Full' }).click();
    await phone.getByRole('button', { name: 'Confirm' }).click();
    await phone.getByRole('heading', { name: 'You have Full' }).waitFor();
    await app.locator('#memberLock').waitFor({ state: 'detached', timeout: 30000 });

    // the membership page, and locking the screen from the phone
    await car.locator('#home').click();
    await car.locator('#memberBtn').click();
    await app.getByRole('heading', { name: 'This screen has Full' }).waitFor();
    await car.waitForTimeout(400);
    await car.screenshot({ path: shots + 'member-car.png' });
    await phone.getByRole('button', { name: 'Lock the open screen' }).click();
    await phone.getByText('Locked.').waitFor();
    await car.locator('#home').click();
    await car.locator('#memberBtn').click();
    await app.getByText('This screen was signed out').waitFor();
    await car.locator('#home').click();
    await card('doom').locator('.tag.lock').waitFor();
  });
});

await check('a screen that scans in again still counts as one', async () => {
  needPretend();
  const members = async (op, body) => (await fetch(`${APPS}/api/members?op=${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const { pass } = await members('code', { code: (await members('dev-gift', { tier: 'full', days: 1 })).code });
  await withOutsiders(async car => {
    await car.goto(`${APPS}/member/`);
    for (let i = 0; i < 2; i++) {
      if (i) await car.getByRole('button', { name: 'Show a code' }).click();
      const lid = new URL(await car.locator('.mj-code a').getAttribute('href')).searchParams.get('link');
      const left = i ? car.waitForResponse(/op=leave/) : null;
      await members('approve', { pass, lid });
      await car.getByRole('heading', { name: 'This screen has Full' }).waitFor();
      await left;
      const { screens } = await members('me', { pass });
      if (screens !== 1) throw new Error(`after ${i + 1} scans of one screen, ${screens} count as open`);
    }
  });
});

await check('joining on the device itself comes back to the app', async () => {
  needPretend();
  await withOutsiders(async (car, phone) => {
    await phone.goto(`${base}/app/stockfish`);
    const app = phone.frameLocator('#frame');
    const here = app.getByRole('button', { name: 'Join on this device' });
    await here.waitFor();
    await phone.waitForTimeout(400);
    await phone.screenshot({ path: shots + 'member-lock-phone.png' });
    await here.click();
    await phone.waitForURL(/\/join\/\?link=/);
    await phone.getByRole('button', { name: 'Join Full' }).click();
    await phone.getByRole('button', { name: 'Pay' }).click();
    await phone.getByRole('link', { name: 'Back to frunk.store' }).click();
    await phone.waitForURL(`${base}/app/stockfish`);
    await app.locator('#memberLock').waitFor({ state: 'detached' });
    await app.locator('#memberBtn, body').first().waitFor();
  });
});

await check('a wallet holding $FRUNK opens Full, and selling locks the next app', async () => {
  needPretend();
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  let address = '';
  for (let n = BigInt('0x' + raw.toString('hex')); n > 0n; n /= 58n) address = A[Number(n % 58n)] + address;
  for (const b of raw) { if (b) break; address = '1' + address; }
  const hold = tokens => fetch(`${APPS}/api/members?op=dev-wallet`, { method: 'POST', body: JSON.stringify({ address, tokens, price: 0.0005 }) });
  await withOutsiders(async (car, phone) => {
    await phone.exposeFunction('walletSign', text => [...sign(null, Buffer.from(text), privateKey)]);
    await phone.addInitScript(address => {
      const wallet = {
        name: 'Test Wallet', version: '1.0.0', icon: 'data:,', chains: ['solana:mainnet'], accounts: [],
        features: {
          'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [{ address }] }) },
          'solana:signMessage': { version: '1.0.0', signMessage: async ({ message }) => [{ signature: new Uint8Array(await window.walletSign(new TextDecoder().decode(message))) }] },
        },
      };
      addEventListener('wallet-standard:app-ready', e => e.detail.register(wallet));
    }, address);
    await hold(100000);
    await car.goto(`${APPS}/billiards/`);
    await phone.goto(await car.locator('.mj-code a').getAttribute('href'));
    await phone.getByRole('button', { name: 'Sign in with Test Wallet' }).click();
    await phone.getByText('This wallet holds 100,000 $FRUNK. Full needs $100 worth, about 200,000 right now.').waitFor();
    await hold(200000);
    await phone.getByRole('button', { name: 'Sign in with Test Wallet' }).click();
    await phone.getByRole('heading', { name: 'You have Full' }).waitFor();
    await phone.screenshot({ path: shots + 'member-phone-wallet.png', fullPage: true });
    await car.locator('#memberLock').waitFor({ state: 'detached' });

    // sold: the game being played goes on, and the next app opened after the check is locked
    await hold(5);
    await car.evaluate(() => { const m = JSON.parse(localStorage.getItem('frunk.member')); localStorage.setItem('frunk.member', JSON.stringify({ ...m, at: m.at - 3600e3 })); });
    const checked = car.waitForResponse(/op=check/);
    await car.goto(`${APPS}/billiards/`);
    await checked;
    await car.waitForFunction(() => !localStorage.getItem('frunk.member'));
    if (await car.locator('#memberLock').count()) throw new Error('locked in the middle of a game');
    await car.goto(`${APPS}/openttd/`);
    await car.locator('#memberLock').getByText('The wallet holds 5 $FRUNK now; Full needs 200,000.').waitFor();
    await phone.reload();
    await phone.getByText('Your wallet holds 5 $FRUNK now').waitFor();
  });
});

await check('a member opens apps with no connection, for two weeks', async () => {
  needPretend();
  await withOutsiders(async car => {
    const seed = days => car.evaluate(days => localStorage.setItem('frunk.member', JSON.stringify({ pass: 'x'.repeat(32), tier: 'full', kind: 'card', at: Date.now() - days * 86400e3 })), days);
    await car.route('**/api/members**', r => r.abort());
    const before = errors.length;
    await car.goto(`${APPS}/member/`);
    await seed(13);
    await car.goto(`${APPS}/billiards/`);
    await car.locator('#start, canvas, button').first().waitFor();
    if (await car.locator('#memberLock').count()) throw new Error('locked after 13 days offline');
    await seed(15);
    await car.goto(`${APPS}/billiards/`);
    await car.locator('#memberLock').getByText('No connection. Trying again').waitFor();
    errors.length = before;
  });
});

await check('my data lists what each app stores and clears downloads but keeps saves', async () => {
  await openFromHub(/My Data/);
  await seedMyData(myDataFrame());
  await myDataFrame().evaluate(() => location.reload());
  const app = appFrame();
  const row = id => app.locator(`.row[data-app="${id}"]`);
  await row('doom').waitFor({ timeout: 15000 });
  // Freedoom: its settings and save, the player's WAD and the downloaded one, apart
  const doom = await row('doom').textContent();
  for (const want of ['Saves and settings', 'Your files from phone', 'Downloaded data']) if (!doom.includes(want)) throw new Error(`Freedoom row lacks ${want}: ${doom}`);
  // the shared /save database is split between the apps that use it
  await row('keen1').waitFor();
  await row('pop').waitFor();
  if (!(await row('other').textContent()).includes('Saves')) throw new Error('unknown key not under Other');
  if (!/used by frunk.store apps/.test(await app.locator('#used').textContent())) throw new Error('no total');
  await page.waitForSelector('#loading', { state: 'hidden' });
  await page.screenshot({ path: shots + 'mydata.png' });

  // Clear downloads only: the free WAD goes, the player's WAD and the save stay
  await row('doom').getByRole('button', { name: 'Clear Freedoom' }).click();
  const what = await app.locator('#clearWhat').textContent();
  if (!/Lost for good/.test(what) || !/download again/.test(what)) throw new Error(`clear sheet says: ${what}`);
  await page.screenshot({ path: shots + 'mydata-clear.png' });
  await app.getByRole('button', { name: 'Clear downloaded data only' }).click();
  await app.locator('#clear').waitFor({ state: 'hidden' });
  await app.locator('#status').waitFor({ state: 'hidden', timeout: 10000 });
  const f = myDataFrame();
  if ((await idbKeys(f, 'doom', 'wads'))?.join() !== 'g:1') throw new Error(`wads left: ${await idbKeys(f, 'doom', 'wads')}`);
  if ((await idbKeys(f, '/doom', 'FILE_DATA'))?.length !== 1) throw new Error('Freedoom save gone');
  if (!(await f.evaluate(() => localStorage.getItem('doom.last')))) throw new Error('Freedoom settings gone');
  if ((await row('doom').textContent()).includes('Downloaded')) throw new Error('row still shows downloads');

  // Clear everything for Commander Keen takes a second tap; Prince of Persia's save, in the same database, stays
  await row('keen1').getByRole('button', { name: 'Clear Commander Keen' }).click();
  await app.locator('#clearAll').click();
  if (await app.locator('#clear').isHidden()) throw new Error('cleared saves on one tap');
  await app.locator('#clearAll').click();
  await row('keen1').waitFor({ state: 'detached', timeout: 10000 });
  if ((await idbKeys(f, '/save', 'FILE_DATA'))?.join() !== '/save/PRINCE.SAV') throw new Error(`/save left: ${await idbKeys(f, '/save', 'FILE_DATA')}`);
  if ((await idbKeys(f, 'keen1', 'blocks')) !== null) throw new Error('keen1 blocks database not deleted');
  await row('pop').waitFor();

  // A controller: the first press lights Back up saves, down moves to the first
  // row's Clear, and A opens its sheet
  await f.evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    dispatchEvent(new Event('gamepadconnected'));
    window.padPress = async b => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, 150));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
      await new Promise(r => setTimeout(r, 200));
    };
  });
  await page.waitForTimeout(200);
  if ((await f.evaluate(() => document.querySelector('.padlit')?.id)) !== 'backup') throw new Error('controller didn\'t light Back up saves');
  await f.evaluate(() => padPress(13));
  const lit = await f.evaluate(() => document.querySelector('.padlit')?.getAttribute('aria-label'));
  if (!/^Clear /.test(lit || '')) throw new Error(`down lit ${lit}`);
  await f.evaluate(() => padPress(1));
  await app.locator('#clear').waitFor({ timeout: 3000 });
  if ((await app.locator('#clearTitle').textContent()) !== `${lit}?`) throw new Error(`A opened ${await app.locator('#clearTitle').textContent()}`);
  await app.locator('#clearCancel').click();
});

await check('my data backs saves up to a phone and restores them from it', async () => {
  await openFromHub(/My Data/);
  await seedMyData(myDataFrame());
  await myDataFrame().evaluate(() => location.reload());
  const app = appFrame();
  await app.locator('.row[data-app="doom"]').waitFor({ timeout: 15000 });

  // Back up: the car packs and uploads, then shows a code; the phone saves the file
  await app.getByRole('button', { name: 'Back up saves' }).click();
  await app.locator('#backupQr a').waitFor({ timeout: 20000 });
  const link = await app.locator('#backupQr a').getAttribute('href');
  if (!link.includes('/mydata/phone.html#')) throw new Error(`backup link: ${link}`);
  await page.screenshot({ path: shots + 'mydata-backup.png' });
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, acceptDownloads: true });
  let file;
  try {
    await phone.goto(link);
    await phone.locator('#save').waitFor({ timeout: 20000 });
    await phone.screenshot({ path: shots + 'mydata-phone.png' });
    const [download] = await Promise.all([phone.waitForEvent('download'), phone.locator('#save').click()]);
    if (!/^frunk-saves-\d{4}-\d\d-\d\d\.frunkbackup$/.test(download.suggestedFilename())) throw new Error(`file named ${download.suggestedFilename()}`);
    file = shots + download.suggestedFilename();
    await download.saveAs(file);
  } finally {
    await phone.close();
  }
  await app.locator('#backupStatus').filter({ hasText: 'Your phone has the backup' }).waitFor({ timeout: 10000 });
  await app.getByRole('button', { name: 'Done' }).click();
  // saves only: the downloaded WAD, the player's WAD and the data blocks stay out
  const { gunzipSync } = await import('node:zlib');
  const backup = JSON.parse(gunzipSync(readFileSync(file)));
  const dbs = Object.fromEntries(Object.entries(backup.apps).map(([id, a]) => [id, (a.idb || []).map(d => d.name).join()]));
  if (dbs.doom !== '/doom' || dbs.keen1 !== '/save' || dbs.pop !== '/save') throw new Error(`databases backed up: ${JSON.stringify(dbs)}`);
  if (backup.apps.doom.local['doom.last'] === undefined || backup.apps.other) throw new Error(`keys backed up: ${JSON.stringify(Object.keys(backup.apps))}`);

  // Lose the saves, then restore them from the phone through the /send page.
  // The car's first download of the piece drops: it's taken again and confirmed after.
  const f = myDataFrame();
  await f.evaluate(async () => {
    localStorage.removeItem('doom.last');
    for (const n of ['/doom', '/save']) await new Promise(r => { const d = indexedDB.deleteDatabase(n); d.onsuccess = d.onerror = r; });
  });
  let takes = 0, confirms = 0;
  await page.route(/\/api\/transfer\?op=(take|confirm)/, route => {
    if (route.request().url().includes('op=confirm')) { confirms++; return route.continue(); }
    return ++takes === 1 ? route.abort() : route.continue();
  });
  try {
    await app.getByRole('button', { name: 'Restore' }).click();
    await app.locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
    const sendLink = await app.locator('#qr a').getAttribute('href');
    if (!sendLink.includes('/send/?app=mydata#')) throw new Error(`restore link: ${sendLink}`);
    const phone2 = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    try {
      await phone2.goto(sendLink);
      if ((await phone2.locator('h1').textContent()) !== 'Send a backup to your car') throw new Error('send page not set up for a backup');
      writeFileSync(shots + 'not-a-backup.frunkbackup', 'hello');
      const [pick] = await Promise.all([phone2.waitForEvent('filechooser'), phone2.getByRole('button', { name: 'Choose backup' }).click()]);
      await pick.setFiles([file, shots + 'not-a-backup.frunkbackup']);
      await phone2.locator('#files li.bad').filter({ hasText: 'not-a-backup' }).waitFor({ timeout: 10000 });
      await phone2.locator('#files li.ok').waitFor({ timeout: 20000 });
    } finally {
      await phone2.close();
    }
    await app.locator('#received li:not(.bad)').filter({ hasText: 'Backup from' }).waitFor({ timeout: 15000 });
  } finally {
    await page.unroute(/\/api\/transfer\?op=(take|confirm)/);
  }
  if (takes < 2 || confirms < 1) throw new Error(`takes ${takes}, confirms ${confirms}`);
  await app.locator('#transferDone').click();
  await app.locator('#restoreSheet').waitFor({ timeout: 5000 });
  const list = await app.locator('#restoreWhat').textContent();
  for (const name of ['Freedoom', 'Commander Keen', 'Prince of Persia']) if (!list.includes(name)) throw new Error(`restore list lacks ${name}: ${list}`);
  await page.screenshot({ path: shots + 'mydata-restore.png' });
  await app.locator('#restoreGo').click();
  await app.locator('#message').filter({ hasText: 'Saves restored' }).waitFor({ timeout: 10000 });
  await app.locator('#messageOk').click();
  // back as they were, bytes and dates included
  const back = await f.evaluate(() => new Promise(resolve => {
    const r = indexedDB.open('/doom');
    r.onsuccess = () => {
      const db = r.result;
      const g = db.transaction('FILE_DATA').objectStore('FILE_DATA').get('/doom/free-freedoom1/doomsav0.dsg');
      g.onsuccess = () => { const v = g.result; db.close(); resolve([db.version, v?.contents instanceof Uint8Array, v?.contents?.length, v?.contents?.[9], v?.timestamp instanceof Date, localStorage.getItem('doom.last')]); };
    };
  }));
  if (JSON.stringify(back) !== JSON.stringify([21, true, 3000, 5, true, '{"id":"free:freedoom1"}'])) throw new Error(`restored: ${JSON.stringify(back)}`);
  if ((await idbKeys(f, '/save', 'FILE_DATA'))?.join() !== '/save/PRINCE.SAV,/save/keen1/SAVEGAM0.CK1') throw new Error(`/save restored: ${await idbKeys(f, '/save', 'FILE_DATA')}`);
  // leave nothing behind for the game checks
  await f.evaluate(async () => {
    for (const k of ['doom.last', 'input.doom', 'mystery.thing']) localStorage.removeItem(k);
    for (const n of ['doom', '/doom', '/save', 'keen1']) await new Promise(r => { const d = indexedDB.deleteDatabase(n); d.onsuccess = d.onerror = r; });
  });
});

await check('brain test scores, ranks and makes a share card', async () => {
  await openFromHub(/Brain Test/);
  await appFrame().getByRole('button', { name: 'Test my brain' }).click();
  // this browser's software graphics isn't a Tesla, so the score goes in without asking for a car
  await appFrame().locator('#share:not([hidden])').waitFor({ timeout: 60000 });
  const total = await appFrame().locator('#total').textContent();
  if (!(parseInt(total.replace(/,/g, '')) > 0)) throw new Error(`no score: "${total}"`);
  const rank = await appFrame().locator('#rank').textContent();
  if (!/Faster than|First score/.test(rank)) throw new Error(`no rank: "${rank}"`);
  await appFrame().locator('#board .bar.you').waitFor({ timeout: 5000 });
  console.log(`     ${total} points, ${rank}; ${await appFrame().locator('#chip').textContent()}`);
  // the hub opens the card in its place. (A screenshot before this click
  // stops the click reaching the app's frame at this scale factor.)
  await appFrame().getByRole('button', { name: 'Open the card on this screen' }).click();
  await page.waitForURL(/\/brain\/share\.html/, { waitUntil: 'commit' });
  await page.locator('#actions:not([hidden])').waitFor({ timeout: 10000 });
  const post = await page.locator('#post').getAttribute('href');
  if (!post.includes(encodeURIComponent(total))) throw new Error(`post text lacks the score: ${post}`);
  await page.screenshot({ path: shots + 'brain-card.png' });
});

await check('tiny games plays a free game and an added cart', async () => {
  await openFromHub(/Tiny Games/);
  const games = await (await fetch(`${appsBase}/tic80/games.json`)).json();
  await appFrame().locator('#games .game').nth(games.games.length - 1).waitFor({ timeout: 10000 });
  const playing = () => page.frames().find(f => f.url().includes('/tic80/play.html'));
  // a free game starts its player (the one for its language: Dunkman is MoonScript)
  await appFrame().getByRole('button', { name: 'Play Dunkman' }).click();
  await page.waitForFunction(() => document.querySelector('#frame').contentWindow.length === 1);
  await page.waitForTimeout(500);
  await playing().waitForFunction(() => !!window.Module?.ctx, null, { timeout: 30000 });
  if (!playing().url().includes('player=moon')) throw new Error(`wrong player: ${playing().url()}`);
  await page.waitForTimeout(2000);
  await page.screenshot({ path: shots + 'tic80.png' });
  await clickTo(appFrame().getByRole('button', { name: '‹ Games' }), appFrame().locator('#library:not([hidden])'));

  // a cart from a USB drive: one of the free games stands in
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), appFrame().getByRole('button', { name: 'Add files' }).click()]);
  writeFileSync(shots + 'notacart.tic', 'not a cart');
  await chooser.setFiles([new URL('../apps/tic80/games/grow.tic', import.meta.url).pathname, shots + 'notacart.tic']);
  await appFrame().locator('#status').filter({ hasText: 'notacart.tic' }).waitFor({ timeout: 5000 });
  await appFrame().locator('#mine .game').filter({ hasText: 'Grow quickly' }).waitFor({ timeout: 5000 });
  await appFrame().locator('#mine').getByRole('button', { name: 'Play Grow quickly' }).click();
  await page.waitForTimeout(500);
  await playing().waitForFunction(() => !!window.Module?.ctx, null, { timeout: 30000 });
  if (!/cart=mine%2F/.test(playing().url())) throw new Error(`not the added cart: ${playing().url()}`);
  await appFrame().getByRole('button', { name: '‹ Games' }).click();
  await appFrame().getByRole('button', { name: 'Remove Grow quickly' }).click();
  await appFrame().getByRole('button', { name: 'Remove Grow quickly' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });

  // the phone page takes .tic carts for Tiny Games and turns away other files
  await appFrame().getByRole('button', { name: 'Get carts from phone' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=tic80')) throw new Error(`phone link doesn't ask for carts: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles([new URL('../apps/tic80/games/quest.tic', import.meta.url).pathname, shots + 'notacart.tic']);
  await phone.locator('#files li.ok').waitFor({ timeout: 20000 });
  await phone.locator('#files li.bad').filter({ hasText: 'Not a TIC-80 cart' }).waitFor({ timeout: 5000 });
  await phone.close();
  await appFrame().locator('#received li:not(.bad):not(.busy)').filter({ hasText: 'QUEST FOR GLORY' }).waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().getByRole('button', { name: 'Remove QUEST FOR GLORY' }).click();
  await appFrame().getByRole('button', { name: 'Remove QUEST FOR GLORY' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });
});

await check('retro console adds a local file and plays a game', async () => {
  await openFromHub(/Retro Console/);
  // A player's own file: use one of the bundled free games as the stand-in
  await appFrame().getByRole('button', { name: 'Add game files' }).click();
  // First time: confirm owning the games; that tap opens the picker
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), appFrame().getByRole('button', { name: 'I own my games' }).click()]);
  await chooser.setFiles(new URL('../apps/retro/games/croom.nes', import.meta.url).pathname);
  await appFrame().locator('#mine .game').filter({ hasText: 'croom' }).waitFor({ timeout: 5000 });
  // Remove asks for a second tap
  await appFrame().getByRole('button', { name: 'Remove croom' }).click();
  await appFrame().getByRole('button', { name: 'Remove croom' }).filter({ hasText: 'Sure?' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });

  // Get games from phone: a second page plays the phone, opened from the QR link
  await appFrame().getByRole('button', { name: 'Get games from phone' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles(new URL('../apps/retro/games/thwaite.nes', import.meta.url).pathname);
  await phone.locator('#files li.ok').waitFor({ timeout: 10000 });
  await phone.close();
  await appFrame().locator('#received li').filter({ hasText: 'thwaite' }).waitFor({ timeout: 10000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().getByRole('button', { name: 'Remove thwaite' }).click();
  await appFrame().getByRole('button', { name: 'Remove thwaite' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });

  await appFrame().locator('#free .game').filter({ hasText: 'Thwaite' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 10000 });
  // Start skips the notice, then starts a game; the on-screen button is tapped
  for (let i = 0; i < 2; i++) { await appFrame().locator('.pill[data-b=start]').click(); await page.waitForTimeout(1500); }
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 50)) throw new Error(`running at ${fps} fps`);
  // The worker draws the screen, so read it back from a screenshot
  const shot = await appFrame().locator('#screen').screenshot();
  const lit = await page.evaluate(async png => {
    const img = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
    const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) n++;
    return Math.round(n / (img.width * img.height) * 100);
  }, [...shot]);
  if (lit < 10) throw new Error(`screen mostly black (${lit}% lit)`);
  // Leaving saves a resume snapshot, and Continue brings the game back
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await appFrame().getByRole('button', { name: 'Continue Thwaite' }).click();
  await appFrame().locator('#player').waitFor({ state: 'visible', timeout: 10000 });
  const saved = await page.frames().find(f => f.url().includes('/retro/')).evaluate(() => new Promise(r => {
    const q = indexedDB.open('nes', 1);
    q.onsuccess = () => { const g = q.result.transaction('saves').objectStore('saves').get('free-thwaite.nes'); g.onsuccess = () => r(!!g.result?.state); };
    q.onerror = () => r(false);
  }));
  if (!saved) throw new Error('no resume snapshot saved for Thwaite');
  console.log(`     ${fps} fps, ${lit}% lit`);
  // Last: after a full-page screenshot, Playwright's clicks stop reaching
  // the app frame
  await page.screenshot({ path: shots + 'retro.png' });
});

await check('retro console plays a GBA game with a controller and resumes it', async () => {
  await openFromHub(/Retro Console/);
  const frame = () => page.frames().find(f => f.url().includes('/retro/'));
  // Two pads like the car: the controller's raw device and the car's
  // standard-mapping copy. Only the standard one should press buttons.
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padTap = async (p, b) => {
      Object.assign(pads[p].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, 150));
      Object.assign(pads[p].buttons[b], { pressed: false, value: 0 });
      await new Promise(r => setTimeout(r, 600));
    };
  });
  await appFrame().locator('#free .game').filter({ hasText: 'Attack on Voxelburg' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(7000);   // logo, then the title menu
  const screen = appFrame().locator('#gbaScreen');
  const menu = await screen.screenshot();
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 50)) throw new Error(`running at ${fps} fps`);
  if (menu.length < 8000) throw new Error(`screen looks empty (${menu.length} byte PNG)`);
  // Down, then A, opens the Controls page
  const small = await screen.evaluate(c => c.getBoundingClientRect().width);
  await frame().evaluate(async () => { await padTap(1, 13); await padTap(1, 1); });
  const controls = await screen.screenshot();
  if (controls.equals(menu)) throw new Error('controller input did nothing');
  // With a controller in use, the on-screen buttons hide and the game grows
  const big = await screen.evaluate(c => c.getBoundingClientRect().width);
  if (!(big > small) || await appFrame().locator('.side.left').isVisible()) throw new Error(`screen didn't grow for the controller (${small} -> ${big} px)`);
  // Leaving and coming back picks up on the same page
  await frame().evaluate(() => document.getElementById('quitBtn').click());
  await appFrame().locator('#free .game').filter({ hasText: 'Attack on Voxelburg' }).click();
  await page.waitForTimeout(1500);
  if (!(await screen.screenshot()).equals(controls)) throw new Error('did not resume where it left off');
  console.log(`     ${fps} fps`);
  await page.screenshot({ path: shots + 'retro-gba.png' });
});

await check('retro console plays a Game Boy Color game', async () => {
  await openFromHub(/Retro Console/);
  await appFrame().locator('#free .game').filter({ hasText: 'Tobu Tobu Girl Deluxe' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(3000);
  const size = await appFrame().locator('#gbaScreen').evaluate(c => `${c.width}x${c.height}`);
  if (size !== '160x144') throw new Error(`screen is ${size}, not the Game Boy's 160x144`);
  const shot = await appFrame().locator('#gbaScreen').screenshot();
  if (shot.length < 3000) throw new Error(`screen looks empty (${shot.length} byte PNG)`);
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 50)) throw new Error(`running at ${fps} fps`);
  console.log(`     ${fps} fps`);
  await page.screenshot({ path: shots + 'retro-gbc.png' });
  await appFrame().getByRole('button', { name: 'Games' }).click();
});

await check('retro console plays Game Gear, Master System and SG-1000 games', async () => {
  await openFromHub(/Retro Console/);
  const frame = () => page.frames().find(f => f.url().includes('/retro/'));
  const screen = appFrame().locator('#smsScreen');
  // Share of the screen that isn't black, from a screenshot (the worker draws it)
  const lit = async () => page.evaluate(async png => {
    const img = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
    const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) n++;
    return Math.round(n / (img.width * img.height) * 100);
  }, [...await screen.screenshot()]);
  const results = [];
  // Cheril Perils opens with a few dark seconds
  for (const [title, ratio, labels, wait] of [['Waternet', 160 / 144, '1 2 Start', 3000], ['Sub Rescue', 256 / 192, '1 2 Pause', 3000], ['Cheril Perils Classic', 256 / 192, '1 2 Pause', 8000]]) {
    await appFrame().locator('#free .game').filter({ hasText: title }).click();
    await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
    await page.waitForTimeout(wait);
    const fps = parseInt(await appFrame().locator('#fps').textContent());
    if (!(fps >= 50)) throw new Error(`${title} running at ${fps} fps`);
    const box = await screen.boundingBox();
    if (Math.abs(box.width / box.height - ratio) > 0.03) throw new Error(`${title} screen is ${box.width}x${box.height}`);
    const shown = (await appFrame().locator('[data-b=b], [data-b=a], .pill[data-b=start]').allTextContents()).join(' ');
    if (shown !== labels) throw new Error(`${title} buttons read "${shown}"`);
    const before = await lit();
    if (before < 5) throw new Error(`${title} screen mostly black (${before}% lit)`);
    results.push(`${title} ${fps} fps, ${before}% lit`);
    await appFrame().getByRole('button', { name: 'Games' }).click();
  }
  // Input reaches the game: Start on Waternet's title opens its menu
  await appFrame().locator('#free .game').filter({ hasText: 'Waternet' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  const title = await screen.screenshot();
  await appFrame().locator('.pill[data-b=start]').click();
  await page.waitForTimeout(1500);
  const menu = await screen.screenshot();
  if (menu.equals(title)) throw new Error('Start did nothing in Waternet');
  // Leaving saves a resume snapshot, and the game picks up there
  await appFrame().getByRole('button', { name: 'Games' }).click();
  const saved = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('sms', 1);
    q.onsuccess = () => { const g = q.result.transaction('saves').objectStore('saves').get('free-waternet.gg'); g.onsuccess = () => r(g.result?.state?.length || 0); };
    q.onerror = () => r(0);
  }));
  if (!saved) throw new Error('no resume snapshot saved for Waternet');
  await appFrame().getByRole('button', { name: 'Continue Waternet' }).click();
  await appFrame().locator('#player').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(1000);
  if ((await screen.screenshot()).equals(title)) throw new Error('Waternet did not resume where it left off');
  // A player's own file is known by its name: the Game Gear game sent as a .sms is still a Game Gear game (its header says so)
  await appFrame().getByRole('button', { name: 'Games' }).click();
  const picker = page.waitForEvent('filechooser');
  await appFrame().getByRole('button', { name: 'Add game files' }).click();
  // asked only the first time on this screen
  const terms = appFrame().getByRole('button', { name: 'I own my games' });
  if (await terms.isVisible()) await terms.click();
  const chooser = await picker;
  await chooser.setFiles([
    { name: 'pipes.sms', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('../apps/retro/games/waternet.gg', import.meta.url)) },
    { name: 'cheril.sg', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('../apps/retro/games/cheril.sg', import.meta.url)) },
  ]);
  await appFrame().locator('#mine .game').filter({ hasText: 'cheril' }).waitFor({ timeout: 5000 });
  const kinds = (await appFrame().locator('#mine .game small').allTextContents()).map(t => t.split(' · ')[0]).sort().join(', ');
  if (kinds !== 'Game Gear, SG-1000') throw new Error(`own games read as ${kinds}`);
  for (const name of ['pipes', 'cheril']) {
    await appFrame().getByRole('button', { name: `Remove ${name}` }).click();
    await appFrame().getByRole('button', { name: `Remove ${name}` }).click();
  }
  console.log(`     ${results.join('; ')}`);
  await page.screenshot({ path: shots + 'retro-sms.png' });
});

await check('retro console plays Atari Lynx games without Atari\'s boot ROM', async () => {
  await openFromHub(/Retro Console/);
  const frame = () => page.frames().find(f => f.url().includes('/retro/'));
  const screen = appFrame().locator('#lynxScreen');
  const lit = async () => page.evaluate(async png => {
    const img = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
    const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) n++;
    return Math.round(n / (img.width * img.height) * 100);
  }, [...await screen.screenshot()]);
  // TreeJumper's cartridge starts with an encrypted loader, which the stand-in boot ROM decrypts
  await appFrame().locator('#free .game').filter({ hasText: 'TreeJumper' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(2000);
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 50)) throw new Error(`TreeJumper running at ${fps} fps`);
  const box = await screen.boundingBox();
  if (Math.abs(box.width / box.height - 160 / 102) > 0.03) throw new Error(`Lynx screen is ${box.width}x${box.height}`);
  const shown = (await appFrame().locator('.shoulder, [data-b=b], [data-b=a], .pill[data-b=start]').allTextContents()).join(' ');
  if (shown !== 'Option 1 Option 2 B A Pause') throw new Error(`Lynx buttons read "${shown}"`);
  // Input reaches the game: A leaves the title for the forest
  const title = await screen.screenshot();
  await appFrame().locator('[data-b=a]').click();
  await page.waitForTimeout(1500);
  if ((await screen.screenshot()).equals(title)) throw new Error('A did nothing in TreeJumper');
  const playing = await lit();
  if (playing < 5) throw new Error(`TreeJumper screen mostly black (${playing}%)`);
  // Leaving saves a resume snapshot, and the game picks up there, past the title
  await appFrame().getByRole('button', { name: 'Games' }).click();
  const saved = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('lynx', 1);
    q.onsuccess = () => { const g = q.result.transaction('saves').objectStore('saves').get('free-treejumper.lynx'); g.onsuccess = () => r(g.result?.state?.length || 0); };
    q.onerror = () => r(0);
  }));
  if (!saved) throw new Error('no resume snapshot saved for TreeJumper');
  await appFrame().getByRole('button', { name: 'Continue TreeJumper' }).click();
  await appFrame().locator('#player').waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(1000);
  if ((await lit()) < 5) throw new Error('TreeJumper did not resume where it left off');
  // A player's own cartridge is known by its header, whatever its name
  await appFrame().getByRole('button', { name: 'Games' }).click();
  const picker = page.waitForEvent('filechooser');
  await appFrame().getByRole('button', { name: 'Add game files' }).click();
  const terms = appFrame().getByRole('button', { name: 'I own my games' });
  if (await terms.isVisible()) await terms.click();
  await (await picker).setFiles([
    { name: 'jumper.lnx', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('../apps/retro/games/treejumper.lnx', import.meta.url)) },
  ]);
  await appFrame().locator('#mine .game').filter({ hasText: 'jumper' }).waitFor({ timeout: 5000 });
  const kind = (await appFrame().locator('#mine .game').filter({ hasText: 'jumper' }).locator('small').textContent()).split(' · ')[0];
  if (kind !== 'Atari Lynx') throw new Error(`own cartridge reads as ${kind}`);
  await appFrame().getByRole('button', { name: 'Remove jumper' }).click();
  await appFrame().getByRole('button', { name: 'Remove jumper' }).click();
  console.log(`     TreeJumper ${fps} fps, ${playing}% lit`);
  await page.screenshot({ path: shots + 'retro-lynx.png' });
});

await check('retro console plays Genesis and PC Engine games, and the former early-access apps are on the grid', async () => {
  await page.goto(base + '/');
  await page.waitForSelector('.card');
  for (const name of ['SuperTux', 'Craft 4K', 'fheroes2', 'Freedoom', 'LibreQuake', 'OpenTTD', 'OpenArena']) {
    if (!await page.locator('#grid .card h2').filter({ hasText: new RegExp(`^${name}$`) }).count()) throw new Error(`${name} isn't on the grid`);
  }
  if (await page.locator('#grid .card h2').filter({ hasText: /^Holders$/ }).count()) throw new Error('the Holders card is still on the grid');

  await openFromHub(/Retro Console/);
  await appFrame().locator('#free .game').filter({ hasText: 'Thwaite' }).waitFor();
  const frame = () => page.frames().find(f => f.url().includes('/retro/'));
  const screen = appFrame().locator('#pceScreen');
  await appFrame().locator('#free .game').filter({ hasText: 'Blox' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(3000);
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 50)) throw new Error(`Blox running at ${fps} fps`);
  // 256 pixels of 8/7 their height, 224 lines
  const box = await screen.boundingBox();
  if (Math.abs(box.width / box.height - 293 / 224) > 0.03) throw new Error(`screen is ${box.width}x${box.height}`);
  const shown = (await appFrame().locator('[data-b=b], [data-b=a], .pill[data-b=start]').allTextContents()).join(' ');
  if (shown !== 'II I Run') throw new Error(`buttons read "${shown}"`);
  // Run pauses the game
  const running = await screen.screenshot();
  await appFrame().locator('.pill[data-b=start]').click();
  await page.waitForTimeout(1500);
  const paused = await screen.screenshot();
  if (paused.equals(running)) throw new Error('Run did nothing in Blox');
  // Leaving saves a resume snapshot
  await appFrame().getByRole('button', { name: 'Games' }).click();
  const saved = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('pce', 1);
    q.onsuccess = () => { const g = q.result.transaction('saves').objectStore('saves').get('free-blox.pce'); g.onsuccess = () => r(g.result?.state?.length || 0); };
    q.onerror = () => r(0);
  }));
  if (!saved) throw new Error('no resume snapshot saved for Blox');

  // KłełeAtoms MD on the Mega Drive core
  const mdScreen = appFrame().locator('#mdScreen');
  await appFrame().locator('#free .game').filter({ hasText: 'KłełeAtoms' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(3000);
  const mdFps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(mdFps >= 50)) throw new Error(`KłełeAtoms running at ${mdFps} fps`);
  const mdBox = await mdScreen.boundingBox();
  if (Math.abs(mdBox.width / mdBox.height - 320 / 224) > 0.03) throw new Error(`Mega Drive screen is ${mdBox.width}x${mdBox.height}`);
  const mdButtons = (await appFrame().locator('.ab [data-b], .pill[data-b=start]').allTextContents()).join(' ');
  if (mdButtons !== 'A B C Start') throw new Error(`Mega Drive buttons read "${mdButtons}"`);
  // Start leaves the title screen
  const title = await mdScreen.screenshot();
  await appFrame().locator('.pill[data-b=start]').click();
  await page.waitForTimeout(1500);
  if ((await mdScreen.screenshot()).equals(title)) throw new Error('Start did nothing in KłełeAtoms');
  await appFrame().getByRole('button', { name: 'Games' }).click();
  // the worker writes its snapshot (about 1 MB) after Games is tapped
  let mdSaved = 0;
  for (let tries = 0; tries < 20 && !mdSaved; tries++) {
    if (tries) await page.waitForTimeout(250);
    mdSaved = await frame().evaluate(() => new Promise(r => {
      const q = indexedDB.open('md', 1);
      q.onsuccess = () => { const g = q.result.transaction('saves').objectStore('saves').get('free-kleleatoms.md'); g.onsuccess = () => r(g.result?.state?.length || 0); };
      q.onerror = () => r(0);
    }));
  }
  if (!mdSaved) throw new Error('no resume snapshot saved for KłełeAtoms');
  // A player's own HuCard is known by its name
  const picker = page.waitForEvent('filechooser');
  await appFrame().getByRole('button', { name: 'Add game files' }).click();
  const terms = appFrame().getByRole('button', { name: 'I own my games' });
  if (await terms.isVisible()) await terms.click();
  // and a Mega Drive game by its header, also as a Super Magic Drive dump
  // (a 512-byte header, then 16 KB blocks of odd bytes before even ones)
  const atoms = readFileSync(new URL('../apps/retro/games/kleleatoms.gen', import.meta.url));
  const smd = Buffer.alloc(512 + atoms.length);
  smd[8] = 0xaa; smd[9] = 0xbb;
  for (let block = 0; block < atoms.length; block += 16384) {
    for (let i = 0; i < 8192; i++) {
      smd[512 + block + i] = atoms[block + i * 2 + 1];
      smd[512 + block + 8192 + i] = atoms[block + i * 2];
    }
  }
  // but not an N64 cartridge: Retro Console has no N64 core (it was too slow in the car)
  const n64 = Buffer.alloc(0x101000);
  n64.set([0x37, 0x80, 0x40, 0x12]);
  await (await picker).setFiles([
    { name: 'falling.pce', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('../apps/retro/games/blox.pce', import.meta.url)) },
    { name: 'atoms.bin', mimeType: 'application/octet-stream', buffer: atoms },
    { name: 'copier.smd', mimeType: 'application/octet-stream', buffer: smd },
    { name: 'n64 test.v64', mimeType: 'application/octet-stream', buffer: n64 },
  ]);
  for (const name of ['falling', 'atoms', 'copier']) await appFrame().locator('#mine .game').filter({ hasText: name }).waitFor({ timeout: 5000 });
  const addMsg = await appFrame().locator('#addMsg').textContent();
  if (await appFrame().locator('#mine .game').filter({ hasText: 'n64 test' }).count() || !addMsg.includes('Skipped 1 file')) throw new Error(`the N64 cartridge was taken: ${addMsg}`);
  const kinds = {};
  for (const card of await appFrame().locator('#mine .game').all()) {
    kinds[await card.locator('b').textContent()] = (await card.locator('small').textContent()).split(' · ')[0];
  }
  if (kinds.falling !== 'PC Engine' || kinds.atoms !== 'Mega Drive / Genesis' || kinds.copier !== 'Mega Drive / Genesis') {
    throw new Error(`own games read as ${JSON.stringify(kinds)}`);
  }
  // The copier dump plays once unscrambled
  await appFrame().locator('#mine .game').filter({ hasText: 'copier' }).click();
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  if (!(parseInt(await appFrame().locator('#fps').textContent()) >= 50)) throw new Error('the .smd game isn\'t running');
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await page.screenshot({ path: shots + 'retro-sega-nec.png' });
  console.log(`     Blox ${fps} fps, snapshot ${saved} bytes; KłełeAtoms ${mdFps} fps, snapshot ${mdSaved} bytes`);
});

await check('freedoom takes WADs from a phone', async () => {
  await openFromHub(/Freedoom/);
  // Tiny stand-ins for a player's files: a whole game (IWAD) and an add-on (PWAD)
  const wad = kind => {
    const b = Buffer.alloc(32);
    b.write(kind, 0, 'ascii');
    b.writeInt32LE(1, 4);       // one lump
    b.writeInt32LE(16, 8);      // directory after its 4 bytes
    b.writeInt32LE(12, 16);
    b.writeInt32LE(4, 20);
    b.write('E1M1', 24, 'ascii');
    return b;
  };
  writeFileSync(shots + 'mini.wad', wad('IWAD'));
  writeFileSync(shots + 'addon.wad', wad('PWAD'));
  await appFrame().getByRole('button', { name: 'Get games from phone' }).click();
  await appFrame().getByRole('button', { name: 'I own my games' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=doom')) throw new Error(`phone link doesn't ask for Doom games: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  // A weak signal on the phone: the first upload is lost on the way, and the
  // second reaches the server but its answer is lost. The phone tries again,
  // and the car uses the piece it gets twice only once.
  let puts = 0;
  await phone.route(/\/api\/transfer\?op=put/, async route => {
    if (++puts === 1) return route.abort();
    if (puts === 2) { await route.fetch(); return route.abort(); }
    return route.continue();
  });
  await phone.goto(link);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  // A console game is turned away on the phone; both WADs are sent
  await pick.setFiles([shots + 'mini.wad', shots + 'addon.wad', new URL('../apps/retro/games/croom.nes', import.meta.url).pathname]);
  await phone.locator('#files li.bad').filter({ hasText: 'croom' }).waitFor({ timeout: 10000 });
  await phone.locator('#files li.ok').nth(1).waitFor({ timeout: 20000 });
  await phone.close();
  // The car keeps the whole game and explains why it can't play the add-on
  await appFrame().locator('#received li.bad').filter({ hasText: 'PWAD' }).waitFor({ timeout: 10000 });
  await appFrame().locator('#received li:not(.bad)').filter({ hasText: 'mini' }).waitFor({ timeout: 10000 });
  const copies = await appFrame().locator('#received li').filter({ hasText: 'mini' }).count();
  if (copies !== 1) throw new Error(`the retried piece was used ${copies} times`);
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().locator('#mine .game').filter({ hasText: 'mini.wad' }).waitFor({ timeout: 5000 });
  await appFrame().getByRole('button', { name: 'Remove mini' }).click();
  await appFrame().getByRole('button', { name: 'Remove mini' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });
});

await check('freedoom plays with a controller and resumes from its autosave', async () => {
  await openFromHub(/Freedoom/);
  const frame = () => page.frames().find(f => f.url().includes('/doom/'));
  await appFrame().locator('#free .game').filter({ hasText: 'Phase 1' }).click();
  // First time: downloads 10 MB, then starts
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 60000 });
  // Two pads like the car: the controller's raw device and the car's
  // standard-mapping copy (A is raw 0, standard 1). Fire (A) opens the menu
  // and picks New Game, the episode and the skill.
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padHold = async (b, ms = 150) => {
      for (const [p, i] of [[0, b === 1 ? 0 : -1], [1, b]]) if (i >= 0) Object.assign(pads[p].buttons[i], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      for (const p of pads) for (const x of p.buttons) Object.assign(x, { pressed: false, value: 0 });
      await new Promise(r => setTimeout(r, 500));
    };
  });
  const canvas = appFrame().locator('#canvas');
  const small = await canvas.evaluate(c => c.getBoundingClientRect().width);
  const title = await canvas.screenshot();
  for (let i = 0; i < 4; i++) await frame().evaluate(() => padHold(1));
  await page.waitForTimeout(1500);   // the screen melts into the level
  const level = await canvas.screenshot();
  if (level.equals(title)) throw new Error('controller input did nothing');
  if (await appFrame().locator('.side.left').isVisible()) throw new Error('on-screen controls still showing with a controller');
  // D-pad up walks forward
  await frame().evaluate(() => padHold(12, 1200));
  if ((await canvas.screenshot()).equals(level)) throw new Error('walking forward changed nothing');
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 30)) throw new Error(`running at ${fps} fps`);
  console.log(`     ${fps} fps, ${small} px wide`);
  await page.screenshot({ path: shots + 'doom.png' });
  // Closing the app from the hub saves the game to the autosave slot, and
  // Continue loads it straight into the level (data-state 1: playing)
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Freedoom/);
  const saves = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('/doom');
    q.onsuccess = () => { const g = q.result.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys(); g.onsuccess = () => r(g.result); };
    q.onerror = () => r([]);
  }));
  if (!saves.some(k => String(k).endsWith('/free-freedoom1/doomsav77.dsg'))) throw new Error(`no autosave: ${saves.join(', ')}`);
  await appFrame().getByRole('button', { name: 'Continue Freedoom: Phase 1' }).click();
  await appFrame().locator('#player[data-state="1"]').waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 10000 });
});

await check('blasphemer takes Heretic WADs from a phone and turns Doom ones away', async () => {
  await openFromHub(/Blasphemer/);
  // Tiny stand-ins: a Heretic IWAD (episode maps and Heretic's status bar)
  // and a Doom one (episode maps only)
  const wad = names => {
    const b = Buffer.alloc(12 + 4 + 16 * names.length);
    b.write('IWAD', 0, 'ascii');
    b.writeInt32LE(names.length, 4);
    b.writeInt32LE(16, 8);
    names.forEach((n, i) => { b.writeInt32LE(12, 16 + 16 * i); b.writeInt32LE(4, 20 + 16 * i); b.write(n, 24 + 16 * i, 'ascii'); });
    return b;
  };
  writeFileSync(shots + 'mini-heretic.wad', wad(['E1M1', 'BARBACK']));
  writeFileSync(shots + 'mini-doom.wad', wad(['E1M1', 'STBAR']));
  await appFrame().getByRole('button', { name: 'Get games from phone' }).click();
  await appFrame().getByRole('button', { name: 'I own my games' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=heretic')) throw new Error(`phone link doesn't ask for Heretic games: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  if (!/Heretic/.test(await phone.locator('#lede').textContent())) throw new Error('phone page not set up for Heretic');
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles([shots + 'mini-heretic.wad', shots + 'mini-doom.wad']);
  await phone.locator('#files li.ok').nth(1).waitFor({ timeout: 20000 });
  await phone.close();
  await appFrame().locator('#received li.bad').filter({ hasText: 'Freedoom' }).waitFor({ timeout: 10000 });
  await appFrame().locator('#received li:not(.bad)').filter({ hasText: 'mini' }).waitFor({ timeout: 10000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().locator('#mine .game').filter({ hasText: 'mini-heretic.wad' }).waitFor({ timeout: 5000 });
  await appFrame().getByRole('button', { name: 'Remove mini' }).click();
  await appFrame().getByRole('button', { name: 'Remove mini' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });
});

await check('blasphemer plays with a controller and resumes from its autosave', async () => {
  await openFromHub(/Blasphemer/);
  const frame = () => page.frames().find(f => f.url().includes('/heretic/'));
  await appFrame().locator('#free .game').filter({ hasText: 'Blasphemer' }).click();
  // First time: downloads 8 MB, then starts
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 60000 });
  // The car's two pads, as in the Freedoom check. Fire opens the menu and
  // picks New Game, the episode and the skill.
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padHold = async (bs, ms = 150) => {
      for (const b of [].concat(bs)) for (const [p, i] of [[0, b === 1 ? 0 : -1], [1, b]]) if (i >= 0) Object.assign(pads[p].buttons[i], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      for (const p of pads) for (const x of p.buttons) Object.assign(x, { pressed: false, value: 0 });
      await new Promise(r => setTimeout(r, 500));
    };
  });
  const canvas = appFrame().locator('#canvas');
  const title = await canvas.screenshot();
  for (let i = 0; i < 4; i++) await frame().evaluate(() => padHold(1));
  await appFrame().locator('#player[data-state="1"]').waitFor({ timeout: 10000 });
  await page.waitForTimeout(1000);
  const level = await canvas.screenshot();
  if (level.equals(title)) throw new Error('controller input did nothing');
  if (await appFrame().locator('.side.left').isVisible()) throw new Error('on-screen controls still showing with a controller');
  // D-pad up walks forward
  await frame().evaluate(() => padHold(12, 1200));
  const walked = await canvas.screenshot();
  if (walked.equals(level)) throw new Error('walking forward changed nothing');
  // Select alone shows the map, once it's let go; Select with L picks an item
  // instead, without the map
  await frame().evaluate(() => padHold([8, 4]));
  await page.waitForTimeout(300);
  const combo = await canvas.screenshot();
  await frame().evaluate(() => padHold(8));
  await page.waitForTimeout(300);
  const map = await canvas.screenshot();
  if (map.equals(combo)) throw new Error('Select did not show the map');
  await frame().evaluate(() => padHold(8));
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 30)) throw new Error(`running at ${fps} fps`);
  console.log(`     ${fps} fps`);
  await page.screenshot({ path: shots + 'heretic.png' });
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Blasphemer/);
  const saves = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('/heretic');
    q.onsuccess = () => { const g = q.result.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys(); g.onsuccess = () => r(g.result); };
    q.onerror = () => r([]);
  }));
  if (!saves.some(k => String(k).endsWith('/free-blasphemer/hticsav47.hsg'))) throw new Error(`no autosave: ${saves.join(', ')}`);
  await appFrame().getByRole('button', { name: 'Continue Blasphemer' }).click();
  await appFrame().locator('#player[data-state="1"]').waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 10000 });
});

await check('adventure games takes game folders from a phone', async () => {
  await openFromHub(/Adventure Games/);
  const frame = () => page.frames().find(f => f.url().includes('/adventure/'));
  // A zipped game folder (Nippon Safes, freeware) and two loose files that
  // aren't a game: the zip is one game, the loose files another when Done
  writeFileSync(shots + 'notes.txt', 'not a game, but the bigger of the two loose files');
  writeFileSync(shots + 'n.txt', 'nope');
  await appFrame().getByRole('button', { name: 'Get games from phone' }).click();
  await appFrame().getByRole('button', { name: 'I own my games' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=adventure')) throw new Error(`phone link doesn't ask for adventure games: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles([new URL('../apps/adventure/games/nippon-1.0.zip', import.meta.url).pathname, shots + 'notes.txt', shots + 'n.txt']);
  await phone.locator('#files li.ok').nth(2).waitFor({ timeout: 20000 });
  await phone.close();
  await appFrame().locator('#received li:not(.bad):not(.busy)').nth(2).waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().locator('#mine .game').filter({ hasText: 'notes' }).waitFor({ timeout: 5000 });
  // ScummVM finds no game in the loose files and the page says so
  await appFrame().locator('#mine .game').filter({ hasText: 'notes' }).click();
  await appFrame().locator('#status').filter({ hasText: 'didn\'t recognise' }).waitFor({ timeout: 60000 });
  await appFrame().getByRole('button', { name: 'Remove notes' }).click();
  await appFrame().getByRole('button', { name: 'Remove notes' }).click();
  // The zip plays, and takes the name ScummVM gives it
  await appFrame().locator('#mine .game').filter({ hasText: 'nippon' }).click();
  await appFrame().locator('#title').filter({ hasText: 'Nippon Safes, Inc.' }).waitFor({ timeout: 60000 });
  await frame().waitForFunction(() => document.title.startsWith('Nippon'));
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await appFrame().locator('#mine .game').filter({ hasText: 'Nippon Safes, Inc.' }).waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Remove Nippon Safes, Inc.' }).click();
  await appFrame().getByRole('button', { name: 'Remove Nippon Safes, Inc.' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });
});

await check('arcade takes a game from mamedev.org by phone, plays it with Coin and Start and keeps its NVRAM', async () => {
  // Robby Roto's free ROM, as a player would download it (frunk.store never
  // holds one); a phone names a second download "robby (1).zip"
  const rom = shots + 'robby (1).zip';
  if (!existsSync(rom)) {
    const res = await fetch('https://www.mamedev.org/roms/robby/robby.zip').catch(() => null);
    if (!res?.ok) throw new Error('SKIP: mamedev.org is out of reach');
    writeFileSync(rom, Buffer.from(await res.arrayBuffer()));
  }
  await openFromHub(/Arcade/);
  const frame = () => page.frames().find(f => f.url().includes('/arcade/'));
  await appFrame().getByRole('button', { name: 'Get games from phone' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=arcade')) throw new Error(`phone link doesn't ask for arcade games: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  // the phone page links each game's page on mamedev.org
  const links = await phone.locator('#links a').evaluateAll(as => as.map(a => a.href));
  if (links.length !== 20 || !links.every(h => h.startsWith('https://www.mamedev.org/roms/'))) throw new Error(`phone links: ${links.length}`);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles([rom]);
  await phone.locator('#files li.ok').waitFor({ timeout: 20000 });
  await phone.close();
  await appFrame().locator('#received li:not(.bad):not(.busy)').filter({ hasText: 'Robby Roto' }).waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  // the game is ready under MAME's name for it, and starts; the 39 MB
  // engine shows how much of it has arrived while it loads
  await frame().evaluate(() => {
    const text = document.getElementById('loadText');
    window.loadTexts = [];
    new MutationObserver(() => window.loadTexts.push(text.textContent)).observe(text, { childList: true, characterData: true, subtree: true });
  });
  await appFrame().locator('.game.ready').filter({ hasText: 'Robby Roto' }).click();
  await frame().waitForFunction(() => window.JSMESS?.running, null, { timeout: 60000 });
  const texts = await frame().evaluate(() => window.loadTexts);
  if (!texts.some(t => /^Loading the arcade… \d+ of \d+ MB$/.test(t))) throw new Error(`no engine progress: ${texts.slice(0, 4).join(' | ')}`);
  const tap = async sel => {
    const b = await appFrame().locator(sel).boundingBox();
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  };
  await page.waitForTimeout(2000);
  await tap('[data-b=coin]');
  await page.waitForTimeout(1500);
  await tap('[data-b=start]');
  await page.waitForTimeout(3000);
  // Games: MAME writes the game's NVRAM, and it's kept in IndexedDB
  await tap('#quitBtn');
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 15000 });
  const kept = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('/mame');
    q.onsuccess = () => { const g = q.result.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys(); g.onsuccess = () => r(g.result); };
    q.onerror = () => r([]);
  }));
  if (!kept.includes('/mame/nvram/robby/nvram')) throw new Error(`no NVRAM kept: ${kept.join(', ')}`);
  await appFrame().getByRole('button', { name: 'Play Robby Roto' }).waitFor({ timeout: 5000 });
  await page.screenshot({ path: shots + 'arcade.png' });
});

await check('adventure games plays with touch and a controller and resumes from its autosave', async () => {
  await openFromHub(/Adventure Games/);
  const frame = () => page.frames().find(f => f.url().includes('/adventure/'));
  await appFrame().locator('#free .game').filter({ hasText: 'Lure of the Temptress' }).click();
  // First time: downloads 5.4 MB, then ScummVM recognises it and starts
  await appFrame().locator('#title').filter({ hasText: /^Lure of the Temptress$/ }).waitFor({ timeout: 60000 });
  await page.waitForTimeout(4000);
  // Skip (Esc) skips the intro; if a press reaches the game instead, Lure
  // asks whether to quit, and N says no
  for (let i = 0; i < 2; i++) { await appFrame().getByRole('button', { name: 'Skip' }).click(); await page.waitForTimeout(3000); }
  await page.keyboard.press('n');
  await page.waitForTimeout(1500);
  const canvas = appFrame().locator('#canvas');
  const box = await canvas.boundingBox();
  // Two pads like the car: the stick moves ScummVM's pointer
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    dispatchEvent(new Event('gamepadconnected'));
    window.padStick = async (x, y, ms) => {
      for (const p of pads) p.axes = [x, y, 0, 0];
      await new Promise(r => setTimeout(r, ms));
      for (const p of pads) p.axes = [0, 0, 0, 0];
      await new Promise(r => setTimeout(r, 300));
    };
  });
  const before = await canvas.screenshot();
  await frame().evaluate(() => padStick(1, -1, 700));
  if ((await canvas.screenshot()).equals(before)) throw new Error('the controller didn\'t move the pointer');
  // Right-click holds the right button while the finger is down: Lure shows
  // its menu of actions
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + x, y: box.y + y }] });
  await appFrame().getByRole('button', { name: 'Right-click' }).click();
  const cell = await canvas.screenshot();
  await touch('touchStart', box.width / 2, box.height * 0.45);
  await page.waitForTimeout(600);
  const menu = await canvas.screenshot({ path: shots + 'adventure-menu.png' });
  await touch('touchEnd');
  if (menu.equals(cell)) throw new Error('right-click did nothing');
  // Close the menu (the game can't save while it's open) with a tap away from it
  await touch('touchStart', box.width * 0.75, box.height * 0.85);
  await touch('touchEnd');
  await page.waitForTimeout(5000);   // and the walk there that it starts
  await page.screenshot({ path: shots + 'adventure.png' });
  // Leaving with Games autosaves (the hub's Apps button can't be relied on
  // for that: going back in its history stops the frame's timers, which
  // ScummVM's loop needs), and Continue loads the save
  await clickTo(appFrame().getByRole('button', { name: 'Games' }), appFrame().locator('#library'));
  const saves = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('/home/web_user');
    q.onsuccess = () => { const g = q.result.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys(); g.onsuccess = () => r(g.result); };
    q.onerror = () => r([]);
  }));
  if (!saves.includes('/home/web_user/saves/lure.000')) throw new Error(`no autosave: ${saves.join(', ')}`);
  await appFrame().getByRole('button', { name: 'Continue Lure of the Temptress' }).click();
  await appFrame().locator('#title').filter({ hasText: /^Lure of the Temptress$/ }).waitFor({ timeout: 60000 });
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 10000 });
});

await check('adventure games starts the SLUDGE games and Mystery House', async () => {
  await openFromHub(/Adventure Games/);
  const frame = () => page.frames().find(f => f.url().includes('/adventure/'));
  for (const name of ['Out Of Order', 'The Secret of Tremendous Corporation', 'Frasse and the Peas of Kejick', 'Nathan\'s Second Chance', 'Mystery House']) {
    await appFrame().locator('#free .game').filter({ hasText: name }).first().click();
    // ScummVM names the game it recognised in the window title
    const t0 = Date.now();
    let title = '';
    while (Date.now() - t0 < 90000) {
      title = await frame().evaluate(() => document.title).catch(() => '');
      if (title && title !== 'Adventure Games' && !/^ScummVM\b/.test(title)) break;
      if (await appFrame().locator('#failed').isVisible().catch(() => false)) throw new Error(`${name}: ${await appFrame().locator('#failed').innerText()}`);
      await page.waitForTimeout(500);
    }
    if (!title || title === 'Adventure Games' || /^ScummVM\b/.test(title)) throw new Error(`${name} wasn't recognised`);
    // and it keeps running and drawing
    await page.waitForTimeout(6000);
    if (await appFrame().locator('#failed').isVisible()) throw new Error(`${name}: ${await appFrame().locator('#failed').innerText()}`);
    await appFrame().locator('#canvas').screenshot({ path: `${shots}adventure-${name.split(' ')[0].toLowerCase()}.png` });
    // (after a screenshot, Playwright's clicks may stop reaching the app's
    // frame in headless Chrome, so Games is pressed from inside it)
    await frame().evaluate(() => document.getElementById('quitBtn').click());
    await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 15000 });
  }
});

await check('text adventures plays zork by tapping words, undoes and picks up where it was left', async () => {
  await openFromHub(/Text Adventures/);
  const frame = () => page.frames().find(f => f.url().includes('/text/'));
  const app = appFrame();
  const where = place => app.locator('#where').filter({ hasText: place }).waitFor({ timeout: 10000 });
  await app.locator('#free .game').filter({ hasText: 'Zork I:' }).click();
  await where('West of House');
  // Taps the newest place the story says a word, like a finger would
  const tap = async word => {
    const at = await frame().evaluate(w => {
      const walk = document.createTreeWalker(document.getElementById('story'), NodeFilter.SHOW_TEXT);
      let found = null;
      for (let n; (n = walk.nextNode());) { const i = n.data.lastIndexOf(w); if (i >= 0) found = [n, i]; }
      const r = document.createRange();
      r.setStart(found[0], found[1] + 1);
      r.setEnd(found[0], found[1] + 2);
      const b = r.getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }, word);
    const f = await page.locator('#frame').boundingBox();
    await page.touchscreen.tap(f.x + at.x, f.y + at.y);
  };
  // A verb, then words from the story; ones the game doesn't know are left out
  await app.getByRole('button', { name: 'Open', exact: true }).click();
  await tap('standing');
  await tap('mailbox');
  const made = await app.locator('#cmd').inputValue();
  if (made !== 'open mailbox') throw new Error(`tapping made "${made}"`);
  await app.getByRole('button', { name: 'Go' }).click();
  await app.locator('#story').filter({ hasText: 'reveals a leaflet' }).waitFor({ timeout: 5000 });
  // The compass walks, and Undo takes a move back, text and all
  await app.locator('#pad').getByRole('button', { name: 'N', exact: true }).click();
  await where('North of House');
  await app.locator('#pad').getByRole('button', { name: 'E', exact: true }).click();
  await where('Behind House');
  await app.getByRole('button', { name: 'Undo' }).click();
  await where('North of House');
  if ((await app.locator('#story').textContent()).includes('Behind House')) throw new Error('the undone move is still on screen');
  // A keyboard types commands; the game's own SAVE and RESTORE work
  const type = async text => {
    await app.locator('#cmd').click();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  await type('east');
  await where('Behind House');
  await type('save');
  await app.locator('#story').filter({ hasText: /save\s*Ok\./ }).waitFor({ timeout: 5000 });
  await type('north');
  await where('North of House');
  await type('restore');
  await where('Behind House');
  // Leaving with the hub's Apps button keeps the game; Continue picks it up
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Text Adventures/);
  await app.getByRole('button', { name: 'Continue Zork I' }).click();
  await where('Behind House');
  if (!(await app.locator('#story').textContent()).includes('reveals a leaflet')) throw new Error('the story so far wasn\'t kept');
  await type('inventory');
  await app.locator('#story').filter({ hasText: 'You are empty-handed' }).waitFor({ timeout: 5000 });
  await page.screenshot({ path: shots + 'text.png' });
});

await check('text adventures plays All Things Devours and Spiritwrak', async () => {
  await openFromHub(/Text Adventures/);
  const app = appFrame();
  const story = text => app.locator('#story').filter({ hasText: text }).waitFor({ timeout: 10000 });
  const devours = app.locator('#free .game').filter({ hasText: 'All Things Devours' });
  if (!(await devours.textContent()).includes('Toby Ord, 2004 · free, public domain')) throw new Error(`card says "${await devours.textContent()}"`);
  await devours.click();
  await story('You have six minutes');
  await app.locator('#cmd').click();
  await page.keyboard.type('about');
  await page.keyboard.press('Enter');
  await story('more cruel than one might hope');
  await app.getByRole('button', { name: 'Games' }).click();
  await app.locator('#free .game').filter({ hasText: 'Spiritwrak' }).click();
  await story('Monastery Chapel');
  await app.getByRole('button', { name: 'Wait', exact: true }).click();
  await story('the year, as you know, is 976 GUE');
  await app.getByRole('button', { name: 'Games' }).click();
  await app.locator('#library').waitFor({ state: 'visible', timeout: 5000 });
});

await check('text adventures takes story files from a phone', async () => {
  await openFromHub(/Text Adventures/);
  writeFileSync(shots + 'not-a-story.z5', 'not a story file');
  await appFrame().getByRole('button', { name: 'Get games from phone' }).click();
  await appFrame().getByRole('button', { name: 'OK' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=text')) throw new Error(`phone link doesn't ask for story files: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles([new URL('../apps/text/games/zork2.z3', import.meta.url).pathname, shots + 'not-a-story.z5']);
  await phone.locator('#files li.ok').waitFor({ timeout: 20000 });
  await phone.locator('#files li.bad').filter({ hasText: 'Not a story file' }).waitFor({ timeout: 5000 });
  await phone.close();
  await appFrame().locator('#received li:not(.bad):not(.busy)').filter({ hasText: 'zork2' }).waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().locator('#mine .game').filter({ hasText: 'zork2' }).click();
  await appFrame().locator('#story').filter({ hasText: 'ZORK II' }).waitFor({ timeout: 10000 });
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await appFrame().getByRole('button', { name: 'Remove zork2' }).click();
  await appFrame().getByRole('button', { name: 'Remove zork2' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });
});

await check('ascii quests plays Kroz from Apogee\'s GPL source: walks by touch, saves, dies and keeps a high score', async () => {
  await openFromHub(/ASCII Quests/);
  const frame = () => page.frames().find(f => f.url().includes('/ascii/'));
  const app = appFrame();
  const state = () => frame().evaluate(() => window.asciiState());
  const prompt = () => app.locator('#prompt').evaluate(e => (e.hidden ? '' : e.textContent));
  const answer = async label => { await app.locator('#prompt button', { hasText: label }).click(); await page.waitForTimeout(600); };
  const until = async (what, fn, ms = 20000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(150)) { const v = await fn(); if (v) return v; }
    const last = (await state())?.text.split('\n')[24].replace(/[^ -~]/g, '.').trim();
    throw new Error(`no ${what}; screen asks "${await prompt()}", bottom line "${last}"`);
  };
  await app.locator('.game').filter({ hasText: 'Return to Kroz' }).click();
  // The runtime answers colour and PC speed itself; the rest are buttons
  await until('difficulty question', async () => (await prompt()).includes('Advanced'));
  await answer('Advanced');
  const start = await until('first level', async () => {
    const s = await state();
    if (s?.px) return s;
    const p = await prompt();
    if (p.includes('Begin')) await answer('Begin');
    else if (p.includes('Continue')) await answer('Continue');
    return null;
  }, 40000);
  // The level waits for a key once its opening flash is over
  const text = await until('the level\'s first key', async () => { const s = await state(); return s.text.includes('Press any key to begin this level') && s.text; });
  if (!['Score', 'Level', 'Gems', 'Whips', 'Teleports'].every(w => text.includes(w))) throw new Error('level 1 isn\'t on screen');
  // A tap steps toward it, a held key walks
  const box = await app.locator('#screen').boundingBox();
  const at = (x, y) => [box.x + (x - 0.5) / 80 * box.width, box.y + (y - 0.5) / 25 * box.height];
  // Kroz drops keys that come during the opening flash or within about 0.1 s
  // of the last step, as it did on DOS, so one that did nothing is sent again
  const step = async (what, act, done) => {
    for (let tries = 0; ; tries++) {
      await page.waitForTimeout(300);
      await act();
      try { return await until(what, done, 700); } catch (e) { if (tries === 7) throw e; }
    }
  };
  await step('a step right', () => page.touchscreen.tap(...at(start.px + 6, start.py)), async () => (await state()).px === start.px + 1);
  await step('a step down', () => page.keyboard.press('ArrowDown'), async () => (await state()).py === start.py + 1);
  // A hidden screen holds the game: a key pressed meanwhile waits for it to show again
  const seen = hidden => frame().evaluate(h => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await seen(true);
  await page.waitForTimeout(300);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(1000);
  if ((await state()).py !== start.py + 1) throw new Error('the game moved while its screen was hidden');
  await seen(false);
  await until('the held step', async () => (await state()).py === start.py + 2, 3000);
  // Saving writes the game's own file. Kroz now and then eats a key while a
  // monster is close, so Save is pressed again if no question comes
  let pressed = 0;
  await until('save question', async () => {
    if ((await prompt()).includes('Yes')) return true;
    if (Date.now() - pressed > 2000) { await app.locator('.side button', { hasText: 'Save' }).click(); pressed = Date.now(); }
    return false;
  }, 9000);
  await answer('Yes');
  const files = () => frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('ascii');
    q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').getAll(IDBKeyRange.bound('return/', 'return/￿')); g.onsuccess = () => { q.result.close(); r(g.result); }; };
  }));
  await until('the save file', async () => (await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('ascii');
    q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').getAllKeys(); g.onsuccess = () => { q.result.close(); r(g.result); }; };
  }))).includes('return/RETURN.SAV'), 5000);
  // Whip what comes close, then let the creatures take every gem; a
  // score that places asks for a name
  for (let i = 0; i < 6; i++) { await app.locator('.side button', { hasText: 'Whip' }).click(); await page.waitForTimeout(400); }
  const end = await until('the end of the game', async () => {
    const s = await state();
    if (s?.line) return 'name';
    const p = await prompt();
    if (p.includes('Yes') && s.text.includes('HIGH SCORE')) return 'table';
    if (p.includes('Continue')) await answer('Continue');
    return null;
  }, 90000);
  if (end === 'name') {
    await app.locator('#lineText').fill('CAR TESTER');
    await app.locator('#line button').click();
    await until('another game question', async () => (await prompt()).includes('Yes'));
    const table = await files();
    if (!JSON.stringify(table).includes('CAR TESTER')) throw new Error('the high score wasn\'t kept');
    if (!(await state()).text.includes('CAR TESTER')) throw new Error('the high score isn\'t on screen');
  }
  // No more games: the game signs off and the list comes back
  await answer('No');
  await until('the list of games', async () => {
    if (await app.locator('#library').isVisible()) return true;
    if ((await prompt()).includes('Continue')) await answer('Continue');
    return false;
  });
  await page.screenshot({ path: shots + 'ascii.png' });
});

await check('city builder founds a city by touch and a controller, grows it, budgets, saves when left and reopens it', async () => {
  await openFromHub(/City Builder/);
  const frame = () => page.frames().find(f => f.url().includes('/city/'));
  const app = appFrame();
  const state = () => frame().evaluate(() => window.cityTest.state());
  const tile = (x, y) => frame().evaluate(([x, y]) => window.cityTest.tile(x, y), [x, y]);
  await app.locator('.city.new').click();
  await app.locator('#newName').fill('E2E Town');
  await app.locator('#newForm button[type=submit]').click();
  await app.locator('#game').waitFor();
  const map = await app.locator('#map').boundingBox();
  const at = async (x, y) => {
    const p = await frame().evaluate(([x, y]) => window.cityTest.screen(x, y), [x, y]);
    return [map.x + p.x, map.y + p.y];
  };
  const tool = id => app.locator(`.tool[data-tool=${id}]`).click();
  const tap = async (x, y) => { await page.touchscreen.tap(...await at(x, y)); await page.waitForTimeout(80); };
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const drag = async (from, to, steps = 10) => {
    const a = await at(...from), b = await at(...to);
    await touch('touchStart', [a]);
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', [[a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps]]);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd', []);
    await page.waitForTimeout(80);
  };
  let s = await state();
  if (s.name !== 'E2E Town' || s.funds !== 20000) throw new Error(`new city: ${JSON.stringify(s)}`);
  await app.locator('#pauseBtn').click();   // build while paused, so nothing grows yet
  // everything below goes on land without water, which the view moves to
  const spot = await frame().evaluate(() => window.cityTest.land(18, 12));
  if (!spot) throw new Error('no dry land on this map');
  const cx = spot.x, cy = spot.y;
  // no fires or tornadoes in the way of the growth below
  await app.locator('#menuBtn').click();
  await app.locator('[data-open=settings]').click();
  await app.locator('[data-setting=disasters] button', { hasText: 'Off' }).click();
  if (!(await app.locator('[data-setting=disasters] button.on').textContent()).includes('Off')) throw new Error('disasters setting');
  await app.locator('#settings [data-close]').click();
  // clear the trees, then a coal plant with homes, shops and factories in a
  // row beside it (zones pass power to each other) and a road along them
  await tool('bulldozer');
  for (let y = cy - 5; y <= cy + 3; y++) await drag([cx - 8, y], [cx + 7, y], 8);
  await tool('coal');
  await tap(cx - 6, cy - 3);
  await tool('residential');
  await tap(cx - 2, cy - 1);
  await tool('commercial');
  await tap(cx + 1, cy - 1);
  await tool('industrial');
  await tap(cx + 4, cy - 1);
  await tool('road');
  await drag([cx - 8, cy + 1], [cx + 7, cy + 1], 14);
  await tool('wire');
  await drag([cx - 2, cy + 3], [cx + 3, cy + 3], 5);
  const built = { coal: await tile(cx - 6, cy - 3), res: await tile(cx - 2, cy - 1), com: await tile(cx + 1, cy - 1), ind: await tile(cx + 4, cy - 1) };
  if (built.coal !== 750 || built.res !== 244 || built.com !== 427 || built.ind !== 616) throw new Error(`buildings: ${JSON.stringify(built)}`);
  for (let x = cx - 8; x <= cx + 7; x++) {
    const v = await tile(x, cy + 1);
    if (v < 64 || v >= 208) throw new Error(`no road at ${x - cx}: tile ${v}`);
  }
  for (let x = cx - 2; x <= cx + 3; x++) {
    const v = await tile(x, cy + 3);
    if (v < 208 || v > 222) throw new Error(`no power line at ${x - cx}: tile ${v}`);
  }
  s = await state();
  if (s.funds >= 20000 - 3000 - 300 - 150) throw new Error(`building cost nothing: ${s.funds}`);
  // Look tells what's on a spot
  await tool('query');
  await tap(cx - 2, cy - 1);
  if (!/Residential/.test((await state()).query || '')) throw new Error(`Look: ${(await state()).query}`);
  // two fingers apart zoom in around them
  const z0 = (await state()).view.zoom;
  const c = await at(cx, cy);
  await touch('touchStart', [[c[0] - 30, c[1]], [c[0] + 30, c[1]]]);
  for (let i = 1; i <= 6; i++) { await touch('touchMove', [[c[0] - 30 - i * 8, c[1]], [c[0] + 30 + i * 8, c[1]]]); await page.waitForTimeout(16); }
  await touch('touchEnd', []);
  const z1 = (await state()).view.zoom;
  if (!(z1 > z0 * 1.5)) throw new Error(`pinch zoom ${z0} -> ${z1}`);
  await app.locator('#zoomOut').click();
  // a controller: the shoulder button changes tool, the D-pad moves the cursor, A held draws
  await frame().evaluate(() => {
    const pad = { connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    navigator.getGamepads = () => [pad];
    window.padSet = (b, on) => Object.assign(pad.buttons[b], { pressed: on, value: on ? 1 : 0 });
  });
  const press = async (b, ms = 120) => {
    await frame().evaluate(b => padSet(b, true), b);
    await page.waitForTimeout(ms);
    await frame().evaluate(b => padSet(b, false), b);
    await page.waitForTimeout(120);
  };
  await press(5);
  await press(5);
  if ((await state()).tool !== 'road') throw new Error(`RB twice from Look gave ${(await state()).tool}`);
  // the cursor starts mid-screen: take it to the cleared row between the road and the power line
  const from = (await state()).cursor;
  for (let i = from.x; i > cx - 8; i--) await press(14);
  for (let i = from.y; i < cy + 2; i++) await press(13);
  for (let i = from.y; i > cy + 2; i--) await press(12);
  const to = (await state()).cursor;
  if (to.x !== cx - 8 || to.y !== cy + 2) throw new Error(`controller cursor at ${to.x - cx},${to.y - cy}`);
  const before = (await state()).funds;
  await frame().evaluate(() => padSet(0, true));
  await page.waitForTimeout(120);
  for (let i = 0; i < 3; i++) await press(15);
  await frame().evaluate(() => padSet(0, false));
  if ((await state()).funds !== before - 40) throw new Error(`controller road cost ${before - (await state()).funds}, not $40`);
  if (await tile(cx - 5, cy + 2) < 64 || await tile(cx - 5, cy + 2) >= 208) throw new Error('no road from the controller');
  // five years on: people move in
  await app.locator('#pauseBtn').click();
  await frame().evaluate(() => window.cityTest.run(16 * 48 * 5));
  s = await state();
  if (s.date.year < 1905 || !(s.pop > 0)) throw new Error(`after five years: ${JSON.stringify(s)}`);
  // the budget sets the tax
  await app.locator('#menuBtn').click();
  await app.locator('[data-open=budget]').click();
  await app.locator('#taxRate').fill('9');
  if ((await app.locator('#taxOut').textContent()) !== '9%') throw new Error('tax slider readout');
  await app.locator('#budgetForm button[type=submit]').click();
  if ((await state()).tax !== 9) throw new Error(`tax is ${(await state()).tax}`);
  // the whole map, with a layer
  await app.locator('#mapBtn').click();
  await app.locator('#layers button', { hasText: 'Pollution' }).click();
  if (!/dirtier/.test(await app.locator('#ovLegend').textContent())) throw new Error('pollution layer legend');
  await app.locator('#overviewSheet [data-close]').click();
  await page.screenshot({ path: shots + 'city.png' });
  // the Apps button saves the city; it's on the list when the app opens again
  const year = (await state()).date.year;
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/City Builder/);
  const card = app.locator('.city').filter({ hasText: 'E2E Town' });
  if (!/[1-9][\d,]* people/.test(await card.textContent())) throw new Error(`list: ${await card.textContent()}`);
  await card.click();
  await app.locator('#game').waitFor();
  s = await state();
  if (s.date.year !== year || await tile(cx - 6, cy - 3) !== 750) throw new Error(`reopened: ${JSON.stringify(s)}`);
  // and it can be deleted
  await app.locator('#menuBtn').click();
  await app.locator('[data-open=settings]').click();
  await app.locator('#deleteBtn').click();
  await app.locator('#askButtons button', { hasText: 'Delete' }).click();
  await app.locator('#home').waitFor();
  if (await app.locator('.city').filter({ hasText: 'E2E Town' }).count()) throw new Error('not deleted');
});

await check('daily pokémon guess plays the daily by tapping and typing, keeps it, shares by QR, plays free games and other names', async () => {
  await openFromHub(/Daily Pokémon Guess/);
  const frame = () => page.frames().find(f => f.url().includes('/pokeguess/'));
  const app = appFrame();
  const test = (fn, arg) => frame().evaluate(fn, arg);
  // the first visit explains the game
  await app.locator('#helpClose').click();
  await app.locator('#help').waitFor({ state: 'hidden' });
  // every device must get the same Daily: the pool and its order are fixed
  const pool = await test(() => window.pokeguessTest.poolSize());
  const first = await test(() => [1, 2, 3].map(day => window.pokeguessTest.daily(day)));
  if (pool !== 1008 || first.join() !== 'Latias,Floragato,Kleavor') throw new Error(`daily pool ${pool}, first days ${first}`);
  const secret = await test(() => window.pokeguessTest.secret());
  const day = await test(() => window.pokeguessTest.day());
  const rows = () => app.locator('#grid .row:not(.head)').count();

  // a wrong guess by tapping a suggestion
  const wrong = secret === 'Pikachu' ? 'Bulbasaur' : 'Pikachu';
  await app.locator('#guess').fill(wrong.slice(0, 4));
  await app.locator('#suggest li', { hasText: wrong }).first().tap();
  if (await rows() !== 1) throw new Error('first guess not shown');
  await app.locator('#lede', { hasText: '7 guesses left' }).waitFor({ timeout: 2000 });
  // filters narrow the list; a guessed Pokémon isn't offered again
  await app.locator('#guess').fill('type1:fire gen:1');
  const fire = await app.locator('#suggest li small').allTextContents();
  if (!fire.length || !fire.every(t => t.includes('Gen 1 · Fire'))) throw new Error(`filter: ${fire.slice(0, 3)}`);
  await app.locator('#guess').fill(wrong);
  if (await app.locator('#suggest li', { hasText: new RegExp(`^${wrong}`) }).count()) throw new Error('guessed Pokémon still suggested');
  // the secret by typing its name
  await app.locator('#guess').fill(secret.toLowerCase());
  await app.locator('#guess').press('Enter');
  await app.locator('#resultTitle', { hasText: 'Got it in 2!' }).waitFor({ timeout: 2000 });
  if (await app.locator('#streak').textContent() !== '1') throw new Error('streak not counted');
  await app.locator('#qr canvas').waitFor({ state: 'attached', timeout: 5000 });
  const link = await app.locator('#qr').getAttribute('data-link');
  if (!link.includes(`d=${day}`) || !link.includes('g=2') || !link.includes('of=8')) throw new Error(`share link ${link}`);
  await page.screenshot({ path: shots + 'pokeguess.png' });

  // it's still solved after closing and opening the app
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Daily Pokémon Guess/);
  await app.locator('#resultTitle', { hasText: 'Got it in 2!' }).waitFor({ timeout: 5000 });
  if (await rows() !== 2) throw new Error('guesses not kept');

  // the phone page shows the squares, without names
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  try {
    await phone.goto(link);
    const squares = (await phone.locator('#squares').textContent()).split('\n');
    // a Daily's generation square never says higher or lower
    if (squares.length !== 2 || squares[1] !== '🟩🟩🟩🟩🟩' || !/^[🟦🟩]/u.test(squares[0])) throw new Error(`squares: ${squares}`);
    if (!(await phone.locator('#head').textContent()).includes(`#${day} 2/8`)) throw new Error('share heading');
    if ((await phone.locator('#card').textContent()).includes(secret)) throw new Error('share names the secret');
    await phone.screenshot({ path: shots + 'pokeguess-phone.png' });
  } finally {
    await phone.close();
  }

  // free play from Gen 1 only: five guesses, lost after five wrong ones
  await app.locator('#freeTab').click();
  await app.locator('#minGen').selectOption('1');
  await app.locator('#maxGen').selectOption('1');
  await app.locator('#newGame').click();
  await app.locator('#lede', { hasText: 'Gen 1. 5 guesses left' }).waitFor({ timeout: 2000 });
  const freeSecret = await test(() => window.pokeguessTest.secret());
  await app.locator('#guess').fill('gen:2');
  if (!(await app.locator('#suggest').isHidden())) throw new Error('Gen 2 offered in a Gen 1 game');
  for (const name of ['Bulbasaur', 'Charmander', 'Squirtle', 'Pidgey', 'Rattata', 'Caterpie'].filter(n => n !== freeSecret).slice(0, 5)) {
    await app.locator('#guess').fill(name);
    await app.locator('#guess').press('Enter');
  }
  await app.locator('#resultTitle', { hasText: 'Out of guesses' }).waitFor({ timeout: 2000 });
  if (await app.locator('#streak').textContent() !== '1') throw new Error('free play changed the Daily streak');
  await app.locator('#again').click();
  if (await rows() !== 0) throw new Error('new game kept guesses');

  // names in Japanese
  await app.locator('#names').selectOption('ja');
  await app.locator('#guess[placeholder="秘密のポケモンは？"]').waitFor({ timeout: 3000 });
  await app.locator('#guess').fill('フシギ');
  await app.locator('#suggest li', { hasText: 'フシギダネ' }).waitFor({ timeout: 2000 });
  await app.locator('#names').selectOption('en');
  await app.locator('#guess').fill('');
  await app.locator('#dailyTab').click();
  await app.locator('#resultTitle', { hasText: 'Got it in 2!' }).waitFor({ timeout: 2000 });
});

await check('neverputt plays by touch and controller, and keeps what it writes', async () => {
  await openFromHub(/Neverputt/);
  const frame = () => page.frames().find(f => f.url().includes('/neverputt/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.neverputtStats());
  const until = async (what, fn, ms = 15000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn()) return;
    // what the game had done, to tell a slow start (late in a full run) from a broken one
    throw new Error(`no ${what}: ${JSON.stringify(await stats().catch(e => e.message))}`);
  };
  // Two pads like the car: the controller's raw device, whose presses must not
  // count, and the car's standard copy. A button on the raw device is "back".
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    window.fakePads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    window.padPress = async b => {
      for (const p of window.fakePads.map((p, i) => [p, i === 0 ? 1 : b])) Object.assign(p[0].buttons[p[1]], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, 150));
      for (const p of window.fakePads.map((p, i) => [p, i === 0 ? 1 : b])) Object.assign(p[0].buttons[p[1]], { pressed: false, value: 0 });
    };
  });
  await app.locator('#play').click();
  await until('frames', async () => (await stats()).frames > 10, 60000);
  await page.waitForTimeout(800);
  const box = await app.locator('#canvas').boundingBox();
  const tapAt = async (x, y) => { await page.touchscreen.tap(box.x + box.width * x, box.y + box.height * y); };
  const moves = async (what, action) => {
    const before = (await stats()).states;
    await action();
    await until(what, async () => (await stats()).states > before);
    await page.waitForTimeout(1000);
  };
  const s = await stats();
  if (s.width > box.width + 1) throw new Error(`Fast should draw one pixel per CSS pixel: ${s.width} for ${box.width}`);
  // Touch: Play, the first course
  await moves('course screen after a tap on Play', () => tapAt(0.5, 0.558));
  await moves('players screen after a tap on a course', () => tapAt(0.207, 0.235));
  // Controller: one player, the hole's card, on to the first shot
  await moves('hole after the bottom button', () => frame().evaluate(() => padPress(0)));
  if (await app.locator('#inputBtn').getAttribute('data-mode') !== 'pad') throw new Error('the controller wasn\'t noticed');
  await moves('first shot after the bottom button', () => frame().evaluate(() => padPress(0)));
  // A tap without dragging putts. (Before any screenshot: after one, Chrome
  // sends the next touch to the hub's frame element, not into the frame.)
  await moves('the ball rolling after a tap', () => tapAt(0.5, 0.7));
  await page.waitForTimeout(4000);
  // The stick sets how hard to hit, which draws the power arrow. Only the raw
  // device's axes move, as on a small controller's D-pad in the car.
  const look = () => app.locator('#canvas').screenshot();
  const still = await look();
  await frame().evaluate(() => { window.fakePads[0].axes[1] = -1; });
  await page.waitForTimeout(700);
  await frame().evaluate(() => { window.fakePads[0].axes[1] = 0; });
  await page.waitForTimeout(300);
  if ((await look()).equals(still)) throw new Error('the D-pad didn\'t set the power');
  await page.screenshot({ path: shots + 'neverputt.png' });
  await moves('pause after Menu', () => frame().evaluate(() => document.getElementById('menuBtn').click()));
  // What the game writes to its folder (its settings file, when they change)
  // reaches IndexedDB by itself
  await frame().evaluate(() => window.neverputtGame().FS.writeFile('/neverball/e2e-check', 'x'));
  await until('the file in IndexedDB', () => frame().evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('/neverball');
    req.onerror = () => resolve(false);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('FILE_DATA')) { db.close(); return resolve(false); }
      const g = db.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys();
      g.onsuccess = () => { db.close(); resolve(g.result.some(k => /e2e-check/.test(k))); };
    };
  })), 10000);
});

await check('neverball plays by touch and controller, and writes what it keeps back to IndexedDB', async () => {
  await openFromHub(/Neverball/);
  const frame = () => page.frames().find(f => f.url().includes('/neverball/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.neverballStats());
  const until = async (what, fn, ms = 15000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn()) return;
    throw new Error(`no ${what}`);
  };
  // Two pads like the car: the controller's raw device, whose presses must not
  // count, and the car's standard copy. A button on the raw device is "back".
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    window.fakePads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    window.padPress = async b => {
      for (const p of window.fakePads.map((p, i) => [p, i === 0 ? 1 : b])) Object.assign(p[0].buttons[p[1]], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, 150));
      for (const p of window.fakePads.map((p, i) => [p, i === 0 ? 1 : b])) Object.assign(p[0].buttons[p[1]], { pressed: false, value: 0 });
    };
  });
  await app.locator('#play').click();
  await until('frames', async () => (await stats()).frames > 10, 60000);
  await page.waitForTimeout(1500);
  const box = await app.locator('#canvas').boundingBox();
  const tapAt = async (x, y) => { await page.touchscreen.tap(box.x + box.width * x, box.y + box.height * y); };
  const moves = async (what, action) => {
    const before = (await stats()).states;
    await action();
    await until(what, async () => (await stats()).states > before);
    await page.waitForTimeout(1000);
  };
  const s = await stats();
  if (s.width > box.width + 1) throw new Error(`Fast should draw one pixel per CSS pixel: ${s.width} for ${box.width}`);
  // Touch: Play (no name to spell first), the first set, its first level
  await moves('level sets after a tap on Play', () => tapAt(0.5, 0.42));
  await moves('levels after a tap on the first set', () => tapAt(0.3, 0.19));
  await moves('level intro after a tap on level 01', () => tapAt(0.095, 0.22));
  // Controller: the bottom button starts it: the view flies in, Ready, Set, Go
  const atIntro = (await stats()).states;
  await frame().evaluate(() => padPress(0));
  await until('play after the bottom button', async () => (await stats()).states >= atIntro + 3, 30000);
  if (!(await app.locator('#padNote').isVisible())) throw new Error('the controller wasn\'t noticed');
  await page.waitForTimeout(2500);
  // The floor beside the ball: no clock, no coins, so it changes only if the ball moves
  const floor = () => page.screenshot({ clip: { x: box.x + box.width * 0.02, y: box.y + box.height * 0.68, width: box.width * 0.18, height: box.height * 0.24 } });
  // The share of pixels that clearly changed (at rest, filtering still makes faint differences)
  const changed = (a, b) => frame().evaluate(async ([a, b]) => {
    const pixels = async png => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' }));
      const x = new OffscreenCanvas(image.width, image.height).getContext('2d');
      x.drawImage(image, 0, 0);
      return x.getImageData(0, 0, image.width, image.height).data;
    };
    const [p, q] = [await pixels(a), await pixels(b)];
    let n = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 24) n++;
    return n / (p.length / 4);
  }, [a.toString('base64'), b.toString('base64')]);
  const atRest = async () => {
    const still = await floor();
    await page.waitForTimeout(300);
    const drift = await changed(still, await floor());
    if (drift > 0.01) throw new Error(`the floor moved by itself (${drift}), so this check would prove nothing`);
    return still;
  };
  // The left stick tilts the floor: here only the raw device's axes, as on a small controller's D-pad in the car
  let still = await atRest();
  await frame().evaluate(() => { window.fakePads[0].axes[1] = -1; });
  await page.waitForTimeout(900);
  await frame().evaluate(() => { window.fakePads[0].axes[1] = 0; });
  await page.waitForTimeout(300);
  if (await changed(still, await floor()) < 0.05) throw new Error('the D-pad didn\'t tilt the floor');
  // Start pauses; the stick moves to Restart, and the bottom button restarts the level, with the ball back at rest
  await moves('pause after Start', () => frame().evaluate(() => padPress(9)));
  await frame().evaluate(() => { window.fakePads[1].axes[0] = 1; });
  await page.waitForTimeout(200);
  await frame().evaluate(() => { window.fakePads[1].axes[0] = 0; });
  await page.waitForTimeout(400);
  const atPause = (await stats()).states;
  await frame().evaluate(() => padPress(0));
  await until('play after Restart', async () => (await stats()).states >= atPause + 3, 30000);
  await page.waitForTimeout(2500);
  // Dragging on the left of the screen tilts the floor too
  still = await atRest();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + box.width * x, y: box.y + box.height * y }] });
  await touch('touchStart', 0.2, 0.7);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', 0.2, 0.7 - i * 0.04); await page.waitForTimeout(30); }
  await page.waitForTimeout(1500);
  await touch('touchEnd');
  await cdp.detach();
  await page.waitForTimeout(300);
  if (await changed(still, await floor()) < 0.05) throw new Error('a drag didn\'t tilt the floor');
  await page.screenshot({ path: shots + 'neverball.png' });
  await moves('pause after Menu', () => frame().evaluate(() => document.getElementById('menuBtn').click()));
  // What the game writes reaches IndexedDB within the page's few seconds
  await frame().evaluate(() => window.neverballGame().FS.writeFile('/neverball/e2e-check', 'x'));
  await until('the file in IndexedDB', () => frame().evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('/neverball');
    req.onerror = () => resolve(false);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('FILE_DATA')) { db.close(); return resolve(false); }
      const g = db.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys();
      g.onsuccess = () => { db.close(); resolve(g.result.some(k => /e2e-check/.test(k))); };
    };
  })), 10000);
});

await check('neverputt swaps touch and controller, marking the drag area in touch mode', async () => {
  await openFromHub(/Neverputt/);
  const frame = () => page.frames().find(f => f.url().includes('/neverputt/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.neverputtStats());
  const mode = () => app.locator('#inputBtn').getAttribute('data-mode');
  try {
    await app.locator('#play').click();
    for (const t = Date.now(); (await stats()).frames < 10; await page.waitForTimeout(200)) if (Date.now() - t > 60000) throw new Error('no frames');
    await page.waitForTimeout(800);
    // how many touches reach the canvas, where SDL listens
    await frame().evaluate(() => { window.touchesSeen = 0; document.getElementById('canvas').addEventListener('touchstart', () => window.touchesSeen++); });
    const box = await app.locator('#canvas').boundingBox();
    const tapCorner = () => page.touchscreen.tap(box.x + 30, box.y + box.height - 30);
    if (await mode() !== 'touch') await app.locator('#inputBtn').tap();
    if (await mode() !== 'touch' || !(await stats()).hint) throw new Error('touch mode shows no marks');
    await tapCorner();
    await page.waitForTimeout(300);
    if (!(await frame().evaluate(() => window.touchesSeen))) throw new Error('a touch in touch mode didn\'t reach the game');
    await app.locator('#inputBtn').tap();
    if (await mode() !== 'pad' || (await stats()).hint) throw new Error('controller mode still shows the marks');
    const seen = await frame().evaluate(() => window.touchesSeen);
    await tapCorner();
    await page.waitForTimeout(300);
    if (await frame().evaluate(() => window.touchesSeen) !== seen) throw new Error('a touch in controller mode reached the game');
    if (await mode() !== 'pad') throw new Error('a touch undid the pinned controller mode');
    await app.locator('#inputBtn').tap();
    if (!(await stats()).hint) throw new Error('the marks didn\'t come back');
    await page.screenshot({ path: shots + 'neverputt-touch.png' });
  } finally {
    await frame()?.evaluate(() => localStorage.removeItem('input.neverputt')).catch(() => {});
  }
});

await check('wolfenstein 3d: starts a game, turns and opens the menu by controller, and keeps its data', async () => {
  await openFromHub(/Wolfenstein 3D/);
  const frame = () => page.frames().find(f => f.url().includes('/wolf3d/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => app.locator('#canvas').screenshot();
  const tapKey = async (code, wait = 2500) => { await page.keyboard.down(code); await page.waitForTimeout(250); await page.keyboard.up(code); await page.waitForTimeout(wait); };
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  await until('frames', async () => (await stats()).frames > 5);
  await page.waitForTimeout(3000);
  // A real keyboard goes straight to the game: through the "press a key"
  // screens to the menu, N for New Game, the episode, the difficulty
  for (let i = 0; i < 3; i++) await tapKey('Enter');
  await tapKey('KeyN', 1500);
  for (let i = 0; i < 3; i++) await tapKey('Enter');
  await page.waitForTimeout(8000);
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  // the left stick turns: the view changes and the game keeps drawing
  const standing = await look();
  const beforeFrames = (await stats()).frames;
  await frame().evaluate(() => padAxes([-1, 0, 0, 0], 2000));
  await page.waitForTimeout(300);
  if ((await look()).equals(standing)) throw new Error('the left stick didn\'t turn');
  if ((await stats()).frames - beforeFrames < 40) throw new Error('the game drew too few frames while turning');
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  await page.screenshot({ path: shots + 'wolf3d.png' });
  // Start (Esc) opens the game's menu
  const playing = await look();
  await frame().evaluate(() => padPress(9));
  await page.waitForTimeout(2000);
  if ((await look()).equals(playing)) throw new Error('Start didn\'t open the menu');
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
});

await check('commander keen: saves on the map, enters a city and plays by controller, and keeps the save', async () => {
  await openFromHub(/^Commander Keen$/);
  const frame = () => page.frames().find(f => f.url().includes('/keen1/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => app.locator('#canvas').screenshot();
  const saved = () => frame().evaluate(() => window.dosFS().analyzePath('/save/keen1/KEEN1/SAVED1.CK1').exists);
  // The share of the picture that's the map's red: most of it on the map, only the floor in a city
  const red = () => frame().evaluate(() => {
    const c = document.getElementById('canvas');
    const t = document.createElement('canvas');
    t.width = c.width; t.height = c.height;
    const x = t.getContext('2d');
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 150 && d[i + 1] < 100 && d[i + 2] < 100) n++;
    return n / (d.length / 4);
  });
  const fakePads = () => frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  const pad = async (b, wait = 1500, ms = 200) => { await frame().evaluate(([b, ms]) => padPress(b, ms), [b, ms]); await page.waitForTimeout(wait); };
  const stick = (axes, ms) => frame().evaluate(([axes, ms]) => padAxes(axes, ms), [axes, ms]);
  const [A, Y, SELECT, START] = [0, 3, 8, 9];

  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  await fakePads();
  await until('frames', async () => (await stats()).frames > 5);
  await page.waitForTimeout(4000);
  // The bottom button: the title to the menu, New Game (the keen count), the map
  await pad(A);
  await pad(A, 3500);
  await pad(A, 1000);
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  if (await red() < 0.5) throw new Error(`not on the map: ${await red()}`);
  // Select saves in place 1 (the only way without number keys)
  await pad(SELECT, 3000);
  if (!(await saved())) throw new Error('Select didn\'t save');
  // Along the wall to the first city, then in; a few steps down until it's beside it
  await stick([1, 0, 0, 0], 3000);
  for (let i = 0; i < 25 && await red() > 0.4; i++) {
    await stick([0, 1, 0, 0], 60);
    await stick([1, 0, 0, 0], 500);
    await pad(A, 600, 150);
  }
  if (await red() > 0.4) throw new Error('couldn\'t reach the first city');
  await page.waitForTimeout(2500);
  await pad(A, 1500);   // the "press a key" sign, if it's still up
  // The left stick walks: the picture scrolls and the game keeps drawing
  const standing = await look();
  const beforeFrames = (await stats()).frames;
  await stick([1, 0, 0, 0], 2000);
  if ((await look()).equals(standing)) throw new Error('the left stick didn\'t move Keen');
  const drawn = (await stats()).frames - beforeFrames;
  if (drawn < 20) throw new Error(`the game drew only ${drawn} frames in two seconds of walking`);
  await page.screenshot({ path: shots + 'keen1.png' });
  // The top button is the status screen; any key closes it
  const playing = await look();
  await pad(Y);
  if ((await look()).equals(playing)) throw new Error('the top button didn\'t show the status');
  await pad(A);
  // Start asks about quitting; Select says the title, whose menu is one more press away
  const before = await look();
  await pad(START);
  if ((await look()).equals(before)) throw new Error('Start didn\'t ask about quitting');
  await pad(SELECT, 3500);
  // Back at the title, the same presses start a new game on the map
  await pad(A);
  await pad(A, 3500);
  await pad(A, 1000);
  if (await red() < 0.5) throw new Error('Select didn\'t go back to the title');
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
  // The save is still there next time
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 30000 });
  await until('the save after starting again', saved, 10000);
});

await check('commander keen 4: saves by Select, enters the Border Village, plays by controller, and loads the save', async () => {
  await openFromHub(/Commander Keen 4/);
  const frame = () => page.frames().find(f => f.url().includes('/keen4/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const frames = () => frame().evaluate(() => window.keenFrames());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => app.locator('#canvas').screenshot();
  const saved = () => frame().evaluate(() => window.dosFS().analyzePath('/save/keen4/KEEN4/SAVEGAM0.CK4').exists);
  // The share of the picture that's the map's bright green (trees and grass); a level shows little of it
  const green = () => frame().evaluate(() => {
    const c = document.getElementById('canvas');
    const t = document.createElement('canvas');
    t.width = c.width; t.height = c.height;
    const x = t.getContext('2d');
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 150 && d[i] < 120 && d[i + 2] < 120) n++;
    return n / (d.length / 4);
  });
  const fakePads = () => frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  const pad = async (b, wait = 1500, ms = 200) => { await frame().evaluate(([b, ms]) => padPress(b, ms), [b, ms]); await page.waitForTimeout(wait); };
  const stick = (axes, ms) => frame().evaluate(([axes, ms]) => padAxes(axes, ms), [axes, ms]);
  const [A, Y, SELECT, START] = [0, 3, 8, 9];

  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  await fakePads();
  await until('frames', async () => (await frames()) > 5);
  await page.waitForTimeout(3000);
  // The bottom button: past the hardware screen and the intro to the title, the menu, New Game, Normal
  await pad(A, 2000);
  await pad(A, 2000);
  await pad(A, 1500);
  await pad(A, 1500);
  await pad(A, 4000);
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  if (await green() < 0.3) throw new Error(`not on the map: ${await green()}`);
  // Select saves in place 1: the menu, Save Game, the place, its name, back to the game
  await pad(SELECT, 6500);
  if (!(await saved())) throw new Error('Select didn\'t save');
  if (await green() < 0.3) throw new Error(`Select didn't go back to the map: ${await green()}`);
  // Left to the path, up between the fences of the Border Village, then in
  await stick([-1, 0, 0, 0], 1500);
  await stick([0, -1, 0, 0], 1600);
  await pad(A, 3500);
  if (await green() > 0.15) throw new Error(`not in the level: ${await green()}`);
  // The left stick walks: the picture scrolls and the game keeps drawing
  const standing = await look();
  const beforeFrames = await frames();
  await stick([-1, 0, 0, 0], 2000);
  if ((await look()).equals(standing)) throw new Error('the left stick didn\'t move Keen');
  const drawn = (await frames()) - beforeFrames;
  if (drawn < 20) throw new Error(`the game drew only ${drawn} frames in two seconds of walking`);
  await page.screenshot({ path: shots + 'keen4.png' });
  // The top button is the status window; any key closes it
  await page.waitForTimeout(1000);
  const playing = await look();
  await pad(Y, 1500);
  if ((await look()).equals(playing)) throw new Error('the top button didn\'t show the status');
  await pad(Y, 1500);
  // Start opens the menu; the bottom button is Return to Game
  const before = await look();
  await pad(START, 1500);
  if ((await look()).equals(before)) throw new Error('Start didn\'t open the menu');
  const menu = await look();
  await pad(A, 1500);
  if ((await look()).equals(menu)) throw new Error('the bottom button didn\'t go back to the game');
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
  // The save is still there next time, and Load Game brings it back on the map
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 30000 });
  await fakePads();
  await until('the save after starting again', saved, 10000);
  await page.waitForTimeout(3000);
  await pad(A, 2000);
  await pad(A, 2000);
  await pad(A, 1500);
  await stick([0, 1, 0, 0], 200);
  await page.waitForTimeout(800);
  await pad(A, 1500);    // Load Game
  await pad(A, 4000);    // place 1
  if (await green() < 0.3) throw new Error(`the save didn't load on the map: ${await green()}`);
});

await check('duke nukem ii: starts and plays by controller, saves in place 1 and loads it, quits by Start and Y, and keeps the save', async () => {
  await openFromHub(/Duke Nukem II/);
  const frame = () => page.frames().find(f => f.url().includes('/duke2/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => app.locator('#canvas').screenshot();
  // what the page reads from the picture: the status bar under the game, a
  // menu's frame, the main menu, the quit question
  const playing = () => frame().evaluate(() => window.duke2.playing());
  const question = () => frame().evaluate(() => window.duke2.question());
  const inMenu = () => frame().evaluate(() => window.duke2.inMenu());
  const mainMenu = () => frame().evaluate(() => window.duke2.mainMenu());
  const saved = () => frame().evaluate(() => window.dosFS().analyzePath('/save/duke2/DUKE2/NUKEM2.-S1').exists);
  const fakePads = () => frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  const pad = async (b, wait = 1500, ms = 200) => { await frame().evaluate(([b, ms]) => padPress(b, ms), [b, ms]); await page.waitForTimeout(wait); };
  const stick = (axes, ms) => frame().evaluate(([axes, ms]) => padAxes(axes, ms), [axes, ms]);
  const [A, B, Y, LB, SELECT, START] = [0, 1, 3, 4, 8, 9];

  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  await fakePads();
  await until('frames', async () => (await stats()).frames > 5);
  // Start (Esc) skips the intro to the main menu
  for (let i = 0; i < 12 && !(await mainMenu()); i++) await pad(START, 1300);
  await until('the main menu', mainMenu, 5000);
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  // The bottom button (Space): Start a New Game, episode 1, Medium
  await page.waitForTimeout(800);
  for (let i = 0; i < 4 && !(await playing()); i++) await pad(A, 2500);
  await until('the game', playing, 15000);
  await page.waitForTimeout(2000);
  // The left stick walks: the picture scrolls and the game keeps drawing
  const standing = await look();
  const beforeFrames = (await stats()).frames;
  await stick([1, 0, 0, 0], 2000);
  if ((await look()).equals(standing)) throw new Error('the left stick didn\'t move Duke');
  const drawn = (await stats()).frames - beforeFrames;
  if (drawn < 20) throw new Error(`the game drew only ${drawn} frames in two seconds of walking`);
  await pad(B, 800);   // fire
  await pad(A, 1200);  // jump
  await page.screenshot({ path: shots + 'duke2.png' });
  // Select saves in place 1 as DUKE: the save menu, a name, back to the game
  await pad(SELECT, 0);
  await until('the save menu', inMenu, 4000);
  await until('the save', saved, 10000);
  await until('the game after saving', playing, 10000);
  // The left shoulder loads place 1: the restore menu, then the game again
  await stick([-1, 0, 0, 0], 1000);
  await pad(LB, 0);
  await until('the restore menu', inMenu, 4000);
  await until('the game after loading', playing, 15000);
  await page.waitForTimeout(1500);
  // Start asks about quitting; the bottom button carries on; Start then Y quits to the menus
  if (await question()) throw new Error('a question is up already');
  await pad(START);
  if (!(await question())) throw new Error('Start didn\'t ask about quitting');
  await pad(A);
  if (await question() || !(await playing())) throw new Error('the bottom button didn\'t carry on');
  await pad(START);
  if (!(await question())) throw new Error('Start didn\'t ask about quitting the second time');
  await pad(Y, 3000);
  if (await playing()) throw new Error('Y didn\'t quit the game');
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
  // Next time the save is still there, with its name (the game only writes
  // the names when it's quit from its own menu; the page adds them)
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 30000 });
  await until('the save after starting again', saved, 10000);
  const name = await frame().evaluate(() => String.fromCharCode(...window.dosFS().readFile('/save/duke2/DUKE2/NUKEM2.-NM').subarray(0, 4)));
  if (name !== 'duke') throw new Error(`place 1 is named "${name}"`);
});

await check('cosmo: begins by controller, saves in place 1, walks, quits to the title and loads the save', async () => {
  await openFromHub(/Cosmo's Cosmic Adventure/);
  const frame = () => page.frames().find(f => f.url().includes('/cosmo/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => app.locator('#canvas').screenshot();
  const saved = () => frame().evaluate(() => window.dosFS().analyzePath('/save/cosmo/COSMO/COSMO1.SV1').exists);
  // What's on the 320x200 picture: the status bar's brown and cyan at the bottom while playing,
  // and the grey of the game's boxes in the middle (the main menu fills it, a hint or question less)
  const screen = () => frame().evaluate(() => {
    const c = document.getElementById('canvas');
    const t = document.createElement('canvas');
    t.width = c.width; t.height = c.height;
    const x = t.getContext('2d');
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const share = (x0, y0, w, h, rgb) => {
      let n = 0;
      for (let y = y0; y < y0 + h; y++) for (let i = x0; i < x0 + w; i++) {
        const p = (y * c.width + i) * 4;
        if (d[p] === rgb[0] && d[p + 1] === rgb[1] && d[p + 2] === rgb[2]) n++;
      }
      return n / (w * h);
    };
    return { brown: share(0, 160, 320, 40, [170, 85, 0]), cyan: share(0, 160, 320, 40, [85, 255, 255]), grey: share(80, 40, 160, 60, [85, 85, 85]) };
  });
  const playing = async () => { const s = await screen(); return s.brown > 0.4 && s.cyan > 0.01 && s.grey < 0.15; };
  const menu = async () => (await screen()).grey > 0.6;
  const fakePads = () => frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  const pad = async (b, wait = 1500, ms = 200) => { await frame().evaluate(([b, ms]) => padPress(b, ms), [b, ms]); await page.waitForTimeout(wait); };
  const stick = (axes, ms) => frame().evaluate(([axes, ms]) => padAxes(axes, ms), [axes, ms]);
  const [A, X, Y, SELECT, START] = [0, 2, 3, 8, 9];

  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  await fakePads();
  await until('frames', async () => (await stats()).frames > 5);
  await page.waitForTimeout(3000);
  // The bottom button: the title to the main menu, then B for Begin
  await pad(A, 2500);
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  await until('the main menu', menu, 10000);
  await pad(A, 500);
  await until('the first level', playing);
  await page.waitForTimeout(1500);
  // Select saves in place 1 (F1, S, 1, Enter: the only way without number keys)
  await pad(SELECT, 4000);
  await until('the save', saved, 10000);
  await until('the game after saving', playing, 10000);
  // The left stick walks: the picture scrolls and the game keeps drawing, until the hint globe
  // next to the start has its say
  const standing = await look();
  const beforeFrames = (await stats()).frames;
  await stick([1, 0, 0, 0], 2000);
  if ((await look()).equals(standing)) throw new Error('the left stick didn\'t move Cosmo');
  const drawn = (await stats()).frames - beforeFrames;
  if (drawn < 10) throw new Error(`the game drew only ${drawn} frames in two seconds of walking`);
  await page.screenshot({ path: shots + 'cosmo.png' });
  // the hint's text types itself out first, then any key closes it
  for (let i = 0; i < 6 && !(await playing()); i++) await pad(A, 1500);
  if (!(await playing())) throw new Error('the bottom button didn\'t close the hint');
  // Start asks about quitting; the left button says yes: the high scores, then the title
  const before = await look();
  await pad(START);
  if ((await look()).equals(before)) throw new Error('Start didn\'t ask about quitting');
  await pad(X, 3000);
  if (await playing()) throw new Error('the left button didn\'t quit');
  // Any button past the high scores and the title to the main menu; the top button loads place 1
  for (let i = 0; i < 4 && !(await menu()); i++) await pad(A, 2500);
  if (!(await menu())) throw new Error('not back at the main menu');
  await pad(Y, 2000);
  await until('the saved game', playing);
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
  // The save is still there next time
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 30000 });
  await until('the save after starting again', saved, 10000);
});

await check('hocus pocus: starts a game by controller, walks, jumps, saves with Select and keeps the save', async () => {
  await openFromHub(/Hocus Pocus/);
  const frame = () => page.frames().find(f => f.url().includes('/hocus/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => frame().evaluate(() => document.getElementById('canvas').toDataURL());
  // The name of save place 1 in HOCUS.SAV (the game's settings, saves and high scores in one file)
  const slot1 = () => frame().evaluate(() => {
    const p = '/save/hocus/HOCUS/HOCUS.SAV';
    return window.dosFS().analyzePath(p).exists ? Array.from(window.dosFS().readFile(p).slice(0x54, 0x5c)).join(',') : '';
  });
  // The share of a row near the bottom that's the status bar's pink stone: only while playing
  const bar = () => frame().evaluate(() => {
    const c = document.getElementById('canvas');
    const t = document.createElement('canvas');
    t.width = c.width; t.height = c.height;
    const x = t.getContext('2d');
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, Math.round(c.height * 0.9), c.width, 1).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 120 && d[i] - d[i + 2] > 10 && d[i + 1] > 70) n++;
    return n / (d.length / 4);
  });
  const fakePads = () => frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  const pad = async (b, wait = 1500, ms = 200) => { await frame().evaluate(([b, ms]) => padPress(b, ms), [b, ms]); await page.waitForTimeout(wait); };
  const stick = (axes, ms) => frame().evaluate(([axes, ms]) => padAxes(axes, ms), [axes, ms]);
  const [A, SELECT, START] = [0, 8, 9];

  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  await fakePads();
  await until('frames', async () => (await stats()).frames > 5);
  await page.waitForTimeout(3000);
  // The bottom button: "Press a key", the Apogee logo, the title, Begin a new game, the first
  // episode, the middle skill level, then the first hint
  for (const wait of [2500, 3000, 2500, 2500, 2500, 3000, 2000]) await pad(A, wait);
  await until('the first level (status bar)', async () => await bar() > 0.3, 10000);
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  // The left stick walks: the picture scrolls and the game keeps drawing
  const standing = await look();
  const beforeFrames = (await stats()).frames;
  await stick([1, 0, 0, 0], 2000);
  if ((await look()) === standing) throw new Error('the left stick didn\'t move Hocus');
  const drawn = (await stats()).frames - beforeFrames;
  if (drawn < 20) throw new Error(`the game drew only ${drawn} frames in two seconds of walking`);
  await page.screenshot({ path: shots + 'hocus.png' });
  // The bottom button jumps (the picture changes mid-jump)
  const ground = await look();
  await pad(A, 0, 300);
  if ((await look()) === ground) throw new Error('the bottom button didn\'t jump');
  await page.waitForTimeout(1000);
  // Select is the save places; the bottom button picks place 1 and keeps the empty name
  const empty = await slot1();
  await pad(SELECT, 1500);
  if (await bar() > 0.3) throw new Error('Select didn\'t show the save places');
  await pad(A, 1500);
  await pad(A, 2000);
  const saved = await slot1();
  if (saved === empty) throw new Error('Select, then the bottom button twice, didn\'t save');
  if (await bar() < 0.3) throw new Error('not back in the game after saving');
  // Start is the playing menu; Start again goes back
  await pad(START, 1500);
  if (await bar() > 0.3) throw new Error('Start didn\'t open the menu');
  await pad(START, 1500);
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
  // The save is still there next time
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 30000 });
  await until('the save after starting again', async () => (await slot1()) === saved, 10000);
});

await check('rise of the triad: starts a game by controller, turns, fires, quicksaves and keeps its data', async () => {
  await openFromHub(/Rise of the Triad/);
  const frame = () => page.frames().find(f => f.url().includes('/rott/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => app.locator('#canvas').screenshot();
  const exists = path => frame().evaluate(p => window.dosFS().analyzePath(p).exists, path);
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  // the sound setup the game asks for, written by the page before it starts
  if (!(await exists('/save/rott/ROTT/SOUND.ROT'))) throw new Error('SOUND.ROT wasn\'t seeded');
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  const pad = async (b, wait = 2500, ms = 150) => { await frame().evaluate(([b, ms]) => padPress(b, ms), [b, ms]); await page.waitForTimeout(wait); };
  const [A, SELECT, START] = [0, 8, 9];
  await until('frames', async () => (await stats()).frames > 5);
  await page.waitForTimeout(6000);
  // The bottom button: past the Apogee logo and the title to the menu, New
  // Game, the first player, the difficulty (one more is a shot in the game)
  for (let i = 0; i < 6; i++) await pad(A);
  await page.waitForTimeout(8000);
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  // the left stick turns: the view changes and the game keeps drawing
  const standing = await look();
  const beforeFrames = (await stats()).frames;
  await frame().evaluate(() => padAxes([-1, 0, 0, 0], 2000));
  await page.waitForTimeout(300);
  if ((await look()).equals(standing)) throw new Error('the left stick didn\'t turn');
  const drawn = (await stats()).frames - beforeFrames;
  if (drawn < 40) throw new Error(`the game drew only ${drawn} frames in two seconds of turning`);
  await page.screenshot({ path: shots + 'rott.png' });
  // Select quicksaves: the first time the save menu, whose first place and
  // default name the bottom button takes
  await pad(SELECT, 3000);
  await pad(A, 2500);
  await pad(A, 4000);
  await until('a saved game', () => exists('/save/rott/ROTT/ROTTGAM0.ROT'), 15000);
  // Start (Esc) opens the game's menu
  const playing = await look();
  await pad(START, 2000);
  if ((await look()).equals(playing)) throw new Error('Start didn\'t open the menu');
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
});

await check('blake stone: starts a mission by touch, plays and saves by controller, and keeps the save', async () => {
  await openFromHub(/Blake Stone/);
  const frame = () => page.frames().find(f => f.url().includes('/blake/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.dosStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; DOSBox log: ${(await frame().evaluate(() => window.dosLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const look = () => app.locator('#canvas').screenshot();
  const saved = () => frame().evaluate(() => window.dosFS().analyzePath('/save/blake/BSTONE/SAVEGAM0.BS1').exists);
  // The game's 320x200 picture, read back from the canvas
  const pixels = () => frame().evaluate(() => {
    const c = document.getElementById('canvas');
    const t = document.createElement('canvas');
    t.width = c.width; t.height = c.height;
    const x = t.getContext('2d');
    x.drawImage(c, 0, 0);
    return Array.from(x.getImageData(0, 0, c.width, c.height).data);
  });
  // The title: BLAKE's red at (100,39). The main menu: the LINC frame's light
  // blue at (5,100) and the blinking green bar on the chosen line at x=90
  // (lines 9 pixels apart from y=51: 0 New Mission, 8 Save Mission)
  const isTitle = async () => { const d = await pixels(); const i = (39 * 320 + 100) * 4; return d[i] > 90 && d[i + 1] < 30 && d[i + 2] < 30; };
  const menuRow = async () => {
    for (let k = 0; k < 10; k++) {
      const d = await pixels();
      const f = (100 * 320 + 5) * 4;
      if (d[f + 2] > 120 && d[f] > 60) {
        for (let y = 45; y < 170; y++) { const i = (y * 320 + 90) * 4; if (d[i] < 10 && d[i + 1] > 50 && d[i + 1] < 90 && d[i + 2] < 10) return Math.floor((y - 51) / 9); }
      }
      await page.waitForTimeout(120);
    }
    return null;
  };
  const tap = async (id, wait) => {
    const b = await app.locator(id).boundingBox();
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForTimeout(wait);
  };
  // Menu lines move one per press, but a press the page holds past ~300 ms
  // repeats, so each step checks where the bar is
  const toRow = async (row, step) => {
    let r = await menuRow();
    for (let i = 0; i < 24 && r !== row; i++) { await step(); r = await menuRow(); }
    if (r !== row) throw new Error(`couldn't reach menu line ${row} (at ${r})`);
  };

  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  if (!(await app.locator('#touch').isVisible())) throw new Error('no on-screen buttons on a touch screen');
  await until('the title', isTitle, 60000);
  // On-screen buttons only: ▼ leaves the title (once it takes keys), ▲ to
  // New Mission, OK through mission 1, the difficulty, the briefing and the
  // "find the RED access card" note
  for (let i = 0; i < 30 && await menuRow() == null; i++) await tap('#tDown', 600);
  await toRow(0, () => tap('#tUp', 900));
  for (let i = 0; i < 3; i++) await tap('#tOk', 2500);
  await tap('#tOk', 9000);
  await tap('#tOk', 1500);
  const standing = await look();
  for (let i = 0; i < 6; i++) await tap('#tLeft', 150);
  await page.waitForTimeout(500);
  if ((await look()).equals(standing)) throw new Error('the on-screen ◀ didn\'t turn');
  // Two pads like the car: the controller's raw device and the car's standard copy
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padPress = async (b, ms = 200) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      Object.assign(pads[1].buttons[b], { pressed: false, value: 0 });
    };
    window.padAxes = async (axes, ms) => {
      pads[1].axes = axes;
      await new Promise(r => setTimeout(r, ms));
      pads[1].axes = [0, 0, 0, 0];
    };
  });
  const pad = async (b, wait = 1500, ms = 200) => { await frame().evaluate(([b, ms]) => padPress(b, ms), [b, ms]); await page.waitForTimeout(wait); };
  const stick = (axes, ms) => frame().evaluate(([axes, ms]) => padAxes(axes, ms), [axes, ms]);
  const [A, START, DOWN] = [0, 9, 13];
  // The left stick turns: the view changes and the game keeps drawing
  let before = await look();
  const beforeFrames = (await stats()).frames;
  await stick([-1, 0, 0, 0], 2000);
  await page.waitForTimeout(300);
  if ((await look()).equals(before)) throw new Error('the left stick didn\'t turn');
  const drawn = (await stats()).frames - beforeFrames;
  if (drawn < 30) throw new Error(`the game drew only ${drawn} frames in two seconds of turning`);
  if (!(await app.locator('#inputBtn[data-mode="pad"]').isVisible())) throw new Error('the controller wasn\'t noticed');
  // The right stick strafes
  before = await look();
  await stick([0, 0, 1, 0], 1000);
  await page.waitForTimeout(300);
  if ((await look()).equals(before)) throw new Error('the right stick didn\'t strafe');
  await page.screenshot({ path: shots + 'blake.png' });
  // Start opens the menu; Save Mission, the first place, Enter: saved with no name
  await pad(START, 2500);
  if (await menuRow() == null) throw new Error('Start didn\'t open the menu');
  await toRow(8, () => pad(DOWN, 900, 60));
  await pad(A, 2500);
  await pad(A, 2500);
  await pad(A, 3000);
  if (!(await saved())) throw new Error('the controller didn\'t save');
  // Start again goes back to the mission. The game can miss a press, or be
  // back there by itself after saving, when the first one opens the menu.
  for (let i = 0; i < 3 && (!i || await menuRow() != null); i++) await pad(START, 2500);
  if (await menuRow() != null) throw new Error('Start didn\'t close the menu');
  await app.locator('#quitBtn').evaluate(b => (b.click(), b.click()));
  await app.locator('#start').waitFor({ timeout: 10000 });
  await app.locator('#kept').filter({ hasText: /Downloaded/ }).waitFor({ timeout: 10000 });
  // The save is still there next time
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 30000 });
  await until('the save after starting again', saved, 10000);
});

await check('supertux swaps its touch controls live', async () => {
  await openFromHub(/SuperTux/);
  const frame = () => page.frames().find(f => f.url().includes('/supertux/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.supertuxStats());
  const mode = () => app.locator('#inputBtn').getAttribute('data-mode');
  const until = async (what, fn, ms = 5000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(150)) if (await fn(await stats())) return;
    throw new Error(`no ${what}: ${JSON.stringify(await stats())}`);
  };
  try {
    await app.locator('#play').click();
    await app.locator('#player').waitFor({ timeout: 120000 });
    await until('frames', s => s.frames > 30, 60000);
    // whichever mode it started in, the game's controls match it
    const first = await mode();
    await until(`${first} controls at the start`, s => s.touch === (first === 'touch' ? 1 : 0));
    await app.locator('#inputBtn').tap();
    await until('the swap, live', s => s.touch === (first === 'touch' ? 0 : 1));
    await app.locator('#inputBtn').tap();
    await until('the swap back, live', s => s.touch === (first === 'touch' ? 1 : 0));
    if (await mode() !== 'touch') await app.locator('#inputBtn').tap();
    await until('touch controls', s => s.touch === 1);
    await page.waitForTimeout(500);
    await page.screenshot({ path: shots + 'supertux-touch.png' });
    // (a script click: after a screenshot, Chrome's touches miss the frame)
    await app.locator('#inputBtn').evaluate(b => b.click());
    await until('no touch controls', s => s.touch === 0);
    await page.waitForTimeout(500);
    await page.screenshot({ path: shots + 'supertux-pad.png' });
  } finally {
    await frame()?.evaluate(() => localStorage.removeItem('input.supertux')).catch(() => {});
  }
});

await check('supertux streams its data, starts the story by touch, saves when left and loads the save again', async () => {
  await openFromHub(/SuperTux/);
  const frame = () => page.frames().find(f => f.url().includes('/supertux/'));
  const app = appFrame();
  const SAVE = '/home/web_user/.local/share/supertux2/profile1/world1.stsg';
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(250)) if (await fn()) return;
    throw new Error(`no ${what}; game log: ${(await frame().evaluate(() => window.supertuxLog.slice(-3).join(' | '))) || 'empty'}`);
  };
  const saved = () => frame().evaluate(path => window.Module.FS.analyzePath(path).exists, SAVE);
  const stats = () => frame().evaluate(() => window.supertuxStats());
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 120000 });
  await until('frames', async () => (await stats()).frames > 30);
  // Every file the title screen reads came with the first download
  const boot = await stats();
  if (boot.waits) throw new Error(`the title screen waited for data ${boot.waits} times`);
  // A tap on Start Game (the menu's first item, in the middle of the screen)
  const box = await app.locator('#canvas').boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  // Skip the intro; the world map writes the story's save
  await until('the world map\'s save', async () => {
    if (await saved()) return true;
    await page.keyboard.down('Escape');
    await page.waitForTimeout(150);
    await page.keyboard.up('Escape');
    await page.waitForTimeout(1500);
    return false;
  }, 60000);
  await page.screenshot({ path: shots + 'supertux.png' });
  // Leaving through the hub writes the save to the game's IndexedDB (IDBFS)
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/SuperTux/);
  const kept = await frame().evaluate(path => new Promise(resolve => {
    const req = indexedDB.open('/home/web_user/.local/share/supertux2');
    req.onsuccess = () => {
      if (!req.result.objectStoreNames.contains('FILE_DATA')) { req.result.close(); return resolve(false); }
      const get = req.result.transaction('FILE_DATA').objectStore('FILE_DATA').getKey(path);
      get.onsuccess = () => { req.result.close(); resolve(get.result === path); };
    };
    req.onerror = () => resolve(false);
  }), SAVE);
  if (!kept) throw new Error('the save wasn\'t kept when the app closed');
  // The blocks came from IndexedDB this time, and the save is back
  await app.locator('#play').click();
  await app.locator('#player').waitFor({ timeout: 60000 });
  await until('the save, loaded', saved, 10000);
  const again = await stats();
  if (again.fetched) throw new Error(`downloaded ${again.fetched} blocks again`);
  await app.locator('#quitBtn').click();
  await app.locator('#start').waitFor({ timeout: 10000 });
});

await check('librequake plays with touch and a controller and resumes from its autosave', async () => {
  await openFromHub(/LibreQuake/);
  const frame = () => page.frames().find(f => f.url().includes('/quake/'));
  await appFrame().locator('#free .game').filter({ hasText: 'LibreQuake' }).click();
  // First time: downloads 25 MB, then starts in the start map
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 60000 });
  // the start map's music, played by the page from LibreQuake's track02.ogg
  await appFrame().locator('#player[data-music="2"]').waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500);
  const canvas = appFrame().locator('#canvas');
  const box = await canvas.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  // Menu opens Quake's menu, with the arrows pad; Back closes it. (Done
  // first: after a screenshot, headless Chrome's taps and clicks miss
  // their place in the app's frame.)
  const tap = async name => {
    const b = await appFrame().getByRole('button', { name, exact: true }).boundingBox();
    await touch('touchStart', [[b.x + b.width / 2, b.y + b.height / 2]]);
    await page.waitForTimeout(60);
    await touch('touchEnd', []);
  };
  await tap('Menu');
  await appFrame().locator('#player[data-mode="menu"]').waitFor({ timeout: 3000 });
  await tap('Back');
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 3000 });
  // A finger dragged across the game turns the view
  const before = await canvas.screenshot();
  await touch('touchStart', [[box.x + box.width * 0.6, box.y + box.height * 0.3]]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [[box.x + box.width * 0.6 + i * 12, box.y + box.height * 0.3]]); await page.waitForTimeout(30); }
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  const turned = await canvas.screenshot();
  if (turned.equals(before)) throw new Error('dragging didn\'t turn the view');
  // The stick walks
  const stick = await appFrame().locator('#stick').boundingBox();
  const cx = stick.x + stick.width / 2, cy = stick.y + stick.height / 2;
  await touch('touchStart', [[cx, cy]]);
  await touch('touchMove', [[cx, cy - 60]]);
  await page.waitForTimeout(800);
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  if ((await canvas.screenshot()).equals(turned)) throw new Error('the stick didn\'t walk');
  // Two pads like the car: the controller's raw device and the car's
  // standard-mapping copy. Start opens the menu, the bottom button closes
  // it, and D-pad up walks; the on-screen controls hide.
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padHold = async (b, ms = 150) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      for (const p of pads) for (const x of p.buttons) Object.assign(x, { pressed: false, value: 0 });
      await new Promise(r => setTimeout(r, 300));
    };
  });
  await frame().evaluate(() => padHold(9));
  await appFrame().locator('#player[data-mode="menu"]').waitFor({ timeout: 3000 });
  await frame().evaluate(() => padHold(0));
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 3000 });
  const still = await canvas.screenshot();
  await frame().evaluate(() => padHold(12, 1000));
  if ((await canvas.screenshot()).equals(still)) throw new Error('the D-pad didn\'t walk');
  if (await appFrame().locator('#stick').isVisible()) throw new Error('on-screen controls still showing with a controller');
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 30)) throw new Error(`running at ${fps} fps`);
  console.log(`     ${fps} fps`);
  await page.screenshot({ path: shots + 'quake.png' });
  // Closing the app from the hub saves the game as "auto", and Continue
  // loads it
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/LibreQuake/);
  const saves = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('quake');
    q.onsuccess = () => { const g = q.result.transaction('saves').objectStore('saves').get('librequake'); g.onsuccess = () => r((g.result?.files || []).map(f => f.name)); };
    q.onerror = () => r([]);
  }));
  if (!saves.includes('auto.sav')) throw new Error(`no autosave: ${saves.join(', ')}`);
  await appFrame().getByRole('button', { name: 'Continue LibreQuake' }).click();
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 30000 });
  await appFrame().getByRole('button', { name: 'Games' }).click();
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 10000 });
});

await check('librequake takes quake files from a phone', async () => {
  await openFromHub(/LibreQuake/);
  // A made-up pak with the files the first pak of Quake has, and a file
  // that isn't Quake's
  const pak = (names) => {
    const dir = Buffer.alloc(64 * names.length);
    names.forEach((n, i) => { dir.write(n, i * 64); dir.writeInt32LE(12, i * 64 + 56); dir.writeInt32LE(0, i * 64 + 60); });
    const head = Buffer.alloc(12);
    head.write('PACK');
    head.writeInt32LE(12, 4);
    head.writeInt32LE(dir.length, 8);
    return Buffer.concat([head, dir]);
  };
  writeFileSync(shots + 'PAK0.PAK', pak(['gfx/palette.lmp', 'progs.dat', 'maps/e1m1.bsp']));
  writeFileSync(shots + 'notes.pak', 'not a pak');
  await appFrame().getByRole('button', { name: 'Get files from phone' }).click();
  await appFrame().getByRole('button', { name: 'I own my games' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=quake')) throw new Error(`phone link doesn't ask for Quake files: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles([shots + 'PAK0.PAK', shots + 'notes.pak']);
  await phone.locator('#files li.ok').waitFor({ timeout: 20000 });
  await phone.locator('#files li.bad').filter({ hasText: 'Not a Quake file' }).waitFor({ timeout: 5000 });
  await phone.close();
  await appFrame().locator('#received li:not(.bad):not(.busy)').filter({ hasText: 'episode 1' }).waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().locator('#mine .game').filter({ hasText: 'Quake (shareware)' }).waitFor({ timeout: 5000 });
  await appFrame().getByRole('button', { name: 'Remove Quake (shareware)' }).click();
  await appFrame().getByRole('button', { name: 'Remove Quake (shareware)' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });
});

await check('duke nukem 3d plays the shareware with touch and a controller and continues', async () => {
  await openFromHub(/Duke Nukem 3D/);
  const frame = () => page.frames().find(f => f.url().includes('/duke3d/'));
  const player = appFrame().locator('#player');
  const mode = () => player.getAttribute('data-mode');
  await appFrame().locator('#free .game').click();
  // First time: downloads the shareware zip (6 MB) and unpacks it, then
  // the 3D Realms logo
  await appFrame().locator('#player[data-mode="title"]').waitFor({ timeout: 60000 });
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const tapAt = async (x, y) => { await touch('touchStart', [[x, y]]); await page.waitForTimeout(80); await touch('touchEnd', []); };
  const tap = async name => {
    const b = await appFrame().getByRole('button', { name, exact: true }).boundingBox();
    await tapAt(b.x + b.width / 2, b.y + b.height / 2);
  };
  const box = await appFrame().locator('#canvas').boundingBox();
  // What the game shows, from its canvas (screenshots would make later
  // taps miss in headless Chrome)
  const picture = () => frame().evaluate(() => {
    const c = document.getElementById('canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 8) h = (h * 31 + d[i]) | 0;
    return h;
  });
  // Taps on the game skip the logos to the main menu; OK three times
  // picks New Game, the episode and the skill
  for (let i = 0; i < 8 && await mode() !== 'menu'; i++) { await tapAt(box.x + box.width / 2, box.y + box.height / 2); await page.waitForTimeout(1500); }
  if (await mode() !== 'menu') throw new Error('taps didn\'t reach the menu');
  for (let i = 0; i < 3; i++) { await tap('OK'); await page.waitForTimeout(1200); }
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 20000 });
  await page.waitForTimeout(2500);
  // Menu opens the game's menu, with the arrows pad; Back closes it
  await tap('Menu');
  await appFrame().locator('#player[data-mode="menu"]').waitFor({ timeout: 3000 });
  await tap('Back');
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 3000 });
  await page.waitForTimeout(500);
  // A finger dragged across the game turns the view
  const before = await picture();
  await touch('touchStart', [[box.x + box.width * 0.5, box.y + box.height * 0.3]]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [[box.x + box.width * 0.5 + i * 12, box.y + box.height * 0.3]]); await page.waitForTimeout(30); }
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  const turned = await picture();
  if (turned === before) throw new Error('dragging didn\'t turn the view');
  // The stick walks
  const stick = await appFrame().locator('#stick').boundingBox();
  const cx = stick.x + stick.width / 2, cy = stick.y + stick.height / 2;
  await touch('touchStart', [[cx, cy]]);
  await touch('touchMove', [[cx, cy - 60]]);
  await page.waitForTimeout(800);
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  if (await picture() === turned) throw new Error('the stick didn\'t walk');
  // Two pads like the car: the controller's raw device and the car's
  // standard-mapping copy. Start opens the menu, the bottom button closes
  // it, and D-pad up walks; the on-screen controls hide.
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
    navigator.getGamepads = () => pads;
    window.padHold = async (b, ms = 150) => {
      Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
      await new Promise(r => setTimeout(r, ms));
      for (const p of pads) for (const x of p.buttons) Object.assign(x, { pressed: false, value: 0 });
      await new Promise(r => setTimeout(r, 300));
    };
  });
  await frame().evaluate(() => padHold(9));
  await appFrame().locator('#player[data-mode="menu"]').waitFor({ timeout: 3000 });
  await frame().evaluate(() => padHold(0));
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 3000 });
  await page.waitForTimeout(300);
  const still = await picture();
  await frame().evaluate(() => padHold(12, 1000));
  if (await picture() === still) throw new Error('the D-pad didn\'t walk');
  if (await appFrame().locator('#stick').isVisible()) throw new Error('on-screen controls still showing with a controller');
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 30)) throw new Error(`running at ${fps} fps`);
  console.log(`     ${fps} fps`);
  await page.screenshot({ path: shots + 'duke3d.png' });
  // Closing the app from the hub saves the game as "Continue", and
  // Continue loads it
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Duke Nukem 3D/);
  const saves = await frame().evaluate(() => new Promise(r => {
    const q = indexedDB.open('duke3d');
    q.onsuccess = () => { const g = q.result.transaction('saves').objectStore('saves').get('shareware'); g.onsuccess = () => r((g.result?.files || []).map(f => f.name)); };
    q.onerror = () => r([]);
  }));
  if (!saves.includes('continue.esv')) throw new Error(`no Continue save: ${saves.join(', ')}`);
  await appFrame().getByRole('button', { name: 'Continue Episode One' }).click();
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 30000 });
  // (a click here would land on the on-screen controls: since the
  // screenshot, headless Chrome puts clicks in the wrong place)
  await frame().evaluate(() => document.getElementById('quitBtn').click());
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 10000 });
});

await check('duke nukem 3d takes the full game from a phone', async () => {
  await openFromHub(/Duke Nukem 3D/);
  // Made-up GRPs: the full game's (with a second episode), the
  // shareware's, one that ends before its last file does, and a file that
  // isn't one
  const grp = names => {
    const head = Buffer.alloc(16 + 16 * names.length);
    head.write('KenSilverman');
    head.writeUInt32LE(names.length, 12);
    names.forEach((n, i) => { head.write(n, 16 + i * 16); head.writeUInt32LE(0, 16 + i * 16 + 12); });
    return head;
  };
  writeFileSync(shots + 'DUKE3D.GRP', grp(['GAME.CON', 'E1L1.MAP', 'E2L1.MAP']));
  writeFileSync(shots + 'SHARE.GRP', grp(['GAME.CON', 'E1L1.MAP']));
  const cut = grp(['GAME.CON', 'E1L1.MAP', 'E2L1.MAP']);
  cut.writeUInt32LE(100, 16 + 12);
  writeFileSync(shots + 'CUT.GRP', cut);
  writeFileSync(shots + 'notes.grp', 'not a grp');
  await appFrame().getByRole('button', { name: 'Get files from phone' }).click();
  await appFrame().getByRole('button', { name: 'I own my games' }).click();
  await appFrame().locator('#transferStatus').filter({ hasText: 'Waiting' }).waitFor({ timeout: 10000 });
  const link = await appFrame().locator('#qr a').getAttribute('href');
  if (!link.includes('?app=duke3d')) throw new Error(`phone link doesn't ask for Duke Nukem 3D files: ${link}`);
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(link);
  const [pick] = await Promise.all([phone.waitForEvent('filechooser'), phone.getByRole('button', { name: 'Choose games' }).click()]);
  await pick.setFiles(['DUKE3D.GRP', 'SHARE.GRP', 'CUT.GRP', 'notes.grp'].map(f => shots + f));
  await phone.locator('#files li.ok').waitFor({ timeout: 20000 });
  await phone.locator('#files li.bad').nth(2).waitFor({ timeout: 5000 });
  if (await phone.locator('#files li.ok').count() !== 1) throw new Error('the shareware GRP, the cut one or the non-GRP was sent');
  await phone.close();
  await appFrame().locator('#received li:not(.bad):not(.busy)').filter({ hasText: 'Duke Nukem 3D' }).waitFor({ timeout: 20000 });
  await appFrame().getByRole('button', { name: 'Done' }).click();
  await appFrame().locator('#mine .game').filter({ hasText: 'Duke Nukem 3D: New game' }).waitFor({ timeout: 5000 });
  await appFrame().getByRole('button', { name: 'Remove Duke Nukem 3D' }).click();
  await appFrame().getByRole('button', { name: 'Remove Duke Nukem 3D' }).click();
  await appFrame().locator('#mine .game').waitFor({ state: 'detached', timeout: 5000 });
});

await check('openttd plays with touch, saves when left and continues', async () => {
  await openFromHub(/OpenTTD/);
  const frame = () => page.frames().find(f => f.url().includes('/openttd/'));
  await appFrame().locator('#free .game').click();
  // First time: downloads the base sets (15 MB), then the title screen
  await appFrame().locator('#player[data-mode="menu"]').waitFor({ timeout: 90000 });
  // the title music, OpenMSX's MIDI played by the page's synthesizer
  await appFrame().locator('#player[data-music]').waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500);
  const box = await appFrame().locator('#canvas').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const tap = async (x, y) => {
    await touch('touchStart', [[x, y]]);
    await page.waitForTimeout(60);
    await touch('touchEnd', []);
    await page.waitForTimeout(600);
  };
  // Taps reach the game's own menus: New Game, then Generate (at 150%
  // interface size on a touch screen, in the middle of the 773x541 game)
  await tap(box.x + box.width / 2, box.y + 90);
  await tap(box.x + box.width / 2, box.y + 444);
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 60000 });
  await page.waitForTimeout(1000);
  const view = () => frame().evaluate(() => [0, 1, 2].map(i => ottd._web_view(i)));
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const move = async (from, by, steps = 10) => {
    await touch('touchStart', from);
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', from.map(([x, y], n) => [x + by[n][0] * i / steps, y + by[n][1] * i / steps]));
      await page.waitForTimeout(30);
    }
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
  };
  // One finger drags the map
  const v0 = await view();
  await move([[cx, cy]], [[-150, -80]]);
  const v1 = await view();
  if (v1[0] === v0[0] && v1[1] === v0[1]) throw new Error('dragging didn\'t move the map');
  // Pinching out zooms in
  await move([[cx - 30, cy], [cx + 30, cy]], [[-60, 0], [60, 0]]);
  const v2 = await view();
  if (!(v2[2] < v1[2])) throw new Error(`pinching didn't zoom in: zoom ${v1[2]} to ${v2[2]}`);
  // Two fingers move the map too
  await move([[cx - 40, cy], [cx + 40, cy]], [[100, 60], [100, 60]]);
  const v3 = await view();
  if (v3[0] === v2[0] && v3[1] === v2[1]) throw new Error('a two-finger drag didn\'t move the map');
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  if (!(fps >= 30)) throw new Error(`running at ${fps} fps`);
  console.log(`     ${fps} fps`);
  await page.screenshot({ path: shots + 'openttd.png' });
  // Closing the app from the hub saves the game as autosave/exit.sav, and
  // Continue loads it, the view where it was
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/OpenTTD/);
  await appFrame().getByRole('button', { name: 'Continue' }).click();
  await appFrame().locator('#player[data-mode="game"]').waitFor({ timeout: 60000 });
  const v4 = await view();
  if (v4.join() !== v3.join()) throw new Error(`continued at ${v4.join()}, left at ${v3.join()}`);
  await appFrame().getByRole('button', { name: 'Quit' }).click();
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 15000 });
});

// The game's files aren't free: this needs the Heroes II demo (HEROES2.AGG
// and BROKENA.MP2 from h2demo.zip) in roms/h2demo/, which git leaves out
await check('fheroes2 plays the player\'s Heroes II files by touch and keeps its saves', async () => {
  const demo = new URL('../roms/h2demo/', import.meta.url);
  try { statSync(new URL('HEROES2.AGG', demo)); } catch { throw new Error('SKIP: no Heroes II demo files in roms/h2demo/'); }
  await openFromHub(/fheroes2/);
  await appFrame().locator('#playBtn[disabled]').waitFor({ timeout: 15000 });
  // The game itself is played on its own page: the test browser emulates
  // the car's 1.53 pixel ratio for the hub only (its cross-origin frame
  // reports 1), and SDL misses taps in that mix. With a real 1.53 ratio
  // (Chrome's --force-device-scale-factor), taps work in the frame too.
  const game = await browser.newPage({ viewport: { width: 773, height: 601 }, deviceScaleFactor: SCALE, hasTouch: true });
  game.on('pageerror', e => errors.push(`fheroes2 page: ${e.message}`));
  try {
    await game.goto(`${appsBase}/fheroes2/`);
    await game.locator('#playBtn').waitFor({ timeout: 15000 });
    if (!await game.locator('#playBtn').isDisabled()) throw new Error('Play is on before any game files');
    const picker = game.waitForEvent('filechooser');
    await game.getByRole('button', { name: 'Add game files' }).click();
    const terms = game.getByRole('button', { name: 'I own my games' });
    if (await terms.isVisible()) await terms.click();
    await (await picker).setFiles([
      { name: 'HEROES2.AGG', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('HEROES2.AGG', demo)) },
      { name: 'BROKENA.MP2', mimeType: 'application/octet-stream', buffer: readFileSync(new URL('BROKENA.MP2', demo)) },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a game file') },
    ]);
    await game.locator('#playBtn:not([disabled])').waitFor({ timeout: 30000 });
    const tiles = (await game.locator('#files .file small').allTextContents()).join(' | ');
    if (!/^The Succession Wars · 41 MB \| Optional: The Price of Loyalty \| 1 map/.test(tiles)) throw new Error(`files read ${tiles}`);
    await game.locator('#playBtn').click();
    await game.locator('#player').waitFor({ state: 'visible', timeout: 60000 });
    await game.waitForTimeout(4000);
    // The game's 640x480 picture, scaled into the canvas
    const box = await game.locator('#canvas').boundingBox();
    const s = Math.min(box.width / 640, box.height / 480);
    const tap = async (x, y, wait = 1500) => {
      await game.touchscreen.tap(box.x + (box.width - 640 * s) / 2 + x * s, box.y + (box.height - 480 * s) / 2 + y * s);
      await game.waitForTimeout(wait);
    };
    const shot = () => game.locator('#canvas').screenshot();
    const first = await shot();
    // First start: language, the touch greeting and resolution (OKAY on
    // each), then New Game, the demo's warning, Standard Game and OKAY on its
    // one map
    await tap(215, 409);
    if ((await shot()).equals(first)) throw new Error('a tap did nothing on the language list');
    await tap(319, 426);
    await tap(215, 372, 2500);
    await tap(520, 229);
    await tap(319, 341, 1000);
    await tap(525, 73, 2500);
    await tap(194, 418, 6000);
    await game.screenshot({ path: shots + 'fheroes2.png' });
    // A new game saves itself at the start of its first turn; Quit copies it to IndexedDB
    await game.getByRole('button', { name: 'Quit' }).click();
    await game.locator('#library').waitFor({ state: 'visible', timeout: 15000 });
    const saves = await game.evaluate(() => new Promise(r => {
      const q = indexedDB.open('/fheroes2');
      q.onsuccess = () => {
        if (!q.result.objectStoreNames.contains('FILE_DATA')) return r([]);
        const g = q.result.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys();
        g.onsuccess = () => r(g.result.filter(k => k.includes('/files/save/')));
      };
      q.onerror = () => r([]);
    }));
    if (!saves.some(k => /autosave/i.test(k))) throw new Error(`no autosave kept (${saves.join(', ') || 'no saves'})`);
    console.log(`     saves: ${saves.map(k => k.replace(/^.*\//, '')).join(', ')}`);
  } finally {
    await game.close();
  }
});

await check('openarena plays a bot match with touch and a controller, and keeps the game', async () => {
  // The Quake III renderer crashes SwiftShader's graphics process, so this
  // check has its own browser on the real GPU (ANGLE on OpenGL by default)
  const gpu = await chromium.launch({
    executablePath: process.env.CHROME || '/usr/bin/google-chrome',
    args: ['--enable-gpu', `--use-angle=${process.env.OA_ANGLE || 'gl'}`, '--ignore-gpu-blocklist'],
  });
  try {
    const p = await gpu.newPage({ viewport: { width: 773, height: 601 }, deviceScaleFactor: SCALE, hasTouch: true });
    await p.addInitScript(asMember, new URL(appsBase).host);
    p.on('pageerror', e => errors.push(`openarena pageerror: ${e.message}`));
    p.on('console', m => { if (m.type() === 'error') errors.push(`openarena console: ${m.text()}`); });
    const app = () => p.frameLocator('#frame');
    const frame = () => p.frames().find(f => f.url().includes('/openarena/'));
    const open = async () => {
      await p.goto(base + '/app/openarena');
      await p.waitForSelector('#loading', { state: 'hidden' });
    };
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const tapAt = async (x, y) => { await touch('touchStart', [[x, y]]); await p.waitForTimeout(120); await touch('touchEnd', []); };
    const tap = async name => { const b = await app().getByRole('button', { name, exact: true }).boundingBox(); await tapAt(b.x + b.width / 2, b.y + b.height / 2); };
    // A place in the game's menus (640x480, centred and scaled to the
    // height) on the page
    const menuAt = async (x, y) => {
      const b = await app().locator('#canvas').boundingBox();
      const s = b.height / 480;
      await tapAt(b.x + b.width / 2 + (x - 320) * s, b.y + y * s);
    };
    await open();
    await app().locator('.arena').filter({ hasText: 'Think Twice Or Die' }).click();
    // First time: downloads the game (54 MB) and the arena, then the match
    // starts with the bots
    await app().locator('#player[data-mode="game"]').waitFor({ timeout: 120000 });
    // The match's players, from the game's console (status lists them)
    const players = async () => {
      await frame().evaluate(() => document.getElementById('canvas').focus());
      await p.keyboard.press('Shift+Escape');
      await p.keyboard.type('/status');
      await p.keyboard.press('Enter');
      await p.keyboard.press('Shift+Escape');
      await p.waitForTimeout(300);
      const log = await frame().evaluate(() => openarenaLog.slice());
      const at = log.lastIndexOf(']/status');
      return log.slice(at).filter(l => /^\s*\d+\s+-?\d+\s+\d+\s+\S+\s+\S*(bot|loopback)\s/.test(l)).length;
    };
    // Menu opens the game's menu; tapping RESUME GAME closes it (taps first:
    // after a screenshot, headless Chrome's taps miss their place)
    await tap('Menu');
    await app().locator('#player[data-mode="menu"]').waitFor({ timeout: 3000 });
    await p.waitForTimeout(300);
    await menuAt(320, 323);
    await app().locator('#player[data-mode="game"]').waitFor({ timeout: 3000 });
    // and LEAVE ARENA goes back to the arenas, keeping the settings
    await tap('Menu');
    await app().locator('#player[data-mode="menu"]').waitFor({ timeout: 3000 });
    await p.waitForTimeout(300);
    await menuAt(320, 350);
    await app().locator('#library').waitFor({ state: 'visible', timeout: 10000 });
    const config = await frame().evaluate(() => new Promise(r => {
      const q = indexedDB.open('openarena');
      q.onsuccess = () => { const g = q.result.transaction('config').objectStore('config').get('q3config'); g.onsuccess = () => r(g.result ? new TextDecoder().decode(g.result.data) : ''); };
      q.onerror = () => r('');
    }));
    if (!/seta name "Player"/.test(config)) throw new Error('the settings weren\'t kept');
    // Play again: from IndexedDB this time, no download
    let downloads = 0;
    p.on('request', r => { if (/\/openarena\/data\/.*\.pk3$/.test(r.url())) downloads++; });
    await app().getByRole('button', { name: 'Play Think Twice Or Die' }).click();
    await app().locator('#player[data-mode="game"]').waitFor({ timeout: 60000 });
    if (downloads) throw new Error(`downloaded ${downloads} pk3s again`);
    const joined = await players();
    if (joined < 4) throw new Error(`${joined} players in the match, expected the player and 3 bots`);
    // A finger dragged across the game turns the view, and the stick walks
    // (once the player is back, if a bot got them first)
    const canvas = app().locator('#canvas');
    const box = await canvas.boundingBox();
    const alive = async () => {
      for (let i = 0; i < 10 && await app().locator('#player.dead').count(); i++) {
        const f = await app().locator('[data-b="fire"]').boundingBox();
        await tapAt(f.x + f.width / 2, f.y + f.height / 2);
        await p.waitForTimeout(500);
      }
    };
    await alive();
    const sky = () => p.screenshot({ clip: { x: box.x + box.width * 0.2, y: box.y + 10, width: box.width * 0.6, height: box.height * 0.45 } });
    const before = await sky();
    await touch('touchStart', [[box.x + box.width * 0.6, box.y + box.height * 0.3]]);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', [[box.x + box.width * 0.6 + i * 12, box.y + box.height * 0.3]]); await p.waitForTimeout(30); }
    await touch('touchEnd', []);
    await p.waitForTimeout(300);
    const turned = await sky();
    if (turned.equals(before)) throw new Error('dragging didn\'t turn the view');
    const stick = await app().locator('#stick').boundingBox();
    const cx = stick.x + stick.width / 2, cy = stick.y + stick.height / 2;
    await touch('touchStart', [[cx, cy]]);
    await touch('touchMove', [[cx, cy - 60]]);
    await p.waitForTimeout(800);
    await touch('touchEnd', []);
    await p.waitForTimeout(300);
    if ((await sky()).equals(turned)) throw new Error('the stick didn\'t walk');
    // Two pads like the car's. Start opens the menu, the bottom button
    // closes it, and the right stick turns; the on-screen controls hide.
    await frame().evaluate(() => {
      const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
      const pads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
      navigator.getGamepads = () => pads;
      window.padHold = async (b, ms = 150) => {
        Object.assign(pads[1].buttons[b], { pressed: true, value: 1 });
        await new Promise(r => setTimeout(r, ms));
        for (const x of pads[1].buttons) Object.assign(x, { pressed: false, value: 0 });
        await new Promise(r => setTimeout(r, 300));
      };
      window.padTurn = async ms => {
        pads[1].axes[2] = 1;
        await new Promise(r => setTimeout(r, ms));
        pads[1].axes[2] = 0;
        await new Promise(r => setTimeout(r, 300));
      };
    });
    await frame().evaluate(() => padHold(9));
    await app().locator('#player[data-mode="menu"]').waitFor({ timeout: 3000 });
    await frame().evaluate(() => padHold(0));
    await app().locator('#player[data-mode="game"]').waitFor({ timeout: 3000 });
    const still = await sky();
    await frame().evaluate(() => padTurn(800));
    if ((await sky()).equals(still)) throw new Error('the right stick didn\'t turn');
    if (await app().locator('#stick').isVisible()) throw new Error('on-screen controls still showing with a controller');
    const fps = parseInt(await app().locator('#fps').textContent());
    if (!(fps >= 30)) throw new Error(`running at ${fps} fps`);
    console.log(`     ${fps} fps`);
    await p.screenshot({ path: shots + 'openarena.png' });
    // Arenas leaves the match (clicked from the page: after the screenshot,
    // real clicks miss)
    await frame().evaluate(() => document.getElementById('quitBtn').click());
    await app().locator('#library').waitFor({ state: 'visible', timeout: 10000 });
  } finally {
    await gpu.close();
  }
});

await check('block builder makes a world, digs with touch, saves when left and reopens it', async () => {
  await openFromHub(/Block Builder/);
  const frame = () => page.frames().find(f => f.url().includes('/blocks/'));
  // The world as the game keeps it in its IndexedDB: SHA-256 of the file
  const stored = () => frame().evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('/classicube', 21);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const get = req.result.transaction('FILE_DATA').objectStore('FILE_DATA').get('/classicube/maps/World 1.cw');
      get.onsuccess = async () => {
        req.result.close();
        const data = get.result?.contents;
        resolve(data ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('') : null);
      };
    };
  }));
  await appFrame().locator('#landSeg').getByRole('button', { name: 'Flat' }).click();
  await appFrame().getByRole('button', { name: 'Make world' }).click();
  await appFrame().locator('#loading').waitFor({ state: 'hidden', timeout: 60000 });
  await appFrame().locator('#saved').filter({ hasText: 'Saved' }).waitFor({ timeout: 10000 });
  const first = await stored();
  if (!first) throw new Error('the new world wasn\'t saved');
  // Look down, then hold a finger on the ground to break the block there
  const box = await appFrame().locator('#canvas').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  for (let n = 0; n < 3; n++) {
    await touch('touchStart', [[cx, cy - 120]]);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', [[cx, cy - 120 + 24 * i]]); await page.waitForTimeout(16); }
    await touch('touchEnd', []);
  }
  await touch('touchStart', [[cx, cy]]);
  await page.waitForTimeout(1200);
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  await page.screenshot({ path: shots + 'blocks.png' });
  // Closing the app from the hub saves the world, and it opens again
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Block Builder/);
  const left = await stored();
  if (left === first) throw new Error('the dug world wasn\'t saved when the app closed');
  await appFrame().getByRole('button', { name: 'Play World 1' }).click();
  await appFrame().locator('#loading').waitFor({ state: 'hidden', timeout: 60000 });
  await appFrame().getByRole('button', { name: 'Worlds' }).click();
  await appFrame().locator('#library').waitFor({ state: 'visible', timeout: 15000 });
  await appFrame().locator('.world').filter({ hasText: 'World 1' }).waitFor({ timeout: 5000 });
});

await check('block builder picks with A and goes back with B in its menus, wherever a controller has them', async () => {
  await openFromHub(/Block Builder/);
  const frame = () => page.frames().find(f => f.url().includes('/blocks/'));
  // The car's two listings of an 8BitDo Zero 2 (A on the right) or an Xbox controller
  await frame().evaluate(() => {
    const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
    window.plug = id => { window.fakePads = [pad(id, '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)]; };
    navigator.getGamepads = () => window.fakePads || [];
  });
  // the world of the check above, or a new one
  await appFrame().locator('#landSeg').getByRole('button', { name: 'Flat' }).click();
  await appFrame().getByRole('button', { name: /^(Play World 1|Make world)/ }).first().click();
  await appFrame().locator('#loading').waitFor({ state: 'hidden', timeout: 60000 });
  await page.waitForTimeout(1500);
  // The menus have a gray button at the bottom, where the game shows the brown ground
  const inMenu = async () => {
    const box = await appFrame().locator('#canvas').boundingBox();
    const png = await page.screenshot({ clip: { x: box.x + box.width / 2 - 140, y: box.y + box.height * 0.91, width: 30, height: 8 } });
    return page.evaluate(async png => {
      const image = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
      const c = new OffscreenCanvas(image.width, image.height).getContext('2d');
      c.drawImage(image, 0, 0);
      const { data } = c.getImageData(0, 0, image.width, image.height), sum = [0, 0, 0];
      for (let i = 0; i < data.length; i++) if (i % 4 < 3) sum[i % 4] += data[i] * 4 / data.length;
      return Math.max(...sum) - Math.min(...sum) < 8;
    }, [...png]);
  };
  const press = async b => {
    const hold = on => frame().evaluate(([b, on]) => { Object.assign(window.fakePads[1].buttons[b], { pressed: on, value: +on }); }, [b, on]);
    await hold(true);
    await page.waitForTimeout(250);
    await hold(false);
    await page.waitForTimeout(500);
  };
  for (const [id, a, b] of [['8BitDo Zero 2 gamepad (Vendor: 2dc8 Product: 3230)', 1, 0], ['Microsoft Controller (Vendor: 045e Product: 0b12)', 0, 1]]) {
    await frame().evaluate(id => window.plug(id), id);
    await page.waitForTimeout(300);
    if (await inMenu()) throw new Error('the check takes the game for a menu');
    await press(9);
    if (!await inMenu()) throw new Error(`${id}: Start opened no menu`);
    // the D-pad lights the next item, A opens it, and B goes back to the game
    await press(13);
    const before = await appFrame().locator('#canvas').screenshot();
    await press(a);
    if (before.equals(await appFrame().locator('#canvas').screenshot())) throw new Error(`${id}: A picked nothing`);
    if (!await inMenu()) throw new Error(`${id}: A went back`);
    await press(b);
    if (await inMenu()) throw new Error(`${id}: B didn't go back`);
  }
  await page.screenshot({ path: shots + 'blocks-pad.png' });
});

await check('craft 4k breaks and places with touch, saves when left and keeps the world', async () => {
  await openFromHub(/Craft 4K/);
  const frame = () => page.frames().find(f => f.url().includes('/craft4k/'));
  const stored = () => frame().evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('craft4k', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('world');
    req.onsuccess = () => {
      const get = req.result.transaction('world').objectStore('world').get('world');
      get.onsuccess = () => { req.result.close(); resolve(get.result ? { seed: get.result.seed.join(), edits: [...get.result.edits], player: get.result.player } : null); };
    };
  }));
  // The help shows over the game the first time
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  const help = appFrame().getByRole('button', { name: 'Play' });
  if (await help.isVisible()) await help.click();
  // Look down at the ground, break the block there and put bricks in its place
  const box = await appFrame().locator('#canvas').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const tapOn = async name => {
    const b = await appFrame().getByRole('button', { name, exact: true }).boundingBox();
    await touch('touchStart', [[b.x + b.width / 2, b.y + b.height / 2]]);
    await page.waitForTimeout(120);
    await touch('touchEnd', []);
    await page.waitForTimeout(300);
  };
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await touch('touchStart', [[cx, cy - 150]]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [[cx, cy - 150 + 30 * i]]); await page.waitForTimeout(16); }
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  // (no screenshots before the taps: taking one stops the touches that follow)
  await tapOn('Break');
  await tapOn('Bricks');
  await tapOn('Place');
  if (await appFrame().getByRole('button', { name: 'Bricks' }).getAttribute('aria-pressed') !== 'true') throw new Error('tapping Bricks didn\'t pick it');
  const fps = parseInt(await appFrame().locator('#fps').textContent());
  await page.screenshot({ path: shots + 'craft4k.png' });
  // Closing the app from the hub saves the world (the bricks, where the
  // broken block was), and the hub unloads it once it has
  const close = async () => {
    await page.click('#home');
    await page.waitForSelector('#runner', { state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('#frame').src.includes('/craft4k/'), null, { timeout: 5000 });
  };
  await close();
  await openFromHub(/Craft 4K/);
  const kept = await stored();
  if (!kept) throw new Error('the world wasn\'t saved when the app closed');
  if (!kept.edits.some(e => (e & 0xff) === 5)) throw new Error(`no bricks among the ${kept.edits.length} saved changes`);
  // and opening it again keeps the same world
  await appFrame().locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 15000 });
  await close();
  await openFromHub(/Craft 4K/);
  const again = await stored();
  if (again.seed !== kept.seed || again.edits.length < kept.edits.length) throw new Error('reopening changed the world');
  console.log(`     ${fps} fps, ${kept.edits.length} changes saved`);
});

// A pad like the car lists it: the raw device, and the standard-mapped copy
const carPads = () => {
  const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
  window.fakePads = [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)];
  window.hold = (b, on) => { for (const p of window.fakePads) Object.assign(p.buttons[b], { pressed: on, value: on ? 1 : 0 }); };
  window.press = async b => { window.hold(b, true); await new Promise(r => setTimeout(r, 220)); window.hold(b, false); await new Promise(r => setTimeout(r, 150)); };
};

await check('rogue rogue plays by controller, reads one pad as one player and keeps its high score', async () => {
  await openFromHub(/Rogue Rogue/);
  const frame = () => page.frames().find(f => f.url().includes('/roguerogue/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.roguerogueStats());
  const until = async (what, fn, ms = 20000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn(await stats())) return;
    throw new Error(`no ${what}: ${JSON.stringify(await stats())}`);
  };
  await frame().evaluate(carPads);
  await app.locator('#play').first().tap();
  await until('title', s => s.running && s.credits > 0);
  if ((await stats()).pads !== 1) throw new Error('one controller must read as one player');
  await frame().evaluate(() => window.press(9));
  await until('join', s => s.inGame === 1);
  await page.waitForTimeout(500);
  await frame().evaluate(() => window.press(0));
  await until('first stage', s => s.scene === 'play');
  await until('controller mode', s => s.mode === 'pad');
  const before = (await stats()).frames;
  await page.waitForTimeout(1000);
  if ((await stats()).frames <= before) throw new Error('the game stopped drawing');
  await frame().evaluate(() => { const { game, C } = window.roguerogueGame(); C.setHighScore(game, 0, 123456); C.saveHighScore(game, 0); });
  await frame().evaluate(() => location.reload());
  await page.waitForTimeout(1500);
  await appFrame().locator('#play').first().tap();
  await until('saved high score', s => s.running && s.hiscore === 123456);
});

await check('critical mass starts by touch and plays by controller', async () => {
  await openFromHub(/Critical Mass/);
  const frame = () => page.frames().find(f => f.url().includes('/critter/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.critterStats());
  const until = async (what, fn, ms = 60000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn(await stats())) return;
    throw new Error(`no ${what}: ${JSON.stringify(await stats())}`);
  };
  await app.locator('#play').first().tap();
  await until('engine', s => s?.ready);
  await page.waitForTimeout(1200);
  const box = await app.locator('#canvas').boundingBox();
  await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * (1 - 462 / 750));
  await until('new game by touch', s => s.context === 2);
  await frame().evaluate(carPads);
  const x = () => frame().evaluate(() => window.critterGame()._web_hero_x());
  const from = await x();
  await frame().evaluate(() => { window.fakePads[1].axes[0] = 1; window.fakePads[1].buttons[15].pressed = true; window.fakePads[1].buttons[15].value = 1; });
  await page.waitForTimeout(800);
  await frame().evaluate(() => { window.fakePads[1].axes[0] = 0; window.fakePads[1].buttons[15].pressed = false; window.fakePads[1].buttons[15].value = 0; });
  if (await x() === from) throw new Error('the controller did not move the ship');
  await frame().evaluate(() => window.press(9));
  await until('menu from Start', s => s.context === 1);
});

await check('rocks and diamonds starts a level by controller, moves and ships no classic level sets', async () => {
  await openFromHub(/Rocks'n'Diamonds/);
  const frame = () => page.frames().find(f => f.url().includes('/rocks/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.rocksStats());
  const until = async (what, fn, ms = 60000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn(await stats())) return await stats();
    throw new Error(`no ${what}: ${JSON.stringify(await stats())}`);
  };
  await frame().evaluate(carPads);
  await app.locator('#play').first().tap();
  await until('menu', s => s?.state === 1);
  await page.waitForTimeout(1500);
  await frame().evaluate(() => window.press(0));
  const a = await until('level', s => s.state === 2);
  await page.waitForTimeout(1200);
  await frame().evaluate(() => { window.hold(13, true); });
  await page.waitForTimeout(700);
  await frame().evaluate(() => { window.hold(13, false); });
  await page.waitForTimeout(600);
  const b = await stats();
  if (b.y === a.y && b.x === a.x) throw new Error(`the player did not move: ${JSON.stringify([a, b])}`);
  const names = await frame().evaluate(() => { const fs = window.rocksGame().FS; const out = []; const walk = d => { for (const n of fs.readdir(d)) { if (n === '.' || n === '..') continue; const p = `${d}/${n}`; if (fs.isDir(fs.stat(p).mode)) walk(p); else out.push(p); } }; try { walk('/levels'); walk('/music'); } catch {} return out; });
  if (names.some(n => /Classic_Games|emerald_mine|sokoban|supaplex|boulder|\.mod$|^\/music\/mod\./i.test(n))) throw new Error(`classic data shipped: ${names.filter(n => /Classic|mod\./.test(n)).slice(0, 3)}`);
});


await check('rocks and diamonds swaps its touch buttons live, and a pinned mode wins over the game', async () => {
  await openFromHub(/Rocks'n'Diamonds/);
  const frame = () => page.frames().find(f => f.url().includes('/rocks/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.rocksStats());
  const mode = () => app.locator('#inputBtn').getAttribute('data-mode');
  const until = async (what, fn, ms = 60000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn(await stats())) return await stats();
    throw new Error(`no ${what}: ${JSON.stringify(await stats())}`);
  };
  try {
    await frame().evaluate(carPads);
    await app.locator('#play').first().tap();
    await until('menu', s => s?.state === 1);
    await page.waitForTimeout(1500);
    await frame().evaluate(() => window.press(0));
    await until('level', s => s.state === 2);
    await page.waitForTimeout(1000);
    // Touch, pinned (a tap on the button pins whatever it lands on): the
    // buttons show at once, and a controller press no longer hides them
    await app.locator('#inputBtn').tap();
    if (await mode() !== 'touch') await app.locator('#inputBtn').tap();
    await until('touch buttons on', s => s.touch === 1, 3000);
    // left, into the wall: a step down lands on the tutorial's first message,
    // which hides the buttons while it shows
    await frame().evaluate(() => { window.hold(14, true); });
    await page.waitForTimeout(500);
    await frame().evaluate(() => { window.hold(14, false); });
    await page.waitForTimeout(500);
    if ((await stats()).touch !== 1) throw new Error('a controller press hid the pinned touch buttons');
    if (await mode() !== 'touch') throw new Error('a controller press undid the pinned touch mode');
    // Controller, pinned: off at once, and a touch in the level doesn't bring them back
    await app.locator('#inputBtn').tap();
    await until('touch buttons off', s => s.touch === 0, 3000);
    const box = await app.locator('#canvas').boundingBox();
    await page.touchscreen.tap(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.waitForTimeout(500);
    if ((await stats()).touch !== 0) throw new Error('a touch brought the buttons back over the pinned controller mode');
    await app.locator('#inputBtn').tap();
    await until('touch buttons back on', s => s.touch === 1, 3000);
    // (last: after a screenshot, Chrome's touches miss the frame)
    await page.waitForTimeout(500);
    await page.screenshot({ path: shots + 'rocks-touch.png' });
  } finally {
    await frame()?.evaluate(() => localStorage.removeItem('input.rocks')).catch(() => {});
  }
});

await check('sopwith starts by touch, ends a game and picks menus by controller', async () => {
  await openFromHub(/Sopwith/);
  const frame = () => page.frames().find(f => f.url().includes('/sopwith/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.sopwithStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn(await stats())) return;
    throw new Error(`no ${what}: ${JSON.stringify(await stats())}`);
  };
  const rows = () => frame().evaluate(() => { const g = window.sopwithGame(); return Array.from({ length: 25 }, (_, i) => String.fromCharCode(g._web_menu_row(i) || 32)).join(''); });
  const tapItem = async key => {
    const row = (await rows()).indexOf(key);
    if (row < 0) throw new Error(`no menu item ${key}: "${await rows()}"`);
    const box = await app.locator('#canvas').boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + (row + 0.5) / 25 * box.height);
  };
  await app.locator('#play').first().tap();
  await until('title menu', s => s?.screen === 1);
  await page.waitForTimeout(500);
  if (/[MI]/.test(await rows())) throw new Error(`upstream's manual or install item is back: "${await rows()}"`);
  await tapItem('S');
  await page.waitForTimeout(400);
  await tapItem('N');
  await until('a level by touch', s => s.screen === 2);
  if (!(await app.locator('.pad[data-key="5"]').isVisible())) throw new Error('no Fire button beside the picture');
  await app.locator('#endBtn').tap();
  await app.locator('#endBtn').tap();
  await until('title after End game', s => s.screen === 1);
  await frame().evaluate(carPads);
  await page.waitForTimeout(300);
  await frame().evaluate(() => window.press(1));   // A on the Tesla copy: single player
  await page.waitForTimeout(400);
  await frame().evaluate(() => window.press(1));   // novice
  await until('a level by controller', s => s.screen === 2 && s.padSeen);
});

// A game that went on without its saves would write its empty folder over them
await check('sopwith leaves saves it can\'t read alone', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 }, hasTouch: true, serviceWorkers: 'block' });
  try {
    const p = await context.newPage();
    // the files stored for the game, after adding one
    const files = add => p.evaluate(add => new Promise((resolve, reject) => {
      const r = indexedDB.open('/libsdl', 21);
      r.onupgradeneeded = () => r.result.createObjectStore('FILE_DATA').createIndex('timestamp', 'timestamp', { unique: false });
      r.onerror = () => reject(r.error);
      r.onsuccess = () => {
        const tx = r.result.transaction('FILE_DATA', 'readwrite'), store = tx.objectStore('FILE_DATA');
        if (add) store.put({ timestamp: new Date(), mode: 0o100666, contents: new Uint8Array(3) }, add);
        const keys = store.getAllKeys();
        tx.oncomplete = () => { r.result.close(); resolve(keys.result); };
      };
    }), add);
    await p.goto(`${appsBase}/sw-register.js`);   // a page of the same site, without the game
    await files('/libsdl/old.sav');
    // the game's own tries to open them fail
    await p.addInitScript(() => {
      const { open } = IDBFactory.prototype;
      window.opensFailed = 0;
      window.opensFail = true;
      IDBFactory.prototype.open = function (name, ...rest) {
        if (name !== '/libsdl' || !window.opensFail) return open.call(this, name, ...rest);
        window.opensFailed++;
        const r = { error: new DOMException('Internal error opening backing store for indexedDB.open.', 'UnknownError') };
        setTimeout(() => r.onerror({ target: r, preventDefault() {} }));
        return r;
      };
    });
    await p.goto(`${appsBase}/sopwith/`);
    await p.locator('#play').first().tap();
    await p.waitForFunction(() => window.sopwithStats?.().screen === 1, null, { timeout: 30000 });
    // the storage is back, and the game saves as the hub closes it
    await p.evaluate(() => { window.opensFail = false; postMessage({ frunk: 'close' }, '*'); });
    await p.waitForTimeout(1500);
    const left = await files();
    if (!left.includes('/libsdl/old.sav')) throw new Error(`the save is gone, what's left: ${left}`);
    if (await p.evaluate(() => window.opensFailed) !== 2) throw new Error('a failed read isn\'t tried once more');
  } finally {
    await context.close();
  }
});

await check('billiards plays 8-ball by touch and controller with nothing from other sites, and goes back to its games', async () => {
  await openFromHub(/^Billiards$/);
  const frame = () => page.frames().find(f => f.url().includes('/billiards/'));
  const app = appFrame();
  const outside = [];
  const watch = r => { let f; try { f = r.frame(); } catch { return; } if (f.url().includes('/billiards/') && !r.url().startsWith(new URL(frame().url()).origin) && !/^(data|blob):/.test(r.url())) outside.push(r.url()); };
  page.on('request', watch);
  try {
    await app.locator('#opponents button[data-bot="ClawBreak"]').tap();
    await app.locator('.game[data-rules="eightball"]').tap();
    await frame().waitForFunction(() => window.container?.table, null, { timeout: 30000 });
    if (!/\/billiards\/game\/\?ruletype=eightball&userName=You&bot=ClawBreak&shotClock=60$/.test(frame().url())) throw new Error(`game page ${frame().url()}`);
    const state = () => frame().evaluate(() => ({ controller: window.container.controller.constructor.name, angle: window.container.table.cue.aim.angle, moving: window.container.table.balls.some(b => b.inMotion()) }));
    // touch: place the cue ball, then break
    await page.waitForTimeout(1000);
    await app.locator('#cueHit').tap();
    await app.locator('#cueHit').filter({ hasText: 'Hit' }).waitFor();
    const aiming = (await state()).controller;
    await app.locator('#cueHit').tap();
    for (const t = Date.now(); (await state()).controller === aiming; await page.waitForTimeout(100)) if (Date.now() - t > 5000) throw new Error('the break by touch did not happen');
    // controller (the car's two pads): wait for the player's next turn or a
    // ball in hand, turn the cue with the stick, hold B (the car's A) and let go
    await frame().evaluate(carPads);
    await frame().evaluate(() => dispatchEvent(new Event('gamepadconnected')));
    for (const t = Date.now(); !(await app.locator('#cueHit').filter({ hasText: /Hit|Place/ }).isEnabled().catch(() => false)) || (await state()).moving; await page.waitForTimeout(250)) {
      if (Date.now() - t > 90000) throw new Error(`no turn for the player: ${JSON.stringify(await state())}`);
    }
    await page.waitForTimeout(500);
    if (/Place/.test(await app.locator('#cueHit').innerText())) await frame().evaluate(() => window.press(1));
    await app.locator('#cueHit').filter({ hasText: 'Hit' }).waitFor();
    const before = await state();
    await frame().evaluate(() => { for (const p of window.fakePads) p.axes[0] = 1; });
    await page.waitForTimeout(500);
    await frame().evaluate(() => { for (const p of window.fakePads) p.axes[0] = 0; });
    if (Math.abs((await state()).angle - before.angle) < 0.05) throw new Error('the stick did not turn the cue');
    await frame().evaluate(() => window.hold(1, true));
    await page.waitForTimeout(500);
    await frame().evaluate(() => window.hold(1, false));
    for (const t = Date.now(); (await state()).controller === before.controller; await page.waitForTimeout(100)) if (Date.now() - t > 5000) throw new Error('the controller shot did not happen');
    // Games, in the ☰ menu, goes back to the list without a history entry,
    // so the hub's Apps button still closes the app
    await frame().evaluate(() => { window.fakePads = []; });
    await app.locator('#menu').tap();
    await app.locator('#frunkGames').tap();
    await app.locator('.game[data-rules="eightball"].last').waitFor();
    // Play starts the last game again (a page screenshot stops later taps
    // into the frame arriving, so it comes last)
    await app.locator('#play').tap();
    await frame().waitForFunction(() => window.container?.table, null, { timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: shots + 'billiards.png' });
    if (outside.length) throw new Error(`requests to other sites: ${[...new Set(outside)].join(', ')}`);
  } finally {
    page.off('request', watch);
  }
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden', timeout: 5000 });
});

await check('logic puzzles lists every puzzle, plays solo by touch and keeps it when closed', async () => {
  await openFromHub(/Logic Puzzles/);
  const frame = () => page.frames().find(f => f.url().includes('/puzzles/'));
  await appFrame().locator('.puzzle').first().waitFor();
  const n = await appFrame().locator('.puzzle').count();
  if (n !== 40) throw new Error(`expected 40 puzzles, got ${n}`);
  await appFrame().locator('.puzzle').filter({ has: page.locator('b', { hasText: /^Solo$/ }) }).click();
  await appFrame().locator('#loading').waitFor({ state: 'hidden', timeout: 20000 });
  // Tap the empty cells along the top row until a key fills one in
  const box = await appFrame().locator('#puzzlecanvas').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const tap = async (x, y, ms = 40) => { await touch('touchStart', [[x, y]]); await page.waitForTimeout(ms); await touch('touchEnd', []); await page.waitForTimeout(80); };
  const key = await appFrame().locator('#keys button', { hasText: /^5$/ }).boundingBox();
  for (let col = 0; col < 9 && !(await appFrame().locator('#undo').isEnabled()); col++) {
    await tap(box.x + box.width * (0.13 + col * 0.0925), box.y + box.height * 0.13);
    await tap(key.x + key.width / 2, key.y + key.height / 2);
  }
  if (!(await appFrame().locator('#undo').isEnabled())) throw new Error('no move was made by touch');
  // A long press is Solo's right click: a cell for pencil marks
  await tap(box.x + box.width * 0.5, box.y + box.height * 0.87, 700);
  await tap(key.x + key.width / 2, key.y + key.height / 2);
  const before = await frame().evaluate(() => localStorage.getItem('puzzles.solo.save'));
  await page.waitForTimeout(700);
  // Closing from the hub keeps the game; Continue brings it back
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
  await openFromHub(/Logic Puzzles/);
  const kept = await frame().evaluate(() => localStorage.getItem('puzzles.solo.save'));
  if (!kept || !/MOVE/.test(kept)) throw new Error(`the game wasn't kept: ${before ? 'saved before closing' : 'nothing saved'}`);
  await appFrame().getByRole('button', { name: 'Continue Solo' }).click();
  await appFrame().locator('#loading').waitFor({ state: 'hidden', timeout: 20000 });
  if (!(await appFrame().locator('#undo').isEnabled())) throw new Error('the move wasn\'t there after Continue');
  await page.screenshot({ path: shots + 'puzzles.png' });
  await appFrame().getByRole('button', { name: 'Puzzles' }).click();
  await appFrame().locator('.puzzle').first().waitFor();
});

await check('a place from the car\'s location follows the car', async () => {
  await openFromHub(/Star Map/);
  const appsOrigin = new URL(page.frames().find(f => f.url().includes('/stars/')).url()).origin;
  await page.frames().find(f => f.url().includes('/stars/')).evaluate(() =>
    localStorage.setItem('frunk.place', JSON.stringify({ lat: 38.57, lon: -109.55, name: 'Here (38.6°, -109.6°)' })));
  await page.context().grantPermissions(['geolocation'], { origin: new URL(base).origin });
  await page.context().grantPermissions(['geolocation'], { origin: appsOrigin });
  await page.context().setGeolocation({ latitude: 39.74, longitude: -104.99 });   // Denver, 350 km away
  await page.click('#home');
  await openFromHub(/Star Map/);
  await appFrame().locator('#placeBtn').filter({ hasText: 'Here (39.7°, -105.0°)' }).waitFor({ timeout: 8000 });
  await page.context().clearPermissions();
});

await check('the place search finds towns, parks and other names, and the clock kept there', async () => {
  const wrong = [], p = await browser.newPage();
  await p.goto(`${appsBase}/weather/`);
  for (const [typed, name, detail, tz] of [
    ['moab', 'Moab', 'Utah', 'America/Denver'],
    ['Miami', 'Miami', 'Florida', 'America/New_York'],
    ['destin', 'Destin', 'Florida', 'America/Chicago'],
    ['Phoenix', 'Phoenix', 'Arizona', 'America/Phoenix'],
    ['kayenta', 'Kayenta', 'Arizona', 'America/Denver'],         // in the Navajo Nation
    ['first mesa', 'First Mesa', 'Arizona', 'America/Phoenix'],   // of the Hopi
    ['dayton tn', 'Dayton', 'Tennessee', 'America/New_York'],
    ['Springfield, IL', 'Springfield', 'Illinois', 'America/Chicago'],
    ['paris texas', 'Paris', 'Texas', 'America/Chicago'],
    ['st george', 'Saint George', 'Utah', 'America/Denver'],
    ['vegas', 'Las Vegas', 'Nevada', 'America/Los_Angeles'],
    ['san fran', 'San Francisco', 'California', 'America/Los_Angeles'],
    ['alberquerque', 'Albuquerque', 'New Mexico', 'America/Denver'],
    ['mexican hat', 'Mexican Hat', 'Utah', 'America/Denver'],
    ['zion', 'Zion National Park', 'Utah', 'America/Denver'],
    ['dead horse point', 'Dead Horse Point State Park', 'Utah', 'America/Denver'],
    ['lake tahoe', 'Lake Tahoe', 'California', 'America/Los_Angeles'],
    ['banff national', 'Banff National Park', 'Alberta', 'America/Edmonton'],
    ['quebec', 'Québec', 'Quebec', 'America/Toronto'],
    ['alice springs', 'Alice Springs', 'Northern Territory', 'Australia/Darwin'],
    ['dunedin', 'Dunedin', 'Otago', 'Pacific/Auckland'],
    ['München', 'Munich', 'Bavaria', 'Europe/Berlin'],
    ['köln', 'Cologne', 'North Rhine-Westphalia', 'Europe/Berlin'],
    ['上海', 'Shanghai', 'China', 'Asia/Shanghai'],
    ['京都', 'Kyoto', 'Japan', 'Asia/Tokyo'],
  ]) {
    const found = await p.evaluate(async q => (await (await import('/_shared/placesearch.js')).findPlaces(q))[0], typed).catch(e => ({ name: e.message }));
    if (found?.name !== name || !found.detail.includes(detail) || found.tz !== tz) wrong.push(`"${typed}" gave ${JSON.stringify(found)}`);
  }
  await p.close();
  if (wrong.length) throw new Error(wrong.join('; '));
});

await check('an app and the hub\'s icons, seen once, open again with no connection', async () => {
  // a browser that has never been here: the app's files load before its
  // service worker runs, and are handed to it once it does
  const context = await browser.newContext({ viewport: { width: 773, height: 601 }, deviceScaleFactor: SCALE, hasTouch: true });
  try {
    const p = await context.newPage();
    await p.goto(base + '/app/sleep');
    await p.frameLocator('#frame').locator('.tile').first().waitFor();
    await p.evaluate(() => navigator.serviceWorker.ready);
    const app = p.frames().find(f => f.url().includes('/sleep/'));
    await untilCached(app, '/sleep/', '/_shared/ambient.js');
    await context.setOffline(true);
    await p.goto(base + '/app/sleep');
    await p.frameLocator('#frame').locator('.tile').first().waitFor({ timeout: 10000 });
    // and the hub's grid has every app's icon, which the hub's worker fetched when it started
    await p.goto(base + '/');
    await p.waitForSelector('#grid .card');
    await p.waitForFunction(() => [...document.querySelectorAll('#grid .card img')].every(i => i.complete));
    const missing = await p.locator('#grid .card img').evaluateAll(imgs => imgs.filter(i => !i.naturalWidth).length);
    if (missing) throw new Error(`${missing} app icons missing offline after one visit`);
  } finally {
    await context.close();
  }
});

await check('an engine still on its way when its page has loaded is kept for offline too', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 }, hasTouch: true });
  try {
    const p = await context.newPage();
    await p.route('**/craft4k/engine/craft4k.js', async route => { await new Promise(r => setTimeout(r, 2500)); await route.continue(); });
    await p.goto(`${appsBase}/craft4k/`);
    await untilCached(p, '/craft4k/', '/craft4k/engine/craft4k.js', '/craft4k/engine/craft4k.wasm');
  } finally {
    await context.close();
  }
});

// The files that go with it weren't fetched, so with no connection the next
// visit would have run the old code in the new page
await check('a page that comes after its saved copy was shown isn\'t kept with the old files', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/stars/`);
    await untilCached(p, '/stars/', '/stars/stars.js');
    let sent;
    const came = new Promise(resolve => { sent = resolve; });
    await context.route(/\/stars\/$/, async route => {
      const res = await route.fetch(), body = (await res.text()).replace('<body', '<body data-late');
      await new Promise(r => setTimeout(r, 4000));
      // a new version has a tag of its own
      await route.fulfill({ response: res, headers: { ...res.headers(), etag: '"late"' }, body }).catch(() => {});
      sent();
    });
    await p.goto(`${appsBase}/stars/`);
    if (await p.locator('body[data-late]').count()) throw new Error('the page waited for the slow answer');
    await came;
    await p.waitForTimeout(1000);
    if (await p.evaluate(async () => (await (await caches.match('/stars/')).text()).includes('data-late'))) throw new Error('the late page was kept, with the old files');
  } finally {
    await context.close();
  }
});

await check('hub and a cached app open offline and on a slow connection', async () => {
  const context = page.context();
  const before = errors.length;   // failed requests while offline are expected
  // A slow page comes from the cache after a few seconds, not when the
  // connection finally gives up
  await context.route(/\/(app\/weather|weather\/)$/, async route => {
    await new Promise(r => setTimeout(r, 15000));
    route.continue().catch(() => {});
  });
  try {
    const t0 = Date.now();
    await page.goto(base + '/app/weather');
    await appFrame().locator('#temp').filter({ hasText: /°/ }).waitFor({ timeout: 12000 });
    console.log(`     slow connection: Weather showed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  } finally {
    await context.unroute(/\/(app\/weather|weather\/)$/);
  }
  await context.setOffline(true);
  try {
    await page.goto(base + '/');
    await page.waitForSelector('#grid .card');
    await page.waitForFunction(() => [...document.querySelectorAll('#grid .card img')].every(i => i.complete));
    const missing = await page.locator('#grid .card img').evaluateAll(imgs => imgs.filter(i => !i.naturalWidth).length);
    if (missing) throw new Error(`${missing} app icons missing offline`);
    await page.locator('#grid').getByRole('button', { name: /Weather/ }).click();
    await appFrame().locator('#temp').filter({ hasText: /°/ }).waitFor({ timeout: 10000 });
    await page.screenshot({ path: shots + 'offline.png' });
  } finally {
    await context.setOffline(false);
    errors.length = before;
  }
});

await check('solitaire plays klondike by tap and drag, undoes, finishes a won deal, keeps stats and resumes', async () => {
  await openFromHub(/^Solitaire$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/solitaire/'));
  const game = () => frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.solitaire.game')));
  const put = state => frame().evaluate(st => {
    localStorage.setItem('frunk.solitaire.game', JSON.stringify(st));
    location.reload();
  }, state);
  const card = id => app.locator(`#board .card[data-id="${id}"]`);
  const settle = () => frame().waitForFunction(() => !document.getAnimations().length);
  // cards.js numbering: suit * 13 + rank - 1, suits spades, hearts, diamonds, clubs
  const C = { AS: 0, KS: 12, QS: 11, '7H': 19, KH: 25, '5D': 30, '6C': 44 };

  // a first visit opens on the game list
  await frame().evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('frunk.solitaire.')) localStorage.removeItem(k);
    location.reload();
  });
  await app.locator('[data-play="klondike"][data-opt="1"]').click();
  await app.locator('#board .card').nth(51).waitFor({ state: 'attached' });
  if (await app.locator('#board .card').count() !== 52) throw new Error('Klondike dealt the wrong number of cards');

  // a set deal: 5♦ face down under 6♣, 7♥, A♠ and K♥ face up, the rest in the stock
  const start = await frame().evaluate(async C => {
    const K = await import('/solitaire/klondike.js');
    const s = K.deal(1, 1);
    const used = [C['5D'], C['6C'], C['7H'], C.AS, C.KH];
    for (const t of K.tableau) { s.piles[t] = []; s.down[t] = 0; }
    s.piles.t0 = [C['5D'], C['6C']]; s.down.t0 = 1;
    s.piles.t1 = [C['7H']];
    s.piles.t2 = [C.AS];
    s.piles.t3 = [C.KH];
    // aces and twos at the bottom of the stock, so nothing goes up by itself
    s.piles.stock = Array.from({ length: 52 }, (_, i) => i).filter(c => !used.includes(c)).sort((a, b) => (b % 13 <= 1) - (a % 13 <= 1));
    s.piles.waste = [];
    return s;
  }, C);
  await put(start);
  await card(C.AS).waitFor();

  // a tap sends the ace up to a foundation
  await card(C.AS).click();
  await settle();
  let s = await game();
  if (s.piles.f0.join() !== String(C.AS)) throw new Error(`the ace didn't go up: ${JSON.stringify(s.piles)}`);

  // a drag puts the 6♣ on the 7♥ and turns the 5♦ over
  const from = await card(C['6C']).boundingBox(), to = await card(C['7H']).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + 12);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(from.x + from.width / 2 + (to.x - from.x) * k / 8, from.y + 12 + (to.y + 30 - from.y) * k / 8);
  await page.mouse.up();
  await settle();
  s = await game();
  if (s.piles.t1.join() !== [C['7H'], C['6C']].join() || s.down.t0 !== 0) throw new Error(`drag failed: t0 ${s.piles.t0} (${s.down.t0} down), t1 ${s.piles.t1}`);
  if (await card(C['5D']).evaluate(el => el.classList.contains('down'))) throw new Error('the 5♦ is still face down');
  if (s.moves !== 2) throw new Error(`2 moves, counted ${s.moves}`);

  // undo puts it back, face down again; a tap then finds the same place
  await app.locator('#undoBtn').click();
  s = await game();
  if (s.piles.t0.join() !== [C['5D'], C['6C']].join() || s.down.t0 !== 1 || s.moves !== 1) throw new Error(`undo failed: ${JSON.stringify(s.piles.t0)} ${s.down.t0} ${s.moves}`);
  await card(C['6C']).click();
  await settle();
  s = await game();
  if (s.piles.t1.at(-1) !== C['6C']) throw new Error('a tap didn\'t put the 6♣ on the 7♥');

  // the stock turns a card; a hint marks a card
  const top = s.piles.stock.at(-1);
  await card(top).click();
  await settle();
  s = await game();
  if (s.piles.waste.at(-1) !== top) throw new Error('the stock didn\'t turn');
  await app.locator('#hintBtn').click();
  await app.locator('#board .card.hint').first().waitFor();
  await app.locator('#note').filter({ hasText: /\S/ }).waitFor();

  // reloading resumes the same game, clock and all
  const before = await game();
  await frame().evaluate(() => location.reload());
  await card(top).waitFor();
  const after = await game();
  if (JSON.stringify(after.piles) !== JSON.stringify(before.piles) || after.moves !== before.moves) throw new Error('reloading changed the game');
  if (await app.locator('#moves').textContent() !== `${before.moves} moves`) throw new Error('the move count is wrong after reloading');

  // nothing fits off the screen: every card is inside the board
  const off = await frame().evaluate(() => [...document.querySelectorAll('#board .card')].filter(c => {
    const r = c.getBoundingClientRect();
    return r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
  }).length);
  if (off) throw new Error(`${off} cards off screen`);
  await page.screenshot({ path: shots + 'solitaire-klondike.png' });

  // a nearly won deal: all face up, so Finish plays it out
  const near = await frame().evaluate(async C => {
    const K = await import('/solitaire/klondike.js');
    const s = K.deal(1, 2);
    for (const t of K.tableau) { s.piles[t] = []; s.down[t] = 0; }
    s.piles.stock = []; s.piles.waste = [];
    s.piles.f0 = Array.from({ length: 10 }, (_, r) => r);          // A-10♠
    s.piles.f1 = Array.from({ length: 11 }, (_, r) => 13 + r);     // A-J♥
    s.piles.f2 = Array.from({ length: 13 }, (_, r) => 26 + r);
    s.piles.f3 = Array.from({ length: 13 }, (_, r) => 39 + r);
    s.piles.t0 = [C.KS, 13 + 11, 10];   // K♠ Q♥ J♠
    s.piles.t1 = [C.KH, C.QS];
    return s;
  }, C);
  await put(near);
  await app.locator('#note button', { hasText: 'Finish' }).click();
  await app.locator('#win').filter({ hasText: 'You won' }).waitFor();
  s = await game();
  if (s.over !== 'won' || s.piles.f0.length + s.piles.f1.length + s.piles.f2.length + s.piles.f3.length !== 52) throw new Error('Finish didn\'t win');
  await page.screenshot({ path: shots + 'solitaire-won.png' });

  // the statistics count both deals played, the one won, the streak and a time
  const stats = await frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.solitaire.stats')));
  const k = stats['klondike-1'];
  if (k.played !== 2 || k.won !== 1 || k.streak !== 1 || !(k.best > 0)) throw new Error(`stats ${JSON.stringify(stats)}`);
  await frame().evaluate(() => location.reload());
  await app.locator('#win').waitFor();
  await app.locator('#menuBtn').click();
  await app.locator('[data-menu="stats"]').click();
  const cells = await app.locator('#statsBox tr', { hasText: 'Klondike, draw 1' }).locator('td').allTextContents();
  if (cells.slice(1, 4).join() !== '2,1,50%') throw new Error(`stats row: ${cells}`);
  await app.locator('#stats [data-close]').click();

  // a new deal from the win
  await app.locator('#win [data-win="new"]').click();
  await app.locator('#win').waitFor({ state: 'detached' });
  s = await game();
  if (s.moves !== 0 || s.over || s.piles.stock.length !== 24) throw new Error('no new deal after the win');
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('solitaire deals freecell by number, as in windows', async () => {
  await openFromHub(/^Solitaire$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/solitaire/'));
  const game = () => frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.solitaire.game')));
  await app.locator('#menuBtn').click();
  await app.locator('[data-menu="games"]').click();
  // out of range is refused
  await app.locator('#dealNo').fill('0');
  await app.locator('#dealNo').press('Enter');
  if (await app.locator('#start').isHidden()) throw new Error('deal 0 was accepted');
  // deal 617: its first row is 7♦ A♦ 5♣ 3♠ 5♠ 8♣ 2♦ A♥
  await app.locator('#dealNo').fill('617');
  await app.locator('.deal-no button').click();
  await app.locator('#gameOpt').filter({ hasText: 'Deal 617' }).waitFor();
  const s = await game();
  const row = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'].map(t => s.piles[t][0]);
  const want = [32, 26, 43, 2, 4, 46, 27, 13];   // 7♦ A♦ 5♣ 3♠ 5♠ 8♣ 2♦ A♥
  if (s.game !== 'freecell' || s.seed !== 617 || row.join() !== want.join()) throw new Error(`deal 617 starts ${row}`);
  // a tap moves a card into a free cell or onto a column, and the game remembers the number
  await app.locator(`#board .card[data-id="${s.piles.t7.at(-1)}"]`).click();
  await frame().waitForFunction(() => JSON.parse(localStorage.getItem('frunk.solitaire.game')).moves === 1);
  await app.locator('#menuBtn').click();
  await app.locator('[data-menu="restart"]').click();
  await app.locator('[data-menu="restart"]').click();   // a game under way asks twice
  await frame().waitForFunction(() => JSON.parse(localStorage.getItem('frunk.solitaire.game')).moves === 0);
  if ((await game()).seed !== 617) throw new Error('restart changed the deal');
  await page.screenshot({ path: shots + 'solitaire-freecell.png' });
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('solitaire deals every game on screen', async () => {
  await openFromHub(/^Solitaire$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/solitaire/'));
  for (const [game, opt, cards] of [['spider', 2, 104], ['pyramid', 0, 52], ['tripeaks', 0, 52], ['klondike', 3, 52]]) {
    await app.locator('#menuBtn').click();
    await app.locator('[data-menu="games"]').click();
    await app.locator(`[data-play="${game}"]${opt ? `[data-opt="${opt}"]` : ''}`).click();
    await frame().waitForFunction(n => document.querySelectorAll('#board .card').length === n && !document.getAnimations().length, cards);
    const off = await frame().evaluate(() => [...document.querySelectorAll('#board .card')].filter(c => {
      const r = c.getBoundingClientRect();
      return r.left < 0 || r.top < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
    }).length);
    if (off) throw new Error(`${game}: ${off} cards off screen`);
    // the hint always has something to say on a fresh deal
    await app.locator('#hintBtn').click();
    await app.locator('#note').waitFor();
    await page.screenshot({ path: shots + `solitaire-${game}.png` });
  }
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('solitaire plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/solitaire/`);
    const urls = ['/solitaire/', '/solitaire/app.js', '/solitaire/core.js', '/solitaire/games.js', '/solitaire/layout.js',
      '/solitaire/klondike.js', '/solitaire/spider.js', '/solitaire/freecell.js', '/solitaire/pyramid.js', '/solitaire/tripeaks.js',
      '/_shared/cards.js', '/_shared/members.js', '/_shared/plans.js', '/_shared/qr.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('[data-play="klondike"][data-opt="1"]').click();
    await p.waitForFunction(() => document.querySelectorAll('#board .card').length === 52);
  } finally {
    await context.close();
  }
});

await check('card table plays hearts through the pass and a few tricks, then resumes after a reload', async () => {
  await openFromHub(/^Card Table$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/cards/'));
  const game = () => frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.cards.game.hearts')));
  // the first visit opens on the choice of games
  await app.locator('[data-game="hearts"]').click();
  await app.locator('[data-group="level"][data-value="0"]').click();
  await app.locator('#startBtn').click();
  await app.locator('#hand [data-card]').first().waitFor();
  await frame().evaluate(() => { localStorage.setItem('frunk.cards.prefs', JSON.stringify({ fast: true, sound: false })); location.reload(); });
  await app.locator('#hand [data-card]').first().waitFor();

  // all 13 cards are on screen, at the car's width
  const off = await frame().evaluate(() => [...document.querySelectorAll('#hand [data-card]')].filter(b => {
    const r = b.getBoundingClientRect();
    return r.left < 0 || r.right > innerWidth || r.bottom > innerHeight + 1;
  }).length);
  if (off) throw new Error(`${off} cards of the hand are off screen`);
  if (await app.locator('#hand [data-card]').count() !== 13) throw new Error('the hand is not 13 cards');

  // pass three cards left; the three that come back are marked
  const before = await game();
  if (before.phase !== 'pass' || before.passDir !== 0) throw new Error(`expected a pass to the left, got ${before.phase} ${before.passDir}`);
  for (const i of [12, 11, 10]) await app.locator('#hand [data-card]').nth(i).click();
  await app.locator('[data-act="give"]').click();
  await app.locator('#hand .new').first().waitFor();
  const passed = await game();
  if (passed.phase !== 'play' || passed.received[0].length !== 3) throw new Error(`the pass didn't happen: ${passed.phase}`);
  if (await app.locator('#hand .new').count() !== 3) throw new Error('the cards passed in are not marked');
  if (!passed.passing[0].every(c => passed.hands[1].includes(c))) throw new Error('the cards passed did not reach the left');

  // play until three tricks are done, checking that only legal cards can be played
  const started = Date.now();
  for (let reloaded = false; ;) {
    if (Date.now() - started > 60000) throw new Error('three tricks took too long');
    const s = await game();
    const mine = await frame().evaluate(() => document.body.classList.contains('my-turn'));
    if (s.won.reduce((a, b) => a + b, 0) >= 3 && !reloaded && mine) {
      // the state survives a reload mid-hand, at the player's turn so no bot moves meanwhile
      const at = await game();
      await frame().evaluate(() => location.reload());
      await app.locator('#hand [data-card]').first().waitFor();
      const after = await game();
      if (after.hands.map(h => h.join()).join('|') !== at.hands.map(h => h.join()).join('|')) throw new Error('reloading changed the hands');
      if (after.scores.join() !== at.scores.join() || after.won.join() !== at.won.join()) throw new Error('reloading changed the score');
      if (await app.locator('#hand [data-card]').count() !== after.hands[0].length) throw new Error('the hand on screen does not match the saved one');
      reloaded = true;
      continue;
    }
    if (reloaded && s.won.reduce((a, b) => a + b, 0) >= 4) break;
    if (mine) {
      const legal = await frame().evaluate(async () => {
        const m = await import('/cards/hearts.js');
        const st = JSON.parse(localStorage.getItem('frunk.cards.game.hearts'));
        return m.legalPlays(st, 0);
      });
      const enabled = await app.locator('#hand [data-card]:not(.dim)').evaluateAll(bs => bs.map(b => Number(b.dataset.card)));
      if (enabled.sort().join() !== legal.sort().join()) throw new Error(`cards offered ${enabled} but legal ${legal}`);
      const card = app.locator('#hand [data-card]:not(.dim)').first();
      await card.click();
      await app.locator('#hand .up').waitFor();
      await app.locator('[data-act="play"]').click();
      continue;
    }
    await page.waitForTimeout(40);
  }
  if (await app.locator('[data-act="peek"]').count()) {
    await app.locator('[data-act="peek"]').click();
    await app.locator('#info').filter({ hasText: 'Last trick' }).waitFor();
    await app.locator('[data-act="peek"]').click();
  }

  // a set last trick: you lead the ace of spades holding the queen and twelve hearts, and Mia
  // throws the last heart on it, so you shoot the moon and the others get 26 each
  await putCards(frame(), 'hearts', m => {
    const s = m.newGame({ level: 1 });
    s.phase = 'play';
    s.passDir = 3;
    s.hands = [[0], [13], [27], [28]];   // A♠; A♥; 2♦; 3♦
    s.won = [9, 1, 1, 1];
    s.taken = [[11, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25], [], [], []];
    s.points = [25, 0, 0, 0];
    s.trick = [];
    s.turn = s.leader = 0;
    s.broken = true;
    return s;
  });
  await app.locator('#hand [data-card="0"]').click();
  await app.locator('#hand [data-card="0"]').click();
  const box = app.locator('#resultBox');
  await box.locator('[data-next]').waitFor({ timeout: 15000 });
  const text = await box.textContent();
  if (!text.includes('You shot the moon!')) throw new Error(`no moon: ${text}`);
  const moon = await game();
  if (moon.history.at(-1).points.join() !== '0,26,26,26') throw new Error(`moon scored ${moon.history.at(-1).points}`);

  // the score sheet lists the hand
  await box.locator('[data-next]').click();
  await app.locator('#scoreBtn').click();
  await app.locator('#scoresBox tbody tr').first().waitFor();
  if (!(await app.locator('#scoresBox').textContent()).includes('Moon')) throw new Error('the score sheet has no moon');
  await app.locator('#scoresBox [data-close]').click();
  await page.screenshot({ path: shots + 'cards-hearts-table.png' });
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

// Puts a game in the page's saved state and reloads, with fast bots. (A click in the
// app's frame right after a screenshot can go missing, so these checks take their
// screenshots just before a reload or at the end.)
async function putCards(frame, id, build) {
  await frame.evaluate(async ({ id, build }) => {
    const m = await import(`/cards/${id}.js`);
    const s = new Function('m', `return (${build})(m)`)(m);
    localStorage.setItem(`frunk.cards.game.${id}`, JSON.stringify(s));
    localStorage.setItem('frunk.cards.setup', JSON.stringify({ game: id, level: 1 }));
    localStorage.setItem('frunk.cards.prefs', JSON.stringify({ fast: true, sound: false }));
    location.reload();
  }, { id, build: build.toString() });
}

await check('card table bids spades, then scores a set last trick with a bag', async () => {
  await openFromHub(/^Card Table$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/cards/'));
  const game = () => frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.cards.game.spades')));
  // Leo and Sam have bid; the player is next, with Mia, the dealer, last
  await putCards(frame(), 'spades', m => {
    const s = m.newGame({ level: 1 });
    s.dealer = 1;
    s.turn = s.leader = 2;
    m.apply(s, 2, { type: 'bid', bid: 4 });
    m.apply(s, 3, { type: 'bid', bid: 0 });
    return s;
  });
  await app.locator('[data-act="bid"]').first().waitFor();
  if (await app.locator('[data-act="bid"]').count() !== 14) throw new Error('expected Nil and 1 to 13');
  if (!(await app.locator('#say').textContent()).includes('Leo bid 4')) throw new Error("the partner's bid isn't shown");
  await app.locator('[data-act="bid"][data-value="3"]').click();
  await app.locator('#pos-left .bubble').filter({ hasText: /Bid|Nil/ }).waitFor();
  for (let i = 0; i < 100; i++) {
    const s = await game();
    if (s.phase === 'play') break;
    await page.waitForTimeout(50);
  }
  const bid = await game();
  if (bid.bids[0] !== 3 || bid.phase !== 'play') throw new Error(`bids ${bid.bids} in ${bid.phase}`);
  await page.screenshot({ path: shots + 'cards-spades-table.png' });

  // the last trick: us bid 7 with 7 taken so far and the ace of spades to lead; them bid 5 and took 5
  await putCards(frame(), 'spades', m => {
    const s = m.newGame({ level: 1 });
    s.phase = 'play';
    s.dealer = 3;
    s.bids = [3, 2, 4, 3];
    s.won = [3, 2, 4, 3];
    s.hands = [[0], [14], [15], [16]];
    s.trick = [];
    s.turn = s.leader = 0;
    s.broken = true;
    s.scores = [120, 80];
    s.bags = [2, 0];
    return s;
  });
  await app.locator('#hand [data-card="0"]').click();
  await app.locator('[data-act="play"]').click();
  const box = app.locator('#resultBox');
  await box.locator('[data-next]').waitFor({ timeout: 15000 });
  const text = await box.textContent();
  for (const word of ['Us +71', 'Them +50', 'Bid 7, took 8', '1 bag']) if (!text.includes(word)) throw new Error(`result has no "${word}": ${text}`);
  const done = await game();
  if (done.scores.join() !== '191,130' || done.bags.join() !== '3,0') throw new Error(`scores ${done.scores}, bags ${done.bags}`);
  await page.screenshot({ path: shots + 'cards-spades-result.png' });
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('card table orders up euchre trump, then scores a march', async () => {
  await openFromHub(/^Card Table$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/cards/'));
  const game = () => frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.cards.game.euchre')));
  // Sam deals, so the player speaks first in round one
  await putCards(frame(), 'euchre', m => {
    const s = m.newGame({ level: 1 });
    s.dealer = 3;
    s.turn = 0;
    return s;
  });
  await app.locator('[data-act="order"]').waitFor();
  if (!(await app.locator('[data-act="order"]').textContent()).includes('Order up')) throw new Error('no Order up');
  const up = (await game()).up;
  if (!(await app.locator('#trick .kitty .card').last().getAttribute('class')).includes(`c${up}`)) throw new Error('the up card is not shown');
  await clickTo(app.locator('[data-act="order"]'), app.locator('#info').filter({ hasText: 'Trump' }));
  for (let i = 0; i < 100; i++) {
    if ((await game()).phase === 'play') break;
    await page.waitForTimeout(50);
  }
  const ordered = await game();
  if (ordered.trump !== Math.floor(up / 13) || ordered.maker !== 0) throw new Error(`trump ${ordered.trump}, maker ${ordered.maker}`);
  if (ordered.hands[3].length !== 5 || ordered.discarded === null) throw new Error('the dealer did not pick up and discard');
  await page.screenshot({ path: shots + 'cards-euchre-table.png' });

  // the last trick: the player made hearts trump, has taken all four and leads the right bower
  await putCards(frame(), 'euchre', m => {
    const s = m.newGame({ level: 1 });
    s.phase = 'play';
    s.dealer = 3;
    s.trump = 1;
    s.maker = 0;
    s.alone = false;
    s.sitOut = null;
    s.round = 1;
    s.won = [3, 0, 1, 0];
    s.hands = [[23], [8], [9], [21]];   // J♥; 9♠, 10♠; 9♥
    s.trick = [];
    s.turn = s.leader = 0;
    s.scores = [6, 4];
    return s;
  });
  await app.locator('#hand [data-card="23"]').click();
  await app.locator('#hand [data-card="23"]').click();
  const box = app.locator('#resultBox');
  await box.locator('[data-next]').waitFor({ timeout: 15000 });
  const text = await box.textContent();
  if (!text.includes('March') || !text.includes('Us +2')) throw new Error(`no march: ${text}`);
  if ((await game()).scores.join() !== '8,4') throw new Error(`scores ${(await game()).scores}`);
  await page.screenshot({ path: shots + 'cards-euchre-result.png' });
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('card table deals cribbage, takes the crib and counts a 29 hand', async () => {
  await openFromHub(/^Card Table$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/cards/'));
  const game = () => frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.cards.game.cribbage')));
  // Leo deals; the player holds three 5s, the jack of spades, the 2 and 3 of clubs, and the cut will be the 5 of spades
  await putCards(frame(), 'cribbage', m => {
    const s = m.newGame({ level: 1 });
    s.dealer = 1;
    s.hands = [[17, 30, 43, 10, 40, 41], [25, 24, 34, 33, 45, 44]];
    const used = new Set([...s.hands[0], ...s.hands[1], 4]);
    s.stock = [...Array(52).keys()].filter(c => !used.has(c));
    s.stock.push(4);
    return s;
  });
  await app.locator('#hand [data-card="40"]').click();
  await app.locator('#hand [data-card="41"]').click();
  if (!(await app.locator('[data-act="give"]').textContent()).includes("Leo's crib")) throw new Error("the crib isn't Leo's");
  await clickTo(app.locator('[data-act="give"]'), app.locator('#trick .stack .card.c4'));
  const cut = await game();
  if (cut.cut !== 4 || cut.phase !== 'peg' || cut.crib.length !== 4) throw new Error(`cut ${cut.cut}, ${cut.phase}, crib ${cut.crib.length}`);
  if (!(await app.locator('#trick .stack .card.c4').count())) throw new Error('the cut card is not shown');

  // peg the hand out: Go when nothing fits, else the first card that does
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > 60000) throw new Error('pegging took too long');
    if (await app.locator('#result:not([hidden])').count()) break;
    if (await frame().evaluate(() => document.body.classList.contains('my-turn'))) {
      if (await app.locator('[data-act="go"]').count()) { await app.locator('[data-act="go"]').click(); continue; }
      const card = app.locator('#hand [data-card]:not(.dim)').first();
      await card.click();
      await card.click();
      continue;
    }
    await page.waitForTimeout(40);
  }
  const box = app.locator('#resultBox');
  await box.locator('[data-next]').waitFor();
  const done = await game();
  const hand = done.result.parts.find(p => p.col === 0 && p.what === 'Hand');
  if (!hand || hand.total !== 29) throw new Error(`the player's hand counted ${hand?.total}`);
  const text = await box.textContent();
  for (const word of ['Fifteen', 'Pair', 'Nobs', '+29']) if (!text.includes(word)) throw new Error(`result has no "${word}"`);
  if (!done.history[0].note.includes('29')) throw new Error(`history note: ${done.history[0].note}`);
  if (done.scores[0] < 29) throw new Error(`score ${done.scores[0]}`);
  await page.screenshot({ path: shots + 'cards-cribbage-result.png' });
  await page.click('#home');
  await page.waitForSelector('#runner', { state: 'hidden' });
});

await check('card table plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/cards/`);
    const files = ['', 'app.js', 'tricks.js', 'hearts.js', 'hearts-bot.js', 'spades.js', 'spades-bot.js', 'euchre.js', 'euchre-bot.js', 'cribbage.js', 'cribbage-bot.js'];
    const urls = [...files.map(f => `/cards/${f}`), '/_shared/cards.js', '/_shared/members.js', '/_shared/plans.js', '/_shared/qr.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('[data-game="cribbage"]').click();
    await p.locator('#startBtn').click();
    await p.locator('#hand [data-card]').first().waitFor();
  } finally {
    await context.close();
  }
});

await check('pinball launches by controller and touch, flips by both, nudges and pauses', async () => {
  await openFromHub(/^Pinball$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/pinball/'));
  const read = () => frame().evaluate(() => {
    const g = window.pinball.game;
    return g && { ...window.pinball.state(), flip: g.world.flippers.map(f => f.held), y: g.world.balls[0]?.y, pull: g.world.plunger.pull, tilt: g.tiltMeter };
  });
  const until = async (what, fn, ms = 10000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(80)) if (await fn(await read())) return;
    throw new Error(`no ${what}: ${JSON.stringify(await read())}`);
  };
  // a touch at a fraction of the table canvas's width, in the frame's own coordinates
  const touch = (type, fx) => frame().evaluate(([type, fx]) => {
    const pf = document.getElementById('pf'), r = pf.getBoundingClientRect();
    pf.dispatchEvent(new PointerEvent(type, { clientX: r.left + r.width * fx, clientY: r.top + r.height * 0.8, pointerId: 7, pointerType: 'touch', bubbles: true, cancelable: true }));
  }, [type, fx]);
  // the ball back onto the plunger, or held still in the charger
  const toLane = () => frame().evaluate(() => { const b = window.pinball.game.world.balls[0]; Object.assign(b, { mode: 'play', x: 560, y: 1100, vx: 0, vy: 0, auto: false }); });
  const hold = () => frame().evaluate(() => { const g = window.pinball.game, b = g.world.balls[0], s = g.table.pits[0]; Object.assign(b, { mode: 'held', x: s.x, y: s.y, vx: 0, vy: 0 }); });

  await frame().evaluate(carPads);
  await app.locator('#play').first().click();
  await until('a ball in the shooter lane', s => s.waiting && !s.paused);
  // plunger by controller: hold A (button 1 on the Tesla copy), let go
  await frame().evaluate(() => window.hold(1, true));
  await until('the plunger pulled back by controller', s => s.pull > 0.5);
  await frame().evaluate(() => window.hold(1, false));
  await until('the ball up the lane', s => !s.waiting && s.y < 900);
  // plunger by touch: hold the right half, let go
  await toLane();
  await until('the ball back on the plunger', s => s.waiting);
  await touch('pointerdown', 0.8);
  await until('the plunger pulled back by touch', s => s.pull > 0.3);
  await frame().evaluate(() => dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, pointerType: 'touch', bubbles: true })));
  await until('the ball launched by touch', s => !s.waiting && s.y < 900);
  // flippers by touch, one half of the table each, with the ball parked
  await hold();
  for (const [side, x] of [[0, 0.2], [1, 0.8]]) {
    await touch('pointerdown', x);
    await until(`flipper ${side} up by touch`, s => s.flip[side] && !s.flip[1 - side]);
    await frame().evaluate(() => dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, pointerType: 'touch', bubbles: true })));
    await until(`flipper ${side} down after the touch`, s => !s.flip[side]);
  }
  // flippers by controller: LB and RB
  await frame().evaluate(() => { window.hold(4, true); window.hold(5, true); });
  await until('both flippers up by controller', s => s.flip[0] && s.flip[1]);
  await frame().evaluate(() => { window.hold(4, false); window.hold(5, false); });
  await until('both flippers down', s => !s.flip[0] && !s.flip[1]);
  // nudge: Y (button 3)
  await frame().evaluate(() => window.press(3));
  await until('a nudge', s => s.tilt > 0);
  // pause and resume with Start
  await frame().evaluate(() => window.press(9));
  await until('paused', s => s.paused);
  if (!(await app.locator('#pause').isVisible())) throw new Error('no pause sheet');
  const t = await frame().evaluate(() => window.pinball.game.time);
  await page.waitForTimeout(500);
  if (await frame().evaluate(() => window.pinball.game.time) !== t) throw new Error('the game ran while paused');
  await frame().evaluate(() => window.press(9));
  await until('resumed', s => !s.paused);
  await page.screenshot({ path: shots + 'pinball.png' });
});

await check('pinball plays to game over, saves initials to the high scores and shows them', async () => {
  await openFromHub(/^Pinball$/);
  const app = appFrame();
  const frame = () => page.frames().find(f => f.url().includes('/pinball/'));
  await frame().evaluate(() => localStorage.removeItem('frunk.pinball.scores'));
  await app.locator('#play').first().click();
  await frame().waitForFunction(() => window.pinball.state()?.waiting);
  // lose every ball at once: no ball save, every ball straight down the drain
  await frame().evaluate(() => {
    const g = window.pinball.game;
    g.score = 123450;
    const loop = setInterval(() => {
      if (g.over) return clearInterval(loop);
      g.ballSave = 0; g.autoQueue = 0;
      for (const b of g.world.balls) { b.mode = 'play'; b.x = 280; b.y = 1300; }
    }, 50);
  });
  await app.locator('#enter').waitFor({ timeout: 30000 });
  await app.locator('.letter button').first().click();   // A -> B
  await app.locator('#saveName').click();
  const saved = await frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.pinball.scores')));
  if (saved?.[0]?.n !== 'BAA' || saved[0].s < 123450) throw new Error(`high score not saved: ${JSON.stringify(saved)}`);
  await app.locator('#doneBtn').click();
  await app.locator('#scoreList td', { hasText: 'BAA' }).waitFor();
  const stats = await frame().evaluate(() => JSON.parse(localStorage.getItem('frunk.pinball.stats')));
  if (!(stats?.games >= 1)) throw new Error(`no games counted: ${JSON.stringify(stats)}`);
});

await check('a button that asks for a second tap asks again the next time', async () => {
  await openFromHub(/^Pinball$/);
  const app = appFrame();
  await app.locator('#play').first().click();
  for (const time of ['first', 'second']) {
    await app.locator('#pauseBtn').click();
    const button = app.locator('#restartBtn');
    const before = await button.textContent();
    await button.click();
    if (before !== 'New game' || await button.textContent() !== 'Sure?' || !(await button.isVisible())) throw new Error(`the ${time} time it says "${before}", and one tap ${await button.isVisible() ? 'asks' : 'ends the game'}`);
    await button.click();
    await app.locator('#pause').waitFor({ state: 'hidden' });
  }
});

await check('any player\'s controller moves through an app\'s own screens, not only the first', async () => {
  // an app for each helper: padmenu.js has the lists of games, gamepage.js the start screens
  for (const [name, path, button] of [[/Retro Console/, '/retro/', '#free .game'], [/^Billiards$/, '/billiards/', '#play']]) {
    await openFromHub(name);
    await appFrame().locator(button).first().waitFor();
    const [one, two] = await page.frames().find(f => f.url().includes(path)).evaluate(async () => {
      const pads = [1, 2].map(n => ({ id: `Phone gamepad ${n} (frunk.store) (STANDARD GAMEPAD)`, index: n - 1, mapping: 'standard', connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) }));
      navigator.getGamepads = () => pads;
      const down = async player => {
        Object.assign(pads[player].buttons[13], { pressed: true, value: 1 });
        if (!player) dispatchEvent(new Event('gamepadconnected'));
        await new Promise(r => setTimeout(r, 200));
        Object.assign(pads[player].buttons[13], { pressed: false, value: 0 });
        await new Promise(r => setTimeout(r, 200));
        return (document.querySelector('.padlit') || document.activeElement).textContent.trim().slice(0, 40);
      };
      return [await down(0), await down(1)];
    });
    if (!one || one === two) throw new Error(`${path}: player 1 lit "${one}", player 2's press left it on "${two}"`);
  }
});

await check('a controller the car lists twice is one player, with A and B where it has them', async () => {
  const COPY = 'Tesla Virtual Gamepad', BY_CHROME = 'STANDARD GAMEPAD Vendor';
  // the controllers as the car lists them, how many a game may see, and whether A is on button 1
  const cars = [
    [['8BitDo Zero 2 gamepad (Vendor: 2dc8 Product: 3230)', COPY], 2, true],
    [['Microsoft Controller (Vendor: 045e Product: 0b12)', COPY], 2, false],
    [[`Microsoft Controller (${BY_CHROME}: 045e Product: 0b12)`, COPY], 1, false],
    [[`Pro Controller (${BY_CHROME}: 057e Product: 2009)`, COPY], 1, true],
  ];
  for (const [ids, seen, right] of cars) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      await context.addInitScript(([ids, copy]) => {
        const pads = ids.map((id, index) => ({ id, index, mapping: id === copy || id.includes('STANDARD GAMEPAD') ? 'standard' : '', connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: [] }));
        navigator.getGamepads = () => [...pads, null, null];
      }, [ids, COPY]);
      const p = await context.newPage();
      await p.goto(`${appsBase}/breakout/`);
      const got = await p.evaluate(() => {
        const pads = navigator.getGamepads().filter(Boolean);
        return { seen: pads.length, right: window.__frunkPad.swapped(pads.at(-1)), last: pads.at(-1).id };
      });
      if (got.seen !== seen || got.right !== right || got.last !== COPY) throw new Error(`${ids[0]}: ${JSON.stringify(got)}`);
    } finally {
      await context.close();
    }
  }
});

// The hub with one phone in it, whose buttons go to the open app as padlink.js
// passes them on: window.phone(buttons, ms). Anything evaluated in the app's own
// frame counts as a touch there, which would hide what Chrome refuses before one.
async function hubWithPhone(fn, onReady) {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 }, hasTouch: true, serviceWorkers: 'block' });
  try {
    await context.addInitScript(onReady => {
      try { localStorage.setItem('frunk.member', JSON.stringify({ pass: 'e2e', tier: 'full', kind: 'card', at: Date.now() })); } catch {}
      if (window.parent !== window) return;
      window.phone = async (b, ms = 150) => {
        const app = document.getElementById('frame');
        const send = b => app.contentWindow.postMessage({ frunk: 'pad', pads: [{ b, a: [0, 0, 0, 0], lt: 0, rt: 0 }, null, null, null] }, new URL(app.src).origin);
        send(b);
        await new Promise(r => setTimeout(r, ms));
        send(0);
        await new Promise(r => setTimeout(r, 200));
      };
      addEventListener('message', async e => { if (e.data?.frunk === 'pad-ready' && onReady) { await window.phone(1); window.early = true; } });
    }, onReady);
    await fn(await context.newPage(), context);
  } finally {
    await context.close();
  }
}

await check('a controller works in an app opened by a tap, with no touch in the app itself', async () => {
  await hubWithPhone(async p => {
    const open = async (id, module) => {
      await p.goto(base + '/');
      const here = p.waitForResponse(r => r.url().includes(module));
      await p.locator(`#grid .card[data-app="${id}"]`).first().tap();
      await here;
      await p.waitForSelector('#loading', { state: 'hidden' });
      await p.waitForTimeout(1000);
      return p.frames().find(f => f.url().includes(`/${id}/`));
    };
    const retro = await open('retro', '/_shared/padmenu.js');
    await p.evaluate(async () => { await window.phone(1 << 13); await window.phone(1 << 13); });
    const lit = await retro.evaluate(() => [...document.querySelectorAll('.game')].indexOf(document.activeElement));
    if (lit < 1) throw new Error(`Retro Console: two presses down ${lit ? 'lit nothing' : 'left the first game lit'}`);
    // Bomb Arena: the first press joins and lights Start, the second starts
    const arena = await open('bombarena', '/bombarena/app.js');
    await p.evaluate(async () => { await window.phone(1); await window.phone(1); });
    if (!await arena.evaluate(() => window.bombarena.game)) throw new Error('Bomb Arena: a phone couldn\'t press Start');
  });
});

await check('a controller pressed while a page still loads works in it', async () => {
  // Chrome tells of a controller once, at its first press in a page. Here that
  // press comes, and is let go, before the page's own script is even there.
  await hubWithPhone(async (p, context) => {
    for (const [app, script, ready, works] of [
      ['billiards', '_shared/gamepage.js', '#play', () => document.querySelector('.padlit')],
      ['fractal', 'fractal/main.js', '#info:text("zoom")', () => +document.getElementById('info').textContent.match(/zoom ([\d.]+)/)?.[1] > 1.1],
    ]) {
      const held = route => p.waitForFunction(() => window.early).then(() => route.continue());
      await p.route(`**/${script}`, held);
      await p.goto(`${base}/app/${app}`);
      const frame = () => p.frames().find(f => f.url().includes(`/${app}/`));
      await p.frameLocator('#frame').locator(ready).waitFor();
      // A zooms the fractal in; on a start screen D-pad down moves
      await p.evaluate(b => window.phone(b, 500), app === 'fractal' ? 1 : 1 << 13);
      await frame().waitForFunction(works, null, { timeout: 3000 }).catch(() => { throw new Error(`${app} never looks at the controller again`); });
      await p.unroute(`**/${script}`, held);
    }
    // the hub itself, with a real controller that Chrome told of before hub.js came
    await context.addInitScript(() => {
      window.pad = { id: 'pad', index: 0, mapping: 'standard', connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
      navigator.getGamepads = () => [window.pad];
    });
    await p.goto(base + '/');
    await p.waitForSelector('#grid .card');
    await p.evaluate(() => { window.pad.buttons[13] = { pressed: true, value: 1 }; });
    await p.waitForFunction(() => document.activeElement.closest('main'), null, { timeout: 3000 }).catch(() => { throw new Error('the hub never looks at the controller again'); });
  }, true);
});

await check('a sideways swipe along an open app\'s bar doesn\'t close it', async () => {
  await openFromHub(/^Pinball$/);
  await appFrame().locator('#play').waitFor();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', { x: 200, y: 24 });
  for (let i = 1; i <= 14; i++) { await touch('touchMove', { x: 200 + 32 * i, y: 24 }); await page.waitForTimeout(12); }
  await touch('touchEnd');
  await page.waitForTimeout(1000);
  await cdp.detach();
  if (await page.locator('#runner').isHidden()) throw new Error('it went a page back, to the hub');
});

await check('apps get their data in Safari on iOS 15, which has no AbortSignal.timeout', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  try {
    await context.addInitScript(() => { delete AbortSignal.timeout; delete AbortSignal.any; });
    // A request with a time limit fails there before it's sent. The puzzle's script runs
    // before the one that adds the function, the other two after it.
    await Promise.all([['chess', '**/api/puzzle/daily'], ['stars', '**/stars/sky.json'], ['pitstop', '**/api/places?**']].map(async ([app, data]) => {
      const p = await context.newPage();
      await p.addInitScript(() => { try { localStorage.setItem('frunk.place', JSON.stringify({ lat: 38.573, lon: -109.55, name: 'Moab', tz: 'America/Denver' })); } catch {} });
      const asked = p.waitForRequest(data, { timeout: 15000 }).catch(() => { throw new Error(`${app} never asked for its data`); });
      await p.goto(`${appsBase}/${app}/`);
      await asked;
    }));
  } finally {
    await context.close();
  }
});

await check('pinball plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.addInitScript(() => { try { localStorage.setItem('frunk.member', JSON.stringify({ pass: 'e2e', tier: 'full', kind: 'card', at: Date.now() })); } catch {} });
    await p.goto(`${appsBase}/pinball/`);
    const urls = ['/pinball/', '/pinball/app.js', '/pinball/game.js', '/pinball/physics.js', '/pinball/table.js', '/pinball/render.js',
      '/pinball/sound.js', '/_shared/members.js', '/_shared/plans.js', '/_shared/qr.js', '/_shared/inputswap.js', '/_shared/padmenu.js', '/_shared/gamepage.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('#play').click();
    await p.waitForFunction(() => window.pinball.state()?.waiting);
  } finally {
    await context.close();
  }
});

const climbing = () => page.frames().find(f => f.url().includes('/cableclimb/'));
const climbUntil = async (what, fn, ms = 10000) => {
  const read = () => climbing().evaluate(() => window.cableclimb.state());
  for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(60)) if (fn(await read())) return read();
  throw new Error(`no ${what}: ${JSON.stringify(await read())}`);
};
// the car somewhere on the mountain, at rest unless it's in the air there
const putCar = (x, y, more = {}) => climbing().evaluate(([x, y, more]) => { const g = window.cableclimb.game; Object.assign(g.car, { x, y, vx: 0, vy: 0 }); Object.assign(g, { high: y, falling: 0 }, more); }, [x, y, more]);

// opened with nothing saved: the start page reads what's kept as it opens
const freshClimb = async () => {
  await openFromHub(/^Cable Climb$/);
  await climbing().evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('frunk.cableclimb.')) localStorage.removeItem(k); });
  await openFromHub(/^Cable Climb$/);
};

await check('cable climb throws, swings and flies by touch, and by controller, and pauses', async () => {
  await freshClimb();
  const app = appFrame();
  await app.locator('[data-new=climb]').click();
  await climbUntil('car at rest', s => s && s.cable === 'off');
  await page.waitForTimeout(400);
  // a touch at a place on the mountain, in the frame's own coordinates
  const touch = (type, x, y, dx = 0) => climbing().evaluate(([type, x, y, dx]) => {
    const view = document.getElementById('view'), r = view.getBoundingClientRect(), [px, py] = x === null ? window.lastTouch : window.cableclimb.renderer.where(x, y);
    window.lastTouch = [px, py];
    view.dispatchEvent(new PointerEvent(type, { clientX: r.left + px + dx, clientY: r.top + py, pointerId: 7, pointerType: 'touch', bubbles: true, cancelable: true }));
  }, [type, x, y, dx]);
  await touch('pointerdown', -9.4, 9.6);   // the tire above the start
  const hung = await climbUntil('cable on the tire', s => s.cable === 'on');
  await climbUntil('reeling in', s => s.y > hung.y + 1);
  await touch('pointermove', null, null, 90);
  await climbUntil('a swing to the right', s => s.x > -9);
  await touch('pointerup', null, null);
  await climbUntil('letting go', s => s.cable === 'off');
  await climbing().evaluate(carPads);
  await putCar(-4.1, 3.05);
  await page.waitForTimeout(500);
  // aim up with the stick, hold A (button 1 on the Tesla copy)
  await climbing().evaluate(() => { for (const p of window.fakePads) p.axes = [0, -1, 0, 0]; });
  await page.waitForTimeout(150);
  await climbing().evaluate(() => window.hold(1, true));
  await climbUntil('cable up by controller', s => s.cable === 'on' && s.y > 4);
  // paused while hanging: it's still hanging after, with no button down
  await climbing().evaluate(() => window.press(9));
  await climbUntil('pause', s => s.paused);
  if (!(await app.locator('#pause').isVisible())) throw new Error('no pause sheet');
  await climbing().evaluate(() => { window.hold(1, false); for (const p of window.fakePads) p.axes = [0, 0, 0, 0]; });
  const at = await climbing().evaluate(() => window.cableclimb.game.time);
  await page.waitForTimeout(400);
  if (await climbing().evaluate(() => window.cableclimb.game.time) !== at) throw new Error('the game ran while paused');
  await climbing().evaluate(() => window.press(9));
  await climbUntil('resume', s => !s.paused);
  await page.waitForTimeout(300);
  await climbUntil('the cable holding on by itself', s => s.cable === 'on', 100);
  await climbing().evaluate(() => window.press(1));
  await climbUntil('a new press letting go', s => s.cable === 'off');
  await page.screenshot({ path: shots + 'cableclimb.png' });
});

await check('cable climb counts a fall, keeps the climb over a reload, tows to a checkpoint and can be won', async () => {
  await freshClimb();
  let app = appFrame();
  await app.locator('[data-new=climb]').click();
  await climbUntil('a game', s => s);
  await putCar(11.9, 60, { moved: true, best: 60, zone: 1, time: 100 });
  await climbUntil('the fall counted', s => s.falls === 1 && s.height < 3);
  if (!/^You fell 5\d m$/.test(await app.locator('#big div').textContent())) throw new Error(`says "${await app.locator('#big div').textContent()}"`);
  await app.locator('#pauseBtn').click();
  await app.locator('#quitBtn').click();
  await openFromHub(/^Cable Climb$/);
  app = appFrame();
  const go = app.locator('[data-go=climb]');
  if (!/^Continue at 0 m, 1:4\d$/.test(await go.textContent())) throw new Error(`button says "${await go.textContent()}"`);
  await go.click();
  await climbUntil('the same climb', s => s?.falls === 1 && s.best === 60 && s.zone === 1 && s.time > 100);
  // to the top
  await putCar(4, 261);
  await climbUntil('the win', s => s.won);
  await app.locator('#over').waitFor({ timeout: 10000 });
  await app.locator('#doneBtn').click();
  if (!/^Best time 1:\d\d\. Reached the top once\.$/.test(await app.locator('#recClimb').textContent())) throw new Error(`record says "${await app.locator('#recClimb').textContent()}"`);
  if (await go.isVisible()) throw new Error('a finished climb is still offered');
  // checkpoints: a fall ends at the zone's sign
  await app.locator('[data-new=safe]').click();
  await climbUntil('a second game', s => s?.mode === 'safe');
  await putCar(11.9, 60, { moved: true, best: 60, zone: 1 });
  await climbUntil('the tow to the second sign', s => s.height === 36 && Math.abs(s.x + 7.2) < 0.2);
});

await check('cable climb plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/cableclimb/`);
    const urls = ['/cableclimb/', '/cableclimb/app.js', '/cableclimb/game.js', '/cableclimb/physics.js', '/cableclimb/level.js', '/cableclimb/render.js',
      '/cableclimb/sound.js', '/_shared/inputswap.js', '/_shared/padmenu.js', '/_shared/gamepage.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('[data-new=climb]').click();
    await p.waitForFunction(() => window.cableclimb.state()?.cable === 'off');
  } finally {
    await context.close();
  }
});

// Several players at once for Bomb Arena: phones as phonepad.js shows them, and
// a controller as the car lists it (the device and its Tesla copy)
const partyPads = () => {
  const pad = (id, mapping, index) => ({ id, index, mapping, connected: true, timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
  window.party = { phone2: [pad('Phone gamepad 2 (frunk.store) (STANDARD GAMEPAD)', 'standard', 4)], phone3: [pad('Phone gamepad 3 (frunk.store) (STANDARD GAMEPAD)', 'standard', 5)], pad: [pad('raw', '', 0), pad('Tesla Virtual Gamepad', 'standard', 1)] };
  window.fakePads = [];
  window.plug = (who, on = true) => { window.fakePads = window.fakePads.filter(p => !window.party[who].includes(p)); if (on) window.fakePads.push(...window.party[who]); };
  window.hold = (who, b, on) => { for (const p of window.party[who]) Object.assign(p.buttons[b], { pressed: on, value: on ? 1 : 0 }); };
  window.press = async (who, b) => { window.hold(who, b, true); await new Promise(r => setTimeout(r, 120)); window.hold(who, b, false); await new Promise(r => setTimeout(r, 120)); };
};
const arena = () => page.frames().find(f => f.url().includes('/bombarena/'));
const arenaUntil = async (what, fn, arg, ms = 10000) => {
  try { await arena().waitForFunction(fn, arg, { timeout: ms }); }
  catch { throw new Error(`no ${what}: ${JSON.stringify(await arena().evaluate(() => window.bombarena.state()))}`); }
};

await check('bomb arena plays by touch: drives, drops a bomb, pauses', async () => {
  await openFromHub(/^Bomb Arena$/);
  await arena().evaluate(() => { localStorage.removeItem('frunk.bombarena.prefs'); location.reload(); });
  const app = appFrame();
  await app.locator('.seat.human', { hasText: 'You' }).waitFor();
  await page.screenshot({ path: shots + 'bombarena-lobby.png' });
  await app.locator('#play').click();
  await arenaUntil('round under way', () => window.bombarena.game?.phase === 'play');
  // the lot emptied, so the way is clear
  await arena().evaluate(() => { const g = window.bombarena.game; g.crate.fill(0); g.hidden.fill(0); for (const i of [1, 2, 3]) g.setSeat(i, { kind: 'human' }); });
  const touch = (type, fx, fy, id) => arena().evaluate(([type, fx, fy, id]) => {
    const f = document.getElementById('field'), r = f.getBoundingClientRect();
    f.dispatchEvent(new PointerEvent(type, { clientX: r.left + r.width * fx, clientY: r.top + r.height * fy, pointerId: id, pointerType: 'touch', bubbles: true, cancelable: true }));
  }, [type, fx, fy, id]);
  await touch('pointerdown', 0.2, 0.6, 5);
  await touch('pointermove', 0.35, 0.6, 5);
  await arenaUntil('drive to the right', () => window.bombarena.game.cars[0].x > 2);
  await touch('pointerdown', 0.8, 0.8, 6);
  await touch('pointerup', 0.8, 0.8, 6);
  await arenaUntil('bomb', () => window.bombarena.game.bombs.some(b => b.seat === 0));
  await page.screenshot({ path: shots + 'bombarena.png' });
  await touch('pointerup', 0.35, 0.6, 5);
  await arenaUntil('stop', () => window.bombarena.game.cars[0].in.x === 0);
  await app.locator('#pauseBtn').click();
  await app.locator('#pause').waitFor();
  const t = await arena().evaluate(() => window.bombarena.game.t);
  await page.waitForTimeout(400);
  if (await arena().evaluate(() => window.bombarena.game.t) !== t) throw new Error('the game ran while paused');
  await app.locator('#resumeBtn').click();
  await arenaUntil('resume', t => window.bombarena.game.t > t, t);
  // a phone that joins now takes a bot's car, not the one driven by touch
  await arena().evaluate(partyPads);
  await arena().evaluate(async () => { window.plug('phone2'); await window.press('phone2', 0); });
  await arenaUntil('phone beside the touch player', () => window.bombarena.state().seats.join() === 'screen,phone2,,');
});

await check('bomb arena seats phones by color and a controller once, and a phone takes over a bot in mid-round', async () => {
  await openFromHub(/^Bomb Arena$/);
  const app = appFrame();
  await app.locator('#play').waitFor();
  await arena().evaluate(partyPads);
  const seats = () => arena().evaluate(() => window.bombarena.state().seats.join());
  const is = async want => { for (const t = Date.now(); Date.now() - t < 4000; await page.waitForTimeout(60)) if (await seats() === want) return; throw new Error(`seats ${await seats()}, not ${want}`); };
  await is('screen,,,');
  await arena().evaluate(async () => { window.plug('pad'); await window.press('pad', 1); });
  await is('pad1,,,');   // in the seat the screen gave up, and only once
  await arena().evaluate(async () => { window.plug('phone2'); await window.press('phone2', 0); });
  await is('pad1,phone2,,');
  // its press only took the seat. The next one is on Start
  if (await arena().evaluate(() => window.bombarena.game)) throw new Error('joining started the match');
  await arena().evaluate(() => window.press('phone2', 0));
  await arenaUntil('match', () => window.bombarena.game?.phase === 'play');
  await arena().evaluate(() => { const g = window.bombarena.game; g.crate.fill(0); g.hidden.fill(0); window.hold('pad', 13, true); window.hold('phone2', 14, true); });
  await arenaUntil('both cars moving', () => { const [a, b] = window.bombarena.game.cars; return a.y > 1 && b.x < 11; });
  await arena().evaluate(() => { window.hold('pad', 13, false); window.hold('phone2', 14, false); });
  await arena().evaluate(async () => { window.plug('phone3'); await window.press('phone3', 0); });
  await is('pad1,phone2,phone3,');
  if (!(await arena().evaluate(() => window.bombarena.game.cars[2].human))) throw new Error('the bot still drives');
  await page.screenshot({ path: shots + 'bombarena-phones.png' });
  // gone: a bot drives on. Back: its own car again
  await arena().evaluate(() => window.plug('phone3', false));
  await is('pad1,phone2,,');
  if (!(await arena().evaluate(() => window.bombarena.game.cars[2].bot))) throw new Error('nobody drives');
  await arena().evaluate(async () => { window.plug('phone3'); await window.press('phone3', 0); });
  await is('pad1,phone2,phone3,');
  await arena().evaluate(() => window.press('phone2', 9));
  await app.locator('#pause').waitFor();
  await arena().evaluate(() => window.press('pad', 9));
  await app.locator('#pause').waitFor({ state: 'hidden' });
});

await check('bomb arena plays a match to the end and counts it', async () => {
  await openFromHub(/^Bomb Arena$/);
  const app = appFrame();
  await arena().evaluate(() => localStorage.removeItem('frunk.bombarena.stats'));
  await app.locator('[data-key="wins:3"]').click();
  await app.locator('[data-key="arena:all"]').click();
  await app.locator('#play').click();
  for (let round = 1; round <= 3; round++) {
    await arenaUntil(`round ${round}`, n => window.bombarena.game.round === n && window.bombarena.game.phase === 'play', round, 12000);
    // everyone but the player caught in a fire
    await arena().evaluate(() => { const g = window.bombarena.game; g.cars[0].safe = 9999; for (const c of g.cars.slice(1)) { c.shield = false; g.flame[g.cellOf(c)] = 9; g.flameSeat[g.cellOf(c)] = 0; } });
    if (round < 3) await app.locator('#round').waitFor();
  }
  await app.locator('#over').waitFor();
  if (!/Amber wins the match/.test(await app.locator('#overTitle').textContent())) throw new Error(await app.locator('#overTitle').textContent());
  await page.screenshot({ path: shots + 'bombarena-over.png' });
  const stats = await arena().evaluate(() => JSON.parse(localStorage.getItem('frunk.bombarena.stats')));
  if (stats?.matches !== 1 || stats.won !== 1) throw new Error(`counted ${JSON.stringify(stats)}`);
  await app.locator('#doneBtn').click();
  await app.locator('#record', { hasText: '1 match' }).waitFor();
});

await check('bomb arena plays offline after one visit', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 } });
  try {
    const p = await context.newPage();
    await p.goto(`${appsBase}/bombarena/`);
    const urls = ['/bombarena/', ...['app', 'arena', 'bot', 'game', 'render', 'sound'].map(n => `/bombarena/${n}.js`),
      '/_shared/members.js', '/_shared/plans.js', '/_shared/qr.js', '/_shared/gamepage.js', '/_shared/phonepad.js', '/sw-register.js'];
    for (let tries = 0; ; tries++) {
      const missing = await p.evaluate(async urls => {
        const hits = await Promise.all(urls.map(url => caches.match(url)));
        return urls.filter((_, i) => !hits[i]);
      }, urls);
      if (!missing.length) break;
      if (tries === 120) throw new Error(`not cached: ${missing}`);
      await p.waitForTimeout(250);
    }
    await context.setOffline(true);
    await p.reload();
    await p.locator('#play').click();
    await p.waitForFunction(() => window.bombarena.game?.phase === 'play');
  } finally {
    await context.close();
  }
});

await check('flight simulator flies by touch, controller and phone, and pauses', async () => {
  await openFromHub(/^Flight Simulator$/);
  const frame = () => page.frames().find(f => f.url().includes('/flight/'));
  const app = appFrame();
  const stats = () => frame().evaluate(() => window.flightStats());
  const until = async (what, fn, ms = 30000) => {
    for (const t = Date.now(); Date.now() - t < ms; await page.waitForTimeout(100)) if (await fn(await stats())) return;
    throw new Error(`no ${what}: ${JSON.stringify(await stats())}`);
  };
  await frame().waitForFunction(() => window.flightStats);
  await app.locator('#quick button', { hasText: 'Hornet' }).tap();
  await until('flight ready', s => s.phase === 'ready', 90000);
  await app.locator('#readyGo').tap();
  await until('flight', s => s.phase === 'flying' && s.state.time > 0.5);
  // touch: the stick held to the right, then the throttle's top
  const stick = await app.locator('#stick').boundingBox();
  const x = stick.x + stick.width / 2, y = stick.y + stick.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 50, y, { steps: 3 });
  await until('roll by touch', s => s.mode === 'touch' && s.axes[0] > 0.4);
  await page.mouse.up();
  await until('stick back in the middle', s => s.axes[0] === 0);
  await app.locator('#throttle').click({ position: { x: 30, y: 6 } });
  await until('afterburner', s => s.throttle > 0.95 && s.state.burning);
  await page.screenshot({ path: shots + 'flight.png' });
  // controller: the first press only swaps the controls over
  await frame().evaluate(carPads);
  await page.waitForTimeout(300);
  await frame().evaluate(() => window.press(2));
  await until('controller mode', s => s.mode === 'pad');
  if (await app.locator('#touch').isVisible()) throw new Error('the touch controls stayed');
  await frame().evaluate(() => { for (const p of window.fakePads) p.axes[0] = -0.8; });
  await until('roll by controller', s => s.axes[0] < -0.4);
  await frame().evaluate(() => { for (const p of window.fakePads) p.axes[0] = 0; });
  await frame().evaluate(() => window.press(9));
  await until('pause by Start', s => s.phase === 'paused' && !s.live);
  const { time } = (await stats()).state;
  await page.waitForTimeout(600);
  if ((await stats()).state.time !== time) throw new Error('time went on while paused');
  await app.locator('#resume').click();
  await until('flight after the pause', s => s.phase === 'flying' && s.state.time > time);
  // a phone, as the hub passes its stick on
  const phone = a => page.evaluate(a => {
    const app = document.getElementById('frame');
    app.contentWindow.postMessage({ frunk: 'pad', pads: [{ b: 0, a, lt: 0, rt: 0 }, null, null, null] }, new URL(app.src).origin);
  }, a);
  await frame().evaluate(() => { delete window.fakePads; });
  for (let i = 0; i < 100 && (await stats()).axes[0] < 0.4; i++) { await phone([0.8, 0, 0, 0]); await page.waitForTimeout(100); }
  if ((await stats()).axes[0] < 0.4) throw new Error(`the phone's stick did nothing: ${JSON.stringify(await stats())}`);
  await phone([0, 0, 0, 0]);
});

await check('flight simulator flies offline after one flight', async () => {
  const context = await browser.newContext({ viewport: { width: 773, height: 601 }, hasTouch: true });
  try {
    const p = await context.newPage();
    const fly = async () => {
      await p.locator('#quick button', { hasText: 'Cessna' }).click();
      await p.waitForFunction(() => window.flightStats().phase === 'ready', null, { timeout: 90000 });
      await p.locator('#readyGo').click();
      await p.waitForFunction(() => window.flightStats().state?.time > 0.3, null, { timeout: 30000 });
    };
    await p.goto(`${appsBase}/flight/`);
    await fly();
    await untilCached(p, '/flight/', ...['flight.js', 'planes.js', 'glstate.js', 'engine/flight.js', 'engine/flight.wasm', 'engine/flight.data.gz'].map(n => `/flight/${n}`),
      ...['members.js', 'plans.js', 'qr.js', 'gamepage.js', 'engine.js', 'inputswap.js', 'phonepad.js'].map(n => `/_shared/${n}`));
    await context.setOffline(true);
    await p.reload();
    await fly();
  } finally {
    await context.close();
  }
});

await check('no console or page errors', async () => {
  // headless Chrome may log a GPU stall warning for readPixels; ignore those
  const real = errors.filter(e => !/GPU stall|swiftshader/i.test(e));
  if (real.length) throw new Error(real.join('\n     '));
});

await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
console.log(`screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
