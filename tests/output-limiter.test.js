'use strict';
// The safety limiter that comes after every effect. Made-up sounds only.
// Claude (claude-opus-5-6), 2027-01-01.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createLimiter, limitWhole, truePeakDb } = require('../src/core/output-limiter');
const { defs } = require('../src/core');
const { readWav, writeWav } = require('../src/wav');

const CLI = path.join(__dirname, '..', 'src', 'standalone.js');
const NATIVE = name => path.join(__dirname, '..', 'native', 'build', 'Release', name + '.exe');
const sound = (n, f) => Float32Array.from({ length: n }, (_, i) => f(i));
// The same numbers every time: no test may pass by luck.
const dice = seed => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const same = (a, b) => assert.deepEqual(Buffer.from(a.buffer), Buffer.from(b.buffer));

for (const sr of [8000, 44100, 48000, 96000]) test(`hard sounds stay at or under -1 dB true peak @${sr}`, () => {
  const n = Math.round(sr * 0.15), roll = dice(7), rest = 400;
  const shapes = {
    sine: i => 4 * Math.sin(2 * Math.PI * 997 * i / sr),
    'peaks between the samples': i => 1.2 * Math.sin(Math.PI / 2 * i + Math.PI / 4),
    bass: i => 6 * Math.sin(2 * Math.PI * 45 * i / sr),
    noise: () => 6 * (roll() * 2 - 1),
    bursts: i => (i % 2000 < 60 ? 8 : 0.1) * Math.sin(0.7 * i),
    clicks: i => i % 1500 === 500 ? 9 : 0,
    top: i => 3 * Math.sin(2 * Math.PI * 0.45 * i),
    square: i => 3 * Math.sign(Math.sin(2 * Math.PI * 220.3 * i / sr)),
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const data = sound(n + rest, i => i < n ? shape(i) : 0);
    const turnedDown = limitWhole(sr, data, null);
    assert.equal(data.length, n + rest);
    const peak = truePeakDb(data, null);
    assert.ok(peak <= -1, `${name}: ${peak.toFixed(3)} dB`);
    assert.ok(turnedDown < 0, name);
  }
});

test('sound under the ceiling is not changed by a single bit', () => {
  const left = sound(20000, i => 0.6 * Math.sin(i * 0.05) + 0.2 * Math.sin(i * 1.3)), right = sound(20000, i => 0.5 * Math.cos(i * 0.02));
  const l = left.slice(), r = right.slice();
  assert.equal(limitWhole(44100, l, r), 0);
  same(l, left); same(r, right);
  const silent = new Float32Array(3000);
  limitWhole(44100, silent, null);
  same(silent, new Float32Array(3000));
});

test('both sides are turned down together, so nothing moves in the stereo picture', () => {
  const left = sound(12000, i => 3 * Math.sin(i * 0.07)), right = sound(12000, i => 0.3 * Math.sin(i * 0.07));
  limitWhole(44100, left, right);
  for (let i = 0; i < left.length; i++) assert.ok(Math.abs(left[i] - 10 * right[i]) < 1e-5);
});

test('it lets go again after a loud moment', () => {
  const quiet = i => 0.25 * Math.sin(i * 0.05);
  const data = sound(88200, i => i > 4000 && i < 4200 ? 20 * quiet(i) : quiet(i));
  limitWhole(44100, data, null);
  for (let i = 66000; i < 88200; i++) assert.equal(data[i], Math.fround(quiet(i)));
  for (let i = 0; i < 3800; i++) assert.equal(data[i], Math.fround(quiet(i)));
});

test('the size of the blocks makes no difference, and a damaged sample does not spread', () => {
  const make = () => sound(9000, i => i === 4000 ? NaN : i === 5000 ? Infinity : 2 * Math.sin(i * 0.3));
  const once = make(), pieces = make(), a = createLimiter(48000), b = createLimiter(48000);
  a.process(once, null);
  for (let i = 0; i < pieces.length; i += 37) b.process(pieces.subarray(i, i + 37), null);
  same(once, pieces);
  assert.ok(once.every(Number.isFinite));
});

// What the reviewers found: an effect turned all the way up could go far over full scale.
function settings(definition) {
  const roll = dice(definition.id.length * 31), { parameters } = definition.create(44100);
  const pick = f => parameters.map(p => [p.name, f(p)]);
  return [pick(p => p.max), pick(p => p.min), ...Array.from({ length: 4 }, () => pick(p => p.min + roll() * (p.max - p.min)))];
}
for (const definition of defs) test(`${definition.id}: every extreme setting comes out safe`, () => {
  for (const chosen of settings(definition)) {
    const roll = dice(3), fx = definition.create(44100);
    for (const [name, value] of chosen) fx.setParameter(name, value);
    const n = 8000, tail = Math.min(fx.tailSamples, 8000);
    const make = f => sound(n + tail + 200, i => i < n ? f(i) : 0);
    const left = make(i => 0.9 * Math.sin(i * 0.011) * (i % 2000 < 900 ? 1 : 0.2) + 0.09 * (roll() * 2 - 1)), right = make(i => 0.95 * Math.sin(i * 0.3));
    fx.process(left, right);
    left.fill(0, n + tail); right.fill(0, n + tail);
    limitWhole(44100, left, right);
    const peak = truePeakDb(left, right);
    assert.ok(peak <= -1, `${JSON.stringify(chosen)}: ${peak.toFixed(3)} dB`);
  }
});

function folder() { return fs.mkdtempSync(path.join(os.tmpdir(), 'se-limiter-')); }
const hot = ['eq', 'lowGainDb=18', 'midGainDb=18', 'highGainDb=18'];

test('the command uses it, says so, and leaves it out when asked', () => {
  const dir = folder(), input = path.join(dir, 'in.wav');
  writeWav(input, 44100, sound(9000, i => i < 8600 ? 0.9 * Math.sin(i * 0.02) : 0), null);
  const run = (name, ...more) => {
    const r = spawnSync(process.execPath, [CLI, input, path.join(dir, name), ...hot, ...more], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return { report: JSON.parse(r.stdout), wav: readWav(path.join(dir, name)) };
  };
  const safe = run('safe.wav'), bare = run('bare.wav', 'safety=off');
  assert.ok(truePeakDb(safe.wav.left, null) <= -1);
  assert.equal(safe.wav.left.length, bare.wav.left.length);
  assert.ok(safe.report.safetyLimiter.on && safe.report.safetyLimiter.mostReducedDb < -10);
  assert.ok(truePeakDb(bare.wav.left, null) > 10);
  assert.deepEqual(bare.report.safetyLimiter, { on: false, ceilingDbTruePeak: -1, mostReducedDb: 0 });
  assert.equal(safe.report.params.safety, undefined);
});

for (const [name, effect] of [['se-effects-standalone', hot], ['se-standalone', ['tremolo', 'depth=0.2']]])
  test(`the C++ runner ${name} gives the same sound`, { skip: !fs.existsSync(NATIVE(name)) && 'native runner not built' }, () => {
    for (const stereo of [true, false]) {
      const dir = folder(), input = path.join(dir, 'in.wav'), roll = dice(5);
      const loud = effect === hot ? 0.9 : 3;
      writeWav(input, 48000, sound(9000, i => loud * Math.sin(i * 0.02) + 0.05 * roll()), stereo ? sound(9000, i => loud * Math.sin(i * 0.31)) : null);
      const js = path.join(dir, 'js.wav'), cpp = path.join(dir, 'cpp.wav');
      const a = spawnSync(process.execPath, [CLI, input, js, ...effect], { encoding: 'utf8' });
      const b = spawnSync(NATIVE(name), [input, cpp, ...effect], { encoding: 'utf8' });
      assert.equal(a.status, 0, a.stderr); assert.equal(b.status, 0, b.stderr);
      const x = readWav(js), y = readWav(cpp);
      for (const side of stereo ? ['left', 'right'] : ['left']) {
        assert.equal(x[side].length, y[side].length);
        for (let i = 0; i < x[side].length; i++) assert.ok(Math.abs(x[side][i] - y[side][i]) < 2e-5, `${side} ${i}`);
      }
      const [p, q] = [JSON.parse(a.stdout), JSON.parse(b.stdout)].map(r => r.safetyLimiter);
      assert.ok(p.on && q.on && p.mostReducedDb < -3 && Math.abs(p.mostReducedDb - q.mostReducedDb) < 1e-4);
    }
  });

test('a right side that goes away and comes back never brings an old sound with it', () => {
  // GPT, 2027-01-01: after 64 samples without it, an old right-hand sound came out at +12 dB.
  for (const gap of [1, 16, 64, 199]) {
    const fx = createLimiter(48000), right = new Float32Array(256);
    fx.process(Float32Array.of(0), Float32Array.of(4));
    fx.process(new Float32Array(gap), null);
    fx.process(new Float32Array(256), right);
    assert.ok(right.every(v => v === 0), 'after ' + gap);
  }
});
