// Builds apps/flight/engine: YSFLIGHT, Soji Yamakawa's flight simulator.
//
// - ysflight-web (BSD-2-Clause, https://github.com/tomingtoming/ysflight-web),
//   the project that made YSFLIGHT run in a browser, at a pinned commit, with
//   its two submodules: YSFLIGHT itself (BSD-3-Clause, engine and game data)
//   and its author's libraries (BSD-2-Clause headers).
// - tools/flight/port.patch and tools/flight/ysflight.patch: the page starts
//   and ends each flight in an engine that stays loaded, reads what the plane
//   is doing, and chooses the drawing resolution; no engine menus, no saved
//   recordings, no add-on packs.
// - Compiled with Emscripten 6.0.0 in Docker to engine/flight.{js,wasm} and
//   engine/flight.data.gz, the game data without its manual and title pictures.
//
//   node tools/build-flight.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = `${root}tools/.flight-build/`;
const patches = `${root}tools/flight/`;
const out = `${root}apps/flight/engine/`;
const IMAGE = 'emscripten/emsdk:6.0.0';
const REPO = 'https://github.com/tomingtoming/ysflight-web';
const COMMIT = '75c9e69237af4851e2bf9b32488c2db0c070e756';
const SUBMODULES = {   // checked after the checkout; the commit above names them
  'upstream/YSFLIGHT': '9318c3b69d890e2bcbb66c5df1437b30423d1c69',
  'upstream/public': '558e6a4aa7612c09f7e23d42ad3843c8c3f63b12',
};

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

// ---------- source ----------

const src = `${work}src`;
if (!existsSync(`${src}/.git`)) {
  mkdirSync(work, { recursive: true });
  run('git', ['clone', '--quiet', REPO, src]);
}
run('git', ['-C', src, 'checkout', '--quiet', '--force', COMMIT]);
run('git', ['-C', src, 'submodule', '--quiet', 'update', '--init', '--force', ...Object.keys(SUBMODULES)]);
for (const [path, want] of Object.entries(SUBMODULES)) {
  const got = git(`${src}/${path}`, 'rev-parse', 'HEAD');
  if (got !== want) throw new Error(`${path} is at ${got}, want ${want}`);
}
run('git', ['-C', src, 'apply', '--whitespace=nowarn', `${patches}port.patch`]);
run('git', ['-C', `${src}/upstream/YSFLIGHT`, 'apply', '--whitespace=nowarn', `${patches}ysflight.patch`]);

// ---------- game data ----------

// Without the manual, the pictures behind the engine's menu (never seen here),
// the installer's files and the languages other than English.
const runtime = `${work}runtime`;
rmSync(runtime, { recursive: true, force: true });
cpSync(`${src}/upstream/YSFLIGHT/runtime`, runtime, { recursive: true });
for (const name of ['document', 'ysinstaller.def', 'language/ja.uitxt', 'language/zh.uitxt', 'misc/desktopicon.png']) rmSync(`${runtime}/${name}`, { recursive: true, force: true });
for (const name of readdirSync(`${runtime}/misc`)) if (/^title\d+\.png$/i.test(name)) rmSync(`${runtime}/misc/${name}`);

// ---------- engine ----------

const log = openSync(`${work}build.log`, 'w');
const flags = '-fno-delete-null-pointer-checks';
run('docker', ['run', '--rm', '-u', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/tmp',
  '-v', `${work}:/w`, '-w', '/w', IMAGE, 'bash', '-euc', `
  emcmake cmake -S src/upstream/YSFLIGHT/src -B out -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_FLAGS=${flags} -DCMAKE_CXX_FLAGS=${flags} -DCMAKE_EXE_LINKER_FLAGS=-O3 \
    -DYSFLIGHT_WEB_PORT_DIR=/w/src/src/port -DFRUNK_RUNTIME_DIR=/w/runtime
  rm -f out/main/ysflight32_gl2.js
  cmake --build out --target ysflight32_gl2 -j${Math.max(2, cpus().length - 4)}`], { stdio: ['ignore', log, log] });

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// The engine asks the page for its controller (one made-up pad with everything
// the player steers with), so the page itself can still read the real ones.
const js = readFileSync(`${work}out/main/ysflight32_gl2.js`, 'utf8');
if (!js.includes('navigator.getGamepads')) throw new Error('the engine no longer reads navigator.getGamepads');
writeFileSync(`${out}flight.js`, js.replaceAll('navigator.getGamepads', 'Module.frunkPads'));
copyFileSync(`${work}out/main/ysflight32_gl2.wasm`, `${out}flight.wasm`);
writeFileSync(`${out}flight.data.gz`, gzipSync(readFileSync(`${work}out/main/ysflight32_gl2.data`), { level: 9 }));

// the licenses that ask to come along, and what was changed
copyFileSync(`${src}/LICENSE`, `${out}LICENSE-ysflight-web.txt`);
copyFileSync(`${src}/upstream/YSFLIGHT/LICENSE`, `${out}LICENSE-YSFLIGHT.txt`);
for (const name of ['port.patch', 'ysflight.patch']) copyFileSync(patches + name, out + name);
for (const f of readdirSync(out)) console.log(`${f}  ${(statSync(out + f).size / 1048576).toFixed(2)} MB`);
