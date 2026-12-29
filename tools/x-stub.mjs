// A pretend X for the local dev server and the e2e checks: the sign-in page
// and the four calls apps/api/x.js makes. Nothing is posted. GET /log lists
// what it was asked to post, for the checks. tools/dev.mjs runs it when no
// X_CLIENT_ID is set.

import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

export const CLIENT = { id: 'x_stub_id', secret: 'x_stub_secret' };
const SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media'];

export function startXStub(port, callback) {
  const base = `http://127.0.0.1:${port}`;
  const codes = new Map(), tokens = new Map(), pictures = new Set(), posts = [];
  const basic = `Basic ${Buffer.from(`${CLIENT.id}:${CLIENT.secret}`).toString('base64')}`;
  let n = 2100000000;   // long, as real ids are

  createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const json = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const no = (status, detail) => { console.log(`pretend X: ${status} ${url.pathname}: ${detail}`); json({ title: 'Error', detail, status }, status); };
    const token = tokens.get((req.headers.authorization || '').replace('Bearer ', ''));

    if (url.pathname === '/i/oauth2/authorize') {
      const q = Object.fromEntries(url.searchParams);
      const wrong = q.client_id !== CLIENT.id ? 'client_id' : q.redirect_uri !== callback ? 'redirect_uri' : q.code_challenge_method !== 'S256' ? 'code_challenge_method'
        : SCOPES.some(s => !q.scope.split(' ').includes(s)) ? 'scope' : !q.state ? 'state' : null;
      if (wrong) return no(400, `bad ${wrong}`);
      const code = randomBytes(12).toString('hex');
      codes.set(code, q.code_challenge);
      const to = params => `${callback}?${new URLSearchParams({ state: q.state, ...params })}`;
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pretend X</title>
<style>body{font:17px/1.5 system-ui;max-width:420px;margin:40px auto;padding:0 16px}a{display:block;padding:12px 20px;margin:8px 0;border:1px solid;border-radius:24px;text-align:center}</style>
<p><b>Pretend X</b>: nothing is posted.</p><h1>Frunk Store wants to use your account</h1>
<a id="allow" href="${to({ code })}">Authorize app</a><a id="cancel" href="${to({ error: 'access_denied' })}">Cancel</a>`);
    }
    if (url.pathname === '/2/oauth2/token') {
      const q = new URLSearchParams(body.toString()), challenge = codes.get(q.get('code'));
      codes.delete(q.get('code'));
      if (req.headers.authorization !== basic) return no(401, 'bad client');
      if (!challenge || createHash('sha256').update(q.get('code_verifier') || '').digest('base64url') !== challenge) return no(400, 'bad code or verifier');
      if (q.get('redirect_uri') !== callback) return no(400, 'bad redirect_uri');
      const access = randomBytes(12).toString('hex');
      tokens.set(access, { live: true });
      return json({ token_type: 'bearer', expires_in: 7200, access_token: access, scope: SCOPES.join(' ') });
    }
    if (url.pathname === '/2/oauth2/revoke') {
      const sent = new URLSearchParams(body.toString()), t = tokens.get(sent.get('token'));
      if (sent.get('token_type_hint') !== 'access_token') return no(400, 'Missing required parameter [token_type_hint].');   // X insists, 2026-12
      if (req.headers.authorization !== basic || !t) return no(400, 'bad token');
      t.live = false;
      return json({ revoked: true });
    }
    if (url.pathname === '/2/media/upload') {
      if (!token?.live) return no(401, 'Unauthorized');
      const form = await new Request(url, { method: 'POST', headers: { 'Content-Type': req.headers['content-type'] }, body }).formData();
      const bytes = new Uint8Array(await form.get('media').arrayBuffer());
      if (form.get('media_category') !== 'tweet_image' || bytes[0] !== 0xff || bytes[1] !== 0xd8) return no(400, 'not a JPEG for a post');
      pictures.add(String(++n));
      return json({ data: { id: String(n), size: bytes.length } });
    }
    if (url.pathname === '/2/tweets') {
      if (!token?.live) return no(401, 'Unauthorized');
      const { text, media } = JSON.parse(body);
      if (!media?.media_ids?.every(id => pictures.has(id))) return no(400, 'no such picture');
      if (posts.some(p => p.text === text)) return no(403, 'You are not allowed to create a Tweet with duplicate content.');
      posts.push({ id: String(++n), text });
      console.log(`pretend X: posted "${text}"`);
      return json({ data: { id: String(n), text } }, 201);
    }
    if (url.pathname === '/log') return json({ posts, live: [...tokens.values()].filter(t => t.live).length });
    no(404, 'no such call');
  }).listen(port, '127.0.0.1', () => console.log(`pretend X: ${base} (set X_CLIENT_ID in .env.local for the real one)`));
  return base;
}
