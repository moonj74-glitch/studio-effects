'use strict';
// Bass enhancer — one-knob low-frequency enhancer.
// A steep lowpass split (concentrated below ~150 Hz) drives a low-band boost
// plus a divide-by-two sub-octave generator; the added bass energy is mixed
// back through a headroom-limited SoftClip stage, so high frequencies pass
// essentially untouched and the output stays within [-1, 1].
// amount = 0 is bit-exact unity.
const { clamp, Biquad, OnePoleHighpass, EnvelopeFollower, SoftClip } = require('./dsp-util');

const SPLIT_HZ = 150;     // bass region corner
const SUB_LP_HZ = 100;    // sub-oscillator smoothing
const SUB_HP_HZ = 20;     // DC block on the sub path
const LOW_BOOST = 3;      // extra low-band gain at amount = 1 (x3 ~ +9.5 dB)
const SUB_GAIN = 0.7;     // sub-octave mix level at amount = 1

module.exports = {
  id: 'bass-enhancer',
  displayName: 'Bass Enhancer',
  family: 'one-knob',

  create(sampleRate, options = {}) {
    const sr = sampleRate;

    function makeChannel() {
      const lp1 = new Biquad().lowpass(sr, SPLIT_HZ, Math.SQRT1_2);
      const lp2 = new Biquad().lowpass(sr, SPLIT_HZ, Math.SQRT1_2); // 4th-order split
      const subLp = new Biquad().lowpass(sr, SUB_LP_HZ, Math.SQRT1_2);
      const subHp = new OnePoleHighpass(sr, SUB_HP_HZ);
      const env = new EnvelopeFollower(sr, 20, 250);
      const outSc = new SoftClip(1);
      const peakDecay = Math.exp(-1 / (sr * 0.03)); // 30 ms peak-hold release
      let peakEnv = 0;    // instant-attack peak hold of |x| (>= |x| always)
      let subFlip = 1;    // sub-octave square state
      let divToggle = 1;  // divide-by-two marker
      let prevSign = 1;   // previous low-band sign
      return {
        process(x, a) {
          const low = lp2.process(lp1.process(x));
          // Sub-octave generator: toggle on every second zero crossing of the
          // low band -> square wave at half the input frequency.
          const sign = low >= 0 ? 1 : -1;
          if (sign !== prevSign) {
            prevSign = sign;
            divToggle = -divToggle;
            if (divToggle > 0) subFlip = -subFlip;
          }
          const e = env.process(low);
          const sub = subHp.process(subLp.process(subFlip * e)) * SUB_GAIN;
          const bassWet = low * LOW_BOOST + sub; // added bass energy (dry lows already in x)
          // Headroom-limited add. peakEnv >= |x| at all times (instant attack),
          // so hr = 1 - peakEnv <= 1 - |x| and |add| <= hr keeps |out| <= 1.
          // The peak hold also keeps hr free of audio-rate ripple, so the
          // limiter does not intermodulate with high-frequency content.
          const ax = Math.abs(x);
          peakEnv = Math.max(ax, peakEnv * peakDecay); // instant attack, 30 ms release
          const hr = 1 - peakEnv;
          let add = 0;
          if (hr > 1e-9) {
            add = hr * outSc.process((a * bassWet) / hr);
          }
          return x + add; // a = 0 -> exactly x
        },
        reset() {
          lp1.reset(); lp2.reset(); subLp.reset(); subHp.reset(); env.reset();
          peakEnv = 0;
          subFlip = 1; divToggle = 1; prevSign = 1;
        }
      };
    }

    const channels = [makeChannel(), makeChannel()];
    let stereo = false;
    let amount = 0.5;

    return {
      parameters: [{ name: 'amount', min: 0, max: 1, default: 0.5 }],
      setParameter(name, value) {
        if (name !== 'amount') throw new Error('unknown parameter: ' + name);
        const v = Number(value);
        amount = Number.isFinite(v) ? clamp(v, 0, 1) : 0;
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
      // Ten 250 ms release constants for the sub-octave envelope.
      get tailSamples() { return amount === 0 ? 0 : Math.ceil(sr * 2.5); }
    };
  }
};
