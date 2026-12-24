// Bomb Arena's sound effects and music, all synthesized with WebAudio: no
// audio files. Built like Pinball's sound.js: each effect is a few oscillators
// and filtered noise bursts on a "voice" (a gain and, off center, a stereo
// panner). Voices feed one master gain, a compressor working as a limiter and
// a soft clipper that keeps every peak under 1. At most MAX_VOICES effects
// play at once, and nodes are disconnected when their sound ends.
//
// Music is written below as notes. Each tune is rendered once into a buffer,
// off the main thread, and then only loops that buffer, so it costs the slow
// CPU almost nothing while a round is on.
//
//   const sound = createSound();
//   addEventListener('pointerdown', () => sound.unlock());
//   sound.music('lobby');
//   sound.play('boom', { size: 0.6, pan: -0.3 });   // pan -1 left .. 1 right
//
// The app keeps the sound setting; this only applies it.

const MAX_VOICES = 12;
const NOISE_LEN = 1;      // seconds of shared white noise, looped
const SILENT = 0.0001;    // exponential ramps can't reach 0
const MASTER = 0.8;
const MUSIC = 0.24;       // the tunes' level under the effects
const DUCKED = 0.22;      // of that, while paused
const FADE = 0.2;         // seconds of crossfade between tunes

// Sounds that may not repeat sooner than this (seconds): one blast breaks many
// crates, and a chain reaction sets off many bombs in the same tick
const GAP = {
  boom: 0.07, crate: 0.06, burn: 0.08, bounce: 0.04, kick: 0.04, drop: 0.03, item: 0.04,
  shield: 0.06, tunnel: 0.05, throw: 0.04, block: 0.05, move: 0.025, out: 0.05, curse: 0.05,
};
// ...and these make the one already playing bigger instead of being lost:
// how much louder for each one merged in, and at most
const GROW = { boom: [0.1, 1.5], crate: [0.1, 1.4], burn: [0.08, 1.3] };
// How many of the same may overlap
const SAME = { boom: 3, crate: 3, burn: 2, block: 2, tunnel: 3 };

// Stopped last when the voices run out
const LONG = new Set(['roundWin', 'matchWin', 'draw', 'hurry', 'go', 'out', 'curse']);
// The music steps back for these (seconds)
const DIP = { roundWin: 1.5, matchWin: 3, draw: 1.7 };

const mf = m => 440 * 2 ** ((m - 69) / 12);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// ---------- the tunes ----------
// `lead` has one string per bar: notes, '-' to hold and '.' to rest, sharing
// the bar evenly. `chords` has one or two chords per bar. `form` gives each bar
// a letter, and that letter picks its bass, stabs, arpeggio and drums:
//   bass   8 steps: r root, 3 third, 5 fifth, o octave, u a step under the root
//   stab   8 steps: x short chord, - held on
//   drums  16 steps: x loud, o soft
// `swing` is where the off-beat falls in a beat (0.5 is straight).

const BATTLE = {
  bpm: 140, swing: 0.5, shift: 0,
  form: 'aaabaaafcccdaaaf',
  chords: ['G', 'G', 'F', 'C', 'G', 'F', 'C', 'D7', 'Em', 'C', 'Am', 'D7', 'G', 'F', 'C Cm', 'D7'],
  lead: [
    'G5 . D5 . E5 F5 . D5', 'B4 . D5 B4 . G4 A4 A#4', 'A4 . C5 F5 . C5 D5 C5', 'E5 . C5 G4 . A4 B4 D5',
    'G5 . D5 . E5 F5 . D5', 'C5 . A4 C5 . F5 E5 D5', 'E5 . G5 E5 . C5 D5 D#5', 'D5 . F#4 A4 D5 - . .',
    'B5 - - G5 - - E5 -', 'G5 - - E5 - - C5 -', 'A4 C5 E5 A5 . G5 . E5', 'F#5 - - D5 . D5 E5 F#5',
    'G5 . D5 . E5 F5 . D5', 'C5 . A4 C5 . F5 . A5', 'G5 . E5 . D#5 . C5 .', 'D5 . D5 D5 . C5 B4 A4',
  ],
  bass: { a: 'r.ro.r5o', b: 'r.ro.55o', c: 'rrorrror', d: 'rrorr35o', f: 'r.r.rr5u' },
  stab: { a: '.x.x.x.x', b: '.x.x.xx.', c: 'x--x--x-', d: 'x--x.xxx', f: '.x.xx-..' },
  arp: 'cd',
  drums: {
    a: { kick: 'x...x...x...x...', clap: '....x.......x...', hat: '..x...x...x...xo', wood: 'x..x..o.....x.o.' },
    b: { kick: 'x...x...x...x.x.', clap: '....x.......x..o', hat: '..x...x...x...x.', wood: 'x..x..o...x.x.x.' },
    c: { kick: 'x..x..x.x..x..x.', clap: '....x.......x...', shaker: 'xoxoxoxoxoxoxoxo' },
    d: { kick: 'x..x..x.x..x..x.', clap: '....x...x.x.xoxx', shaker: 'xoxoxoxoxoxoxoxo' },
    f: { kick: 'x...x...x...x...', clap: '....x...x..xx.xx', hat: '..x...x.........' },
  },
  sound: {
    lead: { layers: [['square', 0, -5, 0.5], ['sawtooth', 0, 6, 0.5]], peak: 0.3, sustain: 0.55, decay: 0.09, cut: 2800, pan: 0.1, echo: 0.22 },
    stab: { peak: 0.42, sustain: 0.4, decay: 0.05, cut: 1900, pan: -0.3, gate: 0.5 },
    bass: { peak: 0.32, sustain: 0.6, decay: 0.1, cut: 700 },
    arp: { peak: 0.28, decay: 0.06, cut: 4000, pan: 0.4, echo: 0.3 },
    drums: 0.36,
  },
};

const TUNES = {
  // a lazy, swung stroll around the parking lot
  lobby: {
    bpm: 108, swing: 0.62, shift: 0,
    form: 'aaabaaafccccaabf',
    chords: ['F', 'D7', 'Gm', 'C7', 'F', 'D7', 'Gm C7', 'F', 'A#', 'Bdim', 'F', 'D7', 'G7', 'G7', 'C7', 'C7'],
    lead: [
      'C5 . A4 C5 . F5 . C5', 'D5 . C5 A4 . F#4 . .', 'G4 . A#4 D5 . G5 . D5', 'E5 - D5 C5 . A#4 . .',
      'A4 . C5 F5 . A5 . F5', 'F#5 - A5 F#5 . D5 . .', 'G5 . F5 D5 E5 . D5 C5', 'F5 . C5 . F4 . . .',
      'D5 - - F5 - - D5 .', 'D5 . F5 G#5 . F5 D5 .', 'C5 - - F5 - - A5 -', 'A5 . F#5 . D5 . C5 .',
      'B4 . D5 G5 . F5 . D5', 'B4 . B4 C5 . C#5 D5 .', 'E5 . G5 A#5 . G5 . E5', 'C5 . . G4 A4 A#4 B4 .',
    ],
    bass: { a: 'r...5...', b: 'r...5.5u', c: 'r..r5..5', f: 'r.5.r...' },
    stab: { a: '..x...x.', b: '..x...xx', c: '..x..x..', f: '..x.....' },
    arp: '',
    drums: {
      a: { kick: 'x.......o.......', snap: '....x.......x...', shaker: 'x.o.x.o.x.o.x.o.', wood: '......o.......x.' },
      b: { kick: 'x.......o.....o.', snap: '....x.......x...', shaker: 'x.o.x.o.x.o.x.o.', wood: 'x..x..o.........' },
      c: { kick: 'x.....o.x.......', snap: '....x.......x...', shaker: 'x.oox.oox.oox.oo' },
      f: { kick: 'x.......x.......', snap: '....x.......x.x.', shaker: 'x.o.x.o.x.......', wood: '..........x.x...' },
    },
    sound: {
      lead: { layers: [['triangle', 0, 0, 0.8], ['sine', 12, 3, 0.25]], peak: 0.36, sustain: 0.6, decay: 0.12, cut: 5000, pan: 0.1, echo: 0.2 },
      stab: { peak: 0.6, sustain: 0.3, decay: 0.05, cut: 1700, pan: -0.25, gate: 0.6 },
      bass: { peak: 0.42, sustain: 0.5, decay: 0.16, cut: 500 },
      drums: 0.42,
    },
  },
  battle: BATTLE,
  // the battle tune in minor, higher and faster, with a busier beat and one
  // high note that keeps knocking
  hurry: {
    ...BATTLE,
    bpm: 172, shift: 2, minor: true,
    chords: ['Gm', 'Gm', 'F', 'Cm', 'Gm', 'F', 'Cm', 'D7', 'D#', 'Cm', 'Adim', 'D7', 'Gm', 'F', 'Cm', 'D7'],
    bass: { a: 'rrorrror', b: 'rrorr55o', c: 'rorororo', d: 'rorr335o', f: 'rrrrr5ou' },
    arp: 'abcd',
    knock: 'x.x.x.xx',
    sound: { ...BATTLE.sound, arp: { ...BATTLE.sound.arp, peak: 0.16 } },
    drums: {
      a: { kick: 'x...x...x...x...', clap: '....x.......x...', hat: 'o.x.o.x.o.x.o.xo', shaker: 'xoxoxoxoxoxoxoxo' },
      b: { kick: 'x...x...x...x.x.', clap: '....x.......x.xx', hat: 'o.x.o.x.o.x.o.x.', shaker: 'xoxoxoxoxoxoxoxo' },
      c: { kick: 'x..xx..xx..xx..x', clap: '....x.......x...', hat: 'o.x.o.x.o.x.o.x.', shaker: 'xoxoxoxoxoxoxoxo' },
      d: { kick: 'x..xx..xx.x.x.x.', clap: '....x...x.x.xxxx', shaker: 'xoxoxoxoxoxoxoxo' },
      f: { kick: 'x...x...x...x...', clap: '....x...x.xxxxxx', hat: 'o.x.o.x.........' },
    },
  },
};

const RATE = 24000;       // plenty for music under effects; a tune is about 5 MB
const TAIL = 2;           // seconds rendered past the end, for echoes
// rendered ahead while the first one plays, so the change comes at once
const NEXT = { lobby: 'battle', battle: 'hurry' };

const PITCH = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
const QUALITY = { '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 10], dim: [0, 3, 6] };
const FLATTEN = { 4: 3, 11: 10 };   // what turns the battle tune's G major into minor

// Turn a tune into timed notes: [start, length, midi or [midi, ...], level]
function score(T) {
  const beat = 60 / T.bpm;
  const swung = f => f < 0.5 ? f * 2 * T.swing : T.swing + (f - 0.5) * 2 * (1 - T.swing);
  // seconds at a position counted in bars
  const at = x => { const b = x * 4 + 1e-9, whole = Math.floor(b); return (whole + swung(b - whole)) * beat; };

  const chordAt = x => {
    const inBar = T.chords[Math.floor(x + 1e-9)].split(' ');
    const [, root, kind] = /^([A-G]#?)(.*)$/.exec(inBar[Math.floor((x + 1e-9) % 1 * inBar.length)]);
    return { root: PITCH[root] + T.shift, steps: QUALITY[kind], fifth: kind === 'dim' ? 6 : 7 };
  };
  // the chord's notes, folded into the octave above `low`
  const voiced = (c, low) => c.steps.map(s => low + (((c.root + s - low) % 12) + 12) % 12).sort((a, b) => a - b);

  // steps shared evenly over a bar; '-' makes the note before it longer
  const line = (bar, tokens, pick) => {
    const out = [];
    tokens.forEach((k, i) => {
      const x = bar + i / tokens.length, end = at(bar + (i + 1) / tokens.length);
      if (k === '-') { if (out.length) out.at(-1)[1] = end - out.at(-1)[0]; } else if (k !== '.') {
        const [note, level = 1] = pick(k, x, i);
        out.push([at(x), end - at(x), note, level]);
      }
    });
    return out;
  };

  const parts = { lead: [], bass: [], stab: [], arp: [], knock: [], drums: [] };
  [...T.form].forEach((f, bar) => {
    parts.lead.push(...line(bar, T.lead[bar].split(' '), k => {
      const pc = PITCH[k.slice(0, -1)];
      return [12 * (Number(k.at(-1)) + 1) + (T.minor ? FLATTEN[pc] ?? pc : pc) + T.shift];
    }));
    parts.bass.push(...line(bar, [...T.bass[f]], (k, x, i) => {
      const c = chordAt(x), root = 33 + (((c.root - 33) % 12) + 12) % 12;
      return [root + { r: 0, 3: c.steps[1], 5: c.fifth, o: 12, u: -2 }[k], i % 4 ? 0.85 : 1];
    }));
    parts.stab.push(...line(bar, [...T.stab[f]], (k, x) => [voiced(chordAt(x), 57)]));
    if (T.arp.includes(f)) {
      parts.arp.push(...line(bar, [...'0121201201212012'], (k, x, i) => [voiced(chordAt(x), 72)[k], i % 4 ? 0.7 : 1]));
    }
    if (T.knock) parts.knock.push(...line(bar, [...T.knock], (k, x, i) => [86 + T.shift, i % 4 ? 0.7 : 1]));
    for (const [drum, steps] of Object.entries(T.drums[f])) {
      parts.drums.push(...line(bar, [...steps], k => [drum, k === 'x' ? 1 : 0.45]));
    }
  });
  return { parts, seconds: T.form.length * 4 * beat, beat };
}

// The drums are short enough to work out sample by sample, once
let kit = null;
function drumKit() {
  if (kit) return kit;
  const rnd = () => Math.random() * 2 - 1;
  const make = (dur, pan, fn) => {
    const d = new Float32Array(Math.round(dur * RATE));
    for (let i = 0; i < d.length; i++) {
      const t = i / RATE;
      d[i] = fn(t) * Math.min(1, (dur - t) * 100);   // ends at zero
    }
    return { d, l: Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2, r: Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2 };
  };
  let a = 0, b = 0;
  const bright = () => { a = b; b = rnd(); return (b - a) * 0.5; };   // noise without its lows
  const sin = (f, t) => Math.sin(2 * Math.PI * f * t);
  kit = {
    kick: make(0.26, 0, t => Math.sin(2 * Math.PI * (47 * t + 3 * (1 - Math.exp(-36 * t)))) * Math.exp(-t * 13)),
    clap: make(0.16, 0.08, t => (bright() * 0.9 + rnd() * 0.25) * Math.exp(-t * 27) + sin(195, t) * 0.4 * Math.exp(-t * 34)),
    snap: make(0.07, 0.08, t => (bright() * 0.7 + sin(1250, t) * 0.4) * Math.exp(-t * 70)),
    hat: make(0.09, 0.3, t => bright() * 0.6 * Math.exp(-t * 45)),
    shaker: make(0.05, -0.35, t => bright() * 0.38 * Math.min(1, t * 120) * Math.exp(-t * 60)),
    wood: make(0.07, -0.2, t => (sin(830, t) + sin(1270, t) * 0.5) * 0.42 * Math.exp(-t * 62)),
  };
  return kit;
}

// Render a tune into a buffer that loops without a seam: what still rings
// after the last bar is added to the first. The drums are mixed in here on the
// main thread, a few milliseconds at a time so that no frame is dropped.
async function renderTune(T) {
  const { parts, seconds, beat } = score(T);
  const len = Math.round(seconds * RATE);
  const off = new OfflineAudioContext(2, len + TAIL * RATE, RATE);

  // one echo for the whole tune, three quarters of a beat behind
  const echo = new DelayNode(off, { maxDelayTime: 1, delayTime: beat * 0.75 });
  const again = new GainNode(off, { gain: 0.3 });
  echo.connect(again).connect(echo);
  echo.connect(new StereoPannerNode(off, { pan: -0.4 })).connect(off.destination);

  // One instrument is a set of oscillators that run throughout and one gain
  // that opens for each note. That is far fewer nodes than one set per note,
  // and as the gain always glides from where it is, notes can't click.
  // layers: [wave, semitones up, cents, level], or one per note of a chord
  const play = (notes, { layers, peak, sustain = 0, decay, cut, pan = 0, gate = 0.85, echo: send = 0 }) => {
    if (!notes.length) return;
    const lp = new BiquadFilterNode(off, { type: 'lowpass', frequency: cut, Q: 0.8 });
    const g = new GainNode(off, { gain: 0 });
    const chord = Array.isArray(notes[0][2]);
    layers.forEach(([type, up, detune, level], k) => {
      const o = new OscillatorNode(off, { type, detune });
      for (const [t, , m] of notes) o.frequency.setValueAtTime(mf((chord ? m[k] : m) + up), t);
      o.connect(new GainNode(off, { gain: level })).connect(lp);
      o.start(0);
    });
    for (const [t, d, , level] of notes) {
      const end = t + d * (d > beat ? 0.92 : gate);
      g.gain.setTargetAtTime(peak * level, t, 0.003);
      g.gain.setTargetAtTime(peak * level * sustain, t + 0.014, decay);
      g.gain.setTargetAtTime(0, Math.max(end, t + 0.03), 0.018);
    }
    lp.connect(g);
    g.connect(new StereoPannerNode(off, { pan })).connect(off.destination);
    if (send) g.connect(new GainNode(off, { gain: send })).connect(echo);
  };
  const S = T.sound;
  play(parts.lead, S.lead);
  play(parts.bass, { layers: [['triangle', 0, 0, 0.8], ['square', 0, 0, 0.2]], ...S.bass });
  play(parts.stab, { layers: [-4, 0, 4].map(c => ['sawtooth', 0, c, 0.4]), ...S.stab });
  if (S.arp) play(parts.arp, { layers: [['triangle', 0, 0, 1]], ...S.arp });
  play(parts.knock, { layers: [['square', 0, 0, 1]], peak: 0.08, decay: 0.03, cut: 3500, pan: -0.5 });

  const long = await off.startRendering();
  const out = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: RATE });
  const pause = () => new Promise(done => setTimeout(done, 0));
  await pause();
  const drums = drumKit();
  let since = performance.now();
  for (const side of [0, 1]) {
    const from = long.getChannelData(side), to = out.getChannelData(side);
    to.set(from.subarray(0, len));
    for (let i = len; i < from.length; i++) to[i - len] += from[i];
    for (const [t, , name, level] of parts.drums) {
      if (performance.now() - since > 3) { await pause(); since = performance.now(); }
      const { d, l, r } = drums[name];
      const gain = level * S.drums * (side ? r : l);
      let k = Math.round(t * RATE);
      for (let i = 0; i < d.length; i++, k++) {
        if (k >= len) k -= len;
        to[k] += d[i] * gain;
      }
    }
  }
  return out;
}

export function createSound() {
  let ctx = null, master = null, noise = null;
  let bus = null, dip = null;                        // the music's own level, and its step back for fanfares
  let mode = 'all', asleep = false, ducked = false;
  let wanted = null, tune = null;                    // the tune asked for, and the one playing
  let lastResume = -1e9, live = 0, sleepTimer = 0;
  const loops = {};                                  // name -> 'busy', 'failed' or the finished buffer
  const voices = [];
  const last = {};                                   // name -> { t, v }: when it last started, and its voice

  function init() {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    voices.length = 0;
    live = 0;
    tune = null;
    for (const k in last) delete last[k];

    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -7;
    limit.knee.value = 6;
    limit.ratio.value = 8;
    limit.attack.value = 0.002;
    limit.release.value = 0.15;
    // The compressor lets the first milliseconds of a blast through, so a soft
    // clipper follows: straight up to 0.7, then bending over to stay under 1.
    // Its curve covers inputs up to 2, hence the half before it.
    const half = ctx.createGain();
    half.gain.value = 0.5;
    const clip = ctx.createWaveShaper();
    clip.curve = Float32Array.from({ length: 2049 }, (_, i) => {
      const x = (i / 1024 - 1) * 2, a = Math.abs(x);
      return a <= 0.7 ? x : Math.sign(x) * (0.7 + 0.27 * Math.tanh((a - 0.7) / 0.27));
    });
    master = ctx.createGain();
    master.gain.value = awake() ? MASTER : 0;
    master.connect(limit).connect(half).connect(clip).connect(ctx.destination);

    bus = ctx.createGain();
    bus.gain.value = MUSIC * (ducked ? DUCKED : 1);
    dip = ctx.createGain();
    bus.connect(dip).connect(master);

    const rate = ctx.sampleRate;
    noise = ctx.createBuffer(1, Math.floor(rate * NOISE_LEN), rate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    ctx.onstatechange = () => {
      if (running()) sync();
      // hidden and shown again so fast that the sleep landed after the wake-up
      else if (ctx.state === 'suspended' && awake()) resume();
    };
  }

  const running = () => ctx && ctx.state === 'running';
  const awake = () => !asleep && mode !== 'off';

  // A gamepad press may not count as a gesture, so this can be called often
  function resume() {
    lastResume = performance.now();
    try { ctx.resume().catch(() => {}); } catch {}
  }

  // With the sound off or the page hidden, the whole context sleeps and costs
  // nothing. It gets a moment to fade first, so stopping doesn't click.
  function settle() {
    if (!ctx) return;
    clearTimeout(sleepTimer);
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(awake() ? MASTER : 0, ctx.currentTime, 0.01);
    if (awake()) {
      if (!running()) resume();
      return;
    }
    for (const v of [...voices]) kill(v);
    sleepTimer = setTimeout(() => {
      if (!awake()) { try { ctx.suspend().catch(() => {}); } catch {} }
    }, 80);
  }

  // ---------- voices ----------

  function node(v, n) {
    v.nodes.push(n);
    live++;
    return n;
  }

  function free(v) {
    for (const n of v.nodes) { try { n.disconnect(); } catch {} }
    live -= v.nodes.length;
    v.nodes.length = 0;
    const i = voices.indexOf(v);
    if (i >= 0) voices.splice(i, 1);
    if (last[v.name]?.v === v) last[v.name].v = null;
  }

  // start a source, and free the voice when its last source has stopped
  function src(v, s, t, stop, offset) {
    if (offset === undefined) s.start(t); else s.start(t, offset);
    s.stop(stop);
    v.srcs.push(s);
    v.pending++;
    s.onended = () => { if (--v.pending === 0) free(v); };
  }

  function voice(name, gain, pan) {
    const v = { name, nodes: [], srcs: [], pending: 0, bus: null, pan: null, level: gain, merged: 0 };
    v.bus = node(v, ctx.createGain());
    if (Math.abs(pan) > 0.02) {
      // a panner takes 3 dB off a sound near the center: put them back
      v.level = gain * Math.SQRT2;
      v.pan = node(v, ctx.createStereoPanner());
      v.pan.pan.value = pan;
      v.bus.connect(v.pan).connect(master);
    } else v.bus.connect(master);
    v.bus.gain.value = v.level;
    return v;
  }

  // fade out fast and stop: what a sound gets when the voices run out
  function kill(v) {
    const i = voices.indexOf(v);
    if (i >= 0) voices.splice(i, 1);
    const now = ctx.currentTime;
    const g = v.bus.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + 0.012);
    for (const s of v.srcs) { try { s.stop(now + 0.015); } catch {} }
  }

  function oldest() {
    return voices.find(v => !LONG.has(v.name)) || voices[0];
  }

  // Another of the same in the same moment: the one playing gets louder, and
  // a blast gets a deeper second layer too, on the second and the fifth
  function merge(v, size) {
    const [step, most] = GROW[v.name];
    v.merged++;
    v.bus.gain.setTargetAtTime(v.level * Math.min(most, 1 + step * v.merged), ctx.currentTime, 0.008);
    if (v.pan) v.pan.pan.setTargetAtTime(v.pan.pan.value * 0.6, ctx.currentTime, 0.02);
    if (v.name === 'boom' && (v.merged === 1 || v.merged === 4)) {
      const t = ctx.currentTime + 0.002;
      hiss(v, t, { type: 'lowpass', f0: 2400, f1: 220, q: 0.6, dur: 0.6, peak: 0.6 });
      rumble(v, t, clamp(size + v.merged * 0.15, 0.4, 1));
    }
  }

  // ---------- building blocks ----------

  // percussive envelope: up in `attack`, down to silence at t + dur
  function env(param, t, peak, attack, dur) {
    param.setValueAtTime(SILENT, t);
    param.linearRampToValueAtTime(peak, t + attack);
    param.exponentialRampToValueAtTime(SILENT, t + Math.max(dur, attack + 0.005));
  }

  // An oscillator gliding from f0 to f1, through a lowpass [from, to] if `lp`.
  // `wob` is a vibrato [Hz at the start, Hz at the end, cents, cents at the end]:
  // fast and fading it's a spring, slow and growing it's a drunk.
  function tone(v, t, { type = 'sine', f0, f1 = f0, dur, peak = 0.3, attack = 0.002, glide = dur, lp = null, q = 1, wob = null, at = 0 }) {
    t += at;
    const o = node(v, ctx.createOscillator());
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + glide);
    if (wob) {
      const lfo = node(v, ctx.createOscillator());
      lfo.frequency.setValueAtTime(wob[0], t);
      lfo.frequency.linearRampToValueAtTime(wob[1], t + dur);
      const depth = node(v, ctx.createGain());
      depth.gain.setValueAtTime(wob[2], t);
      depth.gain.linearRampToValueAtTime(wob[3], t + dur);
      lfo.connect(depth).connect(o.detune);
      src(v, lfo, t, t + dur + 0.01);
    }
    const g = node(v, ctx.createGain());
    env(g.gain, t, peak, attack, dur);
    let out = o;
    if (lp) {
      const f = node(v, ctx.createBiquadFilter());
      f.type = 'lowpass';
      f.Q.value = q;
      f.frequency.setValueAtTime(lp[0], t);
      if (lp[1] !== lp[0]) f.frequency.exponentialRampToValueAtTime(lp[1], t + dur);
      out = o.connect(f);
    }
    out.connect(g).connect(v.bus);
    src(v, o, t, t + dur + 0.01);
  }

  // a burst of the shared noise through a filter sweeping f0 -> f1 (-> f2)
  function hiss(v, t, { dur, peak = 0.3, type = 'bandpass', f0, f1 = f0, f2 = 0, q = 1, attack = 0.001, at = 0 }) {
    t += at;
    const s = node(v, ctx.createBufferSource());
    s.buffer = noise;
    s.loop = true;
    const f = node(v, ctx.createBiquadFilter());
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f2) {
      f.frequency.exponentialRampToValueAtTime(f1, t + dur / 2);
      f.frequency.exponentialRampToValueAtTime(f2, t + dur);
    } else if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = node(v, ctx.createGain());
    env(g.gain, t, peak, attack, dur);
    s.connect(f).connect(g).connect(v.bus);
    src(v, s, t, t + dur + 0.01, Math.random() * NOISE_LEN * 0.95);
  }

  // A run of notes and chords: `seq` is [[midi or [midi, ...], seconds], ...].
  // n detuned oscillators share one lowpass and one envelope that is struck
  // again on each step, so a whole fanfare is n + 2 nodes.
  function arp(v, t, { seq, type = 'sawtooth', n = 2, peak = 0.25, cut = [3000, 3000], q = 3, sustain = 0.4, at = 0 }) {
    t += at;
    const f = node(v, ctx.createBiquadFilter());
    f.type = 'lowpass';
    f.Q.value = q;
    const g = node(v, ctx.createGain());
    const total = seq.reduce((sum, [, d]) => sum + d, 0);
    f.frequency.setValueAtTime(cut[0], t);
    if (cut[1] !== cut[0]) f.frequency.exponentialRampToValueAtTime(cut[1], t + total);
    const oscs = [];
    for (let k = 0; k < n; k++) {
      const o = node(v, ctx.createOscillator());
      o.type = type;
      o.detune.value = n > 1 ? (k / (n - 1) - 0.5) * 14 : 0;
      o.connect(f);
      oscs.push(o);
    }
    f.connect(g).connect(v.bus);
    const amp = peak / Math.sqrt(n);
    g.gain.setValueAtTime(SILENT, t);
    let ts = t;
    seq.forEach(([note, d], i) => {
      const chord = Array.isArray(note) ? note : [note];
      oscs.forEach((o, k) => o.frequency.setValueAtTime(mf(chord[k % chord.length]), ts));
      g.gain.linearRampToValueAtTime(amp, ts + 0.005);
      g.gain.exponentialRampToValueAtTime(i === seq.length - 1 ? SILENT : amp * sustain, ts + d);
      ts += d;
    });
    for (const o of oscs) src(v, o, t, ts + 0.01);
  }

  // A toy car's horn: two notes a third apart through a small, nasal speaker.
  // `bend` is how far the pitch has moved at the end; `dying` lets it fade away.
  function horn(v, t, { f = [349, 440], dur, peak = 0.3, bend = 1, dying = false, at = 0 }) {
    t += at;
    const body = node(v, ctx.createBiquadFilter());
    body.type = 'bandpass';
    body.frequency.setValueAtTime(1100, t);
    if (dying) body.frequency.exponentialRampToValueAtTime(350, t + dur);
    body.Q.value = 0.7;
    const g = node(v, ctx.createGain());
    g.gain.setValueAtTime(SILENT, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.01);
    if (dying) g.gain.exponentialRampToValueAtTime(peak * 0.5, t + dur * 0.7);
    else g.gain.setValueAtTime(peak, t + dur - 0.025);
    g.gain.linearRampToValueAtTime(0, t + dur);
    body.connect(g).connect(v.bus);
    for (const hz of f) {
      const o = node(v, ctx.createOscillator());
      o.type = 'square';
      o.frequency.setValueAtTime(hz, t);
      if (bend !== 1) {
        o.frequency.setValueAtTime(hz, t + dur * 0.25);
        o.frequency.exponentialRampToValueAtTime(hz * bend, t + dur);
      }
      o.connect(body);
      src(v, o, t, t + dur + 0.01);
    }
  }

  // the low end of a blast
  function rumble(v, t, s) {
    tone(v, t, { f0: 105 - 25 * s, f1: 34, glide: 0.25 + 0.2 * s, dur: 0.6 + 0.8 * s, peak: 0.42 + 0.15 * s });
    hiss(v, t, { type: 'lowpass', f0: 480, f1: 100, dur: 0.75 + 0.95 * s, attack: 0.03, peak: 0.42 + 0.25 * s });
  }

  const wobble = (amount = 0.06) => 1 + (Math.random() - 0.5) * amount;
  const steps = (notes, d, lastD = d) => notes.map((m, i) => [m, i === notes.length - 1 ? lastD : d]);

  // ---------- the sounds ----------
  // midi notes: G major, the battle tune's key

  const SOUNDS = {
    // the latch clicks, the lid pops up, the bomb lands
    drop(v, t) {
      const r = wobble(0.1);
      hiss(v, t, { f0: 2600, q: 1.5, dur: 0.02, peak: 0.3 });
      tone(v, t, { f0: 170 * r, f1: 460 * r, glide: 0.05, dur: 0.075, peak: 0.34 });
      tone(v, t, { f0: 190 * r, f1: 70, dur: 0.13, peak: 0.55, at: 0.055 });
      hiss(v, t, { type: 'lowpass', f0: 900, dur: 0.03, peak: 0.25, at: 0.055 });
    },
    kick(v, t) {
      const r = wobble();
      tone(v, t, { f0: 210, f1: 55, dur: 0.1, peak: 0.6 });
      hiss(v, t, { type: 'lowpass', f0: 1800, f1: 500, dur: 0.04, peak: 0.4 });
      tone(v, t, { type: 'triangle', f0: 230 * r, f1: 340 * r, dur: 0.3, peak: 0.28, wob: [26, 34, 420, 40], at: 0.015 });
    },
    bounce(v, t) {
      const r = wobble(0.12);
      tone(v, t, { type: 'triangle', f0: 300 * r, f1: 520 * r, dur: 0.2, peak: 0.34, wob: [30, 38, 350, 30] });
      tone(v, t, { f0: 160, f1: 80, dur: 0.06, peak: 0.35 });
    },
    throw(v, t) {
      hiss(v, t, { f0: 400, f1: 2400, q: 1.6, dur: 0.32, attack: 0.09, peak: 0.85 });
      tone(v, t, { f0: 260, f1: 880, dur: 0.3, attack: 0.04, peak: 0.2 });
    },
    boom(v, t, s) {
      const r = wobble(0.12);
      tone(v, t, { type: 'triangle', f0: 340 * r, f1: 58, glide: 0.1, dur: 0.16, peak: 0.5 });
      hiss(v, t, { type: 'lowpass', f0: 2600 * r, f1: 160, q: 0.6, dur: 0.45 + 0.4 * s, peak: 0.8 });
      hiss(v, t, { f0: 950 * r, q: 0.7, dur: 0.05, peak: 0.45 });
      rumble(v, t, s);
    },
    // a crack, then bits of wood landing
    crate(v, t) {
      hiss(v, t, { f0: 1500 * wobble(0.3), q: 0.8, dur: 0.07, peak: 0.8 });
      tone(v, t, { type: 'triangle', f0: 270, f1: 140, dur: 0.08, peak: 0.5 });
      for (let i = 0; i < 4; i++) {
        const at = 0.03 + i * 0.035 + Math.random() * 0.02, fall = 1 - i * 0.18;
        if (i % 2) hiss(v, t, { f0: 1100 + Math.random() * 1600, q: 3, dur: 0.05, peak: 1.1 * fall, at });
        else tone(v, t, { type: 'triangle', f0: 380 + Math.random() * 420, dur: 0.06, peak: 0.45 * fall, at });
      }
    },
    item(v, t) {
      tone(v, t, { type: 'triangle', f0: mf(84), f1: mf(86), glide: 0.03, dur: 0.1, peak: 0.4 });
      tone(v, t, { type: 'triangle', f0: mf(91), f1: mf(93), glide: 0.03, dur: 0.24, peak: 0.42, at: 0.075 });
      tone(v, t, { f0: mf(105), dur: 0.12, peak: 0.06, at: 0.09 });
    },
    // a glassy bubble that takes the hit and rings
    shield(v, t) {
      tone(v, t, { f0: 150, f1: 70, dur: 0.12, peak: 0.45 });
      tone(v, t, { type: 'triangle', f0: 900, f1: 560, glide: 0.12, dur: 0.45, peak: 0.24, wob: [14, 8, 60, 15] });
      tone(v, t, { f0: 1490, f1: 1390, dur: 0.38, peak: 0.14 });
      hiss(v, t, { f0: 3200, f1: 900, q: 1.5, dur: 0.16, peak: 0.3 });
    },
    curse(v, t) {
      tone(v, t, { type: 'sawtooth', f0: 520, f1: 130, dur: 0.9, attack: 0.02, peak: 0.36, lp: [1700, 420], q: 4, wob: [5, 9, 90, 260] });
      tone(v, t, { type: 'triangle', f0: 370, f1: 92, dur: 0.9, attack: 0.02, peak: 0.2, wob: [5, 9, 90, 260] });
    },
    burn(v, t) {
      hiss(v, t, { type: 'highpass', f0: 2600, f1: 5200, q: 0.7, dur: 0.24, attack: 0.01, peak: 0.26 });
      tone(v, t, { f0: 520, f1: 210, dur: 0.09, peak: 0.16 });
    },
    // hit, tires spinning around, and the horn gives up
    out(v, t) {
      tone(v, t, { f0: 180, f1: 48, dur: 0.16, peak: 0.6 });
      hiss(v, t, { f0: 1500, f1: 800, q: 5, dur: 0.5, attack: 0.02, peak: 0.5 });
      tone(v, t, { type: 'triangle', f0: 640, f1: 210, dur: 0.6, attack: 0.01, peak: 0.36, wob: [11, 4, 380, 260] });
      horn(v, t, { dur: 0.85, peak: 0.32, bend: 0.42, dying: true, at: 0.42 });
    },
    tunnel(v, t) {
      hiss(v, t, { f0: 350, f1: 1700, f2: 450, q: 1.3, dur: 0.34, attack: 0.1, peak: 0.75 });
      tone(v, t, { f0: 120, f1: 210, dur: 0.28, attack: 0.08, peak: 0.2 });
    },
    tick(v, t) {
      tone(v, t, { type: 'square', f0: mf(74), dur: 0.18, peak: 0.27, lp: [2600, 900] });
      tone(v, t, { f0: mf(62), dur: 0.14, peak: 0.3 });
    },
    go(v, t) {
      arp(v, t, { seq: [[74, 0.06], [[79, 83, 86], 0.55]], type: 'square', n: 3, peak: 0.24, cut: [4200, 1800], q: 1 });
      tone(v, t, { f0: mf(43), dur: 0.4, peak: 0.4, at: 0.06 });
      hiss(v, t, { type: 'highpass', f0: 3500, dur: 0.3, peak: 0.1, at: 0.06 });
    },
    hurry(v, t) {
      arp(v, t, { seq: steps([80, 74, 80, 74, 80, 74, 80, 74], 0.125), type: 'square', n: 2, peak: 0.2, cut: [1800, 3600], q: 2, sustain: 0.6 });
      for (const at of [0, 0.25, 0.5, 0.75]) tone(v, t, { f0: 110, f1: 55, dur: 0.16, peak: 0.34, at });
    },
    block(v, t) {
      const r = wobble(0.1);
      tone(v, t, { f0: 125 * r, f1: 46, dur: 0.15, peak: 0.48 });
      hiss(v, t, { type: 'lowpass', f0: 750 * r, f1: 250, dur: 0.09, peak: 0.42 });
      hiss(v, t, { f0: 1900, q: 1, dur: 0.05, peak: 0.1, at: 0.03 });
    },
    join(v, t) {
      horn(v, t, { dur: 0.09, peak: 0.3 });
      horn(v, t, { dur: 0.17, peak: 0.3, at: 0.15 });
    },
    leave(v, t) {
      horn(v, t, { dur: 0.1, peak: 0.27 });
      horn(v, t, { f: [262, 330], dur: 0.28, peak: 0.27, bend: 0.8, at: 0.15 });
    },
    move(v, t) {
      tone(v, t, { type: 'triangle', f0: 1500, f1: 1050, dur: 0.03, peak: 0.2 });
    },
    pick(v, t) {
      tone(v, t, { f0: 300, f1: 620, glide: 0.05, dur: 0.08, peak: 0.4 });
      tone(v, t, { type: 'triangle', f0: mf(79), dur: 0.16, peak: 0.34, at: 0.05 });
    },
    roundWin(v, t) {
      arp(v, t, {
        seq: [...steps([67, 71, 74], 0.09), [[71, 74, 79], 0.27], [[72, 76, 81], 0.18], [[74, 79, 83], 0.78]],
        n: 3, peak: 0.3, cut: [1800, 5000], sustain: 0.5,
      });
      tone(v, t, { f0: mf(43), dur: 0.25, peak: 0.36, at: 0.27 });
      tone(v, t, { f0: mf(43), dur: 0.6, peak: 0.4, at: 0.72 });
      hiss(v, t, { type: 'highpass', f0: 4000, dur: 0.6, peak: 0.12, at: 0.72 });
    },
    matchWin(v, t) {
      arp(v, t, {
        seq: [
          ...steps([62, 67, 71], 0.11), [[67, 71, 74], 0.33], [[65, 69, 72], 0.33], [[67, 72, 76], 0.33],
          [[71, 74, 79], 0.22], [[72, 76, 81], 0.11], [[74, 78, 81], 0.33], [[74, 79, 83], 1.02],
        ],
        n: 3, peak: 0.3, cut: [1500, 5500], sustain: 0.55,
      });
      arp(v, t, { seq: steps([86, 83, 86, 91], 0.09, 0.5), type: 'triangle', peak: 0.22, cut: [7000, 7000], q: 1, at: 1.98 });
      [[43, 0.33], [41, 0.66], [48, 0.99], [43, 1.32], [38, 1.65]].forEach(([m, at]) => tone(v, t, { f0: mf(m), dur: 0.28, peak: 0.4, at }));
      tone(v, t, { f0: mf(43), dur: 0.95, peak: 0.45, at: 1.98 });
      for (const at of [0.33, 1.98]) hiss(v, t, { type: 'highpass', f0: 3800, dur: 0.7, peak: 0.12, at });
      horn(v, t, { f: [392, 494], dur: 0.09, peak: 0.34, at: 2.5 });
      horn(v, t, { f: [392, 494], dur: 0.2, peak: 0.34, at: 2.65 });
    },
    // two hopeful steps, then the air goes out of the tire
    draw(v, t) {
      arp(v, t, { seq: [[67, 0.16], [71, 0.16], [[70, 66], 0.34]], type: 'square', peak: 0.24, cut: [2200, 900], q: 2 });
      tone(v, t, { type: 'sawtooth', f0: 420, f1: 62, dur: 1.0, attack: 0.03, peak: 0.26, lp: [2000, 300], q: 2, wob: [24, 7, 120, 420], at: 0.66 });
      hiss(v, t, { f0: 2600, f1: 600, q: 0.8, dur: 0.95, attack: 0.05, peak: 0.16, at: 0.66 });
      tone(v, t, { f0: 95, f1: 50, dur: 0.14, peak: 0.45, at: 1.58 });
    },
  };

  // ---------- music ----------

  // Start or stop music so that it matches what was asked for last. The tune
  // playing goes on until the next one is ready.
  function sync() {
    const name = mode === 'all' ? wanted : null;
    if (!name) { stopTune(); return; }
    if (!loops[name]) render(name);
    if (typeof loops[name] !== 'object') return;
    if (running() && tune?.name !== name) {
      const cross = !!tune;
      stopTune();
      startTune(name, cross ? FADE : 0.015);
    }
    // get the next ones ready, one at a time
    if (!tune) return;
    for (let n = NEXT[name]; n; n = NEXT[n]) {
      if (!loops[n]) render(n);
      if (loops[n] === 'busy') break;
    }
  }

  function render(name) {
    loops[name] = 'busy';
    renderTune(TUNES[name]).then(
      buffer => { loops[name] = buffer; sync(); },
      () => { loops[name] = 'failed'; if (wanted === name) stopTune(); },
    ).catch(() => {});
  }

  function startTune(name, fade) {
    const v = tune = { name, nodes: [], srcs: [] };
    const now = ctx.currentTime;
    const s = node(v, ctx.createBufferSource());
    s.buffer = loops[name];
    s.loop = true;
    v.gain = node(v, ctx.createGain()).gain;
    v.gain.setValueAtTime(0, now);
    v.gain.linearRampToValueAtTime(1, now + fade);
    s.connect(v.nodes[1]).connect(bus);
    s.onended = () => free(v);
    s.start(now);
    v.srcs.push(s);
  }

  function stopTune() {
    if (!tune) return;
    const v = tune, now = ctx.currentTime;
    tune = null;
    v.gain.cancelScheduledValues(now);
    v.gain.setValueAtTime(v.gain.value, now);
    v.gain.linearRampToValueAtTime(0, now + FADE);
    v.srcs[0].stop(now + FADE + 0.01);
  }

  // ---------- the app's side ----------

  return {
    unlock() {
      try {
        if (!ctx || ctx.state === 'closed') init();
        // a press means the page is back, even if nobody said so
        if (asleep && !document.hidden) { asleep = false; settle(); }
        else if (awake() && !running()) resume();
      } catch { ctx = null; }
    },

    setMode(value) {
      if (value !== 'all' && value !== 'fx' && value !== 'off') return;
      if (value === mode) return;
      mode = value;
      settle();
      sync();
    },

    play(name, opts = {}) {
      const fn = Object.hasOwn(SOUNDS, name) ? SOUNDS[name] : null;
      if (!fn || !ctx || !awake()) return;
      if (!running()) {
        if (performance.now() - lastResume > 500) resume();
        return;
      }
      const t = ctx.currentTime;
      const gain = clamp(Number(opts?.gain ?? 1) || 0, 0, 1);
      if (gain < 0.01) return;
      const size = clamp(Number(opts?.size) || 0, 0, 1);
      const before = last[name];
      if (GAP[name] && before && t - before.t < GAP[name]) {
        if (GROW[name] && before.v) merge(before.v, size);
        return;
      }
      if (SAME[name]) {
        const same = voices.filter(v => v.name === name);
        if (same.length >= SAME[name]) kill(same[0]);
      }
      while (voices.length >= MAX_VOICES) kill(oldest());
      const v = voice(name, gain, clamp(Number(opts?.pan) || 0, -1, 1));
      voices.push(v);
      last[name] = { t, v };
      try { fn(v, t + 0.002, size); } catch { kill(v); free(v); }
      if (!v.pending) free(v);
      if (DIP[name]) {
        dip.gain.cancelScheduledValues(t);
        dip.gain.setTargetAtTime(0.3, t, 0.03);
        dip.gain.setTargetAtTime(1, t + DIP[name], 0.25);
      }
    },

    music(name) {
      name ??= null;
      if (name !== null && !Object.hasOwn(TUNES, name)) return;
      if (name === wanted) return;
      wanted = name;
      sync();
    },

    duck(on) {
      ducked = !!on;
      if (ctx) bus.gain.setTargetAtTime(MUSIC * (ducked ? DUCKED : 1), ctx.currentTime, 0.06);
    },

    suspend() {
      asleep = true;
      settle();
    },
    resume() {
      asleep = false;
      settle();
    },

    // for checks: what is playing, and audio nodes alive (not counting the master chain)
    stats() {
      return {
        state: ctx ? ctx.state : 'none', voices: voices.length, nodes: live, tune: tune?.name ?? null,
        loops: Object.fromEntries(Object.entries(loops).map(([k, b]) => [k, typeof b === 'object' ? b.duration : b])),
      };
    },
  };
}
