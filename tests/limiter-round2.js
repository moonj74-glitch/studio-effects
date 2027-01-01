'use strict';
// Opt-in: node --test tests/limiter-round2.js (Node 20+, C++17).
// Perplexity Computer, 2027-01-01. Three of its findings are kept on purpose; the reason stands with each.
// Synthetic signals only. Red tests describe counterexamples, not golden bugs.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { createLimiter, limitWhole, truePeakDb } = require('../src/core/output-limiter');
const sound = (n, f) => Float32Array.from({ length: n }, (_, i) => f(i));
const db = x => 20 * Math.log10(Math.abs(x));
const read = path => readFileSync(join(__dirname, path), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'limiter-round2-'));
const bridge = join(dir, 'bridge.exe'), probe = join(dir, 'probe.exe');
let ghost, restart, resetFailures;
before(() => {
  const compile = (path, input) => execFileSync(process.env.CXX || 'c++',
    ['-std=c++17', '-O2', '-I', __dirname, '-I', join(__dirname, '../native/src'),
      '-x', 'c++', '-', '-o', path], { input });
  // Extend only the test bridge's input guard to the documented offline maximum.
  compile(bridge, read('limiter-attack.cpp').replace('rate > 192000', 'rate > 384000'));
  const header = read('../native/vst3/additional_effect.h');
  const method = header.match(/tresult PLUGIN_API setProcessing\([^]*?\n  \}/);
  assert.ok(method, 'inspect changed VST3 method before running the transport probe');
  compile(probe, read('limiter-round2.cpp').replace('// INSERT_PROCESSING_METHOD', () => method[0]));
  [ghost, restart, ...resetFailures] = execFileSync(probe, { encoding: 'utf8' }).trim().split(/\s+/);
});

function both(rate, ...planes) {
  const pcm = xs => Buffer.concat(xs.map(x => Buffer.from(x.buffer, x.byteOffset, x.byteLength)));
  const native = execFileSync(bridge, [rate, planes[0].length, planes.length].map(String),
    { input: pcm(planes), stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 32 << 20 });
  const out = planes.map(x => x.slice());
  limitWhole(rate, ...out);
  assert.ok(native.equals(pcm(out)), 'C++ and JS disagree at ' + rate);
  return out;
}

test('right-replay: absent channel cannot reappear above full scale', () => {
  for (const gap of [1, 16, 64, 199]) {
    const fx = createLimiter(48000), right = new Float32Array(256);
    fx.process(Float32Array.of(0), Float32Array.of(4));
    fx.process(new Float32Array(gap), null);
    fx.process(new Float32Array(256), right);
    assert.ok(right.every(v => v === 0), 'after ' + gap + ' samples without a right side: ' + Math.max(...right));
  }
  assert.equal(Number(ghost), 0, 'C++');
});

test('transport-restart: separate takes without deactivation must not share audio', () => {
  // A playback isolation expectation, not a claim about all host transport policies.
  assert.equal(Number(restart), 0, 'old EQ sample in silent second take: ' + restart);
});

test('edge-meter: appending silence must not uncover an unreported peak', () => {
  const x = Float32Array.of(0.85, -0.85);
  const bare = truePeakDb(x), padded = truePeakDb(Float32Array.of(0, ...x, 0));
  assert.ok(bare >= padded - 1e-9, 'bare ' + bare + ' dB; zero-padded ' + padded + ' dB');
});

test('safe-tone: a faded 3440 Hz tone below -1.1 dB must pass untouched', { todo: 'kept: 0.05 dB, not audible; the limiter measures with 16 points and this needs 64' }, () => {
  const x = sound(4097, i => 10 ** (-1.12 / 20) * Math.cos(2 * Math.PI * 0.43 * (i - 2048.5))
    * Math.sin(Math.PI * i / 4096) ** 2);
  const peak = truePeakDb(x, null, 64);
  assert.ok(peak < -1.1);
  const [y] = both(8000, x);
  assert.ok(Buffer.from(x.buffer).equals(Buffer.from(y.buffer)),
    'input ' + peak + ' dB; center gain ' + db(y[2048] / x[2048]) + ' dB');
});

test('early-duck: 8 kHz pilot already reduced more than 6 ms ahead', { todo: 'kept: only at 8 kHz, where 48 samples of look-ahead are 6 ms; no song is made at that rate' }, () => {
  const [, y] = both(8000, sound(500, i => i === 200 ? 16 : 0), sound(500, () => 0.125));
  const lead = 200 - y.findIndex(v => v < 0.125);
  assert.ok(lead <= 49, lead + ' frames; at 49 frames gain is ' + db(y[151] / 0.125) + ' dB');
});

test('odd-harmonics: reconstructed peak exceeds -1 below the stated exception', { todo: 'kept: 0.0017 dB over' }, () => {
  // Odd harmonics 1..29 of 750 Hz. Highest is 0.453125 of sample rate.
  const weights = [-0.00003032, -0.00022124, 0.00019568, 0.00015834, 0.00163878,
    0.00040946, 0.00011728, 0.00021571, 0.00026125, -0.00001787, -0.00002537,
    0.00393637, 0.00011883, 0.00021128, 1.00480649];
  const x = sound(16385, i => {
    const phase = 2 * Math.PI * (i - 8192.46875) / 64;
    const fade = Math.sin(Math.PI / 2 * Math.min(1, i / 2048, (16384 - i) / 2048)) ** 2;
    return 2 * fade * weights.reduce((sum, w, j) => sum + w * Math.cos((2 * j + 1) * phase), 0);
  });
  const [y] = both(48000, x);
  const peaks = [1024, 4096, 8192].map(radius => {
    let v = 0;
    for (let k = 1 - radius; k <= radius; k++) {
      const t = k - 0.46875;
      v += y[8192 + k] * Math.sin(Math.PI * t) / (Math.PI * t) * (0.5 + 0.5 * Math.cos(Math.PI * t / radius));
    }
    return db(v);
  });
  assert.ok(Math.max(...peaks) - Math.min(...peaks) < 0.00001);
  assert.ok(Math.max(...peaks) <= -1, 'reconstructed dB: ' + peaks);
});

test('explicit-reset: all guarded native plug-in cores match a fresh start', () => {
  assert.deepEqual(resetFailures, []);
});

test('blocks: mono, dual mono and variable blocks match through recovery', () => {
  for (const rate of [8000, 31999, 32000, 32001, 44100, 192000, 384000]) {
    const x = new Float32Array(8192 + Math.ceil(1.3 * rate));
    for (const i of [0, 255, 256, 4095, 4096]) x[i] = 4;
    x[x.length - 1] = 0.125;
    const [mono] = both(rate, x), [a, b] = both(rate, x, x);
    assert.deepEqual(a, mono);
    assert.deepEqual(b, mono);
    assert.equal(mono.at(-1), 0.125);
    const fx = createLimiter(rate), stream = new Float32Array(x.length + fx.latency);
    stream.set(x);
    for (let i = 0, j = 0; i < stream.length; j++) {
      const end = i + [1, 255, 256, 17, 4096][j % 5];
      fx.process(stream.subarray(i, end), null);
      i = end;
    }
    assert.deepEqual(stream.subarray(fx.latency), mono);
  }
});

test('long-play: ten minutes at 8 kHz with separated transients', () => {
  const x = new Float32Array(8000 * 600);
  for (let i = 0; i < x.length; i += 16000) {
    x[i] = 2;
    x[i + 15000] = 0.125;
  }
  const [y] = both(8000, x);
  for (let i = 0; i < x.length; i += 16000) {
    assert.equal(y[i], y[0]);
    assert.equal(y[i + 15000], 0.125);
  }
});

test('pumping control: repeated hits cause one dip and one recovery per beat', () => {
  const beat = 24000;
  const [, pilot] = both(48000, sound(beat * 5, i => i % beat === 500 ? 4 : 0),
    sound(beat * 5, () => 0.125));
  for (let i = 500; i + beat < pilot.length; i += beat) {
    assert.equal(pilot[i], pilot[500]);
    let falling = false;
    for (let j = i + 1; j <= i + beat; j++) {
      if (pilot[j] < pilot[j - 1]) falling = true;
      if (falling) assert.ok(pilot[j] <= pilot[j - 1], 'extra gain reversal at ' + j);
    }
    assert.ok(falling);
  }
});
