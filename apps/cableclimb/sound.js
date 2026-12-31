// Cable Climb's sound effects and music, all synthesized with WebAudio as they
// play: no audio files. Built like Pinball's sound.js: each effect is a few
// oscillators and filtered noise bursts with short envelopes, on a "voice" (a
// gain and, off center, a stereo panner). At most MAX_VOICES effects play at
// once; a new one stops the oldest. Voices and music feed one master gain, a
// compressor working as a limiter and a soft clipper that keeps every peak
// under 1. Nodes are disconnected when their sound ends.
//
// The winch, the wind and the music are "beds": a fixed set of nodes made once
// when they start. The calls made every frame only move their AudioParams.
//
//   const sound = createSound();
//   addEventListener('pointerdown', () => sound.unlock());
//   sound.play('grab', { pan: 0.2 });              // pan -1 left .. 1 right
//   sound.play('fallEnd', { size: 0.7 });
//   sound.reel(0.8); ... sound.reel(null);         // every frame while reeling
//   sound.music({ height: 0.4, falling: false, paused: false });   // every frame
//
// The app keeps the on/off preferences; this only applies them.

const MAX_VOICES = 10;
const NOISE_LEN = 2;      // seconds of shared white noise, looped
const SILENT = 0.0001;    // exponential ramps can't reach 0
const MASTER = 0.8;
const MUSIC = 0.13;       // the music's level under the effects
const AHEAD = 1.2;        // seconds of music written ahead, so a slow second leaves no hole
const FED = 0.5;          // the winch and the wind fade out when nobody calls for this long (hidden page)

// Sounds that may not repeat sooner than this (seconds): a car rattling in a
// corner bumps many times a second. A clearly harder hit still gets through.
const GAP = { bump: 0.06, boing: 0.08, grab: 0.04, grabSoft: 0.04, slick: 0.06, release: 0.04, fire: 0.05, miss: 0.08, creak: 0.2, snap: 0.05, tap: 0.03 };

// Stopped last when the voices run out
const LONG = new Set(['win', 'zone', 'best', 'fallEnd', 'saved', 'tow']);
// The music steps back for these (seconds)
const DIP = { win: 3.6, zone: 1.2 };

const mf = m => 440 * 2 ** ((m - 69) / 12);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (x, otherwise) => (Number.isFinite(Number(x)) ? Number(x) : otherwise);

// ---------- the music's keys ----------
// The mountain in seven equal steps, about one for each zone. `tonic` and
// `scale` give the notes, `walk` is a ring of chords (scale steps from 0) in
// which neighbours follow each other well. None has a diminished fifth, and
// none a flat ninth. `major` is the pitch class of the major scale with the
// same notes: the plucks use it, and effects with a tune are moved into it.

const STAGES = [
  { tonic: 5, scale: [0, 2, 4, 5, 7, 9, 11], walk: [0, 5, 3, 1, 4], major: 5 },    // F major, warm
  { tonic: 2, scale: [0, 2, 3, 5, 7, 8, 10], walk: [0, 5, 3, 6, 2], major: 5 },    // D minor
  { tonic: 9, scale: [0, 2, 3, 5, 7, 9, 10], walk: [0, 3, 6, 2, 4], major: 7 },    // A dorian
  { tonic: 0, scale: [0, 2, 4, 6, 7, 9, 11], walk: [0, 1, 4, 2, 5], major: 7 },    // C lydian
  { tonic: 7, scale: [0, 2, 4, 6, 7, 9, 11], walk: [0, 1, 4, 2, 5], major: 2 },    // G lydian, glassy
  { tonic: 4, scale: [0, 2, 3, 5, 7, 9, 10], walk: [0, 3, 6, 2, 4], major: 2 },    // E dorian
  { tonic: 11, scale: [0, 2, 3, 5, 7, 8, 10], walk: [0, 5, 2, 6, 3], major: 2 },   // B minor, cold
];
const PENTA = [0, 2, 4, 7, 9];
const LADDER = 9;         // plucks walk up and down this many steps of the pentatonic

// the lowest note of a pitch class that is not under `low`
const fold = (pc, low) => low + (((pc - low) % 12) + 12) % 12;

export function createSound() {
  let ctx = null, master = null, fx = null, tunes = null, dip = null, noise = null, padWave = null;
  let on = true, musicOn = true, lastResume = -1e9, live = 0;
  let winch = null, air = null, mu = null, fading = null;   // the beds; `fading` is music on its way out
  let stage = 0;                                            // kept with the music off too: effects follow its key
  const voices = [];
  const last = {};                                          // name -> { t, level } of the last time it played

  function init() {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    voices.length = 0;
    live = 0;
    winch = air = mu = fading = null;
    for (const k in last) delete last[k];

    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -7;
    limit.knee.value = 6;
    limit.ratio.value = 8;
    limit.attack.value = 0.002;
    limit.release.value = 0.15;
    // The compressor lets the first milliseconds of a hit through, so a soft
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
    master.gain.value = MASTER;
    master.connect(limit).connect(half).connect(clip).connect(ctx.destination);

    fx = ctx.createGain();
    fx.gain.value = on ? 1 : 0;
    fx.connect(master);
    tunes = ctx.createGain();
    tunes.gain.value = MUSIC;
    dip = ctx.createGain();
    tunes.connect(dip).connect(master);

    const rate = ctx.sampleRate;
    noise = ctx.createBuffer(1, Math.floor(rate * NOISE_LEN), rate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // the pads' wave: a soft organ, so that a phone's small speaker still has
    // overtones to play when it can't play the low notes themselves
    padWave = ctx.createPeriodicWave(new Float32Array(8), Float32Array.of(0, 1, 0.5, 0.34, 0.18, 0.1, 0.07, 0.04));
  }

  const running = () => ctx && ctx.state === 'running';

  // A gamepad press may not count as a gesture, so this can be called often
  function resume() {
    lastResume = performance.now();
    try { ctx.resume().catch(() => {}); } catch {}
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
  }

  // start a source, and free the voice when its last source has stopped
  function src(v, s, t, stop, offset) {
    if (offset === undefined) s.start(t); else s.start(t, offset);
    if (stop) s.stop(stop);
    v.srcs.push(s);
    v.pending++;
    s.onended = () => { if (--v.pending === 0) free(v); };
  }

  function voice(name, gain, pan) {
    const v = { name, nodes: [], srcs: [], pending: 0, bus: null };
    v.bus = node(v, ctx.createGain());
    v.bus.gain.value = gain;
    if (Math.abs(pan) > 0.02) {
      // a panner takes 3 dB off a sound near the center: put them back
      v.bus.gain.value = gain * Math.SQRT2;
      const p = node(v, ctx.createStereoPanner());
      p.pan.value = pan;
      v.bus.connect(p).connect(fx);
    } else v.bus.connect(fx);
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

  // ---------- building blocks ----------

  // percussive envelope: up in `attack`, down to silence at t + dur. With
  // `hold` it sings on for that long before it dies away.
  function env(param, t, peak, attack, dur, hold = 0) {
    param.setValueAtTime(SILENT, t);
    param.linearRampToValueAtTime(peak, t + attack);
    if (hold > attack) param.linearRampToValueAtTime(peak * 0.7, t + hold);
    param.exponentialRampToValueAtTime(SILENT, t + Math.max(dur, attack + 0.005));
  }

  // An oscillator gliding from f0 to f1, through a filter [from, to] if `cut`.
  // `wob` is a vibrato [Hz at the start, Hz at the end, cents, cents at the
  // end]: fast and fading it's a spring, slow and growing it's a sigh.
  function tone(v, t, { type = 'sine', f0, f1 = f0, dur, peak = 0.3, attack = 0.002, glide = dur, cut = null, pass = 'lowpass', q = 1, wob = null, hold = 0, at = 0 }) {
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
    env(g.gain, t, peak, attack, dur, hold);
    let out = o;
    if (cut) {
      const f = node(v, ctx.createBiquadFilter());
      f.type = pass;
      f.Q.value = q;
      f.frequency.setValueAtTime(cut[0], t);
      if (cut[1] !== cut[0]) f.frequency.exponentialRampToValueAtTime(cut[1], t + dur);
      out = o.connect(f);
    }
    out.connect(g).connect(v.bus);
    src(v, o, t, t + dur + 0.01);
  }

  // a burst of the shared noise through a filter sweeping f0 -> f1
  function hiss(v, t, { dur, peak = 0.3, type = 'bandpass', f0, f1 = f0, q = 1, attack = 0.001, at = 0 }) {
    t += at;
    const s = node(v, ctx.createBufferSource());
    s.buffer = noise;
    s.loop = true;
    const f = node(v, ctx.createBiquadFilter());
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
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

  // one chord that opens slowly, stays a moment and closes
  function swell(v, t, { notes, dur, attack, peak = 0.3, cut, at = 0 }) {
    t += at;
    const f = node(v, ctx.createBiquadFilter());
    f.type = 'lowpass';
    f.frequency.setValueAtTime(cut[0], t);
    f.frequency.exponentialRampToValueAtTime(cut[1], t + attack);
    f.frequency.exponentialRampToValueAtTime(cut[0], t + dur);
    const g = node(v, ctx.createGain());
    const amp = peak / Math.sqrt(notes.length);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + attack);
    g.gain.linearRampToValueAtTime(amp * 0.6, t + attack + (dur - attack) * 0.4);
    g.gain.linearRampToValueAtTime(0, t + dur);
    f.connect(g).connect(v.bus);
    notes.forEach((m, i) => {
      const o = node(v, ctx.createOscillator());
      o.type = 'sawtooth';
      o.frequency.value = mf(m);
      o.detune.value = i % 2 ? 5 : -5;
      o.connect(f);
      src(v, o, t, t + dur + 0.01);
    });
  }

  const wobble = (amount = 0.06) => 1 + (Math.random() - 0.5) * amount;
  const steps = (notes, d, lastD = d) => notes.map((m, i) => [m, i === notes.length - 1 ? lastD : d]);
  // The tunes below are written in G major. This moves them into the key the
  // music has at this height, at most five half steps down.
  const shift = () => (STAGES[stage].major + 10) % 12 - 5;
  const moved = seq => { const k = shift(); return seq.map(([m, d]) => [Array.isArray(m) ? m.map(x => x + k) : m + k, d]); };

  // ---------- the sounds ----------

  const SOUNDS = {
    fire(v, t) {
      const r = wobble(0.08);
      hiss(v, t, { f0: 900, f1: 3400, q: 1.1, dur: 0.11, attack: 0.006, peak: 0.7 });
      tone(v, t, { f0: 420 * r, f1: 130, dur: 0.06, peak: 0.45 });
      tone(v, t, { type: 'triangle', f0: 480 * r, f1: 1500 * r, dur: 0.09, peak: 0.12 });
    },
    // A low knock, two short ring notes of the steel, then the charger's tick.
    // Heard thousands of times: nothing long, and little above 4 kHz.
    grab(v, t) {
      const r = wobble(0.08);
      tone(v, t, { type: 'triangle', f0: 230 * r, f1: 115, glide: 0.05, dur: 0.1, peak: 0.46 });
      hiss(v, t, { type: 'lowpass', f0: 1900, f1: 700, dur: 0.022, peak: 0.42 });
      tone(v, t, { f0: 870 * r, dur: 0.09, peak: 0.17 });
      tone(v, t, { f0: 1390 * r, dur: 0.06, peak: 0.09 });
      tone(v, t, { type: 'triangle', f0: 2300, f1: 1900, dur: 0.014, attack: 0.001, peak: 0.12, at: 0.05 });
    },
    grabSoft(v, t) {
      const r = wobble(0.08);
      tone(v, t, { f0: 185 * r, f1: 85, dur: 0.11, peak: 0.45 });
      tone(v, t, { type: 'triangle', f0: 420 * r, f1: 250, dur: 0.08, peak: 0.3 });
      hiss(v, t, { type: 'lowpass', f0: 650, dur: 0.04, peak: 0.45 });
      tone(v, t, { type: 'triangle', f0: 2300, f1: 1900, dur: 0.014, attack: 0.001, peak: 0.07, at: 0.05 });
    },
    // the zip of the cable winding back in, and a dry little stop
    miss(v, t) {
      hiss(v, t, { f0: 2400, f1: 800, q: 1.6, dur: 0.18, attack: 0.01, peak: 0.6 });
      tone(v, t, { type: 'triangle', f0: 610, f1: 300, dur: 0.19, attack: 0.006, peak: 0.22 });
      tone(v, t, { f0: 230, f1: 150, dur: 0.05, peak: 0.3, at: 0.17 });
    },
    slick(v, t) {
      const r = wobble(0.05);
      tone(v, t, { f0: 2350 * r, dur: 0.3, peak: 0.24 });
      tone(v, t, { f0: 3710 * r, dur: 0.18, peak: 0.11 });
      tone(v, t, { type: 'triangle', f0: 1180 * r, f1: 1120 * r, dur: 0.09, peak: 0.16 });
      hiss(v, t, { f0: 3000, f1: 1500, q: 1, dur: 0.03, peak: 0.25 });
    },
    // Slow saws through a narrow filter: each tooth is one slip of the rust
    creak(v, t) {
      const r = wobble(0.2);
      tone(v, t, { type: 'sawtooth', f0: 34 * r, f1: 62 * r, dur: 0.6, attack: 0.05, peak: 2.4, cut: [620 * r, 1050 * r], pass: 'bandpass', q: 7 });
      tone(v, t, { type: 'sawtooth', f0: 47 * r, f1: 38 * r, dur: 0.45, attack: 0.08, peak: 1.4, cut: [1300 * r, 900 * r], pass: 'bandpass', q: 9, at: 0.06 });
    },
    snap(v, t) {
      const r = wobble(0.1);
      hiss(v, t, { f0: 1700, f1: 800, q: 0.6, dur: 0.15, peak: 1.2 });
      tone(v, t, { type: 'triangle', f0: 360 * r, f1: 85, glide: 0.07, dur: 0.14, peak: 0.6 });
      tone(v, t, { f0: 640 * r, f1: 590 * r, dur: 0.22, peak: 0.16 });
      tone(v, t, { f0: 1010 * r, f1: 960 * r, dur: 0.16, peak: 0.1 });
      // flakes of rust falling after it
      for (let i = 0; i < 3; i++) {
        hiss(v, t, { f0: 1500 + Math.random() * 1500, q: 4, dur: 0.035, peak: 0.6 - i * 0.16, at: 0.09 + i * 0.05 + Math.random() * 0.02 });
      }
    },
    release(v, t) {
      hiss(v, t, { f0: 1400, f1: 2600, q: 1.2, dur: 0.04, attack: 0.003, peak: 0.2 });
      tone(v, t, { f0: 560, f1: 820, dur: 0.05, attack: 0.003, peak: 0.13 });
    },
    // an empty tin car: a thud, its hollow body, and something loose inside
    bump(v, t) {
      const r = wobble(0.14);
      tone(v, t, { f0: 175 * r, f1: 78, dur: 0.13, peak: 0.36 });
      hiss(v, t, { f0: 460 * r, q: 3, dur: 0.11, peak: 1.2 });
      tone(v, t, { type: 'triangle', f0: 410 * r, f1: 320 * r, dur: 0.09, peak: 0.24 });
      for (let i = 0; i < 3; i++) {
        hiss(v, t, { f0: 2100 * wobble(0.3), q: 5, dur: 0.02, peak: 0.5 - i * 0.13, at: 0.045 + i * 0.034 + Math.random() * 0.01 });
      }
    },
    boing(v, t) {
      const r = wobble(0.12);
      tone(v, t, { type: 'triangle', f0: 200 * r, f1: 420 * r, dur: 0.5, peak: 0.42, wob: [24, 13, 520, 40] });
      tone(v, t, { f0: 130, f1: 70, dur: 0.1, peak: 0.4 });
    },
    fallEnd(v, t, s) {
      tone(v, t, { f0: 150 - 30 * s, f1: 42, glide: 0.14 + 0.12 * s, dur: 0.25 + 0.3 * s, peak: 0.55 + 0.3 * s });
      tone(v, t, { type: 'triangle', f0: 390, f1: 130, dur: 0.14, peak: 0.42 + 0.15 * s });
      hiss(v, t, { type: 'lowpass', f0: 1500, f1: 220, dur: 0.16 + 0.24 * s, peak: 0.5 + 0.3 * s });
      const bits = 2 + Math.round(s * 3);
      for (let i = 0; i < bits; i++) {
        hiss(v, t, { f0: 1500 + Math.random() * 1300, q: 5, dur: 0.03, peak: 0.6 * (1 - i / (bits + 1)), at: 0.07 + i * 0.045 + Math.random() * 0.015 });
      }
      if (s < 0.3) return;
      // A little horn with no hope left: down, up again, and then it sags.
      // A medium fall only gets the end of it.
      const horn = { type: 'sawtooth', q: 2.5, attack: 0.012 };
      const k = shift(), full = s >= 0.6;
      const lead = full ? [[71, 0.16], [67, 0.16], [69, 0.17]] : [[67, 0.16]];
      let at = full ? 0.3 : 0.26;
      for (const [m, d] of lead) {
        tone(v, t, { ...horn, f0: mf(m + k), dur: d, hold: d * 0.6, peak: 0.36, cut: [1500, 650], at });
        at += d;
      }
      const f = mf(64 + k), dur = full ? 0.55 + 0.25 * s : 0.45;
      tone(v, t, { ...horn, f0: f, f1: f * 0.72, dur, hold: dur * 0.6, peak: 0.4, cut: [1600, 420], wob: [5, 7.5, 15, 130], at });
    },
    // caught: a quick breath in and three notes up
    saved(v, t) {
      hiss(v, t, { f0: 500, f1: 2400, q: 1.2, dur: 0.2, attack: 0.09, peak: 0.4 });
      arp(v, t, { seq: moved(steps([74, 79, 83], 0.07, 0.36)), type: 'triangle', n: 2, peak: 0.36, cut: [5000, 5000], q: 0.8, sustain: 0.5, at: 0.03 });
      tone(v, t, { f0: mf(55 + shift()), dur: 0.3, attack: 0.01, peak: 0.25, at: 0.17 });
    },
    best(v, t) {
      arp(v, t, { seq: moved(steps([86, 91, 90, 95], 0.065, 0.45)), type: 'triangle', n: 2, peak: 0.34, cut: [7000, 7000], q: 0.8, sustain: 0.5 });
      arp(v, t, { seq: moved(steps([79, 83, 86], 0.09, 0.3)), type: 'sine', n: 1, peak: 0.2, cut: [5000, 5000], q: 0.8, at: 0.05 });
      hiss(v, t, { type: 'highpass', f0: 5500, dur: 0.4, attack: 0.08, peak: 0.05, at: 0.12 });
    },
    zone(v, t) {
      const k = shift(), up = notes => notes.map(m => m + k);
      swell(v, t, { notes: up([60, 64, 67, 74]), dur: 0.85, attack: 0.3, peak: 0.3, cut: [500, 1500] });
      swell(v, t, { notes: up([59, 62, 67, 74]), dur: 1.05, attack: 0.25, peak: 0.36, cut: [600, 2100], at: 0.52 });
      tone(v, t, { type: 'triangle', f0: mf(48 + k), dur: 0.7, attack: 0.15, peak: 0.2 });
      tone(v, t, { type: 'triangle', f0: mf(43 + k), dur: 1.0, attack: 0.12, peak: 0.24, at: 0.55 });
    },
    // the whoosh grows and ends short, like a sound played backwards
    tow(v, t) {
      hiss(v, t, { f0: 320, f1: 1500, q: 1.1, dur: 0.55, attack: 0.46, peak: 0.6 });
      tone(v, t, { type: 'triangle', f0: 130, f1: 300, dur: 0.54, attack: 0.46, peak: 0.24 });
      tone(v, t, { f0: 190, f1: 120, dur: 0.08, peak: 0.3, at: 0.53 });
    },
    // Power comes on: a hum climbs two octaves with relays clicking faster and
    // faster, and then the fanfare.
    win(v, t) {
      const k = shift(), go = 1.15;
      tone(v, t, { type: 'sawtooth', f0: mf(43 + k), f1: mf(67 + k), glide: 1.05, dur: 1.2, attack: 1.02, peak: 0.34, cut: [350, 3200], q: 3 });
      tone(v, t, { type: 'triangle', f0: mf(50 + k), f1: mf(74 + k), glide: 1.05, dur: 1.2, attack: 1.02, peak: 0.28 });
      hiss(v, t, { f0: 500, f1: 4200, q: 1, dur: 1.15, attack: 1, peak: 0.2 });
      for (const [i, at] of [0, 0.3, 0.54, 0.73, 0.88, 1].entries()) tone(v, t, { type: 'triangle', f0: 700 + i * 130, f1: 420, dur: 0.03, peak: 0.26, at });
      arp(v, t, {
        seq: moved([
          [[67, 71, 74], 0.2], [[71, 74, 79], 0.2], [[69, 74, 78], 0.13], [[74, 78, 81], 0.33],
          [[76, 79, 83], 0.27], [[72, 76, 81], 0.13], [[74, 79, 86], 1.55],
        ]),
        n: 3, peak: 0.62, cut: [1800, 5000], q: 1.5, sustain: 0.6, at: go,
      });
      [[43, 0], [43, 0.2], [38, 0.4], [38, 0.53], [48, 0.86], [48, 1.13]].forEach(([m, at]) => tone(v, t, { type: 'triangle', f0: mf(m + k), dur: 0.26, peak: 0.42, at: go + at }));
      tone(v, t, { type: 'triangle', f0: mf(43 + k), dur: 1.5, attack: 0.01, peak: 0.5, at: go + 1.26 });
      arp(v, t, { seq: moved(steps([86, 90, 93, 98], 0.1, 0.7)), type: 'triangle', peak: 0.2, cut: [7000, 7000], q: 0.8, at: go + 1.5 });
      for (const at of [0, 1.26]) hiss(v, t, { type: 'highpass', f0: 4200, dur: 0.7, peak: 0.1, at: go + at });
    },
    tap(v, t) {
      tone(v, t, { type: 'triangle', f0: 1150, f1: 820, dur: 0.035, peak: 0.28 });
    },
  };

  // ---------- beds: the winch, the wind and the music ----------

  function bed(to) {
    const v = { nodes: [], srcs: [], pending: 0, bus: null, level: -1, fed: -1 };
    v.bus = node(v, ctx.createGain());
    v.bus.gain.value = 0;
    v.bus.connect(to);
    return v;
  }

  function osc(v, type) {
    const o = node(v, ctx.createOscillator());
    if (type) o.type = type; else o.setPeriodicWave(padWave);
    return o;
  }

  function gain(v, value) {
    const g = node(v, ctx.createGain());
    g.gain.value = value;
    return g;
  }

  function filter(v, type, f, q) {
    const b = node(v, ctx.createBiquadFilter());
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return b;
  }

  // endless noise; the speed keeps two of them from repeating together
  function rush(v, speed = 1) {
    const s = node(v, ctx.createBufferSource());
    s.buffer = noise;
    s.loop = true;
    s.playbackRate.value = speed;
    return s;
  }

  function endBed(v, fade) {
    const now = ctx.currentTime;
    v.bus.gain.cancelScheduledValues(now);
    v.bus.gain.setTargetAtTime(0, now, fade / 4);
    for (const s of v.srcs) { try { s.stop(now + fade * 1.5); } catch {} }
  }

  // Keep a bed up for the next FED seconds. If the calls stop, because the page
  // is hidden or stuck, it fades out by itself instead of whirring on forever.
  function feed(v) {
    const now = ctx.currentTime;
    if (now - v.fed < 0.1) return;
    v.fed = now;
    v.bus.gain.cancelScheduledValues(now);
    v.bus.gain.setTargetAtTime(1, now, 0.02);
    v.bus.gain.setTargetAtTime(0, now + FED, 0.05);
  }

  // The winch: a motor's buzz, the thin whine of its gears, and a ratchet of
  // noise gated by a sawtooth. All three go faster with the reel.
  function startReel() {
    const v = bed(fx), now = ctx.currentTime;
    v.motor = osc(v, 'sawtooth');
    v.lp = filter(v, 'lowpass', 500, 2);
    v.motorGain = gain(v, 0);
    v.motor.connect(v.lp).connect(v.motorGain).connect(v.bus);
    v.whine = osc(v, 'triangle');
    v.whineGain = gain(v, 0);
    v.whine.connect(v.whineGain).connect(v.bus);
    const n = rush(v);
    v.bp = filter(v, 'bandpass', 1200, 2.5);
    v.click = gain(v, 0);
    v.lfo = osc(v, 'sawtooth');
    v.depth = gain(v, 0);
    v.lfo.connect(v.depth).connect(v.click.gain);
    n.connect(v.bp).connect(v.click).connect(v.bus);
    v.motor.frequency.value = 70;
    v.whine.frequency.value = 280;
    v.lfo.frequency.value = 12;
    for (const s of [v.motor, v.whine, n, v.lfo]) src(v, s, now);
    return v;
  }

  function setReel(v, level) {
    feed(v);
    if (Math.abs(level - v.level) < 0.01) return;
    v.level = level;
    const now = ctx.currentTime, k = 0.05, f = 70 + level * 110;
    v.motor.frequency.setTargetAtTime(f, now, k);
    v.whine.frequency.setTargetAtTime(f * 4.02, now, k);
    v.lp.frequency.setTargetAtTime(450 + level * 1000, now, k);
    v.motorGain.gain.setTargetAtTime(0.06 + level * 0.08, now, k);
    v.whineGain.gain.setTargetAtTime(0.02 + level * 0.04, now, k);
    v.bp.frequency.setTargetAtTime(1000 + level * 900, now, k);
    v.lfo.frequency.setTargetAtTime(12 + level * 22, now, k);
    // the ratchet's gain swings between 0 and twice this
    const c = 0.08 + level * 0.1;
    v.click.gain.setTargetAtTime(c, now, k);
    v.depth.gain.setTargetAtTime(c, now, k);
  }

  // Falling: a wide rush of air, and a narrow whistle that comes in with speed.
  // A slow wave moves the rush up and down a little so it isn't plain noise.
  function startWind() {
    const v = bed(fx), now = ctx.currentTime;
    const a = rush(v), b = rush(v, 0.81);
    v.body = filter(v, 'bandpass', 260, 0.7);
    v.bodyGain = gain(v, 0);
    a.connect(v.body).connect(v.bodyGain).connect(v.bus);
    v.thin = filter(v, 'bandpass', 700, 14);
    v.thinGain = gain(v, 0);
    b.connect(v.thin).connect(v.thinGain).connect(v.bus);
    v.lfo = osc(v, 'sine');
    v.lfo.frequency.value = 5;
    v.sway = gain(v, 250);    // cents
    v.lfo.connect(v.sway);
    v.sway.connect(v.body.detune);
    v.sway.connect(v.thin.detune);
    for (const s of [a, b, v.lfo]) src(v, s, now);
    return v;
  }

  function setWind(v, level) {
    feed(v);
    if (Math.abs(level - v.level) < 0.01) return;
    v.level = level;
    const now = ctx.currentTime, k = 0.08;
    v.body.frequency.setTargetAtTime(260 * 6 ** level, now, k);
    v.bodyGain.gain.setTargetAtTime(0.05 + 0.6 * level ** 1.5, now, k);
    v.thin.frequency.setTargetAtTime(700 * 3.2 ** level, now, k);
    v.thinGain.gain.setTargetAtTime(1.3 * level ** 2, now, k);
    v.lfo.frequency.setTargetAtTime(4 + level * 5, now, k);
  }

  function stopReel() { if (winch) { endBed(winch, 0.06); winch = null; } }
  function stopWind() { if (air) { endBed(air, 0.14); air = null; } }

  // ---------- music ----------
  // Eight oscillators that run for as long as the music does: two banks of
  // three for the pads, which take turns, and two for the plucks. A chord or a
  // note is only a few changes written ahead on the audio clock. What comes
  // next is chosen as it goes, so there is no loop to get tired of.

  function startMusic() {
    const v = bed(tunes), now = ctx.currentTime;
    v.duck = gain(v, 1);
    v.duck.connect(v.bus);
    v.padCut = filter(v, 'lowpass', 500, 0.6);
    v.padCut.connect(v.duck);
    v.banks = [0, 1].map(() => {
      const g = gain(v, 0);
      g.connect(v.padCut);
      return { gain: g.gain, oscs: [0, 1, 2].map(() => { const o = osc(v); o.connect(g); return o; }) };
    });

    // the plucks, a little left and right, with an echo that grows with height
    v.send = gain(v, 0);
    v.delay = node(v, ctx.createDelay(1));
    v.delay.delayTime.value = 0.58;
    v.damp = filter(v, 'lowpass', 1800, 0.5);
    v.again = gain(v, 0);
    v.send.connect(v.delay).connect(v.damp).connect(v.duck);
    v.damp.connect(v.again).connect(v.delay);
    v.plucks = [-0.35, 0.35].map(side => {
      const o = osc(v, 'triangle'), g = gain(v, 0), p = node(v, ctx.createStereoPanner());
      p.pan.value = side;
      o.connect(g).connect(p);
      p.connect(v.duck);
      p.connect(v.send);
      return { gain: g.gain, osc: o };
    });
    for (const s of [...v.banks.flatMap(b => b.oscs), ...v.plucks.map(p => p.osc)]) src(v, s, now);

    Object.assign(v, {
      height: -1, mode: 'play', stage: -1, chordAt: 0, chord: [], bank: 0,
      nextChord: now + 0.05, nextPluck: now + 3.5, pluck: 0, rung: 4, left: 3,
    });
    v.bus.gain.setTargetAtTime(1, now, 0.4);
    return v;
  }

  // Write one chord at t, with its own ending: if no call ever comes again the
  // music simply dies away. Returns how long it lasts.
  function writeChord(v, t, h) {
    const S = STAGES[stage], x = Math.random();
    // mostly on to the next chord of the ring, sometimes back or past one
    v.chordAt = v.stage === stage ? (v.chordAt + (x < 0.55 ? 1 : x < 0.8 ? 4 : 2)) % 5 : 0;
    v.stage = stage;
    const deg = S.walk[v.chordAt];
    const up = n => S.scale[(deg + n) % 7] + 12 * Math.floor((deg + n) / 7) - S.scale[deg];
    const root = fold(S.tonic + S.scale[deg], 41 + Math.round(h * 13));
    // root, fifth and the third an octave up; higher on the mountain the third
    // gives way to a ninth, which leaves the chord open and cold
    v.chord = [root, root + up(4), root + up(Math.random() < h * 1.1 ? 8 : 9)];
    const b = v.banks[v.bank ^= 1];
    b.oscs.forEach((o, i) => {
      o.frequency.setValueAtTime(mf(v.chord[i]), t);
      o.detune.setValueAtTime((Math.random() - 0.5) * 9, t);
    });
    const slow = 0.8 + h * 0.5, len = 7 + Math.random() * 3 + h * 2.5;
    b.gain.setTargetAtTime(0.27 - h * 0.1, t, slow);
    b.gain.setTargetAtTime(0, t + len, slow);
    return len;
  }

  // Write one pluck at t: a light random walk on the pentatonic, in phrases of
  // two to four notes. Returns the time to the next one.
  function writePluck(v, t, h) {
    const base = fold(STAGES[stage].major, 57 + Math.round(h * 10));
    const note = i => base + 12 * Math.floor(i / 5) + PENTA[i % 5];
    let i = v.rung + [-2, -1, -1, 1, 1, 2][Math.floor(Math.random() * 6)];
    if (i < 0 || i > LADDER) i = v.rung + (i < 0 ? 2 : -2);
    if (!v.inPhrase) {
      // start on a note of the chord
      const inChord = k => v.chord.some(m => (m - note(k)) % 12 === 0);
      for (const k of [i, i + 1, i - 1, i + 2, i - 2]) if (k >= 0 && k <= LADDER && inChord(k)) { i = k; break; }
    }
    v.rung = i;
    const p = v.plucks[v.pluck ^= 1];
    p.osc.frequency.setValueAtTime(mf(note(i)), t);
    p.gain.setTargetAtTime((0.62 - h * 0.14) * (0.65 + Math.random() * 0.35), t, 0.007);
    p.gain.setTargetAtTime(0, t + 0.035, 0.26);
    v.inPhrase = --v.left > 0;
    if (v.inPhrase) return (Math.random() < 0.35 ? 0.96 : 0.48) + Math.random() * 0.02;
    v.left = 2 + Math.floor(Math.random() * 3);
    return 3 + Math.random() * 4 + h * 2;
  }

  function setMusic(v, h, mode) {
    const now = ctx.currentTime;
    if (Math.abs(h - v.height) > 0.01) {
      const k = v.height < 0 ? 0.01 : 0.8;
      v.height = h;
      v.padCut.frequency.setTargetAtTime(520 + h * 800, now, k);
      v.send.gain.setTargetAtTime(0.15 + h * 0.5, now, k);
      v.again.gain.setTargetAtTime(0.25 + h * 0.3, now, k);
    }
    if (mode !== v.mode) {
      const before = v.mode;
      v.mode = mode;
      // out within 0.2 s of a fall, back over about 2 s after it
      if (mode === 'fall') v.duck.gain.setTargetAtTime(0, now, 0.05);
      else if (mode === 'pause') v.duck.gain.setTargetAtTime(0.25, now, 0.12);
      else v.duck.gain.setTargetAtTime(1, now, before === 'fall' ? 0.65 : 0.25);
      if (before === 'fall') {
        v.nextPluck = Math.max(v.nextPluck, now + 1.5);
        // landed in another key: drop the old chord while nobody can hear it
        if (stage !== v.stage) {
          for (const b of v.banks) {
            b.gain.cancelScheduledValues(now);
            b.gain.setTargetAtTime(0, now, 0.05);
            for (const o of b.oscs) o.frequency.cancelScheduledValues(now);
          }
          v.nextChord = now + 0.06;
        }
      }
    }
    if (mode === 'fall') return;    // nothing to write while it can't be heard
    // After a gap in the calls, go on from here instead of catching up
    if (v.nextChord < now + AHEAD) {
      const t = Math.max(v.nextChord, now + 0.03);
      v.nextChord = t + writeChord(v, t, h);
    }
    if (v.nextPluck < now) v.nextPluck = now + 0.3;
    if (v.nextPluck < now + AHEAD) v.nextPluck += writePluck(v, v.nextPluck, h);
  }

  function stopMusic() {
    if (!mu) return;
    endBed(mu, 0.4);
    fading = mu;
    mu = null;
  }

  function stopEffects() {
    if (!ctx) return;
    for (const v of [...voices]) kill(v);
    stopReel();
    stopWind();
  }

  // ---------- the app's side ----------

  return {
    unlock() {
      try {
        if (!ctx || ctx.state === 'closed') init();
        if (ctx.state !== 'running') resume();
      } catch { ctx = null; }
    },

    get on() { return on; },
    setOn(value) {
      on = !!value;
      if (!ctx) return;
      if (!on) stopEffects();
      fx.gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, 0.01);
    },

    get musicOn() { return musicOn; },
    // on again, it starts with the next call to music()
    setMusicOn(value) {
      musicOn = !!value;
      if (ctx && !musicOn) stopMusic();
    },

    play(name, opts = {}) {
      const fn = Object.hasOwn(SOUNDS, name) ? SOUNDS[name] : null;
      if (!fn || !on || !ctx) return;
      if (!running()) {
        if (ctx.state === 'suspended' && performance.now() - lastResume > 500) resume();
        return;
      }
      const t = ctx.currentTime;
      const level = clamp(num(opts?.gain, 1), 0, 1);
      if (level < 0.01) return;
      const before = last[name];
      if (before && t - before.t < (GAP[name] ?? 0) && level < before.level * 1.5) return;
      last[name] = { t, level };
      while (voices.length >= MAX_VOICES) kill(oldest());
      const v = voice(name, level, clamp(num(opts?.pan, 0), -1, 1));
      voices.push(v);
      try { fn(v, t + 0.002, clamp(num(opts?.size, 1), 0, 1)); } catch { kill(v); }
      if (!v.pending) free(v);
      if (DIP[name]) {
        dip.gain.cancelScheduledValues(t);
        dip.gain.setTargetAtTime(0.2, t, 0.05);
        dip.gain.setTargetAtTime(1, t + DIP[name], 0.4);
      }
    },

    reel(level) {
      if (level == null || !on || !running()) { if (ctx) stopReel(); return; }
      winch ??= startReel();
      setReel(winch, clamp(num(level, 0), 0, 1));
    },

    wind(level) {
      if (level == null || !on || !running()) { if (ctx) stopWind(); return; }
      air ??= startWind();
      setWind(air, clamp(num(level, 0), 0, 1));
    },

    music(state) {
      const h = clamp(num(state?.height, 0), 0, 1);
      if (state) stage = Math.min(STAGES.length - 1, Math.floor(h * STAGES.length));
      if (!state || !musicOn || !running()) { if (ctx) stopMusic(); return; }
      if (!mu) {
        if (fading?.pending) return;    // let the old one end first, never two at once
        fading = null;
        mu = startMusic();
      }
      setMusic(mu, h, state.falling ? 'fall' : state.paused ? 'pause' : 'play');
    },

    // everything, the music too; the next call to music() starts it again
    stopAll() {
      if (!ctx) return;
      stopEffects();
      stopMusic();
    },

    // for checks: what is playing, and audio nodes alive (not counting the master chain)
    stats() {
      return { state: ctx ? ctx.state : 'none', voices: voices.length, nodes: live, reel: !!winch, wind: !!air, music: !!mu };
    },
  };
}
