/* deck.js
   Dual-deck Web Audio mixing engine for VJ-005 / Gesture DJ.
   Provides Deck A & Deck B buffer loading, async local audio file decoding and
   offline beatgrid analysis without interrupting active playback, click-free
   Play/Pause/Stop/Mute transport, vinyl-style playbackRate auto-sync (0.5x/2x
   folding, ±20% clamping, dual-deck Master BPM lock, solo native-BPM glide),
   three-stage Bass-Swap mixing (Solo → Layer In 260 Hz → Bass Swap / 650 Hz air
   → Clear Old / endless A↔B↔C handoff), phase-locked quantized Beat Jump and
   seeking, deck calibration controls, and club-safe master limiting with clean
   extension seams for dual waveforms (#14) and Species Master FX (#15). */
(function () {
  'use strict';

  const SPECIES = ['Aurelia', 'Corona', 'Specimen', 'Alarm', 'Chrysaora', 'Phyllorhiza'];
  const STAGES = ['solo', 'layered', 'swapped'];
  const EQ_FULL_HZ = 20;
  const EQ_LAYER_IN_HZ = 260;
  const EQ_AIR_OUT_HZ = 650;
  const BEATS_PER_BAR = 4;
  const BEAT_JUMP_SIZES = [-32, -16, -8, -4, 4, 8, 16, 32];
  const AUDIO_EXT_RE = /\.(mp3|wav|ogg|flac|m4a|aac|webm)$/i;
  const RAMP_SEC = 0.015;
  const RATE_STEP_RAMP_SEC = 0.02;
  const SWAP_RAMP_SEC = 0.035;
  const JUMP_XFADE_SEC = 0.015;
  const REPLACE_FADE_SEC = 0.12;
  const DEFAULT_CLEAR_BARS = 2;
  const MIN_CALIBRATION_BPM = 30;
  const MAX_CALIBRATION_BPM = 300;

  function resolveBeatgridModule(injected) {
    if (injected) return injected;
    if (typeof window !== 'undefined' && window.Beatgrid) return window.Beatgrid;
    if (typeof require === 'function') {
      try {
        return require('./beatgrid.js');
      } catch (_) {}
    }
    return null;
  }

  function resolveFxModule(injected) {
    if (injected === false) return null;
    if (injected && typeof injected.make === 'function') return injected;
    if (typeof window !== 'undefined' && window.SpeciesFX) return window.SpeciesFX;
    if (typeof require === 'function') {
      try {
        return require('./fx.js');
      } catch (_) {}
    }
    return null;
  }

  function clamp(x, a, b) {
    return Math.max(a, Math.min(b, x));
  }

  function hold(param, t) {
    if (!param) return;
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(t);
    } else if (typeof param.cancelScheduledValues === 'function') {
      param.cancelScheduledValues(t);
      if (typeof param.setValueAtTime === 'function') {
        param.setValueAtTime(param.value, t);
      }
    }
  }

  function rampTo(param, value, endTime) {
    if (!param) return;
    if (typeof param.linearRampToValueAtTime === 'function') {
      param.linearRampToValueAtTime(value, endTime);
    } else {
      param.value = value;
    }
  }

  function smoothTo(param, target, startTime, tau) {
    if (!param) return;
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(target, startTime, tau);
    } else {
      param.value = target;
    }
  }

  function isAudioFile(file) {
    if (!file || typeof file !== 'object') return false;
    const type = typeof file.type === 'string' ? file.type : '';
    const name = typeof file.name === 'string' ? file.name : '';
    if (/^audio\//i.test(type)) return true;
    return AUDIO_EXT_RE.test(name);
  }

  function makeSoftClipCurve() {
    const n = 1024;
    const curve = new Float32Array(n);
    const inv = 1 / Math.tanh(1.15);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = Math.tanh(x * 1.15) * inv;
    }
    return curve;
  }

  function make(ctx, opts) {
    if (!ctx) throw new TypeError('Decks.make requires an AudioContext');
    const o = opts || {};
    const BG = resolveBeatgridModule(o.beatgrid);
    const defaultLoop = o.loop !== false;
    const nativeReturnSec = o.nativeReturnSec !== undefined
      ? o.nativeReturnSec
      : (BG ? BG.NATIVE_RETURN_SEC : 5.0);
    const onDeckChange = typeof o.onDeckChange === 'function' ? o.onDeckChange : null;
    const onMixChange = typeof o.onMixChange === 'function' ? o.onMixChange : null;
    const onBassSwap = typeof o.onBassSwap === 'function' ? o.onBassSwap : null;
    let defaultQuantize = o.quantize === 'bar' ? 'bar' : 'beat';
    const defaultClearBars = o.clearOldBars !== undefined ? clamp(o.clearOldBars, 2, 4) : DEFAULT_CLEAR_BARS;

    // Master safety chain: Deck A + Deck B -> masterIn -> SpeciesFX -> DC Block -> Limiter -> Soft Clipper -> Analyser -> Master Gain -> Destination
    const masterIn = ctx.createGain();
    masterIn.gain.value = 1;

    const masterGain = ctx.createGain();
    let volume = o.volume !== undefined ? clamp(o.volume, 0, 1) : 0.9;
    let muted = false;
    masterGain.gain.value = volume;

    let fx = null;
    let chainTail = masterIn;
    if (o.fx && typeof o.fx === 'object' && o.fx.input && o.fx.output) {
      fx = o.fx;
    } else {
      const FX = resolveFxModule(o.speciesFx !== undefined ? o.speciesFx : o.fx);
      if (FX) {
        fx = FX.make(ctx, o.fxOptions || {});
      }
    }
    if (fx && fx.input && fx.output) {
      masterIn.connect(fx.input);
      chainTail = fx.output;
    }

    if (typeof ctx.createBiquadFilter === 'function') {
      const dcBlock = ctx.createBiquadFilter();
      dcBlock.type = 'highpass';
      dcBlock.frequency.value = 24;
      dcBlock.Q.value = 0.5;
      chainTail.connect(dcBlock);
      chainTail = dcBlock;
    }

    if (typeof ctx.createDynamicsCompressor === 'function') {
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -7;
      limiter.knee.value = 5;
      limiter.ratio.value = 14;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.14;
      chainTail.connect(limiter);
      chainTail = limiter;
    }

    if (typeof ctx.createWaveShaper === 'function') {
      const softClip = ctx.createWaveShaper();
      softClip.curve = makeSoftClipCurve();
      softClip.oversample = '2x';
      chainTail.connect(softClip);
      chainTail = softClip;
    }

    let analyser = null;
    if (typeof ctx.createAnalyser === 'function') {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.5;
      chainTail.connect(analyser);
      analyser.connect(masterGain);
    } else {
      chainTail.connect(masterGain);
    }
    masterGain.connect(ctx.destination);

    let masterDeckId = null;
    let lockedMasterBpm = null;
    let primaryDeckId = 'A';
    let focusedDeckId = 'A';
    let mixStage = 'solo';

    function secondaryDeckId() {
      return primaryDeckId === 'A' ? 'B' : 'A';
    }

    function createDeck(id) {
      const gainNode = ctx.createGain();
      gainNode.gain.value = 0;

      // Per-deck high-pass filter initialized transparent (20 Hz) as clean seam for Ticket #13 Bass-Swap
      let filterNode = null;
      if (typeof ctx.createBiquadFilter === 'function') {
        filterNode = ctx.createBiquadFilter();
        filterNode.type = 'highpass';
        filterNode.frequency.value = 20;
        filterNode.Q.value = 0.707;
        gainNode.connect(filterNode);
        filterNode.connect(masterIn);
      } else {
        gainNode.connect(masterIn);
      }

      return {
        id,
        buffer: null,
        name: '',
        bpm: null,
        downbeat: 0,
        beatPhase: 0,
        beatgrid: null,
        peaks: null,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        firstActiveBarSec: 0,
        fingerprint: '',
        gridVerified: false,
        metronome: false,
        lastMetronomeBeatIndex: null,
        duration: 0,
        playing: false,
        loop: defaultLoop,
        offset: 0,
        startedAt: 0,
        posAnchorTime: 0,
        posAnchorOffset: 0,
        rateSegment: { t0: 0, t1: 0, r0: 1, r1: 1 },
        playbackRate: 1,
        targetPlaybackRate: 1,
        syncOctave: 1,
        syncClamped: false,
        withinSyncBand: true,
        returningToNative: false,
        tapHistory: [],
        loading: false,
        analyzing: false,
        loadGen: 0,
        source: null,
        sourceGain: null,
        eqMode: 'queued',
        targetFilterHz: EQ_FULL_HZ,
        deckMuted: false,
        fadingOut: false,
        fadeEndTime: null,
        pendingStartAt: null,
        gainNode,
        filterNode,
      };
    }

    const decks = {
      A: createDeck('A'),
      B: createDeck('B'),
    };

    function otherDeck(deck) {
      return deck.id === 'A' ? decks.B : decks.A;
    }

    function getDeck(deckId) {
      const key = String(deckId || 'A').toUpperCase();
      const d = decks[key];
      if (!d) throw new RangeError('Unknown deck: ' + deckId);
      return d;
    }

    function syncFxTempo() {
      if (!fx || typeof fx.setBpm !== 'function') return;
      const m = getMasterState();
      if (m && Number.isFinite(m.masterBpm) && m.masterBpm > 0) {
        fx.setBpm(m.masterBpm);
      }
    }

    function syncFxTailHygiene(atTime) {
      if (!fx || typeof fx.setTailsDamped !== 'function') return;
      const anyPlaying = decks.A.playing || decks.B.playing;
      fx.setTailsDamped(muted || !anyPlaying, atTime !== undefined ? { when: atTime } : undefined);
    }

    function notifyMix() {
      syncFxTempo();
      if (onMixChange) onMixChange(getMixState());
    }

    function notify(deck) {
      if (onDeckChange) onDeckChange(deck.id, snapshotDeck(deck));
    }

    function notifyAll() {
      notify(decks.A);
      notify(decks.B);
      notifyMix();
    }

    function evaluateRate(deck, atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      if (!deck.playing) return deck.playbackRate;
      const seg = deck.rateSegment;
      if (!seg || t <= seg.t0) return seg ? seg.r0 : deck.playbackRate;
      if (seg.t1 <= seg.t0 || t >= seg.t1) return seg.r1;
      const frac = (t - seg.t0) / (seg.t1 - seg.t0);
      return seg.r0 + (seg.r1 - seg.r0) * frac;
    }

    function computePositionUnwrapped(deck, atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      if (!deck.buffer || deck.duration <= 0) return 0;
      if (!deck.playing) return clamp(deck.offset, 0, deck.duration);
      const seg = deck.rateSegment;
      if (t <= deck.posAnchorTime) return deck.posAnchorOffset;

      let elapsed = 0;
      if (!seg || seg.t1 <= seg.t0) {
        const rate = seg ? seg.r1 : deck.playbackRate;
        elapsed = (t - deck.posAnchorTime) * rate;
      } else if (t <= seg.t1) {
        const dt = t - seg.t0;
        const rAtT = evaluateRate(deck, t);
        elapsed = 0.5 * (seg.r0 + rAtT) * dt;
      } else {
        const rampArea = 0.5 * (seg.r0 + seg.r1) * (seg.t1 - seg.t0);
        const postArea = seg.r1 * (t - seg.t1);
        elapsed = rampArea + postArea;
      }
      return deck.posAnchorOffset + elapsed;
    }

    function computePosition(deck, atTime) {
      if (!deck.buffer || deck.duration <= 0) return 0;
      const raw = computePositionUnwrapped(deck, atTime);
      if (!deck.playing) return clamp(raw, 0, deck.duration);
      if (deck.loop) {
        return ((raw % deck.duration) + deck.duration) % deck.duration;
      }
      return clamp(raw, 0, deck.duration);
    }

    function commitRateChange(deck, targetRate, now, rampSec) {
      const curPos = computePosition(deck, now);
      const curRate = evaluateRate(deck, now);
      const dur = Math.max(0, rampSec || 0);

      deck.posAnchorTime = now;
      deck.posAnchorOffset = curPos;
      deck.offset = curPos;
      deck.rateSegment = { t0: now, t1: now + dur, r0: curRate, r1: targetRate };
      deck.playbackRate = dur > 0 ? curRate : targetRate;
      deck.targetPlaybackRate = targetRate;

      if (deck.source && deck.source.playbackRate) {
        const p = deck.source.playbackRate;
        if (typeof p.cancelScheduledValues === 'function') {
          p.cancelScheduledValues(now);
        }
        if (typeof p.setValueAtTime === 'function') {
          p.setValueAtTime(curRate, now);
        } else {
          p.value = curRate;
        }
        if (dur > 0 && typeof p.linearRampToValueAtTime === 'function') {
          p.linearRampToValueAtTime(targetRate, now + dur);
        } else if (typeof p.setValueAtTime === 'function') {
          p.setValueAtTime(targetRate, now);
        } else {
          p.value = targetRate;
        }
      }
    }

    function isDualPlaying() {
      return decks.A.playing && decks.B.playing;
    }

    function isReturningActive(deck, atTime) {
      if (!deck.returningToNative || !deck.playing) return false;
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      return deck.rateSegment && t < deck.rateSegment.t1;
    }

    function getMasterState(atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      const dual = isDualPlaying();
      const master = masterDeckId ? decks[masterDeckId] : null;
      let masterBpm = null;
      if (dual && lockedMasterBpm !== null) {
        masterBpm = lockedMasterBpm;
      } else if (master && master.playing && master.bpm) {
        masterBpm = master.bpm * evaluateRate(master, t);
      } else if (master && master.bpm) {
        masterBpm = master.bpm;
      }
      return {
        masterDeck: masterDeckId,
        masterBpm,
        locked: dual && masterBpm !== null,
        returningToNative: !!(master && isReturningActive(master, t)),
      };
    }

    function resolveSyncFor(deck, targetMasterBpm) {
      if (BG && typeof BG.resolveSyncRate === 'function') {
        return BG.resolveSyncRate(deck.bpm, targetMasterBpm);
      }
      const rate = deck.bpm && targetMasterBpm ? clamp(targetMasterBpm / deck.bpm, 0.8, 1.2) : 1.0;
      return {
        rate,
        rawRate: deck.bpm && targetMasterBpm ? targetMasterBpm / deck.bpm : 1.0,
        octave: 1,
        foldedBpm: deck.bpm,
        effectiveBpm: deck.bpm ? deck.bpm * rate : null,
        clamped: false,
        withinBand: true,
      };
    }

    function lockMasterAt(now) {
      if (!masterDeckId) return null;
      const master = decks[masterDeckId];
      if (!master || !master.playing) return null;
      const curRate = evaluateRate(master, now);
      if (master.returningToNative || (master.rateSegment && master.rateSegment.t1 > now)) {
        commitRateChange(master, curRate, now, 0);
      }
      master.returningToNative = false;
      lockedMasterBpm = master.bpm ? master.bpm * curRate : null;
      return lockedMasterBpm;
    }

    function stopSource(deck, now, fadeSec) {
      const src = deck.source;
      const srcGain = deck.sourceGain;
      deck.source = null;
      deck.sourceGain = null;
      if (!src) return;
      src.onended = null;
      const dur = fadeSec !== undefined ? Math.max(0.005, fadeSec) : RAMP_SEC;
      try {
        hold(deck.gainNode.gain, now);
        rampTo(deck.gainNode.gain, 0, now + dur);
        if (srcGain && srcGain.gain) {
          hold(srcGain.gain, now);
          rampTo(srcGain.gain, 0, now + dur);
        }
      } catch (_) {}
      try {
        src.stop(now + dur + 0.002);
      } catch (_) {}
    }

    function scheduleFilterRamp(deck, targetHz, startAt, rampSec) {
      const clampedHz = Math.max(10, targetHz);
      const fromHz = Math.max(10, deck.targetFilterHz || EQ_FULL_HZ);
      deck.targetFilterHz = clampedHz;
      const p = deck.filterNode && deck.filterNode.frequency;
      if (!p) return;
      if (typeof p.cancelAndHoldAtTime === 'function') {
        p.cancelAndHoldAtTime(startAt);
      } else {
        if (typeof p.cancelScheduledValues === 'function') p.cancelScheduledValues(startAt);
        if (typeof p.setValueAtTime === 'function') p.setValueAtTime(fromHz, startAt);
      }
      const dur = Math.max(0, rampSec || 0);
      if (dur > 0 && typeof p.exponentialRampToValueAtTime === 'function') {
        p.exponentialRampToValueAtTime(clampedHz, startAt + dur);
      } else if (dur > 0 && typeof p.linearRampToValueAtTime === 'function') {
        p.linearRampToValueAtTime(clampedHz, startAt + dur);
      } else if (typeof p.setValueAtTime === 'function') {
        p.setValueAtTime(clampedHz, startAt);
      } else {
        p.value = clampedHz;
      }
    }

    function bassSwap(swapOpts) {
      const so = swapOpts || {};
      const oldPrimary = decks[primaryDeckId];
      const newPrimary = decks[secondaryDeckId()];
      if (!oldPrimary.playing || !newPrimary.playing) {
        return { ok: false, action: 'bass_swap', reason: 'both_decks_must_be_playing', stage: mixStage };
      }

      const now = ctx.currentTime;
      const baseTime = newPrimary.pendingStartAt && newPrimary.pendingStartAt > now
        ? newPrimary.pendingStartAt
        : now;
      const quantize = so.quantize === 'bar' || so.quantize === 'beat' ? so.quantize : defaultQuantize;
      const q = getNextQuantizedTime(oldPrimary.id, quantize, baseTime);
      const when = so.when !== undefined
        ? Math.max(baseTime, so.when)
        : (q && q.ctxTime !== null ? q.ctxTime : baseTime);

      // Keep Master BPM strictly locked across both concurrently playing decks
      if (lockedMasterBpm === null) {
        lockMasterAt(now);
      }

      // If incoming deck was fading out from a prior Clear Old, rescue it cleanly
      rescueFadingDeck(newPrimary, now);

      // Smooth, click-free filter handoff at quantized `when`
      scheduleFilterRamp(newPrimary, EQ_FULL_HZ, when, SWAP_RAMP_SEC);
      scheduleFilterRamp(oldPrimary, EQ_AIR_OUT_HZ, when, SWAP_RAMP_SEC);

      newPrimary.eqMode = 'full';
      oldPrimary.eqMode = 'air';
      oldPrimary.fadingOut = false;
      oldPrimary.fadeEndTime = null;

      // Rotate roles: incoming becomes new Primary/Master, previous Primary becomes outgoing air Secondary
      primaryDeckId = newPrimary.id;
      masterDeckId = newPrimary.id;
      if (focusedDeckId === oldPrimary.id) {
        focusedDeckId = newPrimary.id;
      }
      mixStage = 'swapped';

      const ev = {
        ok: true,
        action: 'bass_swap',
        stage: mixStage,
        from: oldPrimary.id,
        to: newPrimary.id,
        primary: newPrimary.id,
        secondary: oldPrimary.id,
        when,
        delaySec: Math.max(0, when - now),
        masterBpm: lockedMasterBpm || getMasterState(now).masterBpm,
      };

      notifyAll();
      if (onBassSwap) onBassSwap(ev);
      return ev;
    }

    function clearOld(clearOpts) {
      const co = clearOpts || {};
      const outgoing = decks[secondaryDeckId()];
      if (!outgoing.playing || !outgoing.source) {
        return { ok: false, action: 'clear_old', reason: 'outgoing_not_playing', stage: mixStage };
      }
      if (outgoing.fadingOut) {
        return {
          ok: true,
          action: 'clear_old',
          alreadyFading: true,
          deckId: outgoing.id,
          stage: mixStage,
          fadeEndTime: outgoing.fadeEndTime,
        };
      }

      const now = ctx.currentTime;
      const primary = decks[primaryDeckId];
      const quantize = co.quantize === 'bar' || co.quantize === 'beat' ? co.quantize : defaultQuantize;
      let startAt = now;
      if (co.when !== undefined) {
        startAt = Math.max(now, co.when);
      } else if (!co.immediate) {
        const refDeck = primary && primary.playing ? primary : outgoing;
        const q = getNextQuantizedTime(refDeck.id, quantize, now);
        if (q && q.ctxTime !== null) {
          startAt = Math.max(now, q.ctxTime);
        }
      }
      const bars = clamp(co.bars !== undefined ? co.bars : defaultClearBars, 2, 4);
      const refBpm = getMasterState(now).masterBpm || outgoing.bpm || 120;
      const barSec = (60 / refBpm) * 4;
      const fadeDurationSec = bars * barSec;
      const fadeEndTime = startAt + fadeDurationSec;

      outgoing.fadingOut = true;
      outgoing.fadeEndTime = fadeEndTime;

      try {
        hold(outgoing.gainNode.gain, startAt);
        rampTo(outgoing.gainNode.gain, 0, fadeEndTime);
      } catch (_) {}
      try {
        outgoing.source.stop(fadeEndTime + 0.005);
      } catch (_) {}

      notifyAll();
      return {
        ok: true,
        action: 'clear_old',
        stage: mixStage,
        deckId: outgoing.id,
        primary: primaryDeckId,
        secondary: outgoing.id,
        bars,
        fadeDurationSec,
        fadeStartTime: startAt,
        fadeEndTime,
        delaySec: Math.max(0, startAt - now),
        quantized: !co.immediate && co.when === undefined,
      };
    }

    function advanceMixStage(opts) {
      const pri = decks[primaryDeckId];
      const sec = decks[secondaryDeckId()];
      if (!pri.playing && !sec.playing) {
        if (pri.buffer) {
          play(pri.id);
          return {
            ok: true,
            action: 'play',
            stage: mixStage,
            deckId: pri.id,
            primary: primaryDeckId,
            secondary: secondaryDeckId(),
          };
        }
        if (sec.buffer) {
          play(sec.id);
          return {
            ok: true,
            action: 'play',
            stage: mixStage,
            deckId: sec.id,
            primary: primaryDeckId,
            secondary: secondaryDeckId(),
          };
        }
        return { ok: false, action: 'none', reason: 'no_track_loaded', stage: mixStage };
      }

      if (mixStage === 'solo') {
        if (pri.playing && sec.playing) {
          mixStage = 'layered';
          return bassSwap(opts);
        }
        return layerIn(opts);
      }
      if (mixStage === 'layered') {
        return bassSwap(opts);
      }
      if (mixStage === 'swapped') {
        return clearOld(opts);
      }
      return { ok: false, action: 'none', reason: 'invalid_stage', stage: mixStage };
    }

    function muteDeck(deckId, mutedVal) {
      const deck = getDeck(deckId);
      const next = !!mutedVal;
      deck.deckMuted = next;
      const now = ctx.currentTime;
      if (deck.playing && !deck.fadingOut) {
        const t0 = deck.pendingStartAt && deck.pendingStartAt > now ? deck.pendingStartAt : now;
        try {
          hold(deck.gainNode.gain, t0);
          rampTo(deck.gainNode.gain, next ? 0 : 1, t0 + RAMP_SEC);
        } catch (_) {}
      }
      notify(deck);
      return deck.deckMuted;
    }

    function toggleMuteDeck(deckId) {
      const deck = getDeck(deckId);
      return muteDeck(deck.id, !deck.deckMuted);
    }

    function stopDeck(deckId) {
      return stop(deckId);
    }

    function rescueFadingDeck(deck, now) {
      if (!deck.fadingOut) return;
      deck.fadingOut = false;
      deck.fadeEndTime = null;
      const targetGain = deck.deckMuted ? 0 : 1;
      try {
        hold(deck.gainNode.gain, now);
        rampTo(deck.gainNode.gain, targetGain, now + SWAP_RAMP_SEC);
      } catch (_) {}
      crossfadeRestartDeck(deck, computePosition(deck, now), now);
    }

    function resetStoppedTransport(deck, now, nextOffset) {
      deck.playing = false;
      deck.fadingOut = false;
      deck.fadeEndTime = null;
      deck.pendingStartAt = null;
      deck.eqMode = 'queued';
      if (nextOffset !== undefined) deck.offset = nextOffset;
      deck.playbackRate = 1;
      deck.targetPlaybackRate = 1;
      deck.rateSegment = { t0: now, t1: now, r0: 1, r1: 1 };
      deck.returningToNative = false;
      if (deck.metronome) {
        deck.metronome = false;
        deck.lastMetronomeBeatIndex = null;
        syncMetronomeTimer();
      }
    }

    function attachOnEnded(deck, src) {
      src.onended = () => {
        if (deck.source !== src) return;
        const endNow = ctx.currentTime;
        deck.source = null;
        deck.sourceGain = null;
        resetStoppedTransport(deck, endNow, 0);
        handleDeckStopped(deck, endNow);
        notifyAll();
      };
    }

    function normalizePhasePreservingPos(deck, rawPos, beatDur) {
      if (!deck.buffer || deck.duration <= 0) return 0;
      if (BG && typeof BG.normalizePhasePreservingPos === 'function') {
        return BG.normalizePhasePreservingPos(deck, rawPos, beatDur);
      }
      return clamp(rawPos, 0, Math.max(0, deck.duration - 0.005));
    }

    function crossfadeRestartDeck(deck, newPos, now) {
      const jumpAt = deck.pendingStartAt && deck.pendingStartAt > now ? deck.pendingStartAt : now;
      const curRate = evaluateRate(deck, jumpAt);
      const seg = deck.rateSegment;
      const remRamp = seg && seg.t1 > jumpAt ? seg.t1 - jumpAt : 0;
      const targetRate = remRamp > 0 ? seg.r1 : curRate;

      const oldSrc = deck.source;
      const oldSrcGain = deck.sourceGain;
      if (oldSrc) {
        oldSrc.onended = null;
        if (oldSrcGain && oldSrcGain.gain) {
          try {
            hold(oldSrcGain.gain, jumpAt);
            rampTo(oldSrcGain.gain, 0, jumpAt + JUMP_XFADE_SEC);
          } catch (_) {}
        }
        try {
          oldSrc.stop(jumpAt + JUMP_XFADE_SEC + 0.002);
        } catch (_) {}
      }

      const src = ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.loop = deck.loop;
      if (deck.loop) {
        src.loopStart = 0;
        src.loopEnd = deck.duration;
      }
      if (src.playbackRate) {
        if (typeof src.playbackRate.setValueAtTime === 'function') {
          src.playbackRate.setValueAtTime(curRate, jumpAt);
          if (remRamp > 0 && typeof src.playbackRate.linearRampToValueAtTime === 'function') {
            src.playbackRate.linearRampToValueAtTime(targetRate, jumpAt + remRamp);
          }
        } else {
          src.playbackRate.value = curRate;
        }
      }

      const srcGain = ctx.createGain();
      if (jumpAt <= now) {
        if (typeof srcGain.gain.setValueAtTime === 'function') {
          srcGain.gain.setValueAtTime(0, jumpAt);
        } else {
          srcGain.gain.value = 0;
        }
        rampTo(srcGain.gain, 1, jumpAt + JUMP_XFADE_SEC);
      } else {
        srcGain.gain.value = 1;
      }

      src.connect(srcGain);
      srcGain.connect(deck.gainNode);

      deck.source = src;
      deck.sourceGain = srcGain;
      deck.offset = newPos;
      deck.posAnchorTime = jumpAt;
      deck.posAnchorOffset = newPos;
      deck.playbackRate = curRate;
      deck.targetPlaybackRate = targetRate;
      deck.rateSegment = { t0: jumpAt, t1: jumpAt + remRamp, r0: curRate, r1: targetRate };

      attachOnEnded(deck, src);
      src.start(jumpAt, newPos);
      if (deck.fadingOut && deck.fadeEndTime && deck.fadeEndTime > jumpAt) {
        try {
          src.stop(deck.fadeEndTime + 0.005);
        } catch (_) {}
      }
    }

    function beatJump(beats, deckId, jumpOpts) {
      const deck = getDeck(deckId || focusedDeckId);
      if (!deck.buffer || deck.duration <= 0) {
        return { ok: false, deckId: deck.id, reason: 'no_track_loaded' };
      }
      if (!Number.isFinite(beats) || beats === 0) {
        return { ok: false, deckId: deck.id, reason: 'invalid_beats' };
      }
      const now = ctx.currentTime;
      const beatDur = deck.bpm && deck.bpm > 0 ? 60 / deck.bpm : 0.5;
      const evalAt = deck.playing && deck.pendingStartAt && deck.pendingStartAt > now
        ? deck.pendingStartAt
        : now;
      const curPos = deck.playing ? computePosition(deck, evalAt) : deck.offset;
      const rawPos = curPos + beats * beatDur;
      const newPos = normalizePhasePreservingPos(deck, rawPos, beatDur);

      if (deck.playing) {
        crossfadeRestartDeck(deck, newPos, now);
      } else {
        deck.offset = newPos;
        deck.posAnchorOffset = newPos;
      }

      notify(deck);
      return {
        ok: true,
        deckId: deck.id,
        beats,
        from: curPos,
        position: newPos,
        quantized: !(jumpOpts && jumpOpts.quantize === false),
      };
    }

    function barJump(bars, deckId, jumpOpts) {
      const deck = getDeck(deckId || focusedDeckId);
      if (!Number.isFinite(bars) || bars === 0) {
        return { ok: false, deckId: deck.id, reason: 'invalid_bars' };
      }
      const res = beatJump(bars * BEATS_PER_BAR, deck.id, jumpOpts);
      if (!res.ok) return res;
      return Object.assign({}, res, { bars });
    }

    function seekTo(targetSec, deckId, seekOpts) {
      const deck = getDeck(deckId || focusedDeckId);
      if (!deck.buffer || deck.duration <= 0) {
        return { ok: false, deckId: deck.id, reason: 'no_track_loaded' };
      }
      if (!Number.isFinite(targetSec)) {
        return { ok: false, deckId: deck.id, reason: 'invalid_target' };
      }
      const so = seekOpts || {};
      const quantize = so.quantize !== false;
      const now = ctx.currentTime;
      const evalAt = deck.playing && deck.pendingStartAt && deck.pendingStartAt > now
        ? deck.pendingStartAt
        : now;
      const curPos = deck.playing ? computePosition(deck, evalAt) : deck.offset;
      const newPos = BG && typeof BG.quantizeSeekPosition === 'function'
        ? BG.quantizeSeekPosition(targetSec, deck, {
            quantize,
            barLock: !!so.barLock,
            currentPosition: curPos,
          })
        : clamp(targetSec, 0, Math.max(0, deck.duration - 0.005));

      if (deck.playing) {
        crossfadeRestartDeck(deck, newPos, now);
      } else {
        deck.offset = newPos;
        deck.posAnchorOffset = newPos;
      }

      notify(deck);
      return {
        ok: true,
        deckId: deck.id,
        target: targetSec,
        position: newPos,
        quantized: quantize,
      };
    }

    function computePhaseAlignedOffset(deck, targetBeatInBar) {
      if (!deck.buffer || deck.duration <= 0) return 0;
      const base = deck.offset >= deck.duration ? 0 : Math.max(0, deck.offset);
      if (!deck.bpm || deck.bpm <= 0) return base;
      const beatDur = 60 / deck.bpm;
      const barDur = beatDur * 4;
      const m = ((targetBeatInBar % 4) + 4) % 4;
      const anchor = deck.downbeat + m * beatDur;
      // Find nearest bar-aligned beat k such that anchor + k * barDur is closest to base and inside [0, duration)
      let k = Math.round((base - anchor) / barDur);
      let pos = anchor + k * barDur;
      while (pos < 0) pos += barDur;
      while (pos >= deck.duration && pos - barDur >= 0) pos -= barDur;
      if (pos >= deck.duration) {
        // Track shorter than one bar: fall back to nearest beat inside [0, duration)
        pos = ((anchor % beatDur) + beatDur) % beatDur;
        if (pos >= deck.duration) pos = 0;
      }
      return pos;
    }

    function handleDeckStopped(stoppedDeck, now) {
      const other = otherDeck(stoppedDeck);
      mixStage = 'solo';
      if (other.playing) {
        const prevPri = primaryDeckId;
        primaryDeckId = other.id;
        if (focusedDeckId === prevPri && prevPri !== other.id) {
          focusedDeckId = other.id;
        }
        rescueFadingDeck(other, now);
        if (other.eqMode !== 'full' || other.targetFilterHz !== EQ_FULL_HZ) {
          scheduleFilterRamp(other, EQ_FULL_HZ, now, SWAP_RAMP_SEC);
          other.eqMode = 'full';
        }
        masterDeckId = other.id;
        lockedMasterBpm = null;
        // Solo native-BPM return glide is wired cleanly in handleSoloReturn
        handleSoloReturn(other, now);
        notifyAll();
      } else {
        masterDeckId = null;
        lockedMasterBpm = null;
        syncFxTailHygiene(now);
        notifyMix();
      }
    }

    function handleSoloReturn(soloDeck, now) {
      const curRate = evaluateRate(soloDeck, now);
      const minRate = BG ? BG.MIN_RATE : 0.8;
      const maxRate = BG ? BG.MAX_RATE : 1.2;
      const inBand = curRate >= minRate - 1e-6 && curRate <= maxRate + 1e-6;
      if (inBand && Math.abs(curRate - 1.0) > 1e-5) {
        soloDeck.returningToNative = true;
        soloDeck.syncOctave = 1;
        soloDeck.syncClamped = false;
        soloDeck.withinSyncBand = true;
        commitRateChange(soloDeck, 1.0, now, nativeReturnSec);
      } else {
        soloDeck.returningToNative = false;
      }
    }

    function readFilterHz(deck, atTime) {
      const p = deck.filterNode && deck.filterNode.frequency;
      if (!p) return deck.targetFilterHz;
      if (typeof p.valueAt === 'function') {
        return p.valueAt(atTime !== undefined ? atTime : ctx.currentTime);
      }
      return Number.isFinite(p.value) ? p.value : deck.targetFilterHz;
    }

    function computeNextStageAction() {
      const pri = decks[primaryDeckId];
      const sec = decks[secondaryDeckId()];
      if (!pri.playing && !sec.playing) {
        if (pri.buffer) return { action: 'play', label: 'Start Deck ' + pri.id };
        if (sec.buffer) return { action: 'play', label: 'Start Deck ' + sec.id };
        return { action: 'none', label: 'Load Track' };
      }
      if (mixStage === 'solo') {
        if (pri.playing && sec.playing) return { action: 'bass_swap', label: 'Bass Swap → ' + sec.id };
        if (!sec.buffer) return { action: 'none', label: 'Load Deck ' + sec.id };
        return { action: 'layer_in', label: 'Layer In ' + sec.id };
      }
      if (mixStage === 'layered') {
        return { action: 'bass_swap', label: 'Bass Swap → ' + sec.id };
      }
      if (mixStage === 'swapped') {
        if (sec.fadingOut) return { action: 'clearing', label: 'Clearing ' + sec.id + '…' };
        return { action: 'clear_old', label: 'Clear Old ' + sec.id };
      }
      return { action: 'none', label: 'Idle' };
    }

    function getMixState(atTime) {
      const secId = secondaryDeckId();
      const next = computeNextStageAction();
      let fadingOutDeck = null;
      if (decks.A.fadingOut) fadingOutDeck = 'A';
      else if (decks.B.fadingOut) fadingOutDeck = 'B';
      return {
        stage: mixStage,
        primary: primaryDeckId,
        secondary: secId,
        focused: focusedDeckId,
        fadingOutDeck,
        nextAction: next.action,
        nextActionLabel: next.label,
        quantizeMode: defaultQuantize,
        master: getMasterState(atTime),
      };
    }

    function setQuantizeMode(mode) {
      defaultQuantize = mode === 'bar' ? 'bar' : 'beat';
      notifyMix();
      return defaultQuantize;
    }

    function getQuantizeMode() {
      return defaultQuantize;
    }

    function setFocusedDeck(deckId) {
      const deck = getDeck(deckId);
      focusedDeckId = deck.id;
      notifyAll();
      return focusedDeckId;
    }

    function computeGridStatus(deck) {
      if (!deck || !deck.buffer || !deck.bpm) return 'none';
      if (BG && typeof BG.classifyGridStatus === 'function') {
        return BG.classifyGridStatus({
          bpm: deck.bpm,
          confidence: deck.confidence,
          downbeatConfidence: deck.downbeatConfidence,
          tempoDrift: deck.tempoDrift,
          gridVerified: deck.gridVerified,
        });
      }
      if (deck.gridVerified) return 'verified';
      return 'ok';
    }

    function snapshotDeck(deck, atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      const rate = evaluateRate(deck, t);
      const effectiveBpm = deck.bpm ? deck.bpm * rate : null;
      const foldedBpm = deck.bpm ? deck.bpm * deck.syncOctave : null;
      const role = deck.id === primaryDeckId ? 'primary' : 'secondary';
      const eqMode = deck.playing ? deck.eqMode : 'queued';
      return {
        id: deck.id,
        name: deck.name,
        role,
        focused: focusedDeckId === deck.id,
        eqMode,
        filterHz: readFilterHz(deck, t),
        targetFilterHz: deck.targetFilterHz,
        deckMuted: deck.deckMuted,
        fadingOut: deck.fadingOut,
        fadeEndTime: deck.fadeEndTime,
        pendingStartAt: deck.pendingStartAt,
        bpm: deck.bpm,
        nativeBpm: deck.bpm,
        effectiveBpm,
        foldedBpm,
        downbeat: deck.downbeat,
        beatPhase: deck.beatPhase,
        beatgrid: deck.beatgrid,
        peaks: deck.peaks,
        confidence: deck.confidence,
        downbeatConfidence: deck.downbeatConfidence,
        barScores: deck.barScores ? deck.barScores.slice() : [0.25, 0.25, 0.25, 0.25],
        tempoDrift: deck.tempoDrift,
        driftMs: deck.driftMs,
        firstActiveBarSec: deck.firstActiveBarSec,
        fingerprint: deck.fingerprint,
        gridVerified: deck.gridVerified,
        gridStatus: computeGridStatus(deck),
        metronome: deck.metronome,
        duration: deck.duration,
        loaded: !!deck.buffer,
        loading: deck.loading,
        analyzing: deck.analyzing,
        playing: deck.playing,
        loop: deck.loop,
        offset: computePosition(deck, t),
        playbackRate: rate,
        targetPlaybackRate: deck.targetPlaybackRate,
        syncOctave: deck.syncOctave,
        syncClamped: deck.syncClamped,
        withinSyncBand: deck.withinSyncBand,
        returningToNative: isReturningActive(deck, t),
        isMaster: masterDeckId === deck.id && deck.playing,
      };
    }

    function applyBeatgridData(deck, grid) {
      if (!grid) return;
      deck.beatgrid = grid;
      deck.bpm = Number.isFinite(grid.bpm) && grid.bpm > 0 ? grid.bpm : deck.bpm;
      deck.downbeat = Number.isFinite(grid.downbeat) ? grid.downbeat : 0;
      deck.beatPhase = Number.isFinite(grid.beatPhase)
        ? grid.beatPhase
        : (deck.bpm ? ((deck.downbeat % (60 / deck.bpm)) + (60 / deck.bpm)) % (60 / deck.bpm) : 0);
      deck.peaks = grid.peaks || deck.peaks;
      if (Number.isFinite(grid.confidence)) deck.confidence = grid.confidence;
      if (Number.isFinite(grid.downbeatConfidence)) deck.downbeatConfidence = grid.downbeatConfidence;
      if (Array.isArray(grid.barScores) && grid.barScores.length === 4) deck.barScores = grid.barScores.slice();
      if (typeof grid.tempoDrift === 'boolean') deck.tempoDrift = grid.tempoDrift;
      if (Number.isFinite(grid.driftMs)) deck.driftMs = grid.driftMs;
      if (Number.isFinite(grid.firstActiveBarSec)) deck.firstActiveBarSec = grid.firstActiveBarSec;
      if (typeof grid.fingerprint === 'string' && grid.fingerprint) deck.fingerprint = grid.fingerprint;
    }

    function loadBuffer(deckId, buffer, meta) {
      const deck = getDeck(deckId);
      const m = meta || {};
      const now = ctx.currentTime;
      const wasPlaying = deck.playing;
      if (deck.playing || deck.source) {
        deck.playing = false;
        stopSource(deck, now, REPLACE_FADE_SEC);
      }
      deck.fadingOut = false;
      deck.fadeEndTime = null;
      deck.pendingStartAt = null;
      deck.eqMode = 'queued';
      deck.targetFilterHz = EQ_FULL_HZ;
      if (deck.filterNode && deck.filterNode.frequency) {
        const fp = deck.filterNode.frequency;
        const resetAt = wasPlaying ? now + REPLACE_FADE_SEC + 0.005 : now;
        hold(fp, now);
        if (typeof fp.setValueAtTime === 'function') {
          fp.setValueAtTime(EQ_FULL_HZ, resetAt);
        } else {
          fp.value = EQ_FULL_HZ;
        }
      }
      deck.loadGen++;
      deck.buffer = buffer || null;
      deck.name = m.name || (buffer ? 'Untitled Track' : '');
      deck.bpm = m.bpm !== undefined ? m.bpm : null;
      deck.downbeat = m.downbeat !== undefined ? m.downbeat : 0;
      deck.beatPhase = deck.bpm ? ((deck.downbeat % (60 / deck.bpm)) + (60 / deck.bpm)) % (60 / deck.bpm) : 0;
      deck.beatgrid = null;
      deck.peaks = null;
      deck.confidence = m.confidence !== undefined ? m.confidence : (m.bpm ? 1 : 0);
      deck.downbeatConfidence = m.downbeatConfidence !== undefined ? m.downbeatConfidence : (m.bpm ? 1 : 0);
      deck.barScores = [0.25, 0.25, 0.25, 0.25];
      deck.tempoDrift = false;
      deck.driftMs = 0;
      deck.firstActiveBarSec = deck.downbeat;
      deck.fingerprint = typeof m.fingerprint === 'string'
        ? m.fingerprint
        : (buffer && BG && typeof BG.computeAudioFingerprint === 'function' ? BG.computeAudioFingerprint(buffer) : '');
      deck.gridVerified = !!m.gridVerified;
      if (deck.metronome) {
        deck.metronome = false;
        deck.lastMetronomeBeatIndex = null;
        syncMetronomeTimer();
      }
      deck.duration = buffer ? buffer.duration : 0;
      deck.offset = 0;
      deck.startedAt = 0;
      deck.posAnchorTime = 0;
      deck.posAnchorOffset = 0;
      deck.playbackRate = 1;
      deck.targetPlaybackRate = 1;
      deck.rateSegment = { t0: 0, t1: 0, r0: 1, r1: 1 };
      deck.syncOctave = 1;
      deck.syncClamped = false;
      deck.withinSyncBand = true;
      deck.returningToNative = false;
      deck.tapHistory = [];
      deck.loading = false;
      deck.analyzing = false;

      if (m.beatgrid) {
        applyBeatgridData(deck, m.beatgrid);
      } else if (m.analyze === true && buffer && BG && typeof BG.analyzeBuffer === 'function') {
        applyBeatgridData(deck, BG.analyzeBuffer(buffer));
      }

      if (wasPlaying) {
        handleDeckStopped(deck, now);
      } else {
        notifyMix();
      }
      notify(deck);
      return snapshotDeck(deck);
    }

    async function analyzeDeck(deckId, analyzeOpts) {
      const deck = getDeck(deckId);
      if (!deck.buffer || !BG || typeof BG.analyzeBufferAsync !== 'function') {
        return deck.beatgrid;
      }
      const gen = deck.loadGen;
      const buf = deck.buffer;
      deck.analyzing = true;
      notify(deck);
      try {
        const ao = Object.assign({}, analyzeOpts || {}, {
          isCancelled: () => gen !== deck.loadGen,
        });
        const grid = await BG.analyzeBufferAsync(buf, ao);
        if (gen !== deck.loadGen || !grid) return null;
        applyBeatgridData(deck, grid);
        deck.analyzing = false;
        reconcileSyncAfterBpmUpdate(deck, ctx.currentTime);
        notify(deck);
        return grid;
      } catch (err) {
        if (gen === deck.loadGen) {
          deck.analyzing = false;
          notify(deck);
        }
        throw err;
      }
    }

    async function loadBufferAsync(deckId, buffer, meta, analyzeOpts) {
      loadBuffer(deckId, buffer, meta);
      const grid = await analyzeDeck(deckId, analyzeOpts);
      return {
        deckId: getDeck(deckId).id,
        state: snapshotDeck(getDeck(deckId)),
        beatgrid: grid,
      };
    }

    async function loadFile(deckId, file, analyzeOpts) {
      const deck = getDeck(deckId);
      if (!isAudioFile(file)) {
        throw new Error('Unsupported file format: expected an audio file (MP3, WAV, OGG, FLAC).');
      }
      const gen = ++deck.loadGen;
      deck.loading = true;
      notify(deck);
      try {
        const arrayBuf = await file.arrayBuffer();
        const buffer = await ctx.decodeAudioData(arrayBuf);
        if (gen !== deck.loadGen) {
          return { deckId: deck.id, name: file.name, stale: true, buffer, beatgrid: null };
        }
        let grid = null;
        if (BG && typeof BG.analyzeBufferAsync === 'function') {
          deck.analyzing = true;
          notify(deck);
          const ao = Object.assign({}, analyzeOpts || {}, {
            isCancelled: () => gen !== deck.loadGen,
          });
          grid = await BG.analyzeBufferAsync(buffer, ao);
          if (gen !== deck.loadGen) {
            return { deckId: deck.id, name: file.name, stale: true, buffer, beatgrid: null };
          }
        }
        loadBuffer(deck.id, buffer, {
          name: file.name || 'Local Track',
          bpm: grid ? grid.bpm : null,
          downbeat: grid ? grid.downbeat : 0,
          beatgrid: grid,
        });
        return {
          deckId: deck.id,
          name: deck.name,
          duration: deck.duration,
          buffer,
          beatgrid: deck.beatgrid,
          stale: false,
        };
      } catch (err) {
        if (gen === deck.loadGen) {
          deck.loading = false;
          deck.analyzing = false;
          notify(deck);
        } else if (err && typeof err === 'object') {
          err.stale = true;
        }
        throw err;
      }
    }

    function reconcileSyncAfterBpmUpdate(deck, now) {
      if (!deck.playing) return;
      const other = otherDeck(deck);
      if (isDualPlaying()) {
        if (masterDeckId === deck.id) {
          // Master deck calibrated (e.g. ÷2 / ×2 / Tap): update locked Master BPM and re-sync secondary
          const curMasterRate = evaluateRate(deck, now);
          lockedMasterBpm = deck.bpm ? deck.bpm * curMasterRate : null;
          if (lockedMasterBpm && other.bpm) {
            const sync = resolveSyncFor(other, lockedMasterBpm);
            other.syncOctave = sync.octave;
            other.syncClamped = sync.clamped;
            other.withinSyncBand = sync.withinBand;
            other.returningToNative = false;
            commitRateChange(other, sync.rate, now, RATE_STEP_RAMP_SEC);
            notify(other);
          }
        } else {
          // Secondary deck calibrated: re-sync against locked Master BPM
          const mBpm = lockedMasterBpm || (other.bpm ? other.bpm * evaluateRate(other, now) : null);
          if (mBpm && deck.bpm) {
            const sync = resolveSyncFor(deck, mBpm);
            deck.syncOctave = sync.octave;
            deck.syncClamped = sync.clamped;
            deck.withinSyncBand = sync.withinBand;
            deck.returningToNative = false;
            commitRateChange(deck, sync.rate, now, RATE_STEP_RAMP_SEC);
          }
        }
      } else {
        masterDeckId = deck.id;
        lockedMasterBpm = null;
      }
    }

    function play(deckId, when, playOpts) {
      const deck = getDeck(deckId);
      if (!deck.buffer || deck.duration <= 0) return false;
      const now = ctx.currentTime;
      const startAt = when !== undefined ? Math.max(now, when) : now;
      if (deck.playing && deck.source) return true;

      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }

      const po = playOpts || {};
      const loop = po.loop !== undefined ? po.loop : deck.loop;
      deck.loop = loop;

      const other = otherDeck(deck);
      let initialRate = 1.0;

      if (other.playing) {
        // Other deck is already playing -> keep it as Master and strictly lock Master BPM
        if (!masterDeckId || !decks[masterDeckId].playing) {
          masterDeckId = other.id;
        }
        if (mixStage === 'solo') {
          primaryDeckId = other.id;
          mixStage = 'layered';
        }
        const mBpm = lockMasterAt(startAt);
        if (mBpm && deck.bpm) {
          const sync = resolveSyncFor(deck, mBpm);
          initialRate = sync.rate;
          deck.syncOctave = sync.octave;
          deck.syncClamped = sync.clamped;
          deck.withinSyncBand = sync.withinBand;
        } else {
          deck.syncOctave = 1;
          deck.syncClamped = false;
          deck.withinSyncBand = true;
        }
        deck.returningToNative = false;
      } else {
        // Solo start -> this deck becomes Primary / Master at native speed 1.0
        const prevPri = primaryDeckId;
        primaryDeckId = deck.id;
        if (focusedDeckId === prevPri) focusedDeckId = deck.id;
        mixStage = 'solo';
        masterDeckId = deck.id;
        lockedMasterBpm = null;
        initialRate = 1.0;
        deck.syncOctave = 1;
        deck.syncClamped = false;
        deck.withinSyncBand = true;
        deck.returningToNative = false;
      }

      const targetEqMode = po.eqMode || 'full';
      const targetHz = po.filterHz !== undefined
        ? po.filterHz
        : (targetEqMode === 'layer' ? EQ_LAYER_IN_HZ : targetEqMode === 'air' ? EQ_AIR_OUT_HZ : EQ_FULL_HZ);
      deck.eqMode = targetEqMode;
      deck.targetFilterHz = targetHz;
      deck.fadingOut = false;
      deck.fadeEndTime = null;
      deck.pendingStartAt = startAt > now ? startAt : null;
      if (deck.filterNode && deck.filterNode.frequency) {
        const fp = deck.filterNode.frequency;
        if (typeof fp.cancelScheduledValues === 'function') fp.cancelScheduledValues(now);
        if (typeof fp.setValueAtTime === 'function') fp.setValueAtTime(targetHz, now);
        else fp.value = targetHz;
      }

      const src = ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.loop = loop;
      if (loop) {
        src.loopStart = 0;
        src.loopEnd = deck.duration;
      }
      if (src.playbackRate && typeof src.playbackRate.setValueAtTime === 'function') {
        src.playbackRate.setValueAtTime(initialRate, startAt);
      } else if (src.playbackRate) {
        src.playbackRate.value = initialRate;
      }
      const srcGain = ctx.createGain();
      srcGain.gain.value = 1;
      src.connect(srcGain);
      srcGain.connect(deck.gainNode);

      const rawOffset = po.offset !== undefined ? po.offset : deck.offset;
      const startOffset = rawOffset >= deck.duration ? 0 : Math.max(0, rawOffset);
      deck.offset = startOffset;
      deck.startedAt = startAt;
      deck.posAnchorTime = startAt;
      deck.posAnchorOffset = startOffset;
      deck.playbackRate = initialRate;
      deck.targetPlaybackRate = initialRate;
      deck.rateSegment = { t0: startAt, t1: startAt, r0: initialRate, r1: initialRate };
      deck.playing = true;
      deck.source = src;
      deck.sourceGain = srcGain;

      const targetGain = deck.deckMuted ? 0 : 1;
      hold(deck.gainNode.gain, now);
      if (typeof deck.gainNode.gain.setValueAtTime === 'function') {
        deck.gainNode.gain.setValueAtTime(0, now);
        if (startAt > now) {
          deck.gainNode.gain.setValueAtTime(0, startAt);
        }
      } else {
        deck.gainNode.gain.value = 0;
      }
      rampTo(deck.gainNode.gain, targetGain, startAt + RAMP_SEC);

      attachOnEnded(deck, src);

      src.start(startAt, startOffset);
      syncFxTailHygiene(now);
      notifyAll();
      return true;
    }

    function layerIn(layerOpts) {
      const lo = layerOpts || {};
      const pri = decks[primaryDeckId];
      const sec = decks[secondaryDeckId()];
      if (!pri.playing) {
        return { ok: false, action: 'layer_in', reason: 'primary_not_playing', stage: mixStage };
      }
      if (!sec.buffer || sec.duration <= 0) {
        return { ok: false, action: 'layer_in', reason: 'secondary_empty', stage: mixStage };
      }
      if (sec.playing) {
        return { ok: false, action: 'layer_in', reason: 'secondary_already_playing', stage: mixStage };
      }

      const now = ctx.currentTime;
      if (!masterDeckId || !decks[masterDeckId].playing) {
        masterDeckId = pri.id;
      }
      lockMasterAt(now);

      const quantize = lo.quantize === 'bar' || lo.quantize === 'beat' ? lo.quantize : defaultQuantize;
      const q = getNextQuantizedTime(pri.id, quantize, now);
      const when = lo.when !== undefined
        ? Math.max(now, lo.when)
        : (q && q.ctxTime !== null ? q.ctxTime : now);
      const targetBeatInBar = q ? ((q.beatIndex % 4) + 4) % 4 : 0;
      const alignedOffset = lo.offset !== undefined
        ? lo.offset
        : computePhaseAlignedOffset(sec, targetBeatInBar);

      mixStage = 'layered';
      play(sec.id, when, {
        eqMode: 'layer',
        filterHz: EQ_LAYER_IN_HZ,
        offset: alignedOffset,
      });

      return {
        ok: true,
        action: 'layer_in',
        stage: mixStage,
        deckId: sec.id,
        primary: pri.id,
        secondary: sec.id,
        when,
        offset: alignedOffset,
        filterHz: EQ_LAYER_IN_HZ,
      };
    }

    function pause(deckId) {
      const deck = getDeck(deckId);
      if (!deck.playing) return false;
      const now = ctx.currentTime;
      const curPos = computePosition(deck, now);
      resetStoppedTransport(deck, now, curPos);
      stopSource(deck, now);
      handleDeckStopped(deck, now);
      notify(deck);
      return true;
    }

    function stop(deckId) {
      const deck = getDeck(deckId);
      const now = ctx.currentTime;
      const wasPlaying = deck.playing;
      resetStoppedTransport(deck, now, 0);
      stopSource(deck, now);
      if (wasPlaying) {
        handleDeckStopped(deck, now);
      }
      notify(deck);
      return true;
    }

    function togglePlay(deckId) {
      const deck = getDeck(deckId);
      return deck.playing ? !pause(deck.id) : play(deck.id);
    }

    function setDeckBpm(deckId, newBpm, bpmOpts) {
      const deck = getDeck(deckId);
      if (!Number.isFinite(newBpm) || newBpm <= 0) return null;
      const bo = bpmOpts || {};
      const clamped = Math.round(clamp(newBpm, MIN_CALIBRATION_BPM, MAX_CALIBRATION_BPM) * 1000) / 1000;
      const prevBpm = deck.bpm;
      const beatDuration = 60 / clamped;
      const barDuration = beatDuration * 4;

      // Anchor grid around current playhead when seeking/playing past t = 0 so the beat under the playhead stays pinned
      const now = ctx.currentTime;
      const curPos = computePosition(deck, now);
      let nextDownbeat = ((deck.downbeat % barDuration) + barDuration) % barDuration;
      if (!bo.anchorZero && prevBpm && prevBpm > 0 && curPos > 0.05) {
        const prevBeatDur = 60 / prevBpm;
        const nearestOldIdx = Math.round((curPos - deck.downbeat) / prevBeatDur);
        const anchorSec = deck.downbeat + nearestOldIdx * prevBeatDur;
        const beatInBar = ((nearestOldIdx % 4) + 4) % 4;
        nextDownbeat = (((anchorSec - beatInBar * beatDuration) % barDuration) + barDuration) % barDuration;
      }

      deck.bpm = clamped;
      deck.downbeat = nextDownbeat;
      deck.beatPhase = ((deck.downbeat % beatDuration) + beatDuration) % beatDuration;
      deck.lastMetronomeBeatIndex = null;
      if (deck.beatgrid) {
        deck.beatgrid = Object.assign({}, deck.beatgrid, {
          bpm: clamped,
          beatDuration,
          downbeat: deck.downbeat,
          beatPhase: deck.beatPhase,
        });
      }
      reconcileSyncAfterBpmUpdate(deck, now);
      notify(deck);
      return deck.bpm;
    }

    function halfTempo(deckId) {
      const deck = getDeck(deckId);
      if (!deck.bpm) return null;
      return setDeckBpm(deck.id, deck.bpm * 0.5);
    }

    function doubleTempo(deckId) {
      const deck = getDeck(deckId);
      if (!deck.bpm) return null;
      return setDeckBpm(deck.id, deck.bpm * 2.0);
    }

    function tapTempo(deckId, timestampSec) {
      const deck = getDeck(deckId);
      const t = timestampSec !== undefined
        ? timestampSec
        : (ctx.currentTime > 0 || typeof performance === 'undefined'
            ? ctx.currentTime
            : performance.now() / 1000);
      if (!Number.isFinite(t)) return { bpm: deck.bpm, taps: deck.tapHistory.length, updated: false };

      if (deck.tapHistory.length > 0 && t - deck.tapHistory[deck.tapHistory.length - 1] > 2.5) {
        deck.tapHistory = [];
      }
      deck.tapHistory.push(t);
      if (deck.tapHistory.length > 8) {
        deck.tapHistory.shift();
      }

      const est = BG && typeof BG.tapTempoFromTimes === 'function'
        ? BG.tapTempoFromTimes(deck.tapHistory)
        : null;
      if (est !== null) {
        const bpm = setDeckBpm(deck.id, est);
        return { bpm, taps: deck.tapHistory.length, updated: true };
      }
      return { bpm: deck.bpm, taps: deck.tapHistory.length, updated: false };
    }

    function nudgeBeatPhase(deckId, deltaSec) {
      const deck = getDeck(deckId);
      if (!Number.isFinite(deltaSec)) return { downbeat: deck.downbeat, beatPhase: deck.beatPhase };
      const beatDuration = deck.bpm ? 60 / deck.bpm : 0.5;
      const barDuration = beatDuration * 4;
      deck.downbeat = (((deck.downbeat + deltaSec) % barDuration) + barDuration) % barDuration;
      deck.beatPhase = ((deck.downbeat % beatDuration) + beatDuration) % beatDuration;
      deck.lastMetronomeBeatIndex = null;
      if (deck.beatgrid) {
        deck.beatgrid = Object.assign({}, deck.beatgrid, {
          downbeat: deck.downbeat,
          beatPhase: deck.beatPhase,
        });
      }
      notify(deck);
      return { downbeat: deck.downbeat, beatPhase: deck.beatPhase };
    }

    function syncBeatgridMeta(deck) {
      if (!deck.beatgrid) return;
      const beatDuration = deck.bpm ? 60 / deck.bpm : 0.5;
      deck.beatgrid = Object.assign({}, deck.beatgrid, {
        bpm: deck.bpm,
        beatDuration,
        downbeat: deck.downbeat,
        beatPhase: deck.beatPhase,
        gridVerified: deck.gridVerified,
        gridStatus: computeGridStatus(deck),
      });
    }

    function shiftBar(deckId, deltaBeats, shiftOpts) {
      const deck = getDeck(deckId);
      if (!deck.bpm || !Number.isFinite(deltaBeats)) {
        return { ok: false, deckId: deck.id, downbeat: deck.downbeat, beatPhase: deck.beatPhase };
      }
      const step = Math.trunc(deltaBeats);
      if (step === 0) {
        return { ok: true, deckId: deck.id, downbeat: deck.downbeat, beatPhase: deck.beatPhase, resynced: false };
      }
      const next = BG && typeof BG.shiftDownbeatBeats === 'function'
        ? BG.shiftDownbeatBeats({ bpm: deck.bpm, downbeat: deck.downbeat, beatPhase: deck.beatPhase }, step)
        : (() => {
            const beatDur = 60 / deck.bpm;
            const barDur = beatDur * 4;
            const db = (((deck.downbeat + step * beatDur) % barDur) + barDur) % barDur;
            return { downbeat: db, beatPhase: ((db % beatDur) + beatDur) % beatDur };
          })();
      deck.downbeat = next.downbeat;
      deck.beatPhase = next.beatPhase;
      deck.lastMetronomeBeatIndex = null;
      syncBeatgridMeta(deck);
      let resynced = false;
      if (shiftOpts && shiftOpts.resync && isDualPlaying() && deck.id !== masterDeckId) {
        const r = resyncPhaseToMaster(deck.id);
        resynced = !!(r && r.ok);
      }
      notify(deck);
      return { ok: true, deckId: deck.id, deltaBeats: step, downbeat: deck.downbeat, beatPhase: deck.beatPhase, resynced };
    }

    function setDownbeatAt(deckId, trackPosSec, downbeatOpts) {
      const deck = getDeck(deckId);
      if (!deck.bpm || deck.duration <= 0) {
        return { ok: false, deckId: deck.id, downbeat: deck.downbeat, beatPhase: deck.beatPhase };
      }
      const now = ctx.currentTime;
      const pos = Number.isFinite(trackPosSec) ? trackPosSec : computePosition(deck, now);
      const next = BG && typeof BG.setDownbeatAt === 'function'
        ? BG.setDownbeatAt({ bpm: deck.bpm, downbeat: deck.downbeat, beatPhase: deck.beatPhase }, pos)
        : (() => {
            const beatDur = 60 / deck.bpm;
            const barDur = beatDur * 4;
            const k = Math.round((pos - deck.beatPhase) / beatDur);
            const snapped = deck.beatPhase + k * beatDur;
            const db = ((snapped % barDur) + barDur) % barDur;
            return { downbeat: db, beatPhase: ((db % beatDur) + beatDur) % beatDur, snappedSec: snapped };
          })();
      deck.downbeat = next.downbeat;
      deck.beatPhase = next.beatPhase;
      deck.lastMetronomeBeatIndex = null;
      syncBeatgridMeta(deck);
      let resynced = false;
      if (downbeatOpts && downbeatOpts.resync && isDualPlaying() && deck.id !== masterDeckId) {
        const r = resyncPhaseToMaster(deck.id);
        resynced = !!(r && r.ok);
      }
      notify(deck);
      return {
        ok: true,
        deckId: deck.id,
        downbeat: deck.downbeat,
        beatPhase: deck.beatPhase,
        snappedSec: next.snappedSec,
        resynced,
      };
    }

    function resyncPhaseToMaster(deckId) {
      const deck = getDeck(deckId);
      if (!deck.buffer || !deck.bpm || !deck.playing) {
        return { ok: false, deckId: deck.id, reason: 'deck_not_playing' };
      }
      const master = masterDeckId ? decks[masterDeckId] : otherDeck(deck);
      if (!master || master.id === deck.id || !master.playing || !master.bpm) {
        return { ok: false, deckId: deck.id, reason: 'no_playing_master' };
      }
      const now = ctx.currentTime;
      const evalAt = deck.pendingStartAt && deck.pendingStartAt > now ? deck.pendingStartAt : now;
      const mInfo = getBeatInfo(master.id, evalAt);
      if (!mInfo) return { ok: false, deckId: deck.id, reason: 'no_master_beat_info' };

      const targetBarFrac = ((mInfo.beatInBar + mInfo.beatPhase) % 4 + 4) % 4;
      const beatDur = 60 / deck.bpm;
      const barDur = beatDur * 4;
      const curPos = computePosition(deck, evalAt);
      const anchor = deck.downbeat + targetBarFrac * beatDur;
      const k = Math.round((curPos - anchor) / barDur);
      const newPos = normalizePhasePreservingPos(deck, anchor + k * barDur, beatDur);

      crossfadeRestartDeck(deck, newPos, now);
      deck.lastMetronomeBeatIndex = null;
      notify(deck);
      return { ok: true, deckId: deck.id, from: curPos, position: newPos, beatInBar: mInfo.beatInBar };
    }

    function setGridVerified(deckId, verified) {
      const deck = getDeck(deckId);
      deck.gridVerified = !!verified;
      if (deck.gridVerified && deck.metronome) {
        deck.metronome = false;
        deck.lastMetronomeBeatIndex = null;
        syncMetronomeTimer();
      }
      syncBeatgridMeta(deck);
      notify(deck);
      return {
        fingerprint: deck.fingerprint,
        bpm: deck.bpm,
        downbeat: deck.downbeat,
        beatPhase: deck.beatPhase,
        verified: deck.gridVerified,
        gridStatus: computeGridStatus(deck),
      };
    }

    function applyGridCalibration(deckId, record) {
      const deck = getDeck(deckId);
      if (!record || typeof record !== 'object') return false;
      if (Number.isFinite(record.bpm) && record.bpm > 0) {
        setDeckBpm(deck.id, record.bpm, { anchorZero: true });
      }
      const beatDur = deck.bpm ? 60 / deck.bpm : 0.5;
      const barDur = beatDur * 4;
      if (Number.isFinite(record.downbeat)) {
        deck.downbeat = ((record.downbeat % barDur) + barDur) % barDur;
        deck.beatPhase = ((deck.downbeat % beatDur) + beatDur) % beatDur;
      } else if (Number.isFinite(record.beatPhase)) {
        deck.beatPhase = ((record.beatPhase % beatDur) + beatDur) % beatDur;
        deck.downbeat = deck.beatPhase;
      }
      if (typeof record.verified === 'boolean') {
        deck.gridVerified = record.verified;
      }
      deck.lastMetronomeBeatIndex = null;
      syncBeatgridMeta(deck);
      notify(deck);
      return true;
    }

    // ---- Lightweight Local Click Metronome for Bar-1 Audition ----
    let metronomeTimer = null;

    function triggerMetronomeClick(when, isBar1) {
      if (typeof ctx.createOscillator !== 'function' || typeof ctx.createGain !== 'function') return;
      try {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        const freq = isBar1 ? 1480 : 880;
        if (osc.frequency && typeof osc.frequency.setValueAtTime === 'function') {
          osc.frequency.setValueAtTime(freq, when);
        } else if (osc.frequency) {
          osc.frequency.value = freq;
        }
        const peak = isBar1 ? 0.24 : 0.11;
        if (g.gain && typeof g.gain.setValueAtTime === 'function') {
          g.gain.setValueAtTime(0.0001, when);
          if (typeof g.gain.linearRampToValueAtTime === 'function') {
            g.gain.linearRampToValueAtTime(peak, when + 0.002);
            g.gain.linearRampToValueAtTime(0.0001, when + 0.036);
          } else {
            g.gain.setValueAtTime(peak, when + 0.002);
          }
        } else if (g.gain) {
          g.gain.value = peak;
        }
        osc.connect(g);
        g.connect(masterGain);
        osc.start(when);
        osc.stop(when + 0.042);
      } catch (_) {}
    }

    function pumpMetronome(lookaheadSec) {
      const la = Number.isFinite(lookaheadSec) && lookaheadSec > 0 ? lookaheadSec : 0.11;
      const now = ctx.currentTime;
      let fired = 0;
      for (const id of ['A', 'B']) {
        const deck = decks[id];
        if (!deck.metronome || !deck.playing || !deck.bpm) continue;
        const info = getBeatInfo(id, now);
        if (!info || info.nextBeatCtxTime === null) continue;
        const rate = Math.max(1e-4, info.playbackRate || 1);
        const effBeatDur = info.beatDuration / rate;
        let idx = info.beatIndex + 1;
        let when = info.nextBeatCtxTime;
        // Also catch a beat starting right at `now` when beatPhase is near 0
        if (info.beatPhase < 0.025 && deck.lastMetronomeBeatIndex !== info.beatIndex) {
          idx = info.beatIndex;
          when = now;
        }
        while (when <= now + la) {
          if (deck.lastMetronomeBeatIndex !== idx) {
            const isBar1 = (((idx % 4) + 4) % 4) === 0;
            triggerMetronomeClick(Math.max(now, when), isBar1);
            deck.lastMetronomeBeatIndex = idx;
            fired++;
          }
          idx++;
          when += effBeatDur;
        }
      }
      return fired;
    }

    function syncMetronomeTimer() {
      const anyOn = decks.A.metronome || decks.B.metronome;
      if (anyOn && !metronomeTimer) {
        metronomeTimer = setInterval(() => {
          if (!decks.A.metronome && !decks.B.metronome) {
            syncMetronomeTimer();
            return;
          }
          pumpMetronome(0.11);
        }, 35);
        if (metronomeTimer && typeof metronomeTimer.unref === 'function') {
          metronomeTimer.unref();
        }
      } else if (!anyOn && metronomeTimer) {
        clearInterval(metronomeTimer);
        metronomeTimer = null;
      }
    }

    function setMetronome(deckId, enabled) {
      const deck = getDeck(deckId);
      const next = !!enabled;
      deck.metronome = next;
      deck.lastMetronomeBeatIndex = null;
      syncMetronomeTimer();
      if (next && deck.playing) {
        pumpMetronome(0.11);
      }
      notify(deck);
      return deck.metronome;
    }

    function getPosition(deckId, atTime) {
      return computePosition(getDeck(deckId), atTime);
    }

    function getPlaybackRate(deckId, atTime) {
      return evaluateRate(getDeck(deckId), atTime);
    }

    function getEffectiveBpm(deckId, atTime) {
      const deck = getDeck(deckId);
      if (!deck.bpm) return null;
      return deck.bpm * evaluateRate(deck, atTime);
    }

    function getBeatInfo(deckId, atTime) {
      const deck = getDeck(deckId);
      if (!deck.bpm) return null;
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      const pos = computePosition(deck, t);
      const rate = evaluateRate(deck, t);
      const base = BG && typeof BG.beatInfoAt === 'function'
        ? BG.beatInfoAt({ bpm: deck.bpm, downbeat: deck.downbeat }, pos)
        : null;
      if (!base) return null;
      const safeRate = Math.max(1e-4, rate);
      const dtBeatTrack = Math.max(0, base.nextBeatTrackTime - pos);
      const dtBarTrack = Math.max(0, base.nextBarTrackTime - pos);
      return Object.assign({}, base, {
        playbackRate: rate,
        effectiveBpm: deck.bpm * rate,
        effectiveBeatDuration: base.beatDuration / safeRate,
        nextBeatCtxTime: deck.playing ? t + dtBeatTrack / safeRate : null,
        nextBarCtxTime: deck.playing ? t + dtBarTrack / safeRate : null,
      });
    }

    function getNextQuantizedTime(deckId, gridUnit, atTime) {
      const info = getBeatInfo(deckId, atTime);
      if (!info) return null;
      const isBar = gridUnit === 'bar';
      return {
        gridUnit: isBar ? 'bar' : 'beat',
        trackTime: isBar ? info.nextBarTrackTime : info.nextBeatTrackTime,
        ctxTime: isBar ? info.nextBarCtxTime : info.nextBeatCtxTime,
        beatIndex: isBar ? (info.barIndex + 1) * 4 : info.beatIndex + 1,
      };
    }

    function getState(deckId, atTime) {
      return snapshotDeck(getDeck(deckId), atTime);
    }

    function getDeckState(deckId, atTime) {
      return snapshotDeck(getDeck(deckId), atTime);
    }

    function getSnapshot(atTime) {
      return {
        A: snapshotDeck(decks.A, atTime),
        B: snapshotDeck(decks.B, atTime),
        master: getMasterState(atTime),
        mix: getMixState(atTime),
        volume,
        muted,
      };
    }

    function applyMasterGain() {
      const now = ctx.currentTime;
      const target = muted ? 0 : volume;
      hold(masterGain.gain, now);
      smoothTo(masterGain.gain, target, now, 0.02);
    }

    function setVolume(v) {
      volume = clamp(v, 0, 1);
      applyMasterGain();
    }

    function setMuted(m) {
      muted = !!m;
      applyMasterGain();
      syncFxTailHygiene(ctx.currentTime);
    }

    return {
      decks,
      fx,
      masterIn,
      masterGain,
      analyser,
      loadBuffer,
      loadBufferAsync,
      analyzeDeck,
      loadFile,
      play,
      pause,
      stop,
      stopDeck,
      togglePlay,
      muteDeck,
      toggleMuteDeck,
      advanceMixStage,
      layerIn,
      bassSwap,
      clearOld,
      beatJump,
      barJump,
      seekTo,
      halfTempo,
      doubleTempo,
      tapTempo,
      nudgeBeatPhase,
      setDeckBpm,
      shiftBar,
      setDownbeatAt,
      resyncPhaseToMaster,
      setGridVerified,
      applyGridCalibration,
      setQuantizeMode,
      getQuantizeMode,
      setMetronome,
      pumpMetronome,
      getPosition,
      getPlaybackRate,
      getEffectiveBpm,
      getBeatInfo,
      getNextQuantizedTime,
      getMasterState,
      getMixState,
      setFocusedDeck,
      getState,
      getDeckState,
      getSnapshot,
      setVolume,
      setMuted,
      get volume() { return volume; },
      get muted() { return muted; },
    };
  }

  const api = {
    SPECIES,
    STAGES,
    EQ_FULL_HZ,
    EQ_LAYER_IN_HZ,
    EQ_AIR_OUT_HZ,
    BEATS_PER_BAR,
    BEAT_JUMP_SIZES,
    isAudioFile,
    make,
  };

  if (typeof window !== 'undefined') window.Decks = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
