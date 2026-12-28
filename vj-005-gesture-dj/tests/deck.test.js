'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeAudioContext } = require('./helpers/fake-audio-context');
const Demo = require('../demo.js');
const Decks = require('../deck.js');

function makeFakeFile(name, type, byteLength = 1024) {
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff;
  return {
    name,
    type,
    size: byteLength,
    async arrayBuffer() {
      return bytes.buffer.slice(0);
    },
  };
}

test('Decks.isAudioFile accepts MP3, WAV, OGG, FLAC and rejects non-audio files', () => {
  assert.equal(Decks.isAudioFile({ name: 'track.mp3', type: 'audio/mpeg' }), true);
  assert.equal(Decks.isAudioFile({ name: 'loop.wav', type: 'audio/wav' }), true);
  assert.equal(Decks.isAudioFile({ name: 'dub.ogg', type: 'audio/ogg' }), true);
  assert.equal(Decks.isAudioFile({ name: 'lossless.flac', type: '' }), true);
  assert.equal(Decks.isAudioFile({ name: 'song.MP3', type: '' }), true);
  assert.equal(Decks.isAudioFile({ name: 'notes.txt', type: 'text/plain' }), false);
  assert.equal(Decks.isAudioFile({ name: 'cover.png', type: 'image/png' }), false);
  assert.equal(Decks.isAudioFile(null), false);
});

test('Decks plays and pauses Deck A cleanly with click-free ramping and accurate position tracking', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 1.0 });
  const engine = Decks.make(ctx);
  const { A, B } = Demo.synthesizePair(ctx, { bars: 2 });

  engine.loadBuffer('A', A.buffer, { name: A.name, bpm: A.bpm });
  engine.loadBuffer('B', B.buffer, { name: B.name, bpm: B.bpm });

  assert.equal(engine.getState('A').loaded, true);
  assert.equal(engine.getState('A').playing, false);
  assert.equal(engine.getState('B').loaded, true);
  assert.equal(engine.getState('B').playing, false);

  // Start Deck A
  assert.equal(engine.play('A'), true);
  assert.equal(engine.getState('A').playing, true);
  assert.equal(engine.getState('B').playing, false);

  const sources = ctx.nodesByKind('bufferSource');
  assert.equal(sources.length, 1);
  assert.equal(sources[0].buffer, A.buffer);
  assert.equal(sources[0].started, true);
  assert.equal(sources[0].starts[0].offset, 0);

  // Advance 1.5 s and check playback position
  ctx.advance(1.5);
  assert.ok(Math.abs(engine.getPosition('A') - 1.5) < 1e-6);

  // Pause Deck A and verify position is preserved and gain ramps smoothly (not abruptly dropped without automation)
  engine.pause('A');
  assert.equal(engine.getState('A').playing, false);
  assert.ok(Math.abs(engine.getState('A').offset - 1.5) < 1e-6);
  assert.equal(sources[0].stopped, true);
  assert.ok(engine.decks.A.gainNode.gain.events.some(e => e.op === 'linearRampToValueAtTime' || e.op === 'setTargetAtTime'));

  // Resume Deck A from paused offset
  ctx.advance(0.5);
  engine.togglePlay('A');
  assert.equal(engine.getState('A').playing, true);
  const sourcesAfter = ctx.nodesByKind('bufferSource');
  assert.equal(sourcesAfter.length, 2);
  assert.ok(Math.abs(sourcesAfter[1].starts[0].offset - 1.5) < 1e-6);
});

test('Loading a local audio file onto Deck B never interrupts active Deck A playback', async () => {
  let resolveDecode;
  const ctx = createFakeAudioContext({
    sampleRate: 48000,
    currentTime: 2.0,
    decodeAudioData: () => new Promise(resolve => { resolveDecode = resolve; }),
  });

  const engine = Decks.make(ctx);
  const { A, B } = Demo.synthesizePair(ctx, { bars: 2 });
  engine.loadBuffer('A', A.buffer, { name: A.name, bpm: A.bpm });
  engine.loadBuffer('B', B.buffer, { name: B.name, bpm: B.bpm });

  // Start Deck A playing
  engine.play('A');
  const deckASource = ctx.nodesByKind('bufferSource')[0];
  const deckAGainEventsBefore = engine.decks.A.gainNode.gain.events.length;

  // Begin async file load onto Deck B (e.g., drag-and-drop or file picker)
  const localFile = makeFakeFile('club-banger.flac', 'audio/flac', 2048);
  const loadPromise = engine.loadFile('B', localFile);

  // While Deck B is decoding asynchronously, Deck A continues uninterrupted
  await new Promise(r => setImmediate(r));
  assert.equal(engine.getState('B').loading, true);
  assert.equal(engine.getState('A').playing, true);
  assert.equal(deckASource.stopped, false);

  ctx.advance(0.75);
  const decodedBuf = ctx.createBuffer(2, 48000 * 6, 48000);
  resolveDecode(decodedBuf);
  const loaded = await loadPromise;

  assert.equal(loaded.deckId, 'B');
  assert.equal(loaded.name, 'club-banger.flac');
  assert.equal(loaded.buffer, decodedBuf);
  assert.equal(engine.getState('B').loading, false);
  assert.equal(engine.getState('B').name, 'club-banger.flac');
  assert.equal(engine.getState('B').duration, 6);

  // Deck A is STILL playing the exact same source node with zero interruption
  assert.equal(engine.getState('A').playing, true);
  assert.equal(deckASource.stopped, false);
  assert.equal(engine.decks.A.gainNode.gain.events.length, deckAGainEventsBefore);
  assert.ok(Math.abs(engine.getPosition('A') - 0.75) < 1e-6);
});

test('Rapid overlapping file loads on the same deck discard stale decode results', async () => {
  const resolvers = [];
  const ctx = createFakeAudioContext({
    sampleRate: 48000,
    decodeAudioData: () => new Promise(resolve => { resolvers.push(resolve); }),
  });

  const engine = Decks.make(ctx);
  const p1 = engine.loadFile('B', makeFakeFile('first.mp3', 'audio/mpeg', 512));
  const p2 = engine.loadFile('B', makeFakeFile('second.wav', 'audio/wav', 1024));

  // Wait a microtask for arrayBuffer() to settle and enqueue both decodeAudioData calls
  await new Promise(r => setImmediate(r));
  assert.equal(resolvers.length, 2);

  const buf2 = ctx.createBuffer(2, 48000 * 5, 48000);
  const buf1 = ctx.createBuffer(2, 48000 * 3, 48000);

  // Second finishes first, then stale first finishes later
  resolvers[1](buf2);
  await p2;
  resolvers[0](buf1);
  const r1 = await p1;

  assert.equal(r1.stale, true);
  assert.equal(engine.getState('B').name, 'second.wav');
  assert.equal(engine.getState('B').duration, 5);
});

test('Loading an invalid non-audio file rejects cleanly without corrupting deck state', async () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const engine = Decks.make(ctx);
  const { A } = Demo.synthesizePair(ctx, { bars: 1 });
  engine.loadBuffer('A', A.buffer, { name: A.name, bpm: A.bpm });

  await assert.rejects(
    () => engine.loadFile('A', makeFakeFile('readme.md', 'text/markdown', 64)),
    /audio/i
  );
  assert.equal(engine.getState('A').name, A.name);
  assert.equal(engine.getState('A').loading, false);
});

test('Non-looping playback clears playing state when bufferSource fires onended', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx, { loop: false });
  const buf = ctx.createBuffer(2, 48000 * 2, 48000);
  engine.loadBuffer('A', buf, { name: 'one-shot.wav' });

  engine.play('A');
  assert.equal(engine.getState('A').playing, true);

  ctx.advance(2.1);
  assert.equal(engine.getState('A').playing, false);
  assert.equal(engine.getState('A').offset, 0);
});

test('Master mute and volume use smooth automation and expose live analyser seam', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);

  assert.ok(engine.analyser && engine.analyser.kind === 'analyser');
  assert.ok(engine.masterIn && engine.masterIn.kind === 'gain');

  engine.setMuted(true);
  ctx.advance(0.2);
  assert.ok(engine.masterGain.gain.valueAt(0.2) < 0.01);

  engine.setMuted(false);
  engine.setVolume(0.8);
  ctx.advance(0.2);
  assert.ok(Math.abs(engine.masterGain.gain.valueAt(ctx.currentTime) - 0.8) < 0.01);
});

test('Active primary deck sets Master BPM and incoming deck vinyl-syncs playbackRate with 0.5x/2x folding and ±20% clamping', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  const { A, B } = Demo.synthesizePair(ctx, { bars: 4 }); // 122 BPM and 128 BPM

  engine.loadBuffer('A', A.buffer, { name: A.name, bpm: 122 });
  engine.loadBuffer('B', B.buffer, { name: B.name, bpm: 128 });

  // Deck A starts solo -> becomes Master at 122 BPM, rate = 1.0
  engine.play('A');
  const masterA = engine.getMasterState();
  assert.equal(masterA.masterDeck, 'A');
  assert.ok(Math.abs(masterA.masterBpm - 122) < 1e-6);
  assert.equal(masterA.locked, false);
  assert.ok(Math.abs(engine.getPlaybackRate('A') - 1.0) < 1e-6);

  // Deck B enters -> synced to Master 122 BPM via playbackRate = 122/128, Master BPM strictly locked
  ctx.advance(1.0);
  engine.play('B');
  const expectedRateB = 122 / 128;
  assert.equal(engine.getMasterState().masterDeck, 'A');
  assert.equal(engine.getMasterState().locked, true);
  assert.ok(Math.abs(engine.getMasterState().masterBpm - 122) < 1e-6);
  assert.ok(Math.abs(engine.getPlaybackRate('B') - expectedRateB) < 1e-6);
  assert.ok(Math.abs(engine.getEffectiveBpm('B') - 122) < 1e-4);

  const sources = ctx.nodesByKind('bufferSource');
  const srcA = sources[0];
  const srcB = sources[1];
  assert.ok(Math.abs(srcB.playbackRate.valueAt(ctx.currentTime) - expectedRateB) < 1e-6);

  // While both decks play concurrently over 10 seconds, Master BPM and both rates stay strictly locked
  ctx.advance(10.0);
  assert.equal(engine.getMasterState().locked, true);
  assert.ok(Math.abs(srcA.playbackRate.valueAt(ctx.currentTime) - 1.0) < 1e-6);
  assert.ok(Math.abs(srcB.playbackRate.valueAt(ctx.currentTime) - expectedRateB) < 1e-6);

  // Test 0.5x / 2x octave folding: 85 BPM incoming against 170 BPM Master folds to 1.0x
  const ctx2 = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const eng2 = Decks.make(ctx2);
  eng2.loadBuffer('A', ctx2.createBuffer(2, 48000 * 8, 48000), { name: 'DnB', bpm: 170 });
  eng2.loadBuffer('B', ctx2.createBuffer(2, 48000 * 8, 48000), { name: 'Half', bpm: 85 });
  eng2.play('A');
  eng2.play('B');
  assert.equal(eng2.getState('B').syncOctave, 2);
  assert.ok(Math.abs(eng2.getPlaybackRate('B') - 1.0) < 1e-6);
  assert.equal(eng2.getState('B').syncClamped, false);

  // Test ±20% stretch clamp: 100 BPM incoming against 140 BPM Master clamps at 1.2
  const ctx3 = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const eng3 = Decks.make(ctx3);
  eng3.loadBuffer('A', ctx3.createBuffer(2, 48000 * 8, 48000), { name: 'Fast', bpm: 140 });
  eng3.loadBuffer('B', ctx3.createBuffer(2, 48000 * 8, 48000), { name: 'Slow', bpm: 100 });
  eng3.play('A');
  eng3.play('B');
  assert.equal(eng3.getPlaybackRate('B'), 1.2);
  assert.equal(eng3.getState('B').syncClamped, true);
});

test('Returning to single-deck playback glides surviving deck smoothly back to native BPM (1.0) over 4-6s with exact position tracking', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  const bufA = ctx.createBuffer(2, 48000 * 30, 48000);
  const bufB = ctx.createBuffer(2, 48000 * 30, 48000);

  engine.loadBuffer('A', bufA, { name: 'Track A', bpm: 122 });
  engine.loadBuffer('B', bufB, { name: 'Track B', bpm: 128 });

  // Deck A starts solo (Master 122), Deck B enters synced at 122/128
  engine.play('A');
  ctx.advance(1.0);
  engine.play('B');
  const r0 = 122 / 128;
  const srcB = ctx.nodesByKind('bufferSource')[1];

  // Play both together for 2.0 s -> Deck B position = 2.0 * r0
  ctx.advance(2.0);
  const posAtStopA = engine.getPosition('B');
  assert.ok(Math.abs(posAtStopA - 2.0 * r0) < 1e-6);

  // Outgoing Deck A stops -> Deck B is promoted to Master and glides smoothly toward 1.0 over 4-6 s (5.0 s default)
  engine.stop('A');
  assert.equal(engine.getMasterState().masterDeck, 'B');
  assert.equal(engine.getMasterState().locked, false);
  assert.equal(engine.getState('B').returningToNative, true);

  // Halfway through 5.0 s glide (t + 2.5 s) -> rate is midpoint between r0 and 1.0
  ctx.advance(2.5);
  const midRateExpected = 0.5 * (r0 + 1.0);
  assert.ok(Math.abs(srcB.playbackRate.valueAt(ctx.currentTime) - midRateExpected) < 1e-5);
  assert.ok(Math.abs(engine.getPlaybackRate('B') - midRateExpected) < 1e-5);
  const expectedPosMid = posAtStopA + 0.5 * (r0 + midRateExpected) * 2.5;
  assert.ok(
    Math.abs(engine.getPosition('B') - expectedPosMid) < 1e-5,
    `expected continuous mid-glide pos ${expectedPosMid}, got ${engine.getPosition('B')}`
  );

  // End of 5.0 s glide (t + 5.0 s total) -> rate has reached native 1.0 cleanly
  ctx.advance(2.5);
  assert.ok(Math.abs(srcB.playbackRate.valueAt(ctx.currentTime) - 1.0) < 1e-5);
  assert.ok(Math.abs(engine.getPlaybackRate('B') - 1.0) < 1e-5);
  assert.ok(Math.abs(engine.getEffectiveBpm('B') - 128) < 1e-4);
  assert.equal(engine.getState('B').returningToNative, false);
  const expectedPosEnd = posAtStopA + 0.5 * (r0 + 1.0) * 5.0;
  assert.ok(Math.abs(engine.getPosition('B') - expectedPosEnd) < 1e-5);
});

test('Re-entering a second deck mid-glide immediately locks Master BPM at held rate without further drift', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track A', bpm: 120 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track B', bpm: 128 });

  engine.play('A');
  engine.play('B'); // B synced to 120 -> rate = 120/128 = 0.9375
  engine.pause('A'); // B starts 5.0 s glide from 0.9375 -> 1.0

  // Advance 2.5 s (halfway through glide -> rate = 0.96875, effective BPM = 124)
  ctx.advance(2.5);
  const heldRate = engine.getPlaybackRate('B');
  const heldBpm = engine.getEffectiveBpm('B');
  assert.ok(Math.abs(heldRate - 0.96875) < 1e-5);
  assert.ok(Math.abs(heldBpm - 124) < 1e-4);

  // Deck A re-enters mid-glide -> Master BPM MUST lock at 124 BPM and Deck B stops gliding!
  engine.play('A');
  assert.equal(engine.getMasterState().locked, true);
  assert.equal(engine.getMasterState().masterDeck, 'B');
  assert.ok(Math.abs(engine.getMasterState().masterBpm - 124) < 1e-4);
  assert.equal(engine.getState('B').returningToNative, false);

  const srcB = ctx.nodesByKind('bufferSource')[1];
  const srcA2 = ctx.nodesByKind('bufferSource')[2];
  assert.ok(Math.abs(srcA2.playbackRate.valueAt(ctx.currentTime) - 124 / 120) < 1e-5);

  // Advance 5 more seconds -> Deck B must remain strictly frozen at heldRate (no further glide!)
  ctx.advance(5.0);
  assert.ok(Math.abs(srcB.playbackRate.valueAt(ctx.currentTime) - heldRate) < 1e-5);
  assert.ok(Math.abs(engine.getEffectiveBpm('B') - 124) < 1e-4);
  assert.ok(Math.abs(engine.getEffectiveBpm('A') - 124) < 1e-4);
});

test('Deck calibration methods (halfTempo, doubleTempo, tapTempo, nudgeBeatPhase) update beatgrid, sync, and phase queries immediately', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 20, 48000), { name: 'Master', bpm: 120, downbeat: 0.0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 20, 48000), { name: 'Incoming', bpm: 150, downbeat: 0.0 });

  engine.play('A');
  engine.play('B');
  // 150 vs 120 -> rate = 0.8 (boundary)
  assert.ok(Math.abs(engine.getPlaybackRate('B') - 0.8) < 1e-6);

  // halfTempo on Deck B: 150 -> 75, octave folds 2x -> 150 (still 0.8), doubleTempo back -> 150
  assert.equal(engine.halfTempo('B'), 75);
  assert.equal(engine.getState('B').nativeBpm, 75);
  assert.equal(engine.doubleTempo('B'), 150);
  assert.equal(engine.getState('B').nativeBpm, 150);

  // tapTempo on Deck B at 125 BPM (0.48 s intervals) immediately updates BPM and re-syncs to Master 120 -> rate = 120/125 = 0.96
  engine.tapTempo('B', 1.00);
  engine.tapTempo('B', 1.48);
  const tapRes = engine.tapTempo('B', 1.96);
  assert.equal(tapRes.updated, true);
  assert.ok(Math.abs(tapRes.bpm - 125) < 1e-4);
  ctx.advance(0.05); // after smooth 20 ms rate step ramp
  assert.ok(Math.abs(engine.getPlaybackRate('B') - 120 / 125) < 1e-5);
  assert.ok(Math.abs(engine.getEffectiveBpm('B') - 120) < 1e-3);

  // nudgeBeatPhase shifts downbeat and immediately updates getBeatInfo & getNextQuantizedTime
  const before = engine.getBeatInfo('A');
  engine.nudgeBeatPhase('A', 0.025);
  const after = engine.getBeatInfo('A');
  assert.ok(Math.abs(after.downbeat - 0.025) < 1e-6);
  assert.ok(Math.abs((after.nextBeatTrackTime - before.nextBeatTrackTime) - 0.025) < 1e-6);

  const nextBar = engine.getNextQuantizedTime('A', 'bar');
  assert.equal(nextBar.gridUnit, 'bar');
  assert.ok(nextBar.ctxTime > ctx.currentTime);
});

test('Async offline analysis via loadFile and loadBufferAsync populates BPM, downbeat, and peaks without interrupting playing deck', async () => {
  const ctx = createFakeAudioContext({
    sampleRate: 48000,
    currentTime: 0,
    decodeAudioData: async () => Demo.synthesizeTrack(ctx, 1, { bars: 6 }).buffer, // 128 BPM electro
  });
  const engine = Decks.make(ctx);
  const demoA = Demo.synthesizeTrack(ctx, 0, { bars: 6 }); // 122 BPM dub

  // Analyze demo A asynchronously
  const resA = await engine.loadBufferAsync('A', demoA.buffer, { name: demoA.name }, { chunkHops: 400 });
  assert.ok(resA.beatgrid && Math.abs(resA.beatgrid.bpm - 122) <= 0.6);
  assert.ok(engine.getState('A').peaks && engine.getState('A').peaks.levels.length === 3);

  // Start Deck A playing
  engine.play('A');
  const srcA = ctx.nodesByKind('bufferSource')[0];
  const gainEventsBefore = engine.decks.A.gainNode.gain.events.length;

  // Load & analyze local file onto Deck B asynchronously while Deck A plays
  const loadedB = await engine.loadFile('B', makeFakeFile('solar-drift.wav', 'audio/wav', 2048), { chunkHops: 400 });
  assert.equal(loadedB.stale, false);
  assert.ok(loadedB.beatgrid && Math.abs(loadedB.beatgrid.bpm - 128) <= 0.6);
  assert.ok(engine.getState('B').peaks && engine.getState('B').peaks.overview.length === 512);
  assert.equal(engine.getState('B').analyzing, false);

  // Deck A was never interrupted
  assert.equal(engine.getState('A').playing, true);
  assert.equal(srcA.stopped, false);
  assert.equal(engine.decks.A.gainNode.gain.events.length, gainEventsBefore);

  // Now play Deck B -> automatically vinyl-syncs to Deck A's detected ~122 BPM!
  engine.play('B');
  assert.ok(Math.abs(engine.getEffectiveBpm('B') - engine.getEffectiveBpm('A')) < 0.05);
});

test('Mix state exposes explicit primary/secondary/focused roles, stage, and per-deck EQ inspection', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  const { A, B } = Demo.synthesizePair(ctx, { bars: 4 });

  engine.loadBuffer('A', A.buffer, { name: A.name, bpm: 122 });
  engine.loadBuffer('B', B.buffer, { name: B.name, bpm: 128 });

  assert.deepEqual(Decks.STAGES, ['solo', 'layered', 'swapped']);
  assert.equal(Decks.EQ_FULL_HZ, 20);
  assert.equal(Decks.EQ_LAYER_IN_HZ, 260);
  assert.equal(Decks.EQ_AIR_OUT_HZ, 650);
  assert.deepEqual(Decks.BEAT_JUMP_SIZES, [-32, -16, -8, -4, 4, 8, 16, 32]);

  const initialMix = engine.getMixState();
  assert.equal(initialMix.stage, 'solo');
  assert.equal(initialMix.primary, 'A');
  assert.equal(initialMix.secondary, 'B');
  assert.equal(initialMix.focused, 'A');
  assert.equal(initialMix.nextAction, 'play');

  const stA0 = engine.getDeckState('A');
  const stB0 = engine.getDeckState('B');
  assert.equal(stA0.role, 'primary');
  assert.equal(stA0.focused, true);
  assert.equal(stA0.eqMode, 'queued');
  assert.equal(stA0.deckMuted, false);
  assert.equal(stB0.role, 'secondary');
  assert.equal(stB0.focused, false);
  assert.equal(stB0.eqMode, 'queued');

  // Switch focus independently to Deck B and back
  assert.equal(engine.setFocusedDeck('B'), 'B');
  assert.equal(engine.getMixState().focused, 'B');
  assert.equal(engine.getDeckState('B').focused, true);
  assert.equal(engine.getDeckState('A').focused, false);

  // Starting primary A sets its EQ mode to full-range and next action to Layer In B
  engine.play('A');
  assert.equal(engine.getDeckState('A').eqMode, 'full');
  assert.equal(engine.getDeckState('A').targetFilterHz, 20);
  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getMixState().nextAction, 'layer_in');
  assert.match(engine.getMixState().nextActionLabel, /Layer In B/i);
});

test('Layer In launches queued secondary deck phase-locked on next quantized beat/bar with ~260 Hz HPF and click-free gain ramp', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  const bufA = ctx.createBuffer(2, 48000 * 30, 48000);
  const bufB = ctx.createBuffer(2, 48000 * 30, 48000);

  engine.loadBuffer('A', bufA, { name: 'Track A', bpm: 120, downbeat: 0.1 });
  engine.loadBuffer('B', bufB, { name: 'Track B', bpm: 128, downbeat: 0.08 });

  engine.play('A');
  // Advance to 0.23 s (between downbeat 0.1 s and beat 1 at 0.6 s)
  ctx.advance(0.23);

  const res = engine.layerIn();
  assert.equal(res.ok, true);
  assert.equal(res.stage, 'layered');
  assert.equal(res.deckId, 'B');
  assert.ok(Math.abs(res.when - 0.6) < 1e-6, `expected next beat at 0.6s, got ${res.when}`);

  assert.equal(engine.getMixState().stage, 'layered');
  assert.equal(engine.getMixState().nextAction, 'bass_swap');
  assert.equal(engine.getMasterState().locked, true);
  assert.ok(Math.abs(engine.getMasterState().masterBpm - 120) < 1e-6);

  // Per-deck EQ: A remains full-range (20 Hz), B enters through ~260 Hz high-pass
  assert.equal(engine.getDeckState('A').eqMode, 'full');
  assert.equal(engine.getDeckState('B').eqMode, 'layer');
  assert.equal(engine.decks.A.filterNode.frequency.valueAt(0.6), Decks.EQ_FULL_HZ);
  assert.equal(engine.decks.B.filterNode.frequency.valueAt(0.6), Decks.EQ_LAYER_IN_HZ);

  // Click-free gain ramp on B starting at quantized `when` (0 before 0.6, smooth ramp to 1 after 0.6)
  assert.equal(engine.decks.B.gainNode.gain.valueAt(0.59), 0);
  assert.ok(engine.decks.B.gainNode.gain.valueAt(0.6075) > 0.1 && engine.decks.B.gainNode.gain.valueAt(0.6075) < 0.9);
  assert.ok(Math.abs(engine.decks.B.gainNode.gain.valueAt(0.65) - 1) < 1e-6);

  // Check phase-lock at quantized entry and well into dual-deck playback
  const sources = ctx.nodesByKind('bufferSource');
  assert.equal(sources.length, 2);
  assert.ok(Math.abs(sources[1].starts[0].when - 0.6) < 1e-6);

  ctx.setTime(0.6);
  const beatA0 = engine.getBeatInfo('A');
  const beatB0 = engine.getBeatInfo('B');
  assert.equal(beatA0.beatInBar, 1);
  assert.equal(beatB0.beatInBar, 1);
  assert.ok(Math.min(beatA0.beatPhase, 1 - beatA0.beatPhase) < 1e-5);
  assert.ok(Math.min(beatB0.beatPhase, 1 - beatB0.beatPhase) < 1e-5);

  ctx.advance(3.17);
  const beatA1 = engine.getBeatInfo('A');
  const beatB1 = engine.getBeatInfo('B');
  assert.ok(
    Math.abs(beatA1.beatPhase - beatB1.beatPhase) < 1e-5,
    `expected exact phase lock: A=${beatA1.beatPhase}, B=${beatB1.beatPhase}`
  );
  assert.equal(beatA1.beatInBar, beatB1.beatInBar);

  // Verify bar quantization mode lands on bar downbeat (beatInBar === 0)
  const ctxBar = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engBar = Decks.make(ctxBar);
  engBar.loadBuffer('A', ctxBar.createBuffer(2, 48000 * 30, 48000), { name: 'A', bpm: 120, downbeat: 0 });
  engBar.loadBuffer('B', ctxBar.createBuffer(2, 48000 * 30, 48000), { name: 'B', bpm: 128, downbeat: 0.05 });
  engBar.play('A');
  ctxBar.advance(0.7); // beat 1 of bar 0 -> next bar is at 2.0 s
  const resBar = engBar.layerIn({ quantize: 'bar' });
  assert.ok(Math.abs(resBar.when - 2.0) < 1e-6);
  ctxBar.setTime(2.0);
  assert.equal(engBar.getBeatInfo('A').beatInBar, 0);
  assert.equal(engBar.getBeatInfo('B').beatInBar, 0);
});

test('Bass Swap promotes incoming deck to full-range on quantized beat/bar, shifts outgoing deck to ~650 Hz air layer smoothly, keeps Master BPM locked, and fires onBassSwap', () => {
  const swapEvents = [];
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx, {
    onBassSwap: ev => swapEvents.push(ev),
  });
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track B', bpm: 128, downbeat: 0 });

  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn(); // B starts at t = 0.5 s at 260 Hz
  ctx.setTime(1.2); // mid-beat between 1.0 and 1.5

  const swap = engine.bassSwap();
  assert.equal(swap.ok, true);
  assert.equal(swap.stage, 'swapped');
  assert.equal(swap.from, 'A');
  assert.equal(swap.to, 'B');
  assert.ok(Math.abs(swap.when - 1.5) < 1e-6, `expected swap quantized to 1.5 s, got ${swap.when}`);

  // Role rotation & focus follows new Primary B; stage is swapped; Master BPM stays strictly locked at 120
  const mix = engine.getMixState();
  assert.equal(mix.stage, 'swapped');
  assert.equal(mix.primary, 'B');
  assert.equal(mix.secondary, 'A');
  assert.equal(mix.focused, 'B');
  assert.equal(mix.nextAction, 'clear_old');
  assert.equal(engine.getMasterState().locked, true);
  assert.equal(engine.getMasterState().masterDeck, 'B');
  assert.ok(Math.abs(engine.getMasterState().masterBpm - 120) < 1e-6);

  // Per-deck EQ state metadata
  assert.equal(engine.getDeckState('B').eqMode, 'full');
  assert.equal(engine.getDeckState('B').targetFilterHz, Decks.EQ_FULL_HZ);
  assert.equal(engine.getDeckState('A').eqMode, 'air');
  assert.equal(engine.getDeckState('A').targetFilterHz, Decks.EQ_AIR_OUT_HZ);

  // Filter continuity: before 1.5 s -> A still 20 Hz, B still 260 Hz
  assert.ok(Math.abs(engine.decks.A.filterNode.frequency.valueAt(1.49) - 20) < 1e-4);
  assert.ok(Math.abs(engine.decks.B.filterNode.frequency.valueAt(1.49) - 260) < 1e-4);

  // Mid-ramp (1.5175 s) -> smooth exponential interpolation (no abrupt step jump!)
  const midA = engine.decks.A.filterNode.frequency.valueAt(1.5175);
  const midB = engine.decks.B.filterNode.frequency.valueAt(1.5175);
  assert.ok(midA > 40 && midA < 500, `expected smooth mid-ramp HPF on A, got ${midA}`);
  assert.ok(midB > 30 && midB < 220, `expected smooth mid-ramp HPF on B, got ${midB}`);

  // After ramp (1.6 s) -> A at 650 Hz air layer, B at 20 Hz full-range, both still playing at locked 120 BPM
  assert.ok(Math.abs(engine.decks.A.filterNode.frequency.valueAt(1.6) - 650) < 1e-4);
  assert.ok(Math.abs(engine.decks.B.filterNode.frequency.valueAt(1.6) - 20) < 1e-4);
  ctx.setTime(2.5);
  assert.ok(Math.abs(engine.getEffectiveBpm('A') - 120) < 1e-4);
  assert.ok(Math.abs(engine.getEffectiveBpm('B') - 120) < 1e-4);

  // onBassSwap callback emitted cleanly for jellyfish visual impulse pulse
  assert.equal(swapEvents.length, 1);
  assert.equal(swapEvents[0].from, 'A');
  assert.equal(swapEvents[0].to, 'B');
  assert.ok(Math.abs(swapEvents[0].when - 1.5) < 1e-6);
  assert.ok(Math.abs(swapEvents[0].delaySec - 0.3) < 1e-6);
});

test('Clear Old fades outgoing air-layer deck smoothly over 2-4 bars, returns to solo, and triggers surviving primary native-BPM glide', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'Track B', bpm: 128, downbeat: 0 });

  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn(); // B starts at 0.5 s synced to 120 BPM (rate = 120/128)
  ctx.setTime(1.2);
  engine.bassSwap(); // swaps at 1.5 s: B becomes Primary full-range, A becomes 650 Hz air Secondary
  ctx.setTime(2.0);

  // Trigger Clear Old over 2 bars (at 120 BPM, 1 bar = 2.0 s -> 2 bars = 4.0 s fade-out)
  const clr = engine.clearOld({ bars: 2 });
  assert.equal(clr.ok, true);
  assert.equal(clr.deckId, 'A');
  assert.equal(clr.bars, 2);
  assert.ok(Math.abs(clr.fadeDurationSec - 4.0) < 1e-5);
  assert.ok(clr.fadeStartTime >= 2.0, `expected quantized fadeStartTime >= 2.0, got ${clr.fadeStartTime}`);
  assert.equal(engine.getDeckState('A').fadingOut, true);
  assert.equal(engine.getMixState().fadingOutDeck, 'A');

  // Halfway through 4 s fade: A gain is ~0.5, still playing, Master BPM still locked at 120
  const midT = clr.fadeStartTime + clr.fadeDurationSec * 0.5;
  ctx.setTime(midT);
  const midGain = engine.decks.A.gainNode.gain.valueAt(midT);
  assert.ok(Math.abs(midGain - 0.5) < 0.05, `expected smooth midpoint fade ~0.5, got ${midGain}`);
  assert.equal(engine.getDeckState('A').playing, true);
  assert.equal(engine.getMasterState().locked, true);

  // Past fade end: A stops cleanly, stage returns to solo, B begins native BPM glide toward 128 BPM!
  ctx.setTime(clr.fadeEndTime + 0.02);
  assert.equal(engine.decks.A.gainNode.gain.valueAt(clr.fadeEndTime + 0.02), 0);
  assert.equal(engine.getDeckState('A').playing, false);
  assert.equal(engine.getDeckState('A').fadingOut, false);
  assert.equal(engine.getDeckState('A').eqMode, 'queued');
  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getMixState().primary, 'B');
  assert.equal(engine.getMixState().secondary, 'A');
  assert.equal(engine.getMasterState().locked, false);
  assert.equal(engine.getDeckState('B').returningToNative, true);

  // After 5 s solo glide -> B is cleanly back at native 128 BPM (rate = 1.0)
  ctx.advance(5.0);
  assert.ok(Math.abs(engine.getPlaybackRate('B') - 1.0) < 1e-5);
  assert.ok(Math.abs(engine.getEffectiveBpm('B') - 128) < 1e-3);
});

test('Dropping Track C into outgoing slot fades old audio smoothly, preserves active Primary, enables endless A<->B<->C mixing, and natural track-end cleans up stage', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx, { loop: false });
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track B', bpm: 126, downbeat: 0 });

  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn(); // B starts at 0.5 s
  ctx.setTime(1.1);
  engine.bassSwap(); // B is Primary (full-range), A is Secondary (650 Hz air layer)
  ctx.setTime(2.0);

  const srcA = ctx.nodesByKind('bufferSource')[0];
  const srcB = ctx.nodesByKind('bufferSource')[1];
  const bGainEventsBefore = engine.decks.B.gainNode.gain.events.length;

  // Drop Track C onto outgoing Deck A slot while Deck B plays uninterrupted!
  const bufC = ctx.createBuffer(2, 48000 * 4, 48000); // 4 s short track for natural-end test
  engine.loadBuffer('A', bufC, { name: 'Track C', bpm: 124, downbeat: 0 });

  // Old Track A source fades out smoothly and stops; Deck B is untouched Primary; stage returns to solo
  assert.equal(srcA.stopped, true);
  assert.ok(srcA.stops[0].when > 2.05, `expected accelerated smooth fade-out > 50 ms, got stop at ${srcA.stops[0].when}`);
  assert.equal(srcB.stopped, false);
  assert.equal(engine.decks.B.gainNode.gain.events.length, bGainEventsBefore);

  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getMixState().primary, 'B');
  assert.equal(engine.getMixState().secondary, 'A');
  assert.equal(engine.getDeckState('A').name, 'Track C');
  assert.equal(engine.getDeckState('A').playing, false);
  assert.equal(engine.getDeckState('A').eqMode, 'queued');
  assert.equal(engine.getDeckState('B').returningToNative, true);

  // Endless A<->B<->C: Layer In Track C on Deck A, then Bass Swap to make Track C the new Primary!
  ctx.advance(0.5); // t = 2.5
  const layerC = engine.layerIn();
  assert.equal(layerC.ok, true);
  assert.equal(layerC.deckId, 'A');
  assert.equal(engine.getMixState().stage, 'layered');
  assert.equal(engine.getDeckState('A').eqMode, 'layer');
  assert.equal(engine.decks.A.filterNode.frequency.valueAt(layerC.when), Decks.EQ_LAYER_IN_HZ);

  ctx.setTime(layerC.when + 0.2);
  const swapC = engine.bassSwap();
  assert.equal(swapC.ok, true);
  assert.equal(swapC.from, 'B');
  assert.equal(swapC.to, 'A');
  assert.equal(engine.getMixState().primary, 'A');
  assert.equal(engine.getMixState().secondary, 'B');
  assert.equal(engine.getDeckState('A').eqMode, 'full');
  assert.equal(engine.getDeckState('B').eqMode, 'air');

  // Natural track-end of Primary Deck A (4 s buffer) while Secondary Deck B is still playing:
  // promotes surviving Deck B cleanly to full-range Primary and returns stage to solo!
  ctx.advance(5.0);
  assert.equal(engine.getDeckState('A').playing, false);
  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getMixState().primary, 'B');
  assert.equal(engine.getDeckState('B').eqMode, 'full');
  assert.equal(engine.getDeckState('B').targetFilterHz, Decks.EQ_FULL_HZ);
});

test('advanceMixStage cycles Solo -> Layer In -> Bass Swap -> Clear Old sequentially while per-deck muteDeck and stopDeck remain independent', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'Track B', bpm: 125, downbeat: 0 });

  // Step 1: idle -> starts Primary A solo
  const s1 = engine.advanceMixStage();
  assert.equal(s1.ok, true);
  assert.equal(s1.action, 'play');
  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getDeckState('A').playing, true);
  assert.equal(engine.getDeckState('B').playing, false);

  // Step 2: solo -> Layer In B
  ctx.advance(0.2);
  const s2 = engine.advanceMixStage();
  assert.equal(s2.ok, true);
  assert.equal(s2.action, 'layer_in');
  assert.equal(engine.getMixState().stage, 'layered');
  assert.equal(engine.getDeckState('B').eqMode, 'layer');

  // Independent per-deck mute on B: silences B smoothly without stopping or changing stage
  ctx.setTime(1.0);
  assert.equal(engine.muteDeck('B', true), true);
  assert.equal(engine.getDeckState('B').deckMuted, true);
  assert.equal(engine.getDeckState('B').playing, true);
  assert.equal(engine.getMixState().stage, 'layered');
  assert.ok(engine.decks.B.gainNode.gain.valueAt(1.03) < 1e-4);
  assert.ok(Math.abs(engine.decks.A.gainNode.gain.valueAt(1.03) - 1) < 1e-4);

  // Unmute B cleanly restores gain
  assert.equal(engine.toggleMuteDeck('B'), false);
  assert.equal(engine.getDeckState('B').deckMuted, false);
  assert.ok(Math.abs(engine.decks.B.gainNode.gain.valueAt(1.06) - 1) < 1e-4);

  // Step 3: layered -> Bass Swap (B becomes Primary, A becomes 650 Hz air layer)
  ctx.advance(0.1);
  const s3 = engine.advanceMixStage();
  assert.equal(s3.ok, true);
  assert.equal(s3.action, 'bass_swap');
  assert.equal(engine.getMixState().stage, 'swapped');
  assert.equal(engine.getMixState().primary, 'B');
  assert.equal(engine.getMixState().secondary, 'A');

  // Step 4: swapped -> Clear Old A
  ctx.setTime(2.0);
  const s4 = engine.advanceMixStage();
  assert.equal(s4.ok, true);
  assert.equal(s4.action, 'clear_old');
  assert.equal(engine.getDeckState('A').fadingOut, true);
  ctx.setTime(s4.fadeEndTime + 0.05);
  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getDeckState('A').playing, false);
  assert.equal(engine.getDeckState('B').playing, true);

  // Independent stopDeck on Primary B when A is re-layered promotes A cleanly to full-range Primary
  engine.advanceMixStage(); // Layer In A over B
  ctx.advance(1.0);
  assert.equal(engine.getMixState().stage, 'layered');
  engine.stopDeck('B');
  assert.equal(engine.getDeckState('B').playing, false);
  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getMixState().primary, 'A');
  assert.equal(engine.getDeckState('A').eqMode, 'full');
  assert.equal(engine.getDeckState('A').targetFilterHz, Decks.EQ_FULL_HZ);
});

test('Quantized Beat Jump (±4, ±8, ±16, ±32) jumps focused deck click-free while preserving exact dual-deck beatgrid phase lock', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  // 64 s tracks so +32 beats (16 s at 120 BPM) stays well inside bounds
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 64, 48000), { name: 'Track A', bpm: 120, downbeat: 0.1 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 64, 48000), { name: 'Track B', bpm: 128, downbeat: 0.08 });

  engine.play('A');
  ctx.advance(0.15);
  engine.layerIn(); // B enters phase-locked at t = 0.6 s
  ctx.setTime(2.37); // mid-beat, both A and B playing phase-locked at 120 BPM

  const srcABefore = engine.decks.A.source;
  const srcBBefore = engine.decks.B.source;
  const posABefore = engine.getPosition('A');
  const phaseABefore = engine.getBeatInfo('A').beatPhase;
  const phaseBBefore = engine.getBeatInfo('B').beatPhase;
  assert.ok(Math.abs(phaseABefore - phaseBBefore) < 1e-5);

  // Default focus is Primary A -> beatJump(+8) moves A by +4.0 s, keeps B untouched and phase-locked
  const j1 = engine.beatJump(8);
  assert.equal(j1.ok, true);
  assert.equal(j1.deckId, 'A');
  assert.equal(j1.beats, 8);
  assert.ok(Math.abs(engine.getPosition('A') - (posABefore + 4.0)) < 1e-5);
  assert.equal(engine.decks.B.source, srcBBefore); // B untouched
  assert.notEqual(engine.decks.A.source, srcABefore); // A restarted smoothly with crossfade
  assert.equal(srcABefore.stopped, true);

  // Crossfade verification: new source gain ramps 0 -> 1 over ~15 ms (click-free)
  const newSrcGainA = engine.decks.A.sourceGain;
  assert.ok(newSrcGainA.gain.valueAt(2.37) < 0.05);
  assert.ok(newSrcGainA.gain.valueAt(2.3775) > 0.2 && newSrcGainA.gain.valueAt(2.3775) < 0.8);
  assert.ok(Math.abs(newSrcGainA.gain.valueAt(2.40) - 1) < 1e-5);

  // Exact phase lock preserved immediately AND after advancing time
  assert.ok(Math.abs(engine.getBeatInfo('A').beatPhase - engine.getBeatInfo('B').beatPhase) < 1e-5);
  ctx.advance(1.23);
  assert.ok(Math.abs(engine.getBeatInfo('A').beatPhase - engine.getBeatInfo('B').beatPhase) < 1e-5);

  // Switch focus to Secondary B and jump across +16, +32, -16, -4 beats at synced playbackRate (120/128)
  engine.setFocusedDeck('B');
  const beatDurB = 60 / 128;
  for (const delta of [16, 32, -16, -4, -8]) {
    const beforePosB = engine.getPosition('B');
    const res = engine.beatJump(delta);
    assert.equal(res.ok, true);
    assert.equal(res.deckId, 'B');
    assert.ok(Math.abs(engine.getPosition('B') - (beforePosB + delta * beatDurB)) < 1e-5);
    assert.ok(Math.abs(engine.getPlaybackRate('B') - 120 / 128) < 1e-6);
    assert.ok(
      Math.abs(engine.getBeatInfo('A').beatPhase - engine.getBeatInfo('B').beatPhase) < 1e-5,
      `phase drift after beatJump(${delta}): A=${engine.getBeatInfo('A').beatPhase}, B=${engine.getBeatInfo('B').beatPhase}`
    );
  }
});

test('Quantized seekTo preserves dual-deck beatgrid phase lock and works on queued decks and boundary clamps', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track A', bpm: 120, downbeat: 0.05 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track B', bpm: 128, downbeat: 0.02 });

  // Seeking a stopped/queued deck snaps to its beatgrid and updates cue offset
  const cueSeek = engine.seekTo(5.1, 'B');
  assert.equal(cueSeek.ok, true);
  assert.equal(engine.getDeckState('B').playing, false);
  const cueBeat = engine.getBeatInfo('B');
  assert.ok(Math.min(cueBeat.beatPhase, 1 - cueBeat.beatPhase) < 1e-5);

  // Play A, layer in B, then click-seek A to an arbitrary mid-beat target 14.37 s
  engine.play('A');
  ctx.advance(0.15);
  engine.layerIn();
  ctx.setTime(2.22);

  const seekRes = engine.seekTo(14.37, 'A');
  assert.equal(seekRes.ok, true);
  assert.ok(Math.abs(seekRes.position - 14.37) <= 0.251, `expected quantized seek within half beat of 14.37, got ${seekRes.position}`);
  assert.ok(
    Math.abs(engine.getBeatInfo('A').beatPhase - engine.getBeatInfo('B').beatPhase) < 1e-5,
    'quantized seekTo must preserve exact phase lock relative to Master'
  );

  // Boundary underflow jump (-32 beats from near start) stays in bounds [0, duration) AND preserves exact beat phase
  engine.seekTo(1.2, 'A');
  const phaseBeforeBoundary = engine.getBeatInfo('A').beatPhase;
  const under = engine.beatJump(-32, 'A');
  assert.equal(under.ok, true);
  assert.ok(under.position >= 0 && under.position < 30);
  assert.ok(Math.abs(engine.getBeatInfo('A').beatPhase - phaseBeforeBoundary) < 1e-5);
});

test('Async loadFile onto outgoing air-layer deck keeps Primary uninterrupted, accelerates old fade-out, and preserves solo glide across Beat Jump', async () => {
  const ctx = createFakeAudioContext({
    sampleRate: 48000,
    currentTime: 0,
    decodeAudioData: async () => Demo.synthesizeTrack(ctx, 0, { bars: 4 }).buffer,
  });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 30, 48000), { name: 'Track B', bpm: 128, downbeat: 0 });

  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn();
  ctx.setTime(1.1);
  engine.bassSwap(); // B is Primary (120 BPM locked, rate = 120/128), A is 650 Hz outgoing air layer
  ctx.setTime(2.0);

  const srcB = engine.decks.B.source;
  const bGainEventsBefore = engine.decks.B.gainNode.gain.events.length;

  // Drop Track C file onto outgoing Deck A asynchronously
  const loaded = await engine.loadFile('A', makeFakeFile('track-c.wav', 'audio/wav', 2048), { chunkHops: 400 });
  assert.equal(loaded.stale, false);
  assert.equal(engine.getMixState().stage, 'solo');
  assert.equal(engine.getMixState().primary, 'B');
  assert.equal(engine.getMixState().secondary, 'A');
  assert.equal(srcB.stopped, false);
  assert.equal(engine.decks.B.gainNode.gain.events.length, bGainEventsBefore);
  assert.equal(engine.getDeckState('B').returningToNative, true);

  // Mid-glide Beat Jump on Primary B preserves remaining native-BPM glide cleanly
  ctx.advance(2.5);
  const midRate = engine.getPlaybackRate('B');
  assert.ok(midRate > 120 / 128 && midRate < 1.0);
  const jmp = engine.beatJump(4, 'B');
  assert.equal(jmp.ok, true);
  assert.ok(Math.abs(engine.getPlaybackRate('B') - midRate) < 1e-5);
  ctx.advance(2.6);
  assert.ok(Math.abs(engine.getPlaybackRate('B') - 1.0) < 1e-5);
});

test('Manual Play on secondary deck transitions to layered stage and never deadlocks advanceMixStage', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'Track B', bpm: 126, downbeat: 0 });

  // Start Deck A solo, then manually press Play on Deck B
  engine.play('A');
  ctx.advance(0.25);
  assert.equal(engine.getMixState().stage, 'solo');

  engine.play('B');
  assert.equal(engine.getMixState().stage, 'layered', 'manual Play on secondary while primary plays must enter layered stage');
  assert.equal(engine.getMixState().nextAction, 'bass_swap');

  // Sequential advanceMixStage must proceed straight to Bass Swap (never deadlock with secondary_already_playing!)
  ctx.advance(0.1);
  const swapRes = engine.advanceMixStage();
  assert.equal(swapRes.ok, true);
  assert.equal(swapRes.action, 'bass_swap');
  assert.equal(swapRes.to, 'B');
  assert.equal(engine.getMixState().stage, 'swapped');
  assert.equal(engine.getMixState().primary, 'B');
  assert.equal(engine.getDeckState('A').eqMode, 'air');

  // Following advanceMixStage triggers Clear Old cleanly
  ctx.advance(0.6);
  const clrRes = engine.advanceMixStage();
  assert.equal(clrRes.ok, true);
  assert.equal(clrRes.action, 'clear_old');
});

test('Clear Old quantizes fade-out start to next beat/bar boundary by default and supports immediate option', () => {
  // 1. Default beat-quantized Clear Old triggered mid-beat
  const ctx1 = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const eng1 = Decks.make(ctx1, { quantize: 'beat' });
  eng1.loadBuffer('A', ctx1.createBuffer(2, 48000 * 60, 48000), { name: 'A', bpm: 120, downbeat: 0 });
  eng1.loadBuffer('B', ctx1.createBuffer(2, 48000 * 60, 48000), { name: 'B', bpm: 128, downbeat: 0 });
  eng1.play('A');
  ctx1.advance(0.1);
  eng1.layerIn(); // B starts at t = 0.5 (beat 1)
  ctx1.setTime(1.1);
  eng1.bassSwap(); // swaps at t = 1.5
  ctx1.setTime(2.15); // mid-beat between 2.0 and 2.5

  const qBeat = eng1.clearOld({ bars: 2 });
  assert.equal(qBeat.ok, true);
  assert.ok(Math.abs(qBeat.fadeStartTime - 2.5) < 1e-5, `expected beat-quantized start at 2.5 s, got ${qBeat.fadeStartTime}`);
  assert.ok(Math.abs(qBeat.fadeEndTime - 6.5) < 1e-5, `expected fade end at 6.5 s, got ${qBeat.fadeEndTime}`);
  // Gain holds at unity before quantized beat boundary, ramps smoothly afterwards
  assert.ok(Math.abs(eng1.decks.A.gainNode.gain.valueAt(2.45) - 1) < 1e-4, 'outgoing gain must hold until quantized beat');
  assert.ok(Math.abs(eng1.decks.A.gainNode.gain.valueAt(4.5) - 0.5) < 0.03, 'outgoing gain should hit 0.5 at fade midpoint');

  // 2. Bar-quantized Clear Old triggered mid-bar
  const ctx2 = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const eng2 = Decks.make(ctx2, { quantize: 'beat' });
  eng2.loadBuffer('A', ctx2.createBuffer(2, 48000 * 60, 48000), { name: 'A', bpm: 120, downbeat: 0 });
  eng2.loadBuffer('B', ctx2.createBuffer(2, 48000 * 60, 48000), { name: 'B', bpm: 128, downbeat: 0 });
  eng2.play('A');
  ctx2.advance(0.1);
  eng2.layerIn(); // B starts at 0.5 s (beat 1 of bar 0)
  ctx2.setTime(1.1);
  eng2.bassSwap(); // swaps at 1.5 s
  ctx2.setTime(2.3); // inside bar 1 (2.0..4.0) -> next bar is at 4.0 s

  const qBar = eng2.clearOld({ bars: 2, quantize: 'bar' });
  assert.equal(qBar.ok, true);
  assert.ok(Math.abs(qBar.fadeStartTime - 4.0) < 1e-5, `expected bar-quantized start at 4.0 s, got ${qBar.fadeStartTime}`);

  // 3. Explicit { immediate: true } starts fade immediately at currentTime
  const ctx3 = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const eng3 = Decks.make(ctx3, { quantize: 'beat' });
  eng3.loadBuffer('A', ctx3.createBuffer(2, 48000 * 60, 48000), { name: 'A', bpm: 120, downbeat: 0 });
  eng3.loadBuffer('B', ctx3.createBuffer(2, 48000 * 60, 48000), { name: 'B', bpm: 128, downbeat: 0 });
  eng3.play('A');
  ctx3.advance(0.1);
  eng3.layerIn();
  ctx3.setTime(1.1);
  eng3.bassSwap();
  ctx3.setTime(2.15);

  const imm = eng3.clearOld({ bars: 2, immediate: true });
  assert.equal(imm.ok, true);
  assert.ok(Math.abs(imm.fadeStartTime - 2.15) < 1e-5, `expected immediate fadeStartTime at 2.15 s, got ${imm.fadeStartTime}`);
});

test('barJump jumps backward and forward by 1 bar (±4 beats) while preserving beatgrid phase lock', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx, { quantize: 'beat' });
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 60, 48000), { name: 'B', bpm: 120, downbeat: 0 });

  // Invalid bars rejected cleanly
  const bad = engine.barJump(0);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'invalid_bars');

  // Playing dual-deck: 120 BPM => 0.5 s/beat => 2.0 s/bar
  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn(); // B starts at t = 0.5 s
  ctx.setTime(4.25); // A at 4.25 s (phase 0.5 of beat 8), B at 3.75 s (phase 0.5 of beat 7)

  const fwd = engine.barJump(1); // +1 bar (+4 beats = +2.0 s) on focused Deck A
  assert.equal(fwd.ok, true);
  assert.equal(fwd.bars, 1);
  assert.equal(fwd.beats, 4);
  assert.ok(Math.abs(fwd.position - 6.25) < 1e-5, `expected +1 bar jump to 6.25 s, got ${fwd.position}`);
  assert.ok(
    Math.abs(engine.getBeatInfo('A').beatPhase - engine.getBeatInfo('B').beatPhase) < 1e-4,
    'phase lock between A and B must survive +1 bar jump'
  );

  const back = engine.barJump(-1); // -1 bar (-4 beats = -2.0 s) back to 4.25 s
  assert.equal(back.ok, true);
  assert.equal(back.bars, -1);
  assert.equal(back.beats, -4);
  assert.ok(Math.abs(back.position - 4.25) < 1e-5, `expected -1 bar jump back to 4.25 s, got ${back.position}`);
  assert.ok(
    Math.abs(engine.getBeatInfo('A').beatPhase - engine.getBeatInfo('B').beatPhase) < 1e-4,
    'phase lock between A and B must survive -1 bar jump'
  );

  // Paused deck bar jump works cleanly
  engine.pause('A');
  const pausedBefore = engine.getPosition('A');
  const pFwd = engine.barJump(1, 'A');
  assert.equal(pFwd.ok, true);
  assert.ok(Math.abs(pFwd.position - (pausedBefore + 2.0)) < 1e-5);
});

test('Deck Bar-1 calibration (shiftBar, setDownbeatAt, resyncPhaseToMaster, setGridVerified, applyGridCalibration, quantize bar, metronome)', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  engine.loadBuffer('A', ctx.createBuffer(2, 48000 * 40, 48000), { name: 'Master', bpm: 120, downbeat: 0.0 });
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 40, 48000), { name: 'Track B', bpm: 120, downbeat: 0.0 });

  // shiftBar rotates downbeat by ±1 beat while preserving beatPhase
  const sh1 = engine.shiftBar('B', 1);
  assert.equal(sh1.ok, true);
  assert.ok(Math.abs(sh1.downbeat - 0.5) < 1e-6);
  assert.ok(Math.abs(sh1.beatPhase - 0.0) < 1e-6);

  const shBack = engine.shiftBar('B', -1);
  assert.ok(Math.abs(shBack.downbeat - 0.0) < 1e-6);

  // setDownbeatAt snaps nearest beat to Bar 1
  const sd = engine.setDownbeatAt('B', 1.48); // nearest beat at 1.5 s -> bar beat 3
  assert.equal(sd.ok, true);
  assert.ok(Math.abs(sd.downbeat - 1.5) < 1e-6);

  // setQuantizeMode('bar') quantizes Layer In to next 4-beat bar boundary
  assert.equal(engine.setQuantizeMode('bar'), 'bar');
  assert.equal(engine.getMixState().quantizeMode, 'bar');
  engine.play('A');
  ctx.advance(0.6); // beat 1 of bar 0 -> next bar is at 2.0 s
  const li = engine.layerIn();
  assert.equal(li.ok, true);
  assert.ok(Math.abs(li.when - 2.0) < 1e-5, `expected bar-quantized Layer In at 2.0s, got ${li.when}`);

  // Move to 2.25 s (A is at beatInBar 0, phase 0.5; B is aligned to A's beatInBar 0)
  ctx.setTime(2.25);
  assert.equal(engine.getBeatInfo('A').beatInBar, 0);
  assert.equal(engine.getBeatInfo('B').beatInBar, 0);

  // User realizes B's true Bar 1 is +1 beat later, shifts B's bar, and calls resyncPhaseToMaster
  engine.shiftBar('B', 1);
  assert.equal(engine.getBeatInfo('B').beatInBar, 3, 'shifting B grid makes current pos read as beat 3 until resynced');
  const rs = engine.resyncPhaseToMaster('B');
  assert.equal(rs.ok, true);
  assert.equal(engine.getBeatInfo('B').beatInBar, 0, 'resyncPhaseToMaster realigns B to Master beatInBar 0');
  assert.ok(Math.abs(engine.getBeatInfo('B').beatPhase - engine.getBeatInfo('A').beatPhase) < 1e-4);

  // Local click metronome schedules Bar 1 high ping (1480 Hz) and Beats 2-4 click (880 Hz)
  const oscBefore = ctx.nodes.filter(n => n.kind === 'oscillator').length;
  assert.equal(engine.setMetronome('A', true), true);
  ctx.setTime(3.96);
  engine.pumpMetronome(0.12); // catches beat 8 (Bar 1 at 4.0s)
  ctx.setTime(4.46);
  engine.pumpMetronome(0.12); // catches beat 9 (Beat 2 at 4.5s)
  const newOscs = ctx.nodes.filter(n => n.kind === 'oscillator').slice(oscBefore);
  assert.ok(newOscs.length >= 2, `expected metronome oscillators scheduled, got ${newOscs.length}`);
  const freqs = newOscs.map(o => o.frequency.valueAt(o.starts[0].when));
  assert.ok(freqs.includes(1480), `expected Bar 1 1480 Hz ping in ${JSON.stringify(freqs)}`);
  assert.ok(freqs.includes(880), `expected Beat 2 880 Hz click in ${JSON.stringify(freqs)}`);

  // setGridVerified(true) marks verified, turns off metronome, and returns calibration record
  const rec = engine.setGridVerified('A', true);
  assert.equal(rec.verified, true);
  assert.equal(rec.gridStatus, 'verified');
  assert.equal(engine.getDeckState('A').metronome, false);

  // applyGridCalibration restores saved calibration onto a freshly loaded deck
  engine.loadBuffer('B', ctx.createBuffer(2, 48000 * 20, 48000), { name: 'Reloaded', bpm: 124, downbeat: 0.2 });
  assert.equal(engine.applyGridCalibration('B', { bpm: 125.5, downbeat: 0.72, verified: true }), true);
  const stB = engine.getDeckState('B');
  assert.equal(stB.nativeBpm, 125.5);
  assert.ok(Math.abs(stB.downbeat - 0.72) < 1e-6);
  assert.equal(stB.gridStatus, 'verified');
});
