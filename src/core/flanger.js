'use strict';
// MODULATION family: flanger.
// Short modulated delay (0.5..5 ms at depth = 1, 2.75 ms base) with a
// DC-blocked feedback path; the wet signal is the dry+delayed comb sum, so
// mix = 1 gives deep swept comb notches. Pure JS math + typed arrays only.
// No per-sample allocation: delay lines, LFOs and filters are preallocated.

const { clamp, DelayLine, LFO, OnePoleHighpass } = require('./dsp-util');

const BASE_DELAY_MS = 2.75;
const DEV_DELAY_MS = 2.25; // delay sweeps 0.5..5 ms at depth = 1
const FEEDBACK_HP_HZ = 30; // DC blocker inside the feedback path

module.exports = {
  id: 'flanger',
  displayName: 'Flanger',
  family: 'modulation',
  create(sampleRate, options = {}) {
    const sr = sampleRate;
    const maxDelaySamples = Math.ceil(((BASE_DELAY_MS + DEV_DELAY_MS) / 1000) * sr) + 4;
    const baseSamples = (BASE_DELAY_MS / 1000) * sr;

    const state = {
      rate: 0.5,
      depth: 0.7,
      feedback: 0.5,
      mix: 0.5,
    };

    const lineL = new DelayLine(maxDelaySamples);
    const lineR = new DelayLine(maxDelaySamples);
    let stereo = false;
    const hpL = new OnePoleHighpass(sr, FEEDBACK_HP_HZ);
    const hpR = new OnePoleHighpass(sr, FEEDBACK_HP_HZ);
    const lfoL = new LFO(sr, state.rate, 0);
    const lfoR = new LFO(sr, state.rate, 0.25);

    const parameters = [
      { name: 'rate', min: 0.01, max: 10, default: 0.5, unit: 'Hz' },
      { name: 'depth', min: 0, max: 1, default: 0.7 },
      { name: 'feedback', min: -0.95, max: 0.95, default: 0.5 },
      { name: 'mix', min: 0, max: 1, default: 0.5 },
    ];

    const fx = {
      parameters,
      setParameter(name, value) {
        switch (name) {
          case 'rate':
            state.rate = clamp(value, 0.01, 10);
            lfoL.setRate(state.rate);
            lfoR.setRate(state.rate);
            break;
          case 'depth':
            state.depth = clamp(value, 0, 1);
            break;
          case 'feedback':
            state.feedback = clamp(value, -0.95, 0.95);
            break;
          case 'mix':
            state.mix = clamp(value, 0, 1);
            break;
          default:
            throw new Error('flanger: unknown parameter "' + name + '"');
        }
      },
      getParameter(name) {
        switch (name) {
          case 'rate': return state.rate;
          case 'depth': return state.depth;
          case 'feedback': return state.feedback;
          case 'mix': return state.mix;
          default:
            throw new Error('flanger: unknown parameter "' + name + '"');
        }
      },
      process(left, right) {
        if (stereo && !right) { lineR.reset(); hpR.reset(); }   // or it would sound when the right side is back
        stereo = !!right;
        const n = left.length;
        const mix = state.mix;
        const dry = 1 - mix;
        const fb = state.feedback;
        const devSamples = (DEV_DELAY_MS / 1000) * state.depth * sr;
        if (right === null || right === undefined) {
          for (let i = 0; i < n; i++) {
            const x = left[i];
            // read-before-write at d-1 returns the sample from exactly d ago
            let dSamples = baseSamples + devSamples * lfoL.process();
            if (dSamples < 1) dSamples = 1;
            const d = lineL.read(dSamples - 1);
            lineL.write(x + fb * hpL.process(d));
            left[i] = dry * x + mix * 0.5 * (x + d);
          }
          return;
        }
        for (let i = 0; i < n; i++) {
          const x = left[i];
          const y = right[i];
          let dL = baseSamples + devSamples * lfoL.process();
          let dR = baseSamples + devSamples * lfoR.process();
          if (dL < 1) dL = 1;
          if (dR < 1) dR = 1;
          const dl = lineL.read(dL - 1);
          const dr = lineR.read(dR - 1);
          lineL.write(x + fb * hpL.process(dl));
          lineR.write(y + fb * hpR.process(dr));
          left[i] = dry * x + mix * 0.5 * (x + dl);
          right[i] = dry * y + mix * 0.5 * (y + dr);
        }
      },
      reset() {
        lineL.reset();
        lineR.reset();
        hpL.reset();
        hpR.reset();
        lfoL.reset(0);
        lfoR.reset(0.25);
      },
      get tailSamples() { // until the loudest build-up the feedback allows, 1 / (1 - g), has rung down to -60 dB
        if (state.mix === 0) return 0;
        const g = Math.abs(state.feedback);
        const repeats = g > 0 ? Math.log(0.001 * (1 - g)) / Math.log(g) : 0;
        const filter = g > 0 ? Math.log(1000) / (2 * Math.PI * FEEDBACK_HP_HZ) : 0; // what the feedback filter still holds
        return Math.ceil(((repeats + 1) * ((BASE_DELAY_MS + DEV_DELAY_MS) / 1000) + filter) * sr);
      },
    };
    return fx;
  },
};
