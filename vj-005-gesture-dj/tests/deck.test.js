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
