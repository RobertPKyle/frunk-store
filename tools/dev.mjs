// Local dev server: hub on http://localhost:5173, apps on
// http://127.0.0.1:5174 (a different site, like production). Applies the
// headers from each folder's vercel.json except CSP frame-ancestors, which
// only lists production hosts.
//
// Keys for the real Stripe and Solana go in .env.local (see .env.example).
// Without them, or with FRUNK_FAKE=1, a pretend Stripe runs on the port after
// the apps', a pretend X on the one after that, and wallets have made-up
// balances, as the e2e checks need.
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECRET, startStripeStub } from './stripe-stub.mjs';
import { CLIENT, startXStub } from './x-stub.mjs';
import { appPage, sitemap } from '../hub/pages.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
process.env.FRUNK_DEV = '1';
const hubPort = +process.env.HUB_PORT || 5173, appsPort = +process.env.APPS_PORT || 5174;
const envFile = join(root, '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);
for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PORTAL_CONFIG', 'STRIPE_MANAGED', 'SOLANA_RPC_URL', 'X_CLIENT_ID', 'X_CLIENT_SECRET']) if (!process.env[k] || process.env.FRUNK_FAKE === '1') delete process.env[k];
if (/^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY || '')) throw new Error('.env.local has a live Stripe key: use a test one here');
if (!process.env.STRIPE_SECRET_KEY) {
  process.env.STRIPE_API = startStripeStub(appsPort + 1, `http://127.0.0.1:${appsPort}/api/stripe`);
  process.env.STRIPE_SECRET_KEY = 'sk_test_stub';
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
}
process.env.HUB_ORIGIN = `http://localhost:${hubPort}`;   // where api/x.js finds the app list and pictures
if (!process.env.X_CLIENT_ID) {
  process.env.X_API = startXStub(appsPort + 2, `http://127.0.0.1:${appsPort}/api/x`);
  process.env.X_SIGN_IN = `${process.env.X_API}/i/oauth2/authorize`;
  process.env.X_CLIENT_ID = CLIENT.id;
  process.env.X_CLIENT_SECRET = CLIENT.secret;
}
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ogg': 'audio/ogg', '.zip': 'application/zip',
};

async function serve(dir, port, host) {
  const config = JSON.parse(await readFile(join(root, dir, 'vercel.json'), 'utf8'));
  const headers = config.headers.flatMap(h => h.headers).filter(h => h.key !== 'Content-Security-Policy');

  createServer(async (req, res) => {
    for (const { key, value } of headers) res.setHeader(key, value);
    let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (path.includes('..')) { res.writeHead(400).end(); return; }
    // Vercel injects the analytics script in production; stub it locally
    if (path.startsWith('/_vercel/insights/')) {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('');
      return;
    }
    // Vercel runs apps/api/*.js as functions; do the same with an in-memory
    // store in place of Redis
    if (dir === 'apps' && /^\/api\/[\w-]+$/.test(path)) {
      try {
        const mod = await import(join(root, dir, path + '.js'));
        const handler = mod[req.method];
        if (!handler) { res.writeHead(405).end(); return; }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks);
        const request = new Request(`http://${host}:${port}${req.url}`, {
          method: req.method, headers: req.headers, body: body.length ? body : undefined,
        });
        const response = await handler(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (e) {
        console.error(e);
        res.writeHead(500).end(String(e));
      }
      return;
    }
    // the pages hub/pages.mjs writes at deploy: each app's copy of the shell,
    // the shell itself for an id the catalog doesn't have (vercel.json's
    // rewrite), and the sitemap
    if (dir === 'hub' && (/^\/app\/[\w-]+\/?$/.test(path) || path === '/sitemap.xml')) {
      const catalog = JSON.parse(await readFile(join(root, 'hub/catalog.json'), 'utf8'));
      const body = path === '/sitemap.xml' ? sitemap(catalog)
        : appPage(await readFile(join(root, 'hub/index.html'), 'utf8'), catalog, path.split('/')[2]);
      if (body !== null) {
        res.writeHead(200, { 'Content-Type': TYPES[path === '/sitemap.xml' ? '.xml' : '.html'], 'Cache-Control': 'no-store' }).end(body);
        return;
      }
      path = '/index.html';
    }
    let file = join(root, dir, path);
    try {
      let info = await stat(file);
      if (info.isDirectory()) info = await stat(file = join(file, 'index.html'));
      // ETags, 304s and byte ranges as Vercel answers them, which the apps'
      // service worker and engine downloads rely on
      const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
      const type = { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', ETag: etag };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, type).end(); return; }
      const body = await readFile(file);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (range) {
        const from = +range[1], to = Math.min(range[2] ? +range[2] : body.length - 1, body.length - 1);
        res.writeHead(206, { ...type, 'Content-Range': `bytes ${from}-${to}/${body.length}` }).end(body.subarray(from, to + 1));
        return;
      }
      res.writeHead(200, type);
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  }).listen(port, host, () => console.log(`${dir}: http://${host}:${port}`));
}

await serve('hub', hubPort, 'localhost');
await serve('apps', appsPort, '127.0.0.1');
