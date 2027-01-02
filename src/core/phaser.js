'use strict';
// MODULATION family: phaser.
// 4-stage cascade of first-order allpass sections (implemented locally:
// y = a*x + x1 - a*y1, H(z) = (a + z^-1)/(1 + a*z^-1), |H| = 1) whose
// coefficient a is swept by an LFO, moving the notch frequencies produced
// when the cascade output is summed with the dry signal. Feedback path is
// DC-blocked. Pure JS math + typed arrays only; no per-sample allocation.

const { clamp, LFO, OnePoleHighpass } = require('./dsp-util');

const STAGES = 4;
const F_MIN_HZ = 200;          // centre-frequency sweep range
const F_MAX_HZ = 5000;
const FEEDBACK_HP_HZ = 30;     // DC blocker inside the feedback path
const A_LIMIT = 0.98;          // keep poles comfortably inside the unit circle

// Allpass coefficient a putting the stage's -90 degree point at frequency f.
function coeffForFreq(f, sr) {
  const fc = Math.min(f, 0.45 * sr);
  const t = Math.tan(Math.PI * fc / sr);
  return (t - 1) / (t + 1);
}

module.exports = {
  id: 'phaser',
  displayName: 'Phaser',
  family: 'modulation',
  create(sampleRate, options = {}) {
    const sr = sampleRate;
    const aLow = coeffForFreq(F_MIN_HZ, sr);
    const aHigh = coeffForFreq(F_MAX_HZ, sr);
    const aMid = 0.5 * (aLow + aHigh);
    const aDev = 0.5 * (aHigh - aLow);

    const state = {
      rate: 0.4,
      depth: 0.5,
      feedback: 0.3,
      mix: 0.5,
    };

    // Per-channel allpass stage state (x1, y1 per stage) and feedback state.
    const x1L = new Float32Array(STAGES);
    const y1L = new Float32Array(STAGES);
    const x1R = new Float32Array(STAGES);
    const y1R = new Float32Array(STAGES);
    let fbL = 0;
    let fbR = 0;
    let stereo = false;
    const hpL = new OnePoleHighpass(sr, FEEDBACK_HP_HZ);
    const hpR = new OnePoleHighpass(sr, FEEDBACK_HP_HZ);
    const lfoL = new LFO(sr, state.rate, 0);
    const lfoR = new LFO(sr, state.rate, 0.25);

    const parameters = [
      { name: 'rate', min: 0.01, max: 10, default: 0.4, unit: 'Hz' },
      { name: 'depth', min: 0, max: 1, default: 0.5 },
      { name: 'feedback', min: -0.9, max: 0.9, default: 0.3 },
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
            state.feedback = clamp(value, -0.9, 0.9);
            break;
          case 'mix':
            state.mix = clamp(value, 0, 1);
            break;
          default:
            throw new Error('phaser: unknown parameter "' + name + '"');
        }
      },
      getParameter(name) {
        switch (name) {
          case 'rate': return state.rate;
          case 'depth': return state.depth;
          case 'feedback': return state.feedback;
          case 'mix': return state.mix;
          default:
            throw new Error('phaser: unknown parameter "' + name + '"');
        }
      },
      process(left, right) {
        if (stereo && !right) { x1R.fill(0); y1R.fill(0); fbR = 0; hpR.reset(); }   // or it would sound when the right side is back
        stereo = !!right;
        const n = left.length;
        const mix = state.mix;
        const dry = 1 - mix;
        const fb = state.feedback;
        const depth = state.depth;
        if (right === null || right === undefined) {
          for (let i = 0; i < n; i++) {
            const x = left[i];
            const a = clamp(aMid + depth * aDev * lfoL.process(), -A_LIMIT, A_LIMIT);
            let s = x + fb * hpL.process(fbL);
            for (let st = 0; st < STAGES; st++) {
              const y = a * s + x1L[st] - a * y1L[st];
              x1L[st] = s;
              y1L[st] = y;
              s = y;
            }
            fbL = s;
            left[i] = dry * x + mix * 0.5 * (x + s);
          }
          return;
        }
        for (let i = 0; i < n; i++) {
          const x = left[i];
          const y = right[i];
          const aL = clamp(aMid + depth * aDev * lfoL.process(), -A_LIMIT, A_LIMIT);
          const aR = clamp(aMid + depth * aDev * lfoR.process(), -A_LIMIT, A_LIMIT);
          let sL = x + fb * hpL.process(fbL);
          let sR = y + fb * hpR.process(fbR);
          for (let st = 0; st < STAGES; st++) {
            const tL = aL * sL + x1L[st] - aL * y1L[st];
            x1L[st] = sL;
            y1L[st] = tL;
            sL = tL;
            const tR = aR * sR + x1R[st] - aR * y1R[st];
            x1R[st] = sR;
            y1R[st] = tR;
            sR = tR;
          }
          fbL = sL;
          fbR = sR;
          left[i] = dry * x + mix * 0.5 * (x + sL);
          right[i] = dry * y + mix * 0.5 * (y + sR);
        }
      },
      reset() {
        x1L.fill(0);
        y1L.fill(0);
        x1R.fill(0);
        y1R.fill(0);
        fbL = 0;
        fbR = 0;
        hpL.reset();
        hpR.reset();
        lfoL.reset(0);
        lfoR.reset(0.25);
      },
      get tailSamples() { return state.mix === 0 ? 0 : Math.ceil(sr * 0.6); },
    };
    return fx;
  },
};
