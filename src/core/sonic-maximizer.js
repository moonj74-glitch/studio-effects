'use strict';
// Sonic maximizer — BBE Sonic Sweet style, original implementation.
// One knob ('amount', 0..1): a complementary band split feeds a
// delay-matched phase-alignment network on the high band plus a
// high-frequency definition shelf; a SoftClip protects the output.
// amount = 0 is bit-exact unity (dry signal passes untouched).
const { clamp, Biquad, DelayLine, SoftClip } = require('./dsp-util');

const SPLIT_HZ = 1000;          // low/high split for the alignment network
const SPLIT_Q = Math.SQRT1_2;   // Butterworth
const SHELF_HZ = 3000;          // definition shelf corner
const MAX_SHELF_DB = 12;        // shelf boost at amount = 1

module.exports = {
  id: 'sonic-maximizer',
  displayName: 'Sonic Maximizer',
  family: 'one-knob',

  create(sampleRate, options = {}) {
    const sr = sampleRate;
    // Group delay of the split lowpass at DC, in samples: tau = 1/(Q*2*pi*fc).
    // The high band is delayed by this much so it lines up with the low band.
    const alignSamples = sr / (2 * Math.PI * SPLIT_HZ * SPLIT_Q);

    function makeChannel() {
      const lp = new Biquad().lowpass(sr, SPLIT_HZ, SPLIT_Q);
      const shelf = new Biquad().highshelf(sr, SHELF_HZ, SPLIT_Q, 0);
      const delay = new DelayLine(Math.ceil(alignSamples) + 8);
      const outSc = new SoftClip(1);
      return {
        setAmount(a) {
          shelf.highshelf(sr, SHELF_HZ, SPLIT_Q, a * MAX_SHELF_DB);
        },
        process(x, a) {
          const low = lp.process(x);
          const high = x - low;            // complementary high band
          delay.write(high);
          const aligned = delay.read(alignSamples);
          const wet = low + shelf.process(aligned);
          const limited = outSc.process(wet);
          return (1 - a) * x + a * limited; // a = 0 -> exactly x
        },
        reset() {
          lp.reset(); shelf.reset(); delay.reset();
        }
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
      get tailSamples() { return amount === 0 ? 0 : Math.ceil(sr * 0.01); }
    };
  }
};
