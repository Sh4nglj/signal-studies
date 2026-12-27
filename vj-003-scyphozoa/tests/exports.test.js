'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

const MODULES = [
  { file: 'hands.js', globalName: 'Hands', keys: ['make'] },
  { file: 'ride.js', globalName: 'Ride', keys: ['make'] },
  { file: 'sound.js', globalName: 'Sound', keys: ['make', 'MIX'] },
  { file: 'lesson.js', globalName: 'Lesson', keys: ['make'] },
  { file: 'gel.js', globalName: 'Gel', keys: ['make'] },
];

test('Dual-export modules attach identically to browser window globals with no CommonJS runtime', () => {
  const sandbox = {
    Math,
    Float32Array,
    Int32Array,
    Uint8Array,
    DataView,
    Array,
    Object,
    Set,
    Map,
    Error,
    Promise,
    atob: globalThis.atob,
    performance: globalThis.performance,
    setTimeout: globalThis.setTimeout,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  for (const mod of MODULES) {
    const src = fs.readFileSync(path.join(ROOT, mod.file), 'utf8');
    vm.runInContext(src, sandbox, { filename: mod.file });

    const attached = sandbox.window[mod.globalName];
    assert.ok(attached && typeof attached === 'object', `expected window.${mod.globalName} from ${mod.file}`);
    for (const key of mod.keys) {
      assert.ok(key in attached, `expected window.${mod.globalName}.${key}`);
    }
    assert.equal(typeof attached.make, 'function', `expected window.${mod.globalName}.make to be a function`);
  }
});

test('Dual-export modules expose matching CommonJS exports in Node', () => {
  for (const mod of MODULES) {
    const exported = require(path.join(ROOT, mod.file));
    assert.ok(exported && typeof exported === 'object', `expected CommonJS export from ${mod.file}`);
    for (const key of mod.keys) {
      assert.ok(key in exported, `expected ${mod.file} export.${key}`);
    }
    assert.equal(typeof exported.make, 'function', `expected ${mod.file} export.make to be a function`);
  }
});
