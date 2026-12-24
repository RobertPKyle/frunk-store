// Helpers shared by the functions in this folder. Vercel doesn't turn files
// that start with an underscore into functions.
//
// Storage is Upstash Redis over its REST API (env set by the Vercel
// Marketplace integration). The local dev server sets FRUNK_DEV=1 to use an
// in-memory store instead.

import { createHash } from 'node:crypto';

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const auth = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export async function redis(...commands) {
  commands = commands.map(c => c.map(String));
  if (process.env.FRUNK_DEV === '1' && !url) return memory(commands);
  if (!url || !auth) throw new Error('storage not configured');
  const res = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!res.ok) throw new Error(`storage HTTP ${res.status}`);
  return (await res.json()).map(r => { if (r.error) throw new Error(r.error); return r.result; });
}

// Just enough Redis for local testing
const mem = globalThis.__frunkMem || (globalThis.__frunkMem = new Map());
function memory(commands) {
  const now = Date.now();
  const live = k => { const e = mem.get(k); if (e && e.exp && e.exp < now) { mem.delete(k); return undefined; } return e; };
  return commands.map(([cmd, key, ...args]) => {
    const e = live(key);
    switch (cmd) {
      case 'SET': {
        // options: EX seconds, NX (only if missing), GET (answer the old value)
        const opts = args.slice(1).map(String);
        const ex = opts.indexOf('EX');
        const old = e ? e.v : null;
        if (opts.includes('NX') && e) return opts.includes('GET') ? old : null;
        mem.set(key, { v: String(args[0]), exp: ex >= 0 ? now + opts[ex + 1] * 1000 : 0 });
        return opts.includes('GET') ? old : 'OK';
      }
      case 'EXISTS': return [key, ...args].filter(k => live(k)).length;
      case 'GET': return e ? e.v : null;
      case 'MGET': return [key, ...args].map(k => live(k)?.v ?? null);
      case 'GETDEL': mem.delete(key); return e ? e.v : null;
      case 'DEL': return [key, ...args].filter(k => mem.delete(k)).length;
      case 'INCRBY': case 'INCR': {
        const v = (e ? +e.v : 0) + (cmd === 'INCR' ? 1 : +args[0]);
        mem.set(key, { v: String(v), exp: e ? e.exp : 0 });
        return v;
      }
      case 'EXPIRE': if (e && (args[1] !== 'NX' || !e.exp)) e.exp = now + args[0] * 1000; return e ? 1 : 0;
      case 'TTL': return e ? (e.exp ? Math.ceil((e.exp - now) / 1000) : -1) : -2;
      case 'HSET': case 'HDEL': case 'HGET': case 'HGETALL': case 'HINCRBY': {
        const h = e ? JSON.parse(e.v) : {};
        if (cmd === 'HGET') return h[args[0]] ?? null;
        if (cmd === 'HGETALL') return Object.entries(h).flat();
        if (cmd === 'HINCRBY') {
          h[args[0]] = String((+h[args[0]] || 0) + +args[1]);
          mem.set(key, { v: JSON.stringify(h), exp: 0 });
          return +h[args[0]];
        }
        const had = args[0] in h;
        if (cmd === 'HSET') h[args[0]] = args[1]; else delete h[args[0]];
        mem.set(key, { v: JSON.stringify(h), exp: 0 });
        return cmd === 'HSET' ? (had ? 0 : 1) : (had ? 1 : 0);
      }
      case 'RPUSH': case 'LRANGE': case 'LTRIM': case 'LLEN': {
        const l = e ? JSON.parse(e.v) : [];
        if (cmd === 'LLEN') return l.length;
        const from = +args[0] < 0 ? Math.max(0, l.length + +args[0]) : +args[0];
        const to = +args[1] === -1 ? undefined : (+args[1] < 0 ? l.length + +args[1] + 1 : +args[1] + 1);
        if (cmd === 'LRANGE') return l.slice(from, to);
        if (cmd === 'LTRIM') { mem.set(key, { v: JSON.stringify(l.slice(from, to)), exp: e ? e.exp : 0 }); return 'OK'; }
        l.push(...args);
        mem.set(key, { v: JSON.stringify(l), exp: 0 });
        return l.length;
      }
      default: throw new Error(`memory store: ${cmd}`);
    }
  });
}

export const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
});
export const fail = (status, error) => json({ error }, status);
export const hash = s => createHash('sha256').update(s).digest('hex');

export function ip(request) {
  return (request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
}

// Counts requests per IP in a fixed window; true when over the limit
export async function limited(name, request, max, seconds) {
  const window = Math.floor(Date.now() / 1000 / seconds);
  const key = `rl:${name}:${hash(ip(request)).slice(0, 16)}:${window}`;
  const [n] = await redis(['INCR', key], ['EXPIRE', key, seconds, 'NX']);
  return n > max;
}
