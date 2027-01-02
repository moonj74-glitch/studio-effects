'use strict';
// Claude (claude-opus-5-6), 2027-01-01. Found by GPT in 5d8c15b: another recording that takes the place of the unfinished
// one between two steps was published or deleted. Made-up files only. Every step is tried as the moment of the exchange.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readWav, writeWav } = require('../src/wav');

const STEPS = ['fsyncSync', 'fstatSync', 'lstatSync', 'linkSync', 'renameSync', 'unlinkSync', 'closeSync'];

for (const cancel of [false, true]) for (const step of STEPS) for (const when of ['before', 'after']) for (const turn of [1, 2, 3])
  test(`exchanged ${when} ${step} ${turn}${cancel ? ', then cancelled' : ''}`, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'same-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'bounce.wav'), other = path.join(dir, 'other.wav');
    writeWav(other, 96000, Float32Array.of(-0.5), null);
    const real = Object.fromEntries(STEPS.map(name => [name, fs[name]]));
    let calls = 0, busy = false;
    const exchange = () => {
      busy = true;
      const part = fs.readdirSync(dir).find(name => name.endsWith('.part'));
      if (part && fs.existsSync(other)) try {
        real.renameSync(path.join(dir, part), path.join(dir, 'moved'));
        real.renameSync(other, path.join(dir, part));
      } catch (err) { if (process.platform !== 'win32' || err.code !== 'EBUSY') throw err; } // held: no exchange possible
      busy = false;
    };
    fs[step] = (...args) => {
      const now = !busy && ++calls === turn;
      if (now && when === 'before') exchange();
      try { return real[step](...args); } finally { if (now && when === 'after') exchange(); }
    };
    try {
      writeWav(out, 96000, Float32Array.of(0.25), null, last => { if (cancel && last) throw new Error('cancelled'); });
    } catch (_) { /* refusing is safe */ } finally { Object.assign(fs, real); }
    if (fs.existsSync(out)) assert.equal(readWav(out).left[0], 0.25, 'the other recording got the final name');
    const left = fs.readdirSync(dir).filter(name => name !== 'bounce.wav').map(name => readWav(path.join(dir, name)).left[0]);
    assert.ok(left.includes(-0.5), 'the other recording is gone');
  });
