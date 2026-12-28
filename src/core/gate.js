'use strict';
// Noise gate / expander with envelope follower (dynamics-eq family).
// Fast fixed detector (stereo-linked on max(|L|,|R|)); attackMs/releaseMs
// shape the gain smoothing, holdMs keeps the gate open after the signal
// drops below threshold, rangeDb sets the closed-state attenuation.
// Pure JS math only: no Node APIs, no per-sample allocation.

const { clamp, dbToLin, linToDb, EnvelopeFollower } = require('./dsp-util');

const PARAM_DEFS = [
  { name: 'thresholdDb', min: -80, max: 0, default: -50, unit: 'dB' },
  { name: 'rangeDb', min: 0, max: 60, default: 40, unit: 'dB' },
  { name: 'attackMs', min: 0.1, max: 50, default: 1, unit: 'ms' },
  { name: 'releaseMs', min: 10, max: 500, default: 80, unit: 'ms' },
  { name: 'holdMs', min: 0, max: 500, default: 30, unit: 'ms' },
];

function create(sampleRate, options = {}) {
  const params = {};
  for (const d of PARAM_DEFS) params[d.name] = d.default;

  // Fixed fast detector; the parameter times shape the gain, not the detector.
  const detector = new EnvelopeFollower(sampleRate, 0.5, 10);
  let gain = 1;
  let holdCount = 0;
  let attackCoef = 0;
  let releaseCoef = 0;
  let holdSamples = 0;
  let closedGain = 1;
  let started = false;

  function updateCoeffs() {
    attackCoef = Math.exp(-1 / (sampleRate * Math.max(params.attackMs, 0.01) / 1000));
    releaseCoef = Math.exp(-1 / (sampleRate * Math.max(params.releaseMs, 0.01) / 1000));
    const expired = holdCount > holdSamples; // a longer hold must not wake one that has run out
    holdSamples = Math.round((params.holdMs / 1000) * sampleRate);
    closedGain = dbToLin(-params.rangeDb);
    if (expired || holdCount > holdSamples + 1) holdCount = holdSamples + 1;
  }
  updateCoeffs();
  gain = closedGain;
  holdCount = holdSamples + 1; // hold already expired at startup: start closed

  function findDef(name) {
    for (const d of PARAM_DEFS) if (d.name === name) return d;
    return null;
  }

  const fx = {
    parameters: PARAM_DEFS.map((d) => ({ ...d })),

    setParameter(name, value) {
      const d = findDef(name);
      if (!d) throw new Error('gate: unknown parameter "' + name + '"');
      params[name] = clamp(value, d.min, d.max);
      updateCoeffs();
    },

    getParameter(name) {
      const d = findDef(name);
      if (!d) throw new Error('gate: unknown parameter "' + name + '"');
      return params[name];
    },

    process(left, right) {
      const n = left.length;
      const hasRight = right != null;
      const threshold = params.thresholdDb;
      if (!n) return;
      if (!started || params.rangeDb === 0) gain = closedGain;
      started = true;
      for (let i = 0; i < n; i++) {
        const l = left[i];
        const r = hasRight ? right[i] : 0;
        const al = l < 0 ? -l : l;
        const ar = r < 0 ? -r : r;
        const env = detector.process(al > ar ? al : ar);
        let target;
        if (linToDb(env) >= threshold) {
          holdCount = 0;
          target = 1;
        } else {
          holdCount++;
          target = holdCount > holdSamples ? closedGain : 1;
        }
        const coef = target > gain ? attackCoef : releaseCoef;
        gain = coef * gain + (1 - coef) * target;
        left[i] = l * gain;
        if (hasRight) right[i] = r * gain;
      }
    },

    reset() {
      detector.reset();
      started = false;
      gain = closedGain;
      holdCount = holdSamples + 1;
    },

    get tailSamples() {
      if (params.rangeDb === 0) return 0;
      return Math.ceil(((params.holdMs + params.releaseMs) / 1000) * sampleRate);
    },
  };
  return fx;
}

module.exports = {
  id: 'gate',
  displayName: 'Noise Gate',
  family: 'dynamics-eq',
  create,
};
