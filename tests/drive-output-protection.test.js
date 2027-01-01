'use strict';
// Drive / Overdrive output protection (STUDIO-04), synthetic signals only.
// - Every output SAMPLE is finite and |y| <= 1 for finite Float32 input at any
//   supported parameter setting (mono and stereo), at 44.1 kHz and 48 kHz.
//   Sample peak only: inter-sample / true peak is NOT asserted.
// - While the unprotected (legacy) drive output stays within full scale, output
//   is bit-identical to the pre-fix drive (tanh/bias/glide/DC blocker/tone/level
//   unchanged).
// - Protection is one gain shared by both channels (L/R ratio preserved) and is
//   a pure gain: the intentional distortion (harmonic balance) is unchanged.
// - Reset, determinism, block-size independence, parameter automation/glide.
// - JS vs native C++ parity at 44.1 kHz and 48 kHz, mono and stereo
//   (skips if the native exe is not built).
// Run: node --test tests/drive-output-protection.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sine, noise, peak, render, goertzelMagnitude } = require('./helpers');
const { dbToLin, Biquad, OnePoleHighpass } = require('../src/core/dsp-util');
const drive = require('../src/core/drive');
const { writeWav, readWav } = require('../src/wav');

const RATES = [44100, 48000];
const F32_MAX = 3.4028234663852886e38;
const LEVELS = [0.01, 0.1, 0.55, 1, 1.0001, 2, 16, 1000, 1e6, 1e20, 3.4e38, F32_MAX];

const DEFAULTS = { driveDb: 12, toneHz: 8000, levelDb: 0 };
const MAX = { driveDb: 40, toneHz: 20000, levelDb: 12 };
const DARK_LOUD = { driveDb: 40, toneHz: 500, levelDb: 12 };
const CLEAN_LOUD = { driveDb: 0, toneHz: 20000, levelDb: 12 };

// ---- legacy (pre-fix) reference, copied from the original drive source ----
function legacyCreate(sampleRate) {
  const params = { ...DEFAULTS };
  const toneL = new Biquad(), toneR = new Biquad();
  const dcL = new OnePoleHighpass(sampleRate, 20), dcR = new OnePoleHighpass(sampleRate, 20);
  const BIAS = 0.05;
  let dirty = true;
  const glide = 1 - Math.exp(-1000 / (50 * sampleRate));
  let driveGain = 1, g = 0, outGain = 1;
  function update() {
    const tone = Math.min(Math.max(params.toneHz, 1), sampleRate * 0.45);
    toneL.lowpass(sampleRate, tone, Math.SQRT1_2);
    toneR.lowpass(sampleRate, tone, Math.SQRT1_2);
    driveGain = dbToLin(params.driveDb);
    outGain = dbToLin(params.levelDb);
    dirty = false;
  }
  const lim = { driveDb: [0, 40], toneHz: [500, 20000], levelDb: [-24, 12] };
  return {
    setParameter(name, v) { const [lo, hi] = lim[name]; params[name] = v > hi ? hi : v >= lo ? v : lo; dirty = true; },
    process(left, right) {
      if (dirty) update();
      const n = left.length, hasRight = right != null;
      if (n === 0) return;
      if (g === 0) g = driveGain;
      let rest = Math.tanh(g * BIAS);
      const out = outGain;
      for (let i = 0; i < n; i++) {
        if (g !== driveGain) {
          g += (driveGain - g) * glide;
          if (Math.abs(driveGain - g) < 1e-5) g = driveGain;
          rest = Math.tanh(g * BIAS);
        }
        let y = Math.tanh(g * (left[i] + BIAS)) - rest;
        y = dcL.process(y); y = toneL.process(y);
        left[i] = y * out;
        if (hasRight) {
          let yr = Math.tanh(g * (right[i] + BIAS)) - rest;
          yr = dcR.process(yr); yr = toneR.process(yr);
          right[i] = yr * out;
        }
      }
    },
    reset() { toneL.reset(); toneR.reset(); dcL.reset(); dcR.reset(); g = 0; },
  };
}

function make(p, sampleRate) {
  const fx = drive.create(sampleRate);
  for (const k of Object.keys(p)) fx.setParameter(k, p[k]);
  return fx;
}
function makeLegacy(p, sampleRate) {
  const fx = legacyCreate(sampleRate);
  for (const k of Object.keys(p)) fx.setParameter(k, p[k]);
  return fx;
}

function paramGrid() {
  const out = [];
  for (const driveDb of [0, 12, 24, 40])
    for (const toneHz of [500, 8000, 20000])
      for (const levelDb of [-24, 0, 12])
        out.push({ driveDb, toneHz, levelDb });
  return out;
}

function signalBank(sr, level, n = 1024) {
  const s440 = sine(sr, 440, n / sr, level);
  const s60 = sine(sr, 60, n / sr, level, 0.3);
  const nz = noise(n, 4242); for (let i = 0; i < n; i++) nz[i] = Math.fround(nz[i] * level);
  const dcNeg = new Float32Array(n).fill(-level);
  const square = new Float32Array(n);
  for (let i = 0; i < n; i++) square[i] = (Math.floor(i / 40) % 2 ? -1 : 1) * level;
  const impulses = new Float32Array(n);
  for (let i = 3; i < n; i += 331) impulses[i] = (i % 2 ? -1 : 1) * level;
  for (const a of [s440, s60, nz, dcNeg, square, impulses]) for (let i = 0; i < n; i++) {
    if (!Number.isFinite(a[i])) a[i] = Math.sign(a[i]) * F32_MAX; // level F32_MAX * rounding guard
  }
  return { s440, s60, nz, dcNeg, square, impulses };
}

function assertBounded(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!Number.isFinite(v) || Math.abs(v) > 1) assert.fail(label + ': sample ' + i + ' = ' + v + ' (must be finite, |y| <= 1)');
  }
}
function assertBitExact(got, want, label) {
  assert.equal(got.length, want.length, label + ': length');
  for (let i = 0; i < got.length; i++) {
    if (!Object.is(got[i], want[i])) assert.fail(label + ': index ' + i + ': ' + got[i] + ' vs ' + want[i]);
  }
}
const dB = (x) => 20 * Math.log10(x);

// ---------------- STUDIO-04 reproduction ----------------

for (const sr of RATES) {
  test('drive protection @' + sr + ': STUDIO-04 legacy exceeds full scale (max settings > +6.5 dBFS), fixed <= 1', () => {
    const report = [];
    for (const [label, p, inp] of [
      ['defaults, 220 Hz sine peak 0.55', DEFAULTS, sine(sr, 220, 0.5, 0.55)],
      ['max (drive 40, tone 20k, level +12), 440 Hz sine 0.5', MAX, sine(sr, 440, 0.5, 0.5)],
      ['dark loud (drive 40, tone 500, level +12), 110 Hz sine 0.5', DARK_LOUD, sine(sr, 110, 0.5, 0.5)],
      ['clean loud (drive 0, level +12), 440 Hz sine 1.0', CLEAN_LOUD, sine(sr, 440, 0.5, 1)],
    ]) {
      const legacy = render(makeLegacy(p, sr), inp).left;
      const fx = make(p, sr);
      const out = render(fx, inp).left;
      const pl = peak(legacy), pn = peak(out);
      report.push(label + ': legacy ' + pl.toFixed(4) + ' (' + dB(pl).toFixed(2) + ' dBFS) fixed ' + pn + ' (' +
        dB(pn).toFixed(4) + ' dBFS), protection now ' + fx.getOutputProtectionDb().toFixed(2) + ' dB');
      assertBounded(out, label);
      if (p === MAX) assert.ok(dB(pl) > 6.5, 'legacy max-settings reference should exceed +6.5 dBFS (got ' + dB(pl) + ')');
    }
    console.log('MEASURE drive STUDIO-04 @' + sr + ':\n  ' + report.join('\n  '));
  });
}

// ---------------- bound: mono + stereo, extreme finite, full param grid ----------------

for (const sr of RATES) {
  test('drive protection @' + sr + ': mono output finite and |y| <= 1 across param grid and levels up to FLT_MAX', () => {
    for (const p of paramGrid()) {
      for (const level of LEVELS) {
        const bank = signalBank(sr, level, 1024);
        for (const name of Object.keys(bank)) {
          assertBounded(render(make(p, sr), bank[name]).left, sr + ' ' + JSON.stringify(p) + ' level=' + level + ' ' + name);
        }
      }
    }
  });

  test('drive protection @' + sr + ': stereo output bounded incl. opposite-sign imbalance and extreme one side', () => {
    for (const p of [DEFAULTS, MAX, DARK_LOUD, CLEAN_LOUD]) {
      for (const level of LEVELS) {
        const bank = signalBank(sr, level, 2048);
        const quietOpp = sine(sr, 440, 2048 / sr, -0.05);
        const pairs = [[bank.s440, bank.dcNeg], [bank.nz, bank.square], [bank.impulses, sine(sr, 237, 2048 / sr, 0.2)],
          [bank.s440, quietOpp], [quietOpp, bank.s440], [sine(sr, 100, 2048 / sr, 0.05), bank.s60]];
        for (const [l, r] of pairs) {
          const res = render(make(p, sr), l, r);
          assertBounded(res.left, 'stereo L ' + JSON.stringify(p) + ' level=' + level);
          assertBounded(res.right, 'stereo R ' + JSON.stringify(p) + ' level=' + level);
        }
      }
    }
  });
}

// ---------------- stereo link / ratio preservation ----------------

for (const sr of RATES) {
  test('drive protection @' + sr + ': opposite stereo imbalance keeps L/R ratio (one shared gain, no image shift)', () => {
    const n = Math.round(sr / 2);
    for (const swap of [false, true]) {
      const loud = sine(sr, 440, n / sr, 1.5), quiet = sine(sr, 440, n / sr, -0.08, 0.4); // opposite polarity, far quieter
      const l = swap ? quiet : loud, r = swap ? loud : quiet;
      const lg = render(makeLegacy(MAX, sr), l, r);
      const res = render(make(MAX, sr), l, r);
      assert.ok(Math.max(peak(lg.left), peak(lg.right)) > 2, 'legacy should be over range');
      assertBounded(res.left, 'L'); assertBounded(res.right, 'R');
      let checked = 0;
      for (let i = 0; i < n; i++) {
        const wl = lg.left[i], wr = lg.right[i];
        if (Math.abs(wl) < 1e-3 || Math.abs(wr) < 1e-3) continue;
        if (Math.abs(res.left[i]) >= 0.999999 || Math.abs(res.right[i]) >= 0.999999) continue; // ceiling sample
        const gl = res.left[i] / wl, gr = res.right[i] / wr;
        if (!(gl > 0 && gl <= 1 + 1e-6)) assert.fail('L gain out of (0,1] at ' + i + ': ' + gl);
        if (Math.abs(gl - gr) > 1e-6 * Math.max(gl, gr)) assert.fail('gain mismatch at ' + i + ': L ' + gl + ' R ' + gr);
        checked++;
      }
      assert.ok(checked > n / 4, 'enough samples checked (' + checked + ')');
    }
  });
}

// ---------------- intentional distortion preserved ----------------

// The protector is a gain, not a second waveshaper. With instant attack and a
// 150 ms release it carries a small per-peak gain ripple on a steady tone, so
// the check is waveform correlation plus the dominant odd harmonics (1 dB).
test('drive protection: intentional overdrive character kept while protecting (shape correlation, odd harmonics)', () => {
  for (const sr of RATES) {
    const inp = sine(sr, 220, 2, 0.5);
    const from = Math.floor(sr * 1); // protection has settled on the steady tone
    const lg = render(makeLegacy(MAX, sr), inp).left.subarray(from);
    const fx = make(MAX, sr);
    const out = render(fx, inp).left.subarray(from);
    assert.ok(fx.getOutputProtectionDb() > 6, 'protection should be engaged (got ' + fx.getOutputProtectionDb() + ')');
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < lg.length; i++) { sxy += lg[i] * out[i]; sxx += lg[i] * lg[i]; syy += out[i] * out[i]; }
    const corr = sxy / Math.sqrt(sxx * syy);
    const f0l = goertzelMagnitude(lg, sr, 220), f0n = goertzelMagnitude(out, sr, 220);
    const rep = [];
    for (const h of [2, 3, 5]) {
      const rl = dB(goertzelMagnitude(lg, sr, 220 * h) / f0l);
      const rn = dB(goertzelMagnitude(out, sr, 220 * h) / f0n);
      rep.push('h' + h + ' legacy ' + rl.toFixed(2) + ' fixed ' + rn.toFixed(2) + ' dBc');
      if (h !== 2) assert.ok(Math.abs(rl - rn) < 1, sr + ' harmonic ' + h + ' relative level ' + rn.toFixed(3) + ' vs legacy ' + rl.toFixed(3));
    }
    console.log('MEASURE drive character @' + sr + ': protection ' + fx.getOutputProtectionDb().toFixed(2) + ' dB, corr ' +
      corr.toFixed(6) + ', ' + rep.join(', '));
    assert.ok(corr > 0.999, 'waveform correlation with legacy ' + corr);
  }
});

// ---------------- ordinary behavior preserved ----------------

for (const sr of RATES) {
  test('drive protection @' + sr + ': bit-identical to legacy whenever legacy output stays within full scale (mono + stereo)', () => {
    let ran = 0;
    for (const p of paramGrid()) {
      for (const level of [0.01, 0.1, 0.3]) {
        const bank = signalBank(sr, level, 4096);
        for (const name of Object.keys(bank)) {
          const legacy = render(makeLegacy(p, sr), bank[name]).left;
          if (peak(legacy) > 1) continue; // only the in-range regime must be identical
          const fx = make(p, sr);
          assertBitExact(render(fx, bank[name]).left, legacy, 'mono ' + name + ' ' + JSON.stringify(p) + ' level=' + level);
          assert.equal(fx.getOutputProtectionDb(), 0);
          ran++;
        }
        const l = bank.s440, r = sine(sr, 660, 4096 / sr, -level * 0.5);
        const lg = render(makeLegacy(p, sr), l, r);
        if (peak(lg.left) <= 1 && peak(lg.right) <= 1) {
          const res = render(make(p, sr), l, r);
          assertBitExact(res.left, lg.left, 'stereo L ' + JSON.stringify(p));
          assertBitExact(res.right, lg.right, 'stereo R ' + JSON.stringify(p));
          ran++;
        }
      }
    }
    assert.ok(ran >= 200, 'enough in-range cases compared (' + ran + ')');
  });
}

test('drive protection: after an over-range burst, protection releases smoothly and output returns bit-identical to legacy', () => {
  for (const sr of RATES) {
    const p = { driveDb: 12, toneHz: 8000, levelDb: 12 };
    const burst = sine(sr, 440, 0.25, 1e6);
    const quiet = sine(sr, 440, 4, 0.01);
    const inp = new Float32Array(burst.length + quiet.length);
    inp.set(burst, 0); inp.set(quiet, burst.length);
    const fx = make(p, sr);
    const out = Float32Array.from(inp);
    fx.process(out.subarray(0, burst.length), null);
    const protDb = fx.getOutputProtectionDb();
    assert.ok(protDb > 0, 'protection engaged during burst');
    const stepMax = 1 - Math.exp(-1 / (sr * 0.150));
    let prev = dbToLin(-protDb), maxStep = 0, unityAt = -1;
    for (let i = burst.length; i < out.length; i++) {
      fx.process(out.subarray(i, i + 1), null);
      const g = dbToLin(-fx.getOutputProtectionDb());
      if (g < prev * (1 - 1e-9)) assert.fail('protection gain decreased during quiet release at ' + i);
      maxStep = Math.max(maxStep, g - prev);
      if (unityAt < 0 && fx.getOutputProtectionDb() === 0) unityAt = i;
      prev = g;
    }
    console.log('MEASURE drive protection release @' + sr + ': depth at burst end ' + protDb.toFixed(2) + ' dB; max linear step ' +
      maxStep.toExponential(3) + ' (coef ' + stepMax.toExponential(3) + '); unity after ' + ((unityAt - burst.length) / sr).toFixed(3) + ' s');
    assert.ok(maxStep <= stepMax * 1.000001 + 1e-9, 'linear release step ' + maxStep + ' exceeds one-pole bound ' + stepMax);
    assert.ok(unityAt > 0, 'protection should have snapped back to exact unity');
    assertBounded(out, 'burst+quiet');
    const legacy = render(makeLegacy(p, sr), inp).left;
    const tail = Math.floor(sr * 0.5);
    assert.ok(peak(legacy.subarray(legacy.length - tail)) <= 1, 'legacy tail is in range');
    assertBitExact(out.subarray(out.length - tail), legacy.subarray(legacy.length - tail), 'last 0.5 s after recovery @' + sr);
  }
});

// ---------------- block size, automation/glide, reset ----------------

test('drive protection: block sizes 1, 7, 4096 equal 512 (stereo, over-range) and stay bounded', () => {
  for (const sr of RATES) {
    const l = sine(sr, 440, 0.3, 3), r = sine(sr, 330, 0.3, -0.2);
    const ref = render(make(MAX, sr), l, r, 512);
    assertBounded(ref.left, 'block 512 L'); assertBounded(ref.right, 'block 512 R');
    for (const bs of [1, 7, 4096]) {
      const got = render(make(MAX, sr), l, r, bs);
      assertBitExact(got.left, ref.left, sr + ' block ' + bs + ' L');
      assertBitExact(got.right, ref.right, sr + ' block ' + bs + ' R');
    }
  }
});

function automate(fx, l, r, blockSize, schedule) {
  const L = Float32Array.from(l), R = r ? Float32Array.from(r) : null;
  let b = 0;
  for (let pos = 0; pos < L.length; pos += blockSize, b++) {
    const s = schedule(b);
    for (const k of Object.keys(s)) fx.setParameter(k, s[k]);
    const n = Math.min(blockSize, L.length - pos);
    fx.process(L.subarray(pos, pos + n), R ? R.subarray(pos, pos + n) : null);
  }
  return { left: L, right: R };
}

test('drive protection: parameter automation (drive/level/tone sweeps) bounded; glide unchanged vs legacy when in range', () => {
  for (const sr of RATES) {
    const sweep = (b) => ({ driveDb: (b * 7) % 41, levelDb: -24 + ((b * 5) % 37), toneHz: 500 + ((b * 997) % 19500) });
    const l = sine(sr, 220, 1, 0.9), r = sine(sr, 147, 1, -0.6);
    for (const bs of [64, 256, 1000]) {
      const res = automate(make(DEFAULTS, sr), l, r, bs, sweep);
      assertBounded(res.left, sr + ' automated L bs=' + bs); assertBounded(res.right, sr + ' automated R bs=' + bs);
    }
    // In-range automation: drive jumps (exercise glide), level low enough that legacy stays <= 1.
    const glideSched = (b) => ({ driveDb: b % 20 < 10 ? 0 : 40, levelDb: -12, toneHz: 8000 });
    const ql = sine(sr, 220, 1, 0.3), qr = sine(sr, 330, 1, -0.2);
    const lg = automate(makeLegacy(DEFAULTS, sr), ql, qr, 256, glideSched);
    assert.ok(peak(lg.left) <= 1 && peak(lg.right) <= 1, 'legacy in range for glide case');
    const got = automate(make(DEFAULTS, sr), ql, qr, 256, glideSched);
    assertBitExact(got.left, lg.left, sr + ' glide L');
    assertBitExact(got.right, lg.right, sr + ' glide R');
  }
});

test('drive protection: determinism and reset() with over-range input', () => {
  for (const sr of RATES) {
    const inp = sine(sr, 440, 0.25, 4);
    const a = make(MAX, sr), b = make(MAX, sr);
    const oa = render(a, inp).left;
    render(a, noise(4096, 9).map((v) => v * 50));
    assert.ok(a.getOutputProtectionDb() > 0);
    a.reset();
    assert.equal(a.getOutputProtectionDb(), 0);
    assertBitExact(render(a, inp).left, oa, sr + ' after reset');
    assertBitExact(render(b, inp).left, oa, sr + ' fresh instance');
  }
});

test('drive protection: parameter contract unchanged', () => {
  const fx = drive.create(44100);
  assert.deepEqual(fx.parameters.map((p) => [p.name, p.min, p.max, p.default]), [
    ['driveDb', 0, 40, 12], ['toneHz', 500, 20000, 8000], ['levelDb', -24, 12, 0]]);
  assert.equal(fx.tailSamples, 4410);
  fx.process(Float32Array.of(0.5), null);
  const tail = new Float32Array(fx.tailSamples);
  fx.process(tail, null);
  assert.ok(tail.some(v => Math.abs(v) > 0.01), 'capture the end transient');
  const extra = new Float32Array(4096);
  fx.process(extra, null);
  assert.ok(extra.every(v => Math.abs(v) < 0.001), 'filter has settled');
});

// ---------------- native C++ parity (optional; skips without exe) ----------------

const EXE = path.join(__dirname, '..', 'native', 'build', 'Release', 'se-effects-standalone.exe');
const nativeOpt = { skip: !fs.existsSync(EXE) && 'native se-effects-standalone.exe not built' };

const NATIVE_CASES = [['max', MAX], ['dark-loud', DARK_LOUD], ['defaults', DEFAULTS], ['clean-loud', CLEAN_LOUD]];
for (const sr of RATES) {
  for (const stereo of [true, false]) {
    for (const [label, p] of NATIVE_CASES) {
      test('drive protection native parity @' + sr + ' ' + (stereo ? 'stereo' : 'mono') + ' ' + label, nativeOpt, () => {
        const frames = Math.round(sr * 0.5);
        const left = new Float32Array(frames), right = stereo ? new Float32Array(frames) : null;
        for (let i = 0; i < frames; i++) {
          // ramps from quiet to well over range, then quiet; opposite-polarity right; large finite spikes
          const env = i < frames * 0.6 ? 0.01 + 3 * i / frames : 0.02;
          left[i] = env * Math.sin(2 * Math.PI * 440 * i / sr) + 0.05 * Math.sin(2 * Math.PI * 3000 * i / sr);
          if (right) right[i] = -0.3 * env * Math.sin(2 * Math.PI * 440 * i / sr) + 0.1 * Math.sin(2 * Math.PI * 237 * i / sr);
        }
        left[Math.floor(frames * 0.3)] = 1e30;
        if (right) right[Math.floor(frames * 0.4)] = -3.4e38;
        const fx = make(p, sr);
        const tail = fx.tailSamples | 0;
        const expL = new Float32Array(frames + tail); expL.set(left);
        const expR = stereo ? new Float32Array(frames + tail) : null; if (stereo) expR.set(right);
        for (let i = 0; i < frames + tail; i += 4096) {
          const e = Math.min(frames + tail, i + 4096);
          fx.process(expL.subarray(i, e), expR ? expR.subarray(i, e) : null);
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'se-drive-protect-'));
        const input = path.join(dir, 'in.wav'), output = path.join(dir, 'out.wav');
        writeWav(input, sr, left, right);
        const args = Object.keys(p).map((k) => k + '=' + p[k]);
        const r = spawnSync(EXE, [input, output, 'drive', ...args, 'safety=off'], { encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        const got = readWav(output);
        const cmp = (g, w, lbl) => {
          assert.equal(g.length, w.length, lbl + ' length');
          let max = 0;
          for (let i = 0; i < g.length; i++) {
            assert.ok(Number.isFinite(g[i]), lbl + ' nonfinite');
            assert.ok(Math.abs(g[i]) <= 1, lbl + ' native sample ' + i + ' = ' + g[i] + ' > 1');
            max = Math.max(max, Math.abs(g[i] - w[i]));
          }
          console.log('MEASURE drive native parity @' + sr + ' ' + label + ' ' + lbl + ': max |native - js| ' + max);
          assert.ok(max < 2e-5, lbl + ' max |native - js| ' + max);
        };
        assertBounded(expL, 'js L');
        cmp(got.left, expL, 'L');
        if (stereo) { assertBounded(expR, 'js R'); cmp(got.right, expR, 'R'); }
      });
    }
  }
}
