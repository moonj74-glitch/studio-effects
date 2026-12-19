'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { build, main, DEFAULT_IDS } = require('../tools/build-browser-bundle');

// Evaluate the bundle in a fresh-ish global scope, the way a browser would.
function loadBundle(source) {
  const sandbox = {};
  const fn = new Function('globalThis', source + '\n;return globalThis.StudioEffects;');
  return fn(sandbox);
}

test('bundle exposes all default effects and they process audio', () => {
  const SE = loadBundle(build(DEFAULT_IDS));
  assert.deepEqual(SE.ids, DEFAULT_IDS);
  const listed = SE.listEffects();
  assert.equal(listed.length, DEFAULT_IDS.length);
  for (const id of DEFAULT_IDS) {
    const def = SE.getEffect(id);
    assert.equal(def.id, id);
    const fx = def.create(44100);
    const l = new Float32Array(2048).map((v, i) => Math.sin(i / 10) * 0.5);
    const r = new Float32Array(2048).map((v, i) => Math.sin(i / 10) * 0.5);
    fx.process(l, r);
    assert.ok(l.every(Number.isFinite) && r.every(Number.isFinite), id + ' produced non-finite output');
  }
});

test('bundle requires only dsp-util internally and rejects unknown ids', () => {
  const SE = loadBundle(build(['tremolo']));
  assert.throws(() => SE.getEffect('reverb'), /unknown module/);
  const fx = SE.getEffect('tremolo').create(48000);
  assert.ok(fx.parameters.length >= 2);
});

test('generated bundle has no Node APIs (fs/require of core modules outside the shim)', () => {
  const src = build(DEFAULT_IDS);
  assert.ok(!src.includes("require('fs')"), 'no fs');
  assert.ok(!src.includes('process.exit'), 'no process');
  assert.ok(src.includes('globalThis.StudioEffects') || src.includes('global.StudioEffects'));
});

test('bundle builder refuses to overwrite an existing output file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-effects-bundle-'));
  const out = path.join(dir, 'bundle.js');
  assert.equal(main([out]), 0, 'first write succeeds');
  const before = fs.readFileSync(out);
  assert.equal(main([out]), 2, 'second write to same path is refused');
  assert.deepEqual(fs.readFileSync(out), before, 'existing file left unchanged');
  assert.equal(main([path.join(dir, 'b.js'), 'nonexistent-effect']), 2, 'unknown id refused');
  assert.ok(!fs.existsSync(path.join(dir, 'b.js')), 'no file written on refusal');
});
