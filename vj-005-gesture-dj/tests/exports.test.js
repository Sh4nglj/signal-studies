'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

const MODULES = [
  { file: 'fields.js', globalName: 'Fields', keys: ['traced', 'EXT', 'SEG', 'rng', 'net', 'evict', 'bakeAsync', 'draw'], fnKeys: ['traced', 'rng', 'net', 'evict', 'bakeAsync'] },
  { file: 'body.js', globalName: 'Jelly', keys: ['start', 'morph', 'mixN', 'NP', 'ND', 'RIM'], fnKeys: ['start', 'morph', 'mixN'] },
  { file: 'gel.js', globalName: 'Gel', keys: ['make'], fnKeys: ['make'] },
  { file: 'screen.js', globalName: 'Stage', keys: ['start', 'TINT', 'tintAt', 'spectrum'], fnKeys: ['start', 'tintAt', 'spectrum'] },
  { file: 'hands.js', globalName: 'Hands', keys: ['make'], fnKeys: ['make'] },
  { file: 'conditioner.js', globalName: 'Conditioner', keys: ['JUMP_STEPS', 'SPRING_BACK_SEC', 'DOUBLE_FIST_DWELL_SEC', 'make'], fnKeys: ['make'] },
  { file: 'demo.js', globalName: 'Demo', keys: ['TRACKS', 'synthesizeTrack', 'synthesizePair'], fnKeys: ['synthesizeTrack', 'synthesizePair'] },
  { file: 'beatgrid.js', globalName: 'Beatgrid', keys: ['MIN_BPM', 'MAX_BPM', 'MIN_RATE', 'MAX_RATE', 'NATIVE_RETURN_SEC', 'BPM_CHECK_THRESHOLD', 'DOWNBEAT_CHECK_THRESHOLD', 'resolveSyncRate', 'analyzeBuffer', 'analyzeBufferAsync', 'tapTempoFromTimes', 'beatInfoAt', 'normalizePhasePreservingPos', 'quantizeSeekPosition', 'selectPyramidLevel', 'shiftDownbeatBeats', 'setDownbeatAt', 'computeAudioFingerprint', 'fitConstantGridToActivations', 'classifyGridStatus'], fnKeys: ['resolveSyncRate', 'analyzeBuffer', 'analyzeBufferAsync', 'tapTempoFromTimes', 'beatInfoAt', 'normalizePhasePreservingPos', 'quantizeSeekPosition', 'selectPyramidLevel', 'shiftDownbeatBeats', 'setDownbeatAt', 'computeAudioFingerprint', 'fitConstantGridToActivations', 'classifyGridStatus'] },
  { file: 'fx.js', globalName: 'SpeciesFX', keys: ['SPECIES', 'PROFILES', 'MAX_FEEDBACK', 'FILTER_DEADBAND', 'make'], fnKeys: ['make'] },
  { file: 'deck.js', globalName: 'Decks', keys: ['SPECIES', 'STAGES', 'EQ_FULL_HZ', 'EQ_LAYER_IN_HZ', 'EQ_AIR_OUT_HZ', 'BEATS_PER_BAR', 'BEAT_JUMP_SIZES', 'isAudioFile', 'make'], fnKeys: ['isAudioFile', 'make'] },
  { file: 'waveform.js', globalName: 'Waveform', keys: ['DEFAULT_WINDOW_SEC', 'trackTimeToScrollX', 'scrollXToTrackTime', 'getVisibleTimeRange', 'getVisibleBeatMarkers', 'computeJumpPreview', 'overviewTimeToX', 'overviewXToTime', 'quantizeSeekTarget', 'computeLayout', 'hitTest', 'describeDeckVisualState', 'create'], fnKeys: ['trackTimeToScrollX', 'scrollXToTrackTime', 'getVisibleTimeRange', 'getVisibleBeatMarkers', 'computeJumpPreview', 'overviewTimeToX', 'overviewXToTime', 'quantizeSeekTarget', 'computeLayout', 'hitTest', 'describeDeckVisualState', 'create'] },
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
    RangeError,
    TypeError,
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
    for (const fnKey of mod.fnKeys) {
      assert.equal(typeof attached[fnKey], 'function', `expected window.${mod.globalName}.${fnKey} to be a function`);
    }
  }
});

test('Dual-export modules expose matching CommonJS exports in Node', () => {
  for (const mod of MODULES) {
    const exported = require(path.join(ROOT, mod.file));
    assert.ok(exported && typeof exported === 'object', `expected CommonJS export from ${mod.file}`);
    for (const key of mod.keys) {
      assert.ok(key in exported, `expected ${mod.file} export.${key}`);
    }
    for (const fnKey of mod.fnKeys) {
      assert.equal(typeof exported[fnKey], 'function', `expected ${mod.file} export.${fnKey} to be a function`);
    }
  }
});
