/* deck.js
   Dual-deck Web Audio foundation for VJ-005 / Gesture DJ.
   Provides Deck A & Deck B buffer loading, async local audio file decoding and
   offline beatgrid analysis without interrupting active playback, click-free
   Play/Pause transport, vinyl-style playbackRate auto-sync (0.5x/2x folding,
   ±20% clamping, dual-deck Master BPM lock, solo native-BPM glide), deck
   calibration controls, and club-safe master limiting with clean extension
   seams for Bass-Swap mixing (#13), dual waveforms (#14), and Species FX (#15). */
(function () {
  'use strict';

  const SPECIES = ['Aurelia', 'Corona', 'Specimen', 'Alarm', 'Chrysaora', 'Phyllorhiza'];
  const AUDIO_EXT_RE = /\.(mp3|wav|ogg|flac|m4a|aac|webm)$/i;
  const RAMP_SEC = 0.015;
  const RATE_STEP_RAMP_SEC = 0.02;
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

    // Master safety chain (clean seam: Ticket #15 inserts Bipolar Filter + Species FX at masterIn)
    const masterIn = ctx.createGain();
    masterIn.gain.value = 1;

    const masterGain = ctx.createGain();
    let volume = o.volume !== undefined ? clamp(o.volume, 0, 1) : 0.9;
    let muted = false;
    masterGain.gain.value = volume;

    let analyser = null;
    if (typeof ctx.createAnalyser === 'function') {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.5;
      masterIn.connect(analyser);
    }

    let chainTail = masterIn;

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

    chainTail.connect(masterGain);
    masterGain.connect(ctx.destination);

    let masterDeckId = null;
    let lockedMasterBpm = null;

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

    function notify(deck) {
      if (onDeckChange) onDeckChange(deck.id, snapshotDeck(deck));
    }

    function notifyAll() {
      notify(decks.A);
      notify(decks.B);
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

    function stopSource(deck, now) {
      const src = deck.source;
      deck.source = null;
      if (!src) return;
      src.onended = null;
      try {
        hold(deck.gainNode.gain, now);
        rampTo(deck.gainNode.gain, 0, now + RAMP_SEC);
      } catch (_) {}
      try {
        src.stop(now + RAMP_SEC + 0.002);
      } catch (_) {}
    }

    function handleDeckStopped(stoppedDeck, now) {
      const other = otherDeck(stoppedDeck);
      if (other.playing) {
        masterDeckId = other.id;
        lockedMasterBpm = null;
        // Solo native-BPM return glide is wired cleanly in handleSoloReturn
        handleSoloReturn(other, now);
        notify(other);
      } else {
        masterDeckId = null;
        lockedMasterBpm = null;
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

    function snapshotDeck(deck, atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      const rate = evaluateRate(deck, t);
      const effectiveBpm = deck.bpm ? deck.bpm * rate : null;
      const foldedBpm = deck.bpm ? deck.bpm * deck.syncOctave : null;
      return {
        id: deck.id,
        name: deck.name,
        bpm: deck.bpm,
        nativeBpm: deck.bpm,
        effectiveBpm,
        foldedBpm,
        downbeat: deck.downbeat,
        beatPhase: deck.beatPhase,
        beatgrid: deck.beatgrid,
        peaks: deck.peaks,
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
    }

    function loadBuffer(deckId, buffer, meta) {
      const deck = getDeck(deckId);
      const m = meta || {};
      const now = ctx.currentTime;
      const wasPlaying = deck.playing;
      if (deck.playing || deck.source) {
        deck.playing = false;
        stopSource(deck, now);
      }
      deck.loadGen++;
      deck.buffer = buffer || null;
      deck.name = m.name || (buffer ? 'Untitled Track' : '');
      deck.bpm = m.bpm !== undefined ? m.bpm : null;
      deck.downbeat = m.downbeat !== undefined ? m.downbeat : 0;
      deck.beatPhase = deck.bpm ? ((deck.downbeat % (60 / deck.bpm)) + (60 / deck.bpm)) % (60 / deck.bpm) : 0;
      deck.beatgrid = null;
      deck.peaks = null;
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
        masterDeckId = deck.id;
        lockedMasterBpm = null;
        initialRate = 1.0;
        deck.syncOctave = 1;
        deck.syncClamped = false;
        deck.withinSyncBand = true;
        deck.returningToNative = false;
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
      src.connect(deck.gainNode);

      const startOffset = deck.offset >= deck.duration ? 0 : Math.max(0, deck.offset);
      deck.offset = startOffset;
      deck.startedAt = startAt;
      deck.posAnchorTime = startAt;
      deck.posAnchorOffset = startOffset;
      deck.playbackRate = initialRate;
      deck.targetPlaybackRate = initialRate;
      deck.rateSegment = { t0: startAt, t1: startAt, r0: initialRate, r1: initialRate };
      deck.playing = true;
      deck.source = src;

      hold(deck.gainNode.gain, startAt);
      if (typeof deck.gainNode.gain.setValueAtTime === 'function') {
        deck.gainNode.gain.setValueAtTime(0, startAt);
      } else {
        deck.gainNode.gain.value = 0;
      }
      rampTo(deck.gainNode.gain, 1, startAt + RAMP_SEC);

      src.onended = () => {
        if (deck.source !== src) return;
        const endNow = ctx.currentTime;
        deck.source = null;
        deck.playing = false;
        deck.offset = 0;
        deck.playbackRate = 1;
        deck.targetPlaybackRate = 1;
        deck.rateSegment = { t0: endNow, t1: endNow, r0: 1, r1: 1 };
        deck.returningToNative = false;
        handleDeckStopped(deck, endNow);
        notify(deck);
      };

      src.start(startAt, startOffset);
      notifyAll();
      return true;
    }

    function pause(deckId) {
      const deck = getDeck(deckId);
      if (!deck.playing) return false;
      const now = ctx.currentTime;
      deck.offset = computePosition(deck, now);
      deck.playing = false;
      deck.playbackRate = 1;
      deck.targetPlaybackRate = 1;
      deck.rateSegment = { t0: now, t1: now, r0: 1, r1: 1 };
      deck.returningToNative = false;
      stopSource(deck, now);
      handleDeckStopped(deck, now);
      notify(deck);
      return true;
    }

    function stop(deckId) {
      const deck = getDeck(deckId);
      const now = ctx.currentTime;
      const wasPlaying = deck.playing;
      deck.playing = false;
      deck.offset = 0;
      deck.playbackRate = 1;
      deck.targetPlaybackRate = 1;
      deck.rateSegment = { t0: now, t1: now, r0: 1, r1: 1 };
      deck.returningToNative = false;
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

    function setDeckBpm(deckId, newBpm) {
      const deck = getDeck(deckId);
      if (!Number.isFinite(newBpm) || newBpm <= 0) return null;
      const clamped = Math.round(clamp(newBpm, MIN_CALIBRATION_BPM, MAX_CALIBRATION_BPM) * 100) / 100;
      const beatDuration = 60 / clamped;
      const barDuration = beatDuration * 4;
      deck.bpm = clamped;
      deck.downbeat = ((deck.downbeat % barDuration) + barDuration) % barDuration;
      deck.beatPhase = ((deck.downbeat % beatDuration) + beatDuration) % beatDuration;
      if (deck.beatgrid) {
        deck.beatgrid = Object.assign({}, deck.beatgrid, {
          bpm: clamped,
          beatDuration,
          downbeat: deck.downbeat,
          beatPhase: deck.beatPhase,
        });
      }
      reconcileSyncAfterBpmUpdate(deck, ctx.currentTime);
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
      if (deck.beatgrid) {
        deck.beatgrid = Object.assign({}, deck.beatgrid, {
          downbeat: deck.downbeat,
          beatPhase: deck.beatPhase,
        });
      }
      notify(deck);
      return { downbeat: deck.downbeat, beatPhase: deck.beatPhase };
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

    function getState(deckId) {
      return snapshotDeck(getDeck(deckId));
    }

    function getSnapshot() {
      return {
        A: snapshotDeck(decks.A),
        B: snapshotDeck(decks.B),
        master: getMasterState(),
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
    }

    return {
      decks,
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
      togglePlay,
      halfTempo,
      doubleTempo,
      tapTempo,
      nudgeBeatPhase,
      setDeckBpm,
      getPosition,
      getPlaybackRate,
      getEffectiveBpm,
      getBeatInfo,
      getNextQuantizedTime,
      getMasterState,
      getState,
      getSnapshot,
      setVolume,
      setMuted,
      get volume() { return volume; },
      get muted() { return muted; },
    };
  }

  const api = {
    SPECIES,
    isAudioFile,
    make,
  };

  if (typeof window !== 'undefined') window.Decks = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
