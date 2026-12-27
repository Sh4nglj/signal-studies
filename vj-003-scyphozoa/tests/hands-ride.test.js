'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Hands = require('../hands.js');
const Ride = require('../ride.js');
const { makeHandFrame } = require('./helpers/synthetic-hand.js');

test('Hand Tracking -> Conditioner: tracks open hand and conditions Intensity', () => {
  const hands = Hands.make();
  const ride = Ride.make();
  const knob = { force: 0.5, colour: 0 };

  let tMs = 1000;
  const dt = 0.02;

  // Feed 30 frames (600 ms) of a wide-open right hand facing palm-forward
  for (let i = 0; i < 30; i++) {
    tMs += dt * 1000;
    hands.test([makeHandFrame({ x: 0.5, y: 0.5, side: 'Right', open: 1, gap: 0.9, palm: 1 })], tMs);
    hands.step(dt);
    ride.step(dt, hands.list, hands, knob);
  }

  assert.equal(hands.list.length, 1);
  assert.equal(hands.list[0].shut, false);
  assert.equal(hands.list[0].wide, true);
  assert.equal(ride.on, true);
  assert.equal(ride.shut, false);
  assert.ok(ride.force > 0.75, `expected conditioned Intensity to rise toward high gap, got ${ride.force}`);
  assert.ok(knob.force > 0.8, `expected knob.force to follow hand aim, got ${knob.force}`);
});

test('Hand Tracking -> Conditioner: closing a fist engages Dive (Sink) and opening surfaces', () => {
  const hands = Hands.make();
  const ride = Ride.make();
  const knob = { force: 0.5, colour: 0 };

  let tMs = 1000;
  const dt = 0.02;

  // Establish an active open hand past age gate
  for (let i = 0; i < 15; i++) {
    tMs += dt * 1000;
    hands.test([makeHandFrame({ x: 0.5, y: 0.5, side: 'Right', open: 1, gap: 0.8, palm: 1 })], tMs);
    hands.step(dt);
    ride.step(dt, hands.list, hands, knob);
  }
  assert.equal(ride.on, true);
  assert.equal(ride.shut, false);

  // Close into a stationary fist for 400 ms -> engages Dive
  for (let i = 0; i < 20; i++) {
    tMs += dt * 1000;
    hands.test([makeHandFrame({ x: 0.5, y: 0.5, side: 'Right', open: 0, gap: 0.4, palm: 1, pinchWorld: 0.5 })], tMs);
    hands.step(dt);
    ride.step(dt, hands.list, hands, knob);
  }
  assert.equal(hands.list[0].shut, true);
  assert.equal(ride.shut, true);

  // Open wide again for 300 ms -> surfaces
  for (let i = 0; i < 15; i++) {
    tMs += dt * 1000;
    hands.test([makeHandFrame({ x: 0.5, y: 0.5, side: 'Right', open: 1, gap: 0.8, palm: 1 })], tMs);
    hands.step(dt);
    ride.step(dt, hands.list, hands, knob);
  }
  assert.equal(hands.list[0].wide, true);
  assert.equal(ride.shut, false);
});
