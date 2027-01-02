'use strict';
// Claude Code PC seat (claude-opus-5-6), 2027-01-01. Found by GPT in 32d4b72: a recording swapped in just before the last clean-up was deleted.
// On Windows the unfinished file is now held, so there is no moment left for a swap. Made-up files only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readWav, writeWav } = require('../src/wav');

const only = { skip: process.platform !== 'win32' && 'Windows only' };
const folder = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "held é'-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('nobody can move or delete the unfinished file, and only the finished one is left', only, t => {
  const dir = folder(t), out = path.join(dir, 'bounce.wav');
  let looked = 0;
  writeWav(out, 48000, Float32Array.of(0.25), null, () => {
    const part = fs.readdirSync(dir).find(name => name.endsWith('.part'));
    if (!part) return;
    looked++;
    assert.throws(() => fs.renameSync(path.join(dir, part), path.join(dir, 'moved')), { code: 'EBUSY' });
    assert.throws(() => fs.unlinkSync(path.join(dir, part)), { code: 'EBUSY' });
  });
  assert.ok(looked);
  assert.deepEqual(fs.readdirSync(dir), ['bounce.wav']);
  assert.equal(readWav(out).left[0], 0.25);
  const marks = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Item -LiteralPath $env:SE_OUT).Attributes'],
    { env: { ...process.env, SE_OUT: out } }).toString().trim();
  assert.equal(marks, 'Archive', 'a file marked temporary is passed over by Dropbox');
});

test('a save that fails at its very first look leaves nothing behind, and nothing locked', only, t => {
  const dir = folder(t), fstat = fs.fstatSync;
  fs.fstatSync = () => { throw new Error('no look'); };
  try { assert.throws(() => writeWav(path.join(dir, 'bounce.wav'), 48000, Float32Array.of(0.25), null), /no look/); }
  finally { fs.fstatSync = fstat; }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a cancelled save leaves nothing and deletes nothing by name', only, t => {
  const dir = folder(t), unlink = fs.unlinkSync, rename = fs.renameSync;
  let byName = 0;
  fs.unlinkSync = (...args) => { byName++; return unlink(...args); };
  fs.renameSync = (...args) => { byName++; return rename(...args); };
  try {
    assert.throws(() => writeWav(path.join(dir, 'bounce.wav'), 48000, Float32Array.of(0.25), null,
      last => { if (last) throw new Error('cancelled'); }), /cancelled/);
  } finally { fs.unlinkSync = unlink; fs.renameSync = rename; }
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(byName, 0);
});
