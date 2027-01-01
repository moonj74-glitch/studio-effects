'use strict';
// Safety limiter: the last stage after every effect, never an effect of its own.
// Holds the true peak (the curve between the samples, which a player or an MP3 encoder rebuilds) at or under
// -1 dB. Sound that stays under -1.1 dB passes through bit for bit, only later by `latency` samples.
// Claude (claude-opus-5-6), 2027-01-01. native/src/output_limiter.h is the same code in C++.

const CEILING_DB = -1;                       // what is promised
const TARGET = Math.pow(10, -1.1 / 20);      // what it aims at: room for what 16 points per sample can miss
const HALF = 24;                             // samples on each side used to rebuild the curve
const PHASES = 16;                           // points per sample
const RELEASE_SECONDS = 0.08;

// Bessel I0, for the Kaiser window: of the windows tried it holds the ceiling best close to the top of the range.
function bessel(x) {
  let sum = 1, term = 1;
  for (let k = 1; k < 30; k++) { term *= (x / 2 / k) * (x / 2 / k); sum += term; }
  return sum;
}
const SHAPE = 4;

// Windowed-sinc weights for the points 1/16 .. 15/16 of the way from one sample to the next.
const WEIGHTS = (() => {
  const rows = [];
  for (let phase = 1; phase < PHASES; phase++) {
    const row = new Float64Array(2 * HALF);
    let sum = 0;
    for (let k = 0; k < 2 * HALF; k++) {
      const x = k - (HALF - 1) - phase / PHASES;               // distance from the point to sample k
      const u = x / (HALF + 1);
      const w = bessel(SHAPE * Math.sqrt(1 - u * u)) / bessel(SHAPE);
      row[k] = Math.sin(Math.PI * x) / (Math.PI * x) * w;      // x is never a whole number here
      sum += row[k];
    }
    for (let k = 0; k < 2 * HALF; k++) row[k] /= sum;
    rows.push(row);
  }
  return rows;
})();
// The curve can never be higher than this many times the loudest sample near it.
const OVERSHOOT = Math.max(...WEIGHTS.map(row => row.reduce((a, v) => a + Math.abs(v), 0)));

function createLimiter(sampleRate) {
  const look = Math.max(48, Math.round(sampleRate * 0.0015));
  const span = look + 1;
  const latency = HALF + look;
  const size = latency + 2 * HALF + 1;
  const release = 1 - Math.exp(-1 / (sampleRate * RELEASE_SECONDS));
  const quiet = TARGET / OVERSHOOT;
  const held = [new Float64Array(size), new Float64Array(size)];
  const need = new Float64Array(span), ease = new Float64Array(span);
  let at, mark, between, envelope, sinceLoud, sinceNeed, sinceEase, lowest, stereo;

  function reset() {
    held[0].fill(0); held[1].fill(0); need.fill(1); ease.fill(1);
    at = mark = 0; stereo = false; between = 0; envelope = 1; lowest = 1;
    sinceLoud = sinceNeed = sinceEase = size;
  }

  function highest(channels) {               // between sample c and c + 1, c = the newest minus HALF
    let top = 0;
    for (let ch = 0; ch < channels; ch++) {
      const data = held[ch];
      for (let p = 0; p < WEIGHTS.length; p++) {
        const row = WEIGHTS[p];
        let sum = 0, i = (at - 2 * HALF + 1 + size) % size;
        for (let k = 0; k < 2 * HALF; k++) { sum += row[k] * data[i]; if (++i === size) i = 0; }
        if (Math.abs(sum) > top) top = Math.abs(sum);
      }
    }
    return top;
  }

  function process(left, right) {
    const channels = right ? 2 : 1;
    if (stereo && !right) held[1].fill(0);   // or what was still waiting there would come out, too loud, when the right side is back
    stereo = channels === 2;
    for (let n = 0; n < left.length; n++) {
      let loud = 0;
      for (let ch = 0; ch < channels; ch++) {
        const v = ch ? right[n] : left[n];
        held[ch][at] = Number.isFinite(v) ? v : 0;
        loud = Math.max(loud, Math.abs(held[ch][at]));
      }
      sinceLoud = loud > quiet ? 0 : sinceLoud + 1;
      const before = between;
      between = sinceLoud < 2 * HALF ? highest(channels) : 0;
      const c = (at - HALF + size) % size;
      const level = Math.max(before, between, Math.abs(held[0][c]), channels === 2 ? Math.abs(held[1][c]) : 0);

      // The gain this sample needs, held for the look-ahead, let go slowly, then averaged so it never jumps.
      const wanted = level > TARGET ? TARGET / level : 1;
      need[mark] = wanted;
      sinceNeed = wanted < 1 ? 0 : sinceNeed + 1;
      let hold = 1;
      if (sinceNeed < span) for (let i = 0; i < span; i++) if (need[i] < hold) hold = need[i];
      envelope += (1 - envelope) * release;
      if (envelope > 0.999999) envelope = 1;
      if (hold < envelope) envelope = hold;
      ease[mark] = envelope;
      if (++mark === span) mark = 0;
      sinceEase = envelope < 1 ? 0 : sinceEase + 1;
      let gain = 1;
      if (sinceEase < span) {
        gain = 0;
        for (let i = 0; i < span; i++) gain += ease[i];
        gain /= span;
      }
      if (gain < lowest) lowest = gain;
      const o = (at - latency + size) % size;
      left[n] = held[0][o] * gain;
      if (right) right[n] = held[1][o] * gain;
      if (++at === size) at = 0;
    }
  }

  reset();
  return { latency, process, reset, get mostReducedDb() { return 20 * Math.log10(lowest); } };
}

// A whole finished sound, in place and without the delay. Returns the most it was turned down, in dB.
function limitWhole(sampleRate, left, right, checkpoint = () => {}) {
  const limiter = createLimiter(sampleRate), wait = limiter.latency, block = 4096;
  for (let from = 0; from < left.length + wait; from += block) {
    checkpoint();
    const n = Math.min(block, left.length + wait - from);
    const parts = [left, right].map(data => {
      if (!data) return null;
      const part = new Float32Array(n);
      part.set(data.subarray(from, Math.min(from + n, data.length)));
      return part;
    });
    limiter.process(parts[0], parts[1]);
    // What comes out belongs `wait` samples earlier, over sound that has already been read.
    [left, right].forEach((data, ch) => {
      if (!data) return;
      const skip = Math.max(0, wait - from);
      if (skip < n) data.set(parts[ch].subarray(skip), from + skip - wait);
    });
  }
  return limiter.mostReducedDb;
}

// The highest point of the curve through the samples of a whole sound, in dB. For reports and tests.
function truePeakDb(left, right, points = 16) {
  const reach = 64, rows = [], most = new Float64Array(reach);
  for (let p = 1; p < points; p++) {
    const row = new Float64Array(reach);
    for (let k = 0; k < reach; k++) {
      const x = k - 31 - p / points;
      row[k] = Math.sin(Math.PI * x) / (Math.PI * x) * (0.5 + 0.5 * Math.cos(Math.PI * x / 33));
      most[k] = Math.max(most[k], Math.abs(row[k]));
    }
    rows.push(row);
  }
  let top = 0;
  for (const data of right ? [left, right] : [left]) for (const v of data) top = Math.max(top, Math.abs(v));
  for (const data of right ? [left, right] : [left]) {
    for (let i = -reach / 2; i < data.length + reach / 2 - 1; i++) {     // the curve also rises before the first and after the last sample
      const from = Math.max(0, 31 - i), to = Math.min(reach, data.length - i + 31);
      let could = 0;                         // no point between these two samples can be higher than this
      for (let k = from; k < to; k++) could += most[k] * Math.abs(data[i + k - 31]);
      if (could <= top) continue;
      for (const row of rows) {
        let sum = 0;
        for (let k = from; k < to; k++) sum += data[i + k - 31] * row[k];
        top = Math.max(top, Math.abs(sum));
      }
    }
  }
  return 20 * Math.log10(Math.max(top, 1e-12));
}

module.exports = { createLimiter, limitWhole, truePeakDb, CEILING_DB };
