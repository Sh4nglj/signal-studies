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
  assert.ok(
    ctx.automation.some(e => e.op === 'cancelAndHoldAtTime' || e.op === 'cancelScheduledValues'),
    'expected cancellation automation calls'
  );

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

test('Click-free synthesis: overlapping kicks, upper bus, and chords have no abrupt gain discontinuities', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.quant = false;
  S.mode = 0; // mode 0 ducks both pump and upper on kicks
  S.start(0);
  // High force (lvl = 4) triggers syncopated kicks at q=14 -> q=0 (2 sixteenths apart)
  // where pump.gain and upper.gain are still recovering from the prior kick.
  S.set(Object.assign({}, DEFAULT_CONTROLS, { force: 0.95 }), 0);
  S.run(34 * S.sixteenth);

  // Also test overlapping dub chords (mode 1 has STAB = [3, 6, 14], and deep dive stretches decay)
  S.mode = 1;
  const chordT1 = 35 * S.sixteenth;
  const chordT2 = chordT1 + 0.12; // overlaps while previous chord envelope is still well above 0
  ctx.setTime(chordT1);
  S.stab(1.0);
  ctx.setTime(chordT2);
  S.stab(0.75);

  // Check every scheduled event on pump/upper/stab gains for step discontinuities (> 0.05 jump in 2 microseconds)
  const automatedGains = ctx.nodesByKind('gain').filter(g =>
    g.gain.events.some(e => e.op === 'linearRampToValueAtTime')
  );
  assert.ok(automatedGains.length >= 3, 'expected automated ducking and chord envelope gain nodes');

  for (const g of automatedGains) {
    const times = new Set(g.gain.events.map(e => e.time).filter(t => t > 0));
    for (const t of times) {
      const before = g.gain.valueAt(Math.max(0, t - 1e-5));
      const at = g.gain.valueAt(t);
      assert.ok(
        Math.abs(at - before) < 0.05,
        `abrupt gain jump on gain node ${g.id} at t=${t.toFixed(4)}: ${before.toFixed(4)} -> ${at.toFixed(4)}`
      );
    }
  }
});

test('Bar-boundary sub-rumble crossfades cleanly and setMains stops prior rumble voices', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.quant = false;
  S.start(0);
  S.set(Object.assign({}, DEFAULT_CONTROLS, { force: 0.8 }), 0);
  // Run two full bars so bar 0 starts rumble 1 and bar 1 crossfades to rumble 2
  S.run(17 * S.sixteenth);

  const bar1Time = 16 * S.sixteenth;
  const rumbleSources = ctx.nodesByKind('bufferSource').filter(
    s => s.loop && s.buffer && Math.abs(s.buffer.duration - 16 * S.sixteenth) < 0.02
  );
  assert.equal(rumbleSources.length, 2, 'expected two bar-boundary rumble voices across two bars');

  const [r1, r2] = rumbleSources;
  assert.equal(r1.stopped, true, 'first rumble voice should be scheduled to stop at bar 1');
  const r1Stop = r1.stops[0].when;
  assert.ok(r1Stop > bar1Time, 'first rumble voice should stop after crossfade begins');

  // Verify each rumble voice has a dedicated fade gain that ramps smoothly to/from 0
  const r1Gain = r1.connections.find(n => n.kind === 'gain');
  const r2Gain = r2.connections.find(n => n.kind === 'gain');
  assert.ok(r1Gain && r2Gain && r1Gain !== r2Gain, 'each rumble voice should have its own crossfade gain node');
  assert.ok(r1Gain.gain.valueAt(bar1Time - 1e-4) > 0.9, 'first rumble should be at full gain before bar 1');
  assert.ok(r1Gain.gain.valueAt(r1Stop) < 0.02, 'first rumble gain should reach ~0 before stop()');
  assert.ok(r2Gain.gain.valueAt(bar1Time) < 0.02, 'second rumble should fade in from 0 at bar 1');
  assert.ok(r2Gain.gain.valueAt(bar1Time + 0.05) > 0.9, 'second rumble should reach full gain after crossfade');

  // Retuning mains must stop the active rumble voice cleanly
  ctx.setTime(bar1Time + 0.2);
  S.setMains(50);
  assert.equal(r2.stopped, true, 'setMains must stop prior active rumble voice');
  assert.ok(r2Gain.gain.valueAt(r2.stops[0].when) < 0.02, 'prior rumble voice should fade to 0 before stopping on setMains');
});

test('Surfacing from a Dive ramps wet echo and room output smoothly over 250-300 ms', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.quant = true;
  S.start(0);

  const room = ctx.nodesByKind('convolver')[0];
  const roomOut = room.connections.find(n => n.kind === 'gain');
  const wet = roomOut.connections.find(n => n.kind === 'gain');
  assert.ok(roomOut && wet, 'expected convolver -> roomOut -> wet signal path');

  // Dive deeply for 4 seconds with neutral/dark colour so d (wall depth) is high
  S.sink = 1;
  let t = 0;
  for (let i = 0; i < 120; i++) {
    t += 0.033;
    ctx.setTime(t);
    S.set(DEFAULT_CONTROLS, t);
    S.run(t + 0.12);
  }
  const submergedDepth = S.depth(t);
  assert.ok(submergedDepth > 0.7, `expected deep dive before surfacing, got ${submergedDepth}`);
  const wetBefore = wet.gain.valueAt(t);
  const roomBefore = roomOut.gain.valueAt(t);
  assert.ok(wetBefore < 0.8, `expected wet attenuated while submerged, got ${wetBefore}`);

  // Release Sink and advance until surface event fires on a half-bar
  S.sink = 0;
  let surfaceTime = null;
  for (let i = 0; i < 60 && surfaceTime === null; i++) {
    t += 0.033;
    ctx.setTime(t);
    S.set(DEFAULT_CONTROLS, t);
    S.run(t + 0.12);
    const ev = S.events.find(e => e.type === 'surface');
    if (ev) surfaceTime = ev.t;
  }
  assert.ok(surfaceTime !== null, 'expected surface event when opening hand after deep Dive');

  // Continue realistic 33 ms control ticks for 350 ms past surfacing
  const endT = surfaceTime + 0.35;
  while (t < endT) {
    t += 0.033;
    ctx.setTime(t);
    S.set(DEFAULT_CONTROLS, t);
    S.run(t + 0.12);
  }

  // Verify wet and roomOut used 250-300 ms time constants rather than snapping in 22 ms:
  // At +22 ms, a 22 ms tau would already have covered ~63% of the gap,
  // whereas a 250-300 ms tau covers only ~7-9% of the gap.
  const wetAt22ms = wet.gain.valueAt(surfaceTime + 0.022);
  const wetAt250ms = wet.gain.valueAt(surfaceTime + 0.250);
  const wetFrac22 = (wetAt22ms - wetBefore) / (1.0 - wetBefore);
  const wetFrac250 = (wetAt250ms - wetBefore) / (1.0 - wetBefore);
  assert.ok(wetFrac22 < 0.20, `wet snapped too fast at +22ms (fraction=${wetFrac22.toFixed(3)})`);
  assert.ok(wetFrac250 > 0.50 && wetFrac250 < 0.80, `wet should be ~63% recovered at +250ms (fraction=${wetFrac250.toFixed(3)})`);

  const roomTarget = 0.35 + 0.75 * DEFAULT_CONTROLS.echo; // z = 0
  const roomAt22ms = roomOut.gain.valueAt(surfaceTime + 0.022);
  const roomAt300ms = roomOut.gain.valueAt(surfaceTime + 0.300);
  const roomFrac22 = (roomAt22ms - roomBefore) / (roomTarget - roomBefore);
  const roomFrac300 = (roomAt300ms - roomBefore) / (roomTarget - roomBefore);
  assert.ok(roomFrac22 < 0.20, `roomOut snapped too fast at +22ms (fraction=${roomFrac22.toFixed(3)})`);
  assert.ok(roomFrac300 > 0.50 && roomFrac300 < 0.80, `roomOut should be ~63% recovered at +300ms (fraction=${roomFrac300.toFixed(3)})`);
});

test('Toggling Quantize off while submerged in a Dive restores wet gain cleanly', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.quant = true;
  S.start(0);

  const room = ctx.nodesByKind('convolver')[0];
  const roomOut = room.connections.find(n => n.kind === 'gain');
  const wet = roomOut.connections.find(n => n.kind === 'gain');

  // Submerge
  S.sink = 1;
  let t = 0;
  for (let i = 0; i < 120; i++) {
    t += 0.033;
    ctx.setTime(t);
    S.set(DEFAULT_CONTROLS, t);
  }
  assert.ok(wet.gain.valueAt(t) < 0.8, 'expected wet gain attenuated while submerged');

  // Toggle Quantize OFF while still submerged
  S.quant = false;
  S.calm();
  t += 0.033;
  ctx.setTime(t);
  S.set(DEFAULT_CONTROLS, t);

  // Within 0.4 s, wet.gain must recover back to 1.0 instead of staying stuck attenuated
  assert.ok(wet.gain.valueAt(t + 0.4) > 0.99, `expected wet gain restored to ~1.0, got ${wet.gain.valueAt(t + 0.4)}`);
});

test('Dual-tap crossfade echo switches subdivisions with zero backward-tape delay derivative', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.quant = true;
  S.start(0);

  const delays = ctx.nodesByKind('delay');
  assert.ok(delays.length >= 3, `expected dual-tap tempo delay + secondary delay (>=3 delay nodes), got ${delays.length}`);

  // Identify the pair of dual-tap delays (each feeds a dedicated crossfade gain node)
  const tapDelays = delays.filter(d => d.connections.length === 1 && d.connections[0].kind === 'gain');
  assert.equal(tapDelays.length, 2, 'expected two parallel delay taps for crossfading');
  const [tapA, tapB] = tapDelays;
  const gA = tapA.connections[0];
  const gB = tapB.connections[0];

  // Start at tap 3 (apart = 0)
  S.set(Object.assign({}, DEFAULT_CONTROLS, { apart: 0, echo: 0.8 }), 0.1);
  assert.equal(S.tap, 3);
  assert.ok(Math.abs(gA.gain.valueAt(0.1) + gB.gain.valueAt(0.1) - 1) < 1e-3);

  // Switch 3 -> 4 at t = 1.0
  S.set(Object.assign({}, DEFAULT_CONTROLS, { apart: 0.50, echo: 0.8 }), 1.0);
  assert.equal(S.tap, 4);
  // Switch 4 -> 6 at t = 2.0
  S.set(Object.assign({}, DEFAULT_CONTROLS, { apart: 0.85, echo: 0.8 }), 2.0);
  assert.equal(S.tap, 6);
  // Rapid back-to-back switch 6 -> 4 -> 3 across 10 ms at t = 3.00 and 3.01
  S.set(Object.assign({}, DEFAULT_CONTROLS, { apart: 0.50, echo: 0.8 }), 3.00);
  S.set(Object.assign({}, DEFAULT_CONTROLS, { apart: 0.10, echo: 0.8 }), 3.01);
  assert.equal(S.tap, 3);

  // Mid-crossfade at t = 1.0225: both taps blend smoothly and sum to unity
  const sumMid = gA.gain.valueAt(1.0225) + gB.gain.valueAt(1.0225);
  assert.ok(Math.abs(sumMid - 1) < 0.02, `expected constant-sum crossfade, got ${sumMid}`);
  // After crossfade at t = 1.1: newly active tap carries 4 * sixteenth, old tap is silent
  const activeAfter1 = gA.gain.valueAt(1.1) > 0.9 ? tapA : tapB;
  const silentAfter1 = activeAfter1 === tapA ? tapB : tapA;
  assert.ok(Math.abs(activeAfter1.delayTime.valueAt(1.1) - 4 * S.sixteenth) < 1e-4);
  assert.ok(silentAfter1.connections[0].gain.valueAt(1.1) < 1e-4);

  // Check every millisecond across [0.1, 3.5]: NO audible delay node may have |d(delayTime)/dt| >= 1.0
  const dt = 0.001;
  for (let t = 0.1; t < 3.5; t += dt) {
    for (const d of delays) {
      const tapGain = d.connections.length === 1 && d.connections[0].kind === 'gain' ? d.connections[0] : null;
      const audible = !tapGain || tapGain.gain.valueAt(t) > 1e-4 || tapGain.gain.valueAt(t + dt) > 1e-4;
      if (!audible) continue;
      const deriv = Math.abs(d.delayTime.valueAt(t + dt) - d.delayTime.valueAt(t)) / dt;
      assert.ok(
        deriv < 1.0,
        `backward-tape artifact on delay node ${d.id} at t=${t.toFixed(3)}: |dd/dt|=${deriv.toFixed(3)} >= 1.0`
      );
    }
  }

  // Also verify Quantize OFF instantaneous apart jump 0 -> 1 never exceeds unity derivative
  S.quant = false;
  S.set(Object.assign({}, DEFAULT_CONTROLS, { apart: 0 }), 4.0);
  S.set(Object.assign({}, DEFAULT_CONTROLS, { apart: 1 }), 4.5);
  for (let t = 4.5; t < 5.0; t += dt) {
    for (const d of delays) {
      const tapGain = d.connections.length === 1 && d.connections[0].kind === 'gain' ? d.connections[0] : null;
      if (tapGain && tapGain.gain.valueAt(t) <= 1e-4) continue;
      const deriv = Math.abs(d.delayTime.valueAt(t + dt) - d.delayTime.valueAt(t)) / dt;
      assert.ok(
        deriv < 1.0,
        `Quantize OFF delay derivative >= 1.0 on delay ${d.id} at t=${t.toFixed(3)}: ${deriv.toFixed(3)}`
      );
    }
  }
});

test('Tape echo effective loop feedback stays strictly below unity self-oscillation at max Echo and spread', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.quant = true;
  S.start(0);

  // Max echo + max two-hand spread + thrown boost
  S.thrown = 0.5;
  S.set(Object.assign({}, DEFAULT_CONTROLS, { echo: 1.0, apart: 1.0, force: 1.0 }), 0.5);

  // Find all feedback gains directly downstream of a waveShaper that feed back toward a delay
  function reachesDelay(node, seen = new Set()) {
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (node.kind === 'delay') return true;
    return node.connections.some(next => reachesDelay(next, seen));
  }

  const feedbackLoops = [];
  for (const ws of ctx.nodesByKind('waveShaper')) {
    for (const dest of ws.connections) {
      if (dest.kind === 'gain' && reachesDelay(dest)) {
        feedbackLoops.push({ sat: ws, fb: dest });
      }
    }
  }
  assert.equal(feedbackLoops.length, 2, 'expected two tape feedback loops (tempo + free)');

  for (const { sat, fb } of feedbackLoops) {
    assert.ok(sat.curve && sat.curve.length >= 3, 'expected saturator curve in tape loop');
    const step = 2 / (sat.curve.length - 1);
    let maxSlope = 0;
    for (let i = 1; i < sat.curve.length; i++) {
      const slope = Math.abs(sat.curve[i] - sat.curve[i - 1]) / step;
      if (slope > maxSlope) maxSlope = slope;
    }
    const fbAtSteady = fb.gain.valueAt(1.5);
    const effectiveLoopGain = maxSlope * fbAtSteady;
    assert.ok(
      effectiveLoopGain < 0.95,
      `tape loop self-oscillates: maxSlope=${maxSlope.toFixed(3)} * fb=${fbAtSteady.toFixed(3)} = ${effectiveLoopGain.toFixed(3)} >= 1.0`
    );
    assert.ok(
      effectiveLoopGain > 0.55,
      `tape loop feedback overly attenuated at max Echo+spread: ${effectiveLoopGain.toFixed(3)}`
    );
  }
});

test('Pause and Blackout (cut=1) silence dry, wet echo, room ambience, and external audio completely', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.start(0);

  // Locate dry, wet, roomOut, and external audio path into master sum
  const room = ctx.nodesByKind('convolver')[0];
  const roomOut = room.connections.find(n => n.kind === 'gain');
  const wet = roomOut.connections.find(n => n.kind === 'gain');
  const sum = wet.connections.find(n => n.kind === 'gain');
  assert.ok(roomOut && wet && sum, 'expected roomOut -> wet -> sum graph');

  // Helper: compute max path gain from a source node to target node at time t
  function maxPathGain(src, target, t, visited = new Set()) {
    if (src === target) return 1;
    if (!src || visited.has(src)) return 0;
    visited.add(src);
    const g = src.kind === 'gain' ? src.gain.valueAt(t) : 1;
    let best = 0;
    for (const next of src.connections) {
      best = Math.max(best, g * maxPathGain(next, target, t, new Set(visited)));
    }
    return best;
  }

  const dry = sum.inputs.find(n => n.kind === 'gain' && n !== wet && !S.input.connections.includes(n));
  assert.ok(dry, 'expected dry bus feeding sum');

  // Active playback with max echo & spread
  S.set(Object.assign({}, DEFAULT_CONTROLS, { echo: 1.0, apart: 1.0, cut: 0 }), 0.1);
  assert.ok(dry.gain.valueAt(0.3) > 0.9, 'dry should be active before cut');
  assert.ok(wet.gain.valueAt(0.3) > 0.9, 'wet should be active before cut');
  assert.ok(roomOut.gain.valueAt(0.3) > 0.5, 'roomOut should be active before cut');
  assert.ok(maxPathGain(S.input, sum, 0.3) > 0.9, 'external input path should be active before cut');

  // Engage Pause / Blackout (cut = 1)
  S.set(Object.assign({}, DEFAULT_CONTROLS, { echo: 1.0, apart: 1.0, cut: 1 }), 0.5);
  const tSilent = 0.6; // 100 ms after cut
  assert.ok(dry.gain.valueAt(tSilent) < 1e-3, `dry not silenced on cut: ${dry.gain.valueAt(tSilent)}`);
  assert.ok(wet.gain.valueAt(tSilent) < 1e-3, `wet echo not silenced on cut: ${wet.gain.valueAt(tSilent)}`);
  assert.ok(roomOut.gain.valueAt(tSilent) < 1e-3, `room ambience not silenced on cut: ${roomOut.gain.valueAt(tSilent)}`);
  assert.ok(maxPathGain(S.input, sum, tSilent) < 1e-3, `external audio not silenced on cut: ${maxPathGain(S.input, sum, tSilent)}`);

  // Release Pause / Blackout (cut = 0) -> all paths recover cleanly
  S.set(Object.assign({}, DEFAULT_CONTROLS, { echo: 0.8, apart: 0.2, cut: 0 }), 1.0);
  const tBack = 1.5;
  assert.ok(dry.gain.valueAt(tBack) > 0.95, 'dry should recover after un-cut');
  assert.ok(wet.gain.valueAt(tBack) > 0.95, 'wet should recover after un-cut');
  assert.ok(roomOut.gain.valueAt(tBack) > 0.8, 'roomOut should recover after un-cut');
  assert.ok(maxPathGain(S.input, sum, tBack) > 0.95, 'external audio should recover after un-cut');
});

test('Procedural buffer filter timbre stays consistent across 44.1 kHz, 48 kHz, and 96 kHz', () => {
  // Continuous physical-Hz band energy via exact sample-rate-invariant 1-pole filters
  // (avoids single-bin DFT variance and stays strictly inside the shared audible band < 12 kHz).
  function bandEnergy(buf, t0, t1, fLow, fHigh) {
    const ch = buf.getChannelData(0);
    const sr = buf.sampleRate;
    const aLow = fLow > 0 ? 1 - Math.exp((-2 * Math.PI * fLow) / sr) : 0;
    const aHigh = 1 - Math.exp((-2 * Math.PI * fHigh) / sr);
    const i0 = Math.max(0, Math.floor(t0 * sr));
    const i1 = Math.min(ch.length, Math.floor(t1 * sr));
    let lpLow = 0;
    let lpHigh = 0;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < i1; i++) {
      const x = ch[i];
      lpHigh += (x - lpHigh) * aHigh;
      if (fLow > 0) lpLow += (x - lpLow) * aLow;
      if (i >= i0) {
        const y = fLow > 0 ? lpHigh - lpLow : lpHigh;
        sum += y * y;
        count++;
      }
    }
    return sum / Math.max(1, count);
  }

  function measureAtRate(sampleRate) {
    const ctx = createFakeAudioContext({ sampleRate, currentTime: 0 });
    Sound.make(ctx, { volume: 0.8 });

    const roomBuf = ctx.nodesByKind('convolver')[0].buffer;
    const hissBuf = ctx.buffers.find(b => Math.abs(b.duration - 5.3) < 0.02);
    const zapBuf = ctx.buffers.find(b => Math.abs(b.duration - 0.55) < 0.02);
    const openBuf = ctx.buffers.find(b => Math.abs(b.duration - 0.42) < 0.02);
    assert.ok(roomBuf && hissBuf && zapBuf && openBuf, `missing expected buffers at ${sampleRate} Hz`);

    const roomTiltDb = 10 * Math.log10(
      (bandEnergy(roomBuf, 0.05, 1.0, 2500, 9000) + 1e-18) /
      (bandEnergy(roomBuf, 0.05, 1.0, 100, 1000) + 1e-18)
    );
    const hissTiltDb = 10 * Math.log10(
      (bandEnergy(hissBuf, 0.1, 2.0, 3000, 10000) + 1e-18) /
      (bandEnergy(hissBuf, 0.1, 2.0, 100, 1000) + 1e-18)
    );
    const openTiltDb = 10 * Math.log10(
      (bandEnergy(openBuf, 0.005, 0.3, 4000, 10000) + 1e-18) /
      (bandEnergy(openBuf, 0.005, 0.3, 300, 1800) + 1e-18)
    );

    // Zap resonator decay ratio between early and mid-tail physical windows
    function rms(buf, t0, t1) {
      const ch = buf.getChannelData(0);
      const i0 = Math.floor(t0 * buf.sampleRate);
      const i1 = Math.floor(t1 * buf.sampleRate);
      let s = 0;
      for (let i = i0; i < i1; i++) s += ch[i] * ch[i];
      return Math.sqrt(s / Math.max(1, i1 - i0));
    }
    const zapTailRatio = rms(zapBuf, 0.08, 0.22) / (rms(zapBuf, 0.005, 0.05) + 1e-12);

    return { roomTiltDb, hissTiltDb, openTiltDb, zapTailRatio };
  }

  const m44 = measureAtRate(44100);
  const m48 = measureAtRate(48000);
  const m96 = measureAtRate(96000);

  for (const [label, m] of [['44.1 kHz', m44], ['96 kHz', m96]]) {
    assert.ok(
      Math.abs(m.roomTiltDb - m48.roomTiltDb) < 1.5,
      `room IR spectral tilt shifted at ${label}: ${m.roomTiltDb.toFixed(2)} dB vs 48 kHz ${m48.roomTiltDb.toFixed(2)} dB`
    );
    assert.ok(
      Math.abs(m.hissTiltDb - m48.hissTiltDb) < 1.5,
      `hiss spectral tilt shifted at ${label}: ${m.hissTiltDb.toFixed(2)} dB vs 48 kHz ${m48.hissTiltDb.toFixed(2)} dB`
    );
    assert.ok(
      Math.abs(m.openTiltDb - m48.openTiltDb) < 1.5,
      `open hat spectral tilt shifted at ${label}: ${m.openTiltDb.toFixed(2)} dB vs 48 kHz ${m48.openTiltDb.toFixed(2)} dB`
    );
    assert.ok(
      Math.abs(m.zapTailRatio - m48.zapTailRatio) / m48.zapTailRatio < 0.25,
      `zap resonator tail decay shifted at ${label}: ${m.zapTailRatio.toFixed(3)} vs 48 kHz ${m48.zapTailRatio.toFixed(3)}`
    );
  }
});

test('External audio onset detection has consistent trigger sensitivity across 60 Hz, 120 Hz, and 144 Hz', () => {
  const sampleRate = 48000;
  const fftSize = 2048;
  const binCount = fftSize / 2;
  const hzPerBin = sampleRate / fftSize;

  // Synthesize an 8-kick 125 BPM (0.48 s/beat) bass envelope with realistic 25 ms attack + 120 ms decay
  // plus steady background floor, sampled at an arbitrary display refresh rate.
  function runAtFps(fps) {
    const det = Sound.onset();
    const bins = new Uint8Array(binCount);
    const dt = 1 / fps;
    const kickTimes = [];
    const subLo = Math.max(1, Math.floor(35 / hzPerBin));
    const subHi = Math.floor(125 / hzPerBin);

    for (let t = 0; t < 4.2; t += dt) {
      bins.fill(10);
      // 8 beats at t = 0.48, 0.96, ..., 3.84
      let env = 0.08;
      for (let b = 1; b <= 8; b++) {
        const d = t - b * 0.48;
        if (d >= 0 && d < 0.25) {
          const attack = Math.min(1, d / 0.025);
          const decay = Math.exp(-Math.max(0, d - 0.025) / 0.09);
          env = Math.max(env, 0.08 + 0.72 * attack * decay);
        }
      }
      const val = Math.min(255, Math.round(env * 255));
      for (let i = subLo; i <= subHi; i++) bins[i] = val;

      const res = det.step(bins, sampleRate, fftSize, dt, t);
      if (res.kick > 0) kickTimes.push(t);
    }
    return { kickTimes, beat: det.beat };
  }

  const r60 = runAtFps(60);
  const r120 = runAtFps(120);
  const r144 = runAtFps(144);

  assert.equal(r60.kickTimes.length, 8, `expected 8 kicks at 60 Hz, got ${r60.kickTimes.length}`);
  assert.equal(r120.kickTimes.length, 8, `expected 8 kicks at 120 Hz, got ${r120.kickTimes.length}`);
  assert.equal(r144.kickTimes.length, 8, `expected 8 kicks at 144 Hz, got ${r144.kickTimes.length}`);

  for (let i = 0; i < 8; i++) {
    assert.ok(
      Math.abs(r120.kickTimes[i] - r60.kickTimes[i]) < 0.025,
      `120 Hz kick ${i} drifted from 60 Hz: ${r120.kickTimes[i].toFixed(3)} vs ${r60.kickTimes[i].toFixed(3)}`
    );
    assert.ok(
      Math.abs(r144.kickTimes[i] - r60.kickTimes[i]) < 0.025,
      `144 Hz kick ${i} drifted from 60 Hz: ${r144.kickTimes[i].toFixed(3)} vs ${r60.kickTimes[i].toFixed(3)}`
    );
  }
  assert.ok(Math.abs(r60.beat - 0.48) < 0.03);
  assert.ok(Math.abs(r120.beat - 0.48) < 0.03);
  assert.ok(Math.abs(r144.beat - 0.48) < 0.03);
});

test('Hidden-tab return discards stale accumulated rhythm events instead of bursting', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  S.quant = false;
  S.start(0);
  S.set(DEFAULT_CONTROLS, 0);

  // Simulate 20 seconds of background scheduling while the browser tab was hidden
  S.run(20.5);
  assert.ok(S.events.length > 100, `expected many accumulated events while hidden, got ${S.events.length}`);

  // Returning to the tab at t = 20.0 with a 150 ms freshness window
  const due = S.drain(20.0, 0.15);
  assert.ok(due.length <= 12, `stale events burst on tab return: fired ${due.length} events in one frame`);
  for (const e of due) {
    assert.ok(e.t >= 19.85 && e.t <= 20.0, `unexpected stale or future event time ${e.t}`);
  }
  // Future lookahead events (20.0 < t <= 20.5) must remain queued for subsequent frames
  assert.ok(S.events.length > 0, 'future events should remain queued after draining stale events');
  for (const e of S.events) {
    assert.ok(e.t > 20.0, `remaining event should be in the future, got ${e.t}`);
  }

  // Pruning while hidden keeps queue bounded
  const pruned = S.prune(20.3);
  assert.ok(pruned > 0, 'prune should discard events older than cutoff');
  assert.ok(S.events.every(e => e.t >= 20.3), 'no event older than prune cutoff should remain');
});

test('Spacebar pause/resume preserves musical bar position and Auto / 4-part toggle restores 64-bar form', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const S = Sound.make(ctx, { volume: 0.8 });
  const tr = Sound.transport();
  S.quant = true;
  S.auto = true;
  S.start(0);
  S.set(DEFAULT_CONTROLS, 0);

  // Advance to bar 10 (well past the 4-bar intro where kick enters)
  S.run(11 * 16 * S.sixteenth);
  const pausedBar = S.bar;
  const pausedStep = S.step;
  assert.ok(pausedBar >= 10, `expected bar >= 10 before pause, got ${pausedBar}`);
  assert.equal(S.plan('kick'), 1, 'kick should be active at bar 10 in 64-bar form');

  // Pause for 15 seconds, then resume with S.resume()
  ctx.setTime(40.0);
  tr.syncAuto(S, { run: false, quant: true, alone: true, playOn: 0 });
  S.resume(40.05);
  assert.equal(S.bar, pausedBar, 'resume must preserve paused musical bar');
  assert.equal(S.step, pausedStep, 'resume must preserve paused step count');
  assert.ok(Math.abs(S.beat(40.05) - pausedStep / 4) < 1e-6, 'beat clock must stay continuous on resume');

  S.events.length = 0;
  S.run(40.05 + 16 * S.sixteenth);
  assert.equal(S.bar, pausedBar + 1, 'bar counter should advance naturally from paused bar');
  assert.ok(S.events.some(e => e.type === 'kick'), 'kick should continue without restarting the 4-bar intro');

  // Toggling a part disables automatic 64-bar form; re-enabling all 4 parts restores it
  assert.equal(tr.form, true);
  tr.toggleLane('kick');
  assert.equal(tr.lanes.kick, 0);
  assert.equal(tr.form, false);
  tr.toggleLane('hum');
  assert.equal(tr.form, false);
  tr.toggleLane('kick');
  assert.equal(tr.form, false, 'form must stay false while hum is still disabled');
  tr.toggleLane('hum');
  assert.equal(tr.form, true, 're-enabling all four parts must restore automatic 64-bar form');

  // Toggling parts off, then re-enabling Auto restores all parts and automatic 64-bar form
  tr.toggleLane('chord');
  tr.setAuto(false);
  assert.equal(tr.form, false);
  tr.setAuto(true);
  assert.equal(tr.form, true, 're-enabling Auto must restore automatic 64-bar form');
  assert.deepEqual(tr.lanes, { kick: 1, hum: 1, tick: 1, chord: 1 });

  // Visual echo layer warp interpolates smoothly across S.tap subdivision jumps without snapping
  assert.equal(tr.echoWarp, 1);
  const after1Frame = tr.stepWarp(1 / 60, true, 6, 0.85); // target = 6/3 = 2.0
  assert.ok(after1Frame > 1.0 && after1Frame < 1.25, `visual echo warp snapped instead of smoothing: ${after1Frame}`);
  let w = after1Frame;
  for (let i = 0; i < 60; i++) w = tr.stepWarp(1 / 60, true, 6, 0.85);
  assert.ok(w > 1.95 && w <= 2.0, `visual echo warp should converge smoothly to 2.0, got ${w}`);
});
