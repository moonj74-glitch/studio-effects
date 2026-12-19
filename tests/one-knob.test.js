'use strict';
// Tests for the one-knob effect family (sonic / loudness / harmonic / bass).
const test = require('node:test');
const assert = require('node:assert/strict');
const { sine, silence, noise, peak, rms, render, goertzelMagnitude } = require('./helpers');

const SR = 44100;
const sonic = require('../src/core/sonic-maximizer');
const loudness = require('../src/core/loudness-maximizer');
const harmonic = require('../src/core/harmonic-maximizer');
const bass = require('../src/core/bass-enhancer');

const EFFECTS = [
  ['sonic-maximizer', sonic],
  ['loudness-maximizer', loudness],
  ['harmonic-maximizer', harmonic],
  ['bass-enhancer', bass],
];

function maxAbsDiff(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}

function assertAllFinite(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) {
      assert.fail(label + ': non-finite sample at index ' + i + ': ' + arr[i]);
    }
  }
}

function assertIdentical(a, b, label) {
  assert.equal(a.length, b.length, label + ': length mismatch');
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      assert.fail(label + ': mismatch at index ' + i + ': ' + a[i] + ' vs ' + b[i]);
    }
  }
}

function dbRatio(x) { return 20 * Math.log10(Math.max(x, 1e-12)); }

// ---------- shared contract tests (all four effects) ----------
for (const [id, mod] of EFFECTS) {
  test(id + ': contract shape', () => {
    assert.equal(mod.id, id);
    assert.equal(typeof mod.displayName, 'string');
    assert.ok(mod.displayName.length > 0);
    assert.equal(mod.family, 'one-knob');
    assert.equal(typeof mod.create, 'function');
    const fx = mod.create(SR);
    assert.ok(Array.isArray(fx.parameters));
    assert.equal(fx.parameters.length, 1, 'exactly one parameter');
    const p = fx.parameters[0];
    assert.equal(p.name, 'amount');
    assert.equal(p.min, 0);
    assert.equal(p.max, 1);
    assert.equal(p.default, 0.5);
    assert.equal(typeof fx.setParameter, 'function');
    assert.equal(typeof fx.getParameter, 'function');
    assert.equal(typeof fx.process, 'function');
    assert.equal(typeof fx.reset, 'function');
    assert.ok(Number.isInteger(fx.tailSamples) && fx.tailSamples >= 0);
    assert.equal(fx.getParameter('amount'), 0.5);
  });

  test(id + ': amount=0 is near-unity on 1 kHz sine', () => {
    const fx = mod.create(SR);
    fx.setParameter('amount', 0);
    const input = sine(SR, 1000, 0.5, 0.5);
    const out = render(fx, input).left;
    const d = maxAbsDiff(out, input);
    assert.ok(d < 1e-3, 'max abs diff ' + d + ' >= 1e-3');
  });

  test(id + ': determinism and reset', () => {
    const n = Math.round(SR * 0.25);
    const input = new Float32Array(n);
    const s = sine(SR, 440, n / SR, 0.4);
    const nz = noise(n, 777);
    for (let i = 0; i < n; i++) input[i] = s[i] + 0.1 * nz[i];
    const fxA = mod.create(SR);
    const fxB = mod.create(SR);
    const outA1 = render(fxA, input).left;
    const outB1 = render(fxB, input).left;
    assertIdentical(outA1, outB1, 'two fresh instances differ');
    render(fxA, noise(4096, 999)); // dirty the state
    fxA.reset();
    const outA2 = render(fxA, input).left;
    assertIdentical(outA2, outB1, 'output after reset() differs from fresh instance');
  });

  test(id + ': no NaN/Infinity anywhere', () => {
    const fx = mod.create(SR);
    const inputs = [noise(8192, 7), sine(SR, 440, 0.2, 1.0), silence(4096)];
    for (const a of [0, 0.25, 0.5, 0.75, 1]) {
      fx.setParameter('amount', a);
      for (const inp of inputs) {
        assertAllFinite(render(fx, inp).left, id + ' mono amount=' + a);
      }
    }
    const fx2 = mod.create(SR);
    fx2.setParameter('amount', 1);
    const l = noise(4096, 3);
    const r = sine(SR, 220, 4096 / SR, 0.7);
    const res = render(fx2, l, r);
    assertAllFinite(res.left, id + ' stereo L');
    assertAllFinite(res.right, id + ' stereo R');
  });

  test(id + ': setParameter clamps and throws on unknown name', () => {
    const fx = mod.create(SR);
    fx.setParameter('amount', 5);
    assert.equal(fx.getParameter('amount'), 1, 'amount=5 should clamp to 1');
    fx.setParameter('amount', -2);
    assert.equal(fx.getParameter('amount'), 0, 'amount=-2 should clamp to 0');
    fx.setParameter('amount', 0.3);
    assert.equal(fx.getParameter('amount'), 0.3);
    assert.throws(() => fx.setParameter('width', 0.5));
    assert.throws(() => fx.setParameter('', 0.5));
  });
}

// ---------- effect-specific tests ----------

test('sonic-maximizer: raises HF energy and limits peak', () => {
  const n = SR; // 1 s
  const inp = noise(n, 4242);
  for (let i = 0; i < n; i++) inp[i] *= 0.2;
  const fx0 = sonic.create(SR); fx0.setParameter('amount', 0);
  const fx1 = sonic.create(SR); fx1.setParameter('amount', 1);
  const out0 = render(fx0, inp).left;
  const out1 = render(fx1, inp).left;
  const hfIn = goertzelMagnitude(out0, SR, 8000);
  const hfOut = goertzelMagnitude(out1, SR, 8000);
  const lfIn = goertzelMagnitude(out0, SR, 500);
  const lfOut = goertzelMagnitude(out1, SR, 500);
  const hfDb = dbRatio(hfOut / hfIn);
  const hlfDb = dbRatio((hfOut / lfOut) / (hfIn / lfIn));
  console.log('MEASURE sonic: 8kHz ' + hfDb.toFixed(2) + ' dB (in ' + hfIn.toExponential(3) +
    ' out ' + hfOut.toExponential(3) + '), HF/LF ratio +' + hlfDb.toFixed(2) + ' dB');
  assert.ok(hfOut > hfIn * 1.5, '8 kHz energy did not rise enough: ' + hfDb.toFixed(2) + ' dB');
  assert.ok(hlfDb > 3, 'HF/LF ratio did not rise enough: ' + hlfDb.toFixed(2) + ' dB');

  const fxp = sonic.create(SR); fxp.setParameter('amount', 1);
  const outp = render(fxp, sine(SR, 1000, 0.5, 1.0)).left; // 0 dBFS sine
  const pk = peak(outp);
  console.log('MEASURE sonic: peak @0dBFS amount=1 = ' + String(pk));
  assert.ok(pk <= 1.0, 'peak ' + pk + ' > 1.0');
});

test('loudness-maximizer: upward compression, crest reduction, peak limit', () => {
  const half = SR / 2;
  // quiet -40 dB sine
  const quiet = sine(SR, 440, 1.0, 0.01);
  const fxq = loudness.create(SR); fxq.setParameter('amount', 1);
  const outq = render(fxq, quiet).left;
  const quietBoostDb = dbRatio(rms(outq.subarray(half)) / rms(quiet.subarray(half)));
  // loud 0 dBFS sine
  const loudIn = sine(SR, 440, 1.0, 1.0);
  const fxl = loudness.create(SR); fxl.setParameter('amount', 1);
  const outl = render(fxl, loudIn).left;
  const loudChangeDb = dbRatio(rms(outl.subarray(half)) / rms(loudIn.subarray(half)));
  const pk = peak(outl);
  console.log('MEASURE loudness: quiet(-40dB) RMS boost ' + quietBoostDb.toFixed(2) +
    ' dB, loud(0dBFS) RMS change ' + loudChangeDb.toFixed(2) + ' dB, peak ' + String(pk));
  assert.ok(quietBoostDb > 12, 'quiet boost too small: ' + quietBoostDb.toFixed(2) + ' dB');
  assert.ok(loudChangeDb < quietBoostDb * 0.5,
    'loud sine changed too much: ' + loudChangeDb.toFixed(2) + ' dB');
  assert.ok(pk <= 1.0, 'peak ' + pk + ' > 1.0');

  // crest factor on dynamic material (amplitude steps)
  const dyn = new Float32Array(SR);
  const steps = [0.02, 0.08, 0.3, 0.9];
  for (let i = 0; i < SR; i++) {
    const amp = steps[Math.floor(i / (SR / 4))];
    dyn[i] = amp * Math.sin(2 * Math.PI * 440 * i / SR);
  }
  const fxd = loudness.create(SR); fxd.setParameter('amount', 1);
  const outd = render(fxd, dyn).left;
  const crestIn = peak(dyn) / rms(dyn);
  const crestOut = peak(outd) / rms(outd);
  console.log('MEASURE loudness: crest in ' + crestIn.toFixed(3) + ' out ' + crestOut.toFixed(3));
  assert.ok(crestOut < crestIn * 0.9,
    'crest factor not reduced: ' + crestIn.toFixed(3) + ' -> ' + crestOut.toFixed(3));
});

test('harmonic-maximizer: adds harmonics, preserves fundamental, limits peak', () => {
  const input = sine(SR, 440, 1.0, 0.5);
  const fx0 = harmonic.create(SR); fx0.setParameter('amount', 0);
  const fx1 = harmonic.create(SR); fx1.setParameter('amount', 1);
  const out0 = render(fx0, input).left;
  const out1 = render(fx1, input).left;
  const half = SR / 2; // 0.5 s = integer cycles at 440/880/1320
  const seg0 = out0.subarray(half);
  const seg1 = out1.subarray(half);
  const f0in = goertzelMagnitude(seg0, SR, 440);
  const f0out = goertzelMagnitude(seg1, SR, 440);
  const h2in = goertzelMagnitude(seg0, SR, 880);
  const h2out = goertzelMagnitude(seg1, SR, 880);
  const h3in = goertzelMagnitude(seg0, SR, 1320);
  const h3out = goertzelMagnitude(seg1, SR, 1320);
  const fundDb = dbRatio(f0out / f0in);
  console.log('MEASURE harmonic: fundamental ' + fundDb.toFixed(2) + ' dB, 2f ' +
    dbRatio(h2out / Math.max(h2in, 1e-12)).toFixed(2) + ' dB (' + h2in.toExponential(2) + '->' +
    h2out.toExponential(2) + '), 3f ' + dbRatio(h3out / Math.max(h3in, 1e-12)).toFixed(2) +
    ' dB (' + h3in.toExponential(2) + '->' + h3out.toExponential(2) + ')');
  assert.ok(Math.abs(fundDb) <= 3, 'fundamental changed ' + fundDb.toFixed(2) + ' dB (> 3 dB)');
  assert.ok(h3out > Math.max(h3in * 5, 0.01),
    '3f harmonic did not increase: ' + h3in.toExponential(2) + ' -> ' + h3out.toExponential(2));

  const fxp = harmonic.create(SR); fxp.setParameter('amount', 1);
  const outp = render(fxp, sine(SR, 440, 0.5, 1.0)).left; // 0 dBFS sine
  const pk = peak(outp);
  console.log('MEASURE harmonic: peak @0dBFS amount=1 = ' + String(pk));
  assert.ok(pk <= 1.0, 'peak ' + pk + ' > 1.0');
});

test('bass-enhancer: boosts 60 Hz, leaves 5 kHz unchanged, limits peak', () => {
  const n = SR;
  const mix = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mix[i] = 0.25 * Math.sin(2 * Math.PI * 60 * i / SR) +
             0.25 * Math.sin(2 * Math.PI * 5000 * i / SR);
  }
  const fx0 = bass.create(SR); fx0.setParameter('amount', 0);
  const fx1 = bass.create(SR); fx1.setParameter('amount', 1);
  const out0 = render(fx0, mix).left;
  const out1 = render(fx1, mix).left;
  const half = SR / 2; // integer cycles at 60 Hz and 5 kHz
  const seg0 = out0.subarray(half);
  const seg1 = out1.subarray(half);
  const g60in = goertzelMagnitude(seg0, SR, 60);
  const g60out = goertzelMagnitude(seg1, SR, 60);
  const g5kin = goertzelMagnitude(seg0, SR, 5000);
  const g5kout = goertzelMagnitude(seg1, SR, 5000);
  const boostDb = dbRatio(g60out / g60in);
  const hfChangeDb = dbRatio(g5kout / g5kin);
  console.log('MEASURE bass: 60 Hz ' + boostDb.toFixed(2) + ' dB (in ' + g60in.toExponential(3) +
    ' out ' + g60out.toExponential(3) + '), 5 kHz change ' + hfChangeDb.toFixed(3) + ' dB');
  assert.ok(boostDb > 3, '60 Hz boost too small: ' + boostDb.toFixed(2) + ' dB');
  assert.ok(Math.abs(hfChangeDb) < 1, '5 kHz changed ' + hfChangeDb.toFixed(3) + ' dB (>= 1 dB)');

  const fxp = bass.create(SR); fxp.setParameter('amount', 1);
  const outp = render(fxp, sine(SR, 60, 1.0, 1.0)).left; // 0 dBFS 60 Hz sine
  const pk = peak(outp);
  console.log('MEASURE bass: peak @0dBFS 60Hz amount=1 = ' + String(pk));
  assert.ok(pk <= 1.0, 'peak ' + pk + ' > 1.0');
});
