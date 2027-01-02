'use strict';
// TIME/SPACE family: stereo feedback delay.
// Lowpass (tone) inside the feedback loop darkens successive repeats;
// optional ping-pong cross-feeds the two channels.
// Pure JS math + typed arrays only. No per-sample allocation:
// delay lines and filters are preallocated at create().

const { clamp, DelayLine, OnePoleLowpass } = require('./dsp-util');

const MAX_TIME_MS = 2000;
const TAIL_CAP_SEC = 10;      // sane maximum tail flush
const TAIL_TARGET_DB = -60;   // feedback decay target for tailSamples
const FADE_SEC = 0.01;        // a new time fades in over the old one, or the jump would click

module.exports = {
  id: 'delay',
  displayName: 'Delay',
  family: 'time-space',
  create(sampleRate, options = {}) {
    const sr = sampleRate;
    // Buffer sized for the maximum delay time; parameter changes never reallocate.
    const maxDelaySamples = Math.ceil((MAX_TIME_MS / 1000) * sr) + 4;

    const state = {
      timeMs: 375,
      feedback: 0.35,
      mix: 0.3,
      toneHz: 6000,
      pingPong: 0,
    };

    const lineL = new DelayLine(maxDelaySamples);
    const lineR = new DelayLine(maxDelaySamples);
    const lpL = new OnePoleLowpass(sr, state.toneHz);
    const lpR = new OnePoleLowpass(sr, state.toneHz);

    let readPos = 0;      // read-before-write position giving exactly timeMs
    let oldPos = 0;       // where the sound still comes from while a new time fades in
    const fadeLength = Math.max(1, Math.round(FADE_SEC * sr));
    let fade = 0;         // samples of the fade still to come
    let newPos = 0;       // the time in use, or the one that is fading in
    let played = false, stereo = false;
    let tailSamples = 1;

    function updateDerived() {
      const d = (state.timeMs / 1000) * sr;
      // Reading before the write at position d-1 returns the sample written
      // exactly d samples ago (DelayLine.read semantics).
      readPos = Math.max(d - 1, 0);
      // Allow for accumulated feedback (1/(1-fb)), fractional reads and
      // filter memory. Use a 20 dB margin before the explicit time cap.
      const fb = state.feedback;
      let repeats;
      if (fb <= 0) repeats = 1;
      else repeats = Math.ceil(Math.log(Math.pow(10, (TAIL_TARGET_DB - 20) / 20) * (1 - fb)) / Math.log(fb));
      const lag = fb > 0 ? 1 + 2 * sr / (2 * Math.PI * state.toneHz) : 0;
      let tail = Math.ceil((repeats + 1) * (d + lag));
      const cap = Math.round(TAIL_CAP_SEC * sr);
      if (tail > cap) tail = cap;
      if (tail < 1) tail = 1;
      tailSamples = tail;
    }
    updateDerived();

    const parameters = [
      { name: 'timeMs', min: 1, max: 2000, default: 375, unit: 'ms' },
      { name: 'feedback', min: 0, max: 0.95, default: 0.35 },
      { name: 'mix', min: 0, max: 1, default: 0.3 },
      { name: 'toneHz', min: 500, max: 20000, default: 6000, unit: 'Hz' },
      { name: 'pingPong', min: 0, max: 1, default: 0 },
    ];

    // While a new time fades in, both places are heard, together always at full strength.
    function read(line) {
      if (!fade) return line.read(newPos);
      const part = fade / (fadeLength + 1);
      return part * line.read(oldPos) + (1 - part) * line.read(newPos);
    }

    function run(left, right, from, to) {
      const mix = state.mix;
      const dry = 1 - mix;
      const fb = state.feedback;
      const pp = state.pingPong >= 0.5;
      if (right === null || right === undefined) {
        // Mono: single delay line on the left channel.
        for (let i = from; i < to; i++) {
          const inL = left[i];
          const dL = read(lineL);
          const fL = lpL.process(dL);
          lineL.write(inL + fb * fL);
          left[i] = inL * dry + mix * dL;
          if (fade) fade--;
        }
        return;
      }
      for (let i = from; i < to; i++) {
        const inL = left[i];
        const inR = right[i];
        const dL = read(lineL);
        const dR = read(lineR);
        const fL = lpL.process(dL);
        const fR = lpR.process(dR);
        // Ping-pong cross-feeds: each line is fed from the other channel's
        // filtered output, so repeats alternate L, R, L, R...
        lineL.write(inL + fb * (pp ? fR : fL));
        lineR.write(inR + fb * (pp ? fL : fR));
        left[i] = inL * dry + mix * dL;
        right[i] = inR * dry + mix * dR;
        if (fade) fade--;
      }
    }

    const fx = {
      parameters,
      setParameter(name, value) {
        switch (name) {
          case 'timeMs':
            state.timeMs = clamp(value, 1, MAX_TIME_MS);
            updateDerived();
            break;
          case 'feedback':
            state.feedback = clamp(value, 0, 0.95);
            updateDerived();
            break;
          case 'mix':
            state.mix = clamp(value, 0, 1);
            break;
          case 'toneHz':
            state.toneHz = clamp(value, 500, 20000);
            lpL.setCutoff(state.toneHz, sr);
            lpR.setCutoff(state.toneHz, sr);
            updateDerived();
            break;
          case 'pingPong':
            state.pingPong = clamp(value, 0, 1);
            break;
          default:
            throw new Error('delay: unknown parameter "' + name + '"');
        }
      },
      getParameter(name) {
        switch (name) {
          case 'timeMs': return state.timeMs;
          case 'feedback': return state.feedback;
          case 'mix': return state.mix;
          case 'toneHz': return state.toneHz;
          case 'pingPong': return state.pingPong;
          default:
            throw new Error('delay: unknown parameter "' + name + '"');
        }
      },
      process(left, right) {
        const n = left.length;
        if (stereo && !right) { lineR.reset(); lpR.reset(); }   // or it would sound when the right side is back
        stereo = !!right;
        if (!played) newPos = readPos;
        played = played || n > 0;
        for (let from = 0; from < n;) {
          if (!fade && newPos !== readPos) { oldPos = newPos; newPos = readPos; fade = fadeLength; }
          const to = fade ? Math.min(n, from + fade) : n;
          run(left, right, from, to);
          from = to;
        }
      },
      reset() {
        lineL.reset();
        lineR.reset();
        lpL.reset();
        lpR.reset();
        fade = 0;
        played = false;
      },
    };
    Object.defineProperty(fx, 'tailSamples', {
      get: () => state.mix === 0 ? 0 : tailSamples + (fade || newPos !== readPos && played ? 2 * fadeLength : 0),
      enumerable: true,
    });
    return fx;
  },
};
