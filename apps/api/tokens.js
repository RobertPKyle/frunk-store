// Live prices and price lines for the tokens in the hub's footer ($FRUNK and
// $RONIN). Nothing here trades: the hub only shows the numbers.
//
//   GET ?range=1h|1d|1w
//     -> { at, range, tokens: [{ mint, symbol, name, price, change, mcap,
//          liquidity, volume, points: [[time s, close USD], ...] | null }] }
//
// Everything comes from DexScreener, whose API terms allow commercial use: one
// request for both tokens, for the deepest Solana pool of each. It has no
// price history, so the lines are drawn from prices this function saw itself:
// each time it's asked it keeps the price, at most every 5 minutes, in Redis.
// DexScreener's own changes over 5 minutes, 1, 6 and 24 hours give the prices
// at those times, which fill in a day when nobody looked.
//
// The hub is on another origin, so answers carry CORS headers. Vercel's CDN
// keeps each range for 30 seconds, so however many cars show the footer,
// DexScreener sees about one request per range and region every half minute.

import { fail, json, redis } from './_lib.js';

export const maxDuration = 15;

// The hub's footer lists the same addresses, in the same order
const MINTS = [
  'CBsg6Nr9UoTPsLhqNHTbaFt4c6qcNgrnbntwabdQpump',   // $FRUNK
  'roNinuSrZUqNcsqVT4tkRdBR5nswruJxQEN3MqSqWYy',    // $RONIN
];

const CACHE = 30;         // seconds the CDN keeps an answer
const UA = 'frunk.store token footer (https://frunk.store; frunkstore@protonmail.com)';
const CORS = { 'Access-Control-Allow-Origin': '*' };

// Each range: how far back it goes and the time between its points, both in
// seconds, and DexScreener's change for it (the week has none; it's worked
// out from the line)
const RANGES = {
  '1h': [3600, 300, 'h1'],
  '1d': [86400, 900, 'h24'],
  '1w': [7 * 86400, 3600, null],
};

// Prices kept: every 5 minutes for a day, every hour for the week before
const FINE = 300, FINE_FOR = 26 * 3600, COARSE = 3600, COARSE_FOR = 8 * 86400;
const HISTORY = 'tokens:history';   // { mint: [[time s, price], …] }, oldest first

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${new URL(url).host} HTTP ${res.status}`);
  return res.json();
}

// Each token's deepest Solana pool, with the day's numbers
async function stats() {
  const { pairs } = await getJson(`https://api.dexscreener.com/latest/dex/tokens/${MINTS.join(',')}`);
  return MINTS.map(mint => {
    const pair = (pairs || []).filter(p => p.chainId === 'solana' && p.baseToken?.address === mint)
      .sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
    if (!pair) return { mint };
    return {
      mint,
      pool: pair.pairAddress,
      symbol: pair.baseToken.symbol,
      name: pair.baseToken.name,
      price: +pair.priceUsd,
      changes: pair.priceChange || {},
      mcap: pair.marketCap ?? pair.fdv ?? null,
      liquidity: pair.liquidity?.usd ?? null,
      volume: pair.volume?.h24 ?? null,
    };
  });
}

// Six significant digits are plenty for a line a few hundred pixels tall
const round = v => +v.toPrecision(6);

// One price per step, the first seen in it, and nothing older than is drawn
function thin(list, now) {
  const seen = new Set();
  return list.filter(([t]) => {
    const age = now - t;
    if (age > COARSE_FOR || age < 0) return false;
    const step = age > FINE_FOR ? COARSE : FINE;
    const slot = `${step}:${Math.floor(t / step)}`;
    return !seen.has(slot) && seen.add(slot);
  });
}

// The prices seen so far, with the ones now added. Storage being down costs
// the line its past, not the numbers.
let kept = null;                    // this instance's copy
async function history(list, now) {
  try {
    const [text] = await redis(['GET', HISTORY]);
    kept = text ? JSON.parse(text) : {};
  } catch (e) {
    console.error('tokens history:', e.message);
    if (!kept) return {};
  }
  let added = false;
  for (const { mint, price } of list) {
    if (!(price > 0)) continue;
    const old = kept[mint] || [];
    if (old.length && Math.floor(old.at(-1)[0] / FINE) === Math.floor(now / FINE)) continue;
    kept[mint] = thin([...old, [now, round(price)]], now);
    added = true;
  }
  if (added) await redis(['SET', HISTORY, JSON.stringify(kept)]).catch(e => console.error('tokens history:', e.message));
  return kept;
}

// DexScreener leaves a short change out when nobody traded in that time
const quiet = field => field === 'm5' || field === 'h1' ? 0 : undefined;

// [time s, price], oldest first, one per step up to now. Between two known
// prices the line is straight. It starts at the first one known in the range.
function points({ price, changes }, seen, range, now) {
  const [back, step] = RANGES[range];
  const known = [...seen];
  for (const [field, ago] of [['m5', 300], ['h1', 3600], ['h6', 6 * 3600], ['h24', 86400]]) {
    const then = price / (1 + (changes[field] ?? quiet(field)) / 100);
    // a price seen around then is better than one worked out from a rounded change
    if (Number.isFinite(then) && then > 0 && !seen.some(([t]) => Math.abs(t - (now - ago)) < Math.max(FINE, ago / 12))) known.push([now - ago, then]);
  }
  known.push([now, price]);
  known.sort((a, b) => a[0] - b[0]);
  const out = [];
  let i = 0;
  for (let t = Math.max(known[0][0], now - back); ; t = Math.min(t + step, now)) {
    while (i < known.length - 2 && known[i + 1][0] <= t) i++;
    const [t0, p0] = known[i], [t1, p1] = known[i + 1] ?? known[i];
    out.push([t, round(t1 > t0 ? p0 + (p1 - p0) * Math.min(1, (t - t0) / (t1 - t0)) : p1)]);
    if (t >= now) return out;
  }
}

// The last good numbers, kept while this instance lives, for when DexScreener is busy
let lastStats = null;

async function market(range) {
  const list = await stats().then(v => (lastStats = v), e => {
    if (!lastStats) throw e;
    console.error('tokens stats:', e.message);
    return lastStats;
  });
  const now = Math.floor(Date.now() / 1000);
  const seen = await history(list, now);
  const tokens = list.map(({ pool, changes, ...token }) => {
    if (!pool || !(token.price > 0)) return { ...token, points: null };
    const line = points({ price: token.price, changes }, seen[token.mint] || [], range, now);
    const field = RANGES[range][2];
    const change = field ? changes[field] ?? quiet(field) ?? null : line.length > 1 ? round((token.price / line[0][1] - 1) * 100) : null;
    return { ...token, change, points: line };
  });
  return { at: Date.now(), range, tokens };
}

export async function GET(request) {
  const range = new URL(request.url).searchParams.get('range') || '1d';
  if (!Object.hasOwn(RANGES, range)) return fail(400, 'Unknown range.');
  try {
    return json(await market(range), 200, {
      ...CORS,
      'Cache-Control': `public, max-age=0, s-maxage=${CACHE}, stale-while-revalidate=${CACHE * 4}`,
    });
  } catch (e) {
    console.error('tokens:', e.message);
    return json({ error: 'Token prices are unavailable right now.' }, 503, CORS);
  }
}
