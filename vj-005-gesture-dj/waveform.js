/* waveform.js
   Dual-layer beat-aligned scrolling waveform viewport math, overview strip
   mapping, visual EQ/focus state descriptors, and Canvas 2D renderer + direct
   pointer seek interaction for VJ-005 / Gesture DJ.
   Dual-exported as window.Waveform (zero-build browser) and module.exports (Node tests). */
(function () {
  'use strict';

  const DEFAULT_WINDOW_SEC = 8;
  const MIN_WINDOW_SEC = 2;
  const MAX_WINDOW_SEC = 24;

  function clamp(x, a, b) {
    return Math.max(a, Math.min(b, x));
  }

  function normalizeView(view) {
    const v = view || {};
    const width = Number.isFinite(v.width) && v.width > 0 ? v.width : 0;
    const windowSec = Number.isFinite(v.windowSec) && v.windowSec > 0 ? v.windowSec : DEFAULT_WINDOW_SEC;
    const playbackRate = Number.isFinite(v.playbackRate) && v.playbackRate > 0 ? v.playbackRate : 1;
    const positionSec = Number.isFinite(v.positionSec)
      ? v.positionSec
      : (Number.isFinite(v.offset) ? v.offset : 0);
    const centerX = width * 0.5;
    const pxPerWallSec = width > 0 ? width / windowSec : 0;
    const pxPerTrackSec = pxPerWallSec / playbackRate;
    return {
      width,
      windowSec,
      playbackRate,
      positionSec,
      centerX,
      pxPerWallSec,
      pxPerTrackSec,
      duration: Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0,
      clamp: !!v.clamp,
    };
  }

  function getVisibleTimeRange(view) {
    const nv = normalizeView(view);
    const halfTrackSec = (nv.windowSec * 0.5) * nv.playbackRate;
    return {
      startSec: nv.positionSec - halfTrackSec,
      endSec: nv.positionSec + halfTrackSec,
      positionSec: nv.positionSec,
      centerX: nv.centerX,
      width: nv.width,
      windowSec: nv.windowSec,
      playbackRate: nv.playbackRate,
      pxPerWallSec: nv.pxPerWallSec,
      pxPerTrackSec: nv.pxPerTrackSec,
    };
  }

  function trackTimeToScrollX(trackSec, view) {
    const nv = normalizeView(view);
    if (nv.width <= 0 || !Number.isFinite(trackSec)) return nv.centerX;
    const deltaWallSec = (trackSec - nv.positionSec) / nv.playbackRate;
    return nv.centerX + deltaWallSec * nv.pxPerWallSec;
  }

  function scrollXToTrackTime(x, view) {
    const nv = normalizeView(view);
    if (nv.width <= 0 || !Number.isFinite(x)) return nv.positionSec;
    const deltaWallSec = (x - nv.centerX) / nv.pxPerWallSec;
    const rawSec = nv.positionSec + deltaWallSec * nv.playbackRate;
    if (nv.clamp && nv.duration > 0) {
      return clamp(rawSec, 0, nv.duration);
    }
    return rawSec;
  }
  function resolveDeckView(deckState, view) {
    const d = deckState || {};
    const v = view || {};
    const positionSec = Number.isFinite(v.positionSec)
      ? v.positionSec
      : (Number.isFinite(d.offset) ? d.offset : (Number.isFinite(d.position) ? d.position : 0));
    const playbackRate = Number.isFinite(v.playbackRate) && v.playbackRate > 0
      ? v.playbackRate
      : (Number.isFinite(d.playbackRate) && d.playbackRate > 0 ? d.playbackRate : 1);
    const duration = Number.isFinite(v.duration) && v.duration > 0
      ? v.duration
      : (Number.isFinite(d.duration) && d.duration > 0 ? d.duration : 0);
    return normalizeView({
      width: v.width,
      windowSec: v.windowSec,
      positionSec,
      playbackRate,
      duration,
      clamp: v.clamp,
    });
  }

  function getVisibleBeatMarkers(deckState, view) {
    if (!deckState) return [];
    const bpm = Number.isFinite(deckState.bpm) && deckState.bpm > 0
      ? deckState.bpm
      : (Number.isFinite(deckState.nativeBpm) && deckState.nativeBpm > 0 ? deckState.nativeBpm : 0);
    if (bpm <= 0) return [];

    const nv = resolveDeckView(deckState, view);
    if (nv.width <= 0) return [];

    const beatDuration = 60 / bpm;
    const downbeat = Number.isFinite(deckState.downbeat) ? deckState.downbeat : 0;
    const halfTrackSec = (nv.windowSec * 0.5) * nv.playbackRate;
    const rawStart = nv.positionSec - halfTrackSec;
    const rawEnd = nv.positionSec + halfTrackSec;
    const minSec = nv.duration > 0 ? Math.max(0, rawStart) : rawStart;
    const maxSec = nv.duration > 0 ? Math.min(nv.duration, rawEnd) : rawEnd;

    if (maxSec < minSec) return [];

    const firstIdx = Math.ceil((minSec - downbeat) / beatDuration - 1e-9);
    const lastIdx = Math.floor((maxSec - downbeat) / beatDuration + 1e-9);
    const markers = [];

    for (let k = firstIdx; k <= lastIdx; k++) {
      const trackSec = downbeat + k * beatDuration;
      if (trackSec < minSec - 1e-7 || trackSec > maxSec + 1e-7) continue;
      const x = nv.centerX + ((trackSec - nv.positionSec) / nv.playbackRate) * nv.pxPerWallSec;
      const beatInBar = ((k % 4) + 4) % 4;
      markers.push({
        beatIndex: k,
        barIndex: Math.floor(k / 4),
        beatInBar,
        isBar: beatInBar === 0,
        trackSec,
        x,
      });
    }

    return markers;
  }
  function normalizePhasePreservingPos(deckState, rawPos, beatDur) {
    const BG = resolveBeatgridModule();
    if (BG && typeof BG.normalizePhasePreservingPos === 'function') {
      return BG.normalizePhasePreservingPos(deckState, rawPos, beatDur);
    }
    const duration = Number.isFinite(deckState && deckState.duration) ? deckState.duration : 0;
    return duration > 0 ? clamp(rawPos, 0, Math.max(0, duration - 0.005)) : rawPos;
  }

  function overviewTimeToX(trackSec, duration, width) {
    if (!Number.isFinite(trackSec) || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(width) || width <= 0) {
      return 0;
    }
    return clamp(trackSec / duration, 0, 1) * width;
  }

  function overviewXToTime(x, duration, width) {
    if (!Number.isFinite(x) || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(width) || width <= 0) {
      return 0;
    }
    return clamp(x / width, 0, 1) * duration;
  }

  function computeJumpPreview(deckState, deltaBeats, view) {
    if (!deckState || !Number.isFinite(deltaBeats) || deltaBeats === 0) return null;
    const bpm = Number.isFinite(deckState.bpm) && deckState.bpm > 0
      ? deckState.bpm
      : (Number.isFinite(deckState.nativeBpm) && deckState.nativeBpm > 0 ? deckState.nativeBpm : 0);
    const beatDur = bpm > 0 ? 60 / bpm : 0.5;
    const nv = resolveDeckView(deckState, view);
    const overviewWidth = view && Number.isFinite(view.overviewWidth) && view.overviewWidth > 0
      ? view.overviewWidth
      : nv.width;

    const rawTargetSec = nv.positionSec + deltaBeats * beatDur;
    const targetSec = nv.duration > 0
      ? normalizePhasePreservingPos(deckState, rawTargetSec, beatDur)
      : rawTargetSec;

    const scrollX = trackTimeToScrollX(targetSec, nv);
    const inScrollViewport = nv.width > 0 && scrollX >= 0 && scrollX <= nv.width;
    const clampedScrollX = nv.width > 0 ? clamp(scrollX, 0, nv.width) : 0;
    const overviewX = overviewTimeToX(targetSec, nv.duration, overviewWidth);
    const sign = deltaBeats > 0 ? '+' : '';

    return {
      deltaBeats,
      rawTargetSec,
      targetSec,
      scrollX,
      clampedScrollX,
      inScrollViewport,
      overviewX,
      label: sign + deltaBeats + 'b',
    };
  }

  function quantizeSeekTarget(targetSec, deckState, opts) {
    const BG = resolveBeatgridModule();
    if (BG && typeof BG.quantizeSeekPosition === 'function') {
      return BG.quantizeSeekPosition(targetSec, deckState, opts);
    }
    if (!deckState || !Number.isFinite(targetSec)) return 0;
    const duration = Number.isFinite(deckState.duration) && deckState.duration > 0 ? deckState.duration : 0;
    return duration > 0 ? clamp(targetSec, 0, Math.max(0, duration - 0.005)) : Math.max(0, targetSec);
  }
  function computeLayout(width, height) {
    const w = Math.max(0, Number.isFinite(width) ? width : 0);
    const h = Math.max(0, Number.isFinite(height) ? height : 0);
    if (w <= 0 || h <= 0) return null;

    const pad = 2;
    const innerW = Math.max(1, w - pad * 2);
    const centerGap = 2;
    const stripGap = 2;
    const overviewH = clamp(Math.round(h * 0.12), 12, 20);
    const remaining = Math.max(24, h - pad * 2 - overviewH * 2 - stripGap * 2 - centerGap);
    const scrollH = Math.floor(remaining * 0.5);
    const scrollBHeight = remaining - scrollH;

    const yOvA = pad;
    const yScA = yOvA + overviewH + stripGap;
    const yScB = yScA + scrollH + centerGap;
    const yOvB = yScB + scrollBHeight + stripGap;

    const overviewA = { x: pad, y: yOvA, w: innerW, h: overviewH };
    const scrollA = { x: pad, y: yScA, w: innerW, h: scrollH };
    const scrollB = { x: pad, y: yScB, w: innerW, h: scrollBHeight };
    const overviewB = { x: pad, y: yOvB, w: innerW, h: overviewH };

    return {
      width: w,
      height: h,
      centerX: pad + innerW * 0.5,
      dividerY: yScA + scrollH + centerGap * 0.5,
      overviewA,
      scrollA,
      scrollB,
      overviewB,
      deckA: { x: pad, y: yOvA, w: innerW, h: yScA + scrollH - yOvA },
      deckB: { x: pad, y: yScB, w: innerW, h: yOvB + overviewH - yScB },
    };
  }

  function pointInRect(x, y, r) {
    return !!r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  function hitTest(x, y, layout) {
    if (!layout || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (pointInRect(x, y, layout.overviewA)) {
      return { deckId: 'A', region: 'overview', rect: layout.overviewA };
    }
    if (pointInRect(x, y, layout.scrollA)) {
      return { deckId: 'A', region: 'scroll', rect: layout.scrollA };
    }
    if (pointInRect(x, y, layout.scrollB)) {
      return { deckId: 'B', region: 'scroll', rect: layout.scrollB };
    }
    if (pointInRect(x, y, layout.overviewB)) {
      return { deckId: 'B', region: 'overview', rect: layout.overviewB };
    }
    return null;
  }

  function describeDeckVisualState(deckState, opts) {
    const d = deckState || {};
    const neg = !!(opts && opts.negative);
    const loaded = !!d.loaded;
    const playing = !!d.playing;
    const focused = !!d.focused;
    const muted = !!d.deckMuted;
    const fadingOut = !!d.fadingOut;
    const eqMode = d.eqMode || (playing ? 'full' : 'queued');

    let kind = 'queued';
    if (!loaded) kind = 'empty';
    else if (!playing || eqMode === 'queued') kind = 'queued';
    else if (eqMode === 'layer') kind = 'layer-cut';
    else if (eqMode === 'air') kind = 'air-cut';
    else kind = 'full';

    let badge = 'QUEUED';
    if (kind === 'empty') {
      badge = 'EMPTY';
    } else if (fadingOut) {
      badge = 'FADING OUT';
    } else if (kind === 'full') {
      badge = (d.role === 'primary' ? 'PRIMARY' : 'FULL') + ' · FULL';
    } else if (kind === 'layer-cut') {
      badge = 'LAYER · HPF 260 Hz';
    } else if (kind === 'air-cut') {
      badge = 'AIR · HPF 650 Hz';
    }
    if (muted && kind !== 'empty') {
      badge += ' · MUTED';
    }

    const palette = neg
      ? {
          full: {
            fillStyle: 'rgba(14, 14, 14, 0.88)',
            coreStyle: 'rgba(11, 11, 11, 1.0)',
            strokeStyle: 'rgba(11, 11, 11, 0.92)',
            overviewFill: 'rgba(14, 14, 14, 0.72)',
            badgeBg: 'rgba(11, 11, 11, 0.12)',
            badgeText: '#0b0b0b',
            alpha: 0.96,
            bodyScale: 1.0,
            coreScale: 0.62,
          },
          'layer-cut': {
            fillStyle: 'rgba(0, 118, 152, 0.64)',
            coreStyle: 'rgba(0, 142, 180, 0.92)',
            strokeStyle: 'rgba(0, 118, 152, 0.95)',
            overviewFill: 'rgba(0, 118, 152, 0.62)',
            badgeBg: 'rgba(0, 118, 152, 0.16)',
            badgeText: '#005b78',
            alpha: 0.88,
            bodyScale: 0.82,
            coreScale: 0.34,
          },
          'air-cut': {
            fillStyle: 'rgba(164, 92, 0, 0.48)',
            coreStyle: 'rgba(184, 108, 10, 0.82)',
            strokeStyle: 'rgba(164, 92, 0, 0.88)',
            overviewFill: 'rgba(164, 92, 0, 0.50)',
            badgeBg: 'rgba(164, 92, 0, 0.14)',
            badgeText: '#874800',
            alpha: 0.74,
            bodyScale: 0.64,
            coreScale: 0.22,
          },
          queued: {
            fillStyle: 'rgba(92, 92, 92, 0.34)',
            coreStyle: 'rgba(92, 92, 92, 0.52)',
            strokeStyle: 'rgba(92, 92, 92, 0.58)',
            overviewFill: 'rgba(92, 92, 92, 0.38)',
            badgeBg: 'rgba(11, 11, 11, 0.06)',
            badgeText: '#5c5c5c',
            alpha: 0.48,
            bodyScale: 0.78,
            coreScale: 0.38,
          },
          empty: {
            fillStyle: 'rgba(92, 92, 92, 0.16)',
            coreStyle: 'rgba(92, 92, 92, 0.20)',
            strokeStyle: 'rgba(92, 92, 92, 0.30)',
            overviewFill: 'rgba(92, 92, 92, 0.20)',
            badgeBg: 'rgba(11, 11, 11, 0.04)',
            badgeText: '#5c5c5c',
            alpha: 0.25,
            bodyScale: 0.5,
            coreScale: 0.2,
          },
        }
      : {
          full: {
            fillStyle: 'rgba(237, 237, 237, 0.82)',
            coreStyle: 'rgba(255, 255, 255, 0.98)',
            strokeStyle: 'rgba(237, 237, 237, 0.95)',
            overviewFill: 'rgba(237, 237, 237, 0.68)',
            badgeBg: 'rgba(237, 237, 237, 0.14)',
            badgeText: '#ededed',
            alpha: 0.96,
            bodyScale: 1.0,
            coreScale: 0.62,
          },
          'layer-cut': {
            fillStyle: 'rgba(109, 227, 255, 0.58)',
            coreStyle: 'rgba(176, 244, 255, 0.94)',
            strokeStyle: 'rgba(109, 227, 255, 0.94)',
            overviewFill: 'rgba(109, 227, 255, 0.62)',
            badgeBg: 'rgba(109, 227, 255, 0.16)',
            badgeText: '#8ceaff',
            alpha: 0.88,
            bodyScale: 0.82,
            coreScale: 0.34,
          },
          'air-cut': {
            fillStyle: 'rgba(255, 194, 118, 0.44)',
            coreStyle: 'rgba(255, 224, 178, 0.84)',
            strokeStyle: 'rgba(255, 194, 118, 0.88)',
            overviewFill: 'rgba(255, 194, 118, 0.52)',
            badgeBg: 'rgba(255, 194, 118, 0.15)',
            badgeText: '#ffd093',
            alpha: 0.74,
            bodyScale: 0.64,
            coreScale: 0.22,
          },
          queued: {
            fillStyle: 'rgba(158, 158, 158, 0.34)',
            coreStyle: 'rgba(176, 176, 176, 0.52)',
            strokeStyle: 'rgba(158, 158, 158, 0.55)',
            overviewFill: 'rgba(158, 158, 158, 0.38)',
            badgeBg: 'rgba(237, 237, 237, 0.07)',
            badgeText: '#9e9e9e',
            alpha: 0.48,
            bodyScale: 0.78,
            coreScale: 0.38,
          },
          empty: {
            fillStyle: 'rgba(158, 158, 158, 0.16)',
            coreStyle: 'rgba(158, 158, 158, 0.22)',
            strokeStyle: 'rgba(158, 158, 158, 0.30)',
            overviewFill: 'rgba(158, 158, 158, 0.20)',
            badgeBg: 'rgba(237, 237, 237, 0.05)',
            badgeText: '#9e9e9e',
            alpha: 0.25,
            bodyScale: 0.5,
            coreScale: 0.2,
          },
        };

    const chosen = palette[kind] || palette.queued;
    let alpha = chosen.alpha;
    if (fadingOut) alpha *= 0.6;
    if (muted) alpha *= 0.45;

    return {
      kind,
      badge,
      focused,
      playing,
      fadingOut,
      muted,
      alpha,
      bodyScale: chosen.bodyScale,
      coreScale: chosen.coreScale,
      fillStyle: chosen.fillStyle,
      coreStyle: chosen.coreStyle,
      strokeStyle: chosen.strokeStyle,
      overviewFill: chosen.overviewFill,
      badgeBg: chosen.badgeBg,
      badgeText: chosen.badgeText,
      focusOutline: neg ? '#0b0b0b' : '#ededed',
      jumpColor: neg ? '#c23b22' : '#ff7b54',
      jumpBand: neg ? 'rgba(194, 59, 34, 0.14)' : 'rgba(255, 123, 84, 0.18)',
      gridBeat: neg ? 'rgba(11, 11, 11, 0.13)' : 'rgba(237, 237, 237, 0.13)',
      gridBar: neg ? 'rgba(194, 59, 34, 0.62)' : 'rgba(255, 123, 84, 0.64)',
      gridBarAccent: neg ? '#c23b22' : '#ff7b54',
      gridStatus: d.gridStatus || 'none',
      playhead: neg ? '#0b0b0b' : '#ffffff',
    };
  }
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

  function formatSec(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function drawRoundedBadge(ctx, x, y, text, bg, fg) {
    ctx.save();
    ctx.font = '10px "Fragment Mono", ui-monospace, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const padX = 5;
    const h = 15;
    const tw = ctx.measureText(text).width;
    const w = Math.ceil(tw) + padX * 2;
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = fg;
    ctx.fillText(text, x + padX, y + h * 0.5 + 0.5);
    ctx.restore();
  }

  function create(canvas, opts) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new TypeError('Waveform.create requires a Canvas element');
    }
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return null;

    const o = opts || {};
    const decks = o.decks || null;
    const BG = resolveBeatgridModule(o.beatgrid);
    let windowSec = clamp(
      Number.isFinite(o.windowSec) && o.windowSec > 0 ? o.windowSec : DEFAULT_WINDOW_SEC,
      MIN_WINDOW_SEC,
      MAX_WINDOW_SEC
    );
    const isNegative = typeof o.isNegative === 'function' ? o.isNegative : () => false;
    const onFocusChange = typeof o.onFocusChange === 'function' ? o.onFocusChange : null;
    const onSeek = typeof o.onSeek === 'function' ? o.onSeek : null;
    const onSetDownbeat = typeof o.onSetDownbeat === 'function' ? o.onSetDownbeat : null;

    let cssW = Math.max(1, canvas.clientWidth || canvas.width || 600);
    let cssH = Math.max(1, canvas.clientHeight || canvas.height || 152);
    let dpr = 1;
    let layout = computeLayout(cssW, cssH);

    // Beat Jump preview seam (driven by Ticket #16 pinch-drag or hover/keyboard)
    const jumpPreviews = { A: null, B: null };
    let dragState = null;
    let gridEditDeck = null;

    function setGridEditDeck(deckId) {
      gridEditDeck = normalizeDeckKey(deckId);
      return gridEditDeck;
    }

    function getGridEditDeck() {
      return gridEditDeck;
    }

    function normalizeDeckKey(deckId) {
      if (deckId === null || deckId === undefined) return null;
      const k = String(deckId).toUpperCase();
      return k === 'A' || k === 'B' ? k : null;
    }

    function setJumpPreview(deckId, deltaBeats) {
      if (deckId === null || deckId === undefined) {
        jumpPreviews.A = null;
        jumpPreviews.B = null;
        return;
      }
      const k = normalizeDeckKey(deckId);
      if (!k) return;
      if (!Number.isFinite(deltaBeats) || deltaBeats === 0) {
        jumpPreviews[k] = null;
      } else {
        jumpPreviews[k] = { deckId: k, deltaBeats };
      }
    }

    function clearJumpPreview(deckId) {
      if (deckId === null || deckId === undefined) {
        jumpPreviews.A = null;
        jumpPreviews.B = null;
        return;
      }
      setJumpPreview(deckId, 0);
    }

    function getJumpPreview(deckId) {
      const k = normalizeDeckKey(deckId);
      if (!k || !jumpPreviews[k]) return null;
      return { deckId: k, deltaBeats: jumpPreviews[k].deltaBeats };
    }

    function resize() {
      const nextW = Math.max(1, canvas.clientWidth || canvas.width || cssW);
      const nextH = Math.max(1, canvas.clientHeight || canvas.height || cssH);
      const nextDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? Math.min(2, Math.max(1, window.devicePixelRatio))
        : 1;
      const targetBW = Math.round(nextW * nextDpr);
      const targetBH = Math.round(nextH * nextDpr);
      if (canvas.width !== targetBW || canvas.height !== targetBH) {
        canvas.width = targetBW;
        canvas.height = targetBH;
      }
      cssW = nextW;
      cssH = nextH;
      dpr = nextDpr;
      layout = computeLayout(cssW, cssH);
      return layout;
    }

    function getDeckStateSafe(id, atTime) {
      if (!decks || typeof decks.getDeckState !== 'function') return null;
      return decks.getDeckState(id, atTime);
    }

    function resolvePreviewForDeck(deckId, deckState, scrollRect, ovRect) {
      if (!deckState || !deckState.loaded || deckState.duration <= 0) return null;

      // Active pointer drag-seek preview takes visual precedence during pointer drag
      if (dragState && dragState.deckId === deckId) {
        const qSec = quantizeSeekTarget(dragState.rawTargetSec, deckState);
        const nv = resolveDeckView(deckState, { width: scrollRect.w, windowSec });
        const scrollX = trackTimeToScrollX(qSec, nv);
        return {
          mode: 'seek',
          targetSec: qSec,
          scrollX,
          clampedScrollX: clamp(scrollX, 0, scrollRect.w),
          inScrollViewport: scrollX >= 0 && scrollX <= scrollRect.w,
          overviewX: overviewTimeToX(qSec, deckState.duration, ovRect.w),
          label: 'SEEK ' + formatSec(qSec),
        };
      }

      const jp = jumpPreviews[deckId];
      if (!jp || !Number.isFinite(jp.deltaBeats) || jp.deltaBeats === 0) return null;
      const computed = computeJumpPreview(deckState, jp.deltaBeats, {
        width: scrollRect.w,
        overviewWidth: ovRect.w,
        windowSec,
      });
      if (!computed) return null;
      return Object.assign({ mode: 'jump' }, computed);
    }

    function drawOverviewStrip(deckId, deckState, rect, vis, preview, neg) {
      ctx2d.save();
      ctx2d.fillStyle = neg ? 'rgba(11, 11, 11, 0.04)' : 'rgba(237, 237, 237, 0.04)';
      ctx2d.fillRect(rect.x, rect.y, rect.w, rect.h);

      const dur = deckState && deckState.duration > 0 ? deckState.duration : 0;
      const pos = deckState && Number.isFinite(deckState.offset) ? deckState.offset : 0;
      const peaks = deckState && deckState.peaks;
      const ov = peaks && peaks.overview;

      if (ov && ov.length > 0 && dur > 0) {
        const playX = rect.x + overviewTimeToX(pos, dur, rect.w);
        ctx2d.fillStyle = neg ? 'rgba(11, 11, 11, 0.07)' : 'rgba(237, 237, 237, 0.07)';
        ctx2d.fillRect(rect.x, rect.y, Math.max(0, playX - rect.x), rect.h);

        // Waveform full-track envelope
        const n = ov.length;
        const barW = Math.max(1, rect.w / n);
        const midY = rect.y + rect.h * 0.5;
        const maxHalf = Math.max(2, (rect.h - 3) * 0.5);
        ctx2d.globalAlpha = vis.alpha;
        ctx2d.fillStyle = vis.overviewFill;
        for (let i = 0; i < n; i++) {
          const amp = ov[i];
          if (amp <= 0.005) continue;
          const h = Math.max(1, amp * maxHalf * 2);
          const bx = rect.x + (i / n) * rect.w;
          ctx2d.fillRect(bx, midY - h * 0.5, Math.ceil(barW), h);
        }
        ctx2d.globalAlpha = 1;

        // Visible scrolling viewport window indicator bracket on overview
        const range = getVisibleTimeRange(resolveDeckView(deckState, { width: rect.w, windowSec }));
        const vx0 = rect.x + overviewTimeToX(range.startSec, dur, rect.w);
        const vx1 = rect.x + overviewTimeToX(range.endSec, dur, rect.w);
        ctx2d.strokeStyle = neg ? 'rgba(11, 11, 11, 0.32)' : 'rgba(237, 237, 237, 0.34)';
        ctx2d.lineWidth = 1;
        ctx2d.strokeRect(vx0 + 0.5, rect.y + 0.5, Math.max(2, vx1 - vx0), rect.h - 1);

        // Jump or drag-seek preview marker on overview
        if (preview) {
          const px = rect.x + preview.overviewX;
          const xMin = Math.min(playX, px);
          const xSpan = Math.abs(px - playX);
          ctx2d.fillStyle = vis.jumpBand;
          ctx2d.fillRect(xMin, rect.y, xSpan, rect.h);

          ctx2d.strokeStyle = vis.jumpColor;
          ctx2d.lineWidth = 1.5;
          ctx2d.beginPath();
          ctx2d.moveTo(px, rect.y);
          ctx2d.lineTo(px, rect.y + rect.h);
          ctx2d.stroke();
        }

        // Playhead marker on overview
        ctx2d.fillStyle = vis.playhead;
        ctx2d.fillRect(Math.round(playX) - 0.5, rect.y, 1.5, rect.h);
      }

      // Subtle hairline border
      ctx2d.strokeStyle = neg ? 'rgba(11, 11, 11, 0.16)' : 'rgba(237, 237, 237, 0.16)';
      ctx2d.lineWidth = 1;
      ctx2d.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
      ctx2d.restore();
    }

    function drawScrollingLane(deckId, deckState, rect, vis, preview, neg) {
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(rect.x, rect.y, rect.w, rect.h);
      ctx2d.clip();

      ctx2d.fillStyle = neg ? 'rgba(11, 11, 11, 0.03)' : 'rgba(237, 237, 237, 0.025)';
      ctx2d.fillRect(rect.x, rect.y, rect.w, rect.h);

      const midY = rect.y + rect.h * 0.5;
      // Center zero-axis hairline
      ctx2d.strokeStyle = neg ? 'rgba(11, 11, 11, 0.10)' : 'rgba(237, 237, 237, 0.10)';
      ctx2d.lineWidth = 1;
      ctx2d.beginPath();
      ctx2d.moveTo(rect.x, Math.round(midY) + 0.5);
      ctx2d.lineTo(rect.x + rect.w, Math.round(midY) + 0.5);
      ctx2d.stroke();

      if (deckState && deckState.loaded && deckState.duration > 0) {
        const view = resolveDeckView(deckState, { width: rect.w, windowSec });

        // Beat & bar grid lines (rate-scaled so synced A & B align vertically)
        const markers = getVisibleBeatMarkers(deckState, { width: rect.w, windowSec });
        const editingGrid = gridEditDeck === deckId;
        for (let i = 0; i < markers.length; i++) {
          const m = markers[i];
          const gx = rect.x + m.x;
          ctx2d.strokeStyle = m.isBar ? vis.gridBar : vis.gridBeat;
          ctx2d.lineWidth = m.isBar ? 1.75 : 1;
          ctx2d.beginPath();
          ctx2d.moveTo(gx, rect.y);
          ctx2d.lineTo(gx, rect.y + rect.h);
          ctx2d.stroke();

          if (m.isBar) {
            ctx2d.fillStyle = vis.gridBarAccent;
            ctx2d.fillRect(gx - 2, rect.y, 4.5, 4);
            if (m.barIndex >= 0) {
              ctx2d.font = 'bold 9px "Fragment Mono", ui-monospace, Menlo, Consolas, monospace';
              ctx2d.textAlign = 'left';
              ctx2d.textBaseline = 'top';
              ctx2d.fillText(String(m.barIndex + 1), gx + 4, rect.y + 2);
            }
          } else if (editingGrid) {
            ctx2d.fillStyle = vis.gridBar;
            ctx2d.fillRect(gx - 1.5, rect.y + rect.h - 4, 3, 4);
          }
        }

        // Peak pyramid waveform rendering
        const peaks = deckState.peaks;
        if (peaks && Array.isArray(peaks.levels) && peaks.levels.length > 0 && view.pxPerWallSec > 0) {
          const spp = (peaks.sampleRate * view.playbackRate) / view.pxPerWallSec;
          const level = BG && typeof BG.selectPyramidLevel === 'function'
            ? BG.selectPyramidLevel(peaks, spp)
            : peaks.levels[0];

          if (level && level.count > 0 && level.binDuration > 0) {
            const halfH = Math.max(4, (rect.h - 6) * 0.5);
            const colStep = rect.w > 960 ? 2 : 1;
            const dur = deckState.duration;
            const binDur = level.binDuration;
            const maxBin = level.count - 1;
            const isFiltered = vis.kind === 'layer-cut' || vis.kind === 'air-cut';

            ctx2d.globalAlpha = vis.alpha;
            for (let px = 0; px < rect.w; px += colStep) {
              const t0 = scrollXToTrackTime(px, view);
              const t1 = scrollXToTrackTime(px + colStep, view);
              if (t1 < 0 || t0 > dur) continue;
              const b0 = clamp(Math.floor(Math.max(0, t0) / binDur), 0, maxBin);
              const b1 = clamp(Math.floor(Math.min(dur, t1) / binDur), b0, maxBin);

              let mn = 0;
              let mx = 0;
              let rmsMax = 0;
              for (let b = b0; b <= b1; b++) {
                if (level.min[b] < mn) mn = level.min[b];
                if (level.max[b] > mx) mx = level.max[b];
                if (level.rms[b] > rmsMax) rmsMax = level.rms[b];
              }

              const topAmp = Math.abs(mx) * vis.bodyScale;
              const botAmp = Math.abs(mn) * vis.bodyScale;
              const yTop = midY - Math.max(1, topAmp * halfH);
              const yBot = midY + Math.max(1, botAmp * halfH);
              const barH = Math.max(1, yBot - yTop);

              if (isFiltered) {
                // Hollowed low-cut silhouette: emphasize upper/outer band edges to read as high-passed
                const edgeH = Math.max(1.5, Math.min(barH * 0.35, 5));
                ctx2d.fillStyle = vis.fillStyle;
                ctx2d.fillRect(rect.x + px, yTop, colStep, barH);
                ctx2d.fillStyle = vis.coreStyle;
                ctx2d.fillRect(rect.x + px, yTop, colStep, edgeH);
                ctx2d.fillRect(rect.x + px, yBot - edgeH, colStep, edgeH);
              } else {
                ctx2d.fillStyle = vis.fillStyle;
                ctx2d.fillRect(rect.x + px, yTop, colStep, barH);
                const rmsH = Math.max(1, rmsMax * halfH * vis.coreScale * 2);
                ctx2d.fillStyle = vis.coreStyle;
                ctx2d.fillRect(rect.x + px, midY - rmsH * 0.5, colStep, rmsH);
              }
            }
            ctx2d.globalAlpha = 1;
          }
        }

        // Beat Jump or drag-seek ghost preview overlay
        if (preview) {
          const cx = rect.x + view.centerX;
          const tx = rect.x + preview.clampedScrollX;
          const bandX = Math.min(cx, tx);
          const bandW = Math.abs(tx - cx);
          ctx2d.fillStyle = vis.jumpBand;
          ctx2d.fillRect(bandX, rect.y, bandW, rect.h);

          ctx2d.save();
          ctx2d.strokeStyle = vis.jumpColor;
          ctx2d.lineWidth = 1.75;
          ctx2d.setLineDash([4, 3]);
          ctx2d.beginPath();
          ctx2d.moveTo(tx, rect.y);
          ctx2d.lineTo(tx, rect.y + rect.h);
          ctx2d.stroke();
          ctx2d.restore();

          const offArrow = !preview.inScrollViewport
            ? (preview.scrollX > rect.w ? ' →' : '← ')
            : '';
          const tagText = preview.scrollX < 0 ? offArrow + preview.label : preview.label + offArrow;
          const tagX = clamp(tx + (preview.scrollX > rect.w * 0.72 ? -76 : 6), rect.x + 4, rect.x + rect.w - 80);
          drawRoundedBadge(ctx2d, tagX, rect.y + rect.h - 18, tagText, vis.jumpColor, '#090909');
        }
      }

      // Deck role & EQ badge (top-left inside lane)
      const badgeLabel = 'DECK ' + deckId + ' · ' + vis.badge;
      drawRoundedBadge(ctx2d, rect.x + 5, rect.y + 4, badgeLabel, vis.badgeBg, vis.badgeText);

      if (gridEditDeck === deckId) {
        const hint = 'GRID EDIT · CLICK BEAT = BAR 1';
        ctx2d.save();
        ctx2d.font = '10px "Fragment Mono", ui-monospace, Menlo, Consolas, monospace';
        const hw = Math.ceil(ctx2d.measureText(hint).width) + 10;
        ctx2d.restore();
        drawRoundedBadge(ctx2d, Math.max(rect.x + 5, rect.x + rect.w - hw - 5), rect.y + 4, hint, vis.gridBarAccent, '#090909');
      }

      ctx2d.restore();
    }

    function drawFocusOutline(rect, vis) {
      ctx2d.save();
      ctx2d.strokeStyle = vis.focusOutline;
      ctx2d.lineWidth = 1.5;
      ctx2d.strokeRect(rect.x + 0.75, rect.y + 0.75, rect.w - 1.5, rect.h - 1.5);

      // Corner bracket accents for crisp focus legibility
      const c = 8;
      ctx2d.lineWidth = 2.25;
      const x0 = rect.x + 1;
      const y0 = rect.y + 1;
      const x1 = rect.x + rect.w - 1;
      const y1 = rect.y + rect.h - 1;
      ctx2d.beginPath();
      ctx2d.moveTo(x0, y0 + c); ctx2d.lineTo(x0, y0); ctx2d.lineTo(x0 + c, y0);
      ctx2d.moveTo(x1 - c, y0); ctx2d.lineTo(x1, y0); ctx2d.lineTo(x1, y0 + c);
      ctx2d.moveTo(x0, y1 - c); ctx2d.lineTo(x0, y1); ctx2d.lineTo(x0 + c, y1);
      ctx2d.moveTo(x1 - c, y1); ctx2d.lineTo(x1, y1); ctx2d.lineTo(x1, y1 - c);
      ctx2d.stroke();
      ctx2d.restore();
    }

    function drawSharedCenterPlayhead(neg) {
      if (!layout) return;
      const px = Math.round(layout.centerX) + 0.5;
      const yTop = layout.scrollA.y;
      const yBot = layout.scrollB.y + layout.scrollB.h;
      const color = neg ? '#0b0b0b' : '#ffffff';

      ctx2d.save();
      ctx2d.strokeStyle = color;
      ctx2d.lineWidth = 1.5;
      ctx2d.beginPath();
      ctx2d.moveTo(px, yTop);
      ctx2d.lineTo(px, yBot);
      ctx2d.stroke();

      // Top & bottom center playhead triangles
      ctx2d.fillStyle = color;
      ctx2d.beginPath();
      ctx2d.moveTo(px - 4.5, yTop);
      ctx2d.lineTo(px + 4.5, yTop);
      ctx2d.lineTo(px, yTop + 5);
      ctx2d.closePath();
      ctx2d.fill();

      ctx2d.beginPath();
      ctx2d.moveTo(px - 4.5, yBot);
      ctx2d.lineTo(px + 4.5, yBot);
      ctx2d.lineTo(px, yBot - 5);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.restore();
    }

    function render(atTime) {
      if (!layout) resize();
      if (!layout) return;

      const neg = !!isNegative();
      ctx2d.save();
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, cssW, cssH);

      const stA = getDeckStateSafe('A', atTime);
      const stB = getDeckStateSafe('B', atTime);
      const visA = describeDeckVisualState(stA, { negative: neg });
      const visB = describeDeckVisualState(stB, { negative: neg });

      const prevA = resolvePreviewForDeck('A', stA, layout.scrollA, layout.overviewA);
      const prevB = resolvePreviewForDeck('B', stB, layout.scrollB, layout.overviewB);

      drawOverviewStrip('A', stA, layout.overviewA, visA, prevA, neg);
      drawScrollingLane('A', stA, layout.scrollA, visA, prevA, neg);
      drawScrollingLane('B', stB, layout.scrollB, visB, prevB, neg);
      drawOverviewStrip('B', stB, layout.overviewB, visB, prevB, neg);

      // Center A/B divider seam
      ctx2d.fillStyle = neg ? 'rgba(11, 11, 11, 0.22)' : 'rgba(237, 237, 237, 0.22)';
      ctx2d.fillRect(layout.scrollA.x, layout.dividerY - 0.5, layout.scrollA.w, 1);

      if (visA.focused) drawFocusOutline(layout.deckA, visA);
      if (visB.focused) drawFocusOutline(layout.deckB, visB);

      drawSharedCenterPlayhead(neg);
      ctx2d.restore();
    }

    function clientToLocal(e) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
    }

    function targetSecFromPointer(localX, region, rect, deckState) {
      if (!deckState || deckState.duration <= 0) return 0;
      const relX = localX - rect.x;
      if (region === 'overview') {
        return overviewXToTime(relX, deckState.duration, rect.w);
      }
      const nv = resolveDeckView(deckState, { width: rect.w, windowSec, clamp: true });
      return scrollXToTrackTime(relX, nv);
    }

    function onPointerDown(e) {
      if (e.button && e.button !== 0) return;
      if (!layout) resize();
      if (!layout || !decks) return;

      const pt = clientToLocal(e);
      const hit = hitTest(pt.x, pt.y, layout);
      if (!hit) return;

      if (typeof decks.setFocusedDeck === 'function') {
        decks.setFocusedDeck(hit.deckId);
      }
      if (onFocusChange) onFocusChange(hit.deckId);

      const st = getDeckStateSafe(hit.deckId);
      if (!st || !st.loaded || st.duration <= 0) return;

      const rawTargetSec = targetSecFromPointer(pt.x, hit.region, hit.rect, st);
      if (hit.region === 'scroll' && gridEditDeck === hit.deckId) {
        if (decks && typeof decks.setDownbeatAt === 'function') {
          const res = decks.setDownbeatAt(hit.deckId, rawTargetSec);
          if (onSetDownbeat && res && res.ok) onSetDownbeat(res);
        } else if (onSetDownbeat) {
          onSetDownbeat({ ok: true, deckId: hit.deckId, snappedSec: rawTargetSec });
        }
        return;
      }
      dragState = {
        pointerId: e.pointerId,
        deckId: hit.deckId,
        region: hit.region,
        rect: hit.rect,
        rawTargetSec,
      };
      if (typeof canvas.setPointerCapture === 'function') {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      }
    }

    function onPointerMove(e) {
      if (!dragState || dragState.pointerId !== e.pointerId) return;
      const st = getDeckStateSafe(dragState.deckId);
      if (!st || !st.loaded || st.duration <= 0) return;
      const pt = clientToLocal(e);
      dragState.rawTargetSec = targetSecFromPointer(pt.x, dragState.region, dragState.rect, st);
    }

    function onPointerUp(e) {
      if (!dragState || dragState.pointerId !== e.pointerId) return;
      const active = dragState;
      dragState = null;

      const st = getDeckStateSafe(active.deckId);
      if (!st || !st.loaded || st.duration <= 0) return;
      const pt = clientToLocal(e);
      const targetSec = targetSecFromPointer(pt.x, active.region, active.rect, st);

      if (decks && typeof decks.seekTo === 'function') {
        const res = decks.seekTo(targetSec, active.deckId);
        if (onSeek && res && res.ok) onSeek(res);
      }
    }

    function onPointerCancel(e) {
      if (!dragState || dragState.pointerId !== e.pointerId) return;
      dragState = null;
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => resize());
      try { resizeObserver.observe(canvas); } catch (_) {}
    }

    resize();

    return {
      render,
      resize,
      setJumpPreview,
      clearJumpPreview,
      getJumpPreview,
      setGridEditDeck,
      getGridEditDeck,
      cancelDrag() { dragState = null; },
      getLayout() { return layout; },
      setWindowSec(sec) {
        if (Number.isFinite(sec) && sec > 0) {
          windowSec = clamp(sec, MIN_WINDOW_SEC, MAX_WINDOW_SEC);
        }
        return windowSec;
      },
      get windowSec() { return windowSec; },
      destroy() {
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerCancel);
        if (resizeObserver) resizeObserver.disconnect();
        dragState = null;
      },
    };
  }

  const api = {
    DEFAULT_WINDOW_SEC,
    trackTimeToScrollX,
    scrollXToTrackTime,
    getVisibleTimeRange,
    getVisibleBeatMarkers,
    computeJumpPreview,
    overviewTimeToX,
    overviewXToTime,
    quantizeSeekTarget,
    computeLayout,
    hitTest,
    describeDeckVisualState,
    create,
  };

  if (typeof window !== 'undefined') window.Waveform = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
