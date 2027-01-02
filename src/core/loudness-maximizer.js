'use strict';
// Loudness maximizer — one-knob upward compressor.
// An envelope follower drives upward compression (quiet passages are boosted
// toward a target envelope, loud passages are left alone), plus makeup gain,
// with a SoftClip ceiling. Quiet material is boosted more than loud material,
// reducing crest factor. amount = 0 is bit-exact unity.
const { clamp, dbToLin, EnvelopeFollower, SoftClip } = require('./dsp-util');

const TARGET_ENV = 0.18;        // envelope target (~ -15 dBFS)
const MAX_BOOST = dbToLin(24);  // maximum upward gain
const MAX_MAKEUP_DB = 6;        // makeup gain at amount = 1
const ATTACK_MS = 10;
const RELEASE_MS = 200;

module.exports = {
  id: 'loudness-maximizer',
  displayName: 'Loudness Maximizer',
  family: 'one-knob',

  create(sampleRate, options = {}) {
    const sr = sampleRate;

    function makeChannel() {
      const env = new EnvelopeFollower(sr, ATTACK_MS, RELEASE_MS);
      const outSc = new SoftClip(1);
      return {
        process(x, a, makeup) {
          const e = env.process(x);
          const ratio = clamp(TARGET_ENV / Math.max(e, 1e-4), 1, MAX_BOOST);
          const gain = Math.pow(ratio, a) * makeup;
          const wet = outSc.process(x * gain);
          return (1 - a) * x + a * wet; // a = 0 -> exactly x
        },
        reset() { env.reset(); }
      };
    }

    const channels = [makeChannel(), makeChannel()];
    let amount = 0.5, stereo = false;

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
        const makeup = dbToLin(a * MAX_MAKEUP_DB);
        const n = left.length;
        const chL = channels[0];
        if (stereo && !right) channels[1].reset();   // or its old loudness would count when the right side is back
        stereo = !!right;
        if (right == null) {
          for (let i = 0; i < n; i++) left[i] = chL.process(left[i], a, makeup);
        } else {
          const chR = channels[1];
          for (let i = 0; i < n; i++) {
            left[i] = chL.process(left[i], a, makeup);
            right[i] = chR.process(right[i], a, makeup);
          }
        }
      },
      reset() { channels.forEach((ch) => ch.reset()); },
      tailSamples: 0
    };
  }
};
