// Loads an Emscripten engine's wasm while counting what has arrived, so a
// big engine (Adventure Games' 33 MB, Arcade's 39 MB) shows its progress
// instead of a "Starting…" that looks stuck on a weak connection. Give the
// result to the engine as Module.instantiateWasm; it still compiles while
// the file streams in. progress(got, total) comes once per megabyte,
// arrived() when the whole file is in.
//
// Vercel sends the wasm compressed and without its length, so a one-byte
// range request alongside asks for the real size. Where that isn't known
// (an older cached copy, no connection) the count goes on without a total.

const STALL = 20000;    // ms with nothing arriving before the download counts as stuck
const TRIES = 4;        // goes at one that keeps dropping

// The file, piece by piece. A connection that drops or stalls is picked up
// where it stopped (a byte range), as fetchChunks in gamepage.js does.
async function* pieces(url) {
  let got = 0;
  for (let attempt = 1; ; attempt++) {
    const before = got;
    const stop = new AbortController();
    let timer = 0;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error('the connection stalled')), STALL); };
    alive();
    try {
      const res = await fetch(url, { headers: got ? { Range: `bytes=${got}-` } : {}, signal: stop.signal });
      if (got && res.status === 416) return;   // it had all arrived
      if (!res.ok || !res.body) { const e = new Error(`HTTP ${res.status}`); e.final = res.status < 500; throw e; }
      // a server that ignored the range sends the whole file again
      let again = res.status === 206 ? 0 : got;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        alive();
        const old = Math.min(again, value.length);
        again -= old;
        if (old === value.length) continue;
        got += value.length - old;
        clearTimeout(timer);   // the compiler may take its time with a piece
        yield value.subarray(old);
        alive();
      }
    } catch (e) {
      if (e.final || attempt >= TRIES) throw e;
      if (got > before) attempt = 1;   // it was getting somewhere
      await new Promise(r => setTimeout(r, 1000 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
}

export function wasmProgress(url, { progress, arrived, failed }) {
  return (imports, done) => {
    let lost;   // why the download failed: the compiler only says that it did
    (async () => {
      // a server that ignores the range sends the whole file: dropped unread
      const size = fetch(url, { headers: { Range: 'bytes=0-0' } })
        .then(r => { r.body?.cancel().catch(() => {}); return +(r.headers.get('Content-Range') || '').split('/')[1] || 0; }, () => 0);
      let got = 0, total = 0, shown = -1;
      size.then(n => { total = n; });
      const source = pieces(url);
      const counted = new ReadableStream({
        async pull(out) {
          const { done, value } = await source.next().catch(e => { throw lost = e; });
          if (done) out.close(); else out.enqueue(value);
        },
      }).pipeThrough(new TransformStream({
        transform(chunk, out) {
          got += chunk.byteLength;
          const mb = Math.floor(got / 1e6);   // one update per megabyte
          if (mb !== shown) { shown = mb; progress(got, Math.max(total, got)); }
          out.enqueue(chunk);
        },
        flush() { arrived?.(); },   // all here; compiling and starting from now
      }));
      const { instance, module } = await WebAssembly.instantiateStreaming(
        new Response(counted, { headers: { 'Content-Type': 'application/wasm' } }), imports);
      done(instance, module);
    })().catch(e => failed(lost || e));
    return {};
  };
}

// "12 of 39 MB", or "12 MB" with no total
export function mbOf(got, total) {
  const mb = n => Math.round(n / 1e6);
  return total > got ? `${mb(got)} of ${mb(total)} MB` : `${mb(got)} MB`;
}
