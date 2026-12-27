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
