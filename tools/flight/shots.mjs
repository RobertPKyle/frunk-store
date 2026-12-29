// Takes the pictures on the start page's plane cards, in the simulator itself.
//   node tools/flight/shots.mjs http://127.0.0.1:5174/flight/ apps/flight/shots
// Needs `npm run dev`, Google Chrome and ImageMagick or Pillow.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { existsSync } from 'node:fs';
const [,, url, out] = process.argv;
let dir = new URL('.', import.meta.url);   // playwright-core is the repo's, wherever this file sits in it
while (!existsSync(new URL('node_modules/playwright-core', dir))) { const up = new URL('..', dir); if (up.href === dir.href) throw new Error('no playwright-core'); dir = up; }
const { chromium } = createRequire(new URL('package.json', dir))('playwright-core');

// shot: [flight, seconds to fly first, what to do meanwhile, how far to look round (-1 to 1), up or down]
const free = (plane, place, start, time = 'day') => ({ kind: 'free', plane, place, start, time });
const SHOTS = {
  f18: [free('F-18C_HORNET', 'HAWAII', 'air'), 2.2, { roll: [0.55, 350], throttle: 1 }, 0.16, 0.1],
  b747: [free('B747', 'HEATHROW', 'runway'), 1, {}, 0.3, -0.05],
  cessna: [free('CESSNA_172R', 'HAWAII', 'air'), 2, { roll: [0.5, 300] }, -0.22, 0.1],
  f14: [free('F-14_TOMCAT', 'ATSUGI_AIRBASE', 'carrier'), 1, {}, -0.24, 0],
  concorde: [free('CONCORDE', 'HAWAII', 'air'), 2, { roll: [-0.5, 500] }, 0.24, 0.1],
  blueangels: [free('F-18C_BLUEANGELS', 'AOMORI', 'air'), 3.5, { roll: [-0.55, 350], smoke: true }, -0.2, 0.1],
  spitfire: [free('SPITFIRE', 'HEATHROW', 'air'), 2, { roll: [-0.55, 450] }, 0.26, 0.12],
  apache: [free('AH-64_APACHE', 'NAHA_AIRPORT', 'runway'), 1, {}, -0.3, -0.05],
};
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--enable-gpu', '--use-angle=gl-egl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 720 }, deviceScaleFactor: 1 });
await page.addInitScript(() => {
  localStorage.setItem('frunk.member', JSON.stringify({ pass: 'shots', tier: 'full', kind: 'card', at: Date.now() }));   // past the lock
  localStorage.setItem('flight.sharp', 'true'); localStorage.setItem('flight.sound', 'false');
  window.__pad = { a: [0, 0, 0, 0], b: Array(17).fill(0) };
  window.fakePads = null;
  navigator.getGamepads = () => [{ id: 'Xbox pad', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(), axes: __pad.a.slice(), buttons: __pad.b.map(v => ({ pressed: v > 0.3, touched: v > 0, value: v })) }];
});
await page.goto(url);
for (const [name, [flight, secs, act, lookX, lookY]] of Object.entries(SHOTS)) {
  await page.waitForFunction(() => window.flightTest);
  await page.evaluate(f => { flightTest.fly(f); }, flight);
  await page.waitForFunction(() => ['ready', 'failed'].includes(flightStats().phase), null, { timeout: 60000 });
  await page.evaluate(() => document.getElementById('readyGo').click());
  if (act.smoke) await page.evaluate(() => { __pad.b[15] = 1; setTimeout(() => { __pad.b[15] = 0; }, 120); });
  if (act.throttle) await page.evaluate(() => { __pad.b[7] = 1; });
  await page.waitForTimeout(secs * 1000);
  if (act.roll) { await page.evaluate(v => { __pad.a[0] = v; }, act.roll[0]); await page.waitForTimeout(act.roll[1]); await page.evaluate(() => { __pad.a[0] = 0; }); }
  await page.evaluate(([x, y]) => { __pad.a[2] = Math.sign(x) * (0.25 + 0.75 * Math.sqrt(Math.abs(x))); __pad.a[3] = y ? Math.sign(y) * (0.25 + 0.75 * Math.sqrt(Math.abs(y))) : 0; __pad.b[7] = 0; }, [lookX, lookY]);
  await page.waitForTimeout(500);
  await page.addStyleTag({ content: '#readout, #message, .bar { visibility: hidden }' });
  const png = `${out}/${name}.png`;
  await page.screenshot({ path: png, clip: { x: 160, y: 150, width: 640, height: 440 } });
  execFileSync('python3', ['-I', '-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").resize((480, 330), Image.LANCZOS).save(sys.argv[2], quality=82, method=6)', png, `${out}/${name}.webp`]);
  rmSync(png);
  await page.evaluate(() => { __pad.a = [0, 0, 0, 0]; });
  console.log(name);
}
await browser.close();
