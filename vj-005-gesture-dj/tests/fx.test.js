'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeAudioContext } = require('./helpers/fake-audio-context');
const SpeciesFX = require('../fx.js');
const Decks = require('../deck.js');
const Stage = require('../screen.js');

function canReach(startNode, targetNode) {
  const seen = new Set();
  const stack = [startNode];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || seen.has(cur)) continue;
    if (cur === targetNode) return true;
    seen.add(cur);
    if (Array.isArray(cur.connections)) {
      for (const next of cur.connections) stack.push(next);
    }
  }
  return false;
}

test('SpeciesFX wires between deck summing and Master limiter/analyser and is clean/transparent at neutral controls', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);

  assert.ok(engine.fx, 'expected Decks.make to attach and expose engine.fx');
  assert.equal(SpeciesFX.SPECIES.length, 6);
  assert.ok(SpeciesFX.MAX_FEEDBACK < 0.92, 'MAX_FEEDBACK ceiling must be strictly sub-unity (< 0.92)');

  // Signal path: Deck A & B -> masterIn -> fx.input -> fx.output -> limiter/softClip -> analyser -> masterGain -> destination
  assert.ok(engine.masterIn.connections.includes(engine.fx.input), 'masterIn must connect into fx.input');
  assert.ok(canReach(engine.fx.input, engine.fx.output), 'fx.input must route to fx.output');

  const limiter = ctx.nodesByKind('dynamicsCompressor')[0];
  const softClip = ctx.nodesByKind('waveShaper').find(n => n.connections.includes(engine.analyser));
  assert.ok(limiter, 'expected Master peak limiter');
  assert.ok(canReach(engine.fx.output, limiter), 'fx.output must feed Master limiter');
  assert.ok(canReach(limiter, engine.analyser), 'Master limiter must feed Analyser');
  assert.ok(softClip, 'expected Master soft clipper feeding Analyser');
  assert.ok(canReach(engine.analyser, ctx.destination), 'Analyser must feed Master gain -> destination');

  // Neutral state: transparent bypass, zero wet coloration, unity dry
  const st = engine.fx.getState(0);
  assert.equal(st.species, 0);
  assert.equal(st.speciesName, 'Aurelia');
  assert.equal(st.filter.mode, 'bypass');
  assert.equal(st.filter.bypassed, true);
  assert.ok(st.filter.hpHz <= 25);
  assert.ok(st.filter.lpHz >= 19500);
  assert.ok(Math.abs(engine.fx.nodes.dryGain.gain.valueAt(0) - 1) < 1e-4);
  assert.equal(st.wetLevels.reverb, 0);
  assert.equal(st.wetLevels.dub, 0);
  assert.equal(st.wetLevels.species, 0);
  assert.ok(st.feedback.dub < 0.92 && st.feedback.comb < 0.92);
});

test('Master Bipolar Filter respects neutral deadband, sweeps HPF/LPF click-free, and preserves upstream per-deck Bass-Swap EQ', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 16, 48000), { name: 'A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 16, 48000), { name: 'B', bpm: 128, downbeat: 0 });

  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn(); // B enters at 260 Hz HPF on t = 0.5 s
  ctx.setTime(0.6);

  const fx = engine.fx;
  ctx.clearLog();

  // Inside deadband (|filter| <= FILTER_DEADBAND) -> clean bypass
  fx.setBaselines({ filter: 0.04 });
  ctx.advance(0.2);
  let st = fx.getState();
  assert.equal(st.filter.bypassed, true);
  assert.equal(st.filter.mode, 'bypass');
  assert.ok(st.filter.hpHz <= 25);
  assert.ok(st.filter.lpHz >= 19500);

  fx.setBaselines({ filter: -0.05 });
  ctx.advance(0.2);
  st = fx.getState();
  assert.equal(st.filter.bypassed, true);
  assert.equal(st.filter.mode, 'bypass');

  // Positive sweep -> Master HPF sweeps upward (low-cut), LPF stays open, smooth ramping
  const tPos = ctx.currentTime;
  fx.setBaselines({ filter: 0.8 });
  // Immediately after setting (dt = 0.005 s), HPF is ramping rather than jumping instantaneously to final value
  const hpMid = fx.nodes.masterHP.frequency.valueAt(tPos + 0.01);
  const hpSettled = fx.nodes.masterHP.frequency.valueAt(tPos + 0.4);
  assert.ok(hpMid > 25 && hpMid < hpSettled * 0.85, `expected smooth HPF ramp, got mid=${hpMid}, settled=${hpSettled}`);
  assert.ok(hpSettled > 1200, `expected strong low-cut at filter=+0.8, got ${hpSettled}`);
  assert.ok(fx.nodes.masterLP.frequency.valueAt(tPos + 0.4) >= 19500);
  assert.ok(
    fx.nodes.masterHP.frequency.events.every(e => e.op !== 'setValue'),
    'Master filter must use click-free Web Audio automation, never direct .value jumps'
  );
  assert.equal(fx.getState(tPos + 0.4).filter.mode, 'highpass');

  // Negative sweep -> Master LPF sweeps downward (muffled highs), HPF returns cleanly to 20 Hz
  ctx.advance(0.5);
  const tNeg = ctx.currentTime;
  fx.setBaselines({ filter: -0.85 });
  const lpMid = fx.nodes.masterLP.frequency.valueAt(tNeg + 0.01);
  const lpSettled = fx.nodes.masterLP.frequency.valueAt(tNeg + 0.4);
  assert.ok(lpMid < 19500 && lpMid > lpSettled * 1.2, `expected smooth LPF ramp, got mid=${lpMid}, settled=${lpSettled}`);
  assert.ok(lpSettled < 600, `expected muffled LPF at filter=-0.85, got ${lpSettled}`);
  assert.ok(fx.nodes.masterHP.frequency.valueAt(tNeg + 0.4) < 35);
  assert.equal(fx.getState(tNeg + 0.4).filter.mode, 'lowpass');

  // Upstream per-deck Bass-Swap EQ must remain completely intact!
  assert.equal(engine.getDeckState('A').eqMode, 'full');
  assert.equal(engine.getDeckState('B').eqMode, 'layer');
  assert.ok(Math.abs(engine.decks.A.filterNode.frequency.valueAt(tNeg + 0.4) - Decks.EQ_FULL_HZ) < 1e-3);
  assert.ok(Math.abs(engine.decks.B.filterNode.frequency.valueAt(tNeg + 0.4) - Decks.EQ_LAYER_IN_HZ) < 1e-3);

  // Return to neutral center -> restores clean bypass
  ctx.advance(0.5);
  fx.setBaselines({ filter: 0 });
  ctx.advance(0.4);
  st = fx.getState();
  assert.equal(st.filter.bypassed, true);
  assert.ok(st.filter.hpHz < 30 && st.filter.lpHz > 19000);
});

test('All six Species remain transparent at neutral controls and expose distinct, smoothly crossfaded Master FX signatures under modulation', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const fx = SpeciesFX.make(ctx, { bpm: 120 });

  // 1. Neutral check across all 6 Species: clean/transparent
  for (let sp = 0; sp < 6; sp++) {
    fx.setSpecies(sp);
    ctx.advance(0.4);
    const st = fx.getState();
    assert.equal(st.species, sp);
    assert.equal(st.speciesName, SpeciesFX.SPECIES[sp]);
    assert.ok(st.wetLevels.species < 0.01, `Species ${st.speciesName} must be transparent at neutral`);
    assert.ok(st.wetLevels.reverb < 0.01, `Species ${st.speciesName} reverb must be silent at neutral`);
    assert.ok(st.wetLevels.dub < 0.01, `Species ${st.speciesName} dub must be silent at neutral`);
    assert.ok(Math.abs(fx.nodes.dryGain.gain.valueAt(ctx.currentTime) - 1) < 0.02);
  }

  // 2. Under modulation (species = +0.85), each Species produces a distinct sonic profile
  fx.setBaselines({ species: 0.85 });
  const signatures = [];

  for (let sp = 0; sp < 6; sp++) {
    fx.setSpecies(sp);
    ctx.advance(0.5);
    const t = ctx.currentTime;
    const st = fx.getState(t);
    signatures.push({
      name: st.speciesName,
      shimmer: st.wetLevels.shimmer,
      saturation: st.wetLevels.saturation,
      grain: st.wetLevels.grain,
      bandpass: st.wetLevels.bandpass,
      chorus: st.wetLevels.chorus,
      comb: st.wetLevels.comb,
      dub: st.wetLevels.dub,
      reverb: st.wetLevels.reverb,
      combFb: st.feedback.comb,
      dubLpHz: fx.nodes.dubLP.frequency.valueAt(t),
      bpQ: fx.nodes.alarmBandpass.Q.valueAt(t),
      aureliaShelfDb: fx.nodes.aureliaShelf.gain.valueAt(t),
    });
  }

  // Species 0: Aurelia — airy sheen + shimmer reverb
  assert.ok(signatures[0].shimmer > 0.25, 'Aurelia should engage crystalline shimmer reverb');
  assert.ok(signatures[0].aureliaShelfDb > 3, `Aurelia should boost high-harmonic air shelf, got ${signatures[0].aureliaShelfDb}`);

  // Species 1: Corona — warm analog saturation + sub warmth + dark echo
  assert.ok(signatures[1].saturation > 0.3, 'Corona should engage warm analog saturation');
  assert.ok(signatures[1].dubLpHz < 2000, `Corona dark echo LP should be warm/dark, got ${signatures[1].dubLpHz}`);
  assert.ok(signatures[1].dub > 0.15, 'Corona should send into dark echo');

  // Species 2: Specimen — tight transient framing + crisp bit-grain clarity
  assert.ok(signatures[2].grain > 0.25, 'Specimen should engage crisp bit-grain clarity branch');
  assert.ok(signatures[2].shimmer < 0.02 && signatures[2].comb < 0.02);

  // Species 3: Alarm — high-resonance bandpass sweep + beat-synced dub delay throws
  assert.ok(signatures[3].bandpass > 0.35, 'Alarm should engage high-resonance bandpass branch');
  assert.ok(signatures[3].bpQ > 5.0, `Alarm bandpass Q should be high resonance, got ${signatures[3].bpQ}`);
  assert.ok(signatures[3].dub > 0.35, 'Alarm should send strong beat-synced dub delay throws');

  // Verify Alarm bandpass sweeps wide frequency range across speciesTilt (+1 crisp/bright vs -1 deep/dark)
  // without cancelling positive HUD species depth baseline
  fx.setSpecies(3);
  fx.setBaselines({ species: 0.85, speciesTilt: 0 });
  fx.setGestureOffsets({ species: 0.15, speciesTilt: 1.0 });
  ctx.advance(0.5);
  const alarmBrightHz = fx.nodes.alarmBandpass.frequency.valueAt(ctx.currentTime);
  fx.setGestureOffsets({ species: 1.0, speciesTilt: -1.0 });
  ctx.advance(0.5);
  const alarmDarkHz = fx.nodes.alarmBandpass.frequency.valueAt(ctx.currentTime);
  assert.ok(alarmBrightHz - alarmDarkHz > 900, `Alarm bandpass must sweep widely: bright=${alarmBrightHz}, dark=${alarmDarkHz}`);
  assert.equal(fx.getState().effective.species, 1, 'back-of-hand tilt must never cancel positive HUD species baseline');
  fx.setGestureOffsets({ species: 0, speciesTilt: 0 });

  // Species 4: Chrysaora — wide stereo detuned chorus/phaser + electric sparkle
  assert.ok(signatures[4].chorus > 0.3, 'Chrysaora should engage wide stereo chorus/phaser');
  assert.ok(Math.abs(fx.nodes.chorusPanL.pan.valueAt(ctx.currentTime)) > 0.5);
  assert.ok(Math.abs(fx.nodes.chorusPanR.pan.valueAt(ctx.currentTime)) > 0.5);

  // Species 5: Phyllorhiza — metallic comb/flanger + deep room ambience
  assert.ok(signatures[5].comb > 0.3, 'Phyllorhiza should engage metallic comb/flanger branch');
  assert.ok(signatures[5].combFb > 0.3 && signatures[5].combFb < 0.92, 'Phyllorhiza comb feedback must be active yet strictly < 0.92');
  assert.ok(signatures[5].reverb > 0.25, 'Phyllorhiza should send into deep room ambience');

  // Every Species has a unique dominant branch (all 6 pairwise distinct)
  const dominants = signatures.map(s => {
    const entries = [['shimmer', s.shimmer], ['saturation', s.saturation], ['grain', s.grain], ['bandpass', s.bandpass], ['chorus', s.chorus], ['comb', s.comb]];
    entries.sort((a, b) => b[1] - a[1]);
    return entries[0][0];
  });
  assert.equal(new Set(dominants).size, 6, `expected 6 unique dominant Species DSP branches, got ${dominants.join(', ')}`);

  // 3. Smooth click-free crossfade when switching Species
  fx.setBaselines({ species: 0.85 });
  fx.setSpecies(0); // Aurelia
  ctx.advance(0.5);
  ctx.clearLog();
  const tSwitch = ctx.currentTime;
  fx.setSpecies(4); // Switch Aurelia -> Chrysaora
  const midOut = fx.nodes.aureliaWetGain.gain.valueAt(tSwitch + 0.03);
  const midIn = fx.nodes.chrysaoraWetGain.gain.valueAt(tSwitch + 0.03);
  assert.ok(midOut > 0.05 && midIn > 0.05, `expected smooth crossfade overlap, got out=${midOut}, in=${midIn}`);
  assert.ok(fx.nodes.aureliaWetGain.gain.valueAt(tSwitch + 0.5) < 0.01);
  assert.ok(fx.nodes.chrysaoraWetGain.gain.valueAt(tSwitch + 0.5) > 0.3);
  assert.ok(
    fx.nodes.aureliaWetGain.gain.events.every(e => e.op !== 'setValue'),
    'Species switch must never use abrupt .value jumps'
  );

  // 4. Beat-synced dual-tap dub delay updates cleanly without pitch-zipper artifacts on setBpm
  const d0 = fx.getState().dubDelaySec;
  assert.ok(Math.abs(d0 - (60 / 120) * 0.75) < 1e-4, `expected dotted-8th at 120 BPM (0.375 s), got ${d0}`);
  const tBpm = ctx.currentTime;
  fx.setBpm(140);
  const d1 = fx.getState().dubDelaySec;
  assert.ok(Math.abs(d1 - (60 / 140) * 0.75) < 1e-4, `expected dotted-8th at 140 BPM, got ${d1}`);
  // Dual-tap crossfade: both tap gains transition linearly across ~45 ms
  const gAStart = fx.nodes.dubTapGainA.gain.valueAt(tBpm + 0.02);
  const gBStart = fx.nodes.dubTapGainB.gain.valueAt(tBpm + 0.02);
  assert.ok(gAStart > 0.1 && gBStart > 0.1, `expected dual-tap crossfade overlap, got gA=${gAStart}, gB=${gBStart}`);
});

test('HUD baselines and gesture offsets stack additively with clamping, preserve baselines on gesture release, widen stereo with spread, and keep feedback strictly sub-unity', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const fx = SpeciesFX.make(ctx, { species: 4 }); // Chrysaora

  // 1. Set latched HUD baselines
  fx.setBaselines({ filter: 0.3, reverb: 0.25, species: 0.2 });
  ctx.advance(0.4);
  const baseState = fx.getState();
  assert.ok(Math.abs(baseState.effective.filter - 0.3) < 1e-6);
  assert.ok(Math.abs(baseState.effective.reverb - 0.25) < 1e-6);
  assert.ok(Math.abs(baseState.effective.species - 0.2) < 1e-6);
  const baseHpHz = baseState.filter.hpHz;
  const baseRev = baseState.wetLevels.reverb;
  const baseWidth = baseState.stereoWidth;

  // 2. Stack bare-hand gesture offsets on top of baselines (Ticket #16 seam)
  fx.setGestureOffsets({ filter: 0.4, reverb: 0.5, species: 0.5, spread: 0.9 });
  ctx.advance(0.4);
  const stacked = fx.getState();
  assert.ok(Math.abs(stacked.effective.filter - 0.7) < 1e-6);
  assert.ok(Math.abs(stacked.effective.reverb - 0.75) < 1e-6);
  assert.ok(Math.abs(stacked.effective.species - 0.7) < 1e-6);
  assert.ok(Math.abs(stacked.effective.spread - 0.9) < 1e-6);
  assert.ok(stacked.filter.hpHz > baseHpHz * 2, 'stacked filter offset must raise HPF further above baseline');
  assert.ok(stacked.wetLevels.reverb > baseRev + 0.25, 'stacked reverb offset must raise wet send above baseline');
  assert.ok(stacked.stereoWidth > baseWidth + 0.15, `spread must widen stereo width: base=${baseWidth}, stacked=${stacked.stereoWidth}`);
  assert.ok(Math.abs(fx.nodes.dubPan.pan.valueAt(ctx.currentTime)) > 0.55, 'spread should widen dub stereo pan as well');

  // 3. Hand leaves frame (gesture offsets spring back to 0) -> returns cleanly to latched baselines!
  fx.setGestureOffsets({ filter: 0, reverb: 0, species: 0, spread: 0, freeze: 0 });
  ctx.advance(0.5);
  const restored = fx.getState();
  assert.ok(Math.abs(restored.effective.filter - 0.3) < 1e-6);
  assert.ok(Math.abs(restored.effective.reverb - 0.25) < 1e-6);
  assert.ok(Math.abs(restored.effective.species - 0.2) < 1e-6);
  assert.ok(Math.abs(restored.filter.hpHz - baseHpHz) < 15);
  assert.ok(Math.abs(restored.wetLevels.reverb - baseRev) < 0.02);

  // 4. Extreme saturation/clamping across all 6 Species never exceeds sub-unity feedback ceiling (< 0.92)
  fx.setBaselines({ filter: 1, reverb: 1, species: 1 });
  fx.setGestureOffsets({ filter: 1, reverb: 1, species: 1, spread: 1, freeze: 1 });
  for (let sp = 0; sp < 6; sp++) {
    fx.setSpecies(sp);
    ctx.advance(0.4);
    const st = fx.getState();
    assert.equal(st.effective.filter, 1);
    assert.equal(st.effective.reverb, 1);
    assert.equal(st.effective.species, 1);
    assert.equal(st.effective.spread, 1);
    assert.equal(st.effective.freeze, 1);
    assert.ok(st.feedback.dub < 0.92, `Species ${st.speciesName} dub feedback ${st.feedback.dub} must stay < 0.92`);
    assert.ok(st.feedback.comb < 0.92, `Species ${st.speciesName} comb feedback ${st.feedback.comb} must stay < 0.92`);
  }
});

test('Two-hand apart spread widens stereo image symmetrically across all 6 Species and parallel Reverb/Dub returns', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const fx = SpeciesFX.make(ctx, { species: 0, bpm: 124 });

  // Verify symmetric wet stereo panner pair and symmetric dub panner pair exist and route to output
  assert.ok(fx.nodes.wetPanL && fx.nodes.wetPanR, 'expected balanced wetPanL/wetPanR stereo spread nodes');
  assert.ok(fx.nodes.dubPanL && fx.nodes.dubPanR, 'expected balanced dubPanL/dubPanR stereo spread nodes');
  assert.ok(canReach(fx.nodes.wetPanL, fx.output) && canReach(fx.nodes.wetPanR, fx.output));
  assert.ok(canReach(fx.nodes.dubPanL, fx.output) && canReach(fx.nodes.dubPanR, fx.output));

  // Verify non-Chrysaora species wet outputs feed both symmetric L & R wet panners
  for (const branchNode of [
    fx.nodes.reverbReturn,
    fx.nodes.aureliaWetGain,
    fx.nodes.coronaWetGain,
    fx.nodes.specimenWetGain,
    fx.nodes.alarmWetGain,
    fx.nodes.combWetGain,
  ]) {
    assert.ok(canReach(branchNode, fx.nodes.wetPanL) && canReach(branchNode, fx.nodes.wetPanR),
      'wet branch must route through balanced L/R stereo widener');
  }

  // Test across all 6 Species: Aurelia, Corona, Specimen, Alarm, Chrysaora, Phyllorhiza
  fx.setBaselines({ species: 0.35, reverb: 0.3 });
  for (let sp = 0; sp < 6; sp++) {
    fx.setSpecies(sp);
    fx.setGestureOffsets({ spread: 0 });
    ctx.advance(0.4);
    const t0 = ctx.currentTime;
    const baseSt = fx.getState(t0);
    const wetL0 = fx.nodes.wetPanL.pan.valueAt(t0);
    const wetR0 = fx.nodes.wetPanR.pan.valueAt(t0);
    const dubL0 = fx.nodes.dubPanL.pan.valueAt(t0);
    const dubR0 = fx.nodes.dubPanR.pan.valueAt(t0);

    assert.ok(Math.abs(wetL0 + wetR0) < 1e-4, `Species ${baseSt.speciesName} wet pan must be symmetric at spread=0`);
    assert.ok(Math.abs(dubL0 + dubR0) < 1e-4, `Species ${baseSt.speciesName} dub pan must be symmetric at spread=0`);

    // Widen with two-hand apart spread = 0.9
    fx.setGestureOffsets({ spread: 0.9 });
    ctx.advance(0.4);
    const t1 = ctx.currentTime;
    const wideSt = fx.getState(t1);
    const wetL1 = fx.nodes.wetPanL.pan.valueAt(t1);
    const wetR1 = fx.nodes.wetPanR.pan.valueAt(t1);
    const dubL1 = fx.nodes.dubPanL.pan.valueAt(t1);
    const dubR1 = fx.nodes.dubPanR.pan.valueAt(t1);

    assert.ok(wideSt.stereoWidth > baseSt.stereoWidth + 0.20,
      `Species ${wideSt.speciesName} stereoWidth must widen with spread: base=${baseSt.stereoWidth}, wide=${wideSt.stereoWidth}`);
    assert.ok(wetL1 < -0.65 && wetR1 > 0.65 && Math.abs(wetL1 + wetR1) < 1e-4,
      `Species ${wideSt.speciesName} wet L/R pan must widen symmetrically: L=${wetL1}, R=${wetR1}`);
    assert.ok(dubL1 < -0.65 && dubR1 > 0.65 && Math.abs(dubL1 + dubR1) < 1e-4,
      `Species ${wideSt.speciesName} dub L/R pan must widen symmetrically (never leftward-only): L=${dubL1}, R=${dubR1}`);
  }
});

test('Momentary Freeze / Wash attenuates low-end, sustains wet tails below sub-unity ceiling, and drops back cleanly at quantized release', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 1.0 });
  const fx = SpeciesFX.make(ctx, { species: 0, bpm: 120 });
  ctx.clearLog();

  // Engage Freeze / Wash
  fx.setFreeze(true);
  // Check smooth ramp (not instant jump)
  const hpEarly = fx.nodes.freezeHP.frequency.valueAt(1.015);
  const hpEngaged = fx.nodes.freezeHP.frequency.valueAt(1.6);
  assert.ok(hpEarly > 30 && hpEarly < hpEngaged * 0.85, `expected smooth freeze HPF rise, got early=${hpEarly}, engaged=${hpEngaged}`);
  assert.ok(hpEngaged > 420, `expected strong low-end attenuation during Freeze, got ${hpEngaged} Hz`);
  assert.ok(
    fx.nodes.freezeHP.frequency.events.every(e => e.op !== 'setValue'),
    'Freeze HPF must ramp smoothly without clicks'
  );

  ctx.setTime(1.6);
  const frozen = fx.getState();
  assert.equal(frozen.freeze.active, true);
  assert.ok(fx.nodes.dryGain.gain.valueAt(1.6) < 0.55, 'Freeze should attenuate dry mix to foreground wet wash');
  assert.ok(frozen.wetLevels.reverb > 0.45, 'Freeze should swell parallel Reverb wet send');
  assert.ok(frozen.wetLevels.dub > 0.40, 'Freeze should swell parallel Dub delay send');
  assert.ok(frozen.feedback.dub > 0.72 && frozen.feedback.dub < 0.92, `Freeze dub feedback must sustain tail while staying < 0.92, got ${frozen.feedback.dub}`);

  // Schedule quantized release at next beat t = 2.0 s
  fx.setFreeze(false, { when: 2.0 });

  // Just before quantized beat (t = 1.98 s): Freeze is still held!
  assert.ok(fx.nodes.freezeHP.frequency.valueAt(1.98) > 420, 'Freeze must hold until quantized drop-back time');
  assert.ok(fx.nodes.dryGain.gain.valueAt(1.98) < 0.55, 'Dry gain must stay attenuated until quantized drop-back');

  // Swift smooth slam-back after t = 2.0 s
  const hpDropMid = fx.nodes.freezeHP.frequency.valueAt(2.02);
  assert.ok(hpDropMid < hpEngaged * 0.75 && hpDropMid > 25, `expected smooth slam-back transition at 2.02s, got ${hpDropMid}`);
  assert.ok(fx.nodes.freezeHP.frequency.valueAt(2.15) < 35, 'Low-end must drop back cleanly to full-range within 150 ms');
  assert.ok(fx.nodes.dryGain.gain.valueAt(2.15) > 0.95, 'Dry mix must restore smoothly to full level on drop-back');

  // Wet tail decays gracefully after release (still decaying at t = 2.08 s, settled cleanly by t = 3.0 s)
  const fbMidDecay = fx.nodes.dubFbGain.gain.valueAt(2.08);
  const fbSettled = fx.nodes.dubFbGain.gain.valueAt(3.0);
  assert.ok(fbMidDecay > fbSettled + 0.12 && fbMidDecay < 0.92, `expected natural wet feedback tail decay, got mid=${fbMidDecay}, settled=${fbSettled}`);
  assert.ok(fx.nodes.reverbSend.gain.valueAt(2.5) < 0.02, 'Reverb send returns cleanly to baseline 0 after release');
});

test('Quantized Freeze release survives 60 Hz setGestureOffsets and slider updates, and cancels cleanly if re-engaged before beat', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 1.0 });
  const fx = SpeciesFX.make(ctx, { species: 0, bpm: 120 });

  // Engage Freeze at t = 1.0 and settle by t = 1.6
  fx.setFreeze(true);
  ctx.setTime(1.6);
  assert.ok(fx.nodes.freezeHP.frequency.valueAt(1.6) > 420);

  // Schedule quantized release for beat at t = 2.0
  fx.setFreeze(false, { when: 2.0 });

  // Simulate 60 Hz gesture loop + HUD baseline slider tweak while waiting for t = 2.0
  for (let step = 1; step <= 20; step++) {
    ctx.setTime(1.6 + step * (1 / 60));
    if (step === 10) fx.setBaselines({ reverb: 0.25 });
    fx.setGestureOffsets({ filter: 0.35, reverb: 0.1, species: 0.2, speciesTilt: 0.5, spread: 0, freeze: 0 });
  }

  // Just before quantized beat (t = 1.98): Freeze MUST still be held active (not clobbered!)
  assert.equal(fx.getState(1.98).freeze.active, true, 'Freeze must remain active until scheduled quantized beat');
  assert.ok(fx.nodes.freezeHP.frequency.valueAt(1.98) > 420,
    `60 Hz setGestureOffsets must not clobber Freeze HPF before beat, got ${fx.nodes.freezeHP.frequency.valueAt(1.98)}`);
  assert.ok(fx.nodes.dryGain.gain.valueAt(1.98) < 0.55,
    `60 Hz setGestureOffsets must not restore dryGain before beat, got ${fx.nodes.dryGain.gain.valueAt(1.98)}`);

  // Past quantized beat (t = 2.2): Freeze drops back smoothly and reverb settles to updated baseline+offset
  ctx.setTime(2.2);
  assert.equal(fx.getState(2.2).freeze.active, false);
  assert.ok(fx.nodes.freezeHP.frequency.valueAt(2.2) < 35,
    `Freeze HPF must slam back cleanly after beat, got ${fx.nodes.freezeHP.frequency.valueAt(2.2)}`);
  assert.ok(fx.nodes.dryGain.gain.valueAt(2.2) > 0.85,
    `Dry gain must restore after quantized beat, got ${fx.nodes.dryGain.gain.valueAt(2.2)}`);
  const revSettled = fx.nodes.reverbSend.gain.valueAt(2.5);
  assert.ok(Math.abs(revSettled - (0.35 * 0.85 + 0.14 * 0.2)) < 0.05,
    `Reverb should settle to updated baseline+offset after beat, got ${revSettled}`);

  // Re-engaging Freeze BEFORE scheduled beat cancels stale release automation
  ctx.setTime(3.0);
  fx.setBaselines({ filter: 0, reverb: 0, species: 0 });
  fx.setGestureOffsets({ filter: 0, reverb: 0, species: 0, speciesTilt: 0, spread: 0, freeze: 0 });
  fx.setFreeze(true);
  ctx.setTime(3.6);
  fx.setFreeze(false, { when: 4.0 });

  // Re-engage at t = 3.8 before t = 4.0 fires
  ctx.setTime(3.8);
  fx.setFreeze(true);

  // Advance well past stale t = 4.0 -> Freeze MUST still be active!
  ctx.setTime(4.25);
  assert.equal(fx.getState(4.25).freeze.active, true);
  assert.ok(fx.nodes.freezeHP.frequency.valueAt(4.25) > 420,
    `re-engaging Freeze before beat must cancel stale release, got ${fx.nodes.freezeHP.frequency.valueAt(4.25)}`);
  assert.ok(fx.nodes.dryGain.gain.valueAt(4.25) < 0.55,
    `dry gain must remain attenuated past cancelled release, got ${fx.nodes.dryGain.gain.valueAt(4.25)}`);
});

test('Live Master analyser spectral extraction separates low/mid/high bands dt-independently and Decks syncs Master BPM to SpeciesFX', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 16, 48000), { name: 'Track A', bpm: 132, downbeat: 0 });
  engine.play('A');

  // Decks automatically syncs Master BPM to SpeciesFX beat-synced dub delay
  assert.ok(Math.abs(engine.fx.bpm - 132) < 1e-4);
  assert.ok(Math.abs(engine.fx.getState().dubDelaySec - (60 / 132) * 0.75) < 1e-4);

  // Feed synthetic bass-heavy vs high-heavy FFT bins through engine.analyser into Stage.spectrum()
  const hzPerBin = ctx.sampleRate / engine.analyser.fftSize; // 46.875 Hz/bin
  let activeBins = new Uint8Array(engine.analyser.frequencyBinCount);
  engine.analyser.getByteFrequencyData = arr => arr.set(activeBins);

  // Bass kick energy (~60-120 Hz -> bins 1..3)
  for (let i = 1; i <= 3; i++) activeBins[i] = 240;

  // Compare dt-independence: 2 steps of 0.016 s vs 1 step of 0.032 s
  const specStep = Stage.spectrum();
  const specSingle = Stage.spectrum();
  specStep.sample(engine.analyser, ctx.sampleRate, 0.016);
  specStep.sample(engine.analyser, ctx.sampleRate, 0.016);
  specSingle.sample(engine.analyser, ctx.sampleRate, 0.032);

  assert.ok(Math.abs(specStep.sub - specSingle.sub) < 1e-5, 'spectral envelope smoothing must be dt-independent');
  assert.ok(specStep.sub > 0.35, `expected strong sub/bass kick energy, got ${specStep.sub}`);
  assert.ok(specStep.mid < 0.01 && specStep.air < 0.01, 'bass-only signal should not bleed into mid/air');

  // High-frequency bioluminescence shimmer (~4000-8000 Hz)
  activeBins.fill(0);
  const hi0 = Math.floor(4000 / hzPerBin);
  const hi1 = Math.ceil(8000 / hzPerBin);
  for (let i = hi0; i <= hi1; i++) activeBins[i] = 230;
  for (let k = 0; k < 6; k++) specStep.sample(engine.analyser, ctx.sampleRate, 0.02);
  assert.ok(specStep.air > 0.45, `expected strong high/air bioluminescence energy, got ${specStep.air}`);

  // Silence decay smoothly returns bands toward 0
  const airBeforeDecay = specStep.air;
  specStep.decay(0.2);
  assert.ok(specStep.air < airBeforeDecay * 0.45 && specStep.air > 0);
});
