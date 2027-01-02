'use strict';
// 3-band parametric EQ (dynamics-eq family): low shelf, peaking mid,
// high shelf, built on RBJ biquads. Coefficients are recomputed only
// when a parameter changes (dirty flag), never per sample.
// Pure JS math only: no Node APIs, no per-sample allocation.

const { clamp, EqBand } = require('./dsp-util');

const PARAM_DEFS = [
  { name: 'lowFreqHz', min: 20, max: 500, default: 120, unit: 'Hz' },
  { name: 'lowGainDb', min: -18, max: 18, default: 0, unit: 'dB' },
  { name: 'midFreqHz', min: 200, max: 5000, default: 1000, unit: 'Hz' },
  { name: 'midQ', min: 0.3, max: 10, default: 1 },
  { name: 'midGainDb', min: -18, max: 18, default: 0, unit: 'dB' },
  { name: 'highFreqHz', min: 1000, max: 16000, default: 6000, unit: 'Hz' },
  { name: 'highGainDb', min: -18, max: 18, default: 0, unit: 'dB' },
];

const SHELF_Q = Math.SQRT1_2;

function create(sampleRate, options = {}) {
  const params = {};
  for (const d of PARAM_DEFS) params[d.name] = d.default;

  const lowL = new EqBand('lowshelf'), midL = new EqBand('peaking'), highL = new EqBand('highshelf');
  const lowR = new EqBand('lowshelf'), midR = new EqBand('peaking'), highR = new EqBand('highshelf');
  let dirty = true, stereo = false;

  // Keep cutoffs below Nyquist even for low sample rates.
  function safeFreq(hz) {
    return Math.min(Math.max(hz, 1), sampleRate * 0.45);
  }

  function updateCoefficients() {
    const bands = [[lowL, midL, highL], [lowR, midR, highR]];
    for (const [lo, mid, hi] of bands) {
      lo.set(sampleRate, safeFreq(params.lowFreqHz), SHELF_Q, params.lowGainDb);
      mid.set(sampleRate, safeFreq(params.midFreqHz), params.midQ, params.midGainDb);
      hi.set(sampleRate, safeFreq(params.highFreqHz), SHELF_Q, params.highGainDb);
    }
    dirty = false;
  }

  function findDef(name) {
    for (const d of PARAM_DEFS) if (d.name === name) return d;
    return null;
  }

  const fx = {
    parameters: PARAM_DEFS.map((d) => ({ ...d })),

    setParameter(name, value) {
      const d = findDef(name);
      if (!d) throw new Error('eq: unknown parameter "' + name + '"');
      params[name] = clamp(value, d.min, d.max);
      dirty = true;
    },

    getParameter(name) {
      const d = findDef(name);
      if (!d) throw new Error('eq: unknown parameter "' + name + '"');
      return params[name];
    },

    process(left, right) {
      if (stereo && !right) { lowR.reset(); midR.reset(); highR.reset(); dirty = true; }   // or it would sound when the right side is back
      stereo = !!right;
      if (dirty) updateCoefficients();
      const n = left.length;
      const hasRight = right != null;
      for (let i = 0; i < n; i++) {
        let x = left[i];
        x = lowL.process(x);
        x = midL.process(x);
        x = highL.process(x);
        left[i] = x;
        if (hasRight) {
          let y = right[i];
          y = lowR.process(y);
          y = midR.process(y);
          y = highR.process(y);
          right[i] = y;
        }
      }
    },

    reset() {
      lowL.reset(); midL.reset(); highL.reset();
      lowR.reset(); midR.reset(); highR.reset();
      dirty = true;
    },

    get tailSamples() {
      return params.lowGainDb || params.midGainDb || params.highGainDb ? Math.ceil(sampleRate * 0.5) : 0;
    },
  };
  return fx;
}

module.exports = {
  id: 'eq',
  displayName: 'Parametric EQ',
  family: 'dynamics-eq',
  create,
};
