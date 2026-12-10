// Pinball's sound effects, synthesized with WebAudio as they play: no audio
// files. Each sound is a few oscillators and filtered noise bursts with short
// envelopes, on a "voice" (a gain and, off center, a stereo panner) that feeds
// one master gain and a compressor working as a limiter. At most MAX_VOICES
// sounds play at once; a new one stops the oldest (a short hit before a
// fanfare), so a run of bumper hits never piles up. Nodes are disconnected
// when their sound ends.
//
//   const sound = createSound();
//   addEventListener('pointerdown', () => sound.unlock());
//   sound.play('bumper', { gain: 0.8, pan: ballX });   // pan -1 left .. 1 right
//   sound.plunger(0.6); ... sound.plunger(null); sound.play('launch');
//
// The app keeps the on/off preference; this only applies it.

const MAX_VOICES = 10;
const NOISE_LEN = 1;      // seconds of shared white noise
const SILENT = 0.0001;    // exponential ramps can't reach 0

// Sounds that may not repeat sooner than this (seconds): the spinner can be
// asked 30 times a second, and a ball rattling in a corner hits walls as often
const GAP = { spinner: 0.02, wall: 0.04, bumper: 0.025, sling: 0.03, rollover: 0.04, target: 0.03, flipperUp: 0.03, flipperDown: 0.03 };

// Stopped last when the voices run out
const LONG = new Set(['jackpot', 'superJackpot', 'extraBall', 'highScore', 'gameOver', 'gameStart', 'multiball', 'skillShot', 'tilt', 'drain']);

const mf = m => 440 * 2 ** ((m - 69) / 12);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function createSound() {
  let ctx = null, master = null, noise = null, tick = null;
  let on = true, lastResume = -1e9, live = 0, pl = null;
  const voices = [];
  const last = {};

  function init() {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -12;
    limit.knee.value = 8;
    limit.ratio.value = 12;
    limit.attack.value = 0.002;
    limit.release.value = 0.15;
    master = ctx.createGain();
    master.gain.value = on ? 0.8 : 0;
    master.connect(limit).connect(ctx.destination);

    const rate = ctx.sampleRate;
    noise = ctx.createBuffer(1, Math.floor(rate * NOISE_LEN), rate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // the spinner's tick, made once: a 2.6 kHz ping and a little noise, 20 ms
    tick = ctx.createBuffer(1, Math.floor(rate * 0.02), rate);
    const k = tick.getChannelData(0);
    for (let i = 0; i < k.length; i++) {
      const t = i / rate;
      k[i] = (Math.sin(2 * Math.PI * 2600 * t) * 0.6 + (Math.random() * 2 - 1) * 0.45) * Math.exp(-t * 320);
    }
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
    s.stop(stop);
    v.srcs.push(s);
    v.pending++;
    s.onended = () => { if (--v.pending === 0) free(v); };
    if (stop > v.end) v.end = stop;
  }

  function voice(name, gain, pan, to = master) {
    const v = { name, nodes: [], srcs: [], pending: 0, end: 0, bus: null };
    v.bus = node(v, ctx.createGain());
    v.bus.gain.value = gain;
    if (Math.abs(pan) > 0.02) {
      const p = node(v, ctx.createStereoPanner());
      p.pan.value = pan;
      v.bus.connect(p).connect(to);
    } else v.bus.connect(to);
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

  // percussive envelope: up in `attack`, down to silence at t + dur
  function env(param, t, peak, attack, dur) {
    param.setValueAtTime(SILENT, t);
    param.linearRampToValueAtTime(peak, t + attack);
    param.exponentialRampToValueAtTime(SILENT, t + Math.max(dur, attack + 0.005));
  }

  // an oscillator gliding from f0 to f1, through a lowpass [from, to] if `lp`
  function tone(v, t, { type = 'sine', f0, f1 = f0, dur, peak = 0.3, attack = 0.002, glide = dur, lp = null, q = 1, at = 0 }) {
    t += at;
    const o = node(v, ctx.createOscillator());
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + glide);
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
    src(v, s, t, t + dur + 0.01, Math.random() * Math.max(0, NOISE_LEN - dur - 0.05));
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

  const wobble = (amount = 0.06) => 1 + (Math.random() - 0.5) * amount;
  const steps = (notes, d, lastD = d) => notes.map((m, i) => [m, i === notes.length - 1 ? lastD : d]);

  // ---------- the sounds ----------
  // midi notes: A minor and A major, the table's synthwave key

  const SOUNDS = {
    flipperUp(v, t) {
      hiss(v, t, { type: 'lowpass', f0: 2400, f1: 600, q: 0.7, dur: 0.045, peak: 0.5 });
      tone(v, t, { type: 'square', f0: 150, f1: 55, dur: 0.06, peak: 0.22 });
    },
    flipperDown(v, t) {
      hiss(v, t, { type: 'lowpass', f0: 1100, f1: 400, dur: 0.035, peak: 0.22 });
      tone(v, t, { f0: 95, f1: 50, dur: 0.045, peak: 0.25 });
    },
    bumper(v, t) {
      const r = wobble();
      tone(v, t, { type: 'square', f0: 620 * r, f1: 190 * r, glide: 0.08, dur: 0.11, peak: 0.2, lp: [5000, 1500] });
      tone(v, t, { f0: 140, f1: 48, dur: 0.16, peak: 0.45 });
      hiss(v, t, { f0: 3500, q: 1.2, dur: 0.03, peak: 0.35 });
    },
    sling(v, t) {
      const r = wobble();
      tone(v, t, { type: 'sawtooth', f0: 420 * r, f1: 150 * r, dur: 0.08, peak: 0.18 });
      tone(v, t, { f0: 110, f1: 55, dur: 0.09, peak: 0.3 });
      hiss(v, t, { type: 'highpass', f0: 2500, dur: 0.025, peak: 0.3 });
    },
    target(v, t) {
      const r = wobble(0.03);
      tone(v, t, { type: 'triangle', f0: 1046 * r, f1: 784 * r, glide: 0.03, dur: 0.09, peak: 0.3 });
      hiss(v, t, { f0: 2200, q: 2, dur: 0.02, peak: 0.3 });
    },
    targetBank(v, t) {
      hiss(v, t, { f0: 2200, q: 2, dur: 0.02, peak: 0.3 });
      arp(v, t, { seq: steps([76, 81, 85, 88], 0.05, 0.15), type: 'square', peak: 0.22, cut: [2500, 5000] });
    },
    rollover(v, t) {
      tone(v, t, { f0: 1318, dur: 0.13, peak: 0.22 });
      tone(v, t, { type: 'triangle', f0: 2637, dur: 0.05, peak: 0.07 });
    },
    spinner(v, t) {
      const s = node(v, ctx.createBufferSource());
      s.buffer = tick;
      s.playbackRate.value = wobble(0.12);
      s.connect(v.bus);
      v.bus.gain.value *= 0.5;
      src(v, s, t, t + 0.025, 0);
    },
    ramp(v, t) {
      hiss(v, t, { f0: 350, f1: 2600, q: 1.4, dur: 0.4, attack: 0.12, peak: 0.55 });
      tone(v, t, { f0: 160, f1: 520, dur: 0.35, attack: 0.05, peak: 0.08 });
    },
    rampMade(v, t) {
      arp(v, t, { seq: steps([76, 80, 83, [88, 83, 76]], 0.045, 0.2), n: 3, peak: 0.26, cut: [1800, 5500] });
    },
    orbit(v, t) {
      hiss(v, t, { f0: 700, f1: 3400, f2: 1200, q: 2, dur: 0.38, attack: 0.08, peak: 0.5 });
      tone(v, t, { type: 'triangle', f0: 330, f1: 990, dur: 0.3, attack: 0.03, peak: 0.06 });
    },
    saucerIn(v, t) {
      tone(v, t, { f0: 320, f1: 70, dur: 0.18, peak: 0.45 });
      hiss(v, t, { type: 'lowpass', f0: 700, dur: 0.08, peak: 0.3 });
      tone(v, t, { type: 'square', f0: 90, dur: 0.06, peak: 0.08 });
    },
    saucerOut(v, t) {
      hiss(v, t, { type: 'lowpass', f0: 3000, f1: 800, dur: 0.05, peak: 0.45 });
      tone(v, t, { f0: 180, f1: 60, dur: 0.1, peak: 0.4 });
      tone(v, t, { type: 'square', f0: 110, f1: 420, glide: 0.1, dur: 0.12, peak: 0.14, lp: [3000, 3000] });
    },
    launch(v, t) {
      tone(v, t, { f0: 200, f1: 45, dur: 0.2, peak: 0.55 });
      hiss(v, t, { type: 'lowpass', f0: 3500, f1: 250, q: 0.8, dur: 0.3, peak: 0.4 });
      tone(v, t, { type: 'sawtooth', f0: 120, f1: 600, dur: 0.18, peak: 0.06 });
    },
    drain(v, t) {
      tone(v, t, { type: 'sawtooth', f0: 440, f1: 98, glide: 0.65, dur: 0.7, attack: 0.01, peak: 0.22, lp: [2400, 300] });
      tone(v, t, { type: 'square', f0: 222, f1: 49, glide: 0.65, dur: 0.7, attack: 0.01, peak: 0.07, lp: [1600, 250] });
      hiss(v, t, { type: 'lowpass', f0: 400, dur: 0.12, peak: 0.3 });
    },
    ballSave(v, t) {
      arp(v, t, { seq: steps([81, 88, 93], 0.06, 0.22), type: 'triangle', peak: 0.32, cut: [6000, 6000], q: 1 });
      hiss(v, t, { type: 'highpass', f0: 6000, dur: 0.3, attack: 0.05, peak: 0.07 });
    },
    multiball(v, t) {
      arp(v, t, { seq: steps([69, 72, 76, 81, 84, 88, 93], 0.055, 0.2), peak: 0.24, cut: [2200, 5000] });
    },
    jackpot(v, t) {
      arp(v, t, { seq: [...steps([69, 73, 76, 81], 0.07), [[81, 85, 88], 0.8]], n: 3, peak: 0.28, cut: [1500, 6000], sustain: 0.5 });
      hiss(v, t, { type: 'highpass', f0: 4000, dur: 0.6, peak: 0.12, at: 0.28 });
      tone(v, t, { f0: 55, dur: 0.5, attack: 0.01, peak: 0.3, at: 0.28 });
    },
    superJackpot(v, t) {
      arp(v, t, {
        seq: [...steps([57, 61, 64, 69, 73, 76, 81, 85], 0.045), [[83, 86, 90], 0.14], [[85, 88, 93], 0.85]],
        n: 3, peak: 0.3, cut: [1200, 7000], sustain: 0.5,
      });
      hiss(v, t, { type: 'highpass', f0: 3500, dur: 0.8, peak: 0.14, at: 0.5 });
      tone(v, t, { f0: 55, dur: 0.7, attack: 0.01, peak: 0.34, at: 0.5 });
    },
    extraBall(v, t) {
      arp(v, t, { seq: steps([76, 83, 88, 83, 88, 95], 0.06, 0.4), type: 'square', peak: 0.22, cut: [5000, 5000], q: 1 });
    },
    kickback(v, t) {
      tone(v, t, { f0: 170, f1: 38, dur: 0.26, peak: 0.6 });
      hiss(v, t, { type: 'lowpass', f0: 2500, f1: 200, dur: 0.12, peak: 0.45 });
      tone(v, t, { type: 'square', f0: 75, dur: 0.08, peak: 0.12 });
    },
    skillShot(v, t) {
      arp(v, t, { seq: steps([88, 95, 100], 0.07, 0.4), type: 'triangle', peak: 0.3, cut: [8000, 8000], q: 1 });
      hiss(v, t, { type: 'highpass', f0: 7000, dur: 0.5, attack: 0.05, peak: 0.07 });
    },
    tiltWarn(v, t) {
      tone(v, t, { type: 'square', f0: 110, dur: 0.11, attack: 0.005, peak: 0.22, lp: [1200, 1200] });
      tone(v, t, { type: 'square', f0: 110, dur: 0.11, attack: 0.005, peak: 0.22, lp: [1200, 1200], at: 0.16 });
    },
    tilt(v, t) {
      tone(v, t, { type: 'sawtooth', f0: 92, dur: 0.95, attack: 0.01, peak: 0.24, lp: [1800, 300] });
      tone(v, t, { type: 'square', f0: 97, dur: 0.95, attack: 0.01, peak: 0.12, lp: [1800, 300] });
    },
    ballLock(v, t) {
      hiss(v, t, { type: 'lowpass', f0: 900, dur: 0.06, peak: 0.4 });
      tone(v, t, { f0: 160, f1: 60, dur: 0.1, peak: 0.4 });
      arp(v, t, { seq: steps([76, 69, 81], 0.06, 0.13), type: 'square', peak: 0.18, cut: [3000, 3000], at: 0.05 });
    },
    gameStart(v, t) {
      arp(v, t, { seq: steps([45, 52, 57, 60, 64, 69, 72, 76, 81], 0.06, 0.4), peak: 0.26, cut: [800, 6000] });
      hiss(v, t, { type: 'highpass', f0: 800, f1: 6000, dur: 0.5, attack: 0.4, peak: 0.06 });
    },
    gameOver(v, t) {
      arp(v, t, { seq: [...steps([81, 76, 72, 69], 0.16), [[57, 60, 64], 0.7]], n: 3, peak: 0.26, cut: [3000, 500], sustain: 0.5 });
    },
    highScore(v, t) {
      arp(v, t, {
        seq: [[[69, 72, 76], 0.18], [[65, 69, 72], 0.18], [[67, 71, 74], 0.18], [[69, 73, 76], 0.85]],
        n: 3, peak: 0.28, cut: [2500, 6000], sustain: 0.6,
      });
      hiss(v, t, { type: 'highpass', f0: 4000, dur: 0.6, peak: 0.1, at: 0.54 });
      tone(v, t, { f0: 55, dur: 0.6, attack: 0.01, peak: 0.3, at: 0.54 });
    },
    wall(v, t) {
      const r = wobble(0.1);
      tone(v, t, { f0: 240 * r, f1: 110 * r, dur: 0.05, peak: 0.4 });
      hiss(v, t, { type: 'lowpass', f0: 700, dur: 0.025, peak: 0.25 });
    },
  };

  // ---------- the plunger ----------
  // a spring tone that rises with the pull, and a ratchety creak: noise gated
  // by a sawtooth that speeds up as the plunger comes back

  function startPlunger() {
    const v = { name: 'plunger', nodes: [], srcs: [], pending: 0, end: 0, bus: null, level: -1 };
    v.bus = node(v, ctx.createGain());
    v.bus.gain.setValueAtTime(0, ctx.currentTime);
    v.bus.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.03);
    v.bus.connect(master);

    v.tone = node(v, ctx.createOscillator());
    v.tone.type = 'triangle';
    v.lp = node(v, ctx.createBiquadFilter());
    v.lp.type = 'lowpass';
    v.lp.Q.value = 4;
    v.toneGain = node(v, ctx.createGain());
    v.toneGain.gain.value = 0;
    v.tone.connect(v.lp).connect(v.toneGain).connect(v.bus);

    const n = node(v, ctx.createBufferSource());
    n.buffer = noise;
    n.loop = true;
    const bp = node(v, ctx.createBiquadFilter());
    bp.type = 'bandpass';
    bp.Q.value = 6;
    v.bp = bp;
    v.creak = node(v, ctx.createGain());
    v.creak.gain.value = 0;
    v.lfo = node(v, ctx.createOscillator());
    v.lfo.type = 'sawtooth';
    v.depth = node(v, ctx.createGain());
    v.depth.gain.value = 0;
    v.lfo.connect(v.depth).connect(v.creak.gain);
    n.connect(bp).connect(v.creak).connect(v.bus);

    const now = ctx.currentTime;
    for (const s of [v.tone, n, v.lfo]) {
      s.start(now);
      v.srcs.push(s);
      v.pending++;
      s.onended = () => { if (--v.pending === 0) free(v); };
    }
    return v;
  }

  function setPlunger(v, level) {
    if (Math.abs(level - v.level) < 0.01) return;
    v.level = level;
    const now = ctx.currentTime, k = 0.03;
    v.tone.frequency.setTargetAtTime(70 + level * 330, now, k);
    v.lp.frequency.setTargetAtTime(400 + level * 2600, now, k);
    v.toneGain.gain.setTargetAtTime(0.04 + level * 0.1, now, k);
    v.bp.frequency.setTargetAtTime(900 + level * 1500, now, k);
    v.lfo.frequency.setTargetAtTime(12 + level * 28, now, k);
    // the creak's gain swings between 0 and twice this
    const c = 0.05 + level * 0.12;
    v.creak.gain.setTargetAtTime(c, now, k);
    v.depth.gain.setTargetAtTime(c, now, k);
  }

  function stopPlunger() {
    if (!pl) return;
    const v = pl;
    pl = null;
    const now = ctx.currentTime;
    v.bus.gain.cancelScheduledValues(now);
    v.bus.gain.setValueAtTime(v.bus.gain.value, now);
    v.bus.gain.linearRampToValueAtTime(0, now + 0.04);
    for (const s of v.srcs) { try { s.stop(now + 0.05); } catch {} }
  }

  function stopAll() {
    if (!ctx) return;
    for (const v of [...voices]) kill(v);
    stopPlunger();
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
      if (!on) stopAll();
      master.gain.setTargetAtTime(on ? 0.8 : 0, ctx.currentTime, 0.01);
    },

    play(name, opts = {}) {
      const fn = Object.hasOwn(SOUNDS, name) ? SOUNDS[name] : null;
      if (!fn || !on || !ctx) return;
      if (!running()) {
        if (ctx.state === 'suspended' && performance.now() - lastResume > 500) resume();
        return;
      }
      const t = ctx.currentTime;
      if (GAP[name] && t - (last[name] ?? -1) < GAP[name]) return;
      const gain = clamp(Number(opts?.gain ?? 1) || 0, 0, 1);
      if (gain < 0.01) return;
      last[name] = t;
      while (voices.length >= MAX_VOICES) kill(oldest());
      const v = voice(name, gain, clamp(Number(opts?.pan) || 0, -1, 1));
      voices.push(v);
      try { fn(v, t + 0.002); } catch { kill(v); free(v); }
      if (!v.pending) free(v);
    },

    plunger(level) {
      if (level == null || !on || !running()) { if (ctx) stopPlunger(); return; }
      if (!pl) pl = startPlunger();
      setPlunger(pl, clamp(Number(level) || 0, 0, 1));
    },

    stopAll,

    // for checks: sounds playing and audio nodes alive (not counting the master chain)
    stats() {
      return { state: ctx ? ctx.state : 'none', voices: voices.length, nodes: live, plunger: !!pl };
    },
  };
}
