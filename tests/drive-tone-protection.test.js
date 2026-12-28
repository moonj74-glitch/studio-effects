'use strict';
// Drive v2: the output protector must not undo the toneHz lowpass.
// Regression for dynamics-eq.test.js "drive: toneHz lowpass reduces HF harmonic
// content" (220 Hz, drive 24, tone 20k vs 1k, 2420 Hz cut got 1.93 dB, needs > 10).
// Cause: with instant attack + continuous release the protection gain re-dipped
// on every waveform peak, i.e. it became periodic at the tone fundamental, and
// that gain modulation put intermodulation products on exact harmonics AFTER the
// tone filter. Fix: peak hold before release, so a steady tone sees a constant
// (pure scale) gain. Synthetic signals only, both supported test rates.
// Run: node --test tests/drive-tone-protection.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { sine, peak, render, goertzelMagnitude } = require('./helpers');
const drive = require('../src/core/drive');

const RATES = [44100, 48000];
const dB = (x) => 20 * Math.log10(x);

function make(p, sr) {
  const fx = drive.create(sr);
  for (const k of Object.keys(p)) fx.setParameter(k, p[k]);
  return fx;
}

function assertBounded(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!Number.isFinite(v) || Math.abs(v) > 1) assert.fail(label + ': sample ' + i + ' = ' + v);
  }
}

// Absolute and fundamental-relative (dBc) cut of the 11th harmonic, bright vs dark.
function toneCut(bright, dark, sr, from) {
  const b = bright.subarray(from), d = dark.subarray(from);
  const f = 220 * 11;
  const abs = dB(goertzelMagnitude(b, sr, f) / goertzelMagnitude(d, sr, f));
  const dbcB = dB(goertzelMagnitude(b, sr, f) / goertzelMagnitude(b, sr, 220));
  const dbcD = dB(goertzelMagnitude(d, sr, f) / goertzelMagnitude(d, sr, 220));
  return { abs, rel: dbcB - dbcD };
}

// ---- the exact failing case, at both rates ----
for (const sr of RATES) {
  test('drive v2 @' + sr + ': exact regression case (220 Hz 0.1, drive 24, tone 20k vs 1k) cuts 2420 Hz by > 10 dB', () => {
    const input = sine(sr, 220, 1, 0.1);
    const from = Math.floor(sr * 0.25);
    const fb = make({ driveDb: 24, toneHz: 20000 }, sr);
    const fd = make({ driveDb: 24, toneHz: 1000 }, sr);
    const bright = render(fb, input).left;
    const dark = render(fd, input).left;
    assertBounded(bright, 'bright'); assertBounded(dark, 'dark');
    const c = toneCut(bright, dark, sr, from);
    console.log('MEASURE drive v2 tone cut @' + sr + ': abs ' + c.abs.toFixed(2) + ' dB, rel(dBc) ' + c.rel.toFixed(2) +
      ' dB; protection bright ' + fb.getOutputProtectionDb().toFixed(4) + ' dB dark ' + fd.getOutputProtectionDb().toFixed(4) +
      ' dB; peaks ' + peak(bright).toFixed(6) + ' / ' + peak(dark).toFixed(6));
    assert.ok(c.abs > 10, 'absolute 2420 Hz cut ' + c.abs.toFixed(2) + ' dB should exceed 10 dB');
    assert.ok(c.rel > 10, 'relative (dBc) 2420 Hz cut ' + c.rel.toFixed(2) + ' dB should exceed 10 dB');
  });
}

// ---- heavy protection engaged (level +12 and drive 40): tone attenuation still survives ----
for (const sr of RATES) {
  test('drive v2 @' + sr + ': tone lowpass survives heavy protection (level +12, drive 24/40) — dBc cut > 10 dB', () => {
    const input = sine(sr, 220, 1, 0.1);
    const from = Math.floor(sr * 0.25);
    for (const driveDb of [24, 40]) {
      const fb = make({ driveDb, toneHz: 20000, levelDb: 12 }, sr);
      const fd = make({ driveDb, toneHz: 1000, levelDb: 12 }, sr);
      const bright = render(fb, input).left, dark = render(fd, input).left;
      assertBounded(bright, 'bright'); assertBounded(dark, 'dark');
      assert.ok(fb.getOutputProtectionDb() > 3 && fd.getOutputProtectionDb() > 3, 'protection should be engaged');
      const c = toneCut(bright, dark, sr, from);
      console.log('MEASURE drive v2 heavy @' + sr + ' drive ' + driveDb + ': rel(dBc) ' + c.rel.toFixed(2) + ' dB, abs ' +
        c.abs.toFixed(2) + ' dB; protection bright ' + fb.getOutputProtectionDb().toFixed(2) + ' dark ' +
        fd.getOutputProtectionDb().toFixed(2) + ' dB');
      assert.ok(c.rel > 10, 'drive ' + driveDb + ' dBc cut ' + c.rel.toFixed(2) + ' dB should exceed 10 dB');
    }
  });
}

// ---- stereo: one shared gain, both channels keep the tone cut ----
for (const sr of RATES) {
  test('drive v2 @' + sr + ': stereo (shared gain) keeps the tone cut on both channels', () => {
    const l = sine(sr, 220, 1, 0.1), r = sine(sr, 220, 1, 0.1, 0.7);
    const from = Math.floor(sr * 0.25);
    const b = render(make({ driveDb: 24, toneHz: 20000 }, sr), l, r);
    const d = render(make({ driveDb: 24, toneHz: 1000 }, sr), l, r);
    for (const ch of ['left', 'right']) {
      assertBounded(b[ch], 'bright ' + ch); assertBounded(d[ch], 'dark ' + ch);
      const c = toneCut(b[ch], d[ch], sr, from);
      assert.ok(c.abs > 10 && c.rel > 10, ch + ' cut abs ' + c.abs.toFixed(2) + ' rel ' + c.rel.toFixed(2));
    }
    // identical input on both channels -> identical output (no per-channel gain)
    const same = render(make({ driveDb: 40, toneHz: 1000, levelDb: 12 }, sr), l, l);
    for (let i = 0; i < same.left.length; i++) {
      if (!Object.is(same.left[i], same.right[i])) assert.fail('L/R differ at ' + i);
    }
  });
}

// ---- root cause: steady tone -> constant protection gain (no periodic modulation) ----
for (const sr of RATES) {
  test('drive v2 @' + sr + ': on a steady over-range tone the protection gain is constant (no per-period ripple)', () => {
    const fx = make({ driveDb: 40, toneHz: 20000, levelDb: 12 }, sr);
    const x = Float32Array.from(sine(sr, 220, 1.5, 0.5));
    let lo = Infinity, hi = -Infinity;
    const from = Math.floor(sr * 0.5);
    for (let i = 0; i < x.length; i++) {
      fx.process(x.subarray(i, i + 1), null);
      if (i >= from) {
        const p = fx.getOutputProtectionDb();
        if (p < lo) lo = p;
        if (p > hi) hi = p;
      }
    }
    assertBounded(x, 'steady');
    console.log('MEASURE drive v2 steady gain @' + sr + ': protection ' + lo.toFixed(6) + '..' + hi.toFixed(6) + ' dB (spread ' +
      (hi - lo).toExponential(3) + ' dB)');
    assert.ok(lo > 6, 'protection engaged');
    assert.ok(hi - lo < 1e-3, 'protection gain spread ' + (hi - lo) + ' dB should be ~0 on a steady tone');
  });
}

// ---- hold then release: protection is held briefly, then releases to exact unity ----
for (const sr of RATES) {
  test('drive v2 @' + sr + ': after the loud tone stops, protection holds ~50 ms then releases to exact unity', () => {
    const fx = make({ driveDb: 40, toneHz: 8000, levelDb: 12 }, sr);
    const loud = Float32Array.from(sine(sr, 220, 0.5, 0.5));
    fx.process(loud, null);
    const engaged = fx.getOutputProtectionDb();
    assert.ok(engaged > 6);
    // 40 ms of silence: inside the hold window attenuation must not release
    // (it may deepen if the DC-blocker step transient is itself over range).
    let p40 = engaged;
    for (let i = 0; i < Math.round(sr * 0.04); i++) {
      fx.process(new Float32Array(1), null);
      const p = fx.getOutputProtectionDb();
      if (p < p40 - 1e-12) assert.fail('released inside the hold window at sample ' + i + ': ' + p + ' < ' + p40);
      p40 = p;
    }
    // then release proceeds and snaps back to exactly unity well within 4 s
    fx.process(new Float32Array(Math.round(sr * 0.5)), null);
    assert.ok(fx.getOutputProtectionDb() < p40, 'release started after the hold');
    fx.process(new Float32Array(sr * 4), null);
    assert.equal(fx.getOutputProtectionDb(), 0, 'released to exact unity');
    fx.reset();
    assert.equal(fx.getOutputProtectionDb(), 0);
  });
}
