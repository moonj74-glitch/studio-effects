'use strict';
// Tests for the dynamics-eq effect family: compressor, gate, eq, drive.
// Run from repo root: node --test tests/dynamics-eq.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { sine, noise, rms, render, goertzelMagnitude } = require('./helpers');
const { dbToLin } = require('../src/core/dsp-util');
const compressor = require('../src/core/compressor');
const gate = require('../src/core/gate');
const eq = require('../src/core/eq');
const drive = require('../src/core/drive');

const SR = 44100;
const dbRatio = (a, b) => 20 * Math.log10(a / b);

const MODULES = { compressor, gate, eq, drive };

const EXPECTED = {
  compressor: {
    displayName: 'Compressor',
    params: [
      ['thresholdDb', -60, 0, -18],
      ['ratio', 1, 20, 4],
      ['attackMs', 0.1, 100, 10],
      ['releaseMs', 10, 500, 120],
      ['makeupDb', 0, 24, 0],
    ],
  },
  gate: {
    displayName: 'Noise Gate',
    params: [
      ['thresholdDb', -80, 0, -50],
      ['rangeDb', 0, 60, 40],
      ['attackMs', 0.1, 50, 1],
      ['releaseMs', 10, 500, 80],
      ['holdMs', 0, 500, 30],
    ],
  },
  eq: {
    displayName: 'Parametric EQ',
    params: [
      ['lowFreqHz', 20, 500, 120],
      ['lowGainDb', -18, 18, 0],
      ['midFreqHz', 200, 5000, 1000],
      ['midQ', 0.3, 10, 1],
      ['midGainDb', -18, 18, 0],
      ['highFreqHz', 1000, 16000, 6000],
      ['highGainDb', -18, 18, 0],
    ],
  },
  drive: {
    displayName: 'Overdrive',
    params: [
      ['driveDb', 0, 40, 12],
      ['toneHz', 500, 20000, 8000],
      ['levelDb', -24, 12, 0],
    ],
  },
};

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function testSignal(n, freq, seed) {
  const s = sine(SR, freq, n / SR, 0.3);
  const nz = noise(n, seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = s[i] + 0.05 * nz[i];
  return out;
}

function makeFx(mod, mode) {
  const fx = mod.create(SR);
  if (mode === 'min' || mode === 'max') {
    for (const p of fx.parameters) fx.setParameter(p.name, mode === 'min' ? p.min : p.max);
  }
  return fx;
}

// ---- (a) contract shape, parameter ranges/defaults ----
function checkContract(mod, spec) {
  assert.equal(typeof mod.create, 'function', 'create must be a function');
  assert.equal(mod.family, 'dynamics-eq', 'family');
  assert.equal(mod.displayName, spec.displayName, 'displayName');
  assert.match(mod.id, /^[a-z0-9-]+$/, 'id kebab-case');

  const fx = mod.create(SR);
  assert.ok(Array.isArray(fx.parameters), 'parameters array');
  assert.equal(fx.parameters.length, spec.params.length, 'parameter count');
  for (const [name, min, max, def] of spec.params) {
    const p = fx.parameters.find((q) => q.name === name);
    assert.ok(p, `missing parameter "${name}"`);
    assert.equal(p.min, min, `${name} min`);
    assert.equal(p.max, max, `${name} max`);
    assert.equal(p.default, def, `${name} default`);
    assert.equal(fx.getParameter(name), def, `${name} initial value`);
  }
  assert.equal(typeof fx.setParameter, 'function');
  assert.equal(typeof fx.getParameter, 'function');
  assert.equal(typeof fx.process, 'function');
  assert.equal(typeof fx.reset, 'function');
  assert.ok(Number.isInteger(fx.tailSamples) && fx.tailSamples >= 0, 'tailSamples non-negative integer');

  // mono process (right = null) must work and stay in place
  const buf = sine(SR, 440, 0.05, 0.5);
  fx.process(buf, null);
  for (let i = 0; i < buf.length; i++) assert.ok(Number.isFinite(buf[i]));
}

// ---- (b) determinism across fresh instances and after reset() ----
function checkDeterminism(mod) {
  const n = SR;
  const left = testSignal(n, 440, 777);
  const right = testSignal(n, 660, 888);

  const a = render(mod.create(SR), left, right);
  const b = render(mod.create(SR), left, right);
  assert.ok(arraysEqual(a.left, b.left) && arraysEqual(a.right, b.right),
    `${mod.id}: fresh instances must produce identical output`);

  const fx = mod.create(SR);
  const first = render(fx, left, right);
  fx.process(noise(256, 5), null); // perturb internal state
  fx.reset();
  const again = render(fx, left, right);
  assert.ok(arraysEqual(first.left, again.left) && arraysEqual(first.right, again.right),
    `${mod.id}: output after reset() must match fresh state`);

  const m1 = render(mod.create(SR), left, null);
  const m2 = render(mod.create(SR), left, null);
  assert.ok(arraysEqual(m1.left, m2.left), `${mod.id}: mono determinism`);
}

// ---- (c) no NaN/Infinity, also at parameter extremes ----
function checkFinite(mod) {
  for (const mode of ['default', 'min', 'max']) {
    const out = render(makeFx(mod, mode), noise(SR, 31), noise(SR, 32), 256);
    for (let i = 0; i < out.left.length; i++) {
      assert.ok(Number.isFinite(out.left[i]), `${mod.id} ${mode}: left[${i}] not finite`);
      assert.ok(Number.isFinite(out.right[i]), `${mod.id} ${mode}: right[${i}] not finite`);
    }
    const mono = render(makeFx(mod, mode), noise(SR, 33), null, 256);
    for (let i = 0; i < mono.left.length; i++) {
      assert.ok(Number.isFinite(mono.left[i]), `${mod.id} ${mode} mono: left[${i}] not finite`);
    }
  }
}

// ---- (d) setParameter clamping and unknown-name throw ----
function checkClamping(mod, spec) {
  const fx = mod.create(SR);
  for (const [name, min, max, def] of spec.params) {
    fx.setParameter(name, min - 1000);
    assert.equal(fx.getParameter(name), min, `${name} clamps to min`);
    fx.setParameter(name, max + 1000);
    assert.equal(fx.getParameter(name), max, `${name} clamps to max`);
    fx.setParameter(name, def);
    assert.equal(fx.getParameter(name), def, `${name} restores default`);
  }
  assert.throws(() => fx.setParameter('noSuchParameter', 1), /unknown parameter/i);
  assert.throws(() => fx.getParameter('noSuchParameter'), /unknown parameter/i);
}

for (const [id, mod] of Object.entries(MODULES)) {
  const spec = EXPECTED[id];
  test(`${id}: contract shape, parameter ranges and defaults`, () => checkContract(mod, spec));
  test(`${id}: determinism across fresh instances and after reset()`, () => checkDeterminism(mod));
  test(`${id}: no NaN/Infinity at defaults and parameter extremes`, () => checkFinite(mod));
  test(`${id}: setParameter clamping and unknown-name throw`, () => checkClamping(mod, spec));
}

// ================= compressor behavior =================

test('compressor: -6 dBFS sine, threshold -18, ratio 4 -> >2 dB gain reduction, RMS drops accordingly', () => {
  const fx = compressor.create(SR);
  fx.setParameter('thresholdDb', -18);
  fx.setParameter('ratio', 4);
  fx.setParameter('attackMs', 10);
  fx.setParameter('releaseMs', 120);
  fx.setParameter('makeupDb', 0);
  const input = sine(SR, 1000, 2, dbToLin(-6));
  const out = render(fx, input, null).left;
  const gr = fx.getGainReductionDb();
  assert.ok(gr > 2, `gain reduction ${gr.toFixed(2)} dB should exceed 2 dB after settling`);
  const h = out.length >> 1;
  const dropDb = dbRatio(rms(input.subarray(h)), rms(out.subarray(h)));
  assert.ok(dropDb > 5, `output RMS drop ${dropDb.toFixed(2)} dB should exceed 5 dB`);
  assert.ok(Math.abs(dropDb - gr) < 3,
    `RMS drop ${dropDb.toFixed(2)} dB should track gain reduction ${gr.toFixed(2)} dB`);
});

test('compressor: -50 dBFS sine (below threshold) is nearly untouched (<1 dB change)', () => {
  const fx = compressor.create(SR); // default threshold -18 dB
  const input = sine(SR, 1000, 2, dbToLin(-50));
  const out = render(fx, input, null).left;
  const h = out.length >> 1;
  const changeDb = dbRatio(rms(out.subarray(h)), rms(input.subarray(h)));
  assert.ok(Math.abs(changeDb) < 1, `level change ${changeDb.toFixed(3)} dB should be < 1 dB`);
  assert.ok(fx.getGainReductionDb() < 0.5, 'no gain reduction expected below threshold');
});

test('compressor: stereo-linked — quiet right channel is compressed with loud left', () => {
  const fx = compressor.create(SR);
  const l = sine(SR, 1000, 1, dbToLin(-6));
  const r = sine(SR, 1000, 1, dbToLin(-30));
  const out = render(fx, l, r);
  assert.ok(fx.getGainReductionDb() > 2, 'detector should follow the louder channel');
  const h = out.left.length >> 1;
  const rDropDb = dbRatio(rms(r.subarray(h)), rms(out.right.subarray(h)));
  assert.ok(rDropDb > 5, `right channel RMS should drop too (got ${rDropDb.toFixed(2)} dB)`);
});

// ================= gate behavior =================

test('gate: -60 dBFS sine with threshold -50 is attenuated by ~rangeDb (40 dB) after release', () => {
  const fx = gate.create(SR); // defaults: threshold -50, range 40, attack 1, release 80, hold 30
  const input = sine(SR, 1000, 2, dbToLin(-60));
  const out = render(fx, input, null).left;
  const h = out.length >> 1;
  const attenDb = dbRatio(rms(out.subarray(h)), rms(input.subarray(h)));
  assert.ok(Math.abs(attenDb + 40) <= 5,
    `attenuation ${attenDb.toFixed(2)} dB should be approximately -rangeDb (-40 dB)`);
});

test('gate: -10 dBFS sine (above threshold) passes near-unity', () => {
  const fx = gate.create(SR);
  const input = sine(SR, 1000, 1, dbToLin(-10));
  const out = render(fx, input, null).left;
  const h = out.length >> 1;
  const ratioDb = dbRatio(rms(out.subarray(h)), rms(input.subarray(h)));
  assert.ok(Math.abs(ratioDb) < 1, `pass-through ratio ${ratioDb.toFixed(3)} dB should be near 0 dB`);
});

test('gate: opens again when a loud signal returns after quiet', () => {
  const fx = gate.create(SR);
  const quiet = sine(SR, 1000, 1, dbToLin(-60));
  const loud = sine(SR, 1000, 1, dbToLin(-10));
  const mixed = new Float32Array(quiet.length + loud.length);
  mixed.set(quiet, 0);
  mixed.set(loud, quiet.length);
  const out = render(fx, mixed, null).left;

  const qs = Math.floor(SR * 0.5), qe = Math.floor(SR * 0.9);
  const quietDb = dbRatio(rms(out.subarray(qs, qe)), rms(mixed.subarray(qs, qe)));
  assert.ok(quietDb < -30, `quiet section should be gated (got ${quietDb.toFixed(2)} dB)`);

  const ls = SR + Math.floor(SR * 0.1); // skip 100 ms of re-open transient
  const loudDb = dbRatio(rms(out.subarray(ls)), rms(mixed.subarray(ls)));
  assert.ok(Math.abs(loudDb) < 2, `gate should reopen for loud signal (got ${loudDb.toFixed(3)} dB)`);
});

// ================= eq behavior =================

function eqBandDiffDb(setup, freq) {
  const boosted = eq.create(SR);
  setup(boosted);
  const flat = eq.create(SR); // all gains 0
  const input = sine(SR, freq, 1, 0.5);
  const ob = render(boosted, input, null).left;
  const of = render(flat, input, null).left;
  const from = Math.floor(SR * 0.25); // skip filter transient; integer cycles remain
  return dbRatio(
    goertzelMagnitude(ob.subarray(from), SR, freq),
    goertzelMagnitude(of.subarray(from), SR, freq));
}

test('eq: midGainDb +12 at 1 kHz raises 1 kHz ~12 dB, leaves 100 Hz and 10 kHz within 2 dB', () => {
  const midBoost = (fx) => fx.setParameter('midGainDb', 12); // midFreqHz 1000, midQ 1 defaults
  const at1k = eqBandDiffDb(midBoost, 1000);
  assert.ok(Math.abs(at1k - 12) <= 3, `1 kHz change ${at1k.toFixed(2)} dB should be ~+12 dB`);
  const at100 = eqBandDiffDb(midBoost, 100);
  assert.ok(Math.abs(at100) < 2, `100 Hz change ${at100.toFixed(2)} dB should be < 2 dB`);
  const at10k = eqBandDiffDb(midBoost, 10000);
  assert.ok(Math.abs(at10k) < 2, `10 kHz change ${at10k.toFixed(2)} dB should be < 2 dB`);
});

test('eq: low shelf +12 dB at 120 Hz raises 60 Hz and leaves 8 kHz within 2 dB', () => {
  const lowBoost = (fx) => fx.setParameter('lowGainDb', 12); // lowFreqHz 120 default
  const at60 = eqBandDiffDb(lowBoost, 60);
  assert.ok(at60 > 6, `60 Hz should be raised (got ${at60.toFixed(2)} dB)`);
  const at8k = eqBandDiffDb(lowBoost, 8000);
  assert.ok(Math.abs(at8k) < 2, `8 kHz change ${at8k.toFixed(2)} dB should be < 2 dB`);
});

test('eq: all gains 0 is near-unity (bit-transparent)', () => {
  const fx = eq.create(SR);
  const input = noise(SR, 999);
  const out = render(fx, input, null).left;
  let maxDiff = 0;
  for (let i = 0; i < out.length; i++) maxDiff = Math.max(maxDiff, Math.abs(out[i] - input[i]));
  assert.ok(maxDiff < 1e-6, `max deviation ${maxDiff} should be ~0`);
});

// ================= drive behavior =================

function driveRender(setup, input) {
  const fx = drive.create(SR);
  setup(fx);
  return render(fx, input, null).left;
}

test('drive: driveDb 24 adds harmonics — 2f and 3f of a 220 Hz sine rise >20 dB vs driveDb 0', () => {
  const input = sine(SR, 220, 1, 0.1);
  const from = Math.floor(SR * 0.25);
  const clean = driveRender((fx) => {
    fx.setParameter('driveDb', 0);
    fx.setParameter('toneHz', 20000);
  }, input);
  const driven = driveRender((fx) => {
    fx.setParameter('driveDb', 24);
    fx.setParameter('toneHz', 20000);
  }, input);
  for (const h of [2, 3]) {
    const f = 220 * h;
    const riseDb = dbRatio(
      goertzelMagnitude(driven.subarray(from), SR, f),
      goertzelMagnitude(clean.subarray(from), SR, f));
    assert.ok(riseDb > 20, `harmonic ${h} (${f} Hz) rise ${riseDb.toFixed(2)} dB should exceed 20 dB`);
  }
});

test('drive: toneHz lowpass reduces HF harmonic content', () => {
  const input = sine(SR, 220, 1, 0.1);
  const from = Math.floor(SR * 0.25);
  const bright = driveRender((fx) => {
    fx.setParameter('driveDb', 24);
    fx.setParameter('toneHz', 20000);
  }, input);
  const dark = driveRender((fx) => {
    fx.setParameter('driveDb', 24);
    fx.setParameter('toneHz', 1000);
  }, input);
  const f = 220 * 11; // 2420 Hz, well above the 1 kHz tone corner
  const reductionDb = dbRatio(
    goertzelMagnitude(bright.subarray(from), SR, f),
    goertzelMagnitude(dark.subarray(from), SR, f));
  assert.ok(reductionDb > 10,
    `tone lowpass should cut ${f} Hz harmonic by >10 dB (got ${reductionDb.toFixed(2)} dB)`);
});

test('drive: levelDb -12 reduces amplitude by ~12 dB (+/-2 dB)', () => {
  const input = sine(SR, 220, 1, 0.1);
  const full = driveRender((fx) => fx.setParameter('levelDb', 0), input);
  const cut = driveRender((fx) => fx.setParameter('levelDb', -12), input);
  const h = full.length >> 1;
  const ratioDb = dbRatio(rms(cut.subarray(h)), rms(full.subarray(h)));
  assert.ok(Math.abs(ratioDb + 12) <= 2, `level ratio ${ratioDb.toFixed(2)} dB should be ~-12 dB`);
});
