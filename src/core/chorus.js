'use strict';
// MODULATION family: multi-voice modulated-delay chorus.
// 3 voices per channel, each with its own LFO phase; the right channel's
// phases are offset by a quarter cycle for stereo spread. Voice delays sweep
// around a 20 ms base by +/-5 ms * depth (15..25 ms at depth = 1).
// Pure JS math + typed arrays only. No per-sample allocation: delay lines
// and LFOs are preallocated at create().

const { clamp, DelayLine, LFO } = require('./dsp-util');

const VOICES = 3;
const BASE_DELAY_MS = 20;
const DEV_DELAY_MS = 5;
const RIGHT_PHASE_OFFSET = 0.25; // stereo spread between channels

module.exports = {
  id: 'chorus',
  displayName: 'Chorus',
  family: 'modulation',
  create(sampleRate, options = {}) {
    const sr = sampleRate;
    const maxDelaySamples = Math.ceil(((BASE_DELAY_MS + DEV_DELAY_MS) / 1000) * sr) + 4;
    const baseSamples = (BASE_DELAY_MS / 1000) * sr;

    const state = {
      rate: 0.8,
      depth: 0.5,
      mix: 0.5,
    };

    const lineL = new DelayLine(maxDelaySamples);
    const lineR = new DelayLine(maxDelaySamples);
    let stereo = false;

    // Per-voice LFO phases; right channel offset for stereo spread.
    const phaseL = [];
    const phaseR = [];
    const lfoL = [];
    const lfoR = [];
    for (let v = 0; v < VOICES; v++) {
      phaseL.push(v / VOICES);
      phaseR.push(v / VOICES + RIGHT_PHASE_OFFSET);
      lfoL.push(new LFO(sr, state.rate, phaseL[v]));
      lfoR.push(new LFO(sr, state.rate, phaseR[v]));
    }

    function applyRate() {
      for (let v = 0; v < VOICES; v++) {
        lfoL[v].setRate(state.rate);
        lfoR[v].setRate(state.rate);
      }
    }

    const parameters = [
      { name: 'rate', min: 0.01, max: 10, default: 0.8, unit: 'Hz' },
      { name: 'depth', min: 0, max: 1, default: 0.5 },
      { name: 'mix', min: 0, max: 1, default: 0.5 },
    ];

    const fx = {
      parameters,
      setParameter(name, value) {
        switch (name) {
          case 'rate':
            state.rate = clamp(value, 0.01, 10);
            applyRate();
            break;
          case 'depth':
            state.depth = clamp(value, 0, 1);
            break;
          case 'mix':
            state.mix = clamp(value, 0, 1);
            break;
          default:
            throw new Error('chorus: unknown parameter "' + name + '"');
        }
      },
      getParameter(name) {
        switch (name) {
          case 'rate': return state.rate;
          case 'depth': return state.depth;
          case 'mix': return state.mix;
          default:
            throw new Error('chorus: unknown parameter "' + name + '"');
        }
      },
      process(left, right) {
        if (stereo && !right) { lineR.reset(); }   // or it would sound when the right side is back
        stereo = !!right;
        const n = left.length;
        const mix = state.mix;
        const dry = 1 - mix;
        const wetGain = mix / VOICES;
        const devSamples = (DEV_DELAY_MS / 1000) * state.depth * sr;
        if (right === null || right === undefined) {
          for (let i = 0; i < n; i++) {
            const x = left[i];
            lineL.write(x);
            let wet = 0;
            for (let v = 0; v < VOICES; v++) {
              // write-then-read(d) returns the sample from exactly d samples ago
              wet += lineL.read(baseSamples + devSamples * lfoL[v].process());
            }
            left[i] = dry * x + wetGain * wet;
          }
          return;
        }
        for (let i = 0; i < n; i++) {
          const x = left[i];
          const y = right[i];
          lineL.write(x);
          lineR.write(y);
          let wetL = 0;
          let wetR = 0;
          for (let v = 0; v < VOICES; v++) {
            wetL += lineL.read(baseSamples + devSamples * lfoL[v].process());
            wetR += lineR.read(baseSamples + devSamples * lfoR[v].process());
          }
          left[i] = dry * x + wetGain * wetL;
          right[i] = dry * y + wetGain * wetR;
        }
      },
      reset() {
        lineL.reset();
        lineR.reset();
        for (let v = 0; v < VOICES; v++) {
          lfoL[v].reset(phaseL[v]);
          lfoR[v].reset(phaseR[v]);
        }
      },
      get tailSamples() { return state.mix === 0 ? 0 : Math.ceil(((BASE_DELAY_MS + DEV_DELAY_MS) / 1000) * sr); },
    };
    return fx;
  },
};
