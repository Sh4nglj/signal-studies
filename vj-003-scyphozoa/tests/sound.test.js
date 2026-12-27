'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeAudioContext } = require('./helpers/fake-audio-context.js');
const Sound = require('../sound.js');

const DEFAULT_CONTROLS = {
  force: 0.65,
  colour: 0,
  level: 1,
  turn: 0,
  apart: 0,
  echo: 0.5,
  filter: 0.5,
  hiss: 0.5,
  crush: 0,
  cut: 0,
};

test('FakeAudioContext records parameter automation calls, cancellations, and node states', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1200;
  gain.connect(filter).connect(ctx.destination);

  gain.gain.setValueAtTime(1.0, 0.0);
  gain.gain.linearRampToValueAtTime(0.2, 0.1);
  gain.gain.setTargetAtTime(1.0, 0.2, 0.1);

  assert.ok(Math.abs(gain.gain.valueAt(0.05) - 0.6) < 1e-6);
  assert.ok(Math.abs(gain.gain.valueAt(0.1) - 0.2) < 1e-6);
  const expectedTarget = 1.0 + (0.2 - 1.0) * Math.exp(-1);
  assert.ok(Math.abs(gain.gain.valueAt(0.3) - expectedTarget) < 1e-6);

  // cancelAndHoldAtTime freezes the ramp value and drops future events
  gain.gain.cancelAndHoldAtTime(0.05);
  assert.ok(Math.abs(gain.gain.valueAt(0.5) - 0.6) < 1e-6);

  // cancelScheduledValues records cancellation and clears events at/after cancelTime
  gain.gain.setValueAtTime(0.9, 1.0);
  gain.gain.cancelScheduledValues(1.0);
  assert.ok(Math.abs(gain.gain.valueAt(1.5) - 0.6) < 1e-6);

  const ops = gain.gain.events.map(e => e.op);
  assert.deepEqual(ops, [
    'setValueAtTime',
    'linearRampToValueAtTime',
    'setTargetAtTime',
    'cancelAndHoldAtTime',
    'setValueAtTime',
    'cancelScheduledValues',
  ]);

  const states = ctx.getNodeStates(0.5);
  assert.equal(states.gains.length, 1);
  assert.ok(Math.abs(states.gains[0].gain - 0.6) < 1e-6);
  assert.equal(states.filters.length, 1);
  assert.equal(states.filters[0].type, 'lowpass');
  assert.equal(states.filters[0].frequency, 1200);
});

test('Audio Synthesis seam: boots graph, schedules automation, and emits rhythm events', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  ctx.watchEvents(S);

  // 60 Hz mains -> 7 cycles per sixteenth -> 128.5714... bpm
  assert.equal(S.mains, 60);
  assert.ok(Math.abs(S.sixteenth - 7 / 60) < 1e-9);
  assert.ok(Math.abs(S.bpm - 15 / (7 / 60)) < 1e-6);
  assert.equal(Array.isArray(Sound.MIX), true);
  assert.equal(Sound.MIX.length, 3);

  ctx.clearLog();
  S.start(0);
  S.set(DEFAULT_CONTROLS, 0);
  // Advance through one full bar (16 sixteenths)
  S.run(16 * S.sixteenth + 0.001);

  assert.ok(ctx.automation.some(e => e.op === 'setTargetAtTime'), 'expected setTargetAtTime automation calls');
  assert.ok(ctx.automation.some(e => e.op === 'linearRampToValueAtTime'), 'expected linearRampToValueAtTime calls');
  assert.ok(ctx.automation.some(e => e.op === 'cancelScheduledValues'), 'expected cancelScheduledValues calls');

  const states = ctx.getNodeStates(0.5);
  assert.ok(states.gains.length > 10, 'expected gain nodes in synth graph');
  assert.ok(states.filters.length > 5, 'expected filter nodes in synth graph');

  const eventTypes = new Set(ctx.rhythmEvents.map(e => e.type));
  assert.ok(eventTypes.has('kick'), 'expected kick rhythm events');
  assert.ok(eventTypes.has('hum'), 'expected hum rhythm events');
  assert.ok(eventTypes.has('chord'), 'expected chord rhythm events');
  assert.equal(ctx.rhythmEvents.length, S.events.length);

  // Switching to 50 Hz mains -> 6 cycles per sixteenth -> exact 125 bpm
  S.setMains(50);
  assert.equal(S.mains, 50);
  assert.ok(Math.abs(S.sixteenth - 0.12) < 1e-9);
  assert.ok(Math.abs(S.bpm - 125) < 1e-9);
});
