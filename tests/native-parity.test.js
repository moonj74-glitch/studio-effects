'use strict';
// Synthetic parity: the native standalone CLI (native/build/Release/se-standalone.exe,
// built from the shared C++ engine in native/src/dsp_engine.h) must reproduce the
// JS reference CLI (src/standalone.js + src/core/tremolo.js) sample-for-sample.
// Run: node --test tests/  (this file skips cleanly when the native exe is absent,
// so the suite stays portable to machines without MSVC; build with native/build-native.bat).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { writeWav, readWav } = require('../src/wav');

const ROOT = path.join(__dirname, '..');
const EXE = path.join(ROOT, 'native', 'build', 'Release', 'se-standalone.exe');
const JS_CLI = path.join(ROOT, 'src', 'standalone.js');
const TOL = 1e-6;

const haveExe = fs.existsSync(EXE);
const skip = { skip: haveExe ? false : 'native exe not built (run native/build-native.bat)' };

function setup(stereo = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-effects-native-parity-'));
  const sr = 44100;
  const frames = sr * 2; // 2 s
  const left = new Float32Array(frames);
  const right = stereo ? new Float32Array(frames) : null;
  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    // deterministic two-tone content, no randomness
    left[i] = 0.5 * Math.sin(2 * Math.PI * 440 * t) + 0.25 * Math.sin(2 * Math.PI * 130.81 * t);
    if (right) right[i] = 0.4 * Math.sin(2 * Math.PI * 220 * t + 0.3);
  }
  const input = path.join(dir, 'in.wav');
  writeWav(input, sr, left, right);
  return { dir, input, sr, frames, left, right };
}

function runJs(args, cwd) {
  const r = spawnSync(process.execPath, [JS_CLI, ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
function runNative(args, cwd) {
  const r = spawnSync(EXE, args, { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function maxAbsDiff(a, b) {
  assert.equal(a.length, b.length, 'frame counts differ');
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}
function allFinite(a) {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false;
  return true;
}

test('native matches JS reference at default params (rate=5 depth=0.5)', skip, () => {
  const { dir, input } = setup();
  const jsOut = path.join(dir, 'js.wav');
  const natOut = path.join(dir, 'nat.wav');
  const js = runJs([input, jsOut, 'tremolo'], dir);
  const nat = runNative([input, natOut, 'tremolo'], dir);
  assert.equal(js.status, 0, 'JS CLI failed: ' + js.stderr);
  assert.equal(nat.status, 0, 'native CLI failed: ' + nat.stderr);
  const a = readWav(jsOut);
  const b = readWav(natOut);
  assert.equal(a.left.length, b.left.length);
  assert.ok(allFinite(b.left) && (!b.right || allFinite(b.right)), 'native output not finite');
  const dL = maxAbsDiff(a.left, b.left);
  const dR = a.right && b.right ? maxAbsDiff(a.right, b.right) : 0;
  assert.ok(dL <= TOL && dR <= TOL, `max abs diff L=${dL} R=${dR} exceeds ${TOL}`);
});

test('native matches JS reference at explicit params (rate=7.5 depth=0.8)', skip, () => {
  const { dir, input } = setup();
  const jsOut = path.join(dir, 'js.wav');
  const natOut = path.join(dir, 'nat.wav');
  assert.equal(runJs([input, jsOut, 'tremolo', 'rate=7.5', 'depth=0.8'], dir).status, 0);
  assert.equal(runNative([input, natOut, 'tremolo', 'rate=7.5', 'depth=0.8'], dir).status, 0);
  const a = readWav(jsOut);
  const b = readWav(natOut);
  assert.ok(maxAbsDiff(a.left, b.left) <= TOL);
  assert.ok(maxAbsDiff(a.right, b.right) <= TOL);
});

test('depth=0 is bit-exact unity passthrough in BOTH CLIs', skip, () => {
  const { dir, input, left, right } = setup();
  const jsOut = path.join(dir, 'js.wav');
  const natOut = path.join(dir, 'nat.wav');
  assert.equal(runJs([input, jsOut, 'tremolo', 'depth=0'], dir).status, 0);
  assert.equal(runNative([input, natOut, 'tremolo', 'depth=0'], dir).status, 0);
  const a = readWav(jsOut);
  const b = readWav(natOut);
  // gain = 1 exactly, so every sample must round-trip bit-exactly
  assert.deepEqual(Array.from(a.left), Array.from(left));
  assert.deepEqual(Array.from(b.left), Array.from(left));
  assert.deepEqual(Array.from(a.right), Array.from(right));
  assert.deepEqual(Array.from(b.right), Array.from(right));
});

test('parameter clamping matches: rate=100 clamps to 20 in both, depth=-5 clamps to 0', skip, () => {
  const { dir, input, left } = setup();
  const jsOut = path.join(dir, 'js.wav');
  const natOut = path.join(dir, 'nat.wav');
  const js = runJs([input, jsOut, 'tremolo', 'rate=100', 'depth=-5'], dir);
  const nat = runNative([input, natOut, 'tremolo', 'rate=100', 'depth=-5'], dir);
  assert.equal(js.status, 0);
  assert.equal(nat.status, 0);
  assert.equal(JSON.parse(js.stdout).params.rate, 20);
  assert.equal(JSON.parse(nat.stdout).params.rate, 20);
  assert.equal(JSON.parse(js.stdout).params.depth, 0);
  assert.equal(JSON.parse(nat.stdout).params.depth, 0);
  // depth clamped to 0 => unity passthrough, bit-exact in both
  assert.deepEqual(Array.from(readWav(jsOut).left), Array.from(left));
  assert.deepEqual(Array.from(readWav(natOut).left), Array.from(left));
});

test('refusal paths fail closed identically (exit codes and untouched files)', skip, () => {
  const { dir, input } = setup();
  const out = path.join(dir, 'out.wav');

  // unknown effect id -> 2 in both
  assert.equal(runJs([input, out, 'nope'], dir).status, 2);
  assert.equal(runNative([input, out, 'nope'], dir).status, 2);

  // malformed param argument (no '=') -> 2 in both
  assert.equal(runJs([input, out, 'tremolo', 'rate'], dir).status, 2);
  assert.equal(runNative([input, out, 'tremolo', 'rate'], dir).status, 2);

  // unknown parameter name -> JS throws inside main() and its outer catch exits 1;
  // the native CLI mirrors that observably (same stderr message, exit 1)
  const jsFoo = runJs([input, out, 'tremolo', 'foo=1'], dir);
  const natFoo = runNative([input, out, 'tremolo', 'foo=1'], dir);
  assert.equal(jsFoo.status, 1);
  assert.equal(natFoo.status, 1);
  assert.equal(natFoo.stderr.trim(), jsFoo.stderr.trim(), 'stderr messages differ');

  // same input and output file -> 2 in both, including alternate spellings
  assert.equal(runJs([input, input, 'tremolo'], dir).status, 2);
  assert.equal(runNative([input, input, 'tremolo'], dir).status, 2);
  assert.equal(runJs(['in.wav', './in.wav', 'tremolo'], dir).status, 2);
  assert.equal(runNative(['in.wav', './in.wav', 'tremolo'], dir).status, 2);

  // existing output file -> 1 in both, and the existing file is untouched
  fs.writeFileSync(out, 'PREEXISTING');
  const before = fs.readFileSync(out);
  assert.equal(runJs([input, out, 'tremolo'], dir).status, 1);
  assert.equal(runNative([input, out, 'tremolo'], dir).status, 1);
  assert.deepEqual(fs.readFileSync(out), before, 'existing output was modified');
});

test('native refuses non-finite parameter values (deliberate hardening, exit 2)', skip, () => {
  const { dir, input } = setup();
  const out = path.join(dir, 'out.wav');
  // JS clamp() would pass NaN through silently; the native CLI refuses instead.
  // This difference is intentional and documented in README ("Native wrappers").
  assert.equal(runNative([input, out, 'tremolo', 'rate=NaN'], dir).status, 2);
  assert.equal(runNative([input, out, 'tremolo', 'rate=inf'], dir).status, 2);
  assert.equal(runNative([input, out, 'tremolo', 'depth=abc'], dir).status, 2);
  assert.ok(!fs.existsSync(out), 'refused run must not create an output');
});

test('mono input: native matches JS reference (right = null path)', skip, () => {
  const { dir, input } = setup(false);
  const jsOut = path.join(dir, 'js.wav');
  const natOut = path.join(dir, 'nat.wav');
  assert.equal(runJs([input, jsOut, 'tremolo', 'rate=3', 'depth=0.6'], dir).status, 0);
  assert.equal(runNative([input, natOut, 'tremolo', 'rate=3', 'depth=0.6'], dir).status, 0);
  const a = readWav(jsOut);
  const b = readWav(natOut);
  assert.equal(a.right, null);
  assert.equal(b.right, null);
  assert.ok(maxAbsDiff(a.left, b.left) <= TOL);
});
