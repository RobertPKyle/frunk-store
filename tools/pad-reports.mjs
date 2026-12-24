// Reads the phone controller's session summaries (saved by the car through
// /api/pad?op=report) straight from the production Redis, newest first.
//
//   node tools/pad-reports.mjs          # the last 20
//   node tools/pad-reports.mjs 100      # the last 100
//
// The Redis keys come from the frunk-apps Vercel project: each run pulls them
// with `vercel env pull` into a private temporary file, deleted at once.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const apps = new URL('../apps/', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'frunk-pad-'));
try {
  const file = join(dir, 'env');
  const { status, stderr } = spawnSync('vercel', ['env', 'pull', file, '--environment=production', '--yes'], { cwd: apps, encoding: 'utf8' });
  if (status !== 0) throw new Error(`Vercel didn't give the keys (is the CLI signed in?): ${(stderr || '').trim().slice(-300)}`);
  process.loadEnvFile(file);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_READ_ONLY_TOKEN || process.env.KV_REST_API_TOKEN;
if (!url || !token) throw new Error('frunk-apps on Vercel has no Redis keys');

async function redis(...commands) {
  const res = await fetch(`${url}/pipeline`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(commands) });
  if (!res.ok) throw new Error(`Redis HTTP ${res.status}`);
  return (await res.json()).map(r => r.result);
}

const n = Math.max(1, Math.min(500, +process.argv[2] || 20));
const [ids] = await redis(['LRANGE', 'pad:reports', -n, -1]);
if (!ids?.length) { console.log('No reports yet.'); process.exit(0); }
const got = await redis(...ids.map(id => ['GET', `pad:report:${id}`]));
const reports = got.filter(Boolean).map(s => JSON.parse(s)).reverse();

// "Tesla/2026.44.25" and the like, and whether the car's computer is Intel or AMD where the agent says
const car = ua => (ua.match(/Tesla\/[\w.-]+/)?.[0] || ua.match(/(Chrome|Chromium)\/[\d.]+/)?.[0] || ua.slice(0, 40)) + (/X11; ?Linux x86_64/.test(ua) ? ' (Linux x86)' : '');
for (const r of reports) {
  const path = r.path ? `${r.path.local}/${r.path.remote} ${r.path.protocol || ''}${r.path.relayProtocol ? ` via ${r.path.relayProtocol}` : ''}` : '-';
  console.log([
    r.saved?.slice(0, 16).replace('T', ' '), r.outcome.padEnd(9),
    `car ${car(r.car || '')}`, `phone ${r.name || '-'}`,
    r.connectMs != null ? `connect ${r.connectMs} ms` : '', `path ${path}`,
    // what the phone's user waited, and when each step was done, from the phone's side
    r.phoneMs ? `phone waited ${r.phoneMs.total} ms (try ${r.phoneMs.try}: ${['ice', 'gather', 'send', 'answer', 'open'].map(k => `${k} ${r.phoneMs[k]}`).join(', ')}; car answered in ${r.answerMs})` : '',
    r.rtt?.n ? `rtt ${r.rtt.median}/${r.rtt.p95} ms (n ${r.rtt.n})` : '',
    r.packets != null ? `msgs ${r.packets} lost ${r.missedPct ?? 0}%` : '',
    r.seconds ? `${r.seconds}s` : '', r.apps?.length ? `apps ${r.apps.join(',')}` : '',
    r.relayOffered ? '' : '(no TURN)',
  ].filter(Boolean).join('  '));
}
