'use strict';
// Runs the binary-level VST3 smoke test (native/vst3/host_smoke.cpp) against the
// built plugin. Skips cleanly when the plugin or smoke exe is not built, so the
// suite stays portable. The smoke test loads the .vst3 with LoadLibrary, calls
// GetPluginFactory, instantiates the class, checks interfaces/parameters and
// runs real audio through process() — no host involved, and no host loading is
// claimed (see README "Native wrappers").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SMOKE_EXE = path.join(ROOT, 'native', 'build', 'vst3', 'Release', 'se-vst3-smoke.exe');
const PLUGIN = path.join(ROOT, 'native', 'build', 'vst3', 'Release', 'se-tremolo-vst3.vst3');

const ready = fs.existsSync(SMOKE_EXE) && fs.existsSync(PLUGIN);
const skip = { skip: ready ? false : 'VST3 plugin/smoke exe not built (run native/build-vst3.bat)' };

test('VST3 plugin binary passes the no-host smoke test', skip, () => {
  const r = spawnSync(SMOKE_EXE, [PLUGIN], { encoding: 'utf8' });
  const out = (r.stdout || '') + (r.stderr || '');
  assert.equal(r.status, 0, 'smoke test failed:\n' + out);
  assert.match(out, /SMOKE PASS/);
  assert.match(out, /category is kVstAudioEffectClass/);
  assert.match(out, /parameterCount=2/);
  assert.match(out, /tremolo actually modulated the signal/);
  assert.match(out, /zero-frame flush changed depth/);
  assert.match(out, /flushed depth=0 is exact passthrough/);
  assert.match(out, /truncated state refused/);
  assert.match(out, /nonfinite state refused/);
  assert.match(out, /null output channel refused/);
});

test('VST3 plugin exports GetPluginFactory', skip, () => {
  // dumpbin is part of the MSVC Build Tools already required for the build
  const dumpbin = 'C:/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools/VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64/dumpbin.exe';
  if (!fs.existsSync(dumpbin)) return; // portable: skip silently without MSVC
  const r = spawnSync(dumpbin, ['/EXPORTS', PLUGIN], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'dumpbin failed: ' + (r.stderr || ''));
  assert.match(r.stdout, /GetPluginFactory/, 'GetPluginFactory not exported');
});

test('the Windows VST3 bundle contains the exact smoke-tested binary', skip, () => {
  const bundle = path.join(ROOT, 'native', 'build', 'vst3', 'package', 'Release',
    'se-tremolo-vst3.vst3', 'Contents', 'x86_64-win', 'se-tremolo-vst3.vst3');
  assert.deepEqual(fs.readFileSync(bundle), fs.readFileSync(PLUGIN));
});