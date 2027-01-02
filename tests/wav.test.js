'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readWav, writeWav } = require('../src/wav');
const { sine, peak } = require('./helpers');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'studio-effects-wav-'));
}

test('float32 stereo WAV round-trips sample-exactly', () => {
  const dir = tempDir();
  const file = path.join(dir, 'stereo.wav');
  const sr = 48000;
  const left = sine(sr, 440, 0.1, 0.5);
  const right = sine(sr, 880, 0.1, 0.25);
  writeWav(file, sr, left, right);
  const back = readWav(file);
  assert.equal(back.sampleRate, sr);
  assert.equal(back.left.length, left.length);
  assert.ok(back.right);
  for (let i = 0; i < left.length; i++) {
    assert.ok(Math.abs(back.left[i] - left[i]) < 1e-6, `left[${i}]`);
    assert.ok(Math.abs(back.right[i] - right[i]) < 1e-6, `right[${i}]`);
  }
});

test('mono WAV round-trips with right = null', () => {
  const dir = tempDir();
  const file = path.join(dir, 'mono.wav');
  const left = sine(44100, 220, 0.05, 0.4);
  writeWav(file, 44100, left, null);
  const back = readWav(file);
  assert.equal(back.right, null);
  assert.equal(back.left.length, left.length);
  assert.ok(Math.abs(peak(back.left) - 0.4) < 1e-3);
});

test('writeWav refuses to overwrite an existing file', () => {
  const dir = tempDir();
  const file = path.join(dir, 'exists.wav');
  const left = sine(48000, 440, 0.01, 0.5);
  writeWav(file, 48000, left, null);
  assert.throws(() => writeWav(file, 48000, left, null), /refusing to overwrite/);
});

test('a name that another window saves meanwhile is refused in plain words', () => {
  const file = path.join(tempDir(), 'race.wav');
  let other = false;
  const meanwhile = last => { if (last && !other) { other = true; fs.writeFileSync(file, 'theirs'); } };
  assert.throws(() => writeWav(file, 48000, sine(48000, 440, 0.01, 0.5), null, meanwhile), /another window saved this name first/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'theirs');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['race.wav']);
});

test('readWav reads 16-bit PCM produced by an external tool shape', () => {
  // Hand-build a minimal 16-bit PCM mono WAV buffer.
  const sr = 8000, frames = 8;
  const dataSize = frames * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < frames; i++) buf.writeInt16LE(i === 0 ? 16384 : 0, 44 + i * 2);
  const dir = tempDir();
  const file = path.join(dir, 'pcm16.wav');
  fs.writeFileSync(file, buf);
  const back = readWav(file);
  assert.equal(back.sampleRate, sr);
  assert.equal(back.left.length, frames);
  assert.ok(Math.abs(back.left[0] - 0.5) < 1e-4);
  assert.equal(back.left[1], 0);
});

test('readWav rejects non-WAVE data', () => {
  const dir = tempDir();
  const file = path.join(dir, 'bad.wav');
  fs.writeFileSync(file, Buffer.from('not a wave file at all........'));
  assert.throws(() => readWav(file), /RIFF\/WAVE/);
});
