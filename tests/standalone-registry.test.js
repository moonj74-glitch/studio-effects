'use strict';
// Standalone effect-id resolution goes ONLY through src/core/index.js getEffect
// (the 15 registered ids). Regression for: path.join(__dirname,'core',id+'.js')
// + require(), which let '../fixture-effect' (or any traversal / absolute path /
// non-effect module in src/core) load and execute an unregistered module.
// The fixture below is synthetic and harmless: when executed it only sets a
// global marker and exports a passthrough effect. It lives in a fresh temp dir
// and is never placed in the source tree. Synthetic audio only.
// Run: node --test tests/standalone-registry.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { writeWav, readWav } = require('../src/wav');
const { main } = require('../src/standalone');
const { listEffects } = require('../src/core/index');
const { sine } = require('./helpers');

const CORE_DIR = path.join(__dirname, '..', 'src', 'core');
const JS_CLI = path.join(__dirname, '..', 'src', 'standalone.js');
const MARKER = '__seStandaloneFixtureExecuted';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'se-standalone-registry-'));
  const sr = 44100;
  const t = sine(sr, 440, 0.05, 0.25);
  const input = path.join(dir, 'in.wav');
  writeWav(input, sr, t, Float32Array.from(t));
  // Harmless synthetic fixture that would "succeed" if it were ever loaded.
  const fixture = path.join(dir, 'fixture-effect.js');
  fs.writeFileSync(fixture,
    "'use strict';\n" +
    'globalThis.' + MARKER + ' = true;\n' +
    "module.exports = { id: 'fixture-effect', displayName: 'Fixture', family: 'test',\n" +
    '  create() { return { parameters: [], setParameter() {}, getParameter() {}, process() {}, reset() {}, tailSamples: 0 }; } };\n');
  return { dir, input, fixture };
}

// An effect id that the OLD code would have resolved exactly onto `target` (.js).
function traversalIdFor(targetJs) {
  const noExt = targetJs.slice(0, -3);
  return path.relative(CORE_DIR, noExt);
}

test('standalone: traversal effect id to an unregistered module is refused (exit 2), not executed, no output', () => {
  const { dir, input, fixture } = setup();
  const rel = traversalIdFor(fixture);
  const relVariants = path.isAbsolute(rel) ? [] : [rel, rel.split(path.sep).join('/')]; // cross-drive temp: no relative form
  const variants = [...relVariants, fixture.slice(0, -3) /* absolute path without .js */];
  let preconditions = 0;
  for (const id of variants) {
    // Precondition: the old vulnerable path.join resolution really pointed at the fixture.
    if (relVariants.includes(id)) {
      assert.equal(path.resolve(path.join(CORE_DIR, id + '.js')), path.resolve(fixture),
        'precondition: old path.join resolution of ' + JSON.stringify(id) + ' hits the fixture');
      preconditions++;
    }
    delete globalThis[MARKER];
    const output = path.join(dir, 'out-' + variants.indexOf(id) + '.wav');
    assert.equal(main([input, output, id]), 2, 'id ' + JSON.stringify(id) + ' must be refused with exit 2');
    assert.equal(globalThis[MARKER], undefined, 'fixture module must not execute for ' + JSON.stringify(id));
    assert.ok(!Object.keys(require.cache).some((k) => path.resolve(k) === path.resolve(fixture)), 'fixture must not be in require cache');
    assert.ok(!fs.existsSync(output), 'no output written for ' + JSON.stringify(id));
  }
  console.log('MEASURE standalone traversal: ' + variants.length + ' ids refused, ' + preconditions +
    ' verified to resolve onto the fixture under the old path.join logic (rel id ' + JSON.stringify(rel) + ')');
  delete globalThis[MARKER];
});

test('standalone CLI (child process): traversal id exits 2 with "unknown effect id", no output', () => {
  const { dir, input, fixture } = setup();
  const id = traversalIdFor(fixture);
  const output = path.join(dir, 'cli-out.wav');
  const r = spawnSync(process.execPath, [JS_CLI, input, output, id], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 2, 'stderr: ' + r.stderr);
  assert.match(r.stderr, /unknown effect id/);
  assert.ok(!fs.existsSync(output));
});

test('standalone: non-effect modules and prototype-ish names in src/core are refused with exit 2', () => {
  const { dir, input } = setup();
  const ids = ['dsp-util', 'index', 'CONTRACT', './drive', 'drive.js', 'core/drive', '../core/drive', 'DRIVE',
    '__proto__', 'constructor', 'toString', 'hasOwnProperty', '', ' drive', 'drive ', '..', '.', '/', '\\'];
  ids.forEach((id, k) => {
    const output = path.join(dir, 'x' + k + '.wav');
    // ('' hits the usage path; 'DRIVE' was accepted before only via the
    // case-insensitive Windows filesystem — it is not a registered id.)
    assert.equal(main([input, output, id]), 2, 'id ' + JSON.stringify(id));
    assert.ok(!fs.existsSync(output), 'no output for ' + JSON.stringify(id));
  });
});

test('standalone: all 15 registered effect ids still process (exit 0) with valid codes preserved', () => {
  const { dir, input } = setup();
  const ids = listEffects().map((e) => e.id);
  assert.equal(ids.length, 15);
  for (const id of ids) {
    const output = path.join(dir, 'ok-' + id + '.wav');
    assert.equal(main([input, output, id]), 0, id);
    const back = readWav(output);
    assert.ok(back.left.length > 0 && back.left.every(Number.isFinite), id + ' output finite');
  }
  // existing refusals unchanged
  assert.equal(main([input, input, 'drive']), 2, 'same input/output refused');
  assert.throws(() => main([input, path.join(dir, 'ok-drive.wav'), 'drive']), /refusing to overwrite/);
  assert.equal(main([input, path.join(dir, 'p.wav'), 'drive', 'driveDb']), 2, 'malformed param');
  assert.equal(main([input, path.join(dir, 'q.wav'), 'drive', 'driveDb=abc']), 2, 'non-numeric param');
  assert.throws(() => main([input, path.join(dir, 'r.wav'), 'drive', 'nosuch=1']), /unknown parameter/);
  assert.equal(main([input, path.join(dir, 's.wav')]), 2, 'missing effect id -> usage');
});

test('standalone: a wrong name shows the right ones, and list shows an effect\'s settings', () => {
  const run = (...a) => spawnSync(process.execPath, [JS_CLI, ...a], { encoding: 'utf8' });
  const ids = listEffects().map(e => e.id);
  const { dir, input } = setup();
  try {
    const wrong = run(input, path.join(dir, 'x.wav'), 'revreb');
    assert.equal(wrong.status, 2);
    for (const id of ids) assert.ok(wrong.stderr.includes(id), id);
    assert.ok(!fs.existsSync(path.join(dir, 'x.wav')));
    const all = run('list');
    assert.equal(all.status, 0);
    assert.deepEqual(all.stdout.trim().split('\n').map(l => l.split(' ')[0]), ids);
    const one = run('list', 'reverb');
    assert.equal(one.status, 0);
    assert.match(one.stdout, /wet\s+0 to 1, normally 0\.3/);
    assert.equal(run('list', 'nothing').status, 2);
    assert.equal(run('--help').status, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
