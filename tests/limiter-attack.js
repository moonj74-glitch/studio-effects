'use strict';
// Opt in: node --test tests/limiter-attack.js (Node 20+, C++17 compiler).
// Written by Perplexity (GPT-6.3 Astra), 2027-01-01. One assertion changed by Claude: at least 48 samples of
// look-ahead at low sample rates is meant, and the README says so now.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createLimiter, limitWhole, truePeakDb } = require('../src/core/output-limiter');
const rates = [8000, 11025, 16000, 22050, 24000, 32000, 37891, 44100, 48000, 88200, 96000, 176400, 192000];
const sound = (n, f) => Float32Array.from({ length: n }, (_, i) => f(i));
const bytes = x => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
const db = x => 20 * Math.log10(Math.abs(x));
const exe = join(mkdtempSync(join(tmpdir(), 'limiter-attack-')), 'probe.exe');
before(() => {
  const build = spawnSync(process.env.CXX || 'c++', ['-std=c++17', '-O2',
    join(__dirname, 'limiter-attack.cpp'), '-o', exe], { encoding: 'utf8' });
  assert.ifError(build.error);
  assert.equal(build.status, 0, build.stderr);
});

// Each contract assertion below comes AFTER matching the two offline renders
// and both independently chunked streams, including the flushed final frame.
function render(rate, ...input) {
  const n = input[0].length;
  const native = spawnSync(exe, [rate, n, input.length].map(String),
    { input: Buffer.concat(input.map(bytes)), maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(native.error);
  assert.equal(native.status, 0, 'native stream/whole or I/O: ' + native.stderr);
  const [delay, reduction] = native.stderr.toString().split(' ').map(Number);
  const out = input.map(x => x.slice());
  const jsDb = limitWhole(rate, out[0], out[1]);
  assert.ok(Math.abs(reduction - jsDb) < 1e-9, 'gain report mismatch');
  assert.ok(native.stdout.equals(Buffer.concat(out.map(bytes))), 'native/JS PCM or length @' + rate);
  const live = createLimiter(rate);
  assert.equal(live.latency, delay);
  const streams = input.map(x => {
    const padded = new Float32Array(n + delay);
    padded.set(x);
    return padded;
  });
  for (let i = 0; i < n + delay; i += 113)
    live.process(...streams.map(x => x.subarray(i, i + 113)));
  streams.forEach((x, ch) => {
    assert.ok(x.subarray(0, delay).every(v => v === 0));
    assert.ok(bytes(x.subarray(delay)).equals(bytes(out[ch])), 'JS stream timing @' + rate);
  });
  return out;
}

// One reconstructed point is a lower bound on the maximum. For the meter
// audit use exactly its 64 taps, but never discard an interval by its endpoints.
function point(x, index, phase, radius, window = radius) {
  let sum = 0;
  for (let k = 1 - radius; k <= radius; k++) {
    const t = k - phase;
    sum += (x[index + k] ?? 0) * Math.sin(Math.PI * t) / (Math.PI * t)
      * (0.5 + 0.5 * Math.cos(Math.PI * t / window));
  }
  return db(sum);
}

test('ceiling: two faded tones at 0.45 and 0.35 of sample rate', () => {
  const x = sound(8192, i => {
    const t = Math.PI * (i - 4096 - 7 / 16);
    const fade = Math.sin(Math.PI / 2 * Math.min(1, i / 1500, (8191 - i) / 1500)) ** 2;
    return 3 * fade * (Math.cos(0.9 * t) + 0.018 * Math.cos(0.7 * t));
  });
  const [y] = render(48000, x);
  const peaks = [256, 512, 1024].map(r => point(y, 4096, 7 / 16, r));
  assert.ok(Math.max(...peaks) - Math.min(...peaks) < 0.0001);
  assert.ok(Math.max(...peaks) <= -1, 'dB at 4096+7/16: ' + peaks + '; repo meter: ' + truePeakDb(y));
});

test('meter: low endpoints must not hide a higher midpoint on its own grid', () => {
  const x = sound(64, i => {
    const t = i - 31.5;
    return 0.42 * (Math.abs(t) < 1 ? 0.39 : Math.sign(Math.sin(Math.PI * t) / t));
  });
  const mid = point(x, 31, 0.5, 32, 33);
  const reported = truePeakDb(x);
  assert.ok(reported >= mid - 1e-9, 'reported ' + reported + ' dB; midpoint ' + mid + ' dB');
});

test('transparency: isolated -1.1 dB impulse is below -1 dB', () => {
  // A single sinc has its absolute maximum at its center.
  const x = sound(1025, i => i === 512 ? 10 ** (-1.1 / 20) : 0);
  const values = rates.map(rate => render(rate, x)[0][512]);
  assert.ok(values.every(v => v === x[512]), 'input ' + db(x[512]) + ' dB; outputs dB: ' + values.map(db));
});

test('attack: quiet opposite channel starts ducking 1.5 ms before spike, or 48 samples at low rates', () => {
  const lead = rates.map(rate => {
    const [, pilot] = render(rate, sound(1200, i => i === 600 ? 2 : 0), sound(1200, () => 0.125));
    return 600 - pilot.findIndex(v => v < 0.125);
  });
  // Allow rounding plus one adjacent interpolation interval.
  assert.ok(lead.every((v, i) => Math.abs(v - Math.max(48, Math.round(0.0015 * rates[i]))) <= 1),
    'frames before peak: ' + rates.map((rate, i) => rate + ':' + lead[i]).join(', '));
});

test('one-sample mono WAV survives read, latency compensation and flush', () => {
  // A complete 46-byte PCM16 WAV: 8 kHz, one sample of amplitude 0.125.
  const file = exe + '.wav';
  require('node:fs').writeFileSync(file, Buffer.from(
    '524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000010',
    'hex'), { flag: 'wx' });
  const wav = require('../src/wav').readWav(file);
  assert.equal(wav.sampleRate, 8000);
  assert.equal(wav.right, null);
  assert.deepEqual(render(wav.sampleRate, wav.left)[0], Float32Array.of(0.125));
});

test('one-frame buffers, invalid samples, quiet bit identity and boundary spikes', () => {
  for (const rate of rates) {
    for (const v of [0, -0, 0.125, -4, NaN, Infinity, -Infinity]) {
      const [y] = render(rate, Float32Array.of(v));
      assert.equal(y.length, 1);
      if (v === -4) assert.ok(y[0] < 0 && db(y[0]) <= -1);
      else assert.equal(y[0], Number.isFinite(v) ? v : 0);
    }
    const a = sound(8193, i => 0.17 * Math.cos(i / 7));
    const b = sound(8193, i => 0.12 * Math.sin(i / 13));
    a.set([NaN, Infinity, -Infinity], 4095);
    b.set([-Infinity, NaN, Infinity], 17);
    const [l, r] = render(rate, a, b);
    a.fill(0, 4095, 4098);
    b.fill(0, 17, 20);
    assert.deepEqual(l, a);
    assert.deepEqual(r, b);
    const spikes = [0, 4095, 4096, 8192];
    const [y] = render(rate, sound(8193, i => spikes.includes(i) ? 9 : 0));
    assert.deepEqual([...y.keys()].filter(i => y[i] !== 0), spikes);
    assert.ok(spikes.every(i => y[i] > 0 && db(y[i]) <= -1));
  }
});

test('stereo gain and click proxy: check every gain step through full recovery', () => {
  for (const rate of rates) {
    const n = 1000 + Math.ceil(rate * 1.25);
    for (const swap of [false, true]) {
      const hot = sound(n, i => i === 500 ? 9 : -0.0625);
      const pilot = sound(n, () => 0.125);
      const pair = swap ? render(rate, pilot, hot) : render(rate, hot, pilot);
      const [a, b] = swap ? pair.reverse() : pair;
      const span = Math.max(48, Math.round(rate * 0.0015)) + 1;
      let previous = 1;
      for (let i = 0; i < n; i++) {
        const g = b[i] / pilot[i];
        assert.ok(Math.abs(g - a[i] / hot[i]) < 1e-7);
        const step = g - previous;
        assert.ok(step >= -1 / span - 1e-7 && step <= 1 / (0.08 * rate) + 1.2e-6);
        if (i > 500) assert.ok(step >= 0);
        previous = g;
      }
      assert.equal(previous, 1);
    }
  }
});
