/* conditioner.js
   Orthogonal A+ split-hand DJ Conditioner for VJ-005 / Gesture DJ.
   Sits between Hands.make() (60 Hz handedness-aware MediaPipe tracking) and
   the Dual-Deck / Species Master FX / Waveform engines.
   Always dispatches Left vs Right by h.side === 'Left' / 'Right' (never by
   H.list screen-x sort order) so handedness survives hand crossings and
   single-hand play works seamlessly. */
(function () {
  'use strict';

  const JUMP_STEPS = [4, 8, 16, 32];
  const SPRING_BACK_SEC = 0.6;
  const DOUBLE_FIST_DWELL_SEC = 0.3;

  const ENTRY_GATE_SEC = 0.08;
  const ACTIVE_FILTER_TAU = 0.075;
  const ACTIVE_REVERB_TAU = 0.085;
  const ACTIVE_SPECIES_TAU = 0.15;
  const ACTIVE_SPREAD_TAU = 0.10;
  const SPRING_TAU = SPRING_BACK_SEC / 3.35; // ~0.179s -> <4% remaining at 0.6s
  const ZERO_SNAP = 0.002;

  const FILTER_CENTER_Y = 0.50;
  const FILTER_SPAN_Y = 0.36;
  const FILTER_DEADBAND = 0.14;
  const REVERB_TOP_Y = 0.16;
  const REVERB_BOTTOM_Y = 0.80;
  const FACING_DEADBAND = 0.18;
  const SPECIES_PALM_MIN = 0.15;

  // Fist validation, exit-velocity & Double-Fist Pop constants
  const SINGLE_FIST_MAX_SPEED = 0.85;
  const DOUBLE_FIST_MAX_SPEED = 1.15;
  const EDGE_MARGIN = 0.08;
  const EDGE_EXIT_MAX_SPEED = 0.35;
  const SINGLE_FIST_DWELL_SEC = 0.08;
  const SINGLE_FIST_OPEN_SEC = 0.05;
  const DOUBLE_FIST_OPEN_SEC = 0.04;
  const DOUBLE_FIST_LONE_DISARM_SEC = 0.65;
  const DOUBLE_FIST_LOST_DISARM_SEC = 0.45;
  const POST_POP_COOLDOWN_SEC = 0.35;
  const BUILDUP_WASH_LEVEL = 0.48;

  // Right-Hand Pinch-Locked Beat Jump constants
  const PINCH_LOCK_GAP = 0.24;
  const PINCH_RELEASE_GAP = 0.38;
  const PINCH_LOCK_WORLD = 0.36;
  const PINCH_RELEASE_WORLD = 0.48;
  const PINCH_MIN_GRIP = 0.35;
  const PINCH_MIN_OPEN = 0.35;
  const PINCH_CANCEL_GRIP = 0.22;
  const PINCH_HOLD_SEC = 0.03;
  const JUMP_THRESHOLDS = [0.055, 0.12, 0.21, 0.31];
  const JUMP_HYSTERESIS = 0.012;

  function quantizeJumpDrag(dx, prevBeats) {
    const absDx = Math.abs(dx);
    const sign = dx >= 0 ? 1 : -1;
    const prevSign = prevBeats >= 0 ? 1 : -1;
    const prevAbs = Math.abs(prevBeats);
    const prevIdx = prevAbs === 0 ? 0 : (JUMP_STEPS.indexOf(prevAbs) + 1);

    // Compute raw bucket index 0..4
    let rawIdx = 0;
    for (let i = 0; i < JUMP_THRESHOLDS.length; i++) {
      if (absDx >= JUMP_THRESHOLDS[i]) rawIdx = i + 1;
    }

    if (prevIdx > 0 && sign === prevSign && rawIdx < prevIdx) {
      // Apply hysteresis when stepping down
      let keptIdx = prevIdx;
      while (keptIdx > 0 && absDx < JUMP_THRESHOLDS[keptIdx - 1] - JUMP_HYSTERESIS) {
        keptIdx--;
      }
      rawIdx = Math.max(rawIdx, keptIdx);
    }

    return rawIdx === 0 ? 0 : sign * JUMP_STEPS[rawIdx - 1];
  }

  function isPinchCandidate(h) {
    if (!h || h.lost || h.shut) return false;
    if (h.grip < PINCH_MIN_GRIP || h.open < PINCH_MIN_OPEN) return false;
    if (h.gap >= PINCH_LOCK_GAP) return false;
    if (h.w && h.pinch >= PINCH_LOCK_WORLD) return false;
    return true;
  }

  function isPinchReleased(h) {
    if (!h) return true;
    if (h.gap > PINCH_RELEASE_GAP) return true;
    if (h.w && h.pinch > PINCH_RELEASE_WORLD) return true;
    return false;
  }

  function isPinchCancelledByCurl(h) {
    if (!h) return true;
    return !!(h.shut || h.grip < PINCH_CANCEL_GRIP);
  }

  function isValidFist(h, meta, maxSpeed) {
    if (!h || h.lost || !h.shut) return false;
    if (h.grip > 0.18 || h.open > 0.22) return false;
    if (h.w && h.pinch < 0.25) return false;
    const speed = meta ? meta.speed : 0;
    if (speed > maxSpeed) return false;
    const nearEdge = h.x < EDGE_MARGIN || h.x > 1 - EDGE_MARGIN || h.y < EDGE_MARGIN || h.y > 1 - EDGE_MARGIN;
    if (nearEdge && speed > EDGE_EXIT_MAX_SPEED) return false;
    return true;
  }

  function clamp(x, a, b) {
    return Math.max(a, Math.min(b, x));
  }

  function near(dt, tau) {
    if (dt <= 0) return 0;
    if (tau <= 0) return 1;
    return 1 - Math.exp(-dt / tau);
  }

  function applyDeadband(val, deadband, power) {
    const a = Math.abs(val);
    if (a <= deadband) return 0;
    const u = clamp((a - deadband) / (1 - deadband), 0, 1);
    return Math.sign(val) * Math.pow(u, power || 1.15);
  }

  function smoothTowards(current, target, dt, tau) {
    const next = current + (target - current) * near(dt, tau);
    if (target === 0 && Math.abs(next) < ZERO_SNAP) return 0;
    return next;
  }

  function mapRightFilterY(y) {
    const raw = clamp((FILTER_CENTER_Y - y) / FILTER_SPAN_Y, -1, 1);
    return applyDeadband(raw, FILTER_DEADBAND, 1.15);
  }

  function mapLeftReverbY(y) {
    return clamp((REVERB_BOTTOM_Y - y) / (REVERB_BOTTOM_Y - REVERB_TOP_Y), 0, 1);
  }

  function mapLeftSpeciesIntensity(facing) {
    const f = clamp(facing, -1, 1);
    // +1 palm -> 0.15 (light/crisp), 0 neutral -> 0.575, -1 back of hand -> 1.0 (deep/intense)
    return SPECIES_PALM_MIN + (1 - SPECIES_PALM_MIN) * ((1 - f) * 0.5);
  }

  function mapLeftSpeciesTilt(facing) {
    return applyDeadband(clamp(facing, -1, 1), FACING_DEADBAND, 1.2);
  }

  function make(opts) {
    const o = opts || {};
    const entryGateSec = Number.isFinite(o.entryGateSec) ? Math.max(0, o.entryGateSec) : ENTRY_GATE_SEC;
    const doubleFistDwellSec = Number.isFinite(o.doubleFistDwellSec) && o.doubleFistDwellSec > 0
      ? o.doubleFistDwellSec
      : DOUBLE_FIST_DWELL_SEC;
    const springTau = Number.isFinite(o.springBackSec) && o.springBackSec > 0
      ? o.springBackSec / 3.35
      : SPRING_TAU;

    const handMeta = new Map();
    let pinchHold = 0;
    let pinchLocked = false;
    let pinchAnchorX = null;
    let currentJumpPreview = 0;

    let singleFreeze = false;
    let singleFreezeClose = 0;
    let singleFreezeOpen = 0;

    let doubleFistDwell = 0;
    let doubleFistArmed = false;
    let doubleFistWide = 0;
    let doubleFistLone = 0;
    let doubleFistLost = 0;
    let postPopCooldown = 0;

    const state = {
      offsets: { filter: 0, reverb: 0, species: 0, speciesTilt: 0, spread: 0, freeze: 0 },
      filter: 0,
      reverb: 0,
      species: 0,
      speciesTilt: 0,
      spread: 0,
      freeze: 0,
      jumpPreview: 0,
      jumpCommit: 0,
      stageAdvance: false,
      freezeEntered: false,
      freezeReleased: false,
      doubleFistArmed: false,
      doubleFistProgress: 0,
      buildUpWash: false,
      singleFreeze: false,
      twoHands: false,
      apart: 0,
      anyPresent: false,
      stageAdvances: 0,
      jumpCommits: 0,
      left: {
        present: false,
        rawPresent: false,
        x: 0.5,
        y: 0.5,
        facing: 0,
        gap: 1,
        open: 1,
        grip: 1,
        shut: false,
        wide: false,
        speed: 0,
        awaySec: Infinity,
      },
      right: {
        present: false,
        rawPresent: false,
        x: 0.5,
        y: 0.5,
        facing: 0,
        gap: 1,
        open: 1,
        grip: 1,
        shut: false,
        wide: false,
        pinching: false,
        pinchAnchorX: null,
        pinchDeltaX: 0,
        speed: 0,
        awaySec: Infinity,
      },
    };

    function reset() {
      handMeta.clear();
      pinchHold = 0;
      pinchLocked = false;
      pinchAnchorX = null;
      currentJumpPreview = 0;
      singleFreeze = false;
      singleFreezeClose = 0;
      singleFreezeOpen = 0;
      doubleFistDwell = 0;
      doubleFistArmed = false;
      doubleFistWide = 0;
      doubleFistLone = 0;
      doubleFistLost = 0;
      postPopCooldown = 0;
      state.offsets.filter = 0;
      state.offsets.reverb = 0;
      state.offsets.species = 0;
      state.offsets.speciesTilt = 0;
      state.offsets.spread = 0;
      state.offsets.freeze = 0;
      state.filter = 0;
      state.reverb = 0;
      state.species = 0;
      state.speciesTilt = 0;
      state.spread = 0;
      state.freeze = 0;
      state.jumpPreview = 0;
      state.jumpCommit = 0;
      state.stageAdvance = false;
      state.freezeEntered = false;
      state.freezeReleased = false;
      state.doubleFistArmed = false;
      state.doubleFistProgress = 0;
      state.buildUpWash = false;
      state.singleFreeze = false;
      state.twoHands = false;
      state.apart = 0;
      state.anyPresent = false;
      state.stageAdvances = 0;
      state.jumpCommits = 0;
      state.left.present = false;
      state.left.rawPresent = false;
      state.left.shut = false;
      state.left.wide = false;
      state.left.speed = 0;
      state.left.awaySec = Infinity;
      state.right.present = false;
      state.right.rawPresent = false;
      state.right.shut = false;
      state.right.wide = false;
      state.right.pinching = false;
      state.right.pinchAnchorX = null;
      state.right.pinchDeltaX = 0;
      state.right.speed = 0;
      state.right.awaySec = Infinity;
      return getState();
    }

    function getState() {
      return Object.assign({}, state, {
        offsets: Object.assign({}, state.offsets),
        left: Object.assign({}, state.left),
        right: Object.assign({}, state.right),
      });
    }

    function updateMeta(list, dt, aspect) {
      const activeSet = new Set(list);
      for (const h of handMeta.keys()) {
        if (!activeSet.has(h)) handMeta.delete(h);
      }

      const vkUp = near(dt, 0.025);
      const vkDown = near(dt, 0.09);
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        let m = handMeta.get(h);
        if (!m) {
          m = { age: 0, lx: h.x, ly: h.y, speed: 0 };
          handMeta.set(h, m);
        }
        if (!h.lost) {
          m.age += dt;
          if (dt > 0) {
            const inst = Math.hypot(h.x - m.lx, h.y - m.ly) / dt;
            const tracked = Math.hypot((h.vx || 0) / (aspect || (4 / 3)), h.vy || 0);
            const combined = Math.max(inst, tracked);
            const vk = combined > m.speed ? vkUp : vkDown;
            m.speed = m.speed + (combined - m.speed) * vk;
          }
          m.lx = h.x;
          m.ly = h.y;
        }
      }
    }

    function pickBySide(list, targetSide) {
      let best = null;
      let bestAge = -1;
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        if (!h || h.lost || h.live === false) continue;
        if (h.side !== targetSide) continue;
        const m = handMeta.get(h);
        const age = m ? m.age : 0;
        if (!best || age > bestAge) {
          best = h;
          bestAge = age;
        }
      }
      return best;
    }

    function step(rawDt, handsOrList, bothOpt) {
      const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, 0.1);
      const isHandsObj = handsOrList && !Array.isArray(handsOrList) && Array.isArray(handsOrList.list);
      const list = isHandsObj ? handsOrList.list : (Array.isArray(handsOrList) ? handsOrList : []);
      const both = isHandsObj ? handsOrList : (bothOpt || { apart: 0, tilt: 0, aspect: 4 / 3 });
      const aspect = Number.isFinite(both.aspect) && both.aspect > 0 ? both.aspect : (4 / 3);

      updateMeta(list, dt, aspect);

      const rawLeft = pickBySide(list, 'Left');
      const rawRight = pickBySide(list, 'Right');
      const leftMeta = rawLeft ? handMeta.get(rawLeft) : null;
      const rightMeta = rawRight ? handMeta.get(rawRight) : null;

      const leftHand = rawLeft && leftMeta && leftMeta.age >= entryGateSec ? rawLeft : null;
      const rightHand = rawRight && rightMeta && rightMeta.age >= entryGateSec ? rawRight : null;

      // Update per-hand readout snapshots
      state.left.rawPresent = !!rawLeft;
      state.left.present = !!leftHand;
      if (leftHand) {
        state.left.x = leftHand.x;
        state.left.y = leftHand.y;
        state.left.facing = leftHand.facing;
        state.left.gap = leftHand.gap;
        state.left.open = leftHand.open;
        state.left.grip = leftHand.grip;
        state.left.wide = !!leftHand.wide;
        state.left.speed = leftMeta.speed;
        state.left.awaySec = 0;
      } else {
        state.left.shut = false;
        state.left.wide = false;
        state.left.speed = 0;
        state.left.awaySec = Number.isFinite(state.left.awaySec) ? state.left.awaySec + dt : Infinity;
      }

      state.right.rawPresent = !!rawRight;
      state.right.present = !!rightHand;
      if (rightHand) {
        state.right.x = rightHand.x;
        state.right.y = rightHand.y;
        state.right.facing = rightHand.facing;
        state.right.gap = rightHand.gap;
        state.right.open = rightHand.open;
        state.right.grip = rightHand.grip;
        state.right.wide = !!rightHand.wide;
        state.right.speed = rightMeta.speed;
        state.right.awaySec = 0;
      } else {
        state.right.shut = false;
        state.right.wide = false;
        state.right.speed = 0;
        state.right.awaySec = Number.isFinite(state.right.awaySec) ? state.right.awaySec + dt : Infinity;
      }

      state.twoHands = !!(leftHand && rightHand);
      state.anyPresent = !!(leftHand || rightHand);

      // Reset one-frame discrete event pulses
      state.jumpCommit = 0;
      state.stageAdvance = false;
      state.freezeEntered = false;
      state.freezeReleased = false;

      // Right Hand: Pinch-Locked Beat Jump (guarded against fist/curl and hand exit)
      if (!rightHand) {
        pinchHold = 0;
        pinchLocked = false;
        pinchAnchorX = null;
        currentJumpPreview = 0;
      } else if (!pinchLocked) {
        if (isPinchCandidate(rightHand)) {
          pinchHold += dt;
          if (pinchHold >= PINCH_HOLD_SEC) {
            pinchLocked = true;
            pinchAnchorX = rightHand.x;
            currentJumpPreview = 0;
          }
        } else {
          pinchHold = 0;
        }
      } else {
        if (isPinchCancelledByCurl(rightHand)) {
          // Turning into a fist cancels pinch safely without committing a Beat Jump
          pinchLocked = false;
          pinchHold = 0;
          pinchAnchorX = null;
          currentJumpPreview = 0;
        } else if (isPinchReleased(rightHand)) {
          // Deliberate unpinch commits quantized Beat Jump if preview is non-zero
          if (currentJumpPreview !== 0) {
            state.jumpCommit = currentJumpPreview;
            state.jumpCommits++;
          }
          pinchLocked = false;
          pinchHold = 0;
          pinchAnchorX = null;
          currentJumpPreview = 0;
        } else {
          const dx = rightHand.x - pinchAnchorX;
          currentJumpPreview = quantizeJumpDrag(dx, currentJumpPreview);
        }
      }

      state.jumpPreview = pinchLocked ? currentJumpPreview : 0;
      state.right.pinching = pinchLocked;
      state.right.pinchAnchorX = pinchLocked ? pinchAnchorX : null;
      state.right.pinchDeltaX = pinchLocked && rightHand && pinchAnchorX !== null
        ? rightHand.x - pinchAnchorX
        : 0;

      // Validated 3D+2D fist states with exit-velocity & frame-border ghost-fist guards
      const leftFistSingle = isValidFist(leftHand, leftMeta, SINGLE_FIST_MAX_SPEED);
      const leftFistTwo = isValidFist(leftHand, leftMeta, DOUBLE_FIST_MAX_SPEED);
      const rightFistTwo = isValidFist(rightHand, rightMeta, DOUBLE_FIST_MAX_SPEED);
      const rightFistSingle = isValidFist(rightHand, rightMeta, SINGLE_FIST_MAX_SPEED);
      state.left.shut = leftFistSingle;
      state.right.shut = rightFistSingle;

      // Double-Fist Pop (~0.3s dwell -> subtle pre-switch build-up wash -> simultaneous open advances stage)
      postPopCooldown = Math.max(0, postPopCooldown - dt);
      const bothFistsNow = !!(state.twoHands && leftFistTwo && rightFistTwo && postPopCooldown <= 0);
      let handingOffFromSingle = false;

      if (bothFistsNow) {
        if (singleFreeze) handingOffFromSingle = true;
        doubleFistDwell += dt;
        doubleFistWide = 0;
        doubleFistLone = 0;
        doubleFistLost = 0;
        if (doubleFistDwell >= doubleFistDwellSec) {
          doubleFistArmed = true;
          singleFreeze = false;
          singleFreezeClose = 0;
          singleFreezeOpen = 0;
        }
      } else if (doubleFistArmed) {
        if (state.twoHands && leftHand.wide && rightHand.wide) {
          doubleFistWide += dt;
          doubleFistLone = 0;
          doubleFistLost = 0;
          if (doubleFistWide >= DOUBLE_FIST_OPEN_SEC) {
            state.stageAdvance = true;
            state.stageAdvances++;
            doubleFistArmed = false;
            doubleFistDwell = 0;
            doubleFistWide = 0;
            doubleFistLone = 0;
            doubleFistLost = 0;
            postPopCooldown = POST_POP_COOLDOWN_SEC;
            state.freezeReleased = true;
          }
        } else if (state.twoHands && (leftHand.wide !== rightHand.wide)) {
          // Only one hand opened -> disambiguate from Double-Fist Pop
          doubleFistLone += dt;
          doubleFistWide = 0;
          doubleFistLost = 0;
          if (doubleFistLone >= DOUBLE_FIST_LONE_DISARM_SEC) {
            doubleFistArmed = false;
            doubleFistDwell = 0;
            doubleFistLone = 0;
            if (leftFistSingle && !rightFistTwo) {
              singleFreeze = true;
              singleFreezeOpen = 0;
            }
          }
        } else if (!state.twoHands) {
          doubleFistLost += dt;
          doubleFistWide = 0;
          if (!leftHand && !rightHand) {
            doubleFistArmed = false;
            doubleFistDwell = 0;
            doubleFistLost = 0;
          } else if (doubleFistLost >= DOUBLE_FIST_LOST_DISARM_SEC) {
            doubleFistArmed = false;
            doubleFistDwell = 0;
            doubleFistLost = 0;
          }
        } else {
          doubleFistWide = 0;
          doubleFistLone = 0;
          doubleFistLost = 0;
        }
      } else {
        doubleFistDwell = 0;
        doubleFistWide = 0;
        doubleFistLone = 0;
        doubleFistLost = 0;
      }

      // Single Left-Hand Fist -> Momentary Freeze / Wash (only when not Double-Fist armed/closing)
      if (!doubleFistArmed && !bothFistsNow) {
        const singleLeftCandidate = !!(leftHand && leftFistSingle && !rightFistTwo);
        if (!singleFreeze) {
          if (singleLeftCandidate && postPopCooldown <= 0) {
            singleFreezeClose += dt;
            if (singleFreezeClose >= SINGLE_FIST_DWELL_SEC) {
              singleFreeze = true;
              singleFreezeOpen = 0;
              state.freezeEntered = true;
            }
          } else {
            singleFreezeClose = 0;
          }
        } else {
          if (!leftHand) {
            singleFreeze = false;
            singleFreezeClose = 0;
            singleFreezeOpen = 0;
            state.freezeReleased = true;
          } else if (leftHand.wide) {
            singleFreezeOpen += dt;
            if (singleFreezeOpen >= SINGLE_FIST_OPEN_SEC) {
              singleFreeze = false;
              singleFreezeClose = 0;
              singleFreezeOpen = 0;
              state.freezeReleased = true;
            }
          } else {
            singleFreezeOpen = 0;
          }
        }
      }

      state.doubleFistArmed = doubleFistArmed;
      state.doubleFistProgress = doubleFistArmed
        ? 1
        : clamp(doubleFistDwell / doubleFistDwellSec, 0, 1);
      state.buildUpWash = doubleFistArmed || (bothFistsNow && doubleFistDwell > 0.04);
      state.singleFreeze = singleFreeze;

      // Freeze / Wash offset smoothing (smooth handoff from single Freeze into Double-Fist wash)
      let freezeTarget = 0;
      let freezeTau = springTau;
      if (doubleFistArmed) {
        freezeTarget = BUILDUP_WASH_LEVEL;
        freezeTau = 0.09;
      } else if (bothFistsNow) {
        freezeTarget = handingOffFromSingle
          ? BUILDUP_WASH_LEVEL
          : clamp((doubleFistDwell / doubleFistDwellSec) * BUILDUP_WASH_LEVEL, 0, BUILDUP_WASH_LEVEL);
        freezeTau = handingOffFromSingle ? 0.14 : 0.08;
      } else if (singleFreeze) {
        freezeTarget = 1;
        freezeTau = 0.06;
      } else {
        freezeTarget = 0;
        freezeTau = (leftHand || rightHand) ? 0.045 : springTau;
      }
      state.offsets.freeze = clamp(smoothTowards(state.offsets.freeze, freezeTarget, dt, freezeTau), 0, 1);

      // Two-Hand Open Spread (apart) -> macro Species intensity, stereo width & jellyfish expansion
      const bothOpenForSpread = !!(
        state.twoHands &&
        !leftFistTwo &&
        !rightFistTwo &&
        !pinchLocked &&
        leftHand.wide &&
        rightHand.wide
      );
      let rawApart = 0;
      if (bothOpenForSpread) {
        if (Number.isFinite(both.apart) && both.apart > 0) {
          rawApart = clamp(both.apart, 0, 1);
        } else {
          const dxA = (rightHand.x - leftHand.x) * aspect;
          const dyA = rightHand.y - leftHand.y;
          rawApart = clamp((Math.hypot(dxA, dyA) - 0.28) / 0.72, 0, 1);
        }
      }
      state.apart = rawApart;
      const spreadTau = bothOpenForSpread ? ACTIVE_SPREAD_TAU : (state.twoHands ? 0.12 : springTau);
      state.offsets.spread = clamp(smoothTowards(state.offsets.spread, rawApart, dt, spreadTau), 0, 1);

      // Right Hand: Master Bipolar Filter (paused while Right hand is in a fist/Double-Fist Pop)
      const rightHoldingFist = !!(rightHand && (rightFistTwo || doubleFistArmed));
      const filterTarget = rightHand
        ? (rightHoldingFist ? state.offsets.filter : mapRightFilterY(rightHand.y))
        : 0;
      const filterTau = rightHand ? ACTIVE_FILTER_TAU : springTau;
      state.offsets.filter = clamp(smoothTowards(state.offsets.filter, filterTarget, dt, filterTau), -1, 1);

      // Left Hand: Master Reverb/Dub wet send + Species FX facing (reverb held during fist freeze)
      const leftHoldingFist = !!(leftHand && (singleFreeze || bothFistsNow || doubleFistArmed));
      const reverbTarget = leftHand
        ? (leftHoldingFist ? state.offsets.reverb : mapLeftReverbY(leftHand.y))
        : 0;
      const reverbTau = leftHand ? ACTIVE_REVERB_TAU : springTau;
      state.offsets.reverb = clamp(smoothTowards(state.offsets.reverb, reverbTarget, dt, reverbTau), 0, 1);

      const speciesTarget = leftHand ? mapLeftSpeciesIntensity(leftHand.facing) : 0;
      const speciesTiltTarget = leftHand ? mapLeftSpeciesTilt(leftHand.facing) : 0;
      const speciesTau = leftHand ? ACTIVE_SPECIES_TAU : springTau;
      state.offsets.species = clamp(smoothTowards(state.offsets.species, speciesTarget, dt, speciesTau), 0, 1);
      state.offsets.speciesTilt = clamp(smoothTowards(state.offsets.speciesTilt, speciesTiltTarget, dt, speciesTau), -1, 1);

      // Mirror convenience top-level aliases
      state.filter = state.offsets.filter;
      state.reverb = state.offsets.reverb;
      state.species = state.offsets.species;
      state.speciesTilt = state.offsets.speciesTilt;
      state.spread = state.offsets.spread;
      state.freeze = state.offsets.freeze;

      return getState();
    }

    return {
      step,
      reset,
      getState,
    };
  }

  const api = {
    JUMP_STEPS,
    SPRING_BACK_SEC,
    DOUBLE_FIST_DWELL_SEC,
    make,
  };

  if (typeof window !== 'undefined') window.Conditioner = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
