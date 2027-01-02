'use strict';
// Shared dependency-free DSP helpers for studio-effects cores.
// Portable pure JS: no Node APIs, no imports outside this file.

// Something that is not a number becomes lo: passed on, it would ruin every sample after it.
function clamp(x, lo, hi) { return x > hi ? hi : x >= lo ? x : lo; }
function dbToLin(db) { return Math.pow(10, db / 20); }
function linToDb(x) { return 20 * Math.log10(Math.max(x, 1e-12)); }

// Cubic soft clipper, unity at small signals, smoothly limits to +/-1.
class SoftClip {
  constructor(drive = 1) { this.drive = drive; }
  process(x) {
    const d = x * this.drive;
    if (d > 1) return 2 / 3;
    if (d < -1) return -2 / 3;
    return d - (d * d * d) / 3;
  }
}

class OnePoleLowpass {
  constructor(sampleRate, cutoffHz) {
    this.z = 0;
    this.setCutoff(cutoffHz, sampleRate);
  }
  setCutoff(cutoffHz, sampleRate) {
    const dt = 1 / sampleRate;
    const rc = 1 / (2 * Math.PI * Math.max(cutoffHz, 1e-3));
    this.a = dt / (rc + dt);
  }
  process(x) { this.z += this.a * (x - this.z); return this.z; }
  reset() { this.z = 0; }
}

class OnePoleHighpass {
  constructor(sampleRate, cutoffHz) {
    this.lp = new OnePoleLowpass(sampleRate, cutoffHz);
  }
  setCutoff(cutoffHz, sampleRate) { this.lp.setCutoff(cutoffHz, sampleRate); }
  process(x) { return x - this.lp.process(x); }
  reset() { this.lp.reset(); }
}

// RBJ audio EQ cookbook biquad.
class Biquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  _set(b0, b1, b2, a0, a1, a2) {
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  lowpass(sampleRate, f0, Q) {
    const w = 2 * Math.PI * f0 / sampleRate, c = Math.cos(w), s = Math.sin(w);
    const alpha = s / (2 * Q);
    this._set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
    return this;
  }
  highpass(sampleRate, f0, Q) {
    const w = 2 * Math.PI * f0 / sampleRate, c = Math.cos(w), s = Math.sin(w);
    const alpha = s / (2 * Q);
    this._set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
    return this;
  }
  bandpass(sampleRate, f0, Q) { // 0 dB peak gain
    const w = 2 * Math.PI * f0 / sampleRate, c = Math.cos(w), s = Math.sin(w);
    const alpha = s / (2 * Q);
    this._set(alpha, 0, -alpha, 1 + alpha, -2 * c, 1 - alpha);
    return this;
  }
  peaking(sampleRate, f0, Q, gainDb) {
    const A = Math.pow(10, gainDb / 40);
    const w = 2 * Math.PI * f0 / sampleRate, c = Math.cos(w), s = Math.sin(w);
    const alpha = s / (2 * Q);
    this._set(1 + alpha * A, -2 * c, 1 - alpha * A,
      1 + alpha / A, -2 * c, 1 - alpha / A);
    return this;
  }
  lowshelf(sampleRate, f0, Q, gainDb) {
    const A = Math.pow(10, gainDb / 40);
    const w = 2 * Math.PI * f0 / sampleRate, c = Math.cos(w), s = Math.sin(w);
    const alpha = s / (2 * Q), twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    this._set(
      A * ((A + 1) - (A - 1) * c + twoSqrtAAlpha),
      2 * A * ((A - 1) - (A + 1) * c),
      A * ((A + 1) - (A - 1) * c - twoSqrtAAlpha),
      (A + 1) + (A - 1) * c + twoSqrtAAlpha,
      -2 * ((A - 1) + (A + 1) * c),
      (A + 1) + (A - 1) * c - twoSqrtAAlpha);
    return this;
  }
  highshelf(sampleRate, f0, Q, gainDb) {
    const A = Math.pow(10, gainDb / 40);
    const w = 2 * Math.PI * f0 / sampleRate, c = Math.cos(w), s = Math.sin(w);
    const alpha = s / (2 * Q), twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    this._set(
      A * ((A + 1) + (A - 1) * c + twoSqrtAAlpha),
      -2 * A * ((A - 1) + (A + 1) * c),
      A * ((A + 1) + (A - 1) * c - twoSqrtAAlpha),
      (A + 1) - (A - 1) * c + twoSqrtAAlpha,
      2 * ((A - 1) - (A + 1) * c),
      (A + 1) - (A - 1) * c - twoSqrtAAlpha);
    return this;
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
      - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
  reset() { this.x1 = this.x2 = this.y1 = this.y2 = 0; }
}

// One EQ band that may be changed while it sounds. The biquad above keeps its own past output. When its settings jump
// often enough, that past is read with the wrong settings each time and can grow without end. The same filter written
// as two integrators cannot do that: whatever its settings do, with no sound coming in its two stores only get smaller.
// So the biquad is heard until the first change, and from then on the integrators, which have listened all along.
// A change is spread over 5 ms, or it would click.
class EqBand {
  constructor(kind) {
    this.kind = kind;   // 'peaking', 'lowshelf' or 'highshelf'
    this.still = new Biquad();
    this.now = [0, 1, 1, 0, 0];   // g, k and how much of the input and of the two stores is heard
    this.goal = this.now.slice();
    this.step = [0, 0, 0, 0, 0];
    this.reset();
  }
  set(sampleRate, f0, Q, gainDb) {
    const A = Math.pow(10, gainDb / 40), t = Math.tan(Math.PI * f0 / sampleRate), goal = this.goal;
    const next = this.kind === 'peaking' ? [t, 1 / (Q * A), 1, (A * A - 1) / (Q * A), 0]
      : this.kind === 'lowshelf' ? [t / Math.sqrt(A), 1 / Q, 1, (A - 1) / Q, A * A - 1]
      : [t * Math.sqrt(A), 1 / Q, A * A, (1 - A) * A / Q, 1 - A * A];
    if (next.every((x, i) => x === goal[i])) return;
    this.goal = next;
    if (!this.played) {
      this.now = next.slice();
      this.still[this.kind](sampleRate, f0, Q, gainDb);
      return;
    }
    this.moved = true;
    this.left = Math.max(1, Math.round(sampleRate * 0.005));
    this.step = next.map((x, i) => (x - this.now[i]) / this.left);
  }
  process(x) {
    const c = this.now;
    this.played = true;
    if (this.left) {
      if (--this.left) for (let i = 0; i < 5; i++) c[i] += this.step[i];
      else for (let i = 0; i < 5; i++) c[i] = this.goal[i];
    }
    const g = c[0], a = 1 / (1 + g * (g + c[1]));
    const v1 = a * (this.s1 + g * (x - this.s2)), v2 = this.s2 + g * v1;
    this.s1 = 2 * v1 - this.s1;
    this.s2 = 2 * v2 - this.s2;
    return this.moved ? c[2] * x + c[3] * v1 + c[4] * v2 : this.still.process(x);
  }
  // After this the settings are put in place again by the next set(), as on a new band.
  reset() {
    this.s1 = this.s2 = this.left = 0;
    this.played = this.moved = false;
    this.goal = [NaN, NaN, NaN, NaN, NaN];
    this.still.reset();
  }
}

// Fractional delay line with linear interpolation.
class DelayLine {
  constructor(maxSamples) {
    this.buf = new Float32Array(Math.max(1, Math.ceil(maxSamples) + 2));
    this.w = 0;
  }
  write(x) { this.buf[this.w] = x; this.w = (this.w + 1) % this.buf.length; }
  // delaySamples >= 0; reads back in time.
  read(delaySamples) {
    const d = clamp(delaySamples, 0, this.buf.length - 2);
    const i = Math.floor(d), frac = d - i;
    let p0 = this.w - 1 - i; if (p0 < 0) p0 += this.buf.length;
    let p1 = p0 - 1; if (p1 < 0) p1 += this.buf.length;
    const a = this.buf[p0], b = this.buf[p1];
    return a + (b - a) * frac;
  }
  reset() { this.buf.fill(0); this.w = 0; }
}

class LFO {
  constructor(sampleRate, rateHz, phase0 = 0) {
    this.sr = sampleRate;
    this.setRate(rateHz);
    this.phase = phase0;
  }
  setRate(rateHz) { this.inc = rateHz / this.sr; }
  // returns -1..1 sine
  process() {
    this.phase += this.inc;
    if (this.phase >= 1) this.phase -= 1;
    return Math.sin(2 * Math.PI * this.phase);
  }
  reset(phase0 = 0) { this.phase = phase0; }
}

class EnvelopeFollower {
  constructor(sampleRate, attackMs, releaseMs) {
    this.setTimes(attackMs, releaseMs, sampleRate);
    this.z = 0;
  }
  setTimes(attackMs, releaseMs, sampleRate) {
    this.aa = Math.exp(-1 / (sampleRate * Math.max(attackMs, 0.01) / 1000));
    this.ar = Math.exp(-1 / (sampleRate * Math.max(releaseMs, 0.01) / 1000));
  }
  process(x) {
    const rect = Math.abs(x);
    const a = rect > this.z ? this.aa : this.ar;
    this.z = a * this.z + (1 - a) * rect;
    return this.z;
  }
  reset() { this.z = 0; }
}

module.exports = {
  clamp, dbToLin, linToDb,
  SoftClip, OnePoleLowpass, OnePoleHighpass, Biquad, EqBand,
  DelayLine, LFO, EnvelopeFollower
};
