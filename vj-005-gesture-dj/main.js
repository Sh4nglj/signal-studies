/* main.js
   VJ-005 / Gesture DJ runtime boot.
   Wires the reused WebGL2 jellyfish stage (all 6 Species, all 8 Readings, context-loss
   recovery), procedural dual-demo startup synthesis, local audio drag-and-drop / file-picker
   loading on Deck A & Deck B, and live spectral audio reactivity. */
function boot() {
  'use strict';

  const TAU = Math.PI * 2;
  const $ = q => document.querySelector(q);
  const $$ = q => [...document.querySelectorAll(q)];
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const mix = (a, b, t) => a + (b - a) * t;

  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = $('#view');
  const stageEl = $('#stage');
  const hudEl = $('#hud');
  const hudShowEl = $('#hud-show');
  const gel = Gel.make(21);

  let sayTimer = 0;
  function say(text, ms) {
    const el = $('#say');
    if (!el) return;
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => el.classList.remove('on'), ms || 2600);
  }

  let E = null;
  try {
    E = Stage.start(canvas, {
      onLost() {
        turn = null;
        say('Graphics context lost — recovering', 5000);
      },
      onRestore() {
        turn = null;
        half = 2;
        once = true;
        const L = READINGS[now.reading];
        morph.snap(L && L.trace ? 2 : now.species);
        fit();
        warmFields();
        say('Graphics restored');
      },
    });
  } catch (err) {
    console.error('Stage.start failed:', err);
  }
  if (!E) {
    stageEl.classList.add('dead');
  }

  // Six jellyfish Species traits reused from VJ-003 / Scyphozoa
  const SPECIES_TRAITS = [
    { name: 'Aurelia', T: 2.3, sq: 0.74, lag: 0.62, tail: 1.0, trail: 0.26, glow: 0.26, gloss: 0.12, flow: 0.55, veil: 0.95, lamp: { tubes: 8, tubeW: 0.030, relief: 0.045 } },
    { name: 'Corona', T: 2.1, sq: 0.62, lag: 0.70, tail: 0.70, trail: 0.34, glow: 0.34, gloss: 0.55, flow: 0.25, flesh: 1, lamp: { soft: 1, relief: 0.24 } },
    { name: 'Specimen', T: 1.6, sq: 0.80, lag: 0.30, tail: 0.30, trail: 0.20, glow: 0.16, gloss: 0.10, flow: 0.45, veil: 0.62, lamp: { panel: 1, relief: 0 } },
    { name: 'Alarm', T: 1.2, sq: 0.52, lag: 0.18, tail: 0.42, trail: 0.44, glow: 0.46, gloss: 0, flow: 1.40, alarm: 1, dim: 0.36, lamp: { tubes: 19, tubeW: 0.020, relief: 0.05 } },
    { name: 'Chrysaora', T: 1.9, sq: 0.78, lag: 0.42, tail: 0.60, trail: 0.30, glow: 0.24, gloss: 0.30, flow: 0.40, lamp: { tubes: 16, tubeW: 0.017, relief: 0.03 } },
    { name: 'Phyllorhiza', T: 2.0, sq: 0.70, lag: 0.46, tail: 0.55, trail: 0.28, glow: 0.22, gloss: 0.40, flow: 0.45, water: 0.35, lamp: { soft: 1, relief: 0.24 } },
  ];

  // Eight visual Reading treatments (hotkeys Q W E R T Y U O)
  const READINGS = [
    { name: 'Film', surf: 1, limbs: 1, veil: 1 },
    { name: 'Rays', rays: 1, surf: 0.04, limbs: 0.55 },
    { name: 'Rings', rings: 1, surf: 0.03, limbs: 0.35 },
    { name: 'Spiral', dots: 0.95, web: 0.55, lay: 1, limbs: 0.25 },
    { name: 'Matrix', dots: 1, lay: 0, limbs: 0 },
    { name: 'Trace', surf: 0.62, limbs: 1, veil: 0.35, piv: 1, trace: 1 },
    { name: 'Metal' },
    { name: 'Polar', dots: 1, lay: 2, limbs: 0.35, surf: 0.02 },
  ];

  // Default to dark-field Positive print (neg = 0)
  const now = { species: 0, reading: 0, neg: 0 };
  const v = {
    surf: 1, rays: 0, rings: 0, dots: 0, web: 0, limbs: 1, veil: 0.95,
    water: 0, piv: 0, trace: 0, flesh: 0, alarm: 0, dim: 1,
    sq: 0.74, lag: 0.62, tail: 1.0, trail: 0.26, glow: 0.26, gloss: 0.12, flow: 0.55, lay: 1,
  };
  const tg = Object.assign({}, v);

  const morph = Jelly.morph(0);
  const spec = Stage.spectrum();
  const lamps = new Float32Array(64);
  const panel = new Float32Array(64).fill(0.85);
  const pulseBuf = new Float32Array(Jelly.NP * 4);
  const zeroPan = [0, 0];
  const turnOut = [0, 0, 0, 0];
  const viewTilt = [0, 0];
  const tilt = [0, 0];
  let tiltTo = [0, 0];
  const tint = Stage.TINT[0].slice();
  const tintTarget = Stage.TINT[0].slice();
  const humSpec = [0, 0];
  const ring = [0, 0, 0, 0];
  const drops = [];
  const layers = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];

  let T = 0;
  let flowT = 0;
  let humPhase = 0;
  let growT = 0;
  let breath = 1.4;
  let lastSqueeze = -9;
  let prevSub = 0;
  let kickEnv = 0;
  let burstEnv = 0;
  let pendingSwapRing = 0;
  let swapPulseTimer = 0;
  let half = 2;
  let turn = null;
  let pulses = [];
  let scale = 1;
  let slow = 0;
  let fast = 0;
  let recoverWait = 0;
  let lastFrameMs = 0;
  let once = true;
  let shown = null;
  const baseLite = E ? E.body.lite : false;

  // ---- Hand Tracking & Split-Hand DJ Conditioner ----
  const hands = window.Hands ? Hands.make() : null;
  const conditioner = window.Conditioner ? Conditioner.make() : null;
  const handMonitorEl = $('#hand-monitor');
  const handCanvas = $('#hand-canvas');
  const hmStatusEl = $('#hm-status');
  const hmLeftEl = $('#hm-left');
  const hmRightEl = $('#hm-right');
  const hmGestureEl = $('#hm-gesture');
  const camBtn = $('#cam-btn');

  let gestureState = conditioner ? conditioner.getState() : null;
  let gestureOffsetsDirty = false;
  let prevGesturePinching = false;
  let pendingGestureFreezeReleaseAt = null;
  let heldGestureFreezeAmt = 0;
  let prevGestureFreezeOffset = 0;
  let lastMonitorOverlayMs = -Infinity;

  function updateCamUi() {
    const camState = hands ? hands.state : 'off';
    const showMonitor = !!(
      handMonitorEl &&
      !hudEl.classList.contains('off') &&
      hands &&
      (camState === 'on' || camState === 'opening' || hands.list.length > 0)
    );
    if (handMonitorEl) {
      handMonitorEl.classList.toggle('on', showMonitor);
      handMonitorEl.setAttribute('aria-hidden', String(!showMonitor));
    }
    if (camBtn) {
      camBtn.setAttribute('aria-pressed', String(camState === 'on' || camState === 'opening'));
      if (camState === 'opening') camBtn.textContent = 'Opening…';
      else if (camState === 'on') camBtn.textContent = 'Cam On [C]';
      else camBtn.textContent = 'Camera [C]';
    }
    if (hmStatusEl) {
      if (camState === 'opening') hmStatusEl.textContent = 'OPENING';
      else if (camState === 'on') hmStatusEl.textContent = (hands.how || 'ON') + (hands.ms > 0 ? ' ' + Math.round(hands.ms) + 'ms' : '');
      else if (hands && hands.list.length > 0) hmStatusEl.textContent = 'SIM';
      else hmStatusEl.textContent = 'OFF';
    }
  }

  function describeCameraError(err) {
    const name = err && err.name ? String(err.name) : '';
    const msg = err && err.message ? String(err.message) : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Camera permission denied — allow webcam or use HUD controls';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No webcam found — keyboard and mouse controls active';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Camera busy in another app';
    }
    return 'Camera unavailable' + (msg ? ': ' + msg : '');
  }

  async function toggleCamera() {
    if (!hands) {
      say('Hand tracking unavailable');
      return false;
    }
    if (hands.state === 'on' || hands.state === 'opening') {
      hands.stop();
      if (prevGesturePinching && waveform) {
        waveform.clearJumpPreview();
        prevGesturePinching = false;
      }
      updateCamUi();
      say('Camera off — offsets gliding to neutral');
      return false;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      say('Webcam API unavailable in this browser', 4000);
      return false;
    }
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    try {
      const startPromise = hands.start();
      updateCamUi();
      say('Opening camera…', 3000);
      const ok = await startPromise;
      updateCamUi();
      if (ok) {
        say('Camera on (' + (hands.how || 'ready') + ')');
      }
      return !!ok;
    } catch (err) {
      console.warn('Camera start failed:', err);
      updateCamUi();
      say(describeCameraError(err), 4500);
      return false;
    }
  }

  if (hands) {
    hands.onError = err => {
      updateCamUi();
      say(describeCameraError(err), 4000);
    };
  }

  function drawHandMonitorOverlay(tMs, g) {
    if (!handCanvas || !hands) return;
    if (tMs - lastMonitorOverlayMs < 40) return;
    lastMonitorOverlayMs = tMs;

    hands.monitor(handCanvas, tMs, !!now.neg);

    const ctx2d = handCanvas.getContext('2d');
    if (!ctx2d || !hands.list.length) return;

    const W = handCanvas.width;
    const Hh = handCanvas.height;
    const ink = now.neg ? '#0b0b0b' : '#ededed';
    const paper = now.neg ? '#ececec' : '#090909';
    const aspect = hands.aspect || (4 / 3);
    const cut = aspect > 4 / 3 ? (aspect - 4 / 3) / 2 : 0;
    const sy = aspect < 4 / 3 ? aspect * 0.75 : 1;
    const mapPt = (h, i) => [
      ((h.p[i * 2] - cut) / Math.min(aspect, 4 / 3)) * W,
      ((h.p[i * 2 + 1] - 0.5) / sy + 0.5) * Hh,
    ];

    ctx2d.save();
    ctx2d.font = 'bold 10px "Fragment Mono", ui-monospace, Menlo, Consolas, monospace';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'middle';

    for (let i = 0; i < hands.list.length; i++) {
      const h = hands.list[i];
      if (!h || h.lost) continue;
      const isLeft = h.side === 'Left';
      const [px, py] = mapPt(h, 9);
      const bx = clamp(px, 12, W - 12);
      const by = clamp(py - 14, 10, Hh - 10);
      const isFist = isLeft ? !!(g && g.left.shut) : !!(g && g.right.shut);
      const isPinch = !isLeft && !!(g && g.right.pinching);

      // Crisp L / R handedness pill over tracked palm
      ctx2d.fillStyle = (isFist || isPinch) ? ink : paper;
      ctx2d.fillRect(bx - 8, by - 7, 16, 14);
      ctx2d.strokeStyle = ink;
      ctx2d.lineWidth = 1;
      ctx2d.strokeRect(bx - 8 + 0.5, by - 7 + 0.5, 15, 13);
      ctx2d.fillStyle = (isFist || isPinch) ? paper : ink;
      ctx2d.fillText(isLeft ? 'L' : 'R', bx, by + 0.5);

      // Fist ring indicator around palm center
      if (isFist) {
        ctx2d.beginPath();
        ctx2d.arc(px, py, 10, 0, TAU);
        ctx2d.strokeStyle = ink;
        ctx2d.lineWidth = 1.8;
        ctx2d.stroke();
      }
      // Pinch drag vector from anchor X to current X on Right Hand
      if (isPinch && g && g.right.pinchAnchorX !== null) {
        const ax = (((g.right.pinchAnchorX * aspect) - cut) / Math.min(aspect, 4 / 3)) * W;
        ctx2d.beginPath();
        ctx2d.moveTo(ax, py);
        ctx2d.lineTo(px, py);
        ctx2d.strokeStyle = ink;
        ctx2d.lineWidth = 2;
        ctx2d.stroke();
      }
    }
    ctx2d.restore();
  }

  function renderHandMonitorBadges(g) {
    updateCamUi();
    if (!g) return;
    if (hmLeftEl) {
      let txt = 'L · --';
      let cls = 'hm-badge';
      if (g.left.present) {
        cls += ' active';
        if (g.doubleFistArmed) { txt = 'L · POP ARM'; cls += ' alert'; }
        else if (g.singleFreeze) { txt = 'L · FREEZE'; cls += ' alert'; }
        else if (g.left.shut) { txt = 'L · FIST'; cls += ' alert'; }
        else { txt = 'L · REV ' + Math.round(g.offsets.reverb * 100) + '%'; }
      }
      hmLeftEl.textContent = txt;
      hmLeftEl.className = cls;
    }
    if (hmRightEl) {
      let txt = 'R · --';
      let cls = 'hm-badge';
      if (g.right.present) {
        cls += ' active';
        if (g.doubleFistArmed) { txt = 'R · POP ARM'; cls += ' alert'; }
        else if (g.right.pinching) {
          const jb = g.jumpPreview;
          txt = 'R · PINCH' + (jb ? ' ' + (jb > 0 ? '+' : '') + jb + 'b' : '');
          cls += ' alert';
        } else if (g.right.shut) {
          txt = 'R · FIST';
          cls += ' alert';
        } else if (Math.abs(g.offsets.filter) > 0.05) {
          txt = 'R · ' + (g.offsets.filter > 0 ? 'HPF ' : 'LPF ') + Math.round(Math.abs(g.offsets.filter) * 100) + '%';
        } else {
          txt = 'R · NEUTRAL';
        }
      }
      hmRightEl.textContent = txt;
      hmRightEl.className = cls;
    }
    if (hmGestureEl) {
      let label = 'SHOW HANDS';
      let active = false;
      if (g.doubleFistArmed) {
        label = 'DOUBLE FIST — OPEN TO ADVANCE';
        active = true;
      } else if (g.buildUpWash) {
        label = 'HOLD FISTS ' + Math.round(g.doubleFistProgress * 100) + '%';
        active = true;
      } else if (g.right.pinching) {
        label = g.jumpPreview
          ? 'BEAT JUMP ' + (g.jumpPreview > 0 ? '+' : '') + g.jumpPreview + ' BEATS'
          : 'PINCH DRAG X TO BEAT JUMP';
        active = true;
      } else if (g.singleFreeze) {
        label = 'FREEZE / WASH ACTIVE';
        active = true;
      } else if (g.twoHands && g.offsets.spread > 0.12) {
        label = 'SPREAD ' + Math.round(g.offsets.spread * 100) + '%';
        active = true;
      } else if (g.anyPresent) {
        const spPct = Math.round(g.offsets.species * 100);
        const tiltTag = g.offsets.speciesTilt > 0.25 ? ' CRISP' : (g.offsets.speciesTilt < -0.25 ? ' DEEP' : '');
        label = 'SPECIES ' + spPct + '%' + tiltTag;
        active = true;
      } else if (hands && hands.state === 'opening') {
        label = 'STARTING WEBCAM…';
      }
      hmGestureEl.textContent = label;
      hmGestureEl.classList.toggle('active', active);
    }
  }

  function stepGestures(dt, tMs) {
    if (!hands || !conditioner) return;
    if (hands.state === 'on') {
      hands.pump(tMs);
    }
    const trackingActive = hands.state === 'on' || hands.list.length > 0;
    if (trackingActive) {
      hands.step(dt);
    }
    if (!trackingActive && !gestureOffsetsDirty) {
      if (hands.state === 'opening') updateCamUi();
      return;
    }

    const g = conditioner.step(dt, hands);
    gestureState = g;

    if (g.freezeEntered) {
      pendingGestureFreezeReleaseAt = null;
      heldGestureFreezeAmt = 0;
      say('Freeze / Wash (Left fist)');
    }
    if (g.freezeReleased && decks) {
      const mix = decks.getMixState();
      const q = decks.getNextQuantizedTime(mix.primary, 'beat');
      const releaseWhen = q && q.ctxTime !== null ? q.ctxTime : null;
      if (releaseWhen !== null && ctx && releaseWhen > ctx.currentTime + 0.008) {
        pendingGestureFreezeReleaseAt = releaseWhen;
        heldGestureFreezeAmt = Math.max(0.35, prevGestureFreezeOffset);
      } else {
        pendingGestureFreezeReleaseAt = null;
        heldGestureFreezeAmt = 0;
      }
    }
    if (pendingGestureFreezeReleaseAt !== null) {
      if (!ctx || ctx.currentTime >= pendingGestureFreezeReleaseAt || g.singleFreeze || g.doubleFistArmed) {
        pendingGestureFreezeReleaseAt = null;
        heldGestureFreezeAmt = 0;
      }
    }
    prevGestureFreezeOffset = g.offsets.freeze;

    const effectiveFreezeOffset = pendingGestureFreezeReleaseAt !== null
      ? heldGestureFreezeAmt
      : g.offsets.freeze;

    if (decks && decks.fx) {
      decks.fx.setGestureOffsets({
        filter: g.offsets.filter,
        reverb: g.offsets.reverb,
        species: g.offsets.species,
        speciesTilt: g.offsets.speciesTilt,
        spread: g.offsets.spread,
        freeze: effectiveFreezeOffset,
      });
    }

    // Pinch-Locked Beat Jump preview & commit
    if (g.right.pinching) {
      if (waveform && decks) {
        waveform.setJumpPreview(decks.getMixState().focused, g.jumpPreview);
      }
      prevGesturePinching = true;
    } else if (prevGesturePinching) {
      prevGesturePinching = false;
      if (waveform) waveform.clearJumpPreview();
    }
    if (g.jumpCommit !== 0 && decks) {
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
      const res = decks.beatJump(g.jumpCommit);
      if (res && res.ok) {
        say('Beat Jump ' + (g.jumpCommit > 0 ? '+' : '') + g.jumpCommit + 'b · Deck ' + res.deckId);
      }
      renderDeckUi();
    }

    // Double-Fist Pop quantized mix-stage advance
    if (g.stageAdvance) {
      handleAdvanceMixStage();
    }

    const hasActiveOffsets =
      Math.abs(g.offsets.filter) > 0 ||
      g.offsets.reverb > 0 ||
      g.offsets.species > 0 ||
      Math.abs(g.offsets.speciesTilt) > 0 ||
      g.offsets.spread > 0 ||
      effectiveFreezeOffset > 0 ||
      pendingGestureFreezeReleaseAt !== null ||
      g.anyPresent ||
      hands.list.length > 0;

    if (!hasActiveOffsets && !trackingActive) {
      gestureOffsetsDirty = false;
    } else {
      gestureOffsetsDirty = true;
    }

    if ((hands.state === 'on' || hands.list.length > 0) && !hudEl.classList.contains('off')) {
      drawHandMonitorOverlay(tMs, g);
    }
  }

  // ---- Audio & Dual-Deck Engine ----
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = AudioCtx ? new AudioCtx({ latencyHint: 'interactive' }) : null;
  const decks = ctx ? Decks.make(ctx, {
    onDeckChange: () => renderDeckUi(),
    onMixChange: mix => {
      if (mix && mix.stage !== 'swapped') clearTimeout(swapPulseTimer);
      renderDeckUi();
    },
    onBassSwap: ev => scheduleBassSwapPulse(ev),
  }) : null;

  const waveformCanvas = $('#waveform-canvas');
  const waveform = waveformCanvas && decks && window.Waveform ? Waveform.create(waveformCanvas, {
    decks,
    beatgrid: window.Beatgrid,
    isNegative: () => !!now.neg,
    onFocusChange: id => {
      renderDeckUi();
      say('Focus → Deck ' + id);
    },
    onSeek: res => {
      renderDeckUi();
      if (res && res.ok) {
        say('Deck ' + res.deckId + ' seek ' + formatTime(res.position));
      }
    },
    onSetDownbeat: res => {
      if (res && res.ok) {
        persistDeckGrid(res.deckId);
        renderDeckUi();
        say('Deck ' + res.deckId + ' Bar 1 set @ ' + formatTime(res.snappedSec));
      }
    },
  }) : null;

  // ---- Local Fingerprint Grid Cache & Grid Check Panel State ----
  const GRID_CACHE_KEY = 'vj005.gridCache.v1';
  const GRID_CACHE_MAX = 500;
  const gridCheckOpen = { A: false, B: false };
  const lastLedBeat = { A: -1, B: -1 };

  function readGridCache() {
    try {
      const raw = window.localStorage && window.localStorage.getItem(GRID_CACHE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeGridCache(map) {
    try {
      if (!window.localStorage) return;
      const keys = Object.keys(map);
      if (keys.length > GRID_CACHE_MAX) {
        keys.sort((a, b) => ((map[a] && map[a].updatedAt) || 0) - ((map[b] && map[b].updatedAt) || 0));
        const drop = keys.length - GRID_CACHE_MAX;
        for (let i = 0; i < drop; i++) delete map[keys[i]];
      }
      window.localStorage.setItem(GRID_CACHE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function loadCachedGrid(fingerprint) {
    if (!fingerprint) return null;
    const map = readGridCache();
    const rec = map[fingerprint];
    return rec && Number.isFinite(rec.bpm) && rec.bpm > 0 ? rec : null;
  }

  function persistDeckGrid(deckId, forceVerified) {
    if (!decks) return;
    const st = decks.getDeckState(deckId);
    if (!st || !st.fingerprint || !st.nativeBpm) return;
    const map = readGridCache();
    map[st.fingerprint] = {
      bpm: st.nativeBpm,
      downbeat: st.downbeat,
      beatPhase: st.beatPhase,
      verified: forceVerified !== undefined ? !!forceVerified : !!st.gridVerified,
      updatedAt: Date.now(),
    };
    writeGridCache(map);
  }

  function setGridCheckOpen(deckId, open) {
    const id = deckId === 'B' ? 'B' : 'A';
    const next = !!open;
    gridCheckOpen[id] = next;
    const other = id === 'A' ? 'B' : 'A';
    if (waveform && typeof waveform.setGridEditDeck === 'function') {
      if (next) waveform.setGridEditDeck(id);
      else if (waveform.getGridEditDeck() === id) waveform.setGridEditDeck(gridCheckOpen[other] ? other : null);
    }
    renderDeckUi();
  }

  function updateBeatLeds() {
    if (!decks) return;
    for (const id of ['A', 'B']) {
      const k = id.toLowerCase();
      const wrap = $('#leds-' + k);
      if (!wrap) continue;
      const st = decks.getDeckState(id);
      let activeBeat = -1;
      if (st.loaded && st.nativeBpm) {
        const info = decks.getBeatInfo(id);
        if (info) activeBeat = info.beatInBar;
      }
      if (lastLedBeat[id] === activeBeat) continue;
      lastLedBeat[id] = activeBeat;
      const dots = wrap.children;
      for (let i = 0; i < dots.length; i++) {
        dots[i].classList.toggle('on', i === activeBeat);
      }
    }
  }

  function setJumpPreview(deckId, deltaBeats) {
    if (waveform) waveform.setJumpPreview(deckId, deltaBeats);
  }

  function triggerBassSwapPulse(ev) {
    squeeze(1.0, undefined, true);
    burstEnv = Math.max(burstEnv, 0.72);
    kickEnv = Math.max(kickEnv, 0.95);
    pendingSwapRing = 1;
    if (ev && ev.to) {
      say('Bass Swap → Deck ' + ev.to);
    }
    renderDeckUi();
  }

  function scheduleBassSwapPulse(ev) {
    clearTimeout(swapPulseTimer);
    const delayMs = ev && ev.delaySec > 0.012 ? Math.round(ev.delaySec * 1000) : 0;
    if (delayMs > 0) {
      swapPulseTimer = setTimeout(() => triggerBassSwapPulse(ev), delayMs);
    } else {
      triggerBassSwapPulse(ev);
    }
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '--:--';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function loadDemoTracks() {
    if (!ctx || !decks) return null;
    const pair = Demo.synthesizePair(ctx);
    decks.loadBufferAsync('A', pair.A.buffer, { name: pair.A.name }).catch(err => {
      console.warn('Demo A analysis failed:', err);
    });
    decks.loadBufferAsync('B', pair.B.buffer, { name: pair.B.name }).catch(err => {
      console.warn('Demo B analysis failed:', err);
    });
    renderDeckUi();
    return pair;
  }

  function formatPitchDelta(rate) {
    if (!Number.isFinite(rate) || Math.abs(rate - 1) < 0.0005) return '';
    const pct = (rate - 1) * 100;
    return (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%';
  }

  function renderDeckUi() {
    if (!decks) return;
    const mix = decks.getMixState();
    const master = mix.master;
    for (const id of ['A', 'B']) {
      const k = id.toLowerCase();
      const st = decks.getDeckState(id);
      const card = $('#deck-' + k);
      const roleEl = $('#role-' + k);
      const title = $('#title-' + k);
      const meta = $('#meta-' + k);
      const playBtn = $('#play-' + k);
      const stopBtn = $('#stop-' + k);
      const muteDeckBtn = $('#mute-' + k);
      const focusBtn = $('#focus-' + k);
      const status = $('#status-' + k);
      if (!card) continue;

      card.classList.toggle('playing', st.playing);
      card.classList.toggle('master', st.isMaster);
      card.classList.toggle('focused', st.focused);
      title.textContent = st.name || 'No track loaded';

      if (roleEl) {
        const parts = [];
        parts.push(st.role === 'primary' ? 'PRIMARY' : 'SECONDARY');
        if (st.fadingOut) {
          parts.push('FADING OUT');
        } else if (st.eqMode === 'full') {
          parts.push('FULL');
        } else if (st.eqMode === 'layer') {
          parts.push('HPF 260 Hz');
        } else if (st.eqMode === 'air') {
          parts.push('AIR 650 Hz');
        } else {
          parts.push('QUEUED');
        }
        if (st.deckMuted) {
          parts.push('MUTED');
        } else if (st.isMaster && master.locked) {
          parts.push('LOCK');
        } else if (st.isMaster && st.returningToNative) {
          parts.push('GLIDE');
        } else if (st.playing && !st.isMaster && master.locked) {
          parts.push(st.syncClamped ? 'SYNC ±20%' : 'SYNC');
        }
        roleEl.textContent = parts.join(' · ');
      }

      const pos = decks.getPosition(id);
      const liveBpm = st.effectiveBpm || st.nativeBpm;
      const pitch = formatPitchDelta(st.playbackRate);
      const bpmText = liveBpm
        ? liveBpm.toFixed(1) + ' BPM' + (pitch ? ' (' + pitch + ')' : '') + ' · '
        : '';
      meta.textContent = st.loaded ? bpmText + formatTime(pos) + ' / ' + formatTime(st.duration) : '--:--';
      playBtn.textContent = st.playing ? 'Pause' : 'Play';
      playBtn.setAttribute('aria-pressed', String(st.playing));
      playBtn.disabled = !st.loaded || st.loading;

      if (stopBtn) stopBtn.disabled = !st.loaded || (!st.playing && pos <= 0);
      if (muteDeckBtn) {
        muteDeckBtn.setAttribute('aria-pressed', String(st.deckMuted));
        muteDeckBtn.textContent = st.deckMuted ? 'Unmute' : 'Mute';
        muteDeckBtn.disabled = !st.loaded;
      }
      if (focusBtn) {
        focusBtn.setAttribute('aria-pressed', String(st.focused));
      }

      $$('[data-deck-cal="' + id + '"]').forEach(btn => {
        const act = btn.dataset.cal;
        if (act === 'resync') {
          btn.disabled = !st.loaded || !st.playing || st.isMaster || !master.locked;
        } else {
          btn.disabled = !st.loaded || st.loading;
        }
      });

      const badgeBtn = $('#grid-badge-' + k);
      const checkPanel = $('#grid-check-' + k);
      const tickBtn = $('#tick-' + k);
      const gridNote = $('#grid-note-' + k);
      const isOpen = !!gridCheckOpen[id];
      if (badgeBtn) {
        badgeBtn.disabled = !st.loaded || st.loading;
        badgeBtn.setAttribute('aria-expanded', String(isOpen));
        badgeBtn.classList.toggle('warn', st.gridStatus === 'check_bar' || st.gridStatus === 'check_bpm');
        badgeBtn.classList.toggle('verified', st.gridStatus === 'verified');
        if (!st.loaded) badgeBtn.textContent = 'GRID';
        else if (st.analyzing) badgeBtn.textContent = 'SCAN…';
        else if (st.gridStatus === 'verified') badgeBtn.textContent = 'VERIFIED';
        else if (st.gridStatus === 'check_bpm') badgeBtn.textContent = st.tempoDrift ? 'DRIFT' : 'CHECK BPM';
        else if (st.gridStatus === 'check_bar') badgeBtn.textContent = 'CHECK BAR 1';
        else badgeBtn.textContent = 'GRID OK';
      }
      if (checkPanel) {
        checkPanel.hidden = !isOpen || !st.loaded;
      }
      if (tickBtn) {
        tickBtn.setAttribute('aria-pressed', String(!!st.metronome));
      }
      if (gridNote && st.loaded) {
        const confPct = Math.round((st.downbeatConfidence || 0) * 100);
        const driftTxt = st.tempoDrift ? ' · live tempo drift' : '';
        gridNote.textContent = 'Click waveform beat = Bar 1 · bar ' + confPct + '%' + driftTxt;
      }

      if (st.loading) {
        status.textContent = 'Decoding audio…';
      } else if (st.analyzing) {
        status.textContent = 'Analyzing beatgrid…';
      } else if (st.playing) {
        if (st.fadingOut) {
          status.textContent = 'Fading out air layer…';
        } else if (st.returningToNative && st.nativeBpm) {
          status.textContent = 'Gliding back to native ' + st.nativeBpm.toFixed(1) + ' BPM';
        } else if (st.eqMode === 'layer' && master.masterBpm) {
          const foldNote = st.syncOctave === 2 ? ' · 2× fold' : st.syncOctave === 0.5 ? ' · ½× fold' : '';
          const capNote = st.syncClamped ? ' · clamped ±20%' : '';
          status.textContent = 'Layered (HPF 260 Hz) · synced ' + master.masterBpm.toFixed(1) + ' BPM' + foldNote + capNote;
        } else if (st.eqMode === 'air') {
          status.textContent = 'Outgoing air layer (HPF 650 Hz) · Clear Old or drop next track';
        } else if (!st.isMaster && master.locked && master.masterBpm) {
          const foldNote = st.syncOctave === 2 ? ' · 2× fold' : st.syncOctave === 0.5 ? ' · ½× fold' : '';
          const capNote = st.syncClamped ? ' · clamped ±20%' : '';
          status.textContent = 'Synced to ' + master.masterBpm.toFixed(1) + ' BPM' + foldNote + capNote;
        } else if (st.isMaster && master.locked && master.masterBpm) {
          status.textContent = 'Primary full-range · locked at ' + master.masterBpm.toFixed(1) + ' BPM';
        } else {
          status.textContent = st.nativeBpm ? 'Primary full-range · native ' + st.nativeBpm.toFixed(1) + ' BPM' : 'Playing full-range';
        }
      } else if (st.loaded) {
        status.textContent = st.nativeBpm
          ? 'Queued · ' + st.nativeBpm.toFixed(1) + ' BPM · phase ' + Math.round(st.downbeat * 1000) + ' ms'
          : 'Queued · drop MP3 / WAV / OGG / FLAC';
      } else {
        status.textContent = 'Drop MP3 / WAV / OGG / FLAC';
      }
    }

    const stageLabel = $('#mix-stage-label');
    if (stageLabel) {
      stageLabel.textContent = mix.stage.toUpperCase() + ' · PRIMARY ' + mix.primary;
    }
    const advBtn = $('#mix-advance-btn');
    if (advBtn) {
      advBtn.textContent = mix.nextActionLabel + ' [Enter]';
      advBtn.disabled = mix.nextAction === 'none' || mix.nextAction === 'clearing';
    }
    const qBtn = $('#quantize-btn');
    if (qBtn) {
      const isBar = mix.quantizeMode === 'bar';
      qBtn.textContent = isBar ? 'Q: Bar' : 'Q: Beat';
      qBtn.setAttribute('aria-pressed', String(isBar));
    }
    updateBeatLeds();
    const jumpLabel = $('#jump-focus-label');
    if (jumpLabel) {
      jumpLabel.textContent = 'Jump [' + mix.focused + ']';
    }
    const focusedSt = decks.getDeckState(mix.focused);
    $$('[data-jump]').forEach(btn => {
      btn.disabled = !focusedSt.loaded || focusedSt.loading;
    });

    const muteBtn = $('#mute-btn');
    if (muteBtn) muteBtn.setAttribute('aria-pressed', String(decks.muted));
  }

  async function handleFileLoad(deckId, file) {
    if (!decks || !file) return;
    if (!Decks.isAudioFile(file)) {
      say('Unsupported file: drop MP3, WAV, OGG, or FLAC');
      return;
    }
    say('Loading ' + file.name + ' onto Deck ' + deckId + '…', 4000);
    try {
      const res = await decks.loadFile(deckId, file);
      if (!res.stale) {
        const st = decks.getDeckState(deckId);
        const cached = loadCachedGrid(st.fingerprint);
        if (cached) {
          decks.applyGridCalibration(deckId, cached);
          setGridCheckOpen(deckId, !cached.verified && (st.gridStatus === 'check_bar' || st.gridStatus === 'check_bpm'));
          say('Deck ' + deckId + ': ' + res.name + (cached.verified ? ' (verified grid)' : ''));
        } else if (st.gridStatus === 'check_bar' || st.gridStatus === 'check_bpm') {
          setGridCheckOpen(deckId, true);
          say('Deck ' + deckId + ': ' + res.name + ' — check Bar 1 alignment', 4000);
        } else {
          setGridCheckOpen(deckId, false);
          say('Deck ' + deckId + ': ' + res.name);
        }
        squeeze(0.55, undefined, true);
      }
    } catch (err) {
      if (err && err.stale) return;
      console.warn('Deck ' + deckId + ' decode failed:', err);
      say('Could not decode ' + file.name, 4000);
    }
  }

  // ---- Contraction Pulses & Visual Switching ----
  const beatCurve = q => {
    if (q <= 0) return 0;
    if (q < 0.20) { const x = q / 0.20; return x * x * (3 - 2 * x); }
    if (q < 0.52) { const x = (q - 0.20) / 0.32; return 1 - x * x * (3 - 2 * x); }
    return 0;
  };

  function squeeze(strength, angle, force) {
    const B = SPECIES_TRAITS[now.species];
    if (!force && T - lastSqueeze < B.T * 0.45 + B.lag * 0.65) return false;
    lastSqueeze = T;
    pulses.unshift({
      t: T,
      a: angle === undefined ? Math.random() * TAU - Math.PI : angle,
      k: strength,
      T: B.T,
    });
    pulses.length = Math.min(pulses.length, E ? E.body.NP : Jelly.NP);
    return true;
  }

  gel.muscle = (u, a) => {
    let s = 1;
    for (const p of pulses) {
      const age = T - p.t;
      if (age > 3) continue;
      const d = Math.abs(((a - p.a + Math.PI * 9) % TAU) - Math.PI) / Math.PI;
      s -= p.k * beatCurve((age - 0.32 * d) / 1.15) * (0.10 + 0.30 * u * u);
    }
    return s;
  };

  function setSpecies(idx) {
    const target = clamp(idx | 0, 0, SPECIES_TRAITS.length - 1);
    const L = READINGS[now.reading];
    if (target === now.species) return;
    const prev = morph.active ? (morph.mix > 0.5 ? morph.b : morph.a) : now.species;
    now.species = target;
    if (decks && decks.fx) {
      decks.fx.setSpecies(target);
    }
    if (!calm && L.name !== 'Metal' && !L.trace) {
      morph.start(prev, target, { dur: 1.25 });
    } else {
      morph.snap(L.trace ? 2 : target);
    }
    squeeze(0.75, undefined, true);
    burstEnv = Math.max(burstEnv, 0.35);
    markUi();
    renderFxUi();
    say(L.trace && target !== 2 ? 'Trace · FX: ' + SPECIES_TRAITS[target].name : SPECIES_TRAITS[target].name);
  }

  function setReading(idx) {
    const target = clamp(idx | 0, 0, READINGS.length - 1);
    if (target === now.reading) return;
    if (!calm && E && !E.lost) {
      E.turn();
      turn = { u: 0, beat: 0.48, since: T, soft: 0.15 };
    }
    now.reading = target;
    half = 2;
    growT = 0;
    const L = READINGS[target];
    morph.snap(L.trace ? 2 : now.species);
    burstEnv = Math.max(burstEnv, 0.45);
    markUi();
    say(L.name + ' Reading');
  }

  function setTone(negVal) {
    now.neg = negVal ? 1 : 0;
    stageEl.classList.toggle('neg', !!now.neg);
    markUi();
    if (waveform && !hudEl.classList.contains('off')) waveform.render();
    if (!hudEl.classList.contains('off')) updateBeatLeds();
    if (hands && (hands.state === 'on' || hands.list.length > 0) && !hudEl.classList.contains('off')) {
      lastMonitorOverlayMs = -Infinity;
      drawHandMonitorOverlay(performance.now(), gestureState);
    }
    say(now.neg ? 'Negative print' : 'Positive dark-field');
  }

  function toggleHud(forceHidden) {
    const hide = forceHidden !== undefined ? !!forceHidden : !hudEl.classList.contains('off');
    hudEl.classList.toggle('off', hide);
    hudShowEl.classList.toggle('on', hide);
    updateCamUi();
    if (!hide && waveform) {
      waveform.resize();
      waveform.render();
    }
  }

  function markUi() {
    $$('[data-species]').forEach(btn => {
      const i = +btn.dataset.species;
      btn.setAttribute('aria-pressed', String(i === now.species));
      btn.disabled = false;
    });
    $$('[data-reading]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(+btn.dataset.reading === now.reading));
    });

    const toneBtn = $('#tone-btn');
    if (toneBtn) toneBtn.textContent = now.neg ? 'Negative' : 'Positive';
  }

  function formatHz(hz) {
    return hz >= 1000 ? (hz / 1000).toFixed(1) + 'k' : Math.round(hz) + ' Hz';
  }

  function renderFxUi() {
    if (!decks || !decks.fx) return;
    const st = decks.fx.getState();
    const filterEl = $('#fx-filter');
    const reverbEl = $('#fx-reverb');
    const speciesEl = $('#fx-species');
    const filterVal = $('#fx-filter-val');
    const reverbVal = $('#fx-reverb-val');
    const speciesVal = $('#fx-species-val');
    const freezeBtn = $('#fx-freeze');

    if (filterEl && document.activeElement !== filterEl) filterEl.value = String(st.baselines.filter);
    if (reverbEl && document.activeElement !== reverbEl) reverbEl.value = String(st.baselines.reverb);
    if (speciesEl && document.activeElement !== speciesEl) speciesEl.value = String(clamp(st.baselines.species, 0, 1));

    if (filterVal) {
      if (st.filter.bypassed) filterVal.textContent = 'BYPASS';
      else if (st.filter.mode === 'highpass') filterVal.textContent = 'HPF ' + formatHz(st.filter.hpHz);
      else filterVal.textContent = 'LPF ' + formatHz(st.filter.lpHz);
    }
    if (reverbVal) {
      reverbVal.textContent = Math.round(st.effective.reverb * 100) + '%';
    }
    if (speciesVal) {
      speciesVal.textContent = st.speciesName + ' ' + Math.round(st.effective.species * 100) + '%';
    }
    if (freezeBtn) {
      freezeBtn.setAttribute('aria-pressed', String(st.freeze.active));
    }
  }

  function ringOut() {
    const u = turn.u;
    const smooth = (a, b, x) => {
      x = clamp((x - a) / (b - a), 0, 1);
      return x * x * (3 - 2 * x);
    };
    turnOut[0] = u < 1 ? 1 - Math.pow(1 - Math.max(0, u), 1.9) : 1 + (u - 1) * 2.1;
    turnOut[1] = 1 - smooth(0.30, 1.25, u);
    turnOut[2] = Math.max(turn.soft, smooth(0, 0.55, u));
    turnOut[3] = 0.95 * smooth(0, 0.10, u) * (u < 1 ? 1 : Math.exp(-(u - 1) * 8));
    return turnOut;
  }

  // ---- Per-Frame Render ----
  const shownMetal = {
    gel, dt: 0, t: 0, kind: 0, drops, ring, lamps, panel,
    dome: 0.55, relief: 0.045, tubes: 8, tubeW: 0.03, softbox: 0, panelL: 0,
    size: 1, rot: 0, hum: 0, humSpec, swell: 0.05, rim: 0.96, rimW: 0.14,
  };
  const shownBody = {
    a: 0, b: 0, mix: 0, front: -1, pulses: pulseBuf, lag: 0.62, twist: 0, t: 0, flowT: 0,
    idle: 0, focus: 1, sq: 0.74, flesh: 0, alarm: 0, step19: 0, dim: 1, noise: 0.012,
    tilt: viewTilt, pan: zeroPan, zoom: 0.80, water: 0, limbs: 1, veil: 0.95, surf: 1,
    edge: 0.95, edgeW: 0.012, gloss: 0.12, flow: 0.55, rings: 0, rays: 0, dots: 0,
    web: 0, lay: 1, div: 0, relief: 1, dt: 0, tail: 1.0, grow: 0.05, spin: 0,
    trail: 0.26, glow: 0.26, bolt: 0, head: 2, trace: 0, grown: 0, piv: 0, cut: false,
  };
  const shownObj = {
    dt: 0, t: 0, neg: 0, dark: 0, step: 0, hard: 0, blur: 0, grain: 0.45,
    ascii: 0.25, big: 0, dots: 0, rough: 0, tear: 0, tint, layers,
    turn: null, body: null, metal: null,
  };

  function frame(dt) {
    T += dt;
    drops.length = 0;
    ring[0] = ring[1] = ring[2] = ring[3] = 0;

    morph.step(dt);
    if (turn) {
      turn.u += dt / turn.beat;
      const halfDiag = E && E.half ? Math.hypot(E.half[0], E.half[1]) : 2;
      if (T - turn.since > 4 || (turn.u > 1 && 1 + (turn.u - 1) * 2.1 > halfDiag * 1.25 + 0.1)) {
        turn = null;
      }
    }

    const anyPlaying = !!(decks && (decks.decks.A.playing || decks.decks.B.playing) && ctx && ctx.state === 'running');
    if (anyPlaying && decks.analyser) {
      spec.sample(decks.analyser, ctx.sampleRate, dt);
    } else {
      spec.decay(dt);
    }

    // Audio-reactive sub-kick transient detection
    const subDelta = spec.sub - prevSub;
    prevSub = spec.sub;
    if (anyPlaying && subDelta > 0.08 && spec.sub > 0.28) {
      kickEnv = Math.max(kickEnv, clamp(spec.sub * 1.15, 0, 1));
      squeeze(0.35 + 0.50 * spec.sub);
      ring[0] = gel.cx;
      ring[1] = gel.cy;
      ring[2] = 0.06;
      ring[3] = 0.004 * spec.sub;
    }

    if (pendingSwapRing > 0) {
      pendingSwapRing = 0;
      ring[0] = gel.cx;
      ring[1] = gel.cy;
      ring[2] = 0.085;
      ring[3] = 0.008;
    }

    // Gentle ambient breath contraction when silent
    breath -= dt;
    if (breath < 0 && !anyPlaying) {
      squeeze(0.55);
      breath = 3.4;
    }

    flowT += dt * (1 + 1.25 * spec.mid + 0.95 * spec.air);
    humPhase = (humPhase + dt * (1.2 + 3.2 * spec.low + 2.4 * spec.mid)) % (TAU * 16);
    kickEnv *= Math.exp(-dt / 0.10);
    burstEnv *= Math.exp(-dt / 0.18);

    const B = SPECIES_TRAITS[now.species];
    const L = READINGS[now.reading];
    const metal = L.name === 'Metal';
    const k = 1 - Math.exp(-dt / 0.14);

    tg.surf = L.surf || 0;
    tg.rays = L.rays || 0;
    tg.rings = L.rings || 0;
    tg.dots = L.dots || 0;
    tg.web = L.web || 0;
    tg.limbs = L.limbs || 0;
    tg.veil = (L.veil || 0) * (B.veil || 0);
    tg.water = L.name === 'Film' ? (B.water || 0) : 0;
    tg.piv = L.piv || 0;
    tg.trace = L.trace || 0;
    tg.flesh = B.flesh || 0;
    tg.alarm = B.alarm || 0;
    tg.dim = B.dim || 1;
    tg.sq = B.sq;
    tg.lag = B.lag;
    tg.tail = B.tail;
    tg.trail = B.trail;
    tg.glow = B.glow;
    tg.gloss = B.gloss;
    tg.flow = B.flow;

    const hadDots = v.dots >= 0.05;
    const snapped = half > 0;
    for (const key in tg) {
      v[key] = mix(v[key], tg[key], snapped ? 1 : k);
    }
    half = Math.max(0, half - 1);

    if (L.lay !== undefined) {
      if (!hadDots || calm) {
        v.lay = L.lay;
      } else {
        const rate = Math.abs(L.lay - v.lay) > 1.05 ? dt / 0.55 : dt / 0.85;
        v.lay = clamp(v.lay + Math.sign(L.lay - v.lay) * rate, Math.min(v.lay, L.lay), Math.max(v.lay, L.lay));
      }
    }

    for (let i = 0; i < 2; i++) {
      tilt[i] = mix(tilt[i], tiltTo[i], 1 - Math.exp(-dt / 0.22));
      viewTilt[i] = clamp(tilt[i], -1.2, 1.2);
    }

    const spNow = L.trace ? 2 : now.species;
    if (!metal && !L.trace && morph.active) {
      Stage.tintAt(tintTarget, morph.a, morph.b, morph.mix);
    } else {
      Stage.tintAt(tintTarget, spNow, spNow, 0);
    }
    const tk = snapped ? 1 : 1 - Math.exp(-dt / 0.18);
    for (let i = 0; i < 3; i++) tint[i] = mix(tint[i], tintTarget[i], tk);

    // Compact active pulses into shader uniform array
    let wp = 0;
    for (let i = 0; i < pulses.length; i++) {
      if (T - pulses[i].t < 9) pulses[wp++] = pulses[i];
    }
    pulses.length = wp;
    pulseBuf.fill(0);
    for (let i = 0; i < pulses.length; i++) {
      const p = pulses[i];
      pulseBuf[i * 4] = T - p.t;
      pulseBuf[i * 4 + 1] = p.a;
      pulseBuf[i * 4 + 2] = p.k;
      pulseBuf[i * 4 + 3] = p.T;
    }

    growT = L.trace ? growT + dt : 0;
    const grown = clamp(growT / 6, 0, 1.2);
    const stepN = Math.floor(T * 8);

    const fxSt = decks && decks.fx ? decks.fx.getState() : null;
    const fxIntensity = fxSt ? clamp(fxSt.effective.species + fxSt.effective.spread * 0.7, 0, 1) : 0;
    const fxSpread = fxSt ? fxSt.effective.spread : 0;
    const fxFreeze = fxSt ? fxSt.effective.freeze : 0;
    const fxReverb = fxSt ? fxSt.effective.reverb : 0;

    // Echo trail layers (amplified by mid energy, Reverb send, and Freeze wash)
    const echoAmt = 0.28 + 0.35 * spec.mid + 0.26 * fxReverb + 0.32 * fxFreeze;
    layers[0][0] = 0.18; layers[0][1] = 1.08; layers[0][2] = 0.28 * echoAmt;
    layers[1][0] = 0.36; layers[1][1] = 1.24; layers[1][2] = 0.20 * echoAmt;
    layers[2][0] = 0.60; layers[2][1] = 1.52; layers[2][2] = 0.14 * echoAmt;

    shownObj.dt = dt;
    shownObj.t = T;
    shownObj.neg = now.neg;
    shownObj.dark = 0;
    shownObj.step = stepN;
    shownObj.hard = burstEnv;
    shownObj.blur = 0.8;
    shownObj.grain = 0.42 + 0.25 * spec.air;
    shownObj.ascii = 0.22;
    shownObj.big = 0;
    shownObj.dots = 0;
    shownObj.rough = 0;
    shownObj.tear = calm ? 0 : clamp(kickEnv * 0.14 + burstEnv * 0.45, 0, 0.8);
    shownObj.turn = turn ? ringOut() : null;
    shownObj.body = null;
    shownObj.metal = null;
    shown = shownObj;

    if (metal) {
      gel.step(dt);
      const q = B.lamp;
      const flick = 0.80 + 0.20 * clamp(spec.mid * 1.4, 0, 1);
      for (let i = 0; i < 64; i++) {
        lamps[i] = Math.max((B.alarm ? 0.12 : 0.90) * flick, lamps[i] * Math.exp(-dt / 0.16));
        panel[i] = mix(panel[i], 0.82, 1 - Math.exp(-dt / 0.5));
      }
      shownMetal.dt = dt;
      shownMetal.t = T;
      shownMetal.kind = now.species;
      shownMetal.dome = 0.55 + 0.12 * kickEnv;
      shownMetal.relief = q.relief * (1 + 1.4 * spec.mid);
      shownMetal.tubes = q.tubes || 0;
      shownMetal.tubeW = (q.tubeW || 0.03) * (1 + 0.45 * kickEnv);
      shownMetal.softbox = (q.soft || 0) * flick;
      shownMetal.panelL = q.panel || 0;
      shownMetal.size = 1 + 0.04 * spec.sub + 0.20 * fxSpread;
      shownMetal.rot = T * 0.045;
      shownMetal.hum = 0.004 * spec.sub + 0.003 * spec.low + 0.0018 * spec.mid;
      humSpec[0] = clamp(spec.mid * 0.75 + spec.air * 0.85, 0, 1);
      humSpec[1] = humPhase;
      shownMetal.swell = 0.05 + 0.06 * spec.low + 0.04 * spec.mid + 0.04 * fxIntensity;
      shownMetal.rim = 0.96;
      shownMetal.rimW = 0.14 + 0.50 * kickEnv;
      shown.metal = shownMetal;
    } else {
      const sb = shownBody;
      const morphing = !L.trace && morph.active;
      sb.a = morphing ? morph.a : spNow;
      sb.b = morphing ? morph.b : spNow;
      sb.mix = morphing ? morph.mix : 0;
      sb.front = morphing ? morph.front : -1;
      sb.lag = v.lag;
      sb.twist = (B.flesh ? 0.05 : 0.06) * Math.sin(T * 0.21) + (L.name === 'Spiral' ? 0.6 * Math.sin(T * 0.19 + 0.6) : 0);
      sb.t = T;
      sb.flowT = flowT;
      sb.idle = 0.025 * kickEnv + 0.015 * spec.sub;
      sb.zoom = 0.80 * (1 + 0.22 * fxSpread);
      sb.focus = 1;
      sb.sq = v.sq;
      sb.flesh = L.trace ? 0 : v.flesh;
      sb.alarm = L.trace ? 0 : v.alarm;
      sb.step19 = stepN % 361;
      sb.dim = L.trace ? 1 : v.dim + 0.35 * kickEnv * v.alarm;
      sb.noise = clamp(0.014 + 0.055 * spec.low + 0.032 * spec.air + 0.025 * spec.sub + 0.022 * fxIntensity, 0, 0.28) * (L.trace ? 0.3 : 1);
      sb.water = v.water;
      sb.limbs = v.limbs;
      sb.veil = v.veil;
      sb.surf = v.surf;
      sb.edge = L.trace ? 0 : 0.95;
      sb.edgeW = 0.010 + 0.060 * kickEnv;
      sb.gloss = v.gloss;
      sb.flow = v.flow * (0.7 + 0.72 * spec.mid + 0.58 * spec.air + 0.35 * fxIntensity);
      sb.rings = v.rings;
      sb.rays = v.rays;
      sb.dots = v.dots;
      sb.web = v.web;
      sb.lay = v.lay;
      sb.div = 0;
      sb.relief = 1;
      sb.dt = dt;
      sb.tail = v.tail;
      sb.grow = 0.05 + 0.08 * spec.low;
      sb.spin = 0;
      sb.trail = v.trail * (1 + 0.32 * spec.mid + 0.25 * fxFreeze);
      sb.glow = v.glow * (1 + 0.85 * spec.air + 0.25 * spec.mid + 0.35 * fxIntensity);
      sb.bolt = 0;
      sb.head = 2;
      sb.trace = v.trace;
      sb.grown = grown;
      sb.piv = v.piv;
      sb.cut = snapped;
      shown.body = sb;
    }

    if (turn) {
      shown.turn[0] *= metal ? 0.84 * shown.metal.size : (1 + shown.body.idle) * (shown.body.zoom / 0.80);
    }

    if (E) E.draw(shown);
  }

  // ---- Sizing, Pre-warming & Animation Loop ----
  function fit() {
    if (!E) return;
    const w = Math.max(64, canvas.clientWidth);
    const h = Math.max(64, canvas.clientHeight);
    let k = scale;
    const cap = 1.9e6;
    if (w * h * k * k > cap) k = Math.sqrt(cap / (w * h));
    E.resize(Math.round(w * k), Math.round(h * k), 0.33);
    canvas.style.imageRendering = k === 1 ? 'pixelated' : 'auto';
  }

  let warmGen = 0;
  function warmFields() {
    if (!E) return;
    const gen = ++warmGen;
    let next = 0;
    const step = () => {
      if (gen !== warmGen || !E || E.lost || next >= 6) return;
      const k = next++;
      const p = E.body.prepare ? E.body.prepare(k) : (E.body.get(k), Promise.resolve());
      p.then(() => setTimeout(step, 40), () => setTimeout(step, 160));
    };
    setTimeout(step, 120);
  }

  let uiTick = 0;
  function loop(t) {
    requestAnimationFrame(loop);
    if (document.hidden) {
      lastFrameMs = 0;
      return;
    }
    const raw = lastFrameMs ? (t - lastFrameMs) / 1000 : 0.016;
    lastFrameMs = t;
    const dt = clamp(raw, 0.004, 0.04);
    stepGestures(dt, t);

    if (!E || E.lost) {
      if (waveform && !hudEl.classList.contains('off')) waveform.render();
    if (!hudEl.classList.contains('off')) updateBeatLeds();
      uiTick += dt;
      if (uiTick >= 0.15) {
        uiTick = 0;
        renderDeckUi();
        renderFxUi();
        renderHandMonitorBadges(gestureState);
      }
      return;
    }

    if (!calm || once) {
      once = false;
      frame(dt);
    }
    if (waveform && !hudEl.classList.contains('off')) waveform.render();
    if (!hudEl.classList.contains('off')) updateBeatLeds();

    uiTick += dt;
    if (uiTick >= 0.15) {
      uiTick = 0;
      if (decks && decks.fx) {
        const m = decks.getMasterState();
        if (m && Number.isFinite(m.masterBpm) && m.masterBpm > 0) decks.fx.setBpm(m.masterBpm);
      }
      renderDeckUi();
      renderFxUi();
      renderHandMonitorBadges(gestureState);
    }

    if (raw > 0.25) return;
    if (raw > 0.040) {
      slow++;
      fast = 0;
      if (slow > 45) {
        slow = 0;
        recoverWait = Math.min(600, Math.max(180, recoverWait * 2 || 180));
        if (scale > 0.5) {
          scale = Math.max(0.5, scale * 0.82);
          fit();
        } else if (!E.body.lite) {
          E.body.lite = true;
        }
      }
    } else {
      slow = Math.max(0, slow - 1);
      if (recoverWait > 0) recoverWait--;
      else if (raw < 0.022 && (scale < 1 || E.body.lite !== baseLite)) {
        fast++;
        if (fast > 180) {
          fast = 0;
          recoverWait = 90;
          if (E.body.lite && !baseLite) E.body.lite = false;
          else if (scale < 1) {
            scale = scale / 0.82 > 0.96 ? 1 : scale / 0.82;
            fit();
          }
        }
      } else if (raw >= 0.028) {
        fast = Math.max(0, fast - 2);
      }
    }
  }

  function handleAdvanceMixStage() {
    if (!decks) return null;
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    const res = decks.advanceMixStage();
    if (res && res.ok) {
      if (res.action === 'play') say('Playing Deck ' + res.deckId + ' (Solo)');
      else if (res.action === 'layer_in') say('Layer In Deck ' + res.deckId + ' (HPF 260 Hz)');
      else if (res.action === 'clear_old') say('Clearing Deck ' + res.deckId + ' (' + res.bars + ' bars)');
    }
    renderDeckUi();
    return res;
  }

  // ---- Master FX Sliders & Momentary Freeze / Wash Controls ----
  let freezeHeld = false;
  function engageFreeze() {
    if (!decks || !decks.fx || freezeHeld) return;
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    freezeHeld = true;
    decks.fx.setFreeze(true);
    renderFxUi();
    say('Freeze / Wash held');
  }
  function releaseFreeze() {
    if (!decks || !decks.fx || !freezeHeld) return;
    freezeHeld = false;
    const mix = decks.getMixState();
    const q = decks.getNextQuantizedTime(mix.primary, 'beat');
    const releaseWhen = q && q.ctxTime !== null ? q.ctxTime : undefined;
    decks.fx.setFreeze(false, { when: releaseWhen });
    renderFxUi();
    say('Freeze released');
  }

  function bindFxSlider(selector, key) {
    const el = $(selector);
    if (!el) return;
    el.addEventListener('input', () => {
      if (!decks || !decks.fx) return;
      decks.fx.setBaselines({ [key]: Number(el.value) });
      renderFxUi();
    });
    el.addEventListener('dblclick', () => {
      if (!decks || !decks.fx) return;
      el.value = '0';
      decks.fx.setBaselines({ [key]: 0 });
      renderFxUi();
    });
  }
  bindFxSlider('#fx-filter', 'filter');
  bindFxSlider('#fx-reverb', 'reverb');
  bindFxSlider('#fx-species', 'species');

  const fxFreezeBtn = $('#fx-freeze');
  if (fxFreezeBtn) {
    fxFreezeBtn.addEventListener('pointerdown', e => {
      e.preventDefault();
      try { fxFreezeBtn.setPointerCapture(e.pointerId); } catch (_) {}
      engageFreeze();
    });
    fxFreezeBtn.addEventListener('pointerup', () => releaseFreeze());
    fxFreezeBtn.addEventListener('pointercancel', () => releaseFreeze());
    fxFreezeBtn.addEventListener('blur', () => releaseFreeze());
  }

  const fxResetBtn = $('#fx-reset');
  if (fxResetBtn) {
    fxResetBtn.addEventListener('click', () => {
      if (!decks || !decks.fx) return;
      decks.fx.setBaselines({ filter: 0, reverb: 0, species: 0, speciesTilt: 0, spread: 0, freeze: 0 });
      freezeHeld = false;
      renderFxUi();
      say('FX baselines reset');
    });
  }

  addEventListener('blur', () => {
    releaseFreeze();
    if (waveform && typeof waveform.cancelDrag === 'function') waveform.cancelDrag();
    drag = null;
  });

  document.addEventListener('visibilitychange', () => {
    lastFrameMs = 0;
    uiTick = 0;
    slow = 0;
    fast = 0;
    if (document.hidden) {
      releaseFreeze();
      pendingGestureFreezeReleaseAt = null;
      heldGestureFreezeAmt = 0;
      prevGesturePinching = false;
      clearTimeout(swapPulseTimer);
      drag = null;
      if (waveform) {
        waveform.clearJumpPreview();
        if (typeof waveform.cancelDrag === 'function') waveform.cancelDrag();
      }
      if (decks && !decks.decks.A.playing && !decks.decks.B.playing) {
        spec.reset();
      }
    } else {
      once = true;
      if (waveform && !hudEl.classList.contains('off')) waveform.render();
    if (!hudEl.classList.contains('off')) updateBeatLeds();
      renderDeckUi();
      renderFxUi();
    }
  });

  // ---- UI Event Wiring ----
  const mixAdvanceBtn = $('#mix-advance-btn');
  if (mixAdvanceBtn) {
    mixAdvanceBtn.addEventListener('click', () => handleAdvanceMixStage());
  }

  const quantizeBtn = $('#quantize-btn');
  if (quantizeBtn) {
    quantizeBtn.addEventListener('click', () => {
      if (!decks || typeof decks.setQuantizeMode !== 'function') return;
      const next = decks.getQuantizeMode() === 'bar' ? 'beat' : 'bar';
      decks.setQuantizeMode(next);
      say('Quantize: ' + (next === 'bar' ? 'Bar (4 beats)' : 'Beat'));
      renderDeckUi();
    });
  }

  $$('[data-grid-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.gridToggle;
      setGridCheckOpen(id, !gridCheckOpen[id]);
    });
  });

  function triggerBeatJump(beats) {
    if (!decks) return null;
    if (waveform) waveform.clearJumpPreview();
    const res = decks.beatJump(beats);
    if (res && res.ok) {
      const sign = beats > 0 ? '+' : '';
      if (beats % 4 === 0) {
        const bars = beats / 4;
        const unit = Math.abs(bars) === 1 ? 'bar' : 'bars';
        say('Deck ' + res.deckId + ' jump ' + (bars > 0 ? '+' : '') + bars + ' ' + unit + ' (' + sign + beats + ' beats)');
      } else {
        say('Deck ' + res.deckId + ' jump ' + sign + beats + ' beats');
      }
    }
    renderDeckUi();
    return res;
  }

  function triggerBarJump(bars) {
    if (!decks || !Number.isFinite(bars) || bars === 0) return null;
    return triggerBeatJump(bars * (window.Decks && window.Decks.BEATS_PER_BAR || 4));
  }

  $$('[data-jump]').forEach(btn => {
    const beats = Number(btn.dataset.jump);
    btn.addEventListener('pointerenter', () => {
      if (!decks || !waveform) return;
      waveform.setJumpPreview(decks.getMixState().focused, beats);
    });
    btn.addEventListener('pointerleave', () => {
      if (waveform) waveform.clearJumpPreview();
    });
    btn.addEventListener('click', () => {
      triggerBeatJump(beats);
    });
  });

  $$('[data-deck-stop]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!decks) return;
      const id = btn.dataset.deckStop;
      decks.stopDeck(id);
      say('Stopped Deck ' + id);
      renderDeckUi();
    });
  });

  $$('[data-deck-mute]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!decks) return;
      const id = btn.dataset.deckMute;
      const mutedNow = decks.toggleMuteDeck(id);
      say('Deck ' + id + (mutedNow ? ' muted' : ' unmuted'));
      renderDeckUi();
    });
  });

  $$('[data-deck-focus]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!decks) return;
      const id = btn.dataset.deckFocus;
      decks.setFocusedDeck(id);
      say('Focus → Deck ' + id);
      renderDeckUi();
    });
  });

  $$('[data-play]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!decks) return;
      const id = btn.dataset.play;
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
      decks.togglePlay(id);
      renderDeckUi();
    });
  });

  const PHASE_NUDGE_SEC = 0.015;
  $$('[data-cal]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!decks) return;
      const deckId = btn.dataset.deckCal;
      const action = btn.dataset.cal;
      if (action === 'half') {
        const bpm = decks.halfTempo(deckId);
        if (bpm) {
          persistDeckGrid(deckId);
          say('Deck ' + deckId + ' ÷2 · ' + bpm.toFixed(1) + ' BPM');
        }
      } else if (action === 'double') {
        const bpm = decks.doubleTempo(deckId);
        if (bpm) {
          persistDeckGrid(deckId);
          say('Deck ' + deckId + ' ×2 · ' + bpm.toFixed(1) + ' BPM');
        }
      } else if (action === 'tap') {
        const res = decks.tapTempo(deckId, performance.now() / 1000);
        if (res.updated && res.bpm) {
          persistDeckGrid(deckId);
          say('Deck ' + deckId + ' Tap · ' + res.bpm.toFixed(1) + ' BPM');
        } else {
          say('Deck ' + deckId + ' Tap…');
        }
      } else if (action === 'nudge-back') {
        decks.nudgeBeatPhase(deckId, -PHASE_NUDGE_SEC);
        persistDeckGrid(deckId);
        say('Deck ' + deckId + ' phase -15 ms');
      } else if (action === 'nudge-fwd') {
        decks.nudgeBeatPhase(deckId, PHASE_NUDGE_SEC);
        persistDeckGrid(deckId);
        say('Deck ' + deckId + ' phase +15 ms');
      } else if (action === 'bar-back') {
        const res = decks.shiftBar(deckId, -1);
        if (res && res.ok) {
          persistDeckGrid(deckId);
          say('Deck ' + deckId + ' Bar 1 shifted -1 beat');
        }
      } else if (action === 'bar-fwd') {
        const res = decks.shiftBar(deckId, 1);
        if (res && res.ok) {
          persistDeckGrid(deckId);
          say('Deck ' + deckId + ' Bar 1 shifted +1 beat');
        }
      } else if (action === 'set-bar1') {
        const res = decks.setDownbeatAt(deckId);
        if (res && res.ok) {
          persistDeckGrid(deckId);
          say('Deck ' + deckId + ' Bar 1 anchored @ ' + formatTime(res.snappedSec));
        }
      } else if (action === 'jump-drop') {
        const st = decks.getDeckState(deckId);
        if (st && st.loaded) {
          const target = Number.isFinite(st.firstActiveBarSec) ? st.firstActiveBarSec : st.downbeat;
          const res = decks.seekTo(target, deckId, { quantize: false });
          if (res && res.ok) say('Deck ' + deckId + ' cue @ ' + formatTime(res.position));
        }
      } else if (action === 'tick') {
        const st = decks.getDeckState(deckId);
        if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
        const on = decks.setMetronome(deckId, !(st && st.metronome));
        say('Deck ' + deckId + ' click ' + (on ? 'ON (Bar 1 high)' : 'OFF'));
      } else if (action === 'resync') {
        const res = decks.resyncPhaseToMaster(deckId);
        if (res && res.ok) say('Deck ' + deckId + ' re-synced to Master Bar');
      } else if (action === 'lock') {
        decks.setGridVerified(deckId, true);
        persistDeckGrid(deckId, true);
        setGridCheckOpen(deckId, false);
        say('Deck ' + deckId + ' grid locked & saved');
      }
      renderDeckUi();
    });
  });

  $$('[data-load]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.load.toLowerCase();
      const input = $('#file-' + id);
      if (input) input.click();
    });
  });

  $$('[data-file]').forEach(input => {
    input.addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      if (file) handleFileLoad(input.dataset.file, file);
      e.target.value = '';
    });
  });

  $$('[data-deck]').forEach(card => {
    const deckId = card.dataset.deck;
    card.addEventListener('dragenter', e => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.add('dragover');
    });
    card.addEventListener('dragover', e => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.add('dragover');
    });
    card.addEventListener('dragleave', e => {
      if (!card.contains(e.relatedTarget)) card.classList.remove('dragover');
    });
    card.addEventListener('drop', e => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFileLoad(deckId, file);
    });
  });

  // Fallback window drop targets the secondary/outgoing deck slot for endless A↔B↔C mixing
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => {
    e.preventDefault();
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!file || !decks) return;
    const targetDeck = decks.getMixState().secondary;
    handleFileLoad(targetDeck, file);
  });

  $$('[data-species]').forEach(btn => {
    btn.addEventListener('click', () => setSpecies(+btn.dataset.species));
  });

  $$('[data-reading]').forEach(btn => {
    btn.addEventListener('click', () => setReading(+btn.dataset.reading));
  });

  if (camBtn) camBtn.addEventListener('click', () => { toggleCamera(); });

  const toneBtn = $('#tone-btn');
  if (toneBtn) toneBtn.addEventListener('click', () => setTone(now.neg ? 0 : 1));

  const muteBtn = $('#mute-btn');
  if (muteBtn) {
    muteBtn.addEventListener('click', () => {
      if (!decks) return;
      decks.setMuted(!decks.muted);
      renderDeckUi();
      say(decks.muted ? 'Muted' : 'Audio on');
    });
  }

  const hudBtn = $('#hud-btn');
  if (hudBtn) hudBtn.addEventListener('click', () => toggleHud(true));
  if (hudShowEl) hudShowEl.addEventListener('click', () => toggleHud(false));

  // Canvas tap contraction & drag tilt
  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, a: tiltTo[0], b: tiltTo[1], far: false };
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 7) drag.far = true;
    if (drag.far) {
      tiltTo = [clamp(drag.a + dy / 260, -1.1, 1.1), clamp(drag.b + dx / 260, -1.1, 1.1)];
    }
  });
  const endDrag = e => {
    if (!drag || drag.id !== e.pointerId) return;
    if (!drag.far && e.type === 'pointerup') {
      const rect = canvas.getBoundingClientRect();
      squeeze(0.95, Math.atan2(-(e.clientY - rect.top - rect.height / 2), e.clientX - rect.left - rect.width / 2), true);
    }
    drag = null;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('dblclick', () => { tiltTo = [0, 0]; });

  // Keyboard shortcuts: 1-6 Species, Q/W/E/R/T/Y/U/O Readings, Space Play/Pause Primary, Enter/Tab Mix Stage, M Mute, H HUD, I Print tone
  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' && e.target.type !== 'button' && e.target.type !== 'range') return;

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (tag === 'INPUT' && e.target.type === 'range') return;
      e.preventDefault();
      triggerBarJump(e.key === 'ArrowRight' ? 1 : -1);
      return;
    }

    if (e.key === '[' || e.key === ']') {
      if (!decks) return;
      e.preventDefault();
      const targetId = decks.getMixState().focused;
      const delta = e.key === ']' ? 1 : -1;
      const res = decks.shiftBar(targetId, delta);
      if (res && res.ok) {
        persistDeckGrid(targetId);
        say('Deck ' + targetId + ' Bar 1 ' + (delta > 0 ? '+1' : '-1') + ' beat');
        renderDeckUi();
      }
      return;
    }

    if (e.key === '\\') {
      if (!decks) return;
      e.preventDefault();
      const targetId = decks.getMixState().focused;
      const res = decks.setDownbeatAt(targetId);
      if (res && res.ok) {
        persistDeckGrid(targetId);
        say('Deck ' + targetId + ' Bar 1 set @ ' + formatTime(res.snappedSec));
        renderDeckUi();
      }
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      handleAdvanceMixStage();
      return;
    }
    if (e.key === 'Enter' && !(e.target && e.target.closest && e.target.closest('button'))) {
      e.preventDefault();
      handleAdvanceMixStage();
      return;
    }

    const k = e.key.toLowerCase();
    const spIdx = '123456'.indexOf(k);
    const rdIdx = 'qwertyuo'.indexOf(k);

    if (spIdx >= 0) {
      setSpecies(spIdx);
    } else if (rdIdx >= 0) {
      setReading(rdIdx);
    } else if (k === 'c') {
      toggleCamera();
    } else if (k === 'i') {
      setTone(now.neg ? 0 : 1);
    } else if (k === 'h') {
      toggleHud();
    } else if (k === 'f') {
      if (!e.repeat) engageFreeze();
    } else if (k === 'm') {
      if (decks) {
        decks.setMuted(!decks.muted);
        renderDeckUi();
        say(decks.muted ? 'Muted' : 'Audio on');
      }
    } else if (k === ' ' && !(e.target && e.target.closest && e.target.closest('button'))) {
      e.preventDefault();
      if (decks) {
        if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
        decks.togglePlay(decks.getMixState().primary);
        renderDeckUi();
      }
    }
  });

  addEventListener('keyup', e => {
    if (e.key && e.key.toLowerCase() === 'f') {
      releaseFreeze();
    }
  });

  // Boot visuals (call E.resize before first E.draw!) & synthesize startup demos
  if (E) {
    const glyphImg = new Image();
    glyphImg.onload = () => E.letters(glyphImg);
    glyphImg.src = 'letters.png';

    new ResizeObserver(() => {
      fit();
      once = true;
    }).observe(canvas);

    fit();
  }
  markUi();
  updateCamUi();
  renderFxUi();
  loadDemoTracks();
  warmFields();
  requestAnimationFrame(loop);

  window.__vj005 = {
    E,
    ctx,
    decks,
    fx: decks ? decks.fx : null,
    waveform,
    hands,
    conditioner,
    toggleCamera,
    setJumpPreview,
    Beatgrid: window.Beatgrid,
    SpeciesFX: window.SpeciesFX,
    Waveform: window.Waveform,
    Hands: window.Hands,
    Conditioner: window.Conditioner,
    gel,
    morph,
    spec,
    now,
    SPECIES_TRAITS,
    READINGS,
    setSpecies,
    setReading,
    setTone,
    toggleHud,
    setGridCheckOpen,
    renderFxUi,
    engageFreeze,
    releaseFreeze,
    loadDemoTracks,
    handleFileLoad,
    advanceMixStage: handleAdvanceMixStage,
    beatJump: triggerBeatJump,
    barJump: triggerBarJump,
    triggerBassSwapPulse,
    squeeze,
    fit,
    warmFields,
    get gesture() { return gestureState; },
    get shown() { return shown; },
  };
}

requestAnimationFrame(() => setTimeout(boot, 0));
