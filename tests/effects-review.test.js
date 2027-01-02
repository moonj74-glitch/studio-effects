'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { writeWav, readWav } = require('../src/wav');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'effects-review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('eq_finite_after_automation', () => {
  const eq = require('../src/core/eq').create(44100);
  eq.setParameter('midGainDb', 18);
  eq.setParameter('midQ', 10);
  // A square LFO on mid frequency. One quiet impulse, then silence.
  for (let block = 0; block < 300; block++) {
    eq.setParameter('midFreqHz', block % 2 ? 220 : 1850);
    const samples = new Float32Array(256);
    if (!block) samples[0] = 0.05;
    eq.process(samples, null);
    assert.ok(samples.every(Number.isFinite), 'nonfinite EQ audio at block ' + block);
  }
});

function echo() {
  const fx = require('../src/core/delay').create(96000);
  fx.setParameter('timeMs', 100);
  fx.setParameter('mix', 1);
  fx.setParameter('feedback', 0);
  return fx;
}

test('echo_time_edit_click', () => {
  const fx = echo();
  const tone = Float32Array.from({length: 19201}, (_, n) => 0.4 * Math.cos(Math.PI * n / 96));
  fx.process(tone.subarray(0, 19200), null);
  fx.setParameter('timeMs', 101);
  fx.process(tone.subarray(19200), null);
  // Normal step <= 0.014. Allow more than ten times that for the transition.
  const jump = Math.abs(tone[19200] - tone[19199]);
  assert.ok(jump < 0.15, 'single-sample jump: ' + jump);
});

test('right_echo_after_mono_gap', () => {
  const fx = echo();
  fx.process(Float32Array.of(0), Float32Array.of(0.5));
  fx.process(new Float32Array(96000), null); // one second of mono silence
  const right = new Float32Array(9600);
  fx.process(new Float32Array(9600), right);
  assert.ok(right.every(x => x === 0), '100 ms right echo replayed over a second late');
});

test('empty_take_becomes_silent_render', t => {
  const dir = scratch(t);
  const input = path.join(dir, 'empty.wav'), output = path.join(dir, 'echo.wav');
  writeWav(input, 44100, new Float32Array(0), null);
  const run = spawnSync(process.execPath, [require.resolve('../src/standalone'),
    input, output, 'delay', 'safety=off'], {encoding: 'utf8'});
  assert.ifError(run.error);
  if (run.status === 0) {
    const report = JSON.parse(run.stdout);
    assert.equal(report.inputFrames, 0);
    assert.equal(readWav(output).left.length, 0, 'no input frames, but successful nonempty bounce');
  }
});

// Simulate a competing file replacement at the writer's final checkpoint.
function replaceStage(dir, cancel) {
  const take = path.join(dir, 'other.wav');
  writeWav(take, 96000, Float32Array.of(-0.5), null);
  return committing => {
    if (!committing) return;
    const stage = path.join(dir, fs.readdirSync(dir).find(x => x.endsWith('.part')));
    try {
      fs.renameSync(stage, path.join(dir, 'original-stage'));
      fs.renameSync(take, stage);
    } catch (err) { if (process.platform !== 'win32' || err.code !== 'EBUSY') throw err; } // held: no exchange possible
    if (cancel) throw Error('cancelled');
  };
}

test('wrong_take_published', t => {
  const dir = scratch(t), out = path.join(dir, 'bounce.wav');
  const replace = replaceStage(dir, false);
  try {
    writeWav(out, 96000, Float32Array.of(0.25), null, replace);
  } catch (err) {
    if (!fs.existsSync(out)) return; // refusing publication is safe
    throw err;
  }
  assert.equal(readWav(out).left[0], 0.25);
});

test('cancel_preserves_replacement', t => {
  const dir = scratch(t), out = path.join(dir, 'bounce.wav');
  const replace = replaceStage(dir, true);
  assert.throws(() => writeWav(out, 96000, Float32Array.of(0.25), null, replace), /cancelled/);
  assert.ok(fs.readdirSync(dir).some(name => readWav(path.join(dir, name)).left[0] === -0.5),
    'cancellation removed the unrelated take');
});
