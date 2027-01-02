'use strict';
// MODULATION family: vibrato.
// Pitch modulation via a modulated fractional delay line, 100% wet (no dry
// mix). Delay sweeps around a 5 ms base by +/-3 ms * depth (2..8 ms at
// depth = 1), giving a few percent of instantaneous pitch deviation.
// One shared LFO keeps both channels coherent. Pure JS math + typed arrays
// only; no per-sample allocation.

const { clamp, DelayLine, LFO } = require('./dsp-util');

const BASE_DELAY_MS = 5;
const DEV_DELAY_MS = 3; // delay sweeps 2..8 ms at depth = 1

module.exports = {
  id: 'vibrato',
  displayName: 'Vibrato',
  family: 'modulation',
  create(sampleRate, options = {}) {
    const sr = sampleRate;
    const maxDelaySamples = Math.ceil(((BASE_DELAY_MS + DEV_DELAY_MS) / 1000) * sr) + 4;
    const baseSamples = (BASE_DELAY_MS / 1000) * sr;

    const state = {
      rate: 5,
      depth: 0.3,
    };

    const lineL = new DelayLine(maxDelaySamples);
    const lineR = new DelayLine(maxDelaySamples);
    let stereo = false;
    const lfo = new LFO(sr, state.rate, 0);

    const parameters = [
      { name: 'rate', min: 0.1, max: 15, default: 5, unit: 'Hz' },
      { name: 'depth', min: 0, max: 1, default: 0.3 },
    ];

    const fx = {
      parameters,
      setParameter(name, value) {
        switch (name) {
          case 'rate':
            state.rate = clamp(value, 0.1, 15);
            lfo.setRate(state.rate);
            break;
          case 'depth':
            state.depth = clamp(value, 0, 1);
            break;
          default:
            throw new Error('vibrato: unknown parameter "' + name + '"');
        }
      },
      getParameter(name) {
        switch (name) {
          case 'rate': return state.rate;
          case 'depth': return state.depth;
          default:
            throw new Error('vibrato: unknown parameter "' + name + '"');
        }
      },
      process(left, right) {
        if (stereo && !right) { lineR.reset(); }   // or it would sound when the right side is back
        stereo = !!right;
        const n = left.length;
        const devSamples = (DEV_DELAY_MS / 1000) * state.depth * sr;
        for (let i = 0; i < n; i++) {
          // write-then-read(d) returns the sample from exactly d samples ago
          const dSamples = baseSamples + devSamples * lfo.process();
          lineL.write(left[i]);
          left[i] = lineL.read(dSamples);
          if (right !== null && right !== undefined) {
            lineR.write(right[i]);
            right[i] = lineR.read(dSamples);
          }
        }
      },
      reset() {
        lineL.reset();
        lineR.reset();
        lfo.reset(0);
      },
      tailSamples: Math.ceil(((BASE_DELAY_MS + DEV_DELAY_MS) / 1000) * sr),
    };
    return fx;
  },
};
