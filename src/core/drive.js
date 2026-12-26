'use strict';
// Overdrive / distortion (dynamics-eq family).
// Chain per channel: input drive gain -> biased tanh waveshaper
// (asymmetric like a biased tube stage, so it makes even as well as odd
// harmonics) -> DC blocker (coupling cap) -> post tone lowpass -> output level.
// Pure JS math only: no Node APIs, no per-sample allocation.

const { clamp, dbToLin, Biquad, OnePoleHighpass } = require('./dsp-util');

const PARAM_DEFS = [
  { name: 'driveDb', min: 0, max: 40, default: 12, unit: 'dB' },
  { name: 'toneHz', min: 500, max: 20000, default: 8000, unit: 'Hz' },
  { name: 'levelDb', min: -24, max: 12, default: 0, unit: 'dB' },
];

// Fixed pre-drive bias in input units. Small enough that driveDb = 0 stays
// nearly clean, large enough that high drive gives strong even harmonics.
const BIAS = 0.05;
const DC_BLOCK_HZ = 20;
const GLIDE_MS = 50; // a change of drive moves the resting level too, and a jump there is a click

function create(sampleRate, options = {}) {
  const params = {};
  for (const d of PARAM_DEFS) params[d.name] = d.default;

  const toneL = new Biquad(), toneR = new Biquad();
  const dcL = new OnePoleHighpass(sampleRate, DC_BLOCK_HZ);
  const dcR = new OnePoleHighpass(sampleRate, DC_BLOCK_HZ);
  let dirty = true;
  const glide = 1 - Math.exp(-1000 / (GLIDE_MS * sampleRate));
  let driveGain = 1;
  let g = 0; // the gain in use; 0 means start at driveGain
  let outGain = 1;

  function updateCoefficients() {
    const tone = Math.min(Math.max(params.toneHz, 1), sampleRate * 0.45);
    toneL.lowpass(sampleRate, tone, Math.SQRT1_2);
    toneR.lowpass(sampleRate, tone, Math.SQRT1_2);
    driveGain = dbToLin(params.driveDb);
    outGain = dbToLin(params.levelDb);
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
      if (!d) throw new Error('drive: unknown parameter "' + name + '"');
      params[name] = clamp(value, d.min, d.max);
      dirty = true;
    },

    getParameter(name) {
      const d = findDef(name);
      if (!d) throw new Error('drive: unknown parameter "' + name + '"');
      return params[name];
    },

    process(left, right) {
      if (dirty) updateCoefficients();
      const n = left.length;
      const hasRight = right != null;
      if (n === 0) return;
      if (g === 0) g = driveGain;
      let rest = Math.tanh(g * BIAS); // what silence gives; left in, it pops at the start
      const out = outGain;
      for (let i = 0; i < n; i++) {
        if (g !== driveGain) {
          g += (driveGain - g) * glide;
          if (Math.abs(driveGain - g) < 1e-5) g = driveGain;
          rest = Math.tanh(g * BIAS);
        }
        let x = left[i];
        let y = Math.tanh(g * (x + BIAS)) - rest;
        y = dcL.process(y);
        y = toneL.process(y);
        left[i] = y * out;
        if (hasRight) {
          let xr = right[i];
          let yr = Math.tanh(g * (xr + BIAS)) - rest;
          yr = dcR.process(yr);
          yr = toneR.process(yr);
          right[i] = yr * out;
        }
      }
    },

    reset() {
      toneL.reset(); toneR.reset();
      dcL.reset(); dcR.reset();
      g = 0;
    },

    tailSamples: 0,
  };
  return fx;
}

module.exports = {
  id: 'drive',
  displayName: 'Overdrive',
  family: 'dynamics-eq',
  create,
};
