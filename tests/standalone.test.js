'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeWav, readWav } = require('../src/wav');
const { main } = require('../src/standalone');
const { sine } = require('./helpers');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-effects-standalone-'));
  const sr = 44100;
  const t = sine(sr, 440, 0.5, 0.5);
  const input = path.join(dir, 'in.wav');
  writeWav(input, sr, t, Float32Array.from(t));
  return { dir, input, sr, frames: t.length };
}

test('standalone processes a WAV through a core end-to-end', () => {
  const { dir, input } = setup();
  const output = path.join(dir, 'out.wav');
  const code = main([input, output, 'tremolo', 'rate=5', 'depth=1']);
  assert.equal(code, 0);
  const back = readWav(output);
  assert.ok(back.left.length >= 0.5 * 44100);
  // depth=1 tremolo must modulate: short-time RMS varies over the LFO cycle
  const w = 441; // 10 ms
  const rmsOf = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
  let min = Infinity, max = 0;
  for (let p = 0; p + w <= back.left.length; p += w) {
    const r = rmsOf(back.left.subarray(p, p + w));
    if (r < min) min = r;
    if (r > max) max = r;
  }
  assert.ok(max / min > 1.5, `short-time RMS max/min = ${max}/${min}`);
});

test('standalone refuses to overwrite the input file', () => {
  const { input } = setup();
  assert.equal(main([input, input, 'chorus']), 2);
});

test('standalone refuses to overwrite an existing output', () => {
  const { dir, input } = setup();
  const output = path.join(dir, 'out.wav');
  assert.equal(main([input, output, 'chorus']), 0);
  // in-process main() throws; the CLI wrapper catches it and exits 1
  assert.throws(() => main([input, output, 'chorus']), /refusing to overwrite/);
});

test('standalone rejects unknown effect ids and bad params', () => {
  const { dir, input } = setup();
  assert.equal(main([input, path.join(dir, 'a.wav'), 'nonexistent']), 2);
  assert.equal(main([input, path.join(dir, 'b.wav'), 'chorus', 'bogus']), 2);
  assert.throws(() => main([input, path.join(dir, 'c.wav'), 'chorus', 'nosuchparam=1']));
});

test('standalone tail flush extends reverb output beyond input length', () => {
  const { dir, sr, frames } = setup();
  const impulse = path.join(dir, 'imp.wav');
  const il = new Float32Array(frames); il[0] = 0.9;
  writeWav(impulse, sr, il, Float32Array.from(il));
  const output = path.join(dir, 'rev.wav');
  assert.equal(main([impulse, output, 'reverb', 'wet=0.5']), 0);
  const back = readWav(output);
  assert.ok(back.left.length > frames, 'tail samples appended');
});
