'use strict';
// Overdrive / distortion (dynamics-eq family).
// Chain per channel: input drive gain -> biased tanh waveshaper
// (asymmetric like a biased tube stage, so it makes even as well as odd
// harmonics) -> DC blocker (coupling cap) -> post tone lowpass -> output level.
// Pure JS math only: no Node APIs, no per-sample allocation.
//
// Output protection (STUDIO-04): the tanh stage itself is the intentional
// distortion and is unchanged. What it cannot bound is what follows it: the
// removed rest offset, DC-blocker and tone-filter overshoot, and up to +12 dB
// of output level, which let sample output reach several times full scale.
// After the output level a stereo-linked sample-peak protector therefore keeps
// every output SAMPLE within [-1, 1] for finite input at any supported
// setting. One protection gain is shared by both channels (L/R ratio kept),
// instant attack (no lookahead, no added latency), smooth exponential release.
// While the unprotected output stays within full scale the protection gain is
// exactly 1, so output is bit-identical to the unprotected design. The
// protector sits after the filters and never feeds back into their state.
// Only SAMPLE peak is bounded; inter-sample (true) peak is NOT bounded.
//
// Peak hold (v2): with instant attack + continuous release, a steady periodic
// tone re-triggered the gain on every waveform peak, so the protection gain
// itself became periodic at the tone's fundamental. Multiplying by that gain
// created intermodulation sidebands at exact harmonic frequencies AFTER the
// tone filter, which filled in the HF the toneHz lowpass had removed (220 Hz
// at drive 24: the 2420 Hz cut fell from ~15 dB to ~2 dB). Release is now
// withheld for PROTECT_HOLD_MS after any sample whose protected output still
// reaches PROTECT_HOLD_REARM of the ceiling, so on a steady signal the gain is
// constant (a pure scale factor, no modulation) and the tone filter's
// attenuation survives. The hold only runs while protection is engaged
// (pg < 1), so in-range output stays bit-identical to the unprotected design.

const { clamp, dbToLin, linToDb, Biquad, OnePoleHighpass } = require('./dsp-util');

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
const PROTECT_CEILING = 1;      // sample-peak ceiling (linear, 0 dBFS)
const PROTECT_RELEASE_MS = 150; // protection release time constant
const PROTECT_SNAP = 1e-9;      // snap back to exact unity below this deficit
const PROTECT_HOLD_MS = 50;     // release withheld this long after a near-ceiling peak (covers >= 20 Hz periods)
const PROTECT_HOLD_REARM = 0.99; // protected |y| >= 0.99 * ceiling re-arms the hold

function create(sampleRate, options = {}) {
  const params = {};
  for (const d of PARAM_DEFS) params[d.name] = d.default;

  const toneL = new Biquad(), toneR = new Biquad();
  let stereo = false;
  const dcL = new OnePoleHighpass(sampleRate, DC_BLOCK_HZ);
  const dcR = new OnePoleHighpass(sampleRate, DC_BLOCK_HZ);
  let dirty = true;
  const glide = 1 - Math.exp(-1000 / (GLIDE_MS * sampleRate));
  let driveGain = 1;
  let g = 0; // the gain in use; 0 means start at driveGain
  let outGain = 1;
  const protectRelease = Math.exp(-1 / (sampleRate * PROTECT_RELEASE_MS / 1000));
  let protectGain = 1;
  const protectHoldSamples = Math.round(sampleRate * PROTECT_HOLD_MS / 1000);
  let protectHold = 0; // samples of hold remaining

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
      if (stereo && !right) { dcR.reset(); toneR.reset(); }   // or it would sound when the right side is back
      stereo = !!right;
      if (dirty) updateCoefficients();
      const n = left.length;
      const hasRight = right != null;
      if (n === 0) return;
      if (g === 0) g = driveGain;
      let rest = Math.tanh(g * BIAS); // what silence gives; left in, it pops at the start
      const out = outGain;
      const release = protectRelease;
      let pg = protectGain;
      let hold = protectHold;
      const holdSamples = protectHoldSamples;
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
        let yl = y * out;
        let yr = 0;
        if (hasRight) {
          let xr = right[i];
          let z = Math.tanh(g * (xr + BIAS)) - rest;
          z = dcR.process(z);
          z = toneR.process(z);
          yr = z * out;
        }

        // --- linked sample-peak output protection ---
        if (pg < 1) {
          if (hold > 0) hold--;
          else {
            pg = 1 - (1 - pg) * release;
            if (1 - pg < PROTECT_SNAP) pg = 1;
          }
        }
        const al = yl < 0 ? -yl : yl;
        const ar = yr < 0 ? -yr : yr;
        const pk = al > ar ? al : ar;
        if (pk > PROTECT_CEILING) {
          const target = PROTECT_CEILING / pk;
          if (target < pg) pg = target;
        }
        if (pg < 1 && pk * pg >= PROTECT_CEILING * PROTECT_HOLD_REARM) hold = holdSamples;
        yl *= pg; // pg === 1 -> unchanged (legacy-identical)
        if (yl > PROTECT_CEILING) yl = PROTECT_CEILING;       // rounding guard only
        else if (yl < -PROTECT_CEILING) yl = -PROTECT_CEILING;
        left[i] = yl;
        if (hasRight) {
          yr *= pg;
          if (yr > PROTECT_CEILING) yr = PROTECT_CEILING;
          else if (yr < -PROTECT_CEILING) yr = -PROTECT_CEILING;
          right[i] = yr;
        }
      }
      protectGain = pg;
      protectHold = hold;
    },

    reset() {
      toneL.reset(); toneR.reset();
      dcL.reset(); dcR.reset();
      g = 0;
      protectGain = 1;
      protectHold = 0;
    },

    // Output-protection attenuation in dB (positive = attenuation, 0 = idle).
    // Read-only meter for tests; not a control.
    getOutputProtectionDb() {
      return protectGain < 1 ? -linToDb(protectGain) : 0;
    },

    // Allow the 20 Hz DC blocker and tone filter to settle.
    tailSamples: Math.ceil(sampleRate * 0.1),
  };
  return fx;
}

module.exports = {
  id: 'drive',
  displayName: 'Overdrive',
  family: 'dynamics-eq',
  create,
};
