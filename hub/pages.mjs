// Each app's own page and the sitemap, for search engines and link previews.
//
// /app/<id> shows the hub with that app open. Crawlers and the apps that draw
// link previews (X, Facebook, Discord, iMessage) don't run the hub's script,
// so each app gets a copy of index.html whose head names the app, with its
// own preview image from og/ (npm run build:og). Vercel runs this file as the
// hub's build command (vercel.json), so the copies are made from the
// index.html being deployed and can't fall behind it. tools/dev.mjs serves
// the same pages on the fly.
//
//   node pages.mjs    # writes app/<id>/index.html and sitemap.xml
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE = 'https://frunk.store';
const here = dirname(fileURLToPath(import.meta.url));
const START = '<!-- page meta:';
const END = '<!-- /page meta -->';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// JSON inside a script element: a "</script>" in a string would end it
const json = v => JSON.stringify(v).replace(/</g, '\\u003c');

const isGame = app => app.tags.includes('Game');
const ogImage = (app, dir) => existsSync(join(dir, 'og', `${app.id}.jpg`)) ? `${SITE}/og/${app.id}.jpg` : `${SITE}/og/frunk.jpg`;

// The head block for one app, in place of the home page's
function meta(app, dir) {
  const kind = isGame(app) ? 'game' : 'app';
  const url = `${SITE}/app/${app.id}`;
  const title = `${app.name} · Tesla browser ${kind}`;
  const description = `${app.tagline} ${app.tier ? 'Comes with a frunk.store membership.' : 'Free in your Tesla\'s browser.'}`;
  const image = ogImage(app, dir);
  return [
    `<title>${esc(title)} · frunk.store</title>`,
    `<meta name="description" content="${esc(description)}">`,
    // the membership page is on no shelf; it needs a preview, not a search listing
    app.unlisted ? '<meta name="robots" content="noindex">' : '',
    `<link rel="canonical" href="${url}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="frunk.store">',
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${image}">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    `<meta property="og:image:alt" content="${esc(`${app.name} on frunk.store`)}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<script type="application/ld+json">${json({
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: app.name,
      description: app.tagline,
      url,
      image,
      applicationCategory: isGame(app) ? 'GameApplication' : 'UtilitiesApplication',
      operatingSystem: 'Tesla in-car browser',
      isAccessibleForFree: !app.tier,
    })}</script>`,
  ].filter(Boolean).join('\n');
}

// index.html with the app's head block, or null for an id the catalog doesn't have
export function appPage(shell, catalog, id, dir = here) {
  const app = catalog.apps.find(a => a.id === id);
  if (!app) return null;
  const from = shell.indexOf(START), to = shell.indexOf(END);
  if (from < 0 || to < from) throw new Error('index.html has lost its page meta markers');
  const keep = shell.indexOf('-->', from) + 3;   // the comment that opens the block stays
  return shell.slice(0, keep) + '\n' + meta(app, dir) + '\n' + shell.slice(to);
}

// The home page, the legal pages and every app on the grid
export function sitemap(catalog) {
  const apps = catalog.apps.filter(a => !a.unlisted);
  const newest = apps.map(a => a.updated || a.added).filter(Boolean).sort().at(-1);   // the oldest apps have no date
  const url = (loc, lastmod) => `  <url><loc>${esc(loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    url(`${SITE}/`, newest),
    ...apps.map(a => url(`${SITE}/app/${a.id}`, a.updated || a.added)),
    url(`${SITE}/terms/`),
    url(`${SITE}/privacy/`),
    '</urlset>',
    '',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const shell = readFileSync(join(here, 'index.html'), 'utf8');
  const catalog = JSON.parse(readFileSync(join(here, 'catalog.json'), 'utf8'));
  for (const app of catalog.apps) {
    if (!/^[\w-]+$/.test(app.id)) throw new Error(`app id "${app.id}" can't be a path`);
    mkdirSync(join(here, 'app', app.id), { recursive: true });
    writeFileSync(join(here, 'app', app.id, 'index.html'), appPage(shell, catalog, app.id));
  }
  writeFileSync(join(here, 'sitemap.xml'), sitemap(catalog));
  console.log(`pages.mjs: ${catalog.apps.length} app pages and sitemap.xml`);
}
