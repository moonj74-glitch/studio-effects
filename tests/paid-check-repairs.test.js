'use strict';
// The faults a full code check found on 2026-12-26.
const test = require('node:test');
const assert = require('node:assert/strict');
const { peak, rms } = require('./helpers');

const SR = 44100;
const make = (id, params) => {
  const fx = require('../src/core/' + id).create(SR);
  for (const [k, v] of Object.entries(params)) fx.setParameter(k, v);
  return fx;
};

test('reverb keeps every steady note', () => {
  for (const len of [557, 449, 347, 231]) {
    const fx = make('reverb', { wet: 1, dry: 0 });
    const left = new Float32Array(SR * 4);
    for (let i = 0; i < left.length; i++) left[i] = 0.5 * Math.sin((2 * Math.PI * i) / len);
    const right = left.slice();
    fx.process(left, right);
    const db = 20 * Math.log10(rms(left.subarray(SR * 3)) / rms(right.subarray(SR * 3)));
    assert.ok(Math.abs(db) < 12, `a cycle of ${len} samples: left is ${db.toFixed(1)} dB from right`);
  }
});

test('reverb diffusers did not change its loudness', () => {
  const fx = make('reverb', { wet: 1, dry: 0 });
  const left = new Float32Array(SR * 6);
  for (let i = 0, s = 1; i < left.length; i++) left[i] = 0.25 * (((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1);
  fx.process(left, null);
  const db = 20 * Math.log10(rms(left.subarray(SR * 3)));
  assert.ok(Math.abs(db - -24.06) < 0.5, 'wet level ' + db.toFixed(2) + ' dB');
});

test('overdrive is silent when its input is', () => {
  for (const driveDb of [0, 12, 40]) {
    const fx = make('drive', { driveDb });
    const left = new Float32Array(1024), right = new Float32Array(1024);
    fx.process(left, right);
    fx.reset();
    fx.setParameter('driveDb', 20);
    const again = new Float32Array(1024);
    fx.process(again, null);
    assert.ok(Math.max(peak(left), peak(right), peak(again)) < 1e-6);
  }
});

test('a longer hold does not open a closed gate', () => {
  const fx = make('gate', { holdMs: 500 });
  const quiet = new Float32Array(4410).fill(0.001);
  fx.process(quiet, null);
  assert.ok(quiet[4409] < 0.0001, 'last sample ' + quiet[4409]);
});

test('a hold that is still running may be made longer', () => {
  const fx = make('gate', { holdMs: 200 });
  fx.process(new Float32Array(4410).fill(0.5), null);
  fx.process(new Float32Array(4410).fill(0.001), null); // the hold is counting now
  fx.setParameter('holdMs', 500);
  const quiet = new Float32Array(8820).fill(0.001);
  fx.process(quiet, null);
  assert.ok(quiet[8819] > 0.0009, 'last sample ' + quiet[8819]);
});

test('flanger tail lasts until the feedback has died away', () => {
  for (const feedback of [0, 0.5, -0.95, 0.95]) {
    const fx = make('flanger', { feedback, mix: 1 });
    const hit = new Float32Array(64);
    hit[0] = 1;
    fx.process(hit, null);
    assert.ok(Number.isInteger(fx.tailSamples));
    fx.process(new Float32Array(fx.tailSamples), null);
    const after = new Float32Array(2048);
    fx.process(after, null);
    assert.ok(peak(after) < 0.001, `feedback ${feedback}: ${peak(after)}`);
  }
});

test('flanger tail covers a sound that built up in the feedback', () => {
  const fx = make('flanger', { depth: 1, rate: 0.01, feedback: 0.95, mix: 1 });
  const sine = () => Float32Array.from({ length: SR / 5 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / SR));
  fx.process(sine(), sine());
  fx.process(new Float32Array(fx.tailSamples), new Float32Array(fx.tailSamples));
  const left = new Float32Array(2048);
  const right = new Float32Array(2048);
  fx.process(left, right);
  assert.ok(Math.max(peak(left), peak(right)) < 0.001, `${peak(left)} ${peak(right)}`);
});

test('an empty block does not use up the first drive setting', () => {
  const run = (empty) => {
    const fx = make('drive', { driveDb: 0 });
    if (empty) fx.process(new Float32Array(0), null);
    fx.setParameter('driveDb', 40);
    const x = new Float32Array(64).fill(0.1);
    fx.process(x, null);
    return Array.from(x);
  };
  assert.deepEqual(run(true), run(false));
});

test('flanger tail covers what its feedback filter still holds', () => {
  const fx = make('flanger', { depth: 0, feedback: -0.1, mix: 1 });
  fx.process(new Float32Array(SR).fill(1), null);
  fx.process(new Float32Array(fx.tailSamples), null);
  const after = new Float32Array(2048);
  fx.process(after, null);
  assert.ok(peak(after) < 0.001, String(peak(after)));
});

test('changing the drive of a loud sound does not click', () => {
  const fx = make('drive', { driveDb: 20 });
  const square = () => Float32Array.from({ length: SR / 4 }, (_, i) => (i % 100 < 50 ? 1 : -1));
  fx.process(square(), null);
  const usual = square();
  fx.process(usual, null);
  fx.setParameter('driveDb', 40);
  const after = square();
  fx.process(after, null);
  assert.ok(Math.abs(after[10] - usual[10]) < 0.05, `${usual[10]} became ${after[10]}`);
});

test('reverb does not make a constant offset larger', () => {
  const fx = make('reverb', { roomSize: 1, wet: 1, dry: 0 });
  const left = new Float32Array(SR * 8).fill(0.005);
  fx.process(left, null);
  assert.ok(Math.abs(left[left.length - 1]) < 0.001, String(left[left.length - 1]));
});
