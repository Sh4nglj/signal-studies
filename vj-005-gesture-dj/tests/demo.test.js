'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeAudioContext } = require('./helpers/fake-audio-context');
const Demo = require('../demo.js');

function bandRms(samples, sampleRate, cutoffHz, mode) {
  // Simple first-order RC filter for independent spectral-separation verification
  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const alphaLp = dt / (rc + dt);
  const alphaHp = rc / (rc + dt);
  let lp = 0;
  let hp = 0;
  let prev = 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    lp += alphaLp * (x - lp);
    hp = alphaHp * (hp + x - prev);
    prev = x;
    const y = mode === 'low' ? lp : hp;
    sumSq += y * y;
  }
  return Math.sqrt(sumSq / samples.length);
}

test('Demo.TRACKS defines two contrasting-tempo tracks (122 BPM and 128 BPM)', () => {
  assert.equal(Demo.TRACKS.length, 2);
  assert.equal(Demo.TRACKS[0].bpm, 122);
  assert.equal(Demo.TRACKS[1].bpm, 128);
  assert.notEqual(Demo.TRACKS[0].id, Demo.TRACKS[1].id);
  assert.notEqual(Demo.TRACKS[0].name, Demo.TRACKS[1].name);
});

test('Demo.synthesizePair creates deterministic, valid, non-clipping stereo AudioBuffers', () => {
  const ctx1 = createFakeAudioContext({ sampleRate: 48000 });
  const ctx2 = createFakeAudioContext({ sampleRate: 48000 });

  const pair1 = Demo.synthesizePair(ctx1, { bars: 4 });
  const pair2 = Demo.synthesizePair(ctx2, { bars: 4 });

  for (const key of ['A', 'B']) {
    const track = pair1[key];
    const repeat = pair2[key];
    const expectedDur = (4 * 4 * 60) / track.bpm;

    assert.ok(track.buffer, `expected AudioBuffer on Deck ${key}`);
    assert.equal(track.buffer.numberOfChannels, 2);
    assert.equal(track.buffer.sampleRate, 48000);
    assert.ok(Math.abs(track.duration - expectedDur) < 0.002, `expected duration ~${expectedDur}, got ${track.duration}`);
    assert.equal(track.buffer.length, repeat.buffer.length);

    const l1 = track.buffer.getChannelData(0);
    const r1 = track.buffer.getChannelData(1);
    const l2 = repeat.buffer.getChannelData(0);

    let maxAbs = 0;
    let sumSq = 0;
    let diffStereo = 0;
    let identical = true;

    for (let i = 0; i < l1.length; i++) {
      const sl = l1[i];
      const sr = r1[i];
      assert.ok(Number.isFinite(sl) && Number.isFinite(sr), `non-finite sample at ${i}`);
      const a = Math.max(Math.abs(sl), Math.abs(sr));
      if (a > maxAbs) maxAbs = a;
      sumSq += 0.5 * (sl * sl + sr * sr);
      diffStereo += Math.abs(sl - sr);
      if (sl !== l2[i]) identical = false;
    }

    const rms = Math.sqrt(sumSq / l1.length);
    assert.equal(identical, true, `Deck ${key} demo synthesis must be deterministic`);
    assert.ok(maxAbs > 0.2 && maxAbs <= 1.0, `Deck ${key} peak ${maxAbs} should be audible and <= 1.0`);
    assert.ok(rms > 0.05 && rms < 0.7, `Deck ${key} RMS ${rms} should be musical`);
    assert.ok(diffStereo / l1.length > 0.002, `Deck ${key} should have stereo separation`);
  }
});

test('Both procedural demo tracks have strong sub/kick low-end AND distinct upper percussion/harmonic layers', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const { A, B } = Demo.synthesizePair(ctx, { bars: 4 });

  for (const [label, track] of [['A', A], ['B', B]]) {
    const ch0 = track.buffer.getChannelData(0);
    const lowRms = bandRms(ch0, 48000, 160, 'low');
    const highRms = bandRms(ch0, 48000, 650, 'high');

    assert.ok(lowRms > 0.04, `Track ${label} low-end RMS (${lowRms}) must be strong for kick/bass`);
    assert.ok(highRms > 0.025, `Track ${label} upper-layer (>650 Hz) RMS (${highRms}) must be clearly audible for Bass-Swap layering`);
  }
});

test('Demo tracks place strong kick impulses on their declared native beat grids', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const { A, B } = Demo.synthesizePair(ctx, { bars: 2 });

  for (const track of [A, B]) {
    const sr = track.buffer.sampleRate;
    const ch0 = track.buffer.getChannelData(0);
    const beatSamples = Math.round((60 / track.bpm) * sr);
    const win = Math.round(0.03 * sr); // 30 ms window

    let onBeatEnergy = 0;
    let offBeatEnergy = 0;
    const beats = 8;
    for (let b = 0; b < beats; b++) {
      const onStart = b * beatSamples;
      const offStart = Math.round((b + 0.35) * beatSamples);
      for (let i = 0; i < win && onStart + i < ch0.length; i++) {
        onBeatEnergy += ch0[onStart + i] * ch0[onStart + i];
      }
      for (let i = 0; i < win && offStart + i < ch0.length; i++) {
        offBeatEnergy += ch0[offStart + i] * ch0[offStart + i];
      }
    }

    assert.ok(
      onBeatEnergy > offBeatEnergy * 1.4,
      `${track.name}: on-beat energy (${onBeatEnergy.toFixed(2)}) should exceed off-beat energy (${offBeatEnergy.toFixed(2)})`
    );
  }
});
