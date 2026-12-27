'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Gel = require('../gel.js');

test('Liquid Metal Simulation seam: resting disc stays finite, centered, and calm', () => {
  const gel = Gel.make(21);

  // 21 concentric hex rings around center -> 1 + 3 * 21 * 22 = 1387 particles
  assert.equal(gel.N, 1387);
  assert.ok(Math.abs(gel.RMAX - 0.945) < 1e-6);

  for (let step = 0; step < 10; step++) {
    gel.step(1 / 60);
  }

  for (let i = 0; i < gel.N; i++) {
    assert.ok(Number.isFinite(gel.x[i]) && Number.isFinite(gel.y[i]), `non-finite position at particle ${i}`);
    assert.ok(Math.hypot(gel.x[i], gel.y[i]) < 1.2, `particle ${i} escaped resting disc`);
  }
  assert.ok(Math.hypot(gel.cx, gel.cy) < 0.02, `expected center near origin, got (${gel.cx}, ${gel.cy})`);
  assert.ok(gel.energy < 0.05, `expected low resting energy, got ${gel.energy}`);
});

test('Liquid Metal Simulation seam: muscle contraction adds kinetic energy and reset restores rest state', () => {
  const gel = Gel.make(8);
  assert.equal(gel.N, 1 + 3 * 8 * 9);

  gel.muscle = (u, a) => 1 - 0.25 * u * u * (0.7 + 0.3 * Math.cos(a));
  for (let step = 0; step < 8; step++) {
    gel.step(1 / 60);
  }
  assert.ok(Number.isFinite(gel.energy) && gel.energy > 0.05, `expected nonzero muscle energy, got ${gel.energy}`);

  gel.reset();
  assert.equal(gel.angle, 0);
  for (let i = 0; i < gel.N; i++) {
    assert.equal(gel.x[i], gel.qx[i]);
    assert.equal(gel.y[i], gel.qy[i]);
    assert.equal(gel.vx[i], 0);
    assert.equal(gel.vy[i], 0);
  }
});
