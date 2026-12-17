// The saved copy of Flock Camera Map's data, in apps/flock/data: the same
// pieces /api/cameras answers with, used when that can't reach its source.
// The output is committed. Rerun now and then so the copy doesn't get old.
//
//   npm run build:flock
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cut, download } from '../apps/api/_cameras.js';

const out = fileURLToPath(new URL('../apps/flock/data/', import.meta.url));
const pieces = cut(await download());
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let bytes = 0;
for (const [key, text] of pieces) {
  writeFileSync(`${out}${key}.json`, text);
  bytes += text.length;
}
const { at, total, flock } = JSON.parse(pieces.get('all'));
console.log(`${total} cameras (${flock} Flock Safety), last edit ${at}, ${pieces.size} files, ${(bytes / 1e6).toFixed(1)} MB`);
