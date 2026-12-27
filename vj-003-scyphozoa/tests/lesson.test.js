'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Lesson = require('../lesson.js');
const { createFakeLessonHost } = require('./helpers/fake-lesson-host.js');

test('Tutorial seam: starts at Step 0 (Pinch), advances on completion, and handles Skip', () => {
  const host = createFakeLessonHost();
  const nextCalls = [];
  const endCalls = [];
  const lesson = Lesson.make(host, {
    calm: false,
    next: i => nextCalls.push(i),
    end: done => endCalls.push(done),
  });

  assert.equal(lesson.STEPS.length, 6);
  assert.deepEqual(
    lesson.STEPS.map(s => s.word),
    ['Pinch', 'Turn', 'Fist', 'Open', 'Apart', 'Two fists']
  );

  let beat = 0;
  const rate = 2.14;
  const dt = 0.05;
  const makeState = hand => ({
    dt,
    beat,
    rate,
    hands: hand ? [hand] : [],
    shut: false,
    armed: false,
    turns: 0,
    deep: 0,
    aspect: 4 / 3,
    colour: '#0b0b0b',
  });

  lesson.start(makeState(null));
  assert.equal(lesson.on, true);
  assert.equal(lesson.i, 0);
  assert.equal(host.elements['#lesson'].hidden, false);
  assert.equal(host.elements['#word'].textContent, 'Pinch');
  assert.equal(host.elements['#nth'].textContent, '1/6');

  // Step 0 (Pinch): pinch closed (gap <= 0.17) past hold threshold
  for (let i = 0; i < 12; i++) {
    beat += dt * rate;
    lesson.step(makeState({ gap: 0.1, shut: false, wide: true, turn: 0, x: 0.5, y: 0.5 }));
  }
  assert.ok(lesson.p >= 0.49, `expected first half of Pinch complete, got p=${lesson.p}`);

  // Spread thumb and index wide (gap >= 0.62) past hold + age > 0.9 s
  for (let i = 0; i < 12; i++) {
    beat += dt * rate;
    lesson.step(makeState({ gap: 0.85, shut: false, wide: true, turn: 0, x: 0.5, y: 0.5 }));
  }
  assert.deepEqual(nextCalls, [0], 'expected on.next(0) after completing Pinch');

  // Continue stepping past beat crossing (>0.75 s after win) to enter Step 1 (Turn)
  for (let i = 0; i < 30 && lesson.i === 0; i++) {
    beat += dt * rate;
    lesson.step(makeState({ gap: 0.85, shut: false, wide: true, turn: 0, x: 0.5, y: 0.5 }));
  }
  assert.equal(lesson.i, 1);
  assert.equal(host.elements['#word'].textContent, 'Turn');
  assert.equal(host.elements['#nth'].textContent, '2/6');

  // Clicking Skip stops the tutorial cleanly
  host.elements['#skip'].click();
  assert.equal(lesson.on, false);
  assert.equal(host.elements['#lesson'].hidden, true);
  assert.deepEqual(endCalls, [false]);
});
