'use strict';
// Standalone offline harness: process a WAV file through one DSP core.
// Usage: node src/standalone.js <input.wav> <output.wav> <effectId> [param=value ...]
//        add safety=off to leave out the safety limiter that comes after every effect
//        node src/standalone.js list [effectId]    the effects, or one effect's settings
// The output is always a new 32-bit float WAV; existing files are never overwritten.

const path = require('path');
const { readWav, writeWav, checkSize } = require('./wav');
const { getEffect, listEffects } = require('./core/index');
const { limitWhole, CEILING_DB } = require('./core/output-limiter');

const BLOCK = 4096;

function peak(arr) {
  let p = 0;
  for (let i = 0; i < arr.length; i++) { const a = Math.abs(arr[i]); if (a > p) p = a; }
  return p;
}

const NAMES = () => 'effects: ' + listEffects().map(e => e.id).join(' ');
const USAGE = 'usage: node src/standalone.js <input.wav> <output.wav> <effectId> [param=value ...] [safety=off]\n' +
  '       node src/standalone.js list [effectId]';

function list(id) {
  if (!id) { console.log(listEffects().map(e => e.id.padEnd(20) + e.displayName).join('\n')); return 0; }
  let def;
  try { def = getEffect(id); } catch (_) { console.error('unknown effect id: ' + id + '\n' + NAMES()); return 2; }
  for (const p of def.create(44100).parameters)
    console.log(`${p.name.padEnd(20)}${p.min} to ${p.max}${p.unit ? ' ' + p.unit : ''}, normally ${p.default}`);
  return 0;
}

function main(argv, checkpoint = () => {}) {
  if (argv.length <= 2 && argv[0] === 'list') return list(argv[1]);
  if (argv[0] === '--help' || argv[0] === '-h') { console.log(USAGE + '\n' + NAMES()); return 0; }
  const [input, output, effectId, ...paramArgs] = argv;
  if (!input || !output || !effectId) {
    console.error(USAGE + '\n' + NAMES());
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
    console.error('unknown effect id: ' + effectId + '\n' + NAMES());
    return 2;
  }
  checkpoint();
  const wav = readWav(input, checkpoint);
  const fx = def.create(wav.sampleRate);
  const applied = {};
  let safety = true;
  for (const arg of paramArgs) {
    if (arg === 'safety=off' || arg === 'safety=on') { safety = arg === 'safety=on'; continue; }
    const eq = arg.indexOf('=');
    if (eq <= 0) { console.error('bad parameter argument: ' + arg); return 2; }
    const name = arg.slice(0, eq), text = arg.slice(eq + 1).replace(/^[ \t-\r]+|[ \t-\r]+$/g, '');
    const value = Number(text);
    if (!/^[+\-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+\-]?\d+)?$/.test(text) || !Number.isFinite(value)) {
      console.error('not a number: ' + arg); return 2;
    }
    fx.setParameter(name, value);
    applied[name] = fx.getParameter(name);
  }
  const inPeak = Math.max(peak(wav.left), wav.right ? peak(wav.right) : 0);
  const effectiveCutoffsHz = {};
  for (const { name } of fx.parameters) {
    if ((effectId === 'eq' && name.endsWith('FreqHz')) || (effectId === 'drive' && name === 'toneHz'))
      effectiveCutoffsHz[name] = Math.min(fx.getParameter(name), 0.45 * wav.sampleRate);
  }
  const frames = wav.left.length;
  const tail = frames ? fx.tailSamples : 0;   // an empty recording has no echo either
  checkSize(frames + tail, wav.right ? 2 : 1);
  // A static flat EQ is identity. Avoid roundoff near tone zero crossings.
  const flatEq = effectId === 'eq' &&
    ['lowGainDb', 'midGainDb', 'highGainDb'].every(name => fx.getParameter(name) === 0);
  for (let pos = 0; pos < frames; pos += BLOCK) {
    checkpoint();
    const n = Math.min(BLOCK, frames - pos);
    const l = wav.left.subarray(pos, pos + n);
    const r = wav.right ? wav.right.subarray(pos, pos + n) : null;
    if (!flatEq) fx.process(l, r);
  }
  // Flush the effect tail with silence so reverb/delay tails are rendered.
  if (tail > 0) {
    let remaining = tail;
    const outL = [], outR = wav.right ? [] : null;
    while (remaining > 0) {
      checkpoint();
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
  const mostReducedDb = safety ? limitWhole(wav.sampleRate, wav.left, wav.right, checkpoint) : 0;
  writeWav(output, wav.sampleRate, wav.left, wav.right, checkpoint);
  const outPeak = Math.max(peak(wav.left), wav.right ? peak(wav.right) : 0);
  console.log(JSON.stringify({
    effect: effectId, displayName: def.displayName, params: applied,
    sampleRate: wav.sampleRate, inputFrames: frames, outputFrames: wav.left.length,
    effectiveCutoffsHz, tailFrames: tail,
    tailLimitReached: (effectId === 'delay' && tail === 10 * wav.sampleRate) ||
      (effectId === 'reverb' && tail === 8 * wav.sampleRate),
    peakUnit: 'linear sample peak', inputPeak: inPeak, outputPeak: outPeak,
    safetyLimiter: { on: safety, ceilingDbTruePeak: CEILING_DB, mostReducedDb }, output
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
  // Keep the main event loop available to receive interrupts during synchronous DSP.
  const { Worker, isMainThread, workerData } = require('node:worker_threads');
  if (isMainThread) {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const cancel = () => Atomics.compareExchange(flag, 0, 0, 1);
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    const worker = new Worker(__filename, { workerData: { flag, argv: process.argv.slice(2) } });
    worker.on('error', e => { console.error(e.message); process.exitCode = 1; });
    worker.on('exit', code => { process.exitCode = code; });
  } else {
    const { flag, argv } = workerData;
    try {
      process.exitCode = main(argv, committing => {
        // 0 running, 1 cancelled, 2 irrevocable commit point.
        if ((committing ? Atomics.compareExchange(flag, 0, 0, 2) : Atomics.load(flag, 0)) === 1)
          throw new Error('render cancelled');
      });
    } catch (err) {
      console.error('standalone: ' + err.message);
      process.exitCode = Atomics.load(flag, 0) === 1 ? 130 : 1;
    }
  }
}

module.exports = { main };
