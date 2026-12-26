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
