// Gift codes: a free plan for someone who helps the site, and the owner's own
// master code. They're typed on the phone's membership page, in the same box
// as member codes. This writes to the production store; it gets that store's
// settings from Vercel, so the Vercel CLI must be signed in.
//
//   npm run gift                                Full for 30 days from the first time the code is typed
//   npm run gift -- --days 14 --tier basic --note "Sam, YouTube"
//   npm run gift -- --master                    Full for good, for the owner
//   npm run gift -- --list                      every gift, with its id
//   npm run gift -- --revoke <code or id>       takes one back and signs out its phones and screens
//
// A code is printed once and only its hash is kept, so a lost code can't be
// shown again: take it back and make another. Run this in your own terminal
// to keep a master code out of logs.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const JOIN = 'https://frunk-apps.vercel.app/join/';

const { values: opt } = parseArgs({
  options: {
    days: { type: 'string', default: '30' },
    tier: { type: 'string', default: 'full' },
    note: { type: 'string', default: '' },
    master: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    revoke: { type: 'string' },
  },
});

function stop(why) {
  console.error(`gift-code: ${why}`);
  process.exit(1);
}

// The production store's two settings, pulled from Vercel into a private
// temporary file that is deleted at once
function storeSettings() {
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) return;
  const dir = mkdtempSync(join(tmpdir(), 'frunk-gift-'));
  const file = join(dir, 'env');
  try {
    const cwd = fileURLToPath(new URL('../apps', import.meta.url));
    const { status, stderr } = spawnSync('vercel', ['env', 'pull', file, '--environment=production', '--yes'], { cwd, encoding: 'utf8' });
    if (status !== 0) stop(`Vercel didn't give the settings (is the CLI signed in?): ${(stderr || '').trim().slice(-300)}`);
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^(KV_REST_API_URL|KV_REST_API_TOKEN)="?([^"]*)"?$/.exec(line.trim());
      if (m) process.env[m[1]] = m[2];
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) stop('the frunk-apps project on Vercel has no KV_REST_API_URL and KV_REST_API_TOKEN');
}

const day = ms => new Date(ms).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });

function state(g) {
  if (g.forever) return 'never ends';
  if (!g.start) return `${g.days} days, not used yet`;
  return Date.now() < g.until ? `ends ${day(g.until)}` : `ended ${day(g.until)}`;
}

storeSettings();
// the store's module reads its settings as it loads
const { listGifts, makeGift, revokeGift } = await import('../apps/api/_members.js');
const { PLANS } = await import('../apps/_shared/plans.js');

if (opt.list) {
  const all = await listGifts();
  if (!all.length) console.log('No gift codes yet.');
  for (const g of all) {
    console.log(`${g.id.slice(0, 8)}  ${PLANS[g.tier]?.name ?? g.tier}  ${state(g).padEnd(24)}  made ${day(g.made)}${g.note ? `  ${g.note}` : ''}`);
  }
} else if (opt.revoke) {
  const g = await revokeGift(opt.revoke).catch(e => stop(e.message));
  if (!g) stop(`no gift has the code or id ${opt.revoke}. See npm run gift -- --list`);
  console.log(`Taken back: ${g.id.slice(0, 8)}${g.note ? ` (${g.note})` : ''}. Its phones and screens are signed out.`);
} else {
  if (!Object.hasOwn(PLANS, opt.tier)) stop(`--tier is one of ${Object.keys(PLANS).join(', ')}`);
  const days = Number(opt.days);
  if (!opt.master && !(Number.isInteger(days) && days >= 1 && days <= 366)) stop('--days is a whole number from 1 to 366');
  const g = await makeGift({ tier: opt.tier, days, note: opt.note || (opt.master ? 'master' : ''), forever: opt.master });
  console.log(`\n  ${g.code}\n`);
  console.log(opt.master
    ? `Master code: ${PLANS[g.tier].name}, never ends. Keep it to yourself.`
    : `Gift code: ${PLANS[g.tier].name} for ${g.days} days, counted from the first time it's typed.`);
  console.log(`Id ${g.id.slice(0, 8)}${g.note ? `, note "${g.note}"` : ''}. Up to 5 phones and 5 screens at a time.`);
  console.log(`To use it: open a locked app in the car, scan its code with a phone, and type this under "Have a code?"; or go to ${JOIN}`);
}
