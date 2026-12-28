'use strict';
// TIME/SPACE family: Freeverb-style reverb, original implementation.
// Per channel: 8 parallel feedback comb filters with a damping lowpass
// inside each loop, followed by 4 series allpass diffusers. Stereo width
// comes from slightly longer delay lengths on the right channel.
// Pure JS math + typed arrays only. All buffers are preallocated at
// create(); parameter changes only update coefficients.

const { clamp, DelayLine, SoftClip, OnePoleHighpass } = require('./dsp-util');

// Delay lengths in samples at 44100 Hz (original tunings, mutually prime-ish).
const COMB_BASE_L = [1129, 1201, 1283, 1367, 1439, 1511, 1583, 1649];
const AP_BASE_L = [557, 449, 347, 231];
const STEREO_SPREAD = 23; // extra samples on the right channel
const COMB_BASE_R = COMB_BASE_L.map((v) => v + STEREO_SPREAD);
const AP_BASE_R = AP_BASE_L.map((v) => v + STEREO_SPREAD);

const NUM_COMBS = 8;
const NUM_ALLPASS = 4;
const INPUT_GAIN = 0.06;   // drive into the comb bank
const WET_TRIM = 16 / 9;   // keeps the loudness it had before the diffusers were true allpasses
const DC_BLOCK_HZ = 20;    // the combs would make a small constant offset about 40 times larger
const TAIL_CAP_SEC = 8;    // sane maximum tail flush
const TAIL_TARGET_DB = -60;

// Feedback comb with a one-pole damping lowpass in the loop.
class Comb {
  constructor(len) {
    this.buf = new Float32Array(len);
    this.idx = 0;
    this.store = 0;
  }
  process(x, feedback, damp1) {
    const y = this.buf[this.idx];
    // Damping: loop signal is lowpassed before being fed back.
    this.store = y * (1 - damp1) + this.store * damp1;
    this.buf[this.idx] = x + this.store * feedback;
    this.idx = this.idx + 1 === this.buf.length ? 0 : this.idx + 1;
    return y;
  }
  reset() {
    this.buf.fill(0);
    this.idx = 0;
    this.store = 0;
  }
}

// Schroeder-style allpass diffuser (fixed coefficient 0.5).
class Allpass {
  constructor(len) {
    this.buf = new Float32Array(len);
    this.idx = 0;
  }
  process(x) {
    const b = this.buf[this.idx];
    const y = b - 0.5 * x;
    this.buf[this.idx] = x + 0.5 * y;
    this.idx = this.idx + 1 === this.buf.length ? 0 : this.idx + 1;
    return y;
  }
  reset() {
    this.buf.fill(0);
    this.idx = 0;
  }
}

module.exports = {
  id: 'reverb',
  displayName: 'Reverb',
  family: 'time-space',
  create(sampleRate, options = {}) {
    const sr = sampleRate;
    const scale = sr / 44100;
    const mkLen = (base) => Math.max(1, Math.round(base * scale));

    const combsL = COMB_BASE_L.map((v) => new Comb(mkLen(v)));
    const combsR = COMB_BASE_R.map((v) => new Comb(mkLen(v)));
    const apsL = AP_BASE_L.map((v) => new Allpass(mkLen(v)));
    const apsR = AP_BASE_R.map((v) => new Allpass(mkLen(v)));

    // Predelay line sized for the maximum predelay; never reallocated.
    const predelay = new DelayLine(Math.ceil(0.1 * sr) + 2);

    const dc = new OnePoleHighpass(sr, DC_BLOCK_HZ);

    // Safety clippers on the wet path only, so dry stays bit-exact.
    const softL = new SoftClip(1);
    const softR = new SoftClip(1);

    const state = {
      roomSize: 0.5,
      damping: 0.4,
      wet: 0.3,
      dry: 0.7,
      predelayMs: 0,
    };

    let combFeedback = 0.84;
    let damp1 = 0.2;
    let pdSamples = 0;
    let tailSamples = 1;

    function updateDerived() {
      combFeedback = 0.7 + 0.28 * state.roomSize; // 0.7 .. 0.98
      damp1 = 0.5 * state.damping;                // 0 .. 0.5
      pdSamples = (state.predelayMs / 1000) * sr;
      // Tail: time for the slowest (longest) comb to decay to TAIL_TARGET_DB,
      // plus predelay and one extra comb period of margin.
      let maxCombLen = 1;
      for (let i = 0; i < NUM_COMBS; i++) {
        if (combsL[i].buf.length > maxCombLen) maxCombLen = combsL[i].buf.length;
        if (combsR[i].buf.length > maxCombLen) maxCombLen = combsR[i].buf.length;
      }
      const g = combFeedback;
      const reps = Math.log(Math.pow(10, TAIL_TARGET_DB / 20)) / Math.log(g);
      let tail = Math.ceil(reps * maxCombLen + pdSamples + maxCombLen + sr * Math.log(1000) / (2 * Math.PI * DC_BLOCK_HZ));
      const cap = Math.round(TAIL_CAP_SEC * sr);
      if (tail > cap) tail = cap;
      const floor = Math.round(0.05 * sr);
      if (tail < floor) tail = floor;
      tailSamples = tail;
    }
    updateDerived();

    const parameters = [
      { name: 'roomSize', min: 0, max: 1, default: 0.5 },
      { name: 'damping', min: 0, max: 1, default: 0.4 },
      { name: 'wet', min: 0, max: 1, default: 0.3 },
      { name: 'dry', min: 0, max: 1, default: 0.7 },
      { name: 'predelayMs', min: 0, max: 100, default: 0, unit: 'ms' },
    ];

    const fx = {
      parameters,
      setParameter(name, value) {
        switch (name) {
          case 'roomSize':
            state.roomSize = clamp(value, 0, 1);
            updateDerived();
            break;
          case 'damping':
            state.damping = clamp(value, 0, 1);
            updateDerived();
            break;
          case 'wet':
            state.wet = clamp(value, 0, 1);
            break;
          case 'dry':
            state.dry = clamp(value, 0, 1);
            break;
          case 'predelayMs':
            state.predelayMs = clamp(value, 0, 100);
            updateDerived();
            break;
          default:
            throw new Error('reverb: unknown parameter "' + name + '"');
        }
      },
      getParameter(name) {
        switch (name) {
          case 'roomSize': return state.roomSize;
          case 'damping': return state.damping;
          case 'wet': return state.wet;
          case 'dry': return state.dry;
          case 'predelayMs': return state.predelayMs;
          default:
            throw new Error('reverb: unknown parameter "' + name + '"');
        }
      },
      process(left, right) {
        const n = left.length;
        const wet = state.wet;
        const dry = state.dry;
        const fb = combFeedback;
        const d1 = damp1;
        const pd = pdSamples;
        const mono = right === null || right === undefined;
        for (let i = 0; i < n; i++) {
          const inL = left[i];
          const inR = mono ? inL : right[i];
          // Mono sum drives both channel networks.
          let x = 0.5 * (inL + inR);
          predelay.write(x);
          x = dc.process(predelay.read(pd)) * INPUT_GAIN;
          let accL = 0;
          let accR = 0;
          for (let c = 0; c < NUM_COMBS; c++) {
            accL += combsL[c].process(x, fb, d1);
            accR += combsR[c].process(x, fb, d1);
          }
          for (let a = 0; a < NUM_ALLPASS; a++) {
            accL = apsL[a].process(accL);
            accR = apsR[a].process(accR);
          }
          const wL = softL.process(accL * WET_TRIM);
          const wR = softR.process(accR * WET_TRIM);
          left[i] = inL * dry + wL * wet;
          if (!mono) right[i] = inR * dry + wR * wet;
        }
      },
      reset() {
        for (let i = 0; i < NUM_COMBS; i++) { combsL[i].reset(); combsR[i].reset(); }
        for (let i = 0; i < NUM_ALLPASS; i++) { apsL[i].reset(); apsR[i].reset(); }
        predelay.reset();
        dc.reset();
      },
    };
    Object.defineProperty(fx, 'tailSamples', {
      get: () => state.wet === 0 ? 0 : tailSamples,
      enumerable: true,
    });
    return fx;
  },
};
