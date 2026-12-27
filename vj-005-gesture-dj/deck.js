/* deck.js
   Dual-deck Web Audio foundation for VJ-005 / Gesture DJ.
   Provides Deck A & Deck B buffer loading, async local audio file decoding
   without interrupting active playback, click-free Play/Pause transport, and
   club-safe master limiting with clean extension seams for beatgrid sync (#12),
   Bass-Swap mixing (#13), and Species Master FX (#15). */
(function () {
  'use strict';

  const SPECIES = ['Aurelia', 'Corona', 'Specimen', 'Alarm', 'Chrysaora', 'Phyllorhiza'];
  const AUDIO_EXT_RE = /\.(mp3|wav|ogg|flac|m4a|aac|webm)$/i;
  const RAMP_SEC = 0.015;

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
    const defaultLoop = o.loop !== false;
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
        duration: 0,
        playing: false,
        loop: defaultLoop,
        offset: 0,
        startedAt: 0,
        playbackRate: 1,
        loading: false,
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

    function getDeck(deckId) {
      const key = String(deckId || 'A').toUpperCase();
      const d = decks[key];
      if (!d) throw new RangeError('Unknown deck: ' + deckId);
      return d;
    }

    function notify(deck) {
      if (onDeckChange) onDeckChange(deck.id, snapshotDeck(deck));
    }

    function computePosition(deck, atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      if (!deck.buffer || deck.duration <= 0) return 0;
      if (!deck.playing) return clamp(deck.offset, 0, deck.duration);
      const elapsed = Math.max(0, t - deck.startedAt) * deck.playbackRate;
      const raw = deck.offset + elapsed;
      if (deck.loop) {
        return ((raw % deck.duration) + deck.duration) % deck.duration;
      }
      return clamp(raw, 0, deck.duration);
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

    function snapshotDeck(deck) {
      return {
        id: deck.id,
        name: deck.name,
        bpm: deck.bpm,
        duration: deck.duration,
        loaded: !!deck.buffer,
        loading: deck.loading,
        playing: deck.playing,
        loop: deck.loop,
        offset: computePosition(deck),
        playbackRate: deck.playbackRate,
      };
    }

    function loadBuffer(deckId, buffer, meta) {
      const deck = getDeck(deckId);
      const m = meta || {};
      const now = ctx.currentTime;
      if (deck.playing || deck.source) {
        deck.playing = false;
        stopSource(deck, now);
      }
      deck.buffer = buffer || null;
      deck.name = m.name || (buffer ? 'Untitled Track' : '');
      deck.bpm = m.bpm !== undefined ? m.bpm : null;
      deck.duration = buffer ? buffer.duration : 0;
      deck.offset = 0;
      deck.startedAt = 0;
      deck.loading = false;
      notify(deck);
      return snapshotDeck(deck);
    }

    async function loadFile(deckId, file) {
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
          return { deckId: deck.id, name: file.name, stale: true, buffer };
        }
        loadBuffer(deck.id, buffer, { name: file.name || 'Local Track', bpm: null });
        return {
          deckId: deck.id,
          name: deck.name,
          duration: deck.duration,
          buffer,
          stale: false,
        };
      } catch (err) {
        if (gen === deck.loadGen) {
          deck.loading = false;
          notify(deck);
        }
        throw err;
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

      const src = ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.loop = loop;
      if (loop) {
        src.loopStart = 0;
        src.loopEnd = deck.duration;
      }
      if (src.playbackRate && typeof src.playbackRate.setValueAtTime === 'function') {
        src.playbackRate.setValueAtTime(deck.playbackRate, startAt);
      }
      src.connect(deck.gainNode);

      const startOffset = deck.offset >= deck.duration ? 0 : Math.max(0, deck.offset);
      deck.offset = startOffset;
      deck.startedAt = startAt;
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
        deck.source = null;
        deck.playing = false;
        deck.offset = 0;
        notify(deck);
      };

      src.start(startAt, startOffset);
      notify(deck);
      return true;
    }

    function pause(deckId) {
      const deck = getDeck(deckId);
      if (!deck.playing) return false;
      const now = ctx.currentTime;
      deck.offset = computePosition(deck, now);
      deck.playing = false;
      stopSource(deck, now);
      notify(deck);
      return true;
    }

    function stop(deckId) {
      const deck = getDeck(deckId);
      const now = ctx.currentTime;
      deck.playing = false;
      deck.offset = 0;
      stopSource(deck, now);
      notify(deck);
      return true;
    }

    function togglePlay(deckId) {
      const deck = getDeck(deckId);
      return deck.playing ? !pause(deck.id) : play(deck.id);
    }

    function getPosition(deckId, atTime) {
      return computePosition(getDeck(deckId), atTime);
    }

    function getState(deckId) {
      return snapshotDeck(getDeck(deckId));
    }

    function getSnapshot() {
      return {
        A: snapshotDeck(decks.A),
        B: snapshotDeck(decks.B),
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
      loadFile,
      play,
      pause,
      stop,
      togglePlay,
      getPosition,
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
