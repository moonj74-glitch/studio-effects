'use strict';
// Tests for the TIME/SPACE family: delay + reverb.
// Run from repo root: node --test tests/time-space.test.js

const test = require('node:test');
const assert = require('node:assert/strict');

const delayDef = require('../src/core/delay');
const reverbDef = require('../src/core/reverb');
const { sine, silence, noise, peak, rms, render, goertzelMagnitude } = require('./helpers');

const SR = 44100;

// ---------- shared helpers ----------

function checkContract(def, id, expectedParams) {
  assert.equal(def.id, id, 'module id');
  assert.equal(typeof def.displayName, 'string');
  assert.ok(def.displayName.length > 0);
  assert.equal(def.family, 'time-space');
  assert.equal(typeof def.create, 'function');
  const fx = def.create(SR);
  assert.ok(Array.isArray(fx.parameters), 'parameters array');
  assert.equal(fx.parameters.length, expectedParams.length, 'parameter count');
  for (const p of expectedParams) {
    const found = fx.parameters.find((q) => q.name === p.name);
    assert.ok(found, 'missing parameter ' + p.name);
    assert.equal(found.min, p.min, p.name + ' min');
    assert.equal(found.max, p.max, p.name + ' max');
    assert.equal(found.default, p.default, p.name + ' default');
    assert.equal(fx.getParameter(p.name), p.default, p.name + ' initial value');
  }
  for (const fn of ['setParameter', 'getParameter', 'process', 'reset']) {
    assert.equal(typeof fx[fn], 'function', fn + ' is a function');
  }
  assert.ok(Number.isInteger(fx.tailSamples), 'tailSamples integer');
  assert.ok(fx.tailSamples > 0, 'tailSamples > 0');
  return fx;
}

function checkClamping(fx, expectedParams) {
  for (const p of expectedParams) {
    fx.setParameter(p.name, p.min - 1000);
    assert.equal(fx.getParameter(p.name), p.min, p.name + ' clamps low');
    fx.setParameter(p.name, p.max + 1000);
    assert.equal(fx.getParameter(p.name), p.max, p.name + ' clamps high');
    fx.setParameter(p.name, p.default);
  }
  assert.throws(() => fx.setParameter('noSuchParam', 0.5), /unknown parameter/i);
  assert.throws(() => fx.getParameter('noSuchParam'), /unknown parameter/i);
}

function checkDeterminism(def, setup) {
  const inputL = noise(SR, 777);
  const inputR = noise(SR, 778);
  const a = def.create(SR);
  const b = def.create(SR);
  if (setup) { setup(a); setup(b); }
  const ra = render(a, inputL, inputR);
  const rb = render(b, inputL, inputR);
  assert.deepEqual(ra.left, rb.left, 'fresh instances: left identical');
  assert.deepEqual(ra.right, rb.right, 'fresh instances: right identical');
  // pollute state, reset, re-render: must match the fresh run exactly
  render(a, noise(SR, 999), noise(SR, 998));
  a.reset();
  const ra2 = render(a, inputL, inputR);
  assert.deepEqual(ra2.left, rb.left, 'after reset: left identical');
  assert.deepEqual(ra2.right, rb.right, 'after reset: right identical');
  // mono path determinism too
  const c = def.create(SR);
  if (setup) setup(c);
  const rc1 = render(c, inputL, null);
  c.reset();
  const rc2 = render(c, inputL, null);
  assert.deepEqual(rc1.left, rc2.left, 'mono after reset identical');
}

function checkFinite(def, setups) {
  for (const setup of setups) {
    const fx = def.create(SR);
    setup(fx);
    const nz = noise(SR, 4242);
    const out = render(fx, nz, nz);
    for (let i = 0; i < nz.length; i++) {
      assert.ok(Number.isFinite(out.left[i]), 'left[' + i + '] finite');
      assert.ok(Number.isFinite(out.right[i]), 'right[' + i + '] finite');
    }
    const mono = render(fx, noise(SR, 5150), null);
    for (let i = 0; i < mono.left.length; i++) {
      assert.ok(Number.isFinite(mono.left[i]), 'mono left[' + i + '] finite');
    }
    assert.ok(Number.isFinite(fx.tailSamples), 'tailSamples finite');
  }
}

function findPeak(arr, center, win) {
  let best = 0;
  let bestI = -1;
  const lo = Math.max(0, center - win);
  const hi = Math.min(arr.length, center + win);
  for (let i = lo; i < hi; i++) {
    const a = Math.abs(arr[i]);
    if (a > best) { best = a; bestI = i; }
  }
  return { amp: best, idx: bestI };
}

function windowRms(arr, win) {
  const n = Math.floor(arr.length / win);
  const out = [];
  for (let w = 0; w < n; w++) out.push(rms(arr.subarray(w * win, (w + 1) * win)));
  return out;
}

const DELAY_PARAMS = [
  { name: 'timeMs', min: 1, max: 2000, default: 375 },
  { name: 'feedback', min: 0, max: 0.95, default: 0.35 },
  { name: 'mix', min: 0, max: 1, default: 0.3 },
  { name: 'toneHz', min: 500, max: 20000, default: 6000 },
  { name: 'pingPong', min: 0, max: 1, default: 0 },
];

const REVERB_PARAMS = [
  { name: 'roomSize', min: 0, max: 1, default: 0.5 },
  { name: 'damping', min: 0, max: 1, default: 0.4 },
  { name: 'wet', min: 0, max: 1, default: 0.3 },
  { name: 'dry', min: 0, max: 1, default: 0.7 },
  { name: 'predelayMs', min: 0, max: 100, default: 0 },
];

// ---------- contract ----------

test('delay: contract shape, parameter ranges/defaults, tailSamples > 0', () => {
  checkContract(delayDef, 'delay', DELAY_PARAMS);
});

test('reverb: contract shape, parameter ranges/defaults, tailSamples > 0', () => {
  checkContract(reverbDef, 'reverb', REVERB_PARAMS);
});

// ---------- determinism ----------

test('delay: determinism across fresh instances and after reset()', () => {
  checkDeterminism(delayDef);
  checkDeterminism(delayDef, (fx) => {
    fx.setParameter('timeMs', 123);
    fx.setParameter('feedback', 0.8);
    fx.setParameter('mix', 0.6);
    fx.setParameter('toneHz', 3000);
    fx.setParameter('pingPong', 1);
  });
});

test('reverb: determinism across fresh instances and after reset()', () => {
  checkDeterminism(reverbDef);
  checkDeterminism(reverbDef, (fx) => {
    fx.setParameter('roomSize', 0.9);
    fx.setParameter('damping', 0.1);
    fx.setParameter('wet', 0.8);
    fx.setParameter('dry', 0.2);
    fx.setParameter('predelayMs', 40);
  });
});

// ---------- no NaN / Infinity ----------

test('delay: no NaN/Infinity at parameter extremes', () => {
  checkFinite(delayDef, [
    (fx) => { fx.setParameter('timeMs', 1); fx.setParameter('feedback', 0.95); fx.setParameter('mix', 1); fx.setParameter('toneHz', 500); fx.setParameter('pingPong', 1); },
    (fx) => { fx.setParameter('timeMs', 2000); fx.setParameter('feedback', 0); fx.setParameter('mix', 0); fx.setParameter('toneHz', 20000); fx.setParameter('pingPong', 0); },
  ]);
});

test('reverb: no NaN/Infinity at parameter extremes', () => {
  checkFinite(reverbDef, [
    (fx) => { fx.setParameter('roomSize', 1); fx.setParameter('damping', 0); fx.setParameter('wet', 1); fx.setParameter('dry', 1); fx.setParameter('predelayMs', 100); },
    (fx) => { fx.setParameter('roomSize', 0); fx.setParameter('damping', 1); fx.setParameter('wet', 0); fx.setParameter('dry', 0); fx.setParameter('predelayMs', 0); },
  ]);
});

// ---------- clamping / unknown names ----------

test('delay: setParameter clamps to range, unknown names throw', () => {
  checkClamping(delayDef.create(SR), DELAY_PARAMS);
});

test('reverb: setParameter clamps to range, unknown names throw', () => {
  checkClamping(reverbDef.create(SR), REVERB_PARAMS);
});

// ---------- delay behavior ----------

test('delay: impulse repeats at timeMs, feedback-controlled amplitude, geometric decay', () => {
  const fx = delayDef.create(SR);
  fx.setParameter('timeMs', 100); // D = 4410 samples exactly at 44.1 kHz
  fx.setParameter('feedback', 0.5);
  fx.setParameter('mix', 0.5);
  fx.setParameter('toneHz', 6000);
  fx.setParameter('pingPong', 0);
  const D = Math.round(0.1 * SR);
  const total = 4 * D + 1000;
  const input = silence(total);
  input[0] = 1.0;
  const out = render(fx, input, null).left;

  const searchWin = Math.round(0.010 * SR); // +/-10 ms search window
  const peaks = [];
  const times = [];
  for (let k = 1; k <= 3; k++) {
    const p = findPeak(out, k * D, searchWin);
    peaks.push(p.amp);
    times.push(p.idx);
  }
  // (1) repeat peak at approximately timeMs, within +/-3 ms
  for (let k = 0; k < 3; k++) {
    const offMs = Math.abs(times[k] - (k + 1) * D) / SR * 1000;
    assert.ok(offMs <= 3, `repeat ${k + 1} off by ${offMs.toFixed(3)} ms`);
  }
  // (2) first repeat amplitude ~ mix * impulse (measured 0.500)
  assert.ok(Math.abs(peaks[0] - 0.5) < 0.05, 'repeat 1 amp ' + peaks[0]);
  // (3) second repeat roughly feedback-controlled (measured ratio 0.230 = fb * loop-loss)
  const r21 = peaks[1] / peaks[0];
  assert.ok(r21 <= 0.5 * 1.05 && r21 >= 0.5 * 0.2, 'r21 ' + r21);
  // (4) repeats decay geometrically: monotone, and ratio-of-ratios near 1 (measured 1.08)
  assert.ok(peaks[0] > peaks[1] && peaks[1] > peaks[2] && peaks[2] > 0, 'monotone decay');
  const r32 = peaks[2] / peaks[1];
  const geoRatio = r32 / r21;
  assert.ok(geoRatio > 0.5 && geoRatio < 2, 'geometric ratio ' + geoRatio);
});

test('delay: feedback parameter controls repeat amplitude', () => {
  const measure = (fb) => {
    const fx = delayDef.create(SR);
    fx.setParameter('timeMs', 100);
    fx.setParameter('feedback', fb);
    fx.setParameter('mix', 0.5);
    const D = Math.round(0.1 * SR);
    const input = silence(4 * D + 1000);
    input[0] = 1.0;
    const out = render(fx, input, null).left;
    const w = Math.round(0.010 * SR);
    const p1 = findPeak(out, D, w).amp;
    const p2 = findPeak(out, 2 * D, w).amp;
    return p2 / p1;
  };
  const low = measure(0.2);   // measured 0.092
  const high = measure(0.8);  // measured 0.369
  assert.ok(high > low * 2, `feedback control: low ${low}, high ${high}`);
});

test('delay: repeat at default 375 ms (fractional delay) within +/-3 ms', () => {
  const fx = delayDef.create(SR); // defaults: timeMs 375
  fx.setParameter('feedback', 0.5);
  fx.setParameter('mix', 1.0);
  const Df = 0.375 * SR; // 16537.5 samples (fractional)
  const total = Math.ceil(2 * Df) + 2000;
  const input = silence(total);
  input[0] = 1.0;
  const out = render(fx, input, null).left;
  const p = findPeak(out, Math.round(Df), Math.round(0.010 * SR));
  const offMs = Math.abs(p.idx - Df) / SR * 1000;
  assert.ok(offMs <= 3, 'fractional repeat off by ' + offMs.toFixed(3) + ' ms');
  assert.ok(p.amp > 0.2, 'fractional repeat audible, amp ' + p.amp);
});

test('delay: mix=0 is near-unity passthrough', () => {
  const fx = delayDef.create(SR);
  fx.setParameter('mix', 0);
  fx.setParameter('feedback', 0.9);
  const input = sine(SR, 440, 0.5, 0.5);
  const out = render(fx, input, null).left;
  let maxDiff = 0;
  for (let i = 0; i < input.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(out[i] - input[i]));
  }
  assert.ok(maxDiff < 1e-6, 'mix=0 max diff ' + maxDiff);
});

test('delay: feedback-loop lowpass darkens later repeats (noise burst)', () => {
  const fx = delayDef.create(SR);
  fx.setParameter('timeMs', 200); // D = 8820
  fx.setParameter('feedback', 0.7);
  fx.setParameter('mix', 1.0);
  fx.setParameter('toneHz', 6000);
  const D = Math.round(0.2 * SR);
  const burst = 4096;
  const total = 4 * D + burst + 100;
  const input = silence(total);
  input.set(noise(burst, 4242), 0);
  const out = render(fx, input, null).left;

  const hfEnergy = (start) => {
    const seg = out.subarray(start, start + burst);
    let e = 0;
    for (const f of [6000, 8000, 10000, 12000, 14000]) {
      e += goertzelMagnitude(seg, SR, f);
    }
    return e;
  };
  const e1 = hfEnergy(D);       // raw burst (measured 0.0427)
  const e2 = hfEnergy(2 * D);   // one lowpass pass (measured ratio 0.32)
  const e3 = hfEnergy(3 * D);   // two lowpass passes (measured ratio 0.11 vs e1)
  assert.ok(e1 > 0, 'repeat 1 has HF energy');
  assert.ok(e2 < e1 * 0.8, `repeat 2 darker: ${e2} vs ${e1}`);
  assert.ok(e3 < e2 * 0.8, `repeat 3 darker than 2: ${e3} vs ${e2}`);
  assert.ok(e3 < e1 * 0.5, `repeat 3 HF < half of repeat 1: ${e3} vs ${e1}`);
});

test('delay: ping-pong alternates repeats between channels', () => {
  const fx = delayDef.create(SR);
  fx.setParameter('timeMs', 100);
  fx.setParameter('feedback', 0.5);
  fx.setParameter('mix', 1.0);
  fx.setParameter('pingPong', 1);
  const D = Math.round(0.1 * SR);
  const total = 4 * D + 1000;
  const inL = silence(total);
  inL[0] = 1.0;
  const inR = silence(total);
  const out = render(fx, inL, inR);
  const w = Math.round(0.010 * SR);
  const L1 = findPeak(out.left, D, w).amp;      // measured 1.0
  const R1 = findPeak(out.right, D, w).amp;     // measured 0
  const L2 = findPeak(out.left, 2 * D, w).amp;  // measured 0
  const R2 = findPeak(out.right, 2 * D, w).amp; // measured 0.230
  const L3 = findPeak(out.left, 3 * D, w).amp;  // measured 0.057
  const R3 = findPeak(out.right, 3 * D, w).amp; // measured 0
  assert.ok(L1 > 0.5, 'repeat 1 in left: ' + L1);
  assert.ok(R1 < L1 * 0.1, 'repeat 1 not in right: ' + R1);
  assert.ok(R2 > 0.1, 'repeat 2 in right: ' + R2);
  assert.ok(L2 < R2 * 0.1, 'repeat 2 not in left: ' + L2);
  assert.ok(L3 > 0.02, 'repeat 3 back in left: ' + L3);
  assert.ok(R3 < L3 * 0.1, 'repeat 3 not in right: ' + R3);
});

test('delay: tailSamples covers the feedback decay and respects the 10 s cap', () => {
  const fx = delayDef.create(SR);
  const def = fx.tailSamples;
  assert.ok(def > 0 && def <= Math.round(10 * SR) + 1, 'default tail sane: ' + def);
  fx.setParameter('feedback', 0.95);
  fx.setParameter('timeMs', 2000);
  assert.ok(fx.tailSamples <= Math.round(10 * SR), 'capped at 10 s: ' + fx.tailSamples);
  assert.ok(fx.tailSamples >= Math.round(10 * SR) - 1, 'reaches the cap at max settings');
  fx.setParameter('feedback', 0);
  fx.setParameter('timeMs', 1);
  assert.ok(fx.tailSamples > 0, 'min settings tail > 0: ' + fx.tailSamples);
  // tail actually covers the audible decay: flush then verify near-silence
  fx.setParameter('timeMs', 100);
  fx.setParameter('feedback', 0.9);
  fx.setParameter('mix', 1);
  const D = Math.round(0.1 * SR);
  const imp = silence(D + 16);
  imp[0] = 1.0;
  render(fx, imp, null);
  const tail = fx.tailSamples;
  const flush = new Float32Array(tail);
  for (let pos = 0; pos < tail; pos += 512) {
    const n = Math.min(512, tail - pos);
    fx.process(flush.subarray(pos, pos + n), null);
  }
  const firstPeak = peak(flush.subarray(0, Math.floor(tail / 10)));
  assert.ok(firstPeak > 1e-4, 'flush starts non-zero: ' + firstPeak);
  const extra = silence(SR / 2);
  fx.process(extra, null);
  assert.ok(peak(extra) < firstPeak * 0.05,
    'tail covered: post-flush peak ' + peak(extra) + ' vs ' + firstPeak);
});

// ---------- reverb behavior ----------

test('reverb: impulse produces a decaying tail', () => {
  const fx = reverbDef.create(SR);
  fx.setParameter('wet', 1);
  fx.setParameter('dry', 0);
  fx.setParameter('roomSize', 0.5);
  const total = SR * 3;
  const input = silence(total);
  input[0] = 1.0;
  const out = render(fx, input, null).left;
  const win = Math.round(0.1 * SR);
  const r = windowRms(out, win);
  assert.ok(r.length >= 20, 'enough windows');
  assert.ok(r[0] > 0, 'first window has energy');
  // required: last window RMS < first window RMS * 0.2 (measured ratio ~2e-7)
  assert.ok(r[r.length - 1] < r[0] * 0.2,
    `last ${r[r.length - 1]} vs first ${r[0]}`);
  // monotonically-ish: most consecutive windows do not grow (measured fraction 1.0)
  let dec = 0;
  for (let i = 0; i + 1 < r.length; i++) if (r[i + 1] <= r[i] * 1.05) dec++;
  assert.ok(dec / (r.length - 1) >= 0.7, 'monotone fraction ' + dec / (r.length - 1));
});

test('reverb: tail flush yields non-zero then decaying output, and covers the tail', () => {
  const fx = reverbDef.create(SR);
  fx.setParameter('wet', 1);
  fx.setParameter('dry', 0);
  const imp = silence(64);
  imp[0] = 1.0;
  render(fx, imp, null);
  const tail = fx.tailSamples;
  assert.ok(tail > 0);
  const flush = new Float32Array(tail);
  for (let pos = 0; pos < tail; pos += 512) {
    const n = Math.min(512, tail - pos);
    fx.process(flush.subarray(pos, pos + n), null);
  }
  const tenth = Math.floor(tail / 10);
  const firstPeak = peak(flush.subarray(0, tenth));
  const firstRms = rms(flush.subarray(0, tenth));
  const lastRms = rms(flush.subarray(tail - tenth));
  assert.ok(firstPeak > 1e-4, 'flush non-zero at start: ' + firstPeak);
  assert.ok(lastRms < firstRms, `flush decays: last ${lastRms} vs first ${firstRms}`);
  // after flushing tailSamples, more silence must be near-zero (tail covered)
  const extra = silence(SR / 2);
  fx.process(extra, null);
  assert.ok(peak(extra) < firstPeak * 0.05,
    'post-flush peak ' + peak(extra) + ' vs ' + firstPeak);
});

test('reverb: wet=0 / dry=1 is near-unity passthrough', () => {
  const fx = reverbDef.create(SR);
  fx.setParameter('wet', 0);
  fx.setParameter('dry', 1);
  fx.setParameter('roomSize', 1);
  const input = noise(SR, 31337);
  const out = render(fx, input, input);
  let maxDiff = 0;
  for (let i = 0; i < input.length; i++) {
    maxDiff = Math.max(maxDiff,
      Math.abs(out.left[i] - input[i]),
      Math.abs(out.right[i] - input[i]));
  }
  assert.ok(maxDiff < 1e-6, 'wet0/dry1 max diff ' + maxDiff);
});

test('reverb: left and right outputs are decorrelated for noise input', () => {
  const fx = reverbDef.create(SR);
  fx.setParameter('wet', 1);
  fx.setParameter('dry', 0);
  // same noise on both channels: any difference comes from the stereo spread
  const n = noise(SR * 2, 555);
  const out = render(fx, n, n);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n.length; i++) {
    sxy += out.left[i] * out.right[i];
    sxx += out.left[i] * out.left[i];
    syy += out.right[i] * out.right[i];
  }
  const corr = sxy / Math.sqrt(sxx * syy);
  assert.ok(corr < 0.9, 'correlation ' + corr); // measured ~0.01
});

test('reverb: higher roomSize gives a longer tail (RT-like measure)', () => {
  const rtWindows = (roomSize) => {
    const fx = reverbDef.create(SR);
    fx.setParameter('wet', 1);
    fx.setParameter('dry', 0);
    fx.setParameter('roomSize', roomSize);
    const total = SR * 6;
    const input = silence(total);
    input[0] = 1.0;
    const out = render(fx, input, null).left;
    const r = windowRms(out, Math.round(0.05 * SR));
    const pk = Math.max(...r);
    for (let i = 0; i < r.length; i++) {
      if (r[i] < 0.01 * pk) return i; // windows until RMS < 1% of peak
    }
    return r.length - 1;
  };
  const small = rtWindows(0.2); // measured 10 windows (0.5 s)
  const large = rtWindows(0.9); // measured 47 windows (2.35 s)
  assert.ok(large > small, `roomSize tail: small ${small} vs large ${large}`);
});

test('reverb: tailSamples covers decay at current roomSize and respects the 8 s cap', () => {
  const fx = reverbDef.create(SR);
  const def = fx.tailSamples;
  assert.ok(def > 0 && def <= Math.round(8 * SR), 'default tail sane: ' + def);
  fx.setParameter('roomSize', 1);
  assert.ok(fx.tailSamples <= Math.round(8 * SR), 'capped at 8 s: ' + fx.tailSamples);
  assert.ok(fx.tailSamples >= Math.round(8 * SR) - 1, 'reaches the cap at roomSize=1');
  fx.setParameter('roomSize', 0);
  assert.ok(fx.tailSamples > 0, 'roomSize=0 tail > 0: ' + fx.tailSamples);
  assert.ok(fx.tailSamples < def, 'smaller room -> shorter tail');
});
