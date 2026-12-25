// End-to-end check of the phone controller: a car page (the hub at the
// Model 3 browser viewport) and phone pages, in the system Chrome through
// playwright-core, against its own dev server on ports 5273/5274.
//
//   node tools/test-pad.mjs
//
// The phone pages drive pad/link.js directly; the controller page's own
// buttons are covered by its own checks at the end (pad/index.html).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const HUB = 'http://localhost:5273';
const shots = new URL('../.e2e/pad/', import.meta.url).pathname;
mkdirSync(shots, { recursive: true });

const server = spawn(process.execPath, ['tools/dev.mjs'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, HUB_PORT: '5273', APPS_PORT: '5274', FRUNK_FAKE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });
const stop = () => { try { server.kill(); } catch {} };
process.on('exit', stop);

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}
for (let i = 0; !/hub: /.test(serverLog); i++) { if (i > 100) throw new Error(`dev server: ${serverLog}`); await sleep(100); }

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
let failed = 0;
let checks = 0;
async function check(name, fn) {
  checks++;
  const from = Date.now();
  try { await fn(); console.log(`ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`); }
  catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message.split('\n')[0]}`);
    await car.screenshot({ path: `${shots}fail-${checks}.png` }).catch(() => {});
  }
}

async function newCar(clock) {
  const ctx = await browser.newContext({ viewport: { width: 773, height: 601 }, deviceScaleFactor: 1, hasTouch: true });
  // a Full member on the car, so Freedoom opens
  await ctx.addInitScript(() => {
    try { if (/5274/.test(location.host)) localStorage.setItem('frunk.member', JSON.stringify({ pass: 'e2e', tier: 'full', kind: 'card', at: Date.now() })); } catch {}
  });
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  page.on('pageerror', e => console.log('car page error:', e.message));
  await page.goto(HUB);
  return page;
}
const car = await newCar();

// The car's sheet opened, and the code on it
async function showCode(car) {
  await car.click('#padBtn');
  return (await until(async () => (await car.textContent('#padCode')).match(/^\d{3} \d{3}$/)?.[0], 10000, 'code')).replace(' ', '');
}

// A phone page on the hub's origin running pad/link.js, its callbacks noted in window.pad
async function phone(code) {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => {
    window.peers = [];
    window.RTCPeerConnection = class extends RTCPeerConnection { constructor(...a) { super(...a); window.peers.push(this); } };
  });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('phone page error:', e.message));
  await p.goto(`${HUB}/terms/`);
  const from = Date.now();
  const join = code => p.evaluate(async code => {
    const { connectPad } = await import('/pad/link.js');
    const pad = window.pad = { statuses: [], hello: null, rtt: null };
    pad.link = connectPad(code, {
      onStatus: (s, info) => pad.statuses.push(info.reason ? `${s}:${info.reason}` : s),
      onHello: h => { pad.hello = h; },
      onRtt: ms => { pad.rtt = ms; },
    });
  }, code);
  await join(code);
  return { ctx, page: p, from, join, status: () => p.evaluate(() => window.pad.statuses.at(-1)), send: s => p.evaluate(s => window.pad.link.send(s), s) };
}

// A phone put away: its page out of view, and its connection gone with it (as
// a locked iPhone's is). It tries nothing until it's back in view.
const view = (p, visible) => p.page.evaluate(visible => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') });
  document.dispatchEvent(new Event('visibilitychange'));
}, visible);
async function putAway(p) {
  await view(p, false);
  await p.page.evaluate(() => window.peers.forEach(pc => pc.close()));
}
const timesBack = p => p.page.evaluate(() => window.pad.statuses.filter(s => s === 'reconnecting').length);

// The phone pads a page (or frame) sees, as plain data
const padsIn = target => target.evaluate(() => [...navigator.getGamepads()].filter(Boolean)
  .filter(p => p.id.includes('frunk.store')).map(p => ({ id: p.id, index: p.index, mapping: p.mapping, b: p.buttons.map(b => b.pressed ? 1 : 0).join(''), a: p.axes.map(v => Math.round(v * 100) / 100) })));

let code, p1, p2;

// Checks with pages of their own, run beside the ones below, which follow one
// car and its phones from step to step
const apart = [
check('a phone put away comes back minutes later, with the code long gone; a stranger does not get in', async () => {
  const car = await newCar(true);
  const code = await showCode(car);
  const p = await phone(code);
  await until(async () => (await p.status()) === 'connected', 15000, 'connected');
  await car.click('#padClose');
  for (const minutes of [5, 30]) {
    await putAway(p);
    await sleep(500);
    for (let i = 0; i < minutes; i += 5) { await car.clock.fastForward(5 * 60e3); await sleep(300); }
    if (await p.status() === 'connected') throw new Error('the phone was never away');
    const from = Date.now();
    await view(p, true);
    await until(async () => (await p.status()) === 'connected', 12000, `the phone back after ${minutes} minutes`);
    console.log(`     back after ${minutes} minutes away: ${Date.now() - from} ms`);
    if ((await p.page.evaluate(() => window.pad.hello.slot)) !== 0) throw new Error('not player 1 any more');
  }
  await putAway(p);
  await car.clock.fastForward(2 * 60e3);
  const stranger = await phone(code);
  await sleep(4000);
  if (await stranger.status() !== 'joining') throw new Error(`a phone the car never saw: ${await stranger.status()}`);
  await car.click('#padBtn');
  await until(async () => (await stranger.status()) === 'connected', 8000, 'let in once the code shows');
  await Promise.all([p.ctx.close(), stranger.ctx.close(), car.context().close()]);
}),
check('a phone that goes away keeps its controller for a minute, then the car says it left', async () => {
  const car = await newCar(true);
  await car.evaluate(() => {
    window.peers = [];
    window.RTCPeerConnection = class extends RTCPeerConnection { constructor(...a) { super(...a); window.peers.push(this); } };
  });
  const outcomes = [];
  car.on('request', r => { if (r.url().includes('op=report')) outcomes.push(JSON.parse(r.postData()).outcome); });
  const p = await phone(await showCode(car));
  await until(async () => (await p.status()) === 'connected', 15000, 'connected');
  const here = async () => (await padsIn(car)).length > 0;
  await p.send({ buttons: 1 << 13, axes: [0, 0, 0, 0] });   // a page sees a controller from its first press on
  await until(here, 3000, 'its controller');
  await p.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await sleep(300);
  await putAway(p);
  await until(() => car.evaluate(() => window.peers[0].connectionState === 'failed'), 40000, 'the browser to call the connection dead');
  await sleep(300);
  if (!await here()) throw new Error('its controller went with the connection');
  await car.clock.fastForward(35e3);
  if (!await here()) throw new Error('its controller went before the minute was over');
  await car.clock.fastForward(12e3);
  await until(async () => !await here(), 3000, 'its controller to go');
  if (!/left/.test(await car.textContent('#padToast'))) throw new Error('nobody was told');
  if (outcomes.at(-1) !== 'dropped') throw new Error(`the summary says ${outcomes.join(', ')}`);
  await Promise.all([p.ctx.close(), car.context().close()]);
}),
check('a phone back in view keeps a working connection, and replaces a dead one', async () => {
  const car = await newCar();
  const p = await phone(await showCode(car));
  await until(async () => (await p.status()) === 'connected', 15000, 'connected');
  await view(p, false);
  await sleep(300);
  await view(p, true);
  await sleep(3000);
  if (await timesBack(p)) throw new Error('it dropped a connection that worked');
  // dead, with nobody having said so: what the phone sends goes nowhere
  await view(p, false);
  await p.page.evaluate(() => { const real = RTCDataChannel.prototype.send; const old = window.peers.length; RTCDataChannel.prototype.send = function (d) { if (window.peers.length > old) real.call(this, d); }; });
  await view(p, true);
  const from = Date.now();
  await until(async () => await timesBack(p) && (await p.status()) === 'connected', 10000, 'a new connection');
  console.log(`     a dead connection replaced in ${Date.now() - from} ms`);
  await Promise.all([p.ctx.close(), car.context().close()]);
}),
check('a phone with its rotation locked: the controller on its side', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('phone page error:', e.message));
  await p.goto(`${HUB}/pad/?demo=1#r=123456&l=en`);
  await p.locator('#turn').waitFor({ state: 'visible', timeout: 10000 });
  await p.screenshot({ path: `${shots}locked.png` });
  await p.tap('#turn');
  await p.waitForTimeout(400);
  await p.screenshot({ path: `${shots}turned.png` });
  const cdp = await ctx.newCDPSession(p);
  const touch = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const mid = async sel => { const b = await p.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  // up on the controller is towards the screen's right edge, right is towards its bottom
  const [x, y] = await mid('.controls:not([hidden]) .ls');
  await touch('touchStart', [x, y]);
  await touch('touchMove', [x + 60, y]);
  let last = await p.evaluate(() => window.__pad.last);
  if (last.axes[1] > -0.9 || Math.abs(last.axes[0]) > 0.1) throw new Error(`up gives ${last.axes}`);
  await touch('touchMove', [x, y + 60]);
  last = await p.evaluate(() => window.__pad.last);
  if (last.axes[0] < 0.9 || Math.abs(last.axes[1]) > 0.1) throw new Error(`right gives ${last.axes}`);
  await p.screenshot({ path: `${shots}turned-stick.png` });
  // the knob is drawn under the thumb
  const [kx, ky] = await mid('.controls:not([hidden]) .ls .knob');
  if (Math.hypot(kx - x, ky - y - 60) > 6) throw new Error(`knob at ${kx},${ky}, thumb at ${x},${y + 60}`);
  await touch('touchEnd');
  const a = await mid('.controls:not([hidden]) .fb.a');
  await touch('touchStart', a);
  if (!((await p.evaluate(() => window.__pad.last)).buttons & 1)) throw new Error('A not pressed');
  await touch('touchEnd');
  await p.evaluate(() => window.__pad.hello({ layout: 'dpad' }));
  const [dx, dy] = await mid('.dpad');
  await touch('touchStart', [dx + 60, dy]);
  if ((await p.evaluate(() => window.__pad.last)).buttons !== 1 << 12) throw new Error('D-pad up is not up');
  await touch('touchEnd');
  await p.tap('#more');
  await p.screenshot({ path: `${shots}turned-menu.png` });
  await p.tap('#invite');
  if (await p.evaluate(() => window.__pad.invites) !== 1 || await p.isVisible('#sheet')) throw new Error('Show code did nothing');
  await ctx.close();
}),
check('a game that wants a controller offers the phone when there is none', async () => {
  const ctx = await browser.newContext({ viewport: { width: 773, height: 601 }, deviceScaleFactor: 1, hasTouch: true });
  const c = await ctx.newPage();
  await c.goto(HUB);
  await c.waitForSelector('#grid .card');
  await c.evaluate(() => document.querySelector('#grid .card[data-app="keen1"]').click());
  await c.waitForSelector('#padOffer', { state: 'visible', timeout: 15000 });
  await c.screenshot({ path: `${shots}offer.png` });
  await c.click('#padOfferGo');
  await until(async () => /^\d{3} \d{3}$/.test(await c.textContent('#padCode')), 10000, 'code');
  if (await c.isVisible('#padOffer')) throw new Error('the note stayed');
  await c.click('#padClose');
  await c.click('#home');
  // a touch game says nothing
  await c.evaluate(() => document.querySelector('#grid .card[data-app="breakout"]').click());
  await c.waitForSelector('#loading', { state: 'hidden' });
  await c.waitForTimeout(500);
  if (await c.isVisible('#padOffer')) throw new Error('offered over a touch game');
  await ctx.close();
}),
check('Freedoom (an SDL engine) plays with the phone', async () => {
  const car = await newCar();
  const p1 = await phone(await showCode(car));
  await until(async () => (await p1.status()) === 'connected', 15000, 'connected');
  await car.click('#padClose');
  await car.evaluate(() => document.querySelector('#grid .card[data-app="doom"]').click());
  const frame = await until(async () => car.frames().find(f => f !== car.mainFrame() && f.url().includes('/doom/')), 10000, 'Freedoom frame');
  await frame.waitForLoadState('load');
  const hold = async (b, ms = 150) => { await p1.send({ buttons: 1 << b, axes: [0, 0, 0, 0] }); await sleep(ms); await p1.send({ buttons: 0, axes: [0, 0, 0, 0] }); await sleep(500); };
  // the game list, by phone: the first press lights a game, the next starts the lit one
  await sleep(1000);
  await hold(0);
  const lit = await frame.evaluate(() => document.activeElement?.textContent || '');
  if (!/Phase 1|Continue/.test(lit)) throw new Error(`first press lit "${lit.trim().slice(0, 40)}"`);
  await hold(0);
  await frame.locator('#fps').filter({ hasText: /fps/ }).waitFor({ timeout: 90000 });
  const canvas = frame.locator('#canvas');
  // the phone's A opens the menu and picks New Game, the episode and the skill
  for (let i = 0; i < 4; i++) await hold(0);
  await until(async () => ((await frame.locator('#player').getAttribute('data-state')) & 15) === 1, 5000, 'a level (A on the phone picks in the menus)');
  await sleep(1500);   // the screen melts into the level
  const level = await canvas.screenshot();
  // left stick forward walks
  await p1.send({ buttons: 0, axes: [0, -1, 0, 0] });
  await sleep(1200);
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  if ((await canvas.screenshot()).equals(level)) throw new Error('walking forward changed nothing');
  await car.screenshot({ path: `${shots}doom.png` });
  await car.click('#home');
  await until(() => car.isHidden('#runner'), 5000, 'closed');
}),
check('Bomb Arena: two phones join by a press, in their own colors, and drive', async () => {
  const car = await newCar();
  const code = await showCode(car);
  const [p1, p2] = [await phone(code), await phone(code)];
  for (const p of [p1, p2]) await until(async () => (await p.status()) === 'connected', 15000, 'connected');
  await car.click('#padClose');
  await car.evaluate(() => document.querySelector('#grid .card[data-app="bombarena"]').click());
  const frame = await until(async () => car.frames().find(f => f !== car.mainFrame() && f.url().includes('/bombarena/')), 10000, 'the app');
  await frame.locator('#play').waitFor();
  const none = { buttons: 0, axes: [0, 0, 0, 0] };
  const tap = async (p, b) => { await p.send({ buttons: 1 << b, axes: [0, 0, 0, 0] }); await sleep(150); await p.send(none); await sleep(250); };
  const state = () => frame.evaluate(() => window.bombarena.state());
  const slot = await p2.page.evaluate(() => window.pad.hello.slot), first = await p1.page.evaluate(() => window.pad.hello.slot);
  await tap(p2, 1);
  await tap(p1, 0);
  await until(async () => { const s = (await state()).seats; return s[slot] === `phone${slot + 1}` && s[first] === `phone${first + 1}`; }, 4000, 'both seated by number');
  await tap(p2, 0);   // Start is lit
  await until(async () => (await state()).phase === 'play', 8000, 'the match');
  const spot = i => frame.evaluate(i => { const c = window.bombarena.game.cars[i]; return [c.x, c.y].join(); }, i);
  const was = await spot(slot);
  for (const dir of [12, 13, 14, 15]) { await p2.send({ buttons: 1 << dir, axes: [0, 0, 0, 0] }); await sleep(200); if (await spot(slot) !== was) break; }
  await p2.send(none);
  if (await spot(slot) === was) throw new Error('the D-pad drives nothing');
  await car.screenshot({ path: `${shots}bombarena.png` });
  // the code over a match pauses it
  await p1.page.evaluate(() => window.pad.link.invite());
  await until(() => car.isVisible('#padSheet'), 3000, 'sheet');
  await until(async () => (await state()).paused, 3000, 'pause under the sheet');
  // and its own button opens the sheet
  await car.click('#padClose');
  await frame.locator('#phonesBtn2').click();
  await until(() => car.isVisible('#padSheet'), 3000, "the sheet by the game's button");
  await car.click('#padClose');
  await car.context().close();
}),
check('a wrong digit in the middle of a typed code can be typed over', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.goto(`${HUB}/pad/`);
  await p.locator('#code').focus();
  await p.keyboard.type('124456');
  await p.evaluate(() => document.getElementById('code').setSelectionRange(3, 3));
  await p.keyboard.press('Backspace');
  await p.keyboard.type('3');
  const got = await p.inputValue('#code');
  if (got !== '123 456') throw new Error(`124456 with its third digit changed to 3 became ${got}`);
  await ctx.close();
}),
check('the real phone page: scan link, connect, thumb on A', async () => {
  const car = await newCar();
  const code = await showCode(car);
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('phone page error:', e.message));
  await p.goto(`${HUB}/pad/#r=${code}&l=en`);
  const a = p.locator('.controls:not([hidden]) .btn.fb.a');
  await a.waitFor({ state: 'visible', timeout: 20000 });
  await until(() => p.evaluate(() => /P\d/.test(document.body.innerText)), 15000, 'player chip');
  await car.click('#padClose');   // or A would only close the sheet
  const box = await a.boundingBox();
  const cdp = await ctx.newCDPSession(p);
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  const mine = async () => (await padsIn(car)).find(x => /Phone gamepad 1 /.test(x.id));
  await until(async () => (await mine())?.b[0] === '1', 3000, 'A held on the car');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(async () => (await mine())?.b[0] === '0', 3000, 'A let go on the car');
  await p.screenshot({ path: `${shots}phone.png` });

  // the code scanned again opens a second tab: the same player, and the first tab stops
  const chip = q => q.evaluate(() => document.getElementById('st-player').textContent);
  const player = await chip(p);
  const p2nd = await ctx.newPage();
  await p2nd.goto(`${HUB}/pad/#r=${code}&l=en`);
  await until(() => p2nd.isVisible('#pad'), 20000, 'second tab connected');
  await until(async () => (await chip(p2nd)) === player, 5000, `${player} in the second tab`);
  await until(() => p.isVisible('#join-error'), 10000, 'the first tab stopping');
  if (!/another tab/.test(await p.textContent('#join-error'))) throw new Error(await p.textContent('#join-error'));
  await sleep(3000);
  if (!(await p2nd.isVisible('#pad')) || await p2nd.isVisible('#reconnect')) throw new Error('the tabs fight over the car');
  await ctx.close();
}),
];

await check('car shows a code and QR on Phone controller', async () => {
  code = await showCode(car);
  await until(() => car.$('#padQr img, #padQr canvas'), 5000, 'QR');
  const link = await car.getAttribute('#padQr a', 'href');
  if (!link.includes(`/pad/#r=${code}`)) throw new Error(`QR link ${link}`);
  await car.screenshot({ path: `${shots}sheet.png` });
});

await check('phone joins as player 1', async () => {
  p1 = await phone(code);
  await until(async () => (await p1.status()) === 'connected', 15000, 'connected');
  console.log(`     connected in ${Date.now() - p1.from} ms (local)`);
  const hello = await p1.page.evaluate(() => window.pad.hello);
  if (hello?.slot !== 0 || hello.layout !== 'stick') throw new Error(JSON.stringify(hello));
  await until(() => car.evaluate(() => document.querySelectorAll('#padList li').length === 1), 5000, 'listed on car');
  await until(() => p1.page.evaluate(() => window.pad.rtt != null), 5000, 'rtt');
});

await check('A on the phone closes the sheet, and that press goes no further', async () => {
  if (!/Press A/.test(await car.textContent('#padEmpty'))) throw new Error('no word on how to start');
  await p1.send({ buttons: 1, axes: [0, 0, 0, 0] });
  await until(() => car.isHidden('#padSheet'), 3000, 'sheet closed');
  await sleep(300);
  if ((await padsIn(car)).some(p => p.b.includes('1'))) throw new Error('the press reached the hub');
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await sleep(200);
  if (!(await car.isHidden('#runner'))) throw new Error('it opened an app');
});

await check('car hub sees a standard gamepad that follows the phone', async () => {
  // like a real controller in Chrome, it shows up in a page at its first press there
  await sleep(500);
  if ((await padsIn(car)).length) throw new Error('pad listed before any press');
  const t0 = Date.now();
  await p1.send({ buttons: 1 << 6 | 1 << 7, axes: [0.5, -1, 0, 0], lt: 1, rt: 1 });
  await until(async () => (await padsIn(car))[0]?.b.startsWith('00000011'), 3000, 'LT and RT pressed');
  const [after] = await padsIn(car);
  if (after.mapping !== 'standard' || after.index !== 0) throw new Error(JSON.stringify(after));
  if (/[xwhmrv]/.test(after.id[10])) throw new Error(`SDL would take "${after.id}" for a desktop driver's pad (phonepad.js)`);
  if (after.a[0] !== 0.5 || after.a[1] !== -1) throw new Error(`axes ${after.a}`);
  console.log(`     press seen on the car after ${Date.now() - t0} ms (local)`);
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await until(async () => !(await padsIn(car))[0]?.b.includes('1'), 3000, 'released');
});

await check('phone D-pad moves the hub focus', async () => {
  const at = () => car.evaluate(() => { const n = document.activeElement; return `${n?.closest('.shelf')?.dataset.shelf}/${n?.dataset.app}`; });
  const before = await at();
  for (let i = 0; i < 2; i++) {
    await p1.send({ buttons: 1 << 13, axes: [0, 0, 0, 0] });
    await sleep(120);
    await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
    await sleep(200);
  }
  await until(() => car.evaluate(() => !!document.activeElement?.closest('main')), 3000, 'focus in the app list');
  if (await at() === before) throw new Error('focus did not move');
});

const press = async (p, ...bits) => {
  await p.send({ buttons: bits.reduce((b, i) => b | 1 << i, 0), axes: [0, 0, 0, 0] });
  await sleep(150);
  await p.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await sleep(150);
};
const chip = () => car.evaluate(() => document.querySelector('#filters [aria-pressed="true"]').textContent);

await check('shoulder buttons go through the categories', async () => {
  await press(p1, 5);
  if (await chip() !== 'Games') throw new Error(`RB picked ${await chip()}`);
  await press(p1, 4);
  if (await chip() !== 'All') throw new Error(`LB picked ${await chip()}`);
});

await check('open app gets the pad in its frame; phone is told the app', async () => {
  await car.evaluate(() => document.querySelector('#grid .card[data-app="breakout"]').click());
  const frame = await until(async () => car.frames().find(f => f !== car.mainFrame() && f.url().includes('/breakout/')), 10000, 'app frame');
  await frame.waitForLoadState('load');
  await sleep(800);
  { const early = await padsIn(frame); if (early.length) throw new Error(`pad listed in the app before any press: ${JSON.stringify(early)}`); }
  await frame.evaluate(() => { window.connects = 0; addEventListener('gamepadconnected', () => window.connects++); });
  await p1.send({ buttons: 1, axes: [0, 0, 0, 0] });
  await until(async () => (await padsIn(frame))[0]?.b.startsWith('1'), 3000, 'A in frame');
  if (await frame.evaluate(() => window.connects) !== 1) throw new Error('no gamepadconnected in the app');
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await until(() => p1.page.evaluate(() => window.pad.hello?.app === 'Brick Breaker'), 5000, 'app name on phone');
});

await check('"Add a player" on the phone shows the code over the open app', async () => {
  await p1.page.evaluate(() => window.pad.link.invite());
  await until(() => car.isVisible('#padSheet'), 3000, 'sheet');
  await until(async () => /^\d{3} \d{3}$/.test(await car.textContent('#padCode')), 5000, 'code');
  if (await car.isHidden('#runner')) throw new Error('the app was closed');
  await car.screenshot({ path: `${shots}invite.png` });
  await press(p1, 0);
  await until(() => car.isHidden('#padSheet'), 3000, 'sheet closed');
  if (await car.evaluate(() => document.activeElement?.id) !== 'frame') throw new Error('the app did not get the keys back');
});

await check('Select and Start held close the app; tapped, they do not', async () => {
  await press(p1, 8, 9);
  await sleep(300);
  if (await car.isHidden('#runner')) throw new Error('a tap closed it');
  await p1.send({ buttons: 1 << 8 | 1 << 9, axes: [0, 0, 0, 0] });
  await until(() => car.isHidden('#runner'), 4000, 'runner hidden');
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await car.evaluate(() => document.querySelector('#grid .card[data-app="breakout"]').click());
  await until(() => car.isVisible('#runner'), 3000, 'the app again');
  await until(() => p1.page.evaluate(() => window.pad.hello?.app === 'Brick Breaker'), 5000, 'app name on phone');
});

await check('phone Apps button closes the app', async () => {
  await p1.page.evaluate(() => window.pad.link.home());
  await until(() => car.isHidden('#runner'), 5000, 'runner hidden');
});

await check('a second phone is player 2, and removing it tells the phone', async () => {
  await car.click('#padBtn');
  p2 = await phone(code);
  await until(async () => (await p2.status()) === 'connected', 15000, 'connected');
  const hello = await p2.page.evaluate(() => window.pad.hello);
  if (hello?.slot !== 1) throw new Error(JSON.stringify(hello));
  await p2.send({ buttons: 2, axes: [0, 0, 0, 0] });
  await p2.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await until(async () => (await padsIn(car)).length === 2, 5000, 'two pads');
  await car.screenshot({ path: `${shots}two-phones.png` });
  // a slow tap: the list mustn't be drawn anew under the finger as the phones' times come in
  await car.click('#padList li:nth-child(2) .pad-remove', { delay: 1300 });
  await until(async () => (await p2.status()) === 'closed:kicked', 5000, 'kicked');
  await until(async () => (await padsIn(car)).length === 1, 5000, 'one pad again');
  // removed by mistake: the same phone scans the same code, and is in again
  await p2.join(code);
  await until(async () => (await p2.status()) === 'connected', 15000, 'the removed phone back');
  // removed while it was put away, it's told so when it comes back by itself
  await putAway(p2);
  await until(() => car.evaluate(() => /Reconnecting/.test(document.querySelector('#padList li:nth-child(2)')?.textContent)), 5000, 'shown as away');
  await car.click('#padList li:nth-child(2) .pad-remove');
  await sleep(500);
  await view(p2, true);
  await until(async () => (await p2.status()) === 'closed:kicked', 8000, 'told it was removed');
  await car.click('#padClose');
});

await check('a phone that vanishes mid-press lets go', async () => {
  const p3 = await phone(code);
  await until(async () => (await p3.status()) === 'connected', 15000, 'connected');
  await p3.send({ buttons: 1 << 2, axes: [0, 0, 0, 0] });
  await until(async () => (await padsIn(car)).length === 2, 5000, 'two pads');
  await until(async () => (await padsIn(car)).some(p => p.b[2] === '1'), 3000, 'X held');
  await p3.ctx.close();   // no goodbye: like a phone losing its signal
  await until(async () => !(await padsIn(car)).some(p => p.b.includes('1')), 3000, 'X let go');
});

await check('phones come back after the car page reloads, each the same player', async () => {
  await car.click('#padBtn');
  // the phone that vanished keeps its place for a minute, so this one is not always player 2
  const other = await phone(code);
  await until(async () => (await other.status()) === 'connected', 15000, 'connected');
  const was = await other.page.evaluate(() => window.pad.hello.slot);
  await car.click('#padClose');
  // the first phone is held back, so the other is the first to be answered
  await p1.ctx.setOffline(true);
  await car.reload();
  const back = async p => (await p.status()) === 'connected' && (await p.page.evaluate(() => window.pad.statuses.includes('reconnecting')));
  await until(() => back(other), 30000, 'the other phone reconnected');
  await p1.ctx.setOffline(false);
  await until(() => back(p1), 40000, 'reconnected');
  for (const [p, slot] of [[p1, 0], [other, was]]) {
    const hello = await p.page.evaluate(() => window.pad.hello);
    if (hello?.slot !== slot) throw new Error(`player ${slot + 1} came back as ${JSON.stringify(hello)}`);
  }
  await other.page.evaluate(() => window.pad.link.close());
  await p1.send({ buttons: 1, axes: [0, 0, 0, 0] });
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await until(async () => (await padsIn(car)).length >= 1, 5000, 'pad after reload');
});

await check('a wrong code is refused', async () => {
  const bad = await phone(code === '000000' ? '000001' : '000000');
  await until(async () => (await bad.status()) === 'failed:expired', 10000, 'failed:expired');
  await bad.ctx.close();
});

await Promise.all(apart);
await browser.close();
stop();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
