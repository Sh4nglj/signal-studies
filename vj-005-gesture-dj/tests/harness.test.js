'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeAudioContext } = require('./helpers/fake-audio-context');
const { makeHandFrame } = require('./helpers/synthetic-hand');
const Hands = require('../hands.js');

test('Fake AudioContext records nodes, connections, and evaluable AudioParam automation', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 1.0 });
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'highpass';

  gain.connect(filter);
  filter.connect(ctx.destination);

  gain.gain.setValueAtTime(0, 1.0);
  gain.gain.linearRampToValueAtTime(1, 2.0);
  filter.frequency.setTargetAtTime(260, 1.0, 0.05);

  assert.equal(ctx.nodesByKind('gain').length, 1);
  assert.equal(ctx.nodesByKind('biquadFilter').length, 1);
  assert.ok(gain.connections.includes(filter));
  assert.ok(filter.inputs.includes(gain));
  assert.ok(Math.abs(gain.gain.valueAt(1.5) - 0.5) < 1e-6);
  assert.ok(filter.frequency.valueAt(1.5) < 265);
  assert.ok(ctx.automation.length >= 3);
});

test('Fake AudioContext supports ChannelSplitterNode and ChannelMergerNode', () => {
  const ctx = createFakeAudioContext();
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  const gainL = ctx.createGain();
  const gainR = ctx.createGain();

  assert.equal(splitter.kind, 'channelSplitter');
  assert.equal(splitter.numberOfOutputs, 2);
  assert.equal(merger.kind, 'channelMerger');
  assert.equal(merger.numberOfInputs, 2);

  splitter.connect(gainL, 0, 0);
  splitter.connect(gainR, 1, 0);
  gainL.connect(merger, 0, 0);
  gainR.connect(merger, 0, 1);
  merger.connect(ctx.destination);

  assert.equal(ctx.nodesByKind('channelSplitter').length, 1);
  assert.equal(ctx.nodesByKind('channelMerger').length, 1);
  assert.ok(splitter.connections.includes(gainL));
  assert.ok(merger.inputs.includes(gainR));
});

test('Fake AudioContext supports async decodeAudioData with default and custom decoders', async () => {
  const ctx = createFakeAudioContext({ sampleRate: 44100 });
  const raw = new ArrayBuffer(1024);
  const buf = await ctx.decodeAudioData(raw);

  assert.equal(ctx.decoded.length, 1);
  assert.equal(ctx.decoded[0].byteLength, 1024);
  assert.equal(buf.sampleRate, 44100);
  assert.ok(buf.numberOfChannels >= 2);
  assert.ok(buf.length > 0);
  assert.equal(typeof buf.getChannelData, 'function');

  // Custom decoder injection
  const customCtx = createFakeAudioContext({
    sampleRate: 48000,
    decodeAudioData: async ab => {
      const b = customCtx.createBuffer(2, 48000 * 4, 48000);
      b.getChannelData(0)[0] = ab.byteLength;
      return b;
    },
  });
  const customBuf = await customCtx.decodeAudioData(new ArrayBuffer(512));
  assert.equal(customBuf.duration, 4);
  assert.equal(customBuf.getChannelData(0)[0], 512);
});

test('Fake AudioContext bufferSource fires onended once when stopped or when natural end passes', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const buf = ctx.createBuffer(2, 48000 * 2, 48000); // 2 seconds

  // Case 1: explicit stop at future time fires when clock advances past stop time
  const src1 = ctx.createBufferSource();
  src1.buffer = buf;
  let ended1 = 0;
  src1.onended = () => { ended1++; };
  src1.start(0, 0);
  src1.stop(0.5);
  assert.equal(ended1, 0);
  ctx.advance(0.4);
  assert.equal(ended1, 0);
  ctx.advance(0.2); // t = 0.6 >= 0.5
  assert.equal(ended1, 1);
  ctx.advance(1.0);
  assert.equal(ended1, 1, 'onended must fire at most once');

  // Case 2: non-looping natural buffer end fires when clock passes buffer duration
  const src2 = ctx.createBufferSource();
  src2.buffer = buf;
  src2.loop = false;
  let ended2 = 0;
  src2.onended = () => { ended2++; };
  src2.start(1.6, 0);
  ctx.setTime(3.5);
  assert.equal(ended2, 0);
  ctx.setTime(3.7); // 1.6 + 2.0 = 3.6
  assert.equal(ended2, 1);

  // Case 3: immediate stop at <= currentTime fires synchronously or via triggerEnded
  const src3 = ctx.createBufferSource();
  src3.buffer = buf;
  let ended3 = 0;
  src3.onended = () => { ended3++; };
  src3.start(3.7, 0);
  src3.stop(3.7);
  assert.equal(ended3, 1);
});

test('Synthetic hand fixtures integrate with Hands.make() for Left/Right side and pinch vs fist separation', () => {
  const hands = Hands.make();
  let t = 0;

  // Establish Left hand (open palm) on left and Right hand (pinching, open fingers) on right
  for (let i = 0; i < 8; i++) {
    t += 20;
    hands.test([
      makeHandFrame({ x: 0.25, y: 0.4, side: 'Left', open: 1, gap: 0.85, palm: 1 }),
      makeHandFrame({ x: 0.75, y: 0.6, side: 'Right', open: 1, gap: 0.05, palm: 1 }),
    ], t);
    hands.step(0.02);
  }

  const left = hands.list.find(h => h.side === 'Left');
  const right = hands.list.find(h => h.side === 'Right');
  assert.ok(left && right, 'both Left and Right hands should be tracked');
  assert.equal(left.shut, false);
  assert.equal(right.shut, false, 'thumb-index pinch with open fingers must not trigger fist');
  assert.equal(right.wide, true);
  assert.ok(right.gap < 0.25, `expected small pinch gap, got ${right.gap}`);

  // Close Left hand into a fist while Right stays open
  for (let i = 0; i < 8; i++) {
    t += 20;
    hands.test([
      makeHandFrame({ x: 0.25, y: 0.4, side: 'Left', open: 0, gap: 0.8, palm: 1 }),
      makeHandFrame({ x: 0.75, y: 0.6, side: 'Right', open: 1, gap: 0.85, palm: 1 }),
    ], t);
    hands.step(0.02);
  }

  const leftFist = hands.list.find(h => h.side === 'Left');
  const rightOpen = hands.list.find(h => h.side === 'Right');
  assert.equal(leftFist.shut, true, 'closed Left hand should register shut');
  assert.equal(rightOpen.shut, false);
});
