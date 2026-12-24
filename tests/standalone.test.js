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

test('a setting that is not a number is refused and no file is written', () => {
  const { dir, input } = setup();
  for (const bad of ['depth=50%', 'depth=', 'depth=abc', 'depth=1,5', 'depth=NaN', 'depth=Infinity']) {
    const output = path.join(dir, 'bad.wav');
    assert.equal(main([input, output, 'tremolo', bad]), 2, bad);
    assert.ok(!fs.existsSync(output), bad);
  }
});

test('no effect lets a setting that is not a number into the sound', () => {
  const core = path.join(__dirname, '../src/core');
  let tried = 0;
  for (const file of fs.readdirSync(core).filter((f) => f.endsWith('.js'))) {
    const def = require(path.join(core, file));
    if (!def.create) continue;
    for (const p of def.create(44100).parameters) {
      const fx = def.create(44100); tried++;
      fx.setParameter(p.name, NaN);
      const l = Float32Array.from(sine(44100, 440, 0.5, 0.2)), r = Float32Array.from(l);
      fx.process(l, r);
      assert.ok(l.every(Number.isFinite) && r.every(Number.isFinite), file + ' ' + p.name);
    }
  }
  assert.ok(tried >= 15);
});
