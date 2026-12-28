'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Hands = require('../hands.js');
const Conditioner = require('../conditioner.js');
const SpeciesFX = require('../fx.js');
const Decks = require('../deck.js');
const Demo = require('../demo.js');
const { createFakeAudioContext } = require('./helpers/fake-audio-context.js');
const { makeHandFrame } = require('./helpers/synthetic-hand.js');

function createHarness(opts) {
  const hands = Hands.make();
  const cond = Conditioner.make(opts);
  let tMs = 1000;

  function stepFrames(count, frameSpecOrFn, dtSec = 1 / 60) {
    let last = null;
    for (let i = 0; i < count; i++) {
      tMs += dtSec * 1000;
      const frames = typeof frameSpecOrFn === 'function' ? frameSpecOrFn(i, count) : frameSpecOrFn;
      if (frames !== null && frames !== undefined) {
        hands.test(frames, tMs);
      }
      hands.step(dtSec);
      last = cond.step(dtSec, hands);
    }
    return last;
  }

  return {
    hands,
    cond,
    stepFrames,
    get nowMs() { return tMs; },
  };
}

test('Handedness dispatch stays bound to Left/Right across horizontal hand crossings', () => {
  const { hands, stepFrames } = createHarness();

  // Left hand starts on left (x=0.25, high y=0.20, palm=+1); Right hand starts on right (x=0.75, low y=0.80)
  let out = stepFrames(30, () => [
    makeHandFrame({ x: 0.25, y: 0.20, side: 'Left', open: 1, gap: 0.8, palm: 1 }),
    makeHandFrame({ x: 0.75, y: 0.80, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);

  assert.equal(out.left.present, true);
  assert.equal(out.right.present, true);
  assert.equal(out.twoHands, true);
  assert.ok(out.offsets.reverb > 0.75, `expected high reverb from raised Left hand, got ${out.offsets.reverb}`);
  assert.ok(out.offsets.species > 0.08 && out.offsets.species < 0.30, `expected light species intensity from Left palm, got ${out.offsets.species}`);
  assert.ok(out.offsets.speciesTilt > 0.65, `expected crisp positive speciesTilt from Left palm, got ${out.offsets.speciesTilt}`);
  assert.ok(out.offsets.filter < -0.60, `expected negative LPF filter from lowered Right hand, got ${out.offsets.filter}`);

  // Smoothly cross hands across x=0.50 over 45 frames (0.75s): Left moves to x=0.75, Right moves to x=0.25
  out = stepFrames(45, (i, n) => {
    const u = (i + 1) / n;
    return [
      makeHandFrame({ x: 0.25 + 0.50 * u, y: 0.20, side: 'Left', open: 1, gap: 0.8, palm: 1 }),
      makeHandFrame({ x: 0.75 - 0.50 * u, y: 0.80, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
    ];
  });

  // Settle crossed positions and verify H.list is sorted by x (Right is index 0, Left is index 1)
  out = stepFrames(20, () => [
    makeHandFrame({ x: 0.75, y: 0.20, side: 'Left', open: 1, gap: 0.8, palm: 1 }),
    makeHandFrame({ x: 0.25, y: 0.80, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);

  assert.equal(hands.list.length, 2);
  assert.equal(hands.list[0].side, 'Right', 'H.list[0] is Right after crossing due to x-sorting');
  assert.equal(hands.list[1].side, 'Left', 'H.list[1] is Left after crossing due to x-sorting');

  // Despite reversed screen order, Left still drives reverb/species and Right still drives filter
  assert.ok(out.offsets.reverb > 0.75, `expected reverb to remain bound to Left after crossing, got ${out.offsets.reverb}`);
  assert.ok(out.offsets.species > 0.08 && out.offsets.species < 0.30, `expected species to remain bound to Left palm after crossing, got ${out.offsets.species}`);
  assert.ok(out.offsets.speciesTilt > 0.65, `expected speciesTilt to remain bound to Left palm after crossing, got ${out.offsets.speciesTilt}`);
  assert.ok(out.offsets.filter < -0.60, `expected filter to remain bound to Right after crossing, got ${out.offsets.filter}`);

  // Move crossed Left hand down to dry (y=0.82) and flip back-of-hand (palm=-1); Right stays low
  out = stepFrames(45, () => [
    makeHandFrame({ x: 0.75, y: 0.82, side: 'Left', open: 1, gap: 0.8, palm: -1 }),
    makeHandFrame({ x: 0.25, y: 0.80, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);

  assert.ok(out.offsets.reverb < 0.08, `expected Left lowering while crossed to dry reverb, got ${out.offsets.reverb}`);
  assert.ok(out.offsets.species > 0.80, `expected Left back-of-hand while crossed to drive intense species > 0.80, got ${out.offsets.species}`);
  assert.ok(out.offsets.speciesTilt < -0.60, `expected Left back-of-hand while crossed to drive deep negative speciesTilt, got ${out.offsets.speciesTilt}`);
  assert.ok(out.offsets.filter < -0.60, `expected Right filter to stay independent of Left motion, got ${out.offsets.filter}`);
});

test('Right-only single-hand play maps vertical y to bipolar filter with clean center deadband and zero bleed to Left axes', () => {
  const { stepFrames } = createHarness();

  // Center neutral band
  let out = stepFrames(25, () => [
    makeHandFrame({ x: 0.68, y: 0.50, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);
  assert.equal(out.right.present, true);
  assert.equal(out.left.present, false);
  assert.equal(out.twoHands, false);
  assert.equal(out.offsets.filter, 0, 'center Right hand sits in exact filter deadband');
  assert.equal(out.offsets.reverb, 0);
  assert.equal(out.offsets.species, 0);
  assert.equal(out.offsets.spread, 0);

  // Subtle tremor inside deadband (y=0.47..0.53) stays at 0
  out = stepFrames(15, (i) => [
    makeHandFrame({ x: 0.68, y: i % 2 === 0 ? 0.47 : 0.53, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);
  assert.equal(out.offsets.filter, 0, 'small motion inside center deadband stays neutral');

  // Raise Right hand -> positive HPF
  out = stepFrames(35, () => [
    makeHandFrame({ x: 0.68, y: 0.16, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);
  assert.ok(out.offsets.filter > 0.75, `expected raised Right hand HPF > 0.75, got ${out.offsets.filter}`);
  assert.equal(out.offsets.reverb, 0);
  assert.equal(out.offsets.species, 0);

  // Lower Right hand -> negative LPF
  out = stepFrames(45, () => [
    makeHandFrame({ x: 0.68, y: 0.84, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);
  assert.ok(out.offsets.filter < -0.75, `expected lowered Right hand LPF < -0.75, got ${out.offsets.filter}`);
  assert.equal(out.offsets.reverb, 0);
  assert.equal(out.offsets.species, 0);
});

test('Left-only single-hand play maps vertical y to Reverb wet send and palm/back facing smoothly to Species FX', () => {
  const { stepFrames } = createHarness();

  // Raised Left hand, palm facing camera
  let out = stepFrames(35, () => [
    makeHandFrame({ x: 0.30, y: 0.16, side: 'Left', open: 1, gap: 0.8, palm: 1 }),
  ]);
  assert.equal(out.left.present, true);
  assert.equal(out.right.present, false);
  assert.equal(out.twoHands, false);
  assert.ok(out.offsets.reverb > 0.80, `expected raised Left hand reverb > 0.80, got ${out.offsets.reverb}`);
  assert.ok(out.offsets.species >= 0.10 && out.offsets.species <= 0.25, `expected palm-facing light species near 0.15, got ${out.offsets.species}`);
  assert.ok(out.offsets.speciesTilt > 0.70, `expected palm-facing crisp speciesTilt > 0.70, got ${out.offsets.speciesTilt}`);
  assert.equal(out.offsets.filter, 0, 'Left hand must not affect Right filter');
  assert.equal(out.jumpPreview, 0);
  assert.equal(out.jumpCommit, 0);

  // Flip Left hand from palm (+1) to back (-1) and verify continuous monotonic increase with no cliff
  let maxStepDelta = 0;
  let prevSpecies = out.offsets.species;
  for (let i = 0; i < 45; i++) {
    out = stepFrames(1, () => [
      makeHandFrame({ x: 0.30, y: 0.82, side: 'Left', open: 1, gap: 0.8, palm: -1 }),
    ]);
    const delta = Math.abs(out.offsets.species - prevSpecies);
    if (delta > maxStepDelta) maxStepDelta = delta;
    prevSpecies = out.offsets.species;
  }
  assert.ok(maxStepDelta < 0.25, `expected smooth continuous species transition across neutral, max per-frame jump was ${maxStepDelta}`);
  assert.ok(out.offsets.species > 0.85, `expected back-of-hand deep/intense species > 0.85, got ${out.offsets.species}`);
  assert.ok(out.offsets.speciesTilt < -0.70, `expected back-of-hand deep speciesTilt < -0.70, got ${out.offsets.speciesTilt}`);
  assert.ok(out.offsets.reverb < 0.08, `expected lowered Left hand reverb < 0.08, got ${out.offsets.reverb}`);
  assert.equal(out.offsets.filter, 0);
});

test('Left-hand facing maps palm to light/crisp and back-of-hand to deep/intense without cancelling positive HUD Species FX baselines', () => {
  const fakeCtx = createFakeAudioContext();
  const fx = SpeciesFX.make(fakeCtx, { species: 1, bpm: 124 }); // Corona
  const { stepFrames } = createHarness();

  // (a) With baseline 0: palm (+1) -> light/crisp vs back (-1) -> deep/intense
  const palmOut = stepFrames(40, () => [
    makeHandFrame({ x: 0.30, y: 0.55, side: 'Left', open: 1, gap: 0.8, palm: 1 }),
  ]);
  fx.setGestureOffsets(palmOut.offsets);
  fakeCtx.advance(0.4);
  const palmFx = fx.getState();

  const backOut = stepFrames(45, () => [
    makeHandFrame({ x: 0.30, y: 0.55, side: 'Left', open: 1, gap: 0.8, palm: -1 }),
  ]);
  fx.setGestureOffsets(backOut.offsets);
  fakeCtx.advance(0.4);
  const backFx = fx.getState();

  assert.ok(palmOut.offsets.species < 0.25 && palmOut.offsets.species > 0.08, `palm intensity should be light (~0.15), got ${palmOut.offsets.species}`);
  assert.ok(backOut.offsets.species > 0.85, `back-of-hand intensity should be deep/intense (~1.0), got ${backOut.offsets.species}`);
  assert.ok(backFx.wetLevels.saturation > palmFx.wetLevels.saturation * 2.5,
    `back-of-hand must drive far deeper coloration than palm: back=${backFx.wetLevels.saturation}, palm=${palmFx.wetLevels.saturation}`);
  assert.ok(
    fx.nodes.coronaToneLP.frequency.valueAt(fakeCtx.currentTime) < 3000,
    'back-of-hand should tilt Corona tone darker/deeper'
  );

  // (b) With high positive HUD baseline 0.8: back-of-hand must stack to high intensity (NEVER cancel to 0!)
  fx.setBaselines({ species: 0.8 });
  fx.setGestureOffsets(backOut.offsets);
  fakeCtx.advance(0.4);
  const stackedFx = fx.getState();
  assert.ok(stackedFx.effective.species >= 0.95, `back-of-hand + 0.8 baseline must stack high, got ${stackedFx.effective.species}`);
  assert.ok(stackedFx.wetLevels.saturation > 0.55, `stacked saturation must stay high, got ${stackedFx.wetLevels.saturation}`);

  // (c) Removing Left hand springs offsets smoothly back to 0, restoring exact HUD baseline 0.8
  const goneOut = stepFrames(80, () => [], 1 / 60);
  fx.setGestureOffsets(goneOut.offsets);
  fakeCtx.advance(0.5);
  assert.equal(goneOut.offsets.species, 0);
  assert.equal(goneOut.offsets.speciesTilt, 0);
  const restoredFx = fx.getState();
  assert.ok(Math.abs(restoredFx.effective.species - 0.8) < 1e-6, `expected exact baseline 0.8 restored, got ${restoredFx.effective.species}`);
  assert.equal(restoredFx.effective.speciesTilt, 0);
});

test('Unpinched Right Hand horizontal motion never emits Beat Jump preview or commit', () => {
  const { stepFrames } = createHarness();

  // Establish open Right hand then sweep widely left-to-right-to-left unpinched
  stepFrames(15, () => [makeHandFrame({ x: 0.25, y: 0.50, side: 'Right', open: 1, gap: 0.8 })]);

  for (let i = 0; i < 60; i++) {
    const x = 0.20 + 0.65 * Math.sin((i / 60) * Math.PI);
    const out = stepFrames(1, () => [
      makeHandFrame({ x, y: 0.50, side: 'Right', open: 1, gap: 0.75 }),
    ]);
    assert.equal(out.right.pinching, false, 'unpinched hand must not lock pinch');
    assert.equal(out.jumpPreview, 0, 'unpinched horizontal motion must never preview Beat Jump');
    assert.equal(out.jumpCommit, 0, 'unpinched horizontal motion must never commit Beat Jump');
  }
});

test('Right Hand explicit thumb-index pinch drags quantized Beat Jump previews (±4/±8/±16/±32) and commits on release', () => {
  const { stepFrames } = createHarness();

  // Bring open Right hand to anchor x=0.50
  stepFrames(15, () => [makeHandFrame({ x: 0.50, y: 0.50, side: 'Right', open: 1, gap: 0.85 })]);

  // Pinch in place (open=1, gap=0.05) -> locks pinch with 0 preview (center deadband)
  let out = stepFrames(15, () => [makeHandFrame({ x: 0.50, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
  assert.equal(out.right.pinching, true, 'explicit thumb-index pinch should lock');
  assert.equal(out.right.shut, false, 'pinch with extended fingers must never be treated as a fist');
  assert.equal(out.jumpPreview, 0, 'pinching in place stays in drag deadband');
  assert.equal(out.jumpCommit, 0);

  // Drag right through each quantized positive step: +4, +8, +16, +32
  const positiveTargets = [
    { x: 0.58, expected: 4 },
    { x: 0.66, expected: 8 },
    { x: 0.75, expected: 16 },
    { x: 0.86, expected: 32 },
  ];
  for (const step of positiveTargets) {
    out = stepFrames(18, () => [makeHandFrame({ x: step.x, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
    assert.equal(out.right.pinching, true);
    assert.equal(out.jumpPreview, step.expected, `expected +${step.expected} preview at x=${step.x}, got ${out.jumpPreview}`);
    assert.equal(out.jumpCommit, 0, 'commit must not fire while pinch is still held');
  }

  // Release pinch -> commits +32 on a single frame and clears preview
  let commits = [];
  for (let i = 0; i < 20; i++) {
    out = stepFrames(1, () => [makeHandFrame({ x: 0.86, y: 0.50, side: 'Right', open: 1, gap: 0.85 })]);
    if (out.jumpCommit !== 0) commits.push(out.jumpCommit);
  }
  assert.deepEqual(commits, [32], 'releasing pinch must commit +32 exactly once');
  assert.equal(out.right.pinching, false);
  assert.equal(out.jumpPreview, 0);

  // Now test negative drag (-8) from anchor x=0.70 -> x=0.54 and release
  stepFrames(15, () => [makeHandFrame({ x: 0.70, y: 0.50, side: 'Right', open: 1, gap: 0.85 })]);
  stepFrames(15, () => [makeHandFrame({ x: 0.70, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
  out = stepFrames(20, () => [makeHandFrame({ x: 0.54, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
  assert.equal(out.jumpPreview, -8, `expected -8 preview, got ${out.jumpPreview}`);

  commits = [];
  for (let i = 0; i < 20; i++) {
    out = stepFrames(1, () => [makeHandFrame({ x: 0.54, y: 0.50, side: 'Right', open: 1, gap: 0.85 })]);
    if (out.jumpCommit !== 0) commits.push(out.jumpCommit);
  }
  assert.deepEqual(commits, [-8], 'releasing negative pinch drag must commit -8 once');
  assert.equal(out.jumpCommits, 2);
});

test('Fist, curled fingers, Left-hand pinch, and hand exit during pinch never emit spurious Beat Jump commits', () => {
  const { stepFrames } = createHarness();

  // 1. Right fist dragging horizontally must never lock pinch
  stepFrames(15, () => [makeHandFrame({ x: 0.50, y: 0.50, side: 'Right', open: 0, gap: 0.05 })]);
  let out = stepFrames(20, () => [makeHandFrame({ x: 0.75, y: 0.50, side: 'Right', open: 0, gap: 0.05 })]);
  assert.equal(out.right.pinching, false, 'fist must not lock pinch');
  assert.equal(out.jumpPreview, 0);
  assert.equal(out.jumpCommit, 0);

  // 2. Left hand pinching and dragging must never trigger Beat Jump
  stepFrames(15, () => [makeHandFrame({ x: 0.30, y: 0.50, side: 'Left', open: 1, gap: 0.05 })]);
  out = stepFrames(20, () => [makeHandFrame({ x: 0.55, y: 0.50, side: 'Left', open: 1, gap: 0.05 })]);
  assert.equal(out.jumpPreview, 0);
  assert.equal(out.jumpCommit, 0);

  // 3. Exiting frame while Right hand is pinching cancels without committing
  stepFrames(15, () => [makeHandFrame({ x: 0.50, y: 0.50, side: 'Right', open: 1, gap: 0.85 })]);
  stepFrames(15, () => [makeHandFrame({ x: 0.50, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
  out = stepFrames(18, () => [makeHandFrame({ x: 0.68, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
  assert.equal(out.jumpPreview, 8);

  let spuriousCommit = 0;
  for (let i = 0; i < 20; i++) {
    out = stepFrames(1, () => []);
    if (out.jumpCommit !== 0) spuriousCommit = out.jumpCommit;
  }
  assert.equal(spuriousCommit, 0, 'leaving frame while pinching must cancel cleanly without committing');
  assert.equal(out.jumpPreview, 0);
  assert.equal(out.right.pinching, false);
});

test('Single Left-hand fist engages/releases Freeze without conflicting with single Right-hand fist', () => {
  const { stepFrames } = createHarness();

  // Open both hands first
  stepFrames(15, () => [
    makeHandFrame({ x: 0.28, y: 0.45, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.72, y: 0.50, side: 'Right', open: 1, gap: 0.8 }),
  ]);

  // Single Right-hand fist while Left is open must NOT engage Freeze or stageAdvance
  let out = stepFrames(30, () => [
    makeHandFrame({ x: 0.28, y: 0.45, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.72, y: 0.50, side: 'Right', open: 0, gap: 0.2 }),
  ]);
  assert.equal(out.singleFreeze, false, 'Right-only fist must never engage Freeze');
  assert.equal(out.offsets.freeze, 0);
  assert.equal(out.stageAdvance, false);
  assert.equal(out.doubleFistArmed, false);

  // Open Right, close Left into fist -> engages single-left-fist Freeze
  let enteredCount = 0;
  for (let i = 0; i < 30; i++) {
    out = stepFrames(1, () => [
      makeHandFrame({ x: 0.28, y: 0.45, side: 'Left', open: 0, gap: 0.2 }),
      makeHandFrame({ x: 0.72, y: 0.50, side: 'Right', open: 1, gap: 0.8 }),
    ]);
    if (out.freezeEntered) enteredCount++;
    assert.equal(out.stageAdvance, false);
  }
  assert.equal(enteredCount, 1, 'freezeEntered should fire once when single Left fist locks');
  assert.equal(out.singleFreeze, true);
  assert.equal(out.left.shut, true);
  assert.equal(out.doubleFistArmed, false);
  assert.ok(out.offsets.freeze > 0.75, `expected freeze > 0.75 while Left fist held, got ${out.offsets.freeze}`);

  // Open Left hand -> releases Freeze cleanly
  let releasedCount = 0;
  for (let i = 0; i < 30; i++) {
    out = stepFrames(1, () => [
      makeHandFrame({ x: 0.28, y: 0.45, side: 'Left', open: 1, gap: 0.8 }),
      makeHandFrame({ x: 0.72, y: 0.50, side: 'Right', open: 1, gap: 0.8 }),
    ]);
    if (out.freezeReleased) releasedCount++;
    assert.equal(out.stageAdvance, false);
  }
  assert.equal(releasedCount, 1, 'freezeReleased should fire once when Left fist opens');
  assert.equal(out.singleFreeze, false);
  assert.ok(out.offsets.freeze < 0.05, `expected freeze to decay near 0 on release, got ${out.offsets.freeze}`);
});

test('Two open hands spread (apart) scales macro Species spread offset and recedes when closed or single-hand', () => {
  const { stepFrames } = createHarness();

  // Close together open hands
  let out = stepFrames(30, () => [
    makeHandFrame({ x: 0.42, y: 0.45, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.58, y: 0.45, side: 'Right', open: 1, gap: 0.8 }),
  ]);
  assert.equal(out.twoHands, true);
  assert.ok(out.offsets.spread < 0.12, `expected low spread when hands close, got ${out.offsets.spread}`);

  // Spread wide open
  out = stepFrames(40, () => [
    makeHandFrame({ x: 0.12, y: 0.45, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.88, y: 0.45, side: 'Right', open: 1, gap: 0.8 }),
  ]);
  assert.ok(out.offsets.spread > 0.75, `expected high spread > 0.75 when hands spread wide, got ${out.offsets.spread}`);

  // Drop Right hand -> spread smoothly decays toward 0
  out = stepFrames(60, () => [
    makeHandFrame({ x: 0.12, y: 0.45, side: 'Left', open: 1, gap: 0.8 }),
  ]);
  assert.equal(out.twoHands, false);
  assert.ok(out.offsets.spread < 0.05, `expected spread to decay to ~0 with one hand, got ${out.offsets.spread}`);
});

test('Double-Fist Pop requires ~0.3s dwell build-up wash, hands off smoothly from single Freeze, and disambiguates single-hand open', () => {
  const { stepFrames } = createHarness();

  // Establish both open hands
  stepFrames(15, () => [
    makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
  ]);

  // Brief double fist (~0.15s < 0.3s dwell) -> must NOT arm or advance on open
  let out = stepFrames(9, () => [
    makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 0, gap: 0.2 }),
    makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 0, gap: 0.2 }),
  ]);
  assert.equal(out.doubleFistArmed, false, 'brief <0.3s double fist must not arm');

  let advances = 0;
  for (let i = 0; i < 15; i++) {
    out = stepFrames(1, () => [
      makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 1, gap: 0.8 }),
      makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
    ]);
    if (out.stageAdvance) advances++;
  }
  assert.equal(advances, 0, 'opening before ~0.3s dwell must not fire stageAdvance');

  // Full ~0.35s double-fist dwell -> arms Double-Fist Pop with subtle pre-switch build-up wash
  out = stepFrames(32, () => [
    makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 0, gap: 0.2 }),
    makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 0, gap: 0.2 }),
  ]);
  assert.equal(out.doubleFistArmed, true, 'holding both fists past ~0.3s should arm Double-Fist Pop');
  assert.equal(out.buildUpWash, true);
  assert.ok(out.offsets.freeze >= 0.25 && out.offsets.freeze <= 0.65,
    `expected subtle pre-switch build-up wash in [0.25, 0.65], got ${out.offsets.freeze}`);
  assert.equal(out.stageAdvance, false, 'stageAdvance fires on simultaneous open, not while held shut');

  // Open BOTH fists simultaneously -> fires stageAdvance exactly once and clears wash
  let released = 0;
  for (let i = 0; i < 20; i++) {
    out = stepFrames(1, () => [
      makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 1, gap: 0.8 }),
      makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
    ]);
    if (out.stageAdvance) advances++;
    if (out.freezeReleased) released++;
  }
  assert.equal(advances, 1, 'opening both fists simultaneously must fire stageAdvance once');
  assert.equal(out.stageAdvances, 1);
  assert.equal(out.doubleFistArmed, false);
  assert.ok(released >= 1, 'Double-Fist Pop release should emit freezeReleased for quantized wash drop');

  // Wait out post-pop cooldown (~0.4s)
  stepFrames(25, () => [
    makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
  ]);

  // Smooth handoff from Single-Left-Fist Freeze -> Double-Fist Pop (no jarring drop to 0)
  out = stepFrames(28, () => [
    makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 0, gap: 0.2 }),
    makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
  ]);
  assert.equal(out.singleFreeze, true);
  assert.ok(out.offsets.freeze > 0.75);

  let minFreezeDuringHandoff = Infinity;
  for (let i = 0; i < 32; i++) {
    out = stepFrames(1, () => [
      makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 0, gap: 0.2 }),
      makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 0, gap: 0.2 }),
    ]);
    if (out.offsets.freeze < minFreezeDuringHandoff) minFreezeDuringHandoff = out.offsets.freeze;
  }
  assert.ok(minFreezeDuringHandoff > 0.30,
    `expected smooth handoff from single Freeze to double-fist wash without zero dip, min was ${minFreezeDuringHandoff}`);
  assert.equal(out.doubleFistArmed, true);

  // Disambiguation: open ONLY Right hand while keeping Left shut -> disarms without firing stageAdvance
  let spuriousAdv = 0;
  for (let i = 0; i < 55; i++) {
    out = stepFrames(1, () => [
      makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 0, gap: 0.2 }),
      makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
    ]);
    if (out.stageAdvance) spuriousAdv++;
  }
  assert.equal(spuriousAdv, 0, 'opening only one fist must never fire Double-Fist Pop stageAdvance');
  assert.equal(out.doubleFistArmed, false, 'lone-hand open must disarm Double-Fist Pop');
});

test('Hand-leave smoothly springs gesture offsets to neutral over ~0.6s dt-independently while preserving latched SpeciesFX baselines', () => {
  const fakeCtx = createFakeAudioContext();
  const fx = SpeciesFX.make(fakeCtx, { species: 0, bpm: 124 });
  fx.setBaselines({ filter: 0.25, reverb: 0.30, species: 0.20 });

  const { stepFrames } = createHarness();

  // Drive both hands to strong offsets (raised wide open, Left back-of-hand for intense species)
  let out = stepFrames(40, () => [
    makeHandFrame({ x: 0.14, y: 0.18, side: 'Left', open: 1, gap: 0.8, palm: -1 }),
    makeHandFrame({ x: 0.86, y: 0.18, side: 'Right', open: 1, gap: 0.8, palm: 1 }),
  ]);
  fx.setGestureOffsets(out.offsets);
  fakeCtx.advance(0.25);

  const peak = Object.assign({}, out.offsets);
  assert.ok(peak.filter > 0.70, `expected peak filter > 0.70, got ${peak.filter}`);
  assert.ok(peak.reverb > 0.80, `expected peak reverb > 0.80, got ${peak.reverb}`);
  assert.ok(peak.species > 0.65, `expected peak species > 0.65, got ${peak.species}`);
  assert.ok(peak.spread > 0.70, `expected peak spread > 0.70, got ${peak.spread}`);

  const peakFx = fx.getState();
  assert.ok(peakFx.effective.filter > 0.90, 'gestures stack additively on top of UI baseline filter');
  assert.ok(peakFx.effective.reverb > 0.95, 'gestures stack additively on top of UI baseline reverb');

  // Remove hands from frame: verify smooth intermediate glide at 0.15s (not instant snap)
  out = stepFrames(9, () => [], 1 / 60);
  fx.setGestureOffsets(out.offsets);
  fakeCtx.advance(0.15);
  assert.ok(out.offsets.filter > peak.filter * 0.20 && out.offsets.filter < peak.filter * 0.75,
    `expected smooth mid-glide filter at 0.15s, got ${out.offsets.filter} (peak ${peak.filter})`);
  assert.ok(out.offsets.reverb > peak.reverb * 0.20 && out.offsets.reverb < peak.reverb * 0.75,
    `expected smooth mid-glide reverb at 0.15s, got ${out.offsets.reverb} (peak ${peak.reverb})`);

  // At ~0.60s total away (27 more frames = 36 total), offsets have glided back near neutral (< 0.08)
  out = stepFrames(27, () => [], 1 / 60);
  fx.setGestureOffsets(out.offsets);
  fakeCtx.advance(0.45);
  assert.ok(Math.abs(out.offsets.filter) < 0.08, `expected filter near 0 by 0.6s, got ${out.offsets.filter}`);
  assert.ok(out.offsets.reverb < 0.08, `expected reverb near 0 by 0.6s, got ${out.offsets.reverb}`);
  assert.ok(Math.abs(out.offsets.species) < 0.08, `expected species near 0 by 0.6s, got ${out.offsets.species}`);
  assert.ok(out.offsets.spread < 0.08, `expected spread near 0 by 0.6s, got ${out.offsets.spread}`);

  // By 1.2s away, offsets snap cleanly to 0 while SpeciesFX retains latched UI baselines
  out = stepFrames(36, () => [], 1 / 60);
  fx.setGestureOffsets(out.offsets);
  fakeCtx.advance(0.60);
  assert.equal(out.offsets.filter, 0);
  assert.equal(out.offsets.reverb, 0);
  assert.equal(out.offsets.species, 0);
  assert.equal(out.offsets.spread, 0);
  assert.equal(out.offsets.freeze, 0);

  const restedFx = fx.getState();
  assert.equal(restedFx.effective.filter, 0.25, 'latched baseline filter preserved after hand leave');
  assert.equal(restedFx.effective.reverb, 0.30, 'latched baseline reverb preserved after hand leave');
  assert.equal(restedFx.effective.species, 0.20, 'latched baseline species preserved after hand leave');
  assert.ok(restedFx.feedback.dub < SpeciesFX.MAX_FEEDBACK, 'dub feedback stays strictly sub-unity');

  // Verify dt-independence: 30 Hz vs 60 Hz over 0.30s spring-back matches closely
  const h60 = createHarness();
  const h30 = createHarness();
  h60.stepFrames(40, () => [makeHandFrame({ x: 0.72, y: 0.18, side: 'Right', open: 1, gap: 0.8 })], 1 / 60);
  h30.stepFrames(20, () => [makeHandFrame({ x: 0.72, y: 0.18, side: 'Right', open: 1, gap: 0.8 })], 1 / 30);
  const g60 = h60.stepFrames(18, () => [], 1 / 60);
  const g30 = h30.stepFrames(9, () => [], 1 / 30);
  assert.ok(Math.abs(g60.offsets.filter - g30.offsets.filter) < 0.04,
    `expected dt-independent spring-back (60Hz=${g60.offsets.filter}, 30Hz=${g30.offsets.filter})`);
});

test('Exit-velocity, frame-border, and 3D+2D fist guards prevent ghost-fist latches and spurious stage advances', () => {
  const { stepFrames } = createHarness();

  // 1. Fast downward exit while curling Left hand into a fist must NEVER latch Freeze
  stepFrames(15, () => [makeHandFrame({ x: 0.30, y: 0.35, side: 'Left', open: 1, gap: 0.8 })]);
  let latchedGhost = false;
  for (let i = 0; i < 18; i++) {
    const y = 0.35 + (i + 1) * 0.036; // ~2.16 screen units/s exit velocity
    const out = stepFrames(1, () => [
      makeHandFrame({ x: 0.30, y: Math.min(0.98, y), side: 'Left', open: 0, gap: 0.2 }),
    ]);
    if (out.singleFreeze || out.left.shut) latchedGhost = true;
  }
  assert.equal(latchedGhost, false, 'fast exiting hand curling into fist must never latch ghost Freeze');

  // 2. Fast exiting pair of hands curling must NEVER arm Double-Fist Pop or fire stageAdvance
  const h2 = createHarness();
  h2.stepFrames(15, () => [
    makeHandFrame({ x: 0.32, y: 0.35, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.68, y: 0.35, side: 'Right', open: 1, gap: 0.8 }),
  ]);
  let armedGhost = false;
  let advGhost = false;
  for (let i = 0; i < 24; i++) {
    const y = 0.35 + (i + 1) * 0.028; // ~1.68 screen units/s
    const out = h2.stepFrames(1, () => [
      makeHandFrame({ x: 0.32, y: Math.min(0.98, y), side: 'Left', open: 0, gap: 0.2 }),
      makeHandFrame({ x: 0.68, y: Math.min(0.98, y), side: 'Right', open: 0, gap: 0.2 }),
    ]);
    if (out.doubleFistArmed) armedGhost = true;
    if (out.stageAdvance) advGhost = true;
  }
  assert.equal(armedGhost, false, 'fast exiting fists must never arm Double-Fist Pop');
  assert.equal(advGhost, false, 'fast exiting fists must never fire stageAdvance');

  // 3. Partial curl or pinch must NEVER latch a fist
  const h3 = createHarness();
  const curlOut = h3.stepFrames(35, () => [
    makeHandFrame({ x: 0.30, y: 0.50, side: 'Left', open: 0.45, gap: 0.15 }),
    makeHandFrame({ x: 0.70, y: 0.50, side: 'Right', open: 1.0, gap: 0.05 }),
  ]);
  assert.equal(curlOut.left.shut, false, 'partial curl must not be validated as a fist');
  assert.equal(curlOut.singleFreeze, false);
  assert.equal(curlOut.doubleFistArmed, false);

  // 4. Hands leaving frame while Double-Fist is armed must disarm WITHOUT firing stageAdvance
  const h4 = createHarness();
  h4.stepFrames(15, () => [
    makeHandFrame({ x: 0.30, y: 0.50, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.70, y: 0.50, side: 'Right', open: 1, gap: 0.8 }),
  ]);
  let out4 = h4.stepFrames(32, () => [
    makeHandFrame({ x: 0.30, y: 0.50, side: 'Left', open: 0, gap: 0.2 }),
    makeHandFrame({ x: 0.70, y: 0.50, side: 'Right', open: 0, gap: 0.2 }),
  ]);
  assert.equal(out4.doubleFistArmed, true);

  let exitAdvance = false;
  for (let i = 0; i < 40; i++) {
    out4 = h4.stepFrames(1, () => []);
    if (out4.stageAdvance) exitAdvance = true;
  }
  assert.equal(exitAdvance, false, 'dropping hands out of frame while double-fist armed must never fire stageAdvance');
  assert.equal(out4.doubleFistArmed, false);
});

test('End-to-end seam: Conditioner drives Decks.beatJump, Decks.advanceMixStage, and SpeciesFX cleanly', () => {
  const fakeCtx = createFakeAudioContext();
  const decks = Decks.make(fakeCtx, { quantize: 'beat' });
  const pair = Demo.synthesizePair(fakeCtx);
  decks.loadBuffer('A', pair.A.buffer, { name: pair.A.name });
  decks.loadBuffer('B', pair.B.buffer, { name: pair.B.name });
  decks.play('A');
  fakeCtx.advance(1.0);

  const { stepFrames } = createHarness();

  // 1. Right-hand pinch drag +8 beats -> commits phase-locked decks.beatJump(+8)
  stepFrames(15, () => [makeHandFrame({ x: 0.45, y: 0.50, side: 'Right', open: 1, gap: 0.85 })]);
  stepFrames(15, () => [makeHandFrame({ x: 0.45, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
  let previewOut = stepFrames(20, () => [makeHandFrame({ x: 0.61, y: 0.50, side: 'Right', open: 1, gap: 0.05 })]);
  assert.equal(previewOut.jumpPreview, 8);

  const posBefore = decks.getPosition('A');
  let jumpRes = null;
  for (let i = 0; i < 20; i++) {
    const out = stepFrames(1, () => [makeHandFrame({ x: 0.61, y: 0.50, side: 'Right', open: 1, gap: 0.85 })]);
    if (out.jumpCommit !== 0) {
      jumpRes = decks.beatJump(out.jumpCommit);
    }
  }
  assert.ok(jumpRes && jumpRes.ok && jumpRes.beats === 8, 'pinch release must drive decks.beatJump(+8)');
  assert.notEqual(decks.getPosition('A'), posBefore, 'Deck A position advanced via Beat Jump');

  // 2. Double-Fist Pop -> drives decks.advanceMixStage() from solo -> layered -> swapped
  stepFrames(15, () => [
    makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
  ]);
  stepFrames(32, () => [
    makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 0, gap: 0.2 }),
    makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 0, gap: 0.2 }),
  ]);

  let advRes = null;
  for (let i = 0; i < 20; i++) {
    const out = stepFrames(1, () => [
      makeHandFrame({ x: 0.30, y: 0.48, side: 'Left', open: 1, gap: 0.8 }),
      makeHandFrame({ x: 0.70, y: 0.48, side: 'Right', open: 1, gap: 0.8 }),
    ]);
    decks.fx.setGestureOffsets(out.offsets);
    if (out.stageAdvance) {
      advRes = decks.advanceMixStage();
    }
  }
  assert.ok(advRes && advRes.ok && advRes.action === 'layer_in', 'first Double-Fist Pop advances Solo -> Layer In');
  assert.equal(decks.getMixState().stage, 'layered');
});

test('Corner hand monitor draws thumb-index pinch bar strictly on Right Hand across crossings and omits it for Left-only', () => {
  function makeMockCanvas(width = 170, height = 128) {
    const arcs = [];
    const ctx2d = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      globalAlpha: 1,
      imageSmoothingEnabled: true,
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fill() {},
      setLineDash() {},
      arc(cx, cy, r) { arcs.push({ cx, cy, r }); },
    };
    return {
      width,
      height,
      arcs,
      getContext() { return ctx2d; },
    };
  }

  // 1. Crossed hands: Right on left side (x=0.22), Left on right side (x=0.78)
  const { hands, stepFrames } = createHarness();
  stepFrames(20, () => [
    makeHandFrame({ x: 0.78, y: 0.45, side: 'Left', open: 1, gap: 0.8 }),
    makeHandFrame({ x: 0.22, y: 0.45, side: 'Right', open: 1, gap: 0.4 }),
  ]);
  assert.equal(hands.list.length, 2);
  assert.equal(hands.list[0].side, 'Right');
  assert.equal(hands.list[1].side, 'Left');

  const canvasCrossed = makeMockCanvas(170, 128);
  hands.monitor(canvasCrossed, 1000, false);
  assert.equal(canvasCrossed.arcs.length, 2, 'expected 2 pinch tip markers drawn for the Right hand');
  for (const a of canvasCrossed.arcs) {
    assert.ok(a.cx < canvasCrossed.width * 0.5,
      `pinch bar must stay on Right hand (left half x=${a.cx}), never jump onto crossed Left hand`);
  }

  // 2. Left-only hand: no pinch bar should be drawn
  const hLeftOnly = createHarness();
  hLeftOnly.stepFrames(20, () => [
    makeHandFrame({ x: 0.72, y: 0.45, side: 'Left', open: 1, gap: 0.4 }),
  ]);
  const canvasLeft = makeMockCanvas(170, 128);
  hLeftOnly.hands.monitor(canvasLeft, 1000, false);
  assert.equal(canvasLeft.arcs.length, 0, 'Left-only hand must not draw Right-hand pinch bar');
});
