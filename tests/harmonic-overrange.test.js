'use strict';
// Harmonic maximizer over-range protection (synthetic only).
// - amount = 0: bit-exact bypass (Object.is per sample, incl. -0 and over-range).
// - amount > 0: every output SAMPLE is finite and |y| <= 1 for any finite input.
//   (Sample peak only. Inter-sample / true peak is NOT asserted.)
// - |x| <= 0.95 with amount > 0: bit-identical to the pre-fix (legacy) design.
// - JS vs native C++ parity on over-range input (skips if exe not built).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sine, noise, peak, render, goertzelMagnitude } = require('./helpers');
const { Biquad, SoftClip } = require('../src/core/dsp-util');
const harmonic = require('../src/core/harmonic-maximizer');
const { writeWav, readWav } = require('../src/wav');

const SR = 44100;
const KNEE = 0.95;
const AMOUNTS_POS = [1e-6, 0.001, 0.01, 0.25, 0.37, 0.5, 0.75, 1];
const LEVELS = [0.5, 0.9, 0.95, 0.96, 1.0, 1.0001, 1.25, Math.pow(10, 3.52 / 20), 1.5, 2, 4, 16, 1000, 1e6, 3.4e38];

// ---- legacy (pre-fix) reference, copied from the original source for comparison ----
function legacyChannel(sr) {
  const lp = new Biquad().lowpass(sr, 300, Math.SQRT1_2);
  const hp1 = new Biquad().highpass(sr, 900, Math.SQRT1_2);
  const hp2 = new Biquad().highpass(sr, 900, Math.SQRT1_2);
  const shaper = new SoftClip(1);
  const outSc = new SoftClip(1);
  return {
    setAmount(a) { shaper.drive = 1 + a * 7; },
    process(x, a) {
      const low = lp.process(x);
      const high = x - low;
      const harm = hp2.process(hp1.process(shaper.process(high)));
      const hr = 1 - Math.abs(x);
      let add = 0;
      if (hr > 1e-9) add = hr * outSc.process((a * 0.9 * harm) / hr);
      return x + add;
    }
  };
}
// Runs legacy over a sequence of [amount, Float32Array] segments, float32 storage.
function legacyRender(segments) {
  const ch = legacyChannel(SR);
  const outs = [];
  for (const [a, sig] of segments) {
    ch.setAmount(a);
    const o = new Float32Array(sig.length);
    for (let i = 0; i < sig.length; i++) o[i] = ch.process(sig[i], a);
    outs.push(o);
  }
  return outs;
}

function expectedDry(x) {
  const ax = Math.abs(x);
  if (ax <= KNEE) return x;
  const w = 1 - KNEE;
  const d = 1 - w / (1 + (ax - KNEE) / w);
  return x < 0 ? -d : d;
}

// ---- synthetic signal bank ----
function signalBank(level) {
  const n = 8192;
  const s440 = sine(SR, 440, n / SR, level);
  const s3k = sine(SR, 3000, n / SR, level, 0.4);
  const nz = noise(n, 4242); for (let i = 0; i < n; i++) nz[i] *= level;
  const dcPos = new Float32Array(n).fill(level);
  const dcNeg = new Float32Array(n).fill(-level);
  const square = new Float32Array(n);
  for (let i = 0; i < n; i++) square[i] = (Math.floor(i / 50) % 2 ? -1 : 1) * level;
  const impulses = new Float32Array(n);
  for (let i = 0; i < n; i += 997) impulses[i] = (i % 2 ? -1 : 1) * level;
  return { s440, s3k, nz, dcPos, dcNeg, square, impulses };
}

function assertBounded(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!Number.isFinite(v) || Math.abs(v) > 1) {
      assert.fail(label + ': sample ' + i + ' = ' + v + ' (must be finite, |y| <= 1)');
    }
  }
}
function assertBitExact(got, want, label) {
  assert.equal(got.length, want.length, label + ': length');
  for (let i = 0; i < got.length; i++) {
    if (!Object.is(got[i], want[i])) assert.fail(label + ': index ' + i + ': ' + got[i] + ' vs ' + want[i]);
  }
}

// ---------------- amount = 0 bypass ----------------

test('harmonic over-range: amount=0 is bit-exact bypass, mono + stereo, all levels and signs (incl. -0)', () => {
  for (const level of LEVELS) {
    const bank = signalBank(level);
    const names = Object.keys(bank);
    for (const name of names) {
      const fx = harmonic.create(SR); fx.setParameter('amount', 0);
      const inp = Float32Array.from(bank[name]);
      inp[0] = -0; inp[1] = 0;
      assertBitExact(render(fx, inp).left, inp, 'mono ' + name + ' level ' + level);
    }
    const fx = harmonic.create(SR); fx.setParameter('amount', 0);
    const l = Float32Array.from(bank.s440), r = Float32Array.from(bank.dcNeg);
    r[5] = -0;
    const res = render(fx, l, r);
    assertBitExact(res.left, l, 'stereo L level ' + level);
    assertBitExact(res.right, r, 'stereo R level ' + level);
  }
});

test('harmonic over-range: amount=0 keeps filter state identical to legacy (bypass -> active switch)', () => {
  // In-range content so legacy and new must agree exactly after the switch.
  const n = 4096;
  const seg1 = Float32Array.from(sine(SR, 440, n / SR, 0.6));
  const seg2 = Float32Array.from(sine(SR, 1300, n / SR, 0.5, 0.2));
  const fx = harmonic.create(SR);
  fx.setParameter('amount', 0);
  const o1 = render(fx, seg1).left;
  fx.setParameter('amount', 0.7);
  const o2 = render(fx, seg2).left;
  const [l1, l2] = legacyRender([[0, seg1], [0.7, seg2]]);
  // legacy amount=0 differs from x only for -0 (none here), so segment 1 equal too
  assertBitExact(o1, l1, 'bypass segment');
  assertBitExact(o2, l2, 'active segment after bypass');
});

// ---------------- positive amounts: finite sample bound ----------------

test('harmonic over-range: amount>0 output samples are finite and |y| <= 1 (mono, all levels/signals)', () => {
  for (const a of AMOUNTS_POS) {
    for (const level of LEVELS) {
      const bank = signalBank(level);
      for (const name of Object.keys(bank)) {
        const fx = harmonic.create(SR); fx.setParameter('amount', a);
        assertBounded(render(fx, bank[name]).left, 'a=' + a + ' level=' + level + ' ' + name);
      }
    }
  }
});

test('harmonic over-range: stereo with opposite-sign channels bounded, channels independent', () => {
  for (const a of [0.01, 0.5, 1]) {
    for (const level of [1.0, 1.5, 4, 3.4e38]) {
      const bank = signalBank(level);
      const fx = harmonic.create(SR); fx.setParameter('amount', a);
      const res = render(fx, bank.s440, bank.dcNeg);
      assertBounded(res.left, 'stereo L a=' + a + ' level=' + level);
      assertBounded(res.right, 'stereo R a=' + a + ' level=' + level);
      // channel independence: L equals a mono run of the same signal
      const mono = harmonic.create(SR); mono.setParameter('amount', a);
      assertBitExact(res.left, render(mono, bank.s440).left, 'stereo L vs mono');
    }
  }
});

test('harmonic over-range: sign preserved above knee and exact odd symmetry', () => {
  for (const a of [0.001, 0.5, 1]) {
    for (const level of [0.96, 1.0, 1.5, 16]) {
      const bank = signalBank(level);
      for (const name of ['s440', 'nz', 'square', 'dcPos']) {
        const inp = bank[name];
        const neg = Float32Array.from(inp, (v) => -v);
        const fxP = harmonic.create(SR); fxP.setParameter('amount', a);
        const fxN = harmonic.create(SR); fxN.setParameter('amount', a);
        const yp = render(fxP, inp).left, yn = render(fxN, neg).left;
        for (let i = 0; i < inp.length; i++) {
          if (yp[i] !== -yn[i]) assert.fail('odd symmetry ' + name + ' a=' + a + ' level=' + level + ' i=' + i);
          if (Math.abs(inp[i]) > KNEE && Math.sign(yp[i]) !== Math.sign(inp[i])) {
            assert.fail('sign flip ' + name + ' a=' + a + ' level=' + level + ' i=' + i + ': ' + inp[i] + ' -> ' + yp[i]);
          }
        }
      }
    }
  }
});

test('harmonic over-range: STUDIO-04 case (+3.52 dBFS sine) legacy exceeds 1, fixed output <= 1', () => {
  const amp = Math.pow(10, 3.52 / 20);
  const inp = sine(SR, 440, 0.5, amp);
  const [legacy] = legacyRender([[0.5, inp]]);
  const fx = harmonic.create(SR); // default amount 0.5
  const out = render(fx, inp).left;
  const pl = peak(legacy), pn = peak(out);
  console.log('MEASURE harmonic over-range: +3.52 dBFS sine sample peak legacy=' + pl + ' fixed=' + pn);
  assert.ok(pl > 1.4, 'legacy reference should reproduce the over-range defect (got ' + pl + ')');
  assert.ok(pn <= 1, 'fixed sample peak ' + pn + ' > 1');
});

// ---------------- ordinary behavior ----------------

test('harmonic over-range: |x| <= 0.95 is bit-identical to legacy for amount>0 (normal response preserved)', () => {
  for (const a of [0.001, 0.25, 0.5, 1]) {
    for (const level of [0.1, 0.5, 0.9, 0.95]) {
      const bank = signalBank(level);
      for (const name of ['s440', 's3k', 'nz', 'square', 'impulses']) {
        const inp = bank[name];
        const fx = harmonic.create(SR); fx.setParameter('amount', a);
        const [legacy] = legacyRender([[a, inp]]);
        assertBitExact(render(fx, inp).left, legacy, name + ' a=' + a + ' level=' + level);
      }
    }
  }
});

test('harmonic over-range: DC steady state follows the knee curve (values near boundary)', () => {
  for (const level of [0.5, 0.95, 0.97, 1.0, 1.25, 1.5, 4, 1000]) {
    for (const sgn of [1, -1]) {
      const fx = harmonic.create(SR); fx.setParameter('amount', 1);
      const inp = new Float32Array(SR).fill(sgn * level); // 1 s; highpassed harmonics decay to ~0
      const out = render(fx, inp).left;
      const want = expectedDry(Math.fround(sgn * level));
      const got = out[out.length - 1];
      assert.ok(Math.abs(got - want) < 1e-6, 'DC ' + sgn * level + ': got ' + got + ' want ' + want);
    }
  }
  // spot values: 0 dBFS DC -> 0.975, +3.52 dBFS-ish 1.5 -> ~0.99583
  assert.ok(Math.abs(expectedDry(1) - 0.975) < 1e-12);
  assert.ok(Math.abs(expectedDry(1.5) - (1 - 0.05 / 12)) < 1e-12);
});

test('harmonic over-range: slow ramp 0 -> 4 gives continuous output (no abrupt step at knee or at 1.0)', () => {
  const n = SR;
  const inp = new Float32Array(n);
  for (let i = 0; i < n; i++) inp[i] = 4 * i / (n - 1);
  for (const a of [0.01, 0.5, 1]) {
    const fx = harmonic.create(SR); fx.setParameter('amount', a);
    const out = render(fx, inp).left;
    assertBounded(out, 'ramp a=' + a);
    // Measure from input 0.5 upward (start-up filter transient long settled; the
    // knee at 0.95 and the 1.0 boundary are both inside this window).
    let maxStep = 0;
    for (let i = 1; i < n; i++) {
      if (inp[i - 1] < 0.5) continue;
      maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
    }
    const dx = 4 / (n - 1);
    console.log('MEASURE harmonic ramp a=' + a + ': max |dy| ' + maxStep.toExponential(3) + ' vs dx ' + dx.toExponential(3));
    assert.ok(maxStep < 2 * dx, 'ramp step ' + maxStep + ' exceeds 2*dx ' + 2 * dx);
  }
});

test('harmonic over-range: 0 dBFS 440 Hz sine fundamental within 0.2 dB of legacy, 3f still generated', () => {
  const inp = sine(SR, 440, 1.0, 1.0);
  const fx = harmonic.create(SR); fx.setParameter('amount', 1);
  const out = render(fx, inp).left.subarray(SR / 2);
  const [legacyFull] = legacyRender([[1, inp]]);
  const legacy = legacyFull.subarray(SR / 2);
  const dry = inp.subarray(SR / 2);
  const fNew = goertzelMagnitude(out, SR, 440), fOld = goertzelMagnitude(legacy, SR, 440);
  const h3New = goertzelMagnitude(out, SR, 1320), h3Dry = goertzelMagnitude(dry, SR, 1320);
  const dDb = 20 * Math.log10(fNew / fOld);
  console.log('MEASURE harmonic 0 dBFS: fundamental vs legacy ' + dDb.toFixed(4) + ' dB; 3f ' +
    h3Dry.toExponential(2) + ' -> ' + h3New.toExponential(2) + '; sample peak ' + peak(out));
  assert.ok(Math.abs(dDb) < 0.2, 'fundamental moved ' + dDb + ' dB vs legacy');
  assert.ok(h3New > Math.max(h3Dry * 5, 1e-3), '3f not generated');
  assert.ok(peak(out) <= 1);
});

test('harmonic over-range: determinism and reset with over-range input', () => {
  const inp = sine(SR, 440, 0.25, 2);
  const a = harmonic.create(SR), b = harmonic.create(SR);
  a.setParameter('amount', 0.8); b.setParameter('amount', 0.8);
  const oa = render(a, inp).left;
  render(a, noise(4096, 9).map((v) => v * 50));
  a.reset();
  assertBitExact(render(a, inp).left, oa, 'after reset');
  assertBitExact(render(b, inp).left, oa, 'fresh instance');
});

// ---------------- native C++ parity (optional; skips without exe) ----------------

const EXE = path.join(__dirname, '..', 'native', 'build', 'Release', 'se-effects-standalone.exe');
const nativeOpt = { skip: !fs.existsSync(EXE) && 'native se-effects-standalone.exe not built' };

for (const stereo of [true, false]) {
  for (const a of [0, 0.37, 1]) {
    test('harmonic over-range native parity ' + (stereo ? 'stereo' : 'mono') + ' amount=' + a, nativeOpt, () => {
      const sr = stereo ? 44100 : 48000, frames = Math.round(sr * 0.25);
      const left = new Float32Array(frames), right = stereo ? new Float32Array(frames) : null;
      for (let i = 0; i < frames; i++) {
        // ramps from in-range to +6 dBFS-ish over-range, plus a 3 kHz component
        const env = 0.3 + 1.7 * i / frames;
        left[i] = env * Math.sin(2 * Math.PI * 440 * i / sr) + 0.2 * Math.sin(2 * Math.PI * 3000 * i / sr);
        if (right) right[i] = -1.5 + 0.4 * Math.sin(2 * Math.PI * 237 * i / sr);
      }
      left[3] = -0;
      const fx = harmonic.create(sr); fx.setParameter('amount', a);
      const tail = fx.tailSamples | 0;
      const expL = new Float32Array(frames + tail); expL.set(left);
      const expR = stereo ? new Float32Array(frames + tail) : null; if (stereo) expR.set(right);
      for (const [s, e] of [[0, frames], [frames, frames + tail]]) {
        for (let i = s; i < e; i += 4096) {
          fx.process(expL.subarray(i, Math.min(e, i + 4096)), expR ? expR.subarray(i, Math.min(e, i + 4096)) : null);
        }
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'se-harm-overrange-'));
      const input = path.join(dir, 'in.wav'), output = path.join(dir, 'out.wav');
      writeWav(input, sr, left, right);
      const r = spawnSync(EXE, [input, output, 'harmonic-maximizer', 'amount=' + a, 'safety=off'], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const got = readWav(output);
      const cmp = (g, w, label) => {
        assert.equal(g.length, w.length, label + ' length');
        let max = 0;
        for (let i = 0; i < g.length; i++) {
          assert.ok(Number.isFinite(g[i]), label + ' nonfinite');
          if (a > 0) assert.ok(Math.abs(g[i]) <= 1, label + ' native sample ' + i + ' = ' + g[i] + ' > 1');
          max = Math.max(max, Math.abs(g[i] - w[i]));
        }
        if (a === 0) assertBitExact(g, w, label + ' bypass');
        assert.ok(max < 2e-5, label + ' max |native - js| ' + max);
      };
      cmp(got.left, expL, 'L');
      if (stereo) cmp(got.right, expR, 'R');
    });
  }
}
