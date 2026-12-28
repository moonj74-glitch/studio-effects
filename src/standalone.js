'use strict';
// Standalone offline harness: process a WAV file through one DSP core.
// Usage: node src/standalone.js <input.wav> <output.wav> <effectId> [param=value ...]
// The output is always a new 32-bit float WAV; existing files are never overwritten.

const path = require('path');
const { readWav, writeWav } = require('./wav');
const { getEffect } = require('./core/index');

const BLOCK = 4096;

function peak(arr) {
  let p = 0;
  for (let i = 0; i < arr.length; i++) { const a = Math.abs(arr[i]); if (a > p) p = a; }
  return p;
}

function main(argv) {
  const [input, output, effectId, ...paramArgs] = argv;
  if (!input || !output || !effectId) {
    console.error('usage: node src/standalone.js <input.wav> <output.wav> <effectId> [param=value ...]');
    return 2;
  }
  if (path.resolve(input) === path.resolve(output)) {
    console.error('refusing to overwrite the input file');
    return 2;
  }
  // Resolve ONLY through the core registry (the 15 recognized ids). The id is
  // never turned into a filesystem path, so traversal ('../x'), absolute
  // paths, and non-effect modules in src/core (dsp-util, index) are refused
  // without loading or executing anything.
  let def;
  try {
    def = getEffect(effectId);
  } catch (_) {
    console.error('unknown effect id: ' + effectId);
    return 2;
  }
  const wav = readWav(input);
  const fx = def.create(wav.sampleRate);
  const applied = {};
  for (const arg of paramArgs) {
    const eq = arg.indexOf('=');
    if (eq <= 0) { console.error('bad parameter argument: ' + arg); return 2; }
    const name = arg.slice(0, eq), text = arg.slice(eq + 1).trim(), value = Number(text);
    if (!text || !Number.isFinite(value)) { console.error('not a number: ' + arg); return 2; }
    fx.setParameter(name, value);
    applied[name] = fx.getParameter(name);
  }
  const inPeak = Math.max(peak(wav.left), wav.right ? peak(wav.right) : 0);
  const frames = wav.left.length;
  for (let pos = 0; pos < frames; pos += BLOCK) {
    const n = Math.min(BLOCK, frames - pos);
    const l = wav.left.subarray(pos, pos + n);
    const r = wav.right ? wav.right.subarray(pos, pos + n) : null;
    fx.process(l, r);
  }
  // Flush the effect tail with silence so reverb/delay tails are rendered.
  const tail = fx.tailSamples | 0;
  if (tail > 0) {
    let remaining = tail;
    const outL = [], outR = wav.right ? [] : null;
    while (remaining > 0) {
      const n = Math.min(BLOCK, remaining);
      const l = new Float32Array(n), r = wav.right ? new Float32Array(n) : null;
      fx.process(l, r);
      outL.push(l); if (outR) outR.push(r);
      remaining -= n;
    }
    const tailL = concat(outL), tailR = outR ? concat(outR) : null;
    wav.left = concat([wav.left, tailL]);
    if (wav.right) wav.right = concat([wav.right, tailR]);
  }
  writeWav(output, wav.sampleRate, wav.left, wav.right);
  const outPeak = Math.max(peak(wav.left), wav.right ? peak(wav.right) : 0);
  console.log(JSON.stringify({
    effect: effectId, displayName: def.displayName, params: applied,
    sampleRate: wav.sampleRate, inputFrames: frames, outputFrames: wav.left.length,
    inputPeak: inPeak, outputPeak: outPeak, output
  }, null, 2));
  return 0;
}

function concat(arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (err) { console.error('standalone: ' + err.message); process.exitCode = 1; }
}

module.exports = { main };
