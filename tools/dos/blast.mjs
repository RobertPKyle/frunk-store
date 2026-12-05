// Decompresses PKWARE Data Compression Library "implode" streams, as Apogee's
// installer archives (tools/dos/apogee.mjs) hold them: a port of Mark Adler's
// blast.c (zlib's contrib/blast).
const MAXBITS = 13;

function huffman(rep) {
  const length = [];
  for (const r of rep) for (let left = (r >> 4) + 1; left > 0; left--) length.push(r & 15);
  const count = new Int16Array(MAXBITS + 1);
  for (const len of length) count[len]++;
  const offs = new Int16Array(MAXBITS + 1);
  for (let len = 1; len < MAXBITS; len++) offs[len + 1] = offs[len] + count[len];
  const symbol = new Int16Array(length.length);
  length.forEach((len, sym) => { if (len) symbol[offs[len]++] = sym; });
  return { count, symbol };
}

const LITCODE = huffman([
  11, 124, 8, 7, 28, 7, 188, 13, 76, 4, 10, 8, 12, 10, 12, 10, 8, 23, 8,
  9, 7, 6, 7, 8, 7, 6, 55, 8, 23, 24, 12, 11, 7, 9, 11, 12, 6, 7, 22, 5,
  7, 24, 6, 11, 9, 6, 7, 22, 7, 11, 38, 7, 9, 8, 25, 11, 8, 11, 9, 12,
  8, 12, 5, 38, 5, 38, 5, 11, 7, 5, 6, 21, 6, 10, 53, 8, 7, 24, 10, 27,
  44, 253, 253, 253, 252, 252, 252, 13, 12, 45, 12, 45, 12, 61, 12, 45,
  44, 173]);
const LENCODE = huffman([2, 35, 36, 53, 38, 23]);
const DISTCODE = huffman([2, 20, 53, 230, 247, 151, 248]);
const LEN_BASE = [3, 2, 4, 5, 6, 7, 8, 9, 10, 12, 16, 24, 40, 72, 136, 264];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];

// Decompresses one stream starting at buf[pos]
export function blast(buf, pos = 0) {
  let bitbuf = 0, bitcnt = 0;
  const byte = () => {
    if (pos >= buf.length) throw new Error('blast: out of input');
    return buf[pos++];
  };
  const bits = need => {
    let val = bitbuf;
    while (bitcnt < need) { val |= byte() << bitcnt; bitcnt += 8; }
    bitbuf = val >>> need;
    bitcnt -= need;
    return val & ((1 << need) - 1);
  };
  const decode = h => {
    let bb = bitbuf, left = bitcnt, code = 0, first = 0, index = 0, len = 1, next = 1;
    for (;;) {
      while (left--) {
        code |= (bb & 1) ^ 1;   // codes are stored inverted
        bb >>= 1;
        const count = h.count[next++];
        if (code < first + count) {
          bitbuf = bb;
          bitcnt = (bitcnt - len) & 7;
          return h.symbol[index + (code - first)];
        }
        index += count;
        first = (first + count) << 1;
        code <<= 1;
        len++;
      }
      left = MAXBITS + 1 - len;
      if (left === 0) throw new Error('blast: bad code');
      bb = byte();
      if (left > 8) left = 8;
    }
  };

  let out = new Uint8Array(1 << 16), n = 0;
  const room = more => {
    if (n + more <= out.length) return;
    let size = out.length * 2;
    while (size < n + more) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(out.subarray(0, n));
    out = grown;
  };

  const lit = bits(8);
  if (lit > 1) throw new Error('blast: bad literal flag');
  const dict = bits(8);
  if (dict < 4 || dict > 6) throw new Error('blast: bad dictionary size');
  for (;;) {
    if (bits(1)) {
      const sym = decode(LENCODE);
      const len = LEN_BASE[sym] + bits(LEN_EXTRA[sym]);
      if (len === 519) break;   // end code
      const shift = len === 2 ? 2 : dict;
      const dist = (decode(DISTCODE) << shift) + bits(shift) + 1;
      if (dist > n) throw new Error('blast: distance too far back');
      room(len);
      for (let i = 0; i < len; i++, n++) out[n] = out[n - dist];
    } else {
      room(1);
      out[n++] = lit ? decode(LITCODE) : bits(8);
    }
  }
  return Buffer.from(out.buffer, 0, n);
}
