'use strict';
// Claude (claude-opus-5-6), 2027-01-01. The fault Perplexity found in the echo was in nine more effects.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { listEffects, getEffect } = require('../src/core/index');
const { writeWav, readWav } = require('../src/wav');

const SR = 44100;
let seed = 1;
const noise = (n, level = 0.3) => Float32Array.from({ length: n }, () => {
  seed = (seed * 16807) % 2147483647;
  return (seed / 1073741824 - 1) * level;
});
const peak = x => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

for (const { id } of listEffects()) {
  test(id + ': the right side comes back without old sound', () => {
    const fx = getEffect(id).create(SR);
    fx.process(noise(SR), noise(SR));
    for (let i = 0; i < 12; i++) fx.process(new Float32Array(SR), null);
    const right = new Float32Array(SR);
    fx.process(new Float32Array(SR), right);
    assert.ok(peak(right) < 1e-4, 'old sound: ' + peak(right));
  });
}

test('EQ: no setting that jumps can make it run away', () => {
  for (const name of ['lowFreqHz', 'midFreqHz', 'highFreqHz', 'midQ', 'midGainDb', 'lowGainDb', 'highGainDb'])
    for (const size of [1, 7, 32, 64, 256]) {
      const fx = getEffect('eq').create(SR);
      for (const g of ['lowGainDb', 'midGainDb', 'highGainDb']) fx.setParameter(g, 18);
      fx.setParameter('midQ', 10);
      const p = fx.parameters.find(x => x.name === name);
      let top = 0;
      for (let i = 0; i < 3000; i++) {
        fx.setParameter(name, i % 2 ? p.min : p.max);
        const x = i < 100 ? noise(size, 0.1) : new Float32Array(size);
        fx.process(x, null);
        top = Math.max(top, peak(x));
        assert.ok(x.every(Number.isFinite));
      }
      assert.ok(top < 10, name + ' every ' + size + ' samples: ' + top);
    }
});

test('EQ: after a change it sounds like an EQ that was always set that way, and the change does not click', () => {
  const tone = Float32Array.from({ length: SR * 2 }, (_, n) => 0.2 * Math.sin(2 * Math.PI * 200 * n / SR));
  const moved = getEffect('eq').create(SR), still = getEffect('eq').create(SR);
  const set = (fx, k) => { fx.setParameter('lowGainDb', 6 * k); fx.setParameter('midGainDb', -9 * k); fx.setParameter('highFreqHz', 3000); fx.setParameter('highGainDb', 4 * k); };
  const a = tone.slice(), b = tone.slice();
  moved.process(a.subarray(0, SR), null);
  set(moved, 1); set(still, 1);
  moved.process(a.subarray(SR), null);
  still.process(b, null);
  let far = 0, step = 0;
  for (let i = SR + SR / 2; i < a.length; i++) far = Math.max(far, Math.abs(a[i] - b[i]));
  for (let i = SR - 10; i < SR + 1000; i++) step = Math.max(step, Math.abs(a[i] - a[i - 1]));
  assert.ok(far < 1e-6, 'difference ' + far);
  assert.ok(step < 0.02, 'jump ' + step);
});

test('echo: after a new time the repeat comes at exactly that time', () => {
  const fx = getEffect('delay').create(SR);
  for (const [k, v] of [['timeMs', 100], ['mix', 1], ['feedback', 0]]) fx.setParameter(k, v);
  fx.process(new Float32Array(1000), null);
  fx.setParameter('timeMs', 200);
  fx.process(new Float32Array(1000), null);
  const x = new Float32Array(SR); x[0] = 0.5;
  fx.process(x, null);
  assert.equal(x[SR / 5], 0.5);
  assert.equal(x.filter(v => v !== 0).length, 1);
});

test('an empty recording stays empty in the Windows runners too', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(__dirname, '..', 'native', 'build', 'Release', 'se-effects-standalone.exe');
  if (!fs.existsSync(exe)) return t.skip('not built');
  const input = path.join(dir, 'in.wav');
  writeWav(input, SR, new Float32Array(0), null);
  for (const id of ['delay', 'reverb', 'eq']) {
    const out = path.join(dir, id + '.wav');
    const run = spawnSync(exe, [input, out, id, 'safety=off'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readWav(out).left.length, 0);
  }
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.endsWith('.part')), []);
});
