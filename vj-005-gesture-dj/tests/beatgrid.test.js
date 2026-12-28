'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeAudioContext } = require('./helpers/fake-audio-context');
const Demo = require('../demo.js');
const Beatgrid = require('../beatgrid.js');

function makeClickTrack(ctx, { bpm, durationSec = 10, phaseOffsetSec = 0, sampleRate = 48000, accentBar = false }) {
  const length = Math.round(durationSec * sampleRate);
  const buf = ctx.createBuffer(2, length, sampleRate);
  const l = buf.getChannelData(0);
  const r = buf.getChannelData(1);
  const beatSec = 60 / bpm;
  const clickLen = Math.round(0.025 * sampleRate);

  let beatIdx = 0;
  for (let t = phaseOffsetSec; t < durationSec; t += beatSec, beatIdx++) {
    const start = Math.round(t * sampleRate);
    const amp = accentBar && beatIdx % 4 === 0 ? 0.95 : 0.65;
    for (let i = 0; i < clickLen && start + i < length; i++) {
      const dt = i / sampleRate;
      const env = Math.exp(-dt * 120);
      // Mix low thump + crisp click transient
      const s = (Math.sin(2 * Math.PI * 80 * dt) * 0.7 + Math.sin(2 * Math.PI * 1200 * dt) * 0.3) * env * amp;
      l[start + i] += s;
      r[start + i] += s;
    }
  }
  return buf;
}

function circularPhaseErrorSec(detected, expected, period) {
  const diff = (((detected - expected) % period) + period) % period;
  return Math.min(diff, period - diff);
}

test('Beatgrid.resolveSyncRate folds 0.5x/2x octaves and clamps stretch within ±20%', () => {
  // Normal sync within ±20%: 128 BPM synced to 122 BPM
  const normal = Beatgrid.resolveSyncRate(128, 122);
  assert.equal(normal.octave, 1);
  assert.ok(Math.abs(normal.rate - 122 / 128) < 1e-6);
  assert.ok(Math.abs(normal.effectiveBpm - 122) < 1e-6);
  assert.equal(normal.clamped, false);
  assert.equal(normal.withinBand, true);

  // Half-time incoming (85 BPM) vs double-time Master (170 BPM) -> folds 2x cleanly to rate 1.0
  const foldUp = Beatgrid.resolveSyncRate(85, 170);
  assert.equal(foldUp.octave, 2);
  assert.ok(Math.abs(foldUp.rate - 1.0) < 1e-6);
  assert.ok(Math.abs(foldUp.effectiveBpm - 170) < 1e-6);
  assert.equal(foldUp.clamped, false);
  assert.equal(foldUp.withinBand, true);

  // Double-time incoming (170 BPM) vs half-time Master (85 BPM) -> folds 0.5x cleanly to rate 1.0
  const foldDown = Beatgrid.resolveSyncRate(170, 85);
  assert.equal(foldDown.octave, 0.5);
  assert.ok(Math.abs(foldDown.rate - 1.0) < 1e-6);
  assert.ok(Math.abs(foldDown.effectiveBpm - 85) < 1e-6);
  assert.equal(foldDown.clamped, false);
  assert.equal(foldDown.withinBand, true);

  // Near-octave fold: 85 BPM synced to 160 BPM -> 2x = 170, rate = 160/170 ≈ 0.9412
  const nearOctave = Beatgrid.resolveSyncRate(85, 160);
  assert.equal(nearOctave.octave, 2);
  assert.ok(Math.abs(nearOctave.rate - 160 / 170) < 1e-6);
  assert.equal(nearOctave.clamped, false);
  assert.equal(nearOctave.withinBand, true);

  // Extreme mismatch upward: 100 BPM vs 140 BPM -> clamps to +20% (1.2)
  const clampHigh = Beatgrid.resolveSyncRate(100, 140);
  assert.equal(clampHigh.octave, 1);
  assert.equal(clampHigh.rate, 1.2);
  assert.equal(clampHigh.clamped, true);
  assert.equal(clampHigh.withinBand, false);

  // Extreme mismatch downward: 140 BPM vs 100 BPM -> clamps to -20% (0.8)
  const clampLow = Beatgrid.resolveSyncRate(140, 100);
  assert.equal(clampLow.octave, 1);
  assert.equal(clampLow.rate, 0.8);
  assert.equal(clampLow.clamped, true);
  assert.equal(clampLow.withinBand, false);

  // Invalid / missing BPM falls back cleanly to unity rate
  const fallback = Beatgrid.resolveSyncRate(null, 122);
  assert.equal(fallback.rate, 1.0);
  assert.equal(fallback.octave, 1);
  assert.equal(fallback.clamped, false);
});

test('Beatgrid.analyzeBuffer detects BPM and downbeat phase on synthetic click tracks across tempos and phase offsets', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const cases = [
    { bpm: 85, phaseOffsetSec: 0.0, durationSec: 12 },
    { bpm: 120, phaseOffsetSec: 0.15, durationSec: 10 },
    { bpm: 128, phaseOffsetSec: 0.27, durationSec: 10 },
    { bpm: 170, phaseOffsetSec: 0.08, durationSec: 10 },
  ];

  for (const c of cases) {
    const buf = makeClickTrack(ctx, c);
    const res = Beatgrid.analyzeBuffer(buf);

    assert.ok(
      Math.abs(res.bpm - c.bpm) <= 0.6,
      `expected ~${c.bpm} BPM, got ${res.bpm} BPM`
    );
    assert.ok(res.confidence > 0.25, `expected positive confidence for ${c.bpm} BPM click, got ${res.confidence}`);
    assert.ok(res.onsetEnvelope && res.onsetEnvelope.data instanceof Float32Array && res.onsetEnvelope.data.length > 10);

    const period = 60 / c.bpm;
    const phaseErr = circularPhaseErrorSec(res.beatPhase, c.phaseOffsetSec, period);
    assert.ok(
      phaseErr <= 0.02,
      `${c.bpm} BPM (offset ${c.phaseOffsetSec}s): expected beatPhase within 20ms, got ${res.beatPhase.toFixed(4)}s (err=${(phaseErr * 1000).toFixed(1)}ms)`
    );
  }
});

test('Beatgrid.analyzeBuffer identifies bar downbeat when beat 1 is accented and handles silent buffers gracefully', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const accented = makeClickTrack(ctx, { bpm: 124, durationSec: 12, phaseOffsetSec: 0.12, accentBar: true });
  const res = Beatgrid.analyzeBuffer(accented);

  assert.ok(Math.abs(res.bpm - 124) <= 0.6, `expected ~124 BPM, got ${res.bpm}`);
  const barDur = (60 / 124) * 4;
  const barErr = circularPhaseErrorSec(res.downbeat, 0.12, barDur);
  assert.ok(
    barErr <= 0.025,
    `expected bar downbeat near 0.12s, got ${res.downbeat.toFixed(4)}s (err=${(barErr * 1000).toFixed(1)}ms)`
  );

  // Silent / drumless buffer fallback
  const silent = ctx.createBuffer(2, 48000 * 4, 48000);
  const silentRes = Beatgrid.analyzeBuffer(silent);
  assert.equal(silentRes.bpm, Beatgrid.DEFAULT_BPM);
  assert.equal(silentRes.confidence, 0);
  assert.equal(silentRes.downbeat, 0);
});

test('Beatgrid.analyzeBuffer builds a multi-resolution waveform peak pyramid and normalized overview', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const length = 48000 * 2; // 2 seconds
  const buf = ctx.createBuffer(2, length, 48000);
  const l = buf.getChannelData(0);
  const r = buf.getChannelData(1);

  // First half quiet (amp 0.2), second half loud (amp 0.8)
  for (let i = 0; i < length; i++) {
    const amp = i < length / 2 ? 0.2 : 0.8;
    const s = Math.sin((2 * Math.PI * 110 * i) / 48000) * amp;
    l[i] = s;
    r[i] = s;
  }

  const res = Beatgrid.analyzeBuffer(buf);
  assert.ok(res.peaks, 'expected peaks pyramid on analysis result');
  assert.equal(res.peaks.sampleRate, 48000);
  assert.equal(res.peaks.length, length);
  assert.equal(res.peaks.levels.length, Beatgrid.PYRAMID_LEVEL_SIZES.length);

  // Verify each pyramid level has expected samplesPerBin, count, and min/max/rms envelopes
  for (let li = 0; li < res.peaks.levels.length; li++) {
    const lvl = res.peaks.levels[li];
    const spb = Beatgrid.PYRAMID_LEVEL_SIZES[li];
    assert.equal(lvl.samplesPerBin, spb);
    assert.equal(lvl.count, Math.ceil(length / spb));
    assert.equal(lvl.min.length, lvl.count);
    assert.equal(lvl.max.length, lvl.count);
    assert.equal(lvl.rms.length, lvl.count);

    // Early bin (quiet half) vs late bin (loud half)
    const earlyIdx = Math.floor(lvl.count * 0.25);
    const lateIdx = Math.floor(lvl.count * 0.75);
    assert.ok(lvl.max[earlyIdx] > 0.15 && lvl.max[earlyIdx] < 0.25);
    assert.ok(lvl.min[earlyIdx] < -0.15 && lvl.min[earlyIdx] > -0.25);
    assert.ok(lvl.max[lateIdx] > 0.75 && lvl.max[lateIdx] <= 0.85);
    assert.ok(lvl.rms[lateIdx] > lvl.rms[earlyIdx] * 3);
  }

  // Overview strip normalized to [0..1] with loud second half higher than quiet first half
  assert.ok(res.peaks.overview instanceof Float32Array);
  assert.equal(res.peaks.overview.length, Beatgrid.OVERVIEW_BINS);
  const earlyOv = res.peaks.overview[Math.floor(Beatgrid.OVERVIEW_BINS * 0.25)];
  const lateOv = res.peaks.overview[Math.floor(Beatgrid.OVERVIEW_BINS * 0.75)];
  assert.ok(earlyOv > 0.15 && earlyOv < 0.35);
  assert.ok(lateOv > 0.9 && lateOv <= 1.0001);

  // selectPyramidLevel picks finest appropriate resolution for samplesPerPixel
  assert.equal(Beatgrid.selectPyramidLevel(res.peaks, 128).samplesPerBin, 256);
  assert.equal(Beatgrid.selectPyramidLevel(res.peaks, 1500).samplesPerBin, 1024);
  assert.equal(Beatgrid.selectPyramidLevel(res.peaks, 8000).samplesPerBin, 4096);
});

test('Beatgrid.analyzeBufferAsync chunks work asynchronously and detects both procedural Demo tracks accurately', async () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const pair = Demo.synthesizePair(ctx, { bars: 8 });

  for (const [label, track] of [['A', pair.A], ['B', pair.B]]) {
    let yields = 0;
    const progressMarks = [];
    const asyncRes = await Beatgrid.analyzeBufferAsync(track.buffer, {
      chunkHops: 400,
      yieldFn: async () => { yields++; },
      onProgress: p => progressMarks.push(p),
    });
    const syncRes = Beatgrid.analyzeBuffer(track.buffer);

    assert.ok(yields >= 2, `Deck ${label}: expected chunked async yields >= 2, got ${yields}`);
    assert.ok(progressMarks.length >= 2 && progressMarks[progressMarks.length - 1] === 1);
    assert.equal(asyncRes.bpm, syncRes.bpm, `Deck ${label}: async and sync BPM must match identically`);
    assert.equal(asyncRes.downbeat, syncRes.downbeat, `Deck ${label}: async and sync downbeat must match identically`);

    // Must accurately detect the procedural demo's native tempo (122 BPM / 128 BPM) and downbeat near 0
    assert.ok(
      Math.abs(asyncRes.bpm - track.bpm) <= 0.6,
      `Demo ${label} (${track.name}): expected ~${track.bpm} BPM, got ${asyncRes.bpm} BPM`
    );
    const beatErr = circularPhaseErrorSec(asyncRes.beatPhase, 0, 60 / track.bpm);
    assert.ok(
      beatErr <= 0.02,
      `Demo ${label}: expected beatPhase near 0s, got ${asyncRes.beatPhase.toFixed(4)}s (err=${(beatErr * 1000).toFixed(1)}ms)`
    );
    assert.ok(asyncRes.peaks && asyncRes.peaks.levels.length === 3 && asyncRes.peaks.overview.length === Beatgrid.OVERVIEW_BINS);
  }
});

test('Beatgrid.analyzeBufferAsync supports cancellation via isCancelled callback', async () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const buf = makeClickTrack(ctx, { bpm: 120, durationSec: 8 });
  let steps = 0;
  const cancelledRes = await Beatgrid.analyzeBufferAsync(buf, {
    chunkHops: 200,
    yieldFn: async () => { steps++; },
    isCancelled: () => steps >= 1,
  });
  assert.equal(cancelledRes, null);
});

test('Beatgrid.tapTempoFromTimes computes BPM from tap sequences and resets across stale gaps', () => {
  // Single tap -> null
  assert.equal(Beatgrid.tapTempoFromTimes([1.0]), null);

  // Steady 120 BPM taps (0.5 s apart)
  const bpm120 = Beatgrid.tapTempoFromTimes([1.0, 1.5, 2.0, 2.5]);
  assert.ok(Math.abs(bpm120 - 120) < 1e-6);

  // Stale gap (> 2.5 s) ignores earlier taps and computes from recent cluster (150 BPM -> 0.4 s apart)
  const bpm150 = Beatgrid.tapTempoFromTimes([0.0, 0.5, 5.0, 5.4, 5.8]);
  assert.ok(Math.abs(bpm150 - 150) < 1e-6);

  // Clamps absurdly fast/slow intervals safely
  const clampedHigh = Beatgrid.tapTempoFromTimes([1.0, 1.05, 1.1]);
  assert.ok(clampedHigh <= 240);
});

test('Beatgrid.beatInfoAt reports exact beat index, bar position, phase, and next beat/bar times', () => {
  const grid = { bpm: 120, downbeat: 0.1 }; // beatDuration = 0.5 s, barDuration = 2.0 s
  const info = Beatgrid.beatInfoAt(grid, 1.35);

  // (1.35 - 0.1) / 0.5 = 2.5 -> beatIndex 2, beatPhase 0.5, barIndex 0, beatInBar 2
  assert.equal(info.beatIndex, 2);
  assert.ok(Math.abs(info.beatPhase - 0.5) < 1e-6);
  assert.equal(info.barIndex, 0);
  assert.equal(info.beatInBar, 2);
  assert.ok(Math.abs(info.nextBeatTrackTime - 1.6) < 1e-6); // 0.1 + 3 * 0.5
  assert.ok(Math.abs(info.nextBarTrackTime - 2.1) < 1e-6);  // 0.1 + 4 * 0.5

  // Position before downbeat wraps beatPhase cleanly into [0, 1)
  const pre = Beatgrid.beatInfoAt(grid, 0.05);
  assert.equal(pre.beatIndex, -1);
  assert.ok(Math.abs(pre.beatPhase - 0.9) < 1e-6);
  assert.ok(Math.abs(pre.nextBeatTrackTime - 0.1) < 1e-6);
  assert.ok(Math.abs(pre.nextBarTrackTime - 0.1) < 1e-6);
});

test('Beatgrid.normalizePhasePreservingPos and quantizeSeekPosition keep preview and commit seek math identical', () => {
  // Exact-beat looping track wraps modulo duration preserving phase
  const loopDeck = { duration: 16.0, loop: true, bpm: 120, downbeat: 0.1, playing: true, offset: 2.35 };
  assert.ok(Math.abs(Beatgrid.normalizePhasePreservingPos(loopDeck, -1.65, 0.5) - 14.35) < 1e-6);
  assert.ok(Math.abs(Beatgrid.normalizePhasePreservingPos(loopDeck, 17.35, 0.5) - 1.35) < 1e-6);

  // Non-integer-beat track shifts by integer beats to preserve exact phase inside [0, duration)
  const oddDeck = { duration: 15.3, loop: true, bpm: 120, downbeat: 0.1, playing: false, offset: 0 };
  const wrappedNeg = Beatgrid.normalizePhasePreservingPos(oddDeck, -0.75, 0.5);
  assert.ok(Math.abs(wrappedNeg - 0.25) < 1e-6);

  // Quantized seek while playing snaps in integer beats relative to currentPosition
  const qPlay = Beatgrid.quantizeSeekPosition(7.12, loopDeck, { currentPosition: 2.35 });
  assert.ok(Math.abs((qPlay - 2.35) % 0.5) < 1e-6 || Math.abs(((qPlay - 2.35) % 0.5) - 0.5) < 1e-6);

  // Quantized seek while queued snaps to beatgrid downbeat
  const qCue = Beatgrid.quantizeSeekPosition(5.22, oddDeck);
  assert.ok(Math.abs(qCue - 5.1) < 1e-6);
});

function makeFourOnFloorGroove(ctx, { bpm = 126, bars = 12, phaseOffsetSec = 0.22, sampleRate = 48000 }) {
  const beatSec = 60 / bpm;
  const durationSec = phaseOffsetSec + bars * 4 * beatSec + 0.5;
  const length = Math.round(durationSec * sampleRate);
  const buf = ctx.createBuffer(2, length, sampleRate);
  const l = buf.getChannelData(0);
  const r = buf.getChannelData(1);

  // Chord roots change strictly on Beat 1 of each bar (A2 -> F2 -> C3 -> G2),
  // equal kicks on beats 1,2,3,4, and LOUD broadband snare/clap on beats 2 & 4
  const chordFreqs = [
    [220, 440, 659],
    [174.6, 349.2, 523.3],
    [261.6, 523.3, 784],
    [196, 392, 587.3],
  ];

  // Deterministic pseudo-noise generator for snares
  let seed = 1337;
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  }

  for (let b = 0; b < bars * 4; b++) {
    const m = b % 4;
    const barIdx = Math.floor(b / 4);
    const t0 = phaseOffsetSec + b * beatSec;
    const start = Math.round(t0 * sampleRate);
    const beatLen = Math.round(beatSec * sampleRate);
    const chord = chordFreqs[barIdx % chordFreqs.length];

    for (let i = 0; i < beatLen && start + i < length; i++) {
      const dt = i / sampleRate;
      // Equal 4-on-the-floor kick on every beat (1, 2, 3, 4)
      const kickEnv = Math.exp(-dt * 42);
      const kick = Math.sin(2 * Math.PI * (52 + 85 * Math.exp(-dt * 35)) * dt) * kickEnv * 0.55;

      // Loud snare/clap on beats 2 and 4 (m = 1, 3) — previously tricked scalar onset scorer!
      let snare = 0;
      if ((m === 1 || m === 3) && dt < 0.09) {
        const snEnv = Math.exp(-dt * 45);
        snare = (Math.sin(2 * Math.PI * 1100 * dt) * 0.35 + Math.sin(2 * Math.PI * 2100 * dt) * 0.35 + rand() * 0.3) * snEnv * 0.65;
      }

      // Sustained chord pad shifting strictly on Beat 1
      const padEnv = 0.20 * (1 - 0.15 * (dt / beatSec));
      const pad = (
        Math.sin(2 * Math.PI * chord[0] * dt) * 0.45 +
        Math.sin(2 * Math.PI * chord[1] * dt) * 0.35 +
        Math.sin(2 * Math.PI * chord[2] * dt) * 0.20
      ) * padEnv;

      const s = Math.max(-0.98, Math.min(0.98, kick + snare + pad));
      l[start + i] += s;
      r[start + i] += s;
    }
  }
  return buf;
}

test('Beatgrid multi-band + harmonic novelty identifies Bar 1 on 4-on-the-floor groove with loud 2/4 snares', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const phase = 0.22;
  const bpm = 126;
  const groove = makeFourOnFloorGroove(ctx, { bpm, bars: 12, phaseOffsetSec: phase });
  const res = Beatgrid.analyzeBuffer(groove);

  assert.ok(Math.abs(res.bpm - bpm) <= 0.2, `expected ~${bpm} BPM, got ${res.bpm}`);
  const barDur = (60 / bpm) * 4;
  const barErr = circularPhaseErrorSec(res.downbeat, phase, barDur);
  assert.ok(
    barErr <= 0.03,
    `expected Bar 1 near ${phase}s (not flipped to 2/4 snare), got ${res.downbeat.toFixed(4)}s (err=${(barErr * 1000).toFixed(1)}ms, barScores=${JSON.stringify(res.barScores)})`
  );
  assert.ok(res.downbeatConfidence >= 0.45, `expected strong downbeatConfidence, got ${res.downbeatConfidence}`);
  assert.equal(res.tempoDrift, false);
  assert.equal(res.barScores.length, 4);
  assert.ok(res.fingerprint.startsWith('v1:'));
});

test('Beatgrid phase-slope refinement achieves sub-0.05 BPM accuracy on long fractional-tempo tracks and flags uniform clicks as check_bar', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const fracBpm = 123.45;
  const longClicks = makeClickTrack(ctx, { bpm: fracBpm, durationSec: 56, phaseOffsetSec: 0.13, accentBar: false });
  const res = Beatgrid.analyzeBuffer(longClicks);

  assert.ok(
    Math.abs(res.bpm - fracBpm) <= 0.06,
    `expected refined BPM within ±0.06 of ${fracBpm}, got ${res.bpm}`
  );
  assert.equal(res.tempoDrift, false);
  // Uniform unaccented click has no bar-1 distinction -> low downbeatConfidence & check_bar status
  assert.ok(res.downbeatConfidence < Beatgrid.DOWNBEAT_CHECK_THRESHOLD, `expected low downbeatConfidence on uniform clicks, got ${res.downbeatConfidence}`);
  assert.equal(res.gridStatus, 'check_bar');
});

test('Beatgrid shiftDownbeatBeats, setDownbeatAt, computeAudioFingerprint, and fitConstantGridToActivations work deterministically', () => {
  const grid = { bpm: 120, beatPhase: 0.1, downbeat: 0.1 }; // beatDur = 0.5, barDur = 2.0
  const s1 = Beatgrid.shiftDownbeatBeats(grid, 1);
  assert.ok(Math.abs(s1.downbeat - 0.6) < 1e-6);
  assert.ok(Math.abs(s1.beatPhase - 0.1) < 1e-6);

  const sBack = Beatgrid.shiftDownbeatBeats({ bpm: 120, beatPhase: 0.1, downbeat: 0.1 }, -1);
  assert.ok(Math.abs(sBack.downbeat - 1.6) < 1e-6);
  assert.ok(Math.abs(sBack.beatPhase - 0.1) < 1e-6);

  // Set Bar 1 near beat 6 (3.1s -> 3.1 % 2.0 = 1.1s)
  const anchored = Beatgrid.setDownbeatAt(grid, 3.14);
  assert.ok(Math.abs(anchored.snappedSec - 3.1) < 1e-6);
  assert.ok(Math.abs(anchored.downbeat - 1.1) < 1e-6);

  // Deterministic content fingerprint
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const a1 = makeClickTrack(ctx, { bpm: 120, durationSec: 6, phaseOffsetSec: 0.1 });
  const a2 = makeClickTrack(ctx, { bpm: 120, durationSec: 6, phaseOffsetSec: 0.1 });
  const b1 = makeClickTrack(ctx, { bpm: 128, durationSec: 6, phaseOffsetSec: 0.1 });
  const fpA1 = Beatgrid.computeAudioFingerprint(a1);
  const fpA2 = Beatgrid.computeAudioFingerprint(a2);
  const fpB1 = Beatgrid.computeAudioFingerprint(b1);
  assert.equal(fpA1, fpA2);
  assert.notEqual(fpA1, fpB1);

  // Neural activation constant-grid fitter (50 fps Beat This! shape, 125 BPM = 0.48 s/beat, Bar 1 at beat offset 2 -> 0.12 + 2*0.48 = 1.08 s)
  const fps = 50;
  const dur = 24;
  const nFrames = dur * fps;
  const beatProbs = new Float32Array(nFrames);
  const dbProbs = new Float32Array(nFrames);
  const beatDur = 60 / 125;
  for (let k = 0; 0.12 + k * beatDur < dur - 0.1; k++) {
    const t = 0.12 + k * beatDur;
    const f = Math.round(t * fps);
    for (let d = -2; d <= 2; d++) {
      if (f + d >= 0 && f + d < nFrames) {
        const g = Math.exp(-0.5 * (d / 0.9) * (d / 0.9));
        beatProbs[f + d] = Math.max(beatProbs[f + d], 0.92 * g);
        if (k % 4 === 2) {
          dbProbs[f + d] = Math.max(dbProbs[f + d], 0.90 * g);
        }
      }
    }
  }
  const fitted = Beatgrid.fitConstantGridToActivations(beatProbs, dbProbs, fps);
  assert.ok(Math.abs(fitted.bpm - 125) <= 0.15, `expected ~125 BPM, got ${fitted.bpm}`);
  const barDur = beatDur * 4;
  const expectedDb = (0.12 + 2 * beatDur) % barDur;
  assert.ok(
    circularPhaseErrorSec(fitted.downbeat, expectedDb, barDur) <= 0.03,
    `expected neural downbeat near ${expectedDb.toFixed(3)}s, got ${fitted.downbeat.toFixed(3)}s`
  );
  assert.ok(fitted.downbeatConfidence >= 0.75);
  assert.equal(fitted.gridStatus, 'ok');
});
