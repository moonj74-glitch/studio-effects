'use strict';
// Feed-forward stereo-linked compressor (dynamics-eq family).
// Detector: EnvelopeFollower on max(|L|,|R|) (stereo-linked).
// Gain computer: soft-knee-free feed-forward law above threshold.
// Pure JS math only: no Node APIs, no per-sample allocation.

const { clamp, dbToLin, linToDb, EnvelopeFollower } = require('./dsp-util');

const PARAM_DEFS = [
  { name: 'thresholdDb', min: -60, max: 0, default: -18, unit: 'dB' },
  { name: 'ratio', min: 1, max: 20, default: 4 },
  { name: 'attackMs', min: 0.1, max: 100, default: 10, unit: 'ms' },
  { name: 'releaseMs', min: 10, max: 500, default: 120, unit: 'ms' },
  { name: 'makeupDb', min: 0, max: 24, default: 0, unit: 'dB' },
];

function create(sampleRate, options = {}) {
  const params = {};
  for (const d of PARAM_DEFS) params[d.name] = d.default;

  const follower = new EnvelopeFollower(sampleRate, params.attackMs, params.releaseMs);
  let gainReductionDb = 0;

  function findDef(name) {
    for (const d of PARAM_DEFS) if (d.name === name) return d;
    return null;
  }

  const fx = {
    parameters: PARAM_DEFS.map((d) => ({ ...d })),

    setParameter(name, value) {
      const d = findDef(name);
      if (!d) throw new Error('compressor: unknown parameter "' + name + '"');
      params[name] = clamp(value, d.min, d.max);
      if (name === 'attackMs' || name === 'releaseMs') {
        follower.setTimes(params.attackMs, params.releaseMs, sampleRate);
      }
    },

    getParameter(name) {
      const d = findDef(name);
      if (!d) throw new Error('compressor: unknown parameter "' + name + '"');
      return params[name];
    },

    process(left, right) {
      const n = left.length;
      const hasRight = right != null;
      const threshold = params.thresholdDb;
      const slope = 1 - 1 / params.ratio; // dB of reduction per dB over threshold
      const makeupDb = params.makeupDb;
      for (let i = 0; i < n; i++) {
        const l = left[i];
        const r = hasRight ? right[i] : 0;
        const al = l < 0 ? -l : l;
        const ar = r < 0 ? -r : r;
        const env = follower.process(al > ar ? al : ar);
        const envDb = linToDb(env);
        let gr = 0;
        if (envDb > threshold) gr = (envDb - threshold) * slope;
        gainReductionDb = gr;
        const gain = dbToLin(makeupDb - gr);
        left[i] = l * gain;
        if (hasRight) right[i] = r * gain;
      }
    },

    reset() {
      follower.reset();
      gainReductionDb = 0;
    },

    // Current gain reduction in dB (positive = attenuation), for metering/tests.
    getGainReductionDb() {
      return gainReductionDb;
    },

    get tailSamples() {
      return Math.ceil((params.releaseMs / 1000) * sampleRate);
    },
  };
  return fx;
}

module.exports = {
  id: 'compressor',
  displayName: 'Compressor',
  family: 'dynamics-eq',
  create,
};
