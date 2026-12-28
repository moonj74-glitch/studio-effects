'use strict';
// Feed-forward stereo-linked compressor (dynamics-eq family).
// Detector: EnvelopeFollower on max(|L|,|R|) (stereo-linked).
// Gain computer: soft-knee-free feed-forward law above threshold.
// Pure JS math only: no Node APIs, no per-sample allocation.
//
// Output protection (STUDIO-04): after the compressor stage, a stereo-linked
// sample-peak protector keeps every output SAMPLE within [-1, 1] for finite
// input at any supported parameter setting (e.g. makeup 24 dB with a 100 ms
// attack). One protection gain is shared by both channels (no image shift).
// Instant attack (no lookahead, no added latency), smooth exponential release.
// While the compressor-stage output stays within full scale the protection
// gain is exactly 1, so output is bit-identical to the unprotected design.
// Only SAMPLE peak is bounded; inter-sample (true) peak is NOT bounded.
// getGainReductionDb() still reports the compressor stage only; protection
// reduction is reported separately by getOutputProtectionDb().

const { clamp, dbToLin, linToDb, EnvelopeFollower } = require('./dsp-util');

const PROTECT_CEILING = 1;          // sample-peak ceiling (linear, 0 dBFS)
const PROTECT_RELEASE_MS = 150;     // protection release time constant
const PROTECT_SNAP = 1e-9;          // snap back to exact unity below this deficit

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
  const protectRelease = Math.exp(-1 / (sampleRate * PROTECT_RELEASE_MS / 1000));
  let protectGain = 1;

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

        // --- linked sample-peak output protection ---
        let pg = protectGain;
        if (pg < 1) {
          pg = 1 - (1 - pg) * protectRelease;
          if (1 - pg < PROTECT_SNAP) pg = 1;
        }
        const pk = (al > ar ? al : ar) * gain; // compressor-stage output peak, both channels
        if (pk > PROTECT_CEILING) {
          const target = PROTECT_CEILING / pk;
          if (target < pg) pg = target;
        }
        protectGain = pg;
        const g = gain * pg; // pg === 1 -> g === gain exactly (legacy-identical)

        let yl = l * g;
        if (yl > PROTECT_CEILING) yl = PROTECT_CEILING;       // rounding guard only
        else if (yl < -PROTECT_CEILING) yl = -PROTECT_CEILING;
        left[i] = yl;
        if (hasRight) {
          let yr = r * g;
          if (yr > PROTECT_CEILING) yr = PROTECT_CEILING;
          else if (yr < -PROTECT_CEILING) yr = -PROTECT_CEILING;
          right[i] = yr;
        }
      }
    },

    reset() {
      follower.reset();
      gainReductionDb = 0;
      protectGain = 1;
    },

    // Compressor-stage gain reduction in dB (positive = attenuation), for
    // metering/tests. Does NOT include output protection.
    getGainReductionDb() {
      return gainReductionDb;
    },

    // Output-protection attenuation in dB (positive = attenuation, 0 = idle),
    // separate from the compressor-stage meter above.
    getOutputProtectionDb() {
      return protectGain < 1 ? -linToDb(protectGain) : 0;
    },

    get tailSamples() {
      if (params.ratio === 1 && params.makeupDb === 0) return 0;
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
