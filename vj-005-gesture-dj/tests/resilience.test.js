'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeAudioContext } = require('./helpers/fake-audio-context');
const Decks = require('../deck.js');
const SpeciesFX = require('../fx.js');
const Conditioner = require('../conditioner.js');
const Hands = require('../hands.js');
const { makeHandFrame } = require('./helpers/synthetic-hand');

function makeFakeFile(name, type, byteLength) {
  const bytes = new Uint8Array(byteLength || 64);
  return {
    name,
    type: type || 'audio/wav',
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(0),
  };
}

test('Pause, Stop, and Master Mute smoothly damp FX feedback and wet tails to prevent runaway echo, then restore cleanly on resume', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  const buf = ctx.createBuffer(2, 48000 * 16, 48000);
  engine.loadBuffer('A', buf, { name: 'Track A', bpm: 124, downbeat: 0 });
  engine.play('A');

  // Engage heavy Phyllorhiza comb + Reverb + Freeze so both dubFbGain and combFbGain are high
  engine.fx.setSpecies(5); // Phyllorhiza
  engine.fx.setBaselines({ reverb: 0.85, species: 0.9 });
  engine.fx.setFreeze(true);
  ctx.advance(0.4);

  const activeSt = engine.fx.getState();
  assert.equal(activeSt.tailsDamped, false);
  assert.ok(activeSt.feedback.dub > 0.70, `expected high dub feedback while playing, got ${activeSt.feedback.dub}`);
  assert.ok(activeSt.feedback.comb > 0.50, `expected high comb feedback while playing, got ${activeSt.feedback.comb}`);
  assert.ok(activeSt.wetLevels.reverb > 0.65, `expected high reverb send while playing, got ${activeSt.wetLevels.reverb}`);

  // Pause the only playing deck -> wet tails & feedback loops must smoothly damp to zero
  ctx.clearLog();
  const tPause = ctx.currentTime;
  engine.pause('A');
  ctx.advance(0.35);

  const pausedSt = engine.fx.getState();
  assert.equal(pausedSt.tailsDamped, true);
  assert.ok(pausedSt.feedback.dub < 0.02, `dub feedback must damp on pause, got ${pausedSt.feedback.dub}`);
  assert.ok(pausedSt.feedback.comb < 0.02, `comb feedback must damp on pause, got ${pausedSt.feedback.comb}`);
  assert.ok(pausedSt.wetLevels.reverb < 0.02, `reverb send must damp on pause, got ${pausedSt.wetLevels.reverb}`);
  assert.ok(engine.fx.nodes.reverbReturn.gain.valueAt(ctx.currentTime) < 0.02, 'reverb return must damp smoothly on pause');
  assert.ok(engine.fx.nodes.dubReturn.gain.valueAt(ctx.currentTime) < 0.02, 'dub return must damp smoothly on pause');
  assert.ok(
    engine.fx.nodes.dubFbGain.gain.events.every(e => e.op !== 'setValue'),
    'pause tail damping must use smooth automation without abrupt clicks'
  );
  // Check smooth transition mid-damp (not instant jump at tPause + 0.005)
  assert.ok(
    engine.fx.nodes.dubFbGain.gain.valueAt(tPause + 0.005) > 0.25,
    'dub feedback should glide smoothly rather than snap instantaneously'
  );

  // Resume playback -> returns and configured baselines restore smoothly
  engine.play('A');
  ctx.advance(0.45);
  const resumedSt = engine.fx.getState();
  assert.equal(resumedSt.tailsDamped, false);
  assert.ok(resumedSt.feedback.dub > 0.70, `dub feedback should restore on resume, got ${resumedSt.feedback.dub}`);
  assert.ok(resumedSt.feedback.comb > 0.50, `comb feedback should restore on resume, got ${resumedSt.feedback.comb}`);
  assert.ok(engine.fx.nodes.reverbReturn.gain.valueAt(ctx.currentTime) > 0.80, 'reverb return should restore on resume');
  assert.ok(engine.fx.nodes.dubReturn.gain.valueAt(ctx.currentTime) > 0.75, 'dub return should restore on resume');

  // Master Mute while playing -> also damps wet feedback & returns cleanly, then restores on unmute
  engine.setMuted(true);
  ctx.advance(0.35);
  const mutedSt = engine.fx.getState();
  assert.equal(mutedSt.tailsDamped, true);
  assert.ok(mutedSt.feedback.dub < 0.02, `dub feedback must damp on Master mute, got ${mutedSt.feedback.dub}`);
  assert.ok(mutedSt.feedback.comb < 0.02, `comb feedback must damp on Master mute, got ${mutedSt.feedback.comb}`);

  engine.setMuted(false);
  ctx.advance(0.45);
  const unmutedSt = engine.fx.getState();
  assert.equal(unmutedSt.tailsDamped, false);
  assert.ok(unmutedSt.feedback.dub > 0.70, `dub feedback should restore on unmute, got ${unmutedSt.feedback.dub}`);

  // Stop the last deck -> damps tails again
  engine.stop('A');
  ctx.advance(0.35);
  assert.equal(engine.fx.getState().tailsDamped, true);
  assert.ok(engine.fx.getState().feedback.dub < 0.02);
});

test('Replacing Primary while Secondary is fading out during Clear Old rescues the surviving deck cleanly past old fadeEndTime', () => {
  const ctx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const engine = Decks.make(ctx);
  const bufA = ctx.createBuffer(2, 48000 * 16, 48000);
  const bufB = ctx.createBuffer(2, 48000 * 16, 48000);
  const bufC = ctx.createBuffer(2, 48000 * 16, 48000);

  engine.loadBuffer('A', bufA, { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', bufB, { name: 'Track B', bpm: 124, downbeat: 0 });
  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn();
  ctx.setTime(0.6);
  engine.bassSwap(); // B becomes Primary (full), A becomes Secondary (air 650 Hz)
  ctx.setTime(1.2);
  const clearRes = engine.clearOld({ bars: 2 }); // A starts fading out over 2 bars (~4s, ends ~5.2s)
  assert.equal(clearRes.ok, true);
  assert.equal(engine.getDeckState('A').fadingOut, true);
  const oldFadeEnd = clearRes.fadeEndTime;

  // Mid-fade, drop Track C onto the active Primary (Deck B)
  ctx.setTime(2.0);
  engine.loadBuffer('B', bufC, { name: 'Track C', bpm: 126, downbeat: 0 });

  // Surviving Deck A must be rescued: promoted to Primary full-range, fadingOut cleared, gain restored
  const mix = engine.getMixState();
  assert.equal(mix.stage, 'solo');
  assert.equal(mix.primary, 'A');
  assert.equal(engine.getDeckState('A').playing, true);
  assert.equal(engine.getDeckState('A').fadingOut, false);
  assert.equal(engine.getDeckState('A').eqMode, 'full');

  // Advance well past oldFadeEnd: Deck A must still be playing at full gain (not killed by old scheduled stop!)
  ctx.setTime(oldFadeEnd + 1.0);
  assert.equal(engine.getDeckState('A').playing, true, 'rescued surviving deck must keep playing past old fadeEndTime');
  assert.ok(
    engine.decks.A.gainNode.gain.valueAt(ctx.currentTime) > 0.95,
    `rescued deck gain should restore to unity, got ${engine.decks.A.gainNode.gain.valueAt(ctx.currentTime)}`
  );
  assert.ok(
    Math.abs(engine.decks.A.filterNode.frequency.valueAt(ctx.currentTime) - Decks.EQ_FULL_HZ) < 1,
    'rescued deck filter should open smoothly to full-range'
  );
});

test('Rapid concurrent loadFile calls during active Bass-Swap transitions leave zero orphaned sources, cancel stale filter ramps, and tag stale decode errors', async () => {
  const pending = [];
  const ctx = createFakeAudioContext({
    sampleRate: 48000,
    currentTime: 0,
    decodeAudioData: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  });
  const engine = Decks.make(ctx);
  const bufA = ctx.createBuffer(2, 48000 * 16, 48000);
  const bufB = ctx.createBuffer(2, 48000 * 16, 48000);
  engine.loadBuffer('A', bufA, { name: 'Track A', bpm: 120, downbeat: 0 });
  engine.loadBuffer('B', bufB, { name: 'Track B', bpm: 128, downbeat: 0 });

  engine.play('A');
  ctx.advance(0.1);
  engine.layerIn(); // B starts at t=0.5 with HPF 260 Hz
  ctx.setTime(0.6);
  engine.bassSwap(); // schedules quantized swap at t=1.0 (B -> 20 Hz, A -> 650 Hz)

  // Before swap completes (t=0.7), fire two rapid overlapping loadFile calls onto Deck A (the outgoing deck)
  ctx.setTime(0.7);
  const pBad = engine.loadFile('A', makeFakeFile('corrupt-old.wav', 'audio/wav', 32));
  const pGood = engine.loadFile('A', makeFakeFile('fresh-next.wav', 'audio/wav', 64));

  await new Promise(r => setImmediate(r));
  assert.equal(pending.length, 2);

  // Newer load finishes cleanly first
  const bufFresh = ctx.createBuffer(2, 48000 * 12, 48000);
  pending[1].resolve(bufFresh);
  const resGood = await pGood;
  assert.equal(resGood.stale, false);
  assert.equal(engine.getDeckState('A').name, 'fresh-next.wav');
  assert.equal(engine.getDeckState('A').playing, false);
  assert.equal(engine.getDeckState('A').targetFilterHz, Decks.EQ_FULL_HZ);

  // Stale first decode subsequently fails -> must be marked stale and must NOT corrupt Deck A state
  pending[0].reject(new Error('Invalid audio data'));
  await assert.rejects(
    () => pBad,
    err => err && err.stale === true
  );
  assert.equal(engine.getDeckState('A').name, 'fresh-next.wav');
  assert.equal(engine.getDeckState('A').loading, false);
  assert.equal(engine.getDeckState('A').analyzing, false);

  // Advance past old scheduled swap time (t=1.0) and replace fade (t=0.9):
  // Deck A's filter must stay reset at EQ_FULL_HZ (no stale future Bass-Swap ramp firing!)
  // and only Deck B's single active source should be playing (zero orphaned sources)
  ctx.setTime(1.5);
  assert.ok(
    Math.abs(engine.decks.A.filterNode.frequency.valueAt(1.5) - Decks.EQ_FULL_HZ) < 1,
    `reloaded deck A filter should stay reset at 20 Hz, got ${engine.decks.A.filterNode.frequency.valueAt(1.5)}`
  );
  assert.equal(engine.getDeckState('B').playing, true);
  assert.equal(engine.getMixState().stage, 'solo');

  const activeSources = ctx.nodesByKind('bufferSource').filter(s => s.started && !s.ended);
  assert.equal(activeSources.length, 1, `expected exactly 1 active bufferSource, got ${activeSources.length}`);
  assert.equal(activeSources[0], engine.decks.B.source);
});

test('Conditioner clamps large hidden-tab dt spikes cleanly without ghost-fist latches, NaNs, or event storms', () => {
  const hands = Hands.make();
  const cond = Conditioner.make();

  // Establish active Left & Right open hands with non-zero offsets
  let tMs = 100;
  for (let i = 0; i < 12; i++) {
    tMs += 16;
    hands.test([
      makeHandFrame({ side: 'Left', x: 0.25, y: 0.25, palm: 1 }),
      makeHandFrame({ side: 'Right', x: 0.75, y: 0.22, palm: 1 }),
    ], tMs);
    hands.step(0.016);
    cond.step(0.016, hands);
  }

  const active = cond.getState();
  assert.ok(active.offsets.filter > 0.25, 'expected positive filter offset before tab hide');
  assert.ok(active.offsets.reverb > 0.45, 'expected reverb offset before tab hide');

  // Simulate returning after a 30-second hidden tab with hands gone
  hands.step(30.0);
  const afterReturn = cond.step(30.0, hands);

  for (const key of ['filter', 'reverb', 'species', 'spread', 'freeze']) {
    assert.ok(Number.isFinite(afterReturn.offsets[key]), `offset.${key} must stay finite across huge dt`);
  }
  assert.equal(afterReturn.stageAdvance, false, 'tab return must not fire spurious stageAdvance');
  assert.equal(afterReturn.jumpCommit, 0, 'tab return must not fire spurious jumpCommit');
  assert.equal(afterReturn.singleFreeze, false, 'tab return must not latch ghost Freeze');
  assert.equal(afterReturn.doubleFistArmed, false, 'tab return must not arm ghost Double-Fist Pop');

  // Subsequent normal frames glide all offsets cleanly to exact 0
  for (let i = 0; i < 60; i++) {
    cond.step(0.02, hands);
  }
  const settled = cond.getState();
  assert.equal(settled.offsets.filter, 0);
  assert.equal(settled.offsets.reverb, 0);
  assert.equal(settled.offsets.species, 0);
  assert.equal(settled.offsets.spread, 0);
  assert.equal(settled.offsets.freeze, 0);
});

test('Stage WebGL2 context loss and restore recovers cleanly across all 6 Species and 8 Readings without errors', () => {
  const Stage = require('../screen.js');
  const Jelly = require('../body.js');
  const Fields = require('../fields.js');
  const Gel = require('../gel.js');

  // Set up minimal globals expected by Stage/Jelly in Node
  class FakeWebGLTexture {}
  const prevWin = global.window;
  const prevScreen = global.screen;
  const prevWglTex = global.WebGLTexture;
  const prevFields = global.Fields;
  const prevJelly = global.Jelly;

  let contextLost = false;
  let drawCalls = 0;
  let programsCreated = 0;

  function makeFakeWebGL2() {
    const gl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      LINK_STATUS: 0x8b82,
      ACTIVE_UNIFORMS: 0x8b86,
      TEXTURE_2D: 0x0de1,
      TEXTURE_2D_ARRAY: 0x8c1a,
      TEXTURE0: 0x84c0,
      RGBA: 0x1908,
      RGBA8: 0x8058,
      RGBA16F: 0x881a,
      RGBA32F: 0x8814,
      RED: 0x1903,
      R8: 0x8229,
      UNSIGNED_BYTE: 0x1401,
      FLOAT: 0x1406,
      HALF_FLOAT: 0x140b,
      LINEAR: 0x2601,
      NEAREST: 0x2600,
      LINEAR_MIPMAP_LINEAR: 0x2703,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      CLAMP_TO_EDGE: 0x812f,
      FRAMEBUFFER: 0x8d40,
      READ_FRAMEBUFFER: 0x8ca8,
      DRAW_FRAMEBUFFER: 0x8ca9,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      COLOR_ATTACHMENT0: 0x8ce0,
      COLOR_BUFFER_BIT: 0x4000,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      DYNAMIC_DRAW: 0x88e8,
      BLEND: 0x0be2,
      ONE: 1,
      SRC_ALPHA: 0x0302,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLES: 4,
      TRIANGLE_STRIP: 5,
      POINTS: 0,
      UNPACK_ALIGNMENT: 0x0cf5,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      SAMPLER_2D: 0x8b5e,
      SAMPLER_2D_ARRAY: 0x8dc1,
      INT: 0x1404,
      FLOAT_VEC2: 0x8b50,
      FLOAT_VEC3: 0x8b51,
      FLOAT_VEC4: 0x8b52,
      isContextLost: () => contextLost,
      getExtension: () => ({}),
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderInfoLog: () => '',
      createProgram: () => { programsCreated++; return {}; },
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: (_p, pname) => (pname === 0x8b82 ? true : 0),
      getProgramInfoLog: () => '',
      getActiveUniform: () => ({ name: 'uT', type: 0x1406, size: 1 }),
      getUniformLocation: () => ({}),
      useProgram: () => {},
      createVertexArray: () => ({}),
      bindVertexArray: () => {},
      deleteVertexArray: () => {},
      createBuffer: () => ({}),
      bindBuffer: () => {},
      bufferData: () => {},
      deleteBuffer: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      vertexAttribDivisor: () => {},
      createTexture: () => new FakeWebGLTexture(),
      bindTexture: () => {},
      deleteTexture: () => {},
      activeTexture: () => {},
      texImage2D: () => {},
      texSubImage2D: () => {},
      texStorage3D: () => {},
      texParameteri: () => {},
      generateMipmap: () => {},
      pixelStorei: () => {},
      createFramebuffer: () => ({}),
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      framebufferTextureLayer: () => {},
      checkFramebufferStatus: () => 0x8cd5,
      deleteFramebuffer: () => {},
      blitFramebuffer: () => {},
      viewport: () => {},
      clearColor: () => {},
      clear: () => {},
      enable: () => {},
      disable: () => {},
      blendFunc: () => {},
      blendFuncSeparate: () => {},
      uniform1i: () => {},
      uniform1f: () => {},
      uniform1fv: () => {},
      uniform2fv: () => {},
      uniform3fv: () => {},
      uniform4fv: () => {},
      drawArrays: () => { drawCalls++; },
      drawArraysInstanced: () => { drawCalls++; },
    };
    return gl;
  }

  const listeners = new Map();
  const fakeCanvas = {
    width: 320,
    height: 180,
    getContext: type => (type === 'webgl2' ? makeFakeWebGL2() : null),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch(ev, payload) {
      for (const fn of listeners.get(ev) || []) fn(payload || {});
    },
  };

  // Provide stubbed Fields.draw to avoid HTMLCanvasElement requirement during Node unit test
  const origDraw = Fields.draw;
  const origBakeAsync = Fields.bakeAsync;
  try {
    global.window = { JellyCompose: '#version 300 es\nvoid main(){}' };
    global.screen = { width: 1280, height: 720 };
    global.WebGLTexture = FakeWebGLTexture;
    global.Fields = Object.assign({}, Fields, {
      draw: [0, 1, 2, 3, 4, 5].map(() => () => ({ width: 64, height: 64 })),
      bakeAsync: null,
    });
    global.Jelly = Jelly;

    let lostCount = 0;
    let restoreCount = 0;
    const E = Stage.start(fakeCanvas, {
      field: 64,
      onLost: () => { lostCount++; },
      onRestore: () => { restoreCount++; },
    });
    assert.ok(E, 'Stage.start should initialize against fake WebGL2 context');
    E.resize(320, 180, 0.33);

    const gel = Gel.make(21);
    const pulseBuf = new Float32Array(Jelly.NP * 4);
    const lamps = new Float32Array(64).fill(0.8);
    const panel = new Float32Array(64).fill(0.8);
    const makeFrame = (species, readingIdx) => {
      const isMetal = readingIdx === 6;
      const isTrace = readingIdx === 5;
      return {
        dt: 0.016,
        t: 1.0,
        neg: 0,
        dark: 0,
        step: 8,
        hard: 0,
        blur: 0.8,
        grain: 0.4,
        ascii: 0.2,
        big: 0,
        dots: 0,
        rough: 0,
        tear: 0,
        tint: Stage.TINT[species],
        layers: [[0.18, 1.08, 0.1]],
        turn: null,
        metal: isMetal ? {
          gel, dt: 0.016, t: 1.0, kind: species, drops: [], ring: [0, 0, 0, 0], lamps, panel,
          dome: 0.55, relief: 0.05, tubes: 8, tubeW: 0.03, softbox: 0, panelL: 0,
          size: 1, rot: 0, hum: 0, humSpec: [0, 0], swell: 0.05, rim: 0.96, rimW: 0.14,
        } : null,
        body: isMetal ? null : {
          a: isTrace ? 2 : species, b: isTrace ? 2 : species, mix: 0, front: -1,
          pulses: pulseBuf, lag: 0.5, twist: 0, t: 1.0, flowT: 1.0, idle: 0, focus: 1,
          sq: 0.7, flesh: 0, alarm: species === 3 ? 1 : 0, step19: 0, dim: 1, noise: 0.01,
          tilt: [0, 0], pan: [0, 0], zoom: 0.8, water: 0, limbs: 1, veil: 0.5,
          surf: readingIdx === 0 || isTrace ? 1 : 0.04, edge: isTrace ? 0 : 0.95, edgeW: 0.01,
          gloss: 0.2, flow: 0.5, rings: readingIdx === 2 ? 1 : 0, rays: readingIdx === 1 ? 1 : 0,
          dots: (readingIdx === 3 || readingIdx === 4 || readingIdx === 7) ? 1 : 0,
          web: readingIdx === 3 ? 0.55 : 0, lay: readingIdx === 4 ? 0 : readingIdx === 7 ? 2 : 1,
          div: 0, relief: 1, dt: 0.016, tail: 0.8, grow: 0.05, spin: 0, trail: 0.25, glow: 0.25,
          bolt: 0, head: 2, trace: isTrace ? 1 : 0, grown: 0.5, piv: isTrace ? 1 : 0, cut: false,
        },
      };
    };

    // Trigger WebGL context loss
    let prevented = false;
    contextLost = true;
    fakeCanvas.dispatch('webglcontextlost', { preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true, 'webglcontextlost must call preventDefault()');
    assert.equal(E.lost, true);
    assert.equal(lostCount, 1);

    // Drawing or turning while context is lost must be a safe no-op
    const drawsBeforeLost = drawCalls;
    E.turn();
    E.draw(makeFrame(0, 0));
    E.draw(makeFrame(3, 6)); // Metal while lost
    assert.equal(drawCalls, drawsBeforeLost, 'draw calls must be suppressed while context is lost');

    // Trigger WebGL context restore
    const progsBeforeRestore = programsCreated;
    contextLost = false;
    fakeCanvas.dispatch('webglcontextrestored', {});
    assert.equal(E.lost, false);
    assert.equal(restoreCount, 1);
    assert.ok(programsCreated > progsBeforeRestore, 'restore must recompile WebGL2 shader programs');

    // Render every combination of all 6 Species × 8 Readings cleanly after restore
    for (let sp = 0; sp < 6; sp++) {
      for (let rd = 0; rd < 8; rd++) {
        const before = drawCalls;
        E.draw(makeFrame(sp, rd));
        assert.ok(drawCalls > before, `expected draw calls after restore for Species ${sp}, Reading ${rd}`);
      }
    }
  } finally {
    Fields.draw = origDraw;
    Fields.bakeAsync = origBakeAsync;
    if (prevWin === undefined) delete global.window; else global.window = prevWin;
    if (prevScreen === undefined) delete global.screen; else global.screen = prevScreen;
    if (prevWglTex === undefined) delete global.WebGLTexture; else global.WebGLTexture = prevWglTex;
    if (prevFields === undefined) delete global.Fields; else global.Fields = prevFields;
    if (prevJelly === undefined) delete global.Jelly; else global.Jelly = prevJelly;
  }
});

test('SpeciesFX and Decks degrade gracefully on partial AudioContext missing convolver, delay, waveShaper, and stereoPanner', () => {
  const fullCtx = createFakeAudioContext({ sampleRate: 48000, currentTime: 0 });
  const partialCtx = {
    sampleRate: fullCtx.sampleRate,
    get currentTime() { return fullCtx.currentTime; },
    get state() { return fullCtx.state; },
    destination: fullCtx.destination,
    createGain: () => fullCtx.createGain(),
    createBiquadFilter: () => fullCtx.createBiquadFilter(),
    createOscillator: () => fullCtx.createOscillator(),
    createDynamicsCompressor: () => fullCtx.createDynamicsCompressor(),
    createAnalyser: () => fullCtx.createAnalyser(),
    createBuffer: (...args) => fullCtx.createBuffer(...args),
    createBufferSource: () => fullCtx.createBufferSource(),
    decodeAudioData: (...args) => fullCtx.decodeAudioData(...args),
    resume: () => fullCtx.resume(),
  };

  const engine = Decks.make(partialCtx);
  assert.ok(engine.fx, 'SpeciesFX should initialize cleanly on partial AudioContext');

  const buf = partialCtx.createBuffer(2, 48000 * 4, 48000);
  engine.loadBuffer('A', buf, { name: 'Partial A', bpm: 122, downbeat: 0 });
  engine.play('A');
  engine.fx.setBaselines({ filter: 0.5, reverb: 0.6, species: 0.7 });
  for (let sp = 0; sp < 6; sp++) {
    engine.fx.setSpecies(sp);
  }
  engine.fx.setBpm(128);
  engine.fx.setFreeze(true);
  engine.fx.setFreeze(false);
  fullCtx.advance(0.3);

  const st = engine.fx.getState();
  assert.equal(st.species, 5);
  assert.equal(st.filter.mode, 'highpass');
  assert.ok(st.wetLevels.reverb > 0.3);
  assert.ok(st.feedback.dub < SpeciesFX.MAX_FEEDBACK);
});

test('Beatgrid accurately detects both procedural Demo tracks across both 44.1 kHz and 48 kHz hardware sample rates', () => {
  const Demo = require('../demo.js');
  const Beatgrid = require('../beatgrid.js');

  for (const sr of [44100, 48000]) {
    const ctx = createFakeAudioContext({ sampleRate: sr });
    const pair = Demo.synthesizePair(ctx);
    const gridA = Beatgrid.analyzeBuffer(pair.A.buffer);
    const gridB = Beatgrid.analyzeBuffer(pair.B.buffer);

    assert.ok(
      Math.abs(gridA.bpm - 122) < 0.75,
      `expected Deep Tide ~122 BPM at ${sr} Hz, got ${gridA.bpm}`
    );
    assert.ok(
      Math.abs(gridB.bpm - 128) < 0.75,
      `expected Solar Drift ~128 BPM at ${sr} Hz, got ${gridB.bpm}`
    );
  }
});
