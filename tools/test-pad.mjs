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
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message.split('\n')[0]}`);
    await car?.screenshot({ path: `${shots}fail-${checks}.png` }).catch(() => {});
  }
}

const carCtx = await browser.newContext({ viewport: { width: 773, height: 601 }, deviceScaleFactor: 1, hasTouch: true });
// a Full member on the car, so Freedoom opens
await carCtx.addInitScript(() => {
  try { if (/5274/.test(location.host)) localStorage.setItem('frunk.member', JSON.stringify({ pass: 'e2e', tier: 'full', kind: 'card', at: Date.now() })); } catch {}
});
const car = await carCtx.newPage();
car.on('pageerror', e => console.log('car page error:', e.message));
await car.goto(HUB);

// A phone page on the hub's origin running pad/link.js, its callbacks noted in window.pad
async function phone(code) {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('phone page error:', e.message));
  await p.goto(`${HUB}/terms/`);
  await p.evaluate(async code => {
    const { connectPad } = await import('/pad/link.js');
    const pad = window.pad = { statuses: [], hello: null, rtt: null };
    pad.link = connectPad(code, {
      onStatus: (s, info) => pad.statuses.push(info.reason ? `${s}:${info.reason}` : s),
      onHello: h => { pad.hello = h; },
      onRtt: ms => { pad.rtt = ms; },
    });
  }, code);
  return { ctx, page: p, status: () => p.evaluate(() => window.pad.statuses.at(-1)), send: s => p.evaluate(s => window.pad.link.send(s), s) };
}

// The phone pads a page (or frame) sees, as plain data
const padsIn = target => target.evaluate(() => [...navigator.getGamepads()].filter(Boolean)
  .filter(p => p.id.includes('frunk.store')).map(p => ({ id: p.id, index: p.index, mapping: p.mapping, b: p.buttons.map(b => b.pressed ? 1 : 0).join(''), a: p.axes.map(v => Math.round(v * 100) / 100) })));

let code, p1, p2;

await check('car shows a code and QR on Phone controller', async () => {
  await car.click('#padBtn');
  code = (await until(async () => (await car.textContent('#padCode')).match(/^\d{3} \d{3}$/)?.[0], 10000, 'code')).replace(' ', '');
  await until(() => car.$('#padQr img, #padQr canvas'), 5000, 'QR');
  const link = await car.getAttribute('#padQr a', 'href');
  if (!link.includes(`/pad/#r=${code}`)) throw new Error(`QR link ${link}`);
  await car.screenshot({ path: `${shots}sheet.png` });
});

await check('phone joins as player 1', async () => {
  p1 = await phone(code);
  await until(async () => (await p1.status()) === 'connected', 15000, 'connected');
  const hello = await p1.page.evaluate(() => window.pad.hello);
  if (hello?.slot !== 0 || hello.layout !== 'stick') throw new Error(JSON.stringify(hello));
  await until(() => car.evaluate(() => document.querySelectorAll('#padList li').length === 1), 5000, 'listed on car');
  await until(() => p1.page.evaluate(() => window.pad.rtt != null), 5000, 'rtt');
});

await check('car hub sees a standard gamepad that follows the phone', async () => {
  // like a real controller in Chrome, it shows up in a page at its first press there
  await sleep(500);
  if ((await padsIn(car)).length) throw new Error('pad listed before any press');
  const t0 = Date.now();
  await p1.send({ buttons: 1 | (1 << 7), axes: [0.5, -1, 0, 0], lt: 0, rt: 1 });
  await until(async () => (await padsIn(car))[0]?.b.startsWith('10000001'), 3000, 'A and RT pressed');
  const [after] = await padsIn(car);
  if (after.mapping !== 'standard' || after.index !== 0) throw new Error(JSON.stringify(after));
  if (after.a[0] !== 0.5 || after.a[1] !== -1) throw new Error(`axes ${after.a}`);
  console.log(`     press seen on the car after ${Date.now() - t0} ms (local)`);
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await until(async () => !(await padsIn(car))[0]?.b.includes('1'), 3000, 'released');
});

await check('phone D-pad moves the hub focus', async () => {
  await car.click('#padClose');
  const before = await car.evaluate(() => document.activeElement?.className);
  for (let i = 0; i < 2; i++) {
    await p1.send({ buttons: 1 << 13, axes: [0, 0, 0, 0] });
    await sleep(120);
    await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
    await sleep(200);
  }
  await until(() => car.evaluate(() => !!document.activeElement?.closest('main')), 3000, 'focus in the app list');
  const after = await car.evaluate(() => document.activeElement?.className);
  if (after === before) throw new Error('focus did not move');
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
  await car.click('#padList li:nth-child(2) .pad-remove');
  await until(async () => (await p2.status()) === 'closed:kicked', 5000, 'kicked');
  await until(async () => (await padsIn(car)).length === 1, 5000, 'one pad again');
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

await check('phone comes back after the car page reloads, same player', async () => {
  await car.reload();
  await until(async () => (await p1.status()) === 'connected' && (await p1.page.evaluate(() => window.pad.statuses.includes('reconnecting'))), 30000, 'reconnected');
  const hello = await p1.page.evaluate(() => window.pad.hello);
  if (hello?.slot !== 0) throw new Error(JSON.stringify(hello));
  await p1.send({ buttons: 1, axes: [0, 0, 0, 0] });
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  await until(async () => (await padsIn(car)).length >= 1, 5000, 'pad after reload');
});

await check('Freedoom (an SDL engine) plays with the phone', async () => {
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
  const title = await canvas.screenshot();
  // fire (the right face button: this page maps by position) opens the menu
  // and picks New Game, the episode and the skill
  for (let i = 0; i < 4; i++) await hold(1);
  await sleep(1500);   // the screen melts into the level
  const level = await canvas.screenshot();
  if (level.equals(title)) throw new Error('phone input did nothing');
  // left stick forward walks
  await p1.send({ buttons: 0, axes: [0, -1, 0, 0] });
  await sleep(1200);
  await p1.send({ buttons: 0, axes: [0, 0, 0, 0] });
  if ((await canvas.screenshot()).equals(level)) throw new Error('walking forward changed nothing');
  await car.screenshot({ path: `${shots}doom.png` });
  await car.click('#home');
  await until(() => car.isHidden('#runner'), 5000, 'closed');
});

await check('the real phone page: scan link, connect, thumb on A', async () => {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('phone page error:', e.message));
  await p.goto(`${HUB}/pad/#r=${code}&l=en`);
  const a = p.locator('.controls:not([hidden]) .btn.fb.a');
  await a.waitFor({ state: 'visible', timeout: 20000 });
  await until(() => p.evaluate(() => /P\d/.test(document.body.innerText)), 15000, 'player chip');
  const box = await a.boundingBox();
  const cdp = await ctx.newCDPSession(p);
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  const mine = async () => (await padsIn(car)).find(x => /Phone controller [2-4] /.test(x.id));
  await until(async () => (await mine())?.b[0] === '1', 3000, 'A held on the car');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(async () => (await mine())?.b[0] === '0', 3000, 'A let go on the car');
  await p.screenshot({ path: `${shots}phone.png` });
  await ctx.close();
});

await check('a wrong code is refused', async () => {
  const bad = await phone(code === '000000' ? '000001' : '000000');
  await until(async () => (await bad.status()) === 'failed:expired', 10000, 'failed:expired');
  await bad.ctx.close();
});

await browser.close();
stop();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
