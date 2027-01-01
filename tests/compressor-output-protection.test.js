'use strict';
// Compressor output protection (STUDIO-04), synthetic signals only.
// - Every output SAMPLE is finite and |y| <= 1 for finite Float32 input at any
//   supported parameter setting (mono and stereo). Sample peak only:
//   inter-sample / true peak is NOT asserted.
// - While the compressor-stage output stays within full scale, output is
//   bit-identical to the pre-fix (legacy) compressor.
// - Protection gain is stereo-linked (same gain on both channels).
// - getGainReductionDb() keeps compressor-stage-only semantics.
// - JS vs native C++ parity on over-range cases (skips if exe not built).
// Run: node --test tests/compressor-output-protection.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sine, noise, peak, render } = require('./helpers');
const { dbToLin, linToDb, EnvelopeFollower } = require('../src/core/dsp-util');
const compressor = require('../src/core/compressor');
const { writeWav, readWav } = require('../src/wav');

const SR = 44100;
const F32_MAX = 3.4028234663852886e38;
const LEVELS = [0.01, 0.1, 0.5, 1, 1.0001, Math.pow(10, 3.52 / 20), 2, 16, 1000, 1e6, 1e20, 3.4e38, F32_MAX];

// ---- legacy (pre-fix) reference, copied from the original compressor source ----
function legacyCreate(sr, p) {
  const follower = new EnvelopeFollower(sr, p.attackMs, p.releaseMs);
  const st = { gr: 0 };
  return {
    st,
    process(left, right) {
      const hasRight = right != null;
      const slope = 1 - 1 / p.ratio;
      for (let i = 0; i < left.length; i++) {
        const l = left[i], r = hasRight ? right[i] : 0;
        const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
        const envDb = linToDb(follower.process(al > ar ? al : ar));
        let gr = 0;
        if (envDb > p.thresholdDb) gr = (envDb - p.thresholdDb) * slope;
        st.gr = gr;
        const gain = dbToLin(p.makeupDb - gr);
        left[i] = l * gain;
        if (hasRight) right[i] = r * gain;
      }
    },
  };
}

const DEFAULTS = { thresholdDb: -18, ratio: 4, attackMs: 10, releaseMs: 120, makeupDb: 0 };
const AGGRESSIVE = { thresholdDb: 0, ratio: 1, attackMs: 100, releaseMs: 500, makeupDb: 24 };
const STUDIO04 = { thresholdDb: -18, ratio: 4, attackMs: 100, releaseMs: 120, makeupDb: 24 };

function make(p, sampleRate = SR) {
  const fx = compressor.create(sampleRate);
  for (const k of Object.keys(p)) fx.setParameter(k, p[k]);
  return fx;
}
function makeLegacy(p) { return legacyCreate(SR, { ...DEFAULTS, ...p }); }

function paramGrid() {
  const out = [];
  for (const thresholdDb of [-60, -18, 0])
    for (const ratio of [1, 4, 20])
      for (const attackMs of [0.1, 100])
        for (const makeupDb of [0, 12, 24])
          out.push({ thresholdDb, ratio, attackMs, releaseMs: attackMs === 0.1 ? 10 : 500, makeupDb });
  return out;
}

function signalBank(level, n = 2048) {
  const s440 = sine(SR, 440, n / SR, level);
  const s60 = sine(SR, 60, n / SR, level, 0.3);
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

// ---------------- STUDIO-04 reproduction ----------------

test('compressor protection: STUDIO-04 (+3.52 dBFS sine, makeup 24, attack 100 ms) legacy ~+27.5 dBFS, fixed <= 1', () => {
  const amp = Math.pow(10, 3.52 / 20);
  const inp = sine(SR, 440, 0.5, amp);
  const lg = makeLegacy(STUDIO04);
  const legacy = render(lg, inp).left;
  const fx = make(STUDIO04);
  const out = render(fx, inp).left;
  const pl = peak(legacy), pn = peak(out);
  console.log('MEASURE compressor STUDIO-04: sample peak legacy=' + pl.toFixed(4) + ' (' + (20 * Math.log10(pl)).toFixed(2) +
    ' dBFS) fixed=' + pn + ' (' + (20 * Math.log10(pn)).toFixed(4) + ' dBFS); protection now ' + fx.getOutputProtectionDb().toFixed(2) + ' dB');
  assert.ok(20 * Math.log10(pl) > 27, 'legacy reference should reproduce ~+27.5 dBFS (got ' + pl + ')');
  assert.ok(pn <= 1, 'fixed sample peak ' + pn + ' > 1');
  assertBounded(out, 'STUDIO-04');
  // meter keeps compressor-stage semantics: identical to legacy GR
  assert.equal(fx.getGainReductionDb(), lg.st.gr, 'GR meter must report compressor stage only');
  assert.ok(fx.getOutputProtectionDb() > 0, 'protection meter should show attenuation');
});

// ---------------- bound: mono + stereo, extreme finite, full param grid ----------------

test('compressor protection: mono output samples finite and |y| <= 1 across param grid and levels up to FLT_MAX', () => {
  for (const p of paramGrid()) {
    for (const level of LEVELS) {
      const bank = signalBank(level, 1024);
      for (const name of Object.keys(bank)) {
        assertBounded(render(make(p), bank[name]).left, JSON.stringify(p) + ' level=' + level + ' ' + name);
      }
    }
  }
});

test('compressor protection: stereo output bounded (loud/quiet, opposite signs, extreme on one side)', () => {
  for (const p of [DEFAULTS, AGGRESSIVE, STUDIO04, { thresholdDb: -60, ratio: 20, attackMs: 0.1, releaseMs: 10, makeupDb: 24 }]) {
    for (const level of LEVELS) {
      const bank = signalBank(level, 2048);
      const pairs = [[bank.s440, bank.dcNeg], [bank.nz, bank.square], [bank.impulses, sine(SR, 237, 2048 / SR, 0.2)], [sine(SR, 100, 2048 / SR, 0.05), bank.s60]];
      for (const [l, r] of pairs) {
        const res = render(make(p), l, r);
        assertBounded(res.left, 'stereo L ' + JSON.stringify(p) + ' level=' + level);
        assertBounded(res.right, 'stereo R ' + JSON.stringify(p) + ' level=' + level);
      }
    }
  }
});

test('compressor protection: odd block sizes (1, 7, 4096) do not change output and stay bounded', () => {
  const inp = sine(SR, 440, 0.3, 3);
  const ref = render(make(STUDIO04), inp, null, 512).left;
  assertBounded(ref, 'block 512');
  for (const bs of [1, 7, 4096]) assertBitExact(render(make(STUDIO04), inp, null, bs).left, ref, 'block ' + bs);
});

// ---------------- stereo link ----------------

test('compressor protection: one shared gain on both channels while protecting (no image shift)', () => {
  const n = SR / 2;
  const l = sine(SR, 440, n / SR, 1.5), r = sine(SR, 440, n / SR, 0.3, 0.7);
  const res = render(make(STUDIO04), l, r);
  let checked = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(l[i]) < 0.05 || Math.abs(r[i]) < 0.05) continue;
    if (Math.abs(res.left[i]) >= 1) continue; // ceiling sample (rounding guard may be active)
    const gl = res.left[i] / l[i], gr = res.right[i] / r[i];
    if (Math.abs(gl - gr) > 1e-6 * Math.max(gl, gr)) assert.fail('gain mismatch at ' + i + ': L ' + gl + ' R ' + gr);
    checked++;
  }
  assert.ok(checked > n / 4, 'enough samples checked (' + checked + ')');
});

// ---------------- ordinary behavior preserved ----------------

test('compressor protection: bit-identical to legacy whenever legacy output stays within full scale (mono + stereo)', () => {
  const cases = [
    [DEFAULTS, 0.5], [DEFAULTS, 1], [{ makeupDb: 6 }, 0.25], [{ makeupDb: 12, thresholdDb: -30, ratio: 8 }, 0.5],
    [{ attackMs: 0.1, releaseMs: 10 }, 0.9], [{ thresholdDb: -60, ratio: 20, makeupDb: 24 }, 0.3],
  ];
  let ran = 0;
  for (const [pp, level] of cases) {
    const p = { ...DEFAULTS, ...pp };
    const bank = signalBank(level, 4096);
    for (const name of Object.keys(bank)) {
      const legacy = render(makeLegacy(p), bank[name]).left;
      if (peak(legacy) > 1) continue; // only the in-range regime is required to be identical
      assertBitExact(render(make(p), bank[name]).left, legacy, 'mono ' + name + ' ' + JSON.stringify(pp) + ' level=' + level);
      ran++;
    }
    const l = bank.s440, r = sine(SR, 660, 4096 / SR, level * 0.5);
    const lg = render(makeLegacy(p), l, r);
    if (peak(lg.left) <= 1 && peak(lg.right) <= 1) {
      const res = render(make(p), l, r);
      assertBitExact(res.left, lg.left, 'stereo L ' + JSON.stringify(pp));
      assertBitExact(res.right, lg.right, 'stereo R ' + JSON.stringify(pp));
      ran++;
    }
  }
  assert.ok(ran >= 20, 'enough in-range cases compared (' + ran + ')');
});

test('compressor protection: ordinary -6 dBFS tone at defaults has protection idle and GR unchanged', () => {
  const inp = sine(SR, 1000, 2, dbToLin(-6));
  const fx = make(DEFAULTS), lg = makeLegacy(DEFAULTS);
  assertBitExact(render(fx, inp).left, render(lg, inp).left, '-6 dBFS defaults');
  assert.equal(fx.getOutputProtectionDb(), 0);
  assert.equal(fx.getGainReductionDb(), lg.st.gr);
  assert.ok(fx.getGainReductionDb() > 2);
});

test('compressor protection: after an over-range burst, protection releases and output returns bit-identical to legacy', () => {
  const burst = sine(SR, 440, 0.25, 1e6);
  const quiet = sine(SR, 440, 4, 0.05);
  const inp = new Float32Array(burst.length + quiet.length);
  inp.set(burst, 0); inp.set(quiet, burst.length);
  const fx = make(STUDIO04);
  const out = Float32Array.from(inp);
  fx.process(out.subarray(0, burst.length), null);
  const protDb = fx.getOutputProtectionDb();
  assert.ok(protDb > 0, 'protection engaged during burst');
  // quiet section one sample at a time, sampling the protection gain each step
  const stepMax = 1 - Math.exp(-1 / (SR * 0.150)); // one-pole linear release coefficient
  let prev = dbToLin(-protDb), maxStep = 0, unityAt = -1;
  for (let i = burst.length; i < out.length; i++) {
    fx.process(out.subarray(i, i + 1), null);
    const g = dbToLin(-fx.getOutputProtectionDb());
    if (g < prev * (1 - 1e-9)) assert.fail('protection gain decreased during quiet release at ' + i);
    maxStep = Math.max(maxStep, g - prev);
    if (unityAt < 0 && fx.getOutputProtectionDb() === 0) unityAt = i;
    prev = g;
  }
  console.log('MEASURE compressor protection release: depth at burst end ' + protDb.toFixed(2) + ' dB; max linear step ' +
    maxStep.toExponential(3) + ' (coef ' + stepMax.toExponential(3) + '); unity after ' +
    ((unityAt - burst.length) / SR).toFixed(3) + ' s');
  assert.ok(maxStep <= stepMax * 1.000001 + 1e-9, 'linear release step ' + maxStep + ' exceeds one-pole bound ' + stepMax);
  assert.ok(unityAt > 0, 'protection should have snapped back to exact unity');
  assertBounded(out, 'burst+quiet');
  const legacy = render(makeLegacy(STUDIO04), inp).left;
  const tail = Math.floor(SR * 0.5);
  assertBitExact(out.subarray(out.length - tail), legacy.subarray(legacy.length - tail), 'last 0.5 s after recovery');
});

test('compressor protection: determinism and reset() with over-range input', () => {
  const inp = sine(SR, 440, 0.25, 4);
  const a = make(AGGRESSIVE), b = make(AGGRESSIVE);
  const oa = render(a, inp).left;
  render(a, noise(4096, 9).map((v) => v * 50));
  a.reset();
  assert.equal(a.getOutputProtectionDb(), 0);
  assertBitExact(render(a, inp).left, oa, 'after reset');
  assertBitExact(render(b, inp).left, oa, 'fresh instance');
});

test('compressor protection: parameter contract unchanged', () => {
  const fx = compressor.create(SR);
  assert.deepEqual(fx.parameters.map((p) => [p.name, p.min, p.max, p.default]), [
    ['thresholdDb', -60, 0, -18], ['ratio', 1, 20, 4], ['attackMs', 0.1, 100, 10],
    ['releaseMs', 10, 500, 120], ['makeupDb', 0, 24, 0]]);
  assert.equal(fx.tailSamples, Math.ceil(0.12 * SR));
});

// ---------------- native C++ parity (optional; skips without exe) ----------------

const EXE = path.join(__dirname, '..', 'native', 'build', 'Release', 'se-effects-standalone.exe');
const nativeOpt = { skip: !fs.existsSync(EXE) && 'native se-effects-standalone.exe not built' };

const NATIVE_CASES = [
  ['STUDIO-04', STUDIO04],
  ['aggressive', AGGRESSIVE],
  ['defaults', DEFAULTS],
];
for (const stereo of [true, false]) {
  for (const [label, p] of NATIVE_CASES) {
    test('compressor protection native parity ' + (stereo ? 'stereo' : 'mono') + ' ' + label, nativeOpt, () => {
      const sr = stereo ? 44100 : 48000, frames = Math.round(sr * 0.5);
      const left = new Float32Array(frames), right = stereo ? new Float32Array(frames) : null;
      for (let i = 0; i < frames; i++) {
        // ramps from in-range to ~+8 dBFS, then quiet; plus large finite spikes
        const env = i < frames * 0.6 ? 0.05 + 4 * i / frames : 0.02;
        left[i] = env * Math.sin(2 * Math.PI * 440 * i / sr) + 0.1 * Math.sin(2 * Math.PI * 3000 * i / sr);
        if (right) right[i] = -0.5 * env + 0.3 * Math.sin(2 * Math.PI * 237 * i / sr);
      }
      left[Math.floor(frames * 0.3)] = 1e30;
      if (right) right[Math.floor(frames * 0.4)] = -3.4e38;
      const fx = make(p, sr);
      const tail = fx.tailSamples | 0;
      const expL = new Float32Array(frames + tail); expL.set(left);
      const expR = stereo ? new Float32Array(frames + tail) : null; if (stereo) expR.set(right);
      for (const [s, e] of [[0, frames], [frames, frames + tail]]) {
        for (let i = s; i < e; i += 4096) {
          fx.process(expL.subarray(i, Math.min(e, i + 4096)), expR ? expR.subarray(i, Math.min(e, i + 4096)) : null);
        }
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'se-comp-protect-'));
      const input = path.join(dir, 'in.wav'), output = path.join(dir, 'out.wav');
      writeWav(input, sr, left, right);
      const args = Object.keys(p).map((k) => k + '=' + p[k]);
      const r = spawnSync(EXE, [input, output, 'compressor', ...args, 'safety=off'], { encoding: 'utf8' });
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
        console.log('MEASURE compressor native parity ' + label + ' ' + lbl + ': max |native - js| ' + max);
        assert.ok(max < 2e-5, lbl + ' max |native - js| ' + max);
      };
      assertBounded(expL, 'js L');
      cmp(got.left, expL, 'L');
      if (stereo) { assertBounded(expR, 'js R'); cmp(got.right, expR, 'R'); }
    });
  }
}
