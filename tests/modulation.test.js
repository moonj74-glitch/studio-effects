'use strict';
// Tests for the MODULATION effect family (chorus, flanger, phaser, tremolo,
// vibrato). Synthetic signals only; node:test + node:assert/strict.

const test = require('node:test');
const assert = require('node:assert/strict');
const { sine, noise, rms, render, goertzelMagnitude } = require('./helpers');

const chorus = require('../src/core/chorus');
const flanger = require('../src/core/flanger');
const phaser = require('../src/core/phaser');
const tremolo = require('../src/core/tremolo');
const vibrato = require('../src/core/vibrato');

const SR = 44100;

const MODULES = [
  {
    mod: chorus, id: 'chorus', displayName: 'Chorus',
    specs: { rate: [0.01, 10, 0.8], depth: [0, 1, 0.5], mix: [0, 1, 0.5] },
  },
  {
    mod: flanger, id: 'flanger', displayName: 'Flanger',
    specs: { rate: [0.01, 10, 0.5], depth: [0, 1, 0.7], feedback: [-0.95, 0.95, 0.5], mix: [0, 1, 0.5] },
  },
  {
    mod: phaser, id: 'phaser', displayName: 'Phaser',
    specs: { rate: [0.01, 10, 0.4], depth: [0, 1, 0.5], feedback: [-0.9, 0.9, 0.3], mix: [0, 1, 0.5] },
  },
  {
    mod: tremolo, id: 'tremolo', displayName: 'Tremolo',
    specs: { rate: [0.1, 20, 5], depth: [0, 1, 0.5] },
  },
  {
    mod: vibrato, id: 'vibrato', displayName: 'Vibrato',
    specs: { rate: [0.1, 15, 5], depth: [0, 1, 0.3] },
  },
];

function correlation(a, b) {
  let dot = 0, ea = 0, eb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    ea += a[i] * a[i];
    eb += b[i] * b[i];
  }
  return dot / Math.sqrt(ea * eb);
}

function maxAbsDiff(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

function relDiff(a, b) {
  let d = 0, r = 0;
  for (let i = 0; i < a.length; i++) {
    const dd = a[i] - b[i];
    d += dd * dd;
    r += a[i] * a[i];
  }
  return Math.sqrt(d / r);
}

// Hann-windowed Goertzel magnitude of one segment at frequency f.
function windowedGoertzel(seg, sr, f) {
  const n = seg.length;
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = seg[i] * 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
  return goertzelMagnitude(w, sr, f);
}

function assertFinite(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}: non-finite sample at ${i}`);
  }
}

// ---------- common contract tests for all five effects ----------

for (const { mod, id, displayName, specs } of MODULES) {
  test(`${id}: contract shape, parameter ranges and defaults`, () => {
    assert.equal(mod.id, id);
    assert.equal(mod.displayName, displayName);
    assert.equal(mod.family, 'modulation');
    assert.equal(typeof mod.create, 'function');
    const fx = mod.create(SR);
    assert.ok(Array.isArray(fx.parameters), 'parameters must be an array');
    assert.deepEqual(fx.parameters.map(p => p.name).sort(), Object.keys(specs).sort());
    for (const p of fx.parameters) {
      const [min, max, def] = specs[p.name];
      assert.equal(p.min, min, `${id}.${p.name} min`);
      assert.equal(p.max, max, `${id}.${p.name} max`);
      assert.equal(p.default, def, `${id}.${p.name} default`);
      assert.equal(fx.getParameter(p.name), def, `${id}.${p.name} initial value`);
    }
    assert.equal(typeof fx.setParameter, 'function');
    assert.equal(typeof fx.getParameter, 'function');
    assert.equal(typeof fx.process, 'function');
    assert.equal(typeof fx.reset, 'function');
    assert.ok(Number.isInteger(fx.tailSamples) && fx.tailSamples >= 0, 'tailSamples');
  });

  test(`${id}: determinism across instances, block sizes and after reset`, () => {
    const input = noise(SR, 777);
    const a = mod.create(SR);
    const b = mod.create(SR);
    const outA = render(a, input).left;
    const outB = render(b, input).left;
    assert.deepEqual(outA, outB, 'two fresh instances must agree');
    // block-size independence
    const outC = render(mod.create(SR), input, null, 128).left;
    assert.deepEqual(outC, outA, 'block size must not change output');
    // reset restores pristine state
    render(a, noise(SR, 555));
    a.reset();
    const outA2 = render(a, input).left;
    assert.deepEqual(outA2, outA, 'output after reset must match fresh instance');
    // stereo path determinism
    const inL = noise(SR, 111);
    const inR = noise(SR, 222);
    const r1 = render(mod.create(SR), inL, inR);
    const r2 = render(mod.create(SR), inL, inR);
    assert.deepEqual(r1.left, r2.left);
    assert.deepEqual(r1.right, r2.right);
  });

  test(`${id}: no NaN/Infinity at extreme parameter settings`, () => {
    const fx = mod.create(SR);
    for (const p of fx.parameters) fx.setParameter(p.name, p.max);
    assertFinite(render(fx, noise(SR, 42)).left, `${id} all-max mono`);
    for (const p of fx.parameters) fx.setParameter(p.name, p.min);
    assertFinite(render(fx, sine(SR, 440, 1, 0.9)).left, `${id} all-min mono`);
    const fx2 = mod.create(SR);
    for (const p of fx2.parameters) fx2.setParameter(p.name, p.max);
    const st = render(fx2, noise(8192, 7), noise(8192, 8));
    assertFinite(st.left, `${id} all-max stereo L`);
    assertFinite(st.right, `${id} all-max stereo R`);
  });

  test(`${id}: setParameter clamps to range; unknown names throw`, () => {
    const fx = mod.create(SR);
    for (const p of fx.parameters) {
      const [min, max] = specs[p.name];
      fx.setParameter(p.name, max + 100);
      assert.equal(fx.getParameter(p.name), max, `${id}.${p.name} clamp high`);
      fx.setParameter(p.name, min - 100);
      assert.equal(fx.getParameter(p.name), min, `${id}.${p.name} clamp low`);
      const mid = (min + max) / 2;
      fx.setParameter(p.name, mid);
      assert.equal(fx.getParameter(p.name), mid, `${id}.${p.name} in-range value`);
    }
    assert.throws(() => fx.setParameter('nope', 1), /unknown/);
    assert.throws(() => fx.getParameter('nope'), /unknown/);
  });
}

// ---------- chorus ----------

test('chorus: mix=0 is near-unity passthrough', () => {
  const fx = chorus.create(SR);
  fx.setParameter('mix', 0);
  const input = noise(SR, 321);
  const out = render(fx, input).left;
  assert.ok(maxAbsDiff(out, input) < 1e-6, 'mix=0 must pass dry through');
});

test('chorus: output differs from dry and is time-varying (default settings)', () => {
  const input = noise(2 * SR, 654);
  const out = render(chorus.create(SR), input).left;
  const c = correlation(out, input);
  assert.ok(c < 0.99, `correlation with dry must be < 0.99, got ${c}`);

  // short-time energy at a fixed 440 Hz bin fluctuates as voices sweep
  const tone = sine(SR, 440, 2, 0.5);
  const out2 = render(chorus.create(SR), tone).left;
  const win = 4096;
  const mags = [];
  for (let pos = SR / 2; pos + win <= out2.length; pos += win) {
    mags.push(goertzelMagnitude(out2.subarray(pos, pos + win), SR, 440));
  }
  assert.ok(mags.length >= 8, 'enough windows');
  const ratio = Math.max(...mags) / Math.min(...mags);
  assert.ok(ratio > 1.5, `440 Hz bin must fluctuate over time, max/min=${ratio}`);
});

test('chorus: stereo spread (identical L/R input gives different L/R output)', () => {
  const input = noise(SR, 99);
  const { left, right } = render(chorus.create(SR), input, input);
  assert.ok(maxAbsDiff(left, right) > 1e-3, 'channels must decorrelate');
});

// ---------- flanger ----------

test('flanger: mix=1 with noise input shows deep spectral notches', () => {
  const fx = flanger.create(SR);
  fx.setParameter('mix', 1);
  fx.setParameter('feedback', 0.5);
  // depth=0 keeps the comb stationary so window-averaged magnitudes are
  // meaningful; the sweep itself is verified by the depth test below.
  fx.setParameter('depth', 0);
  const out = render(fx, noise(4 * SR, 2024)).left;
  const win = 4096;
  const freqs = [];
  for (let k = 0; k < 120; k++) freqs.push(80 * Math.pow(8000 / 80, k / 119));
  const avg = new Array(freqs.length).fill(0);
  let count = 0;
  for (let pos = SR; pos + win <= out.length; pos += win) {
    const seg = out.subarray(pos, pos + win);
    for (let k = 0; k < freqs.length; k++) avg[k] += windowedGoertzel(seg, SR, freqs[k]);
    count++;
  }
  assert.ok(count >= 8, 'enough windows');
  for (let k = 0; k < avg.length; k++) avg[k] /= count;
  const mx = Math.max(...avg);
  const mn = Math.min(...avg);
  assert.ok(mn < 0.25 * mx, `notch min/max must be far below max, got ${mn / mx}`);
});

test('flanger: feedback 0 vs 0.9 measurably changes output', () => {
  const input = noise(2 * SR, 313);
  const mk = (fb) => {
    const fx = flanger.create(SR);
    fx.setParameter('mix', 1);
    fx.setParameter('depth', 0.5);
    fx.setParameter('feedback', fb);
    return fx;
  };
  const out0 = render(mk(0), input).left;
  const out9 = render(mk(0.9), input).left;
  const d = relDiff(out0, out9);
  assert.ok(d > 0.05, `feedback must change output, rel diff=${d}`);
});

test('flanger: LFO depth sweep measurably changes output', () => {
  const input = noise(2 * SR, 414);
  const mk = (depth) => {
    const fx = flanger.create(SR);
    fx.setParameter('mix', 1);
    fx.setParameter('depth', depth);
    return fx;
  };
  const d = relDiff(render(mk(0), input).left, render(mk(1), input).left);
  assert.ok(d > 0.05, `depth sweep must change output, rel diff=${d}`);
});

// ---------- phaser ----------

test('phaser: mix=0 near-unity; mix>0 differs from input', () => {
  const input = noise(2 * SR, 808);
  const fx0 = phaser.create(SR);
  fx0.setParameter('mix', 0);
  const out0 = render(fx0, input).left;
  assert.ok(maxAbsDiff(out0, input) < 1e-6, 'mix=0 must pass dry through');
  const out1 = render(phaser.create(SR), input).left; // default mix = 0.5
  const c = correlation(out1, input);
  assert.ok(c < 0.99, `mix>0 must differ from input, corr=${c}`);
});

test('phaser: notches exist and move over time', () => {
  // Broadband deterministic input: one sine per probe frequency.
  const freqs = [];
  for (let k = 0; k < 32; k++) freqs.push(150 * Math.pow(8000 / 150, k / 31));
  const dur = 5; // seconds; rate 0.4 Hz -> 2 full LFO cycles
  const n = dur * SR;
  const input = new Float32Array(n);
  for (let k = 0; k < freqs.length; k++) {
    const w = (2 * Math.PI * freqs[k]) / SR;
    for (let i = 0; i < n; i++) input[i] += 0.02 * Math.sin(w * i);
  }
  const fx = phaser.create(SR);
  fx.setParameter('mix', 1);
  fx.setParameter('depth', 1);
  fx.setParameter('feedback', 0);
  fx.setParameter('rate', 0.4);
  const out = render(fx, input).left;

  const win = 8192;
  const nWin = 8;
  const step = Math.floor((n - SR - win) / (nWin - 1));
  const argmins = [];
  for (let wi = 0; wi < nWin; wi++) {
    const seg = out.subarray(SR + wi * step, SR + wi * step + win);
    let mn = Infinity, mx = 0, am = -1;
    for (let k = 0; k < freqs.length; k++) {
      const m = windowedGoertzel(seg, SR, freqs[k]);
      if (m < mn) { mn = m; am = k; }
      if (m > mx) mx = m;
    }
    assert.ok(mn < 0.3 * mx, `window ${wi}: notch min/max=${mn / mx} must be deep`);
    argmins.push(freqs[am]);
  }
  const range = Math.max(...argmins) - Math.min(...argmins);
  assert.ok(range > 200, `notch frequency must move over time, argmin range=${range} Hz`);
});

// ---------- tremolo ----------

test('tremolo: envelope oscillates at the set rate; depth=0 near-unity', () => {
  const rate = 5;
  const dur = 2;
  const fx = tremolo.create(SR);
  fx.setParameter('rate', rate);
  fx.setParameter('depth', 1);
  const input = sine(SR, 440, dur, 0.5);
  const out = render(fx, input).left;

  const win = 1000; // ~22.7 ms, ~10 carrier cycles
  const rw = [];
  for (let pos = 0; pos + win <= out.length; pos += win) {
    rw.push(rms(out.subarray(pos, pos + win)));
  }
  const mx = Math.max(...rw);
  const mn = Math.min(...rw);
  const mean = rw.reduce((a, b) => a + b, 0) / rw.length;
  assert.ok(mx - mn > 0.5 * mean, `peak-to-peak window-RMS variation must exceed 50% of mean, got ${((mx - mn) / mean).toFixed(3)}`);

  // oscillation rate: upward mean-crossings of the window-RMS envelope
  let crossings = 0;
  for (let i = 1; i < rw.length; i++) {
    if (rw[i - 1] < mean && rw[i] >= mean) crossings++;
  }
  const expected = rate * dur;
  assert.ok(Math.abs(crossings - expected) <= Math.max(2, Math.round(0.3 * expected)),
    `envelope must oscillate at ${rate} Hz: crossings=${crossings}, expected ~${expected}`);

  const fx0 = tremolo.create(SR);
  fx0.setParameter('depth', 0);
  const out0 = render(fx0, input).left;
  assert.ok(maxAbsDiff(out0, input) < 1e-6, 'depth=0 must be near-unity');
});

// ---------- vibrato ----------

test('vibrato: instantaneous frequency deviates, average stays near 440 Hz', () => {
  const fx = vibrato.create(SR);
  fx.setParameter('rate', 5);
  fx.setParameter('depth', 1);
  const dur = 3;
  const input = sine(SR, 440, dur, 0.5);
  const out = render(fx, input).left;

  // upward zero crossings with linear interpolation; skip delay-line fill
  const crossings = [];
  const start = Math.floor(0.1 * SR);
  for (let i = start + 1; i < out.length; i++) {
    if (out[i - 1] < 0 && out[i] >= 0) {
      const y0 = out[i - 1];
      const y1 = out[i];
      const frac = y1 === y0 ? 0 : -y0 / (y1 - y0);
      crossings.push(i - 1 + frac);
    }
  }
  assert.ok(crossings.length > 100, 'enough zero crossings');
  const inst = [];
  for (let k = 1; k < crossings.length; k++) {
    inst.push(SR / (crossings[k] - crossings[k - 1]));
  }
  const fMin = Math.min(...inst);
  const fMax = Math.max(...inst);
  assert.ok((fMax - fMin) / 440 > 0.02,
    `instantaneous frequency must deviate >2%, got min=${fMin.toFixed(2)} max=${fMax.toFixed(2)}`);

  const span = (crossings[crossings.length - 1] - crossings[0]) / SR;
  const avgFreq = (crossings.length - 1) / span;
  assert.ok(Math.abs(avgFreq - 440) < 0.02 * 440,
    `average frequency must stay near 440 Hz, got ${avgFreq.toFixed(3)}`);
});
