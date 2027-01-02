'use strict';
// Harmonic maximizer — one-knob harmonic exciter.
// A band split (lowpass / complementary high band) feeds a SoftClip
// waveshaper on the high band; the shaped signal is highpass-filtered to
// isolate the generated harmonics, then added back to the dry signal through
// a headroom-limited SoftClip stage, so the dry fundamental is preserved and
// the output stays within [-1, 1]. amount = 0 is bit-exact unity (filters keep
// running so their state is identical to the active path).
//
// Over-range protection (amount > 0 only): the dry term passes through a
// sample-wise knee. |x| <= DRY_KNEE is untouched (bit-identical to the
// unprotected design); above it the magnitude is mapped by
//   d = 1 - W / (1 + (|x| - DRY_KNEE) / W),  W = 1 - DRY_KNEE
// which is continuous with slope 1 at the knee (C1), monotonic, and < 1 for
// every finite x. The headroom-limited add then keeps |out| <= 1 for ANY
// finite input. This bounds SAMPLE peak only; inter-sample (true) peak is
// not bounded by this stage.
const { clamp, Biquad, SoftClip } = require('./dsp-util');

const SPLIT_HZ = 300;      // band split; fundamental region stays dry
const HARM_HP_HZ = 900;    // isolate generated harmonics above the fundamental
const MAX_DRIVE = 8;       // shaper drive at amount = 1
const HARM_GAIN = 0.9;     // harmonic mix level at amount = 1
const DRY_KNEE = 0.95;     // dry protection knee start (~ -0.45 dBFS)
const DRY_KNEE_W = 1 - DRY_KNEE;

// Bounded dry term: identity for |x| <= DRY_KNEE, smooth C1 approach to +/-1 above.
function protectDry(x) {
  const ax = Math.abs(x);
  if (!(ax > DRY_KNEE)) return x;
  const d = 1 - DRY_KNEE_W / (1 + (ax - DRY_KNEE) / DRY_KNEE_W);
  return x < 0 ? -d : d;
}

module.exports = {
  id: 'harmonic-maximizer',
  displayName: 'Harmonic Maximizer',
  family: 'one-knob',

  create(sampleRate, options = {}) {
    const sr = sampleRate;

    function makeChannel() {
      const lp = new Biquad().lowpass(sr, SPLIT_HZ, Math.SQRT1_2);
      const hp1 = new Biquad().highpass(sr, HARM_HP_HZ, Math.SQRT1_2);
      const hp2 = new Biquad().highpass(sr, HARM_HP_HZ, Math.SQRT1_2);
      const shaper = new SoftClip(1);
      const outSc = new SoftClip(1);
      return {
        setAmount(a) { shaper.drive = 1 + a * (MAX_DRIVE - 1); },
        process(x, a) {
          const low = lp.process(x);
          const high = x - low;
          const shaped = shaper.process(high);
          const harm = hp2.process(hp1.process(shaped));
          if (a === 0) return x; // bit-exact bypass; filter state already advanced
          // Bounded dry term, then headroom-limited add: |add| <= 1 - |d|
          // keeps |out| <= 1 for every finite x.
          const d = protectDry(x);
          const hr = 1 - Math.abs(d);
          let add = 0;
          if (hr > 1e-9) {
            add = hr * outSc.process((a * HARM_GAIN * harm) / hr);
          }
          return d + add;
        },
        reset() { lp.reset(); hp1.reset(); hp2.reset(); }
      };
    }

    const channels = [makeChannel(), makeChannel()];
    let stereo = false;
    let amount = 0.5;
    channels.forEach((ch) => ch.setAmount(amount));

    return {
      parameters: [{ name: 'amount', min: 0, max: 1, default: 0.5 }],
      setParameter(name, value) {
        if (name !== 'amount') throw new Error('unknown parameter: ' + name);
        const v = Number(value);
        amount = Number.isFinite(v) ? clamp(v, 0, 1) : 0;
        channels.forEach((ch) => ch.setAmount(amount));
      },
      getParameter(name) {
        if (name !== 'amount') throw new Error('unknown parameter: ' + name);
        return amount;
      },
      process(left, right) {
        const a = amount;
        const n = left.length;
        const chL = channels[0];
        if (stereo && !right) channels[1].reset();   // or it would sound when the right side is back
        stereo = !!right;
        if (right == null) {
          for (let i = 0; i < n; i++) left[i] = chL.process(left[i], a);
        } else {
          const chR = channels[1];
          for (let i = 0; i < n; i++) {
            left[i] = chL.process(left[i], a);
            right[i] = chR.process(right[i], a);
          }
        }
      },
      reset() { channels.forEach((ch) => ch.reset()); },
      get tailSamples() { return amount === 0 ? 0 : Math.max(512, Math.ceil(sr * 0.01)); }
    };
  }
};
