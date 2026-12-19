'use strict';
// MODULATION family: tremolo.
// Sine amplitude modulation, same gain on both channels (mono compatible).
// gain = 1 - depth/2 * (1 - lfo): depth = 1 sweeps gain 0..1, depth = 0 is
// unity passthrough. Pure JS math only; no per-sample allocation.

const { clamp, LFO } = require('./dsp-util');

module.exports = {
  id: 'tremolo',
  displayName: 'Tremolo',
  family: 'modulation',
  create(sampleRate, options = {}) {
    const sr = sampleRate;

    const state = {
      rate: 5,
      depth: 0.5,
    };

    const lfo = new LFO(sr, state.rate, 0);

    const parameters = [
      { name: 'rate', min: 0.1, max: 20, default: 5, unit: 'Hz' },
      { name: 'depth', min: 0, max: 1, default: 0.5 },
    ];

    const fx = {
      parameters,
      setParameter(name, value) {
        switch (name) {
          case 'rate':
            state.rate = clamp(value, 0.1, 20);
            lfo.setRate(state.rate);
            break;
          case 'depth':
            state.depth = clamp(value, 0, 1);
            break;
          default:
            throw new Error('tremolo: unknown parameter "' + name + '"');
        }
      },
      getParameter(name) {
        switch (name) {
          case 'rate': return state.rate;
          case 'depth': return state.depth;
          default:
            throw new Error('tremolo: unknown parameter "' + name + '"');
        }
      },
      process(left, right) {
        const n = left.length;
        const depth = state.depth;
        for (let i = 0; i < n; i++) {
          const gain = 1 - depth * 0.5 * (1 - lfo.process());
          left[i] *= gain;
          if (right !== null && right !== undefined) right[i] *= gain;
        }
      },
      reset() {
        lfo.reset(0);
      },
      tailSamples: 0,
    };
    return fx;
  },
};
