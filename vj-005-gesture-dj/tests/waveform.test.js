'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Waveform = require(path.resolve(__dirname, '../waveform.js'));
const Beatgrid = require(path.resolve(__dirname, '../beatgrid.js'));
const Decks = require(path.resolve(__dirname, '../deck.js'));
const { createFakeAudioContext } = require(path.resolve(__dirname, './helpers/fake-audio-context.js'));

function assertClose(actual, expected, tol, msg) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    (msg ? msg + ': ' : '') + `expected ${actual} to be within ${tol} of ${expected}`
  );
}

test('Center-playhead scroll math anchors position at width/2 and scales timeline by playbackRate', () => {
  const baseView = { positionSec: 12.0, playbackRate: 1.0, width: 800, windowSec: 8 };
  assertClose(Waveform.trackTimeToScrollX(12.0, baseView), 400, 1e-9, 'playhead at center');
  assertClose(Waveform.trackTimeToScrollX(14.0, baseView), 600, 1e-9, '+2s at 100 px/s');
  assertClose(Waveform.trackTimeToScrollX(8.0, baseView), 0, 1e-9, 'left viewport edge');
  assertClose(Waveform.trackTimeToScrollX(16.0, baseView), 800, 1e-9, 'right viewport edge');

  const fastView = { positionSec: 20.0, playbackRate: 1.25, width: 800, windowSec: 8 };
  assertClose(Waveform.trackTimeToScrollX(20.0, fastView), 400, 1e-9, 'fast deck playhead at center');
  assertClose(Waveform.trackTimeToScrollX(22.5, fastView), 600, 1e-9, '+2.5 track-sec at 1.25x == +2 wall-sec');
  assertClose(Waveform.trackTimeToScrollX(15.0, fastView), 0, 1e-9, 'fast deck left edge is pos - 5.0s');
  assertClose(Waveform.trackTimeToScrollX(25.0, fastView), 800, 1e-9, 'fast deck right edge is pos + 5.0s');

  const range = Waveform.getVisibleTimeRange(fastView);
  assertClose(range.centerX, 400, 1e-9);
  assertClose(range.startSec, 15.0, 1e-9);
  assertClose(range.endSec, 25.0, 1e-9);
  assertClose(range.pxPerWallSec, 100, 1e-9);
  assertClose(range.pxPerTrackSec, 80, 1e-9);

  // Exact round-trip inverse
  for (const x of [0, 125, 400, 675, 800]) {
    const t = Waveform.scrollXToTrackTime(x, fastView);
    assertClose(Waveform.trackTimeToScrollX(t, fastView), x, 1e-9, `round-trip x=${x}`);
  }

  // Optional duration clamping
  const clampedView = { positionSec: 1.0, playbackRate: 1.0, width: 800, windowSec: 8, duration: 30, clamp: true };
  assert.equal(Waveform.scrollXToTrackTime(0, clampedView), 0);
  const clampedEndView = { positionSec: 29.0, playbackRate: 1.0, width: 800, windowSec: 8, duration: 30, clamp: true };
  assert.equal(Waveform.scrollXToTrackTime(800, clampedEndView), 30);
});

test('Rate-scaled beat and bar markers align vertically between 122 BPM and 128 BPM synced decks', () => {
  const bpmA = 122;
  const bpmB = 128;
  const sync = Beatgrid.resolveSyncRate(bpmB, bpmA);
  const beatDurA = 60 / bpmA;
  const beatDurB = 60 / bpmB;

  const downbeatA = 0.12;
  const downbeatB = 0.25;
  const phase = 0.37;

  // Both decks at beat-in-bar 0 + phase 0.37 (bar 2 vs bar 3)
  const deckA = {
    bpm: bpmA,
    downbeat: downbeatA,
    duration: 60,
    offset: downbeatA + (8 + phase) * beatDurA,
    playbackRate: 1.0,
  };
  const deckB = {
    bpm: bpmB,
    downbeat: downbeatB,
    duration: 60,
    offset: downbeatB + (12 + phase) * beatDurB,
    playbackRate: sync.rate,
  };

  const markersA = Waveform.getVisibleBeatMarkers(deckA, { width: 1000, windowSec: 8 });
  const markersB = Waveform.getVisibleBeatMarkers(deckB, { width: 1000, windowSec: 8 });

  assert.ok(markersA.length >= 15, `expected >= 15 visible beats on A, got ${markersA.length}`);
  assert.equal(markersA.length, markersB.length, 'synced decks should show same beat count in shared viewport');

  for (let i = 0; i < markersA.length; i++) {
    assertClose(markersA[i].x, markersB[i].x, 1e-6, `beat marker ${i} X alignment`);
    assert.equal(markersA[i].isBar, markersB[i].isBar, `bar marker ${i} alignment`);
    assert.equal(markersA[i].beatInBar, markersB[i].beatInBar, `beatInBar ${i} alignment`);
  }

  // Verify live synced Decks engine produces vertically aligned markers across Layer In
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const eng = Decks.make(ctx, { beatgrid: Beatgrid });
  const bufA = ctx.createBuffer(1, 48000 * 30, 48000);
  const bufB = ctx.createBuffer(1, 48000 * 30, 48000);
  eng.loadBuffer('A', bufA, { name: 'Track A', bpm: 122, downbeat: 0.05 });
  eng.loadBuffer('B', bufB, { name: 'Track B', bpm: 128, downbeat: 0.11 });

  eng.play('A');
  ctx.advance(4.2);
  const res = eng.layerIn();
  assert.equal(res.ok, true);
  ctx.advance(3.65);

  const stA = eng.getDeckState('A');
  const stB = eng.getDeckState('B');
  const liveA = Waveform.getVisibleBeatMarkers(stA, { width: 960, windowSec: 8 });
  const liveB = Waveform.getVisibleBeatMarkers(stB, { width: 960, windowSec: 8 });

  // Every visible beat of Deck B (inside [0, duration]) must align vertically with a beat of Deck A
  assert.ok(liveB.length >= 8);
  for (const mb of liveB) {
    const nearestA = liveA.reduce((best, ma) =>
      Math.abs(ma.x - mb.x) < Math.abs(best.x - mb.x) ? ma : best
    );
    assertClose(nearestA.x, mb.x, 1e-3, `live beat marker at x=${mb.x.toFixed(2)}`);
    assert.equal(nearestA.isBar, mb.isBar, `live bar flag at x=${mb.x.toFixed(2)}`);
  }
});

test('computeJumpPreview calculates rate-scaled scroll X, offscreen clamping, phase-safe bounds, and overview X', () => {
  const deck120 = {
    bpm: 120,
    downbeat: 0.15,
    duration: 60,
    loop: false,
    offset: 10.15,
    playbackRate: 1.0,
  };
  const view = { width: 800, overviewWidth: 800, windowSec: 8 };

  assert.equal(Waveform.computeJumpPreview(deck120, 0, view), null);
  assert.equal(Waveform.computeJumpPreview(deck120, null, view), null);

  const pPlus4 = Waveform.computeJumpPreview(deck120, 4, view);
  assert.ok(pPlus4);
  assertClose(pPlus4.targetSec, 12.15, 1e-9);
  assertClose(pPlus4.scrollX, 600, 1e-9);
  assert.equal(pPlus4.inScrollViewport, true);
  assertClose(pPlus4.clampedScrollX, 600, 1e-9);
  assertClose(pPlus4.overviewX, (12.15 / 60) * 800, 1e-6);
  assert.equal(pPlus4.deltaBeats, 4);

  const pMinus8 = Waveform.computeJumpPreview(deck120, -8, view);
  assertClose(pMinus8.targetSec, 6.15, 1e-9);
  assertClose(pMinus8.scrollX, 0, 1e-9);
  assert.equal(pMinus8.inScrollViewport, true);

  // Large jump beyond viewport clamps scroll marker to edge while keeping exact overviewX
  const sync = Beatgrid.resolveSyncRate(128, 122);
  const deck128 = {
    bpm: 128,
    downbeat: 0,
    duration: 60,
    loop: false,
    offset: 10.0,
    playbackRate: sync.rate,
  };
  const pPlus16 = Waveform.computeJumpPreview(deck128, 16, view);
  const expectedTarget128 = 10.0 + 16 * (60 / 128);
  const expectedScrollX128 = 400 + (16 * (60 / 122)) * 100;
  assertClose(pPlus16.targetSec, expectedTarget128, 1e-6);
  assertClose(pPlus16.scrollX, expectedScrollX128, 1e-6);
  assert.equal(pPlus16.inScrollViewport, false);
  assert.equal(pPlus16.clampedScrollX, 800);
  assertClose(pPlus16.overviewX, (expectedTarget128 / 60) * 800, 1e-6);

  // Boundary clamp preserves beat phase (0.15s) instead of jumping to phase 0
  const nearStart = Object.assign({}, deck120, { offset: 1.15 });
  const pBack = Waveform.computeJumpPreview(nearStart, -16, view);
  assertClose(pBack.targetSec, 0.15, 1e-9);
});

test('quantizeSeekTarget preserves beatgrid phase lock matching Decks.seekTo', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  const eng = Decks.make(ctx, { beatgrid: Beatgrid });
  const buf = ctx.createBuffer(1, 48000 * 30, 48000);
  eng.loadBuffer('A', buf, { name: 'Track A', bpm: 120, downbeat: 0.1 });

  // Queued deck snaps to downbeat + k * beatDur
  const queuedSt = eng.getDeckState('A');
  const qQueued = Waveform.quantizeSeekTarget(5.32, queuedSt);
  const seekQueued = eng.seekTo(5.32, 'A');
  assertClose(qQueued, seekQueued.position, 1e-6, 'queued quantized seek parity');

  // Playing deck preserves fractional beat phase
  eng.play('A');
  ctx.advance(2.23); // offset = 5.1 + 2.23 = 7.33 -> phase relative to 0.1 is 0.23s
  const playingSt = eng.getDeckState('A');
  const qPlaying = Waveform.quantizeSeekTarget(14.0, playingSt);
  const seekPlaying = eng.seekTo(14.0, 'A');
  assertClose(qPlaying, seekPlaying.position, 1e-6, 'playing quantized seek parity');
});

test('Overview strip maps click X to track time and clamps boundaries cleanly', () => {
  assertClose(Waveform.overviewXToTime(0, 120, 600), 0, 1e-9);
  assertClose(Waveform.overviewXToTime(300, 120, 600), 60, 1e-9);
  assertClose(Waveform.overviewXToTime(600, 120, 600), 120, 1e-9);
  assertClose(Waveform.overviewXToTime(-50, 120, 600), 0, 1e-9, 'clamps negative X to 0');
  assertClose(Waveform.overviewXToTime(900, 120, 600), 120, 1e-9, 'clamps overflow X to duration');
  assert.equal(Waveform.overviewXToTime(100, 0, 600), 0);

  for (const frac of [0, 0.125, 0.5, 0.875, 1]) {
    const t = frac * 180;
    const x = Waveform.overviewTimeToX(t, 180, 720);
    assertClose(Waveform.overviewXToTime(x, 180, 720), t, 1e-9);
  }
});

test('computeLayout stacks A/B overviews and scrolling lanes symmetrically and hitTest resolves regions', () => {
  const layout = Waveform.computeLayout(960, 152);
  assert.ok(layout);
  assertClose(layout.centerX, 480, 1e-9);

  // Vertical ordering: overviewA -> scrollA -> scrollB -> overviewB
  assert.ok(layout.overviewA.y < layout.scrollA.y);
  assert.ok(layout.scrollA.y + layout.scrollA.h <= layout.scrollB.y);
  assert.ok(layout.scrollB.y + layout.scrollB.h <= layout.overviewB.y);
  assert.equal(layout.scrollA.w, layout.scrollB.w, 'A and B scrolling lanes share identical width');
  assert.equal(layout.scrollA.x, layout.scrollB.x, 'A and B scrolling lanes share identical X origin');

  const hitOvA = Waveform.hitTest(200, layout.overviewA.y + layout.overviewA.h * 0.5, layout);
  assert.equal(hitOvA.deckId, 'A');
  assert.equal(hitOvA.region, 'overview');

  const hitScA = Waveform.hitTest(200, layout.scrollA.y + layout.scrollA.h * 0.5, layout);
  assert.equal(hitScA.deckId, 'A');
  assert.equal(hitScA.region, 'scroll');

  const hitScB = Waveform.hitTest(700, layout.scrollB.y + layout.scrollB.h * 0.5, layout);
  assert.equal(hitScB.deckId, 'B');
  assert.equal(hitScB.region, 'scroll');

  const hitOvB = Waveform.hitTest(700, layout.overviewB.y + layout.overviewB.h * 0.5, layout);
  assert.equal(hitOvB.deckId, 'B');
  assert.equal(hitOvB.region, 'overview');

  assert.equal(Waveform.hitTest(200, -10, layout), null);
  assert.equal(Waveform.hitTest(200, 999, layout), null);
});

test('describeDeckVisualState distinguishes full Primary, layer-cut 260 Hz, air-cut 650 Hz, queued, and focus', () => {
  const full = Waveform.describeDeckVisualState({
    id: 'A', loaded: true, playing: true, role: 'primary', eqMode: 'full', focused: true, deckMuted: false, fadingOut: false,
  });
  const layer = Waveform.describeDeckVisualState({
    id: 'B', loaded: true, playing: true, role: 'secondary', eqMode: 'layer', focused: false, deckMuted: false, fadingOut: false,
  });
  const air = Waveform.describeDeckVisualState({
    id: 'A', loaded: true, playing: true, role: 'secondary', eqMode: 'air', focused: false, deckMuted: false, fadingOut: false,
  });
  const queued = Waveform.describeDeckVisualState({
    id: 'B', loaded: true, playing: false, role: 'secondary', eqMode: 'queued', focused: false, deckMuted: false, fadingOut: false,
  });
  const fading = Waveform.describeDeckVisualState({
    id: 'A', loaded: true, playing: true, role: 'secondary', eqMode: 'air', focused: false, deckMuted: false, fadingOut: true,
  });

  assert.equal(full.kind, 'full');
  assert.equal(full.focused, true);
  assert.equal(layer.kind, 'layer-cut');
  assert.equal(air.kind, 'air-cut');
  assert.equal(queued.kind, 'queued');

  // Distinct visual styling across states
  const styles = new Set([full.fillStyle, layer.fillStyle, air.fillStyle, queued.fillStyle]);
  assert.equal(styles.size, 4, 'full, layer-cut, air-cut, and queued must have distinct fill styles');
  assert.ok(full.alpha > queued.alpha, 'full-range primary must be more prominent than queued');
  assert.ok(air.alpha > fading.alpha, 'fading out air layer dims relative to steady air layer');

  // Negative print theme adapts colors
  const fullNeg = Waveform.describeDeckVisualState(
    { id: 'A', loaded: true, playing: true, role: 'primary', eqMode: 'full', focused: true },
    { negative: true }
  );
  assert.notEqual(fullNeg.fillStyle, full.fillStyle);
});

function createFakeCanvas(width, height) {
  const listeners = new Map();
  const drawCalls = [];
  const ctx2d = {
    save() { drawCalls.push('save'); },
    restore() { drawCalls.push('restore'); },
    setTransform() {},
    clearRect() { drawCalls.push('clearRect'); },
    fillRect() { drawCalls.push('fillRect'); },
    strokeRect() { drawCalls.push('strokeRect'); },
    beginPath() { drawCalls.push('beginPath'); },
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() { drawCalls.push('stroke'); },
    fill() { drawCalls.push('fill'); },
    setLineDash() {},
    fillText(text) { drawCalls.push('text:' + text); },
    measureText(text) { return { width: String(text).length * 6.5 }; },
    clip() {},
    rect() {},
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
  };
  const canvas = {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    style: {},
    getContext(kind) { return kind === '2d' ? ctx2d : null; },
    getBoundingClientRect() { return { left: 0, top: 0, width, height, right: width, bottom: height }; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    dispatch(type, event) {
      const fns = listeners.get(type);
      if (!fns) return;
      for (const fn of [...fns]) fn(event);
    },
    listenerCount(type) {
      return listeners.has(type) ? listeners.get(type).size : 0;
    },
    drawCalls,
  };
  return canvas;
}

test('Waveform.create manages setJumpPreview seam, renders via Beatgrid pyramid, and handles pointer focus/seek', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000 });
  let pyramidCalls = 0;
  const wrappedBeatgrid = Object.assign({}, Beatgrid, {
    selectPyramidLevel(peaks, spp) {
      pyramidCalls++;
      return Beatgrid.selectPyramidLevel(peaks, spp);
    },
  });
  const eng = Decks.make(ctx, { beatgrid: wrappedBeatgrid });

  const makePulseBuf = (bpm, sec) => {
    const buf = ctx.createBuffer(1, 48000 * sec, 48000);
    const ch = buf.getChannelData(0);
    const step = Math.round((60 / bpm) * 48000);
    for (let i = 0; i < ch.length; i += step) {
      for (let k = 0; k < 200 && i + k < ch.length; k++) {
        ch[i + k] = Math.exp(-k / 40);
      }
    }
    return buf;
  };

  eng.loadBuffer('A', makePulseBuf(122, 16), { name: 'Track A', analyze: true });
  eng.loadBuffer('B', makePulseBuf(128, 16), { name: 'Track B', analyze: true });
  eng.play('A');
  ctx.advance(2.0);
  eng.layerIn();
  ctx.advance(1.5);

  const canvas = createFakeCanvas(800, 152);
  const seeks = [];
  const focuses = [];
  const wf = Waveform.create(canvas, {
    decks: eng,
    beatgrid: wrappedBeatgrid,
    windowSec: 8,
    onSeek: res => seeks.push(res),
    onFocusChange: id => focuses.push(id),
  });

  // setJumpPreview public seam (for Ticket #16 pinch-drag)
  assert.equal(wf.getJumpPreview('A'), null);
  wf.setJumpPreview('B', 8);
  assert.deepEqual(wf.getJumpPreview('B'), { deckId: 'B', deltaBeats: 8 });
  assert.equal(wf.getJumpPreview('A'), null);

  wf.render();
  assert.ok(pyramidCalls >= 2, 'render must select pyramid levels for Deck A and B');
  assert.ok(canvas.drawCalls.some(c => c.includes('+8b')), 'render must draw Beat Jump ghost preview label');

  wf.setJumpPreview('B', 0);
  assert.equal(wf.getJumpPreview('B'), null);
  wf.setJumpPreview('A', -4);
  wf.setJumpPreview(null);
  assert.equal(wf.getJumpPreview('A'), null);

  // Pointer drag on Deck B overview switches focus to B and commits quantized seek on release
  const layout = wf.getLayout();
  const ovBY = layout.overviewB.y + layout.overviewB.h * 0.5;
  const posBBefore = eng.getPosition('B');
  canvas.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: layout.overviewB.x + layout.overviewB.w * 0.25, clientY: ovBY });
  assert.equal(eng.getMixState().focused, 'B', 'clicking Deck B overview switches focus to B');
  assert.equal(focuses[focuses.length - 1], 'B');
  assertClose(eng.getPosition('B'), posBBefore, 1e-6, 'pointerdown previews without jumping before release');

  canvas.dispatch('pointermove', { pointerId: 1, clientX: layout.overviewB.x + layout.overviewB.w * 0.5, clientY: ovBY });
  assertClose(eng.getPosition('B'), posBBefore, 1e-6, 'pointermove updates preview without committing');
  wf.render();

  canvas.dispatch('pointerup', { pointerId: 1, clientX: layout.overviewB.x + layout.overviewB.w * 0.5, clientY: ovBY });
  assert.equal(seeks.length, 1);
  assert.equal(seeks[0].deckId, 'B');
  assert.equal(seeks[0].quantized, true);
  assert.ok(Math.abs(eng.getPosition('B') - 8.0) < 0.6, `expected quantized seek near 8.0s, got ${eng.getPosition('B')}`);

  // Clicking Deck A scrolling waveform at +2.0 wall-sec right of center focuses A and seeks forward quantized
  const scAY = layout.scrollA.y + layout.scrollA.h * 0.5;
  const posABefore = eng.getPosition('A');
  const clickX = layout.centerX + layout.scrollA.w * 0.25; // +2.0 wall-sec at windowSec=8
  canvas.dispatch('pointerdown', { pointerId: 2, button: 0, clientX: clickX, clientY: scAY });
  assert.equal(eng.getMixState().focused, 'A', 'clicking Deck A scrolling waveform switches focus to A');
  canvas.dispatch('pointerup', { pointerId: 2, clientX: clickX, clientY: scAY });
  assert.equal(seeks.length, 2);
  assert.equal(seeks[1].deckId, 'A');
  assert.ok(eng.getPosition('A') > posABefore + 1.4, `expected Deck A to jump forward ~2s from ${posABefore}, got ${eng.getPosition('A')}`);

  // pointercancel aborts without seeking
  const seeksBeforeCancel = seeks.length;
  canvas.dispatch('pointerdown', { pointerId: 3, button: 0, clientX: clickX, clientY: scAY });
  canvas.dispatch('pointercancel', { pointerId: 3, clientX: clickX, clientY: scAY });
  assert.equal(seeks.length, seeksBeforeCancel);

  wf.destroy();
  assert.equal(canvas.listenerCount('pointerdown'), 0);
});

test('Waveform Bar-1 styling and Grid Edit mode click-to-set-Bar-1 without seeking scrolling lane', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const eng = Decks.make(ctx);
  eng.loadBuffer('A', ctx.createBuffer(2, 48000 * 16, 48000), { name: 'Track A', bpm: 120, downbeat: 0.0 });
  eng.loadBuffer('B', ctx.createBuffer(2, 48000 * 16, 48000), { name: 'Track B', bpm: 120, downbeat: 0.0 });

  const vis = Waveform.describeDeckVisualState(eng.getDeckState('A'));
  assert.ok(vis.gridBarAccent && vis.gridBarAccent !== vis.gridBeat, 'Bar-1 accent must contrast with beat lines');

  const canvas = createFakeCanvas(800, 160);
  const seeks = [];
  const downbeats = [];
  const wf = Waveform.create(canvas, {
    decks: eng,
    beatgrid: Beatgrid,
    windowSec: 8,
    onSeek: r => seeks.push(r),
    onSetDownbeat: r => downbeats.push(r),
  });

  // Enable Grid Edit mode on Deck A
  assert.equal(wf.setGridEditDeck('A'), 'A');
  assert.equal(wf.getGridEditDeck(), 'A');
  wf.render();
  assert.ok(canvas.drawCalls.some(c => c.includes('CLICK BEAT = BAR 1')), 'Grid Edit mode displays interactive hint');

  // Clicking Deck A scrolling lane at +0.5 wall-sec (beat 1 = 0.5 s) sets Bar 1 without seeking
  const layout = wf.getLayout();
  const scAY = layout.scrollA.y + layout.scrollA.h * 0.5;
  const posBefore = eng.getPosition('A');
  const plusHalfSecX = layout.centerX + (0.5 / 8) * layout.scrollA.w;
  canvas.dispatch('pointerdown', { pointerId: 10, button: 0, clientX: plusHalfSecX, clientY: scAY });
  canvas.dispatch('pointerup', { pointerId: 10, clientX: plusHalfSecX, clientY: scAY });

  assert.equal(downbeats.length, 1);
  assert.equal(downbeats[0].deckId, 'A');
  assert.ok(Math.abs(eng.getDeckState('A').downbeat - 0.5) < 1e-5, `expected Bar 1 set to 0.5s, got ${eng.getDeckState('A').downbeat}`);
  assert.equal(seeks.length, 0, 'scrolling lane click in Grid Edit mode must not seek');
  assertClose(eng.getPosition('A'), posBefore, 1e-6);

  // Clicking Deck A overview strip still seeks normally even while Grid Edit mode is active
  const ovAY = layout.overviewA.y + layout.overviewA.h * 0.5;
  canvas.dispatch('pointerdown', { pointerId: 11, button: 0, clientX: layout.overviewA.x + layout.overviewA.w * 0.5, clientY: ovAY });
  canvas.dispatch('pointerup', { pointerId: 11, clientX: layout.overviewA.x + layout.overviewA.w * 0.5, clientY: ovAY });
  assert.equal(seeks.length, 1, 'overview strip click still seeks in Grid Edit mode');

  assert.equal(wf.setGridEditDeck(null), null);
  wf.destroy();
});
