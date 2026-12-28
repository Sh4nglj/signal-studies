/* fx.js
   Single global Species Master FX bus for VJ-005 / Gesture DJ.
   Positioned downstream of per-deck Bass-Swap EQ and upstream of Master peak
   limiting & spectral analysis:
     Deck A + Deck B -> Master Bipolar Filter -> Species Coloration & Parallel
     Reverb/Dub Send -> Peak Limiter/Soft Clipper -> Analyser -> Destination
   All six Species remain clean/transparent at neutral controls, vividly distinct
   under modulation, click-free via smooth automation ramps, and guarded by strict
   sub-unity feedback ceilings (< 0.92). */
(function () {
  'use strict';

  const SPECIES = ['Aurelia', 'Corona', 'Specimen', 'Alarm', 'Chrysaora', 'Phyllorhiza'];
  const MAX_FEEDBACK = 0.90;
  const MAX_COMB_FEEDBACK = 0.84;
  const FILTER_DEADBAND = 0.06;
  const HP_NEUTRAL_HZ = 20;
  const LP_NEUTRAL_HZ = 20000;
  const Q_NEUTRAL = 0.707;
  const FILTER_TAU = 0.032;
  const PARAM_TAU = 0.045;
  const SPECIES_XFADE_TAU = 0.06;
  const DUB_TAP_XFADE_SEC = 0.045;

  const PROFILES = [
    {
      id: 0,
      name: 'Aurelia',
      role: 'Airy high-harmonic sheen + crystalline long-tail shimmer reverb',
      dubLpHz: 5200,
      reverbLpHz: 11500,
      dubFbBias: 0.38,
    },
    {
      id: 1,
      name: 'Corona',
      role: 'Warm analog saturation + sub-resonant warmth & dark echo',
      dubLpHz: 1350,
      reverbLpHz: 2600,
      dubFbBias: 0.44,
    },
    {
      id: 2,
      name: 'Specimen',
      role: 'Tight transient framing + subtle crisp bit-grain clarity',
      dubLpHz: 3400,
      reverbLpHz: 5400,
      dubFbBias: 0.24,
    },
    {
      id: 3,
      name: 'Alarm',
      role: 'High-resonance bandpass sweep + beat-synced dub delay throws',
      dubLpHz: 2800,
      reverbLpHz: 4600,
      dubFbBias: 0.56,
    },
    {
      id: 4,
      name: 'Chrysaora',
      role: 'Wide stereo detuned chorus/phaser + electric high-frequency sparkle',
      dubLpHz: 4200,
      reverbLpHz: 8200,
      dubFbBias: 0.36,
    },
    {
      id: 5,
      name: 'Phyllorhiza',
      role: 'Metallic comb/flanger coloration + deep room ambience',
      dubLpHz: 2200,
      reverbLpHz: 3600,
      dubFbBias: 0.42,
    },
  ];

  function clamp(x, a, b) {
    return Math.max(a, Math.min(b, x));
  }

  function clampFeedback(val, ceiling) {
    const cap = Math.min(MAX_FEEDBACK, ceiling !== undefined ? ceiling : MAX_FEEDBACK);
    return clamp(val, 0, cap);
  }

  function rng(seed) {
    let a = (seed * 2654435761) >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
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

  function smoothTo(param, target, atTime, tau) {
    if (!param) return;
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(target, atTime, Math.max(0.004, tau));
    } else if (typeof param.setValueAtTime === 'function') {
      param.setValueAtTime(target, atTime);
    } else {
      param.value = target;
    }
  }

  function readParam(param, atTime, fallback) {
    if (!param) return fallback;
    if (typeof param.valueAt === 'function') return param.valueAt(atTime);
    return Number.isFinite(param.value) ? param.value : fallback;
  }

  function makeTanhCurve(drive, asymmetric) {
    const n = 1025;
    const curve = new Float32Array(n);
    const norm = Math.tanh(drive);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const shaped = asymmetric ? x * drive + 0.12 * x * x * drive : x * drive;
      curve[i] = Math.tanh(shaped) / norm;
    }
    return curve;
  }

  function makeTapeSatCurve(k) {
    const n = 1025;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = Math.tanh(x * k) / k;
    }
    return curve;
  }

  function makeGrainCurve(steps) {
    const n = 2049;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const q = Math.round(x * steps) / steps;
      curve[i] = 0.65 * q + 0.35 * x;
    }
    return curve;
  }

  function makeReverbIR(ctx, durSec, seed, bright) {
    const sr = ctx.sampleRate || 48000;
    const len = Math.max(1, Math.round(durSec * sr));
    const buf = ctx.createBuffer(2, len, sr);
    const R = rng(seed);
    const pole = a => 1 - Math.pow(1 - a, 48000 / sr);
    const hpK = pole(bright ? 0.012 : 0.0045);
    const decayRate = bright ? 1.15 : 1.75;

    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      let hp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const k = pole((bright ? 0.62 : 0.34) * Math.exp(-t * (bright ? 0.55 : 1.25)) + (bright ? 0.14 : 0.02));
        const white = R() * 2 - 1;
        lp += (white - lp) * k;
        hp += (lp - hp) * hpK;
        const env = Math.exp(-t * decayRate) * Math.min(1, t / 0.014);
        d[i] = (lp - hp) * env;
      }
    }
    return buf;
  }

  function computeBipolarFilter(val) {
    const f = clamp(val || 0, -1, 1);
    if (Math.abs(f) <= FILTER_DEADBAND) {
      return { mode: 'bypass', bypassed: true, hpHz: HP_NEUTRAL_HZ, lpHz: LP_NEUTRAL_HZ, hpQ: Q_NEUTRAL, lpQ: Q_NEUTRAL };
    }
    if (f > 0) {
      const u = clamp((f - FILTER_DEADBAND) / (1 - FILTER_DEADBAND), 0, 1);
      const hpHz = 45 * Math.pow(4800 / 45, Math.pow(u, 1.15));
      const hpQ = Q_NEUTRAL + 2.4 * Math.pow(u, 1.3);
      return { mode: 'highpass', bypassed: false, hpHz, lpHz: LP_NEUTRAL_HZ, hpQ, lpQ: Q_NEUTRAL };
    }
    const u = clamp((-f - FILTER_DEADBAND) / (1 - FILTER_DEADBAND), 0, 1);
    const lpHz = 14000 * Math.pow(160 / 14000, Math.pow(u, 1.1));
    const lpQ = Q_NEUTRAL + 2.8 * Math.pow(u, 1.3);
    return { mode: 'lowpass', bypassed: false, hpHz: HP_NEUTRAL_HZ, lpHz, hpQ: Q_NEUTRAL, lpQ };
  }

  function make(ctx, opts) {
    if (!ctx) throw new TypeError('SpeciesFX.make requires an AudioContext');
    const o = opts || {};

    const G = v => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const makeStubParam = init => ({
      value: init,
      setValueAtTime(v) { this.value = v; },
      setTargetAtTime(v) { this.value = v; },
      linearRampToValueAtTime(v) { this.value = v; },
      exponentialRampToValueAtTime(v) { this.value = v; },
      cancelScheduledValues() {},
      cancelAndHoldAtTime() {},
    });
    const hasDelay = typeof ctx.createDelay === 'function';
    const hasOsc = typeof ctx.createOscillator === 'function';
    const C = () => {
      if (typeof ctx.createConvolver === 'function') return ctx.createConvolver();
      const g = G(1);
      g.normalize = true;
      g.buffer = null;
      return g;
    };
    const D = (maxSec, initSec) => {
      if (hasDelay) {
        const d = ctx.createDelay(maxSec);
        d.delayTime.value = initSec;
        return d;
      }
      const g = G(1);
      g.delayTime = makeStubParam(initSec);
      return g;
    };
    const W = (curve, oversample) => {
      if (typeof ctx.createWaveShaper === 'function') {
        const w = ctx.createWaveShaper();
        w.curve = curve;
        w.oversample = oversample;
        return w;
      }
      const g = G(1);
      g.curve = curve;
      g.oversample = oversample;
      return g;
    };
    const P = panVal => {
      if (typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.value = panVal;
        return p;
      }
      const g = G(1);
      g.pan = makeStubParam(panVal);
      return g;
    };
    const F = (type, freq, q, gainDb) => {
      if (typeof ctx.createBiquadFilter === 'function') {
        const b = ctx.createBiquadFilter();
        b.type = type;
        b.frequency.value = freq;
        b.Q.value = q !== undefined ? q : Q_NEUTRAL;
        if (gainDb !== undefined && b.gain) b.gain.value = gainDb;
        return b;
      }
      const g = G(1);
      g.type = type;
      g.frequency = makeStubParam(freq);
      g.Q = makeStubParam(q !== undefined ? q : Q_NEUTRAL);
      g.gain = makeStubParam(gainDb !== undefined ? gainDb : 0);
      return g;
    };

    // ---- Stage 1: Input -> Master Bipolar Filter -> Freeze HPF ----
    const input = G(1);
    const masterHP = F('highpass', HP_NEUTRAL_HZ, Q_NEUTRAL);
    const masterLP = F('lowpass', LP_NEUTRAL_HZ, Q_NEUTRAL);
    const freezeHP = F('highpass', HP_NEUTRAL_HZ, Q_NEUTRAL);
    const dryGain = G(1);
    const output = G(1);

    input.connect(masterHP);
    masterHP.connect(masterLP);
    masterLP.connect(freezeHP);
    freezeHP.connect(dryGain);
    dryGain.connect(output);

    // ---- Stage 1b: Balanced Stereo Wet Return Bus (symmetric L/R spread for all Species & Reverb) ----
    const wetStereoIn = G(1);
    const wetDelayL = D(0.05, 0.006);
    const wetDelayR = D(0.05, 0.011);
    const wetPanL = P(-0.15);
    const wetPanR = P(0.15);
    const wetOutL = G(0.72);
    const wetOutR = G(0.72);
    wetStereoIn.connect(wetDelayL);
    wetDelayL.connect(wetPanL);
    wetPanL.connect(wetOutL);
    wetOutL.connect(output);
    wetStereoIn.connect(wetDelayR);
    wetDelayR.connect(wetPanR);
    wetPanR.connect(wetOutR);
    wetOutR.connect(output);

    // ---- Stage 2: Parallel Master Reverb & Tempo-Synced Dual-Tap Dub Delay ----
    const reverbSend = G(0);
    const reverbHP = F('highpass', 210, 0.55);
    const mainConvolver = C();
    mainConvolver.normalize = true;
    if (typeof ctx.createConvolver === 'function') {
      mainConvolver.buffer = makeReverbIR(ctx, 2.8, 91, false);
    }
    const reverbToneLP = F('lowpass', 8500, 0.5);
    const reverbReturn = G(0.88);
    freezeHP.connect(reverbSend);
    reverbSend.connect(reverbHP);
    reverbHP.connect(mainConvolver);
    mainConvolver.connect(reverbToneLP);
    reverbToneLP.connect(reverbReturn);
    reverbReturn.connect(wetStereoIn);

    let bpm = clamp(Number.isFinite(o.bpm) ? o.bpm : 120, 40, 240);
    let dubDelaySec = clamp((60 / bpm) * 0.75, 0.08, 1.5);
    let activeDubTap = 0;

    const dubSend = G(0);
    const dubIn = G(1);
    const dubDelayA = D(2.0, dubDelaySec);
    const dubDelayB = D(2.0, dubDelaySec);
    const dubTapGainA = G(1);
    const dubTapGainB = G(0);
    const dubSum = G(1);
    const dubHP = F('highpass', 180, 0.55);
    const dubLP = F('lowpass', 3200, 0.5);
    const dubSat = W(makeTapeSatCurve(1.55), '2x');
    const dubFbGain = G(0.35);
    const dubPanL = P(-0.20);
    const dubStereoRDelay = D(0.05, 0.013);
    const dubPanR = P(0.20);
    const dubReturnL = G(0.60);
    const dubReturnR = G(0.60);
    const dubReturn = G(0.82);
    const dubToReverb = G(0.24);

    freezeHP.connect(dubSend);
    dubSend.connect(dubIn);
    dubIn.connect(dubDelayA);
    dubDelayA.connect(dubTapGainA);
    dubTapGainA.connect(dubSum);
    dubIn.connect(dubDelayB);
    dubDelayB.connect(dubTapGainB);
    dubTapGainB.connect(dubSum);
    dubSum.connect(dubHP);
    dubHP.connect(dubLP);
    dubLP.connect(dubSat);
    dubSat.connect(dubFbGain);
    if (hasDelay) dubFbGain.connect(dubIn);
    dubLP.connect(dubPanL);
    dubPanL.connect(dubReturnL);
    dubReturnL.connect(dubReturn);
    dubLP.connect(dubStereoRDelay);
    dubStereoRDelay.connect(dubPanR);
    dubPanR.connect(dubReturnR);
    dubReturnR.connect(dubReturn);
    dubReturn.connect(output);
    dubReturn.connect(dubToReverb);
    dubToReverb.connect(reverbHP);

    // ---- Stage 3: Six Distinct Species Master Coloration Branches ----

    // 0: Aurelia — Airy high-harmonic sheen + crystalline long-tail shimmer reverb
    const aureliaShelf = F('highshelf', 3800, 0.7, 0);
    const aureliaAir = F('peaking', 7800, 1.2, 0);
    const aureliaExciterHP = F('highpass', 2400, 0.6);
    const aureliaExciter = W(makeTanhCurve(1.45, true), '2x');
    const aureliaWetGain = G(0);
    const aureliaShimmerSend = G(0);
    const shimmerHP = F('highpass', 1200, 0.6);
    const shimmerConvolver = C();
    shimmerConvolver.normalize = true;
    if (typeof ctx.createConvolver === 'function') {
      shimmerConvolver.buffer = makeReverbIR(ctx, 3.2, 137, true);
    }
    const shimmerReturn = G(0.9);
    freezeHP.connect(aureliaShelf);
    aureliaShelf.connect(aureliaAir);
    aureliaAir.connect(aureliaExciterHP);
    aureliaExciterHP.connect(aureliaExciter);
    aureliaExciter.connect(aureliaWetGain);
    aureliaWetGain.connect(wetStereoIn);
    aureliaAir.connect(aureliaShimmerSend);
    aureliaShimmerSend.connect(shimmerHP);
    shimmerHP.connect(shimmerConvolver);
    shimmerConvolver.connect(shimmerReturn);
    shimmerReturn.connect(wetStereoIn);

    // 1: Corona — Warm analog saturation + sub-resonant warmth & dark echo
    const coronaWarmLow = F('lowshelf', 115, 0.75, 0);
    const coronaSubRes = F('peaking', 92, 1.8, 0);
    const coronaDriveGain = G(1.0);
    const coronaSat = W(makeTanhCurve(2.2, true), '2x');
    const coronaToneLP = F('lowpass', 5200, 0.65);
    const coronaWetGain = G(0);
    freezeHP.connect(coronaWarmLow);
    coronaWarmLow.connect(coronaSubRes);
    coronaSubRes.connect(coronaDriveGain);
    coronaDriveGain.connect(coronaSat);
    coronaSat.connect(coronaToneLP);
    coronaToneLP.connect(coronaWetGain);
    coronaWetGain.connect(wetStereoIn);

    // 2: Specimen — Tight transient framing + subtle crisp bit-grain clarity
    const specimenFrameHP = F('highpass', 150, 0.85);
    const specimenPresence = F('peaking', 3200, 1.5, 0);
    const specimenGrainShaper = W(makeGrainCurve(22), 'none');
    const specimenGrainLP = F('lowpass', 8800, 0.65);
    const specimenWetGain = G(0);
    freezeHP.connect(specimenFrameHP);
    specimenFrameHP.connect(specimenPresence);
    specimenPresence.connect(specimenGrainShaper);
    specimenGrainShaper.connect(specimenGrainLP);
    specimenGrainLP.connect(specimenWetGain);
    specimenWetGain.connect(wetStereoIn);

    // 3: Alarm — High-resonance bandpass sweep + beat-synced dub delay throws
    const alarmBandpass = F('bandpass', 1200, 2.2);
    const alarmWetGain = G(0);
    const alarmDubThrowSend = G(0);
    freezeHP.connect(alarmBandpass);
    alarmBandpass.connect(alarmWetGain);
    alarmWetGain.connect(wetStereoIn);
    alarmBandpass.connect(alarmDubThrowSend);
    alarmDubThrowSend.connect(dubIn);

    // 4: Chrysaora — Wide stereo detuned chorus/phaser + electric high-frequency sparkle
    const chorusDelayL = D(0.1, 0.011);
    const chorusDelayR = D(0.1, 0.017);
    const chorusDepthL = G(0.0022);
    const chorusDepthR = G(0.0028);
    if (hasDelay && hasOsc) {
      const chorusLfoL = ctx.createOscillator();
      const chorusLfoR = ctx.createOscillator();
      chorusLfoL.type = 'sine';
      chorusLfoR.type = 'triangle';
      chorusLfoL.frequency.value = 0.65;
      chorusLfoR.frequency.value = 0.83;
      chorusLfoL.connect(chorusDepthL);
      chorusDepthL.connect(chorusDelayL.delayTime);
      chorusLfoR.connect(chorusDepthR);
      chorusDepthR.connect(chorusDelayR.delayTime);
      chorusLfoL.start();
      chorusLfoR.start();
    }

    const chorusPanL = P(-0.65);
    const chorusPanR = P(0.65);
    const chrysaoraPhaser = F('allpass', 1500, 1.8);
    const chrysaoraSparkle = F('highshelf', 6200, 0.7, 0);
    const chrysaoraWetGain = G(0);

    freezeHP.connect(chrysaoraPhaser);
    chrysaoraPhaser.connect(chrysaoraSparkle);
    chrysaoraSparkle.connect(chorusDelayL);
    chrysaoraSparkle.connect(chorusDelayR);
    chorusDelayL.connect(chorusPanL);
    chorusDelayR.connect(chorusPanR);
    chorusPanL.connect(chrysaoraWetGain);
    chorusPanR.connect(chrysaoraWetGain);
    chrysaoraWetGain.connect(output);

    // 5: Phyllorhiza — Metallic comb/flanger coloration + deep room ambience
    const combIn = G(1);
    const combDelay = D(0.08, 0.011);
    const combLfoDepth = G(0.0025);
    if (hasDelay && hasOsc) {
      const combLfo = ctx.createOscillator();
      combLfo.type = 'sine';
      combLfo.frequency.value = 0.28;
      combLfo.connect(combLfoDepth);
      combLfoDepth.connect(combDelay.delayTime);
      combLfo.start();
    }
    const combDampLP = F('lowpass', 4200, 0.6);
    const combFbGain = G(0);
    const combWetGain = G(0);

    freezeHP.connect(combIn);
    combIn.connect(combDelay);
    combDelay.connect(combDampLP);
    combDampLP.connect(combFbGain);
    if (hasDelay) combFbGain.connect(combIn);
    combDampLP.connect(combWetGain);
    combWetGain.connect(wetStereoIn);

    let species = clamp((o.species || 0) | 0, 0, SPECIES.length - 1);
    let lastFreezeAmt = 0;
    let freezeReleaseAt = null;
    let heldFreezeAmount = 0;
    let tailsDamped = false;
    const TAIL_DAMP_TAU = 0.035;
    const baselines = { filter: 0, reverb: 0, species: 0, speciesTilt: 0, spread: 0, freeze: 0 };
    const offsets = { filter: 0, reverb: 0, species: 0, speciesTilt: 0, spread: 0, freeze: 0 };

    const freezeParams = [
      freezeHP.frequency,
      freezeHP.Q,
      dryGain.gain,
      reverbSend.gain,
      dubSend.gain,
      dubFbGain.gain,
    ];

    function cancelFreezeSchedule(t, holdCurrent) {
      for (let i = 0; i < freezeParams.length; i++) {
        const p = freezeParams[i];
        if (!p) continue;
        if (holdCurrent) {
          hold(p, t);
        } else if (typeof p.cancelScheduledValues === 'function') {
          p.cancelScheduledValues(t);
        }
      }
    }

    function syncFreezeClock(now) {
      if (freezeReleaseAt !== null && now >= freezeReleaseAt) {
        freezeReleaseAt = null;
        heldFreezeAmount = 0;
      }
    }

    function getEffective(atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      const rawFreeze = clamp(baselines.freeze + offsets.freeze, 0, 1);
      const effFreeze = freezeReleaseAt !== null && t < freezeReleaseAt
        ? Math.max(rawFreeze, heldFreezeAmount)
        : rawFreeze;
      return {
        filter: clamp(baselines.filter + offsets.filter, -1, 1),
        reverb: clamp(baselines.reverb + offsets.reverb, 0, 1),
        species: clamp(baselines.species + offsets.species, 0, 1),
        speciesTilt: clamp(baselines.speciesTilt + offsets.speciesTilt, -1, 1),
        spread: clamp(baselines.spread + offsets.spread, 0, 1),
        freeze: effFreeze,
      };
    }

    function applyFreezeCoupled(at, freezeAmt, releasingFreeze, eff, intensity, wAurelia, wCorona, wAlarm, wPhyllo, prof) {
      // Momentary Freeze / Wash Low-End Attenuation & Slam-Back
      const freezeHpTarget = freezeAmt > 0.005
        ? HP_NEUTRAL_HZ * Math.pow(540 / HP_NEUTRAL_HZ, freezeAmt)
        : HP_NEUTRAL_HZ;
      const freezeQTarget = Q_NEUTRAL + 1.15 * freezeAmt;
      const freezeTau = releasingFreeze ? 0.025 : 0.085;
      smoothTo(freezeHP.frequency, freezeHpTarget, at, freezeTau);
      smoothTo(freezeHP.Q, freezeQTarget, at, freezeTau);

      // Dry level (unity at neutral, balanced under heavy coloration, attenuated during Freeze)
      const baseDry = clamp(1 - 0.24 * intensity, 0.62, 1);
      const dryTarget = clamp(baseDry * (1 - 0.62 * freezeAmt), 0.30, 1);
      const dryTau = releasingFreeze ? 0.025 : (freezeAmt > 0.01 ? 0.075 : PARAM_TAU);
      smoothTo(dryGain.gain, dryTarget, at, dryTau);

      // Parallel Reverb & Beat-Synced Dub Delay Bus (augmented cleanly by Freeze / Wash)
      const extraReverb = 0.46 * wPhyllo + 0.14 * wAurelia;
      const extraDub = 0.38 * wCorona + 0.52 * wAlarm;
      const revTarget = tailsDamped ? 0 : clamp(eff.reverb * 0.85 + extraReverb + 0.62 * freezeAmt, 0, 1);
      const dubTarget = tailsDamped ? 0 : clamp(eff.reverb * 0.58 + extraDub + 0.56 * freezeAmt, 0, 1);

      const sendTau = tailsDamped ? TAIL_DAMP_TAU : (releasingFreeze ? 0.055 : (freezeAmt > 0.01 ? 0.065 : PARAM_TAU));
      smoothTo(reverbSend.gain, revTarget, at, sendTau);
      smoothTo(dubSend.gain, dubTarget, at, sendTau);

      const baseFb = (eff.reverb > 0.005 || extraDub > 0.005)
        ? prof.dubFbBias + 0.24 * eff.reverb + 0.14 * wAlarm
        : 0.28;
      const dubFbRaw = tailsDamped ? 0 : baseFb + 0.56 * freezeAmt;
      const fbTau = tailsDamped ? TAIL_DAMP_TAU : (releasingFreeze ? 0.14 : (freezeAmt > 0.01 ? 0.08 : PARAM_TAU));
      smoothTo(dubFbGain.gain, clampFeedback(dubFbRaw, MAX_FEEDBACK), at, fbTau);
    }

    function applyAll(applyOpts) {
      const ao = applyOpts || {};
      const now = ctx.currentTime;
      syncFreezeClock(now);
      const at = ao.when !== undefined ? Math.max(now, ao.when) : now;
      const eff = getEffective(at);
      const prof = PROFILES[species];
      const freezeAmt = eff.freeze;
      const releasingFreeze = freezeAmt < lastFreezeAmt - 1e-4;
      lastFreezeAmt = freezeAmt;

      // 1. Master Bipolar Filter
      const bf = computeBipolarFilter(eff.filter);
      smoothTo(masterHP.frequency, bf.hpHz, at, FILTER_TAU);
      smoothTo(masterHP.Q, bf.hpQ, at, FILTER_TAU);
      smoothTo(masterLP.frequency, bf.lpHz, at, FILTER_TAU);
      smoothTo(masterLP.Q, bf.lpQ, at, FILTER_TAU);

      // 2. Species Intensity (monotonic [0..1]) & Timbral Tilt ([-1 deep/dark .. +1 crisp/bright])
      const intensity = clamp(eff.species + eff.spread * 0.85, 0, 1);
      const toneBias = eff.speciesTilt;
      const brightNorm = 0.5 + 0.5 * toneBias; // [0..1]

      // 3. Six Species coloration branches (only active Species engages; others crossfade smoothly to 0)
      const wAurelia = species === 0 ? intensity : 0;
      const wCorona = species === 1 ? intensity : 0;
      const wSpecimen = species === 2 ? intensity : 0;
      const wAlarm = species === 3 ? intensity : 0;
      const wChrysaora = species === 4 ? intensity : 0;
      const wPhyllo = species === 5 ? intensity : 0;

      // 0: Aurelia
      smoothTo(aureliaWetGain.gain, 0.52 * wAurelia, at, SPECIES_XFADE_TAU);
      smoothTo(aureliaShimmerSend.gain, tailsDamped ? 0 : 0.64 * wAurelia, at, tailsDamped ? TAIL_DAMP_TAU : SPECIES_XFADE_TAU);
      smoothTo(shimmerReturn.gain, tailsDamped ? 0 : 0.9, at, tailsDamped ? TAIL_DAMP_TAU : PARAM_TAU);
      smoothTo(aureliaShelf.gain, (3.5 + 7.5 * brightNorm) * wAurelia, at, PARAM_TAU);
      smoothTo(aureliaAir.gain, (2.0 + 5.5 * brightNorm) * wAurelia, at, PARAM_TAU);

      // 1: Corona
      smoothTo(coronaWetGain.gain, 0.68 * wCorona, at, SPECIES_XFADE_TAU);
      smoothTo(coronaDriveGain.gain, 1.0 + (1.6 + 0.6 * (1 - brightNorm)) * wCorona, at, PARAM_TAU);
      smoothTo(coronaWarmLow.gain, (3.0 + 5.5 * (1 - brightNorm)) * wCorona, at, PARAM_TAU);
      smoothTo(coronaSubRes.gain, (1.5 + 4.0 * (1 - brightNorm)) * wCorona, at, PARAM_TAU);
      smoothTo(coronaToneLP.frequency, 2200 + 3600 * brightNorm, at, PARAM_TAU);

      // 2: Specimen
      smoothTo(specimenWetGain.gain, 0.54 * wSpecimen, at, SPECIES_XFADE_TAU);
      smoothTo(specimenFrameHP.frequency, 140 + 160 * brightNorm, at, PARAM_TAU);
      smoothTo(specimenPresence.gain, (2.5 + 6.0 * brightNorm) * wSpecimen, at, PARAM_TAU);
      smoothTo(specimenGrainLP.frequency, 6800 + 4400 * brightNorm, at, PARAM_TAU);

      // 3: Alarm
      smoothTo(alarmWetGain.gain, 0.76 * wAlarm, at, SPECIES_XFADE_TAU);
      smoothTo(alarmDubThrowSend.gain, tailsDamped ? 0 : 0.72 * wAlarm, at, tailsDamped ? TAIL_DAMP_TAU : SPECIES_XFADE_TAU);
      const alarmHz = 420 * Math.pow(3600 / 420, brightNorm);
      smoothTo(alarmBandpass.frequency, alarmHz, at, PARAM_TAU);
      smoothTo(alarmBandpass.Q, 2.2 + 6.8 * wAlarm, at, PARAM_TAU);

      // 4: Chrysaora
      smoothTo(chrysaoraWetGain.gain, 0.66 * wChrysaora, at, SPECIES_XFADE_TAU);
      const panSpread = clamp(0.55 + 0.40 * clamp(eff.spread + 0.35 * wChrysaora, 0, 1), 0.55, 0.96);
      smoothTo(chorusPanL.pan, -panSpread, at, PARAM_TAU);
      smoothTo(chorusPanR.pan, panSpread, at, PARAM_TAU);
      smoothTo(chorusDepthL.gain, 0.0012 + 0.0042 * wChrysaora, at, PARAM_TAU);
      smoothTo(chorusDepthR.gain, 0.0016 + 0.0048 * wChrysaora, at, PARAM_TAU);
      smoothTo(chrysaoraPhaser.frequency, 1000 + 1800 * brightNorm, at, PARAM_TAU);
      smoothTo(chrysaoraSparkle.gain, (2.5 + 7.0 * brightNorm) * wChrysaora, at, PARAM_TAU);

      // 5: Phyllorhiza
      smoothTo(combWetGain.gain, 0.64 * wPhyllo, at, SPECIES_XFADE_TAU);
      const combMs = 0.0065 + 0.011 * (1 - brightNorm);
      smoothTo(combDelay.delayTime, combMs, at, PARAM_TAU);
      smoothTo(combLfoDepth.gain, 0.0008 + 0.0032 * wPhyllo, at, PARAM_TAU);
      const combFb = tailsDamped ? 0 : clampFeedback(wPhyllo > 0.001 ? 0.25 + 0.56 * wPhyllo : 0, MAX_COMB_FEEDBACK);
      smoothTo(combFbGain.gain, combFb, at, tailsDamped ? TAIL_DAMP_TAU : PARAM_TAU);

      // 4. Parallel Returns, Symmetric Stereo Spread & Freeze-Coupled Sends/Feedback
      smoothTo(reverbReturn.gain, tailsDamped ? 0 : 0.88, at, tailsDamped ? TAIL_DAMP_TAU : PARAM_TAU);
      smoothTo(dubReturn.gain, tailsDamped ? 0 : 0.82, at, tailsDamped ? TAIL_DAMP_TAU : PARAM_TAU);
      const wetWidth = clamp(0.15 + 0.70 * eff.spread, 0.15, 0.85);
      smoothTo(wetPanL.pan, -wetWidth, at, PARAM_TAU);
      smoothTo(wetPanR.pan, wetWidth, at, PARAM_TAU);
      const dubWidth = clamp(0.20 + 0.65 * eff.spread, 0.20, 0.85);
      smoothTo(dubPanL.pan, -dubWidth, at, PARAM_TAU);
      smoothTo(dubPanR.pan, dubWidth, at, PARAM_TAU);
      smoothTo(reverbToneLP.frequency, prof.reverbLpHz, at, SPECIES_XFADE_TAU);
      smoothTo(dubLP.frequency, prof.dubLpHz, at, SPECIES_XFADE_TAU);

      if (freezeReleaseAt !== null && now < freezeReleaseAt && ao.when === undefined) {
        // Keep active Freeze held until freezeReleaseAt while updating non-freeze controls,
        // and refresh the pending quantized drop-back target at freezeReleaseAt.
        cancelFreezeSchedule(freezeReleaseAt, false);
        applyFreezeCoupled(at, freezeAmt, false, eff, intensity, wAurelia, wCorona, wAlarm, wPhyllo, prof);
        const postFreeze = clamp(baselines.freeze + offsets.freeze, 0, 1);
        applyFreezeCoupled(
          freezeReleaseAt,
          postFreeze,
          postFreeze < freezeAmt - 1e-4,
          eff,
          intensity,
          wAurelia,
          wCorona,
          wAlarm,
          wPhyllo,
          prof
        );
      } else {
        applyFreezeCoupled(at, freezeAmt, releasingFreeze, eff, intensity, wAurelia, wCorona, wAlarm, wPhyllo, prof);
      }
    }

    function setSpecies(idxOrName, applyOpts) {
      if (typeof idxOrName === 'string') {
        const idx = SPECIES.findIndex(s => s.toLowerCase() === idxOrName.toLowerCase());
        if (idx >= 0) species = idx;
      } else if (Number.isFinite(idxOrName)) {
        species = clamp(idxOrName | 0, 0, SPECIES.length - 1);
      }
      applyAll(applyOpts);
      return species;
    }

    function setBaselines(patch, applyOpts) {
      const now = ctx.currentTime;
      syncFreezeClock(now);
      let explicitFreeze = false;
      if (patch && typeof patch === 'object') {
        if (Number.isFinite(patch.filter)) baselines.filter = clamp(patch.filter, -1, 1);
        if (Number.isFinite(patch.reverb)) baselines.reverb = clamp(patch.reverb, 0, 1);
        if (Number.isFinite(patch.species)) baselines.species = clamp(patch.species, 0, 1);
        if (Number.isFinite(patch.speciesTilt)) baselines.speciesTilt = clamp(patch.speciesTilt, -1, 1);
        if (Number.isFinite(patch.spread)) baselines.spread = clamp(patch.spread, 0, 1);
        if (Number.isFinite(patch.freeze)) {
          baselines.freeze = clamp(patch.freeze, 0, 1);
          explicitFreeze = true;
        }
      }
      if (explicitFreeze && freezeReleaseAt !== null && !(applyOpts && applyOpts.when > now)) {
        freezeReleaseAt = null;
        heldFreezeAmount = 0;
        cancelFreezeSchedule(now, true);
      }
      applyAll(applyOpts);
      return getState();
    }

    function setGestureOffsets(patch, applyOpts) {
      const now = ctx.currentTime;
      syncFreezeClock(now);
      if (patch && typeof patch === 'object') {
        if (Number.isFinite(patch.filter)) offsets.filter = clamp(patch.filter, -1, 1);
        if (Number.isFinite(patch.reverb)) offsets.reverb = clamp(patch.reverb, 0, 1);
        if (Number.isFinite(patch.species)) offsets.species = clamp(patch.species, 0, 1);
        if (Number.isFinite(patch.speciesTilt)) offsets.speciesTilt = clamp(patch.speciesTilt, -1, 1);
        if (Number.isFinite(patch.spread)) offsets.spread = clamp(patch.spread, 0, 1);
        if (Number.isFinite(patch.freeze)) offsets.freeze = clamp(patch.freeze, 0, 1);
      }
      if (freezeReleaseAt !== null && clamp(baselines.freeze + offsets.freeze, 0, 1) > 0.01) {
        // Re-engaging Freeze before scheduled quantized beat cancels the pending release
        freezeReleaseAt = null;
        heldFreezeAmount = 0;
        cancelFreezeSchedule(now, true);
      }
      applyAll(applyOpts);
      return getState();
    }

    function setFreeze(activeOrAmt, applyOpts) {
      const now = ctx.currentTime;
      syncFreezeClock(now);
      const prevFreeze = getEffective(now).freeze;
      const val = typeof activeOrAmt === 'boolean'
        ? (activeOrAmt ? 1 : 0)
        : clamp(Number(activeOrAmt) || 0, 0, 1);
      const when = applyOpts && applyOpts.when !== undefined ? Math.max(now, applyOpts.when) : null;

      baselines.freeze = val;
      const nextRaw = clamp(baselines.freeze + offsets.freeze, 0, 1);

      if (when !== null && when > now + 1e-4 && nextRaw < prevFreeze - 1e-4) {
        freezeReleaseAt = when;
        heldFreezeAmount = prevFreeze;
        cancelFreezeSchedule(when, false);
        applyAll({ when });
      } else {
        if (freezeReleaseAt !== null) {
          freezeReleaseAt = null;
          heldFreezeAmount = 0;
          cancelFreezeSchedule(now, true);
        }
        applyAll(applyOpts);
      }
      return getState();
    }

    function setTailsDamped(damped, applyOpts) {
      const next = !!damped;
      if (next === tailsDamped && !(applyOpts && applyOpts.force)) {
        return tailsDamped;
      }
      tailsDamped = next;
      if (tailsDamped && freezeReleaseAt !== null) {
        freezeReleaseAt = null;
        heldFreezeAmount = 0;
        cancelFreezeSchedule(ctx.currentTime, true);
      }
      applyAll(applyOpts);
      return tailsDamped;
    }

    function setBpm(nextBpm) {
      if (!Number.isFinite(nextBpm) || nextBpm <= 0) return bpm;
      const clampedBpm = clamp(nextBpm, 40, 240);
      const nextDelay = clamp((60 / clampedBpm) * 0.75, 0.08, 1.5);
      bpm = clampedBpm;
      if (Math.abs(nextDelay - dubDelaySec) < 0.001) return bpm;

      const t = ctx.currentTime;
      const prevTap = activeDubTap;
      const nextTap = 1 - prevTap;
      const nextDelayNode = nextTap === 0 ? dubDelayA : dubDelayB;
      const prevGain = prevTap === 0 ? dubTapGainA.gain : dubTapGainB.gain;
      const nextGain = nextTap === 0 ? dubTapGainA.gain : dubTapGainB.gain;

      // Update inactive tap delay time while silent, then linear crossfade taps cleanly
      if (typeof nextDelayNode.delayTime.setValueAtTime === 'function') {
        nextDelayNode.delayTime.setValueAtTime(nextDelay, t);
      } else {
        nextDelayNode.delayTime.value = nextDelay;
      }
      hold(prevGain, t);
      hold(nextGain, t);
      if (typeof prevGain.linearRampToValueAtTime === 'function') {
        prevGain.linearRampToValueAtTime(0, t + DUB_TAP_XFADE_SEC);
      } else {
        prevGain.value = 0;
      }
      if (typeof nextGain.linearRampToValueAtTime === 'function') {
        nextGain.linearRampToValueAtTime(1, t + DUB_TAP_XFADE_SEC);
      } else {
        nextGain.value = 1;
      }

      activeDubTap = nextTap;
      dubDelaySec = nextDelay;
      return bpm;
    }

    function getState(atTime) {
      const t = atTime !== undefined ? atTime : ctx.currentTime;
      const eff = getEffective(t);
      const hpHz = readParam(masterHP.frequency, t, HP_NEUTRAL_HZ);
      const lpHz = readParam(masterLP.frequency, t, LP_NEUTRAL_HZ);
      const bypassed = Math.abs(eff.filter) <= FILTER_DEADBAND;
      const mode = bypassed ? 'bypass' : (eff.filter > 0 ? 'highpass' : 'lowpass');

      const shimmer = readParam(aureliaShimmerSend.gain, t, 0);
      const saturation = readParam(coronaWetGain.gain, t, 0);
      const grain = readParam(specimenWetGain.gain, t, 0);
      const bandpass = readParam(alarmWetGain.gain, t, 0);
      const chorus = readParam(chrysaoraWetGain.gain, t, 0);
      const comb = readParam(combWetGain.gain, t, 0);
      const aureliaWet = readParam(aureliaWetGain.gain, t, 0);

      const activeWet = [
        Math.max(aureliaWet, shimmer),
        saturation,
        grain,
        bandpass,
        chorus,
        comb,
      ][species] || 0;

      const dubTotal = Math.max(
        readParam(dubSend.gain, t, 0),
        readParam(alarmDubThrowSend.gain, t, 0)
      );

      return {
        species,
        speciesName: SPECIES[species],
        bpm,
        dubDelaySec,
        tailsDamped,
        baselines: Object.assign({}, baselines),
        offsets: Object.assign({}, offsets),
        effective: eff,
        filter: {
          mode,
          bypassed,
          hpHz,
          lpHz,
          q: mode === 'highpass' ? readParam(masterHP.Q, t, Q_NEUTRAL) : readParam(masterLP.Q, t, Q_NEUTRAL),
        },
        freeze: {
          active: eff.freeze > 0.01,
          amount: eff.freeze,
          hpHz: readParam(freezeHP.frequency, t, HP_NEUTRAL_HZ),
        },
        feedback: {
          dub: readParam(dubFbGain.gain, t, 0),
          comb: readParam(combFbGain.gain, t, 0),
          maxCeiling: MAX_FEEDBACK,
        },
        wetLevels: {
          reverb: readParam(reverbSend.gain, t, 0),
          dub: dubTotal,
          species: activeWet,
          shimmer,
          saturation,
          grain,
          bandpass,
          chorus,
          comb,
        },
        stereoWidth: species === 4
          ? Math.abs(readParam(chorusPanR.pan, t, 0.55))
          : 0.5 * (Math.abs(readParam(wetPanL.pan, t, 0.15)) + Math.abs(readParam(wetPanR.pan, t, 0.15))),
      };
    }

    const nodes = {
      input,
      output,
      masterHP,
      masterLP,
      freezeHP,
      dryGain,
      wetStereoIn,
      wetDelayL,
      wetDelayR,
      wetPanL,
      wetPanR,
      reverbSend,
      reverbHP,
      mainConvolver,
      reverbToneLP,
      reverbReturn,
      dubSend,
      dubIn,
      dubDelayA,
      dubDelayB,
      dubTapGainA,
      dubTapGainB,
      dubHP,
      dubLP,
      dubSat,
      dubFbGain,
      dubPan: dubPanL,
      dubPanL,
      dubPanR,
      dubReturn,
      aureliaShelf,
      aureliaAir,
      aureliaExciter,
      aureliaWetGain,
      aureliaShimmerSend,
      shimmerConvolver,
      coronaWarmLow,
      coronaSubRes,
      coronaDriveGain,
      coronaSat,
      coronaToneLP,
      coronaWetGain,
      specimenFrameHP,
      specimenPresence,
      specimenGrainShaper,
      specimenGrainLP,
      specimenWetGain,
      alarmBandpass,
      alarmWetGain,
      alarmDubThrowSend,
      chorusDelayL,
      chorusDelayR,
      chorusPanL,
      chorusPanR,
      chrysaoraPhaser,
      chrysaoraSparkle,
      chrysaoraWetGain,
      combDelay,
      combDampLP,
      combFbGain,
      combWetGain,
    };

    return {
      input,
      output,
      nodes,
      setSpecies,
      setBaselines,
      setGestureOffsets,
      setFreeze,
      setTailsDamped,
      setBpm,
      getState,
      get species() { return species; },
      get speciesName() { return SPECIES[species]; },
      get bpm() { return bpm; },
      get tailsDamped() { return tailsDamped; },
    };
  }

  const api = {
    SPECIES,
    PROFILES,
    MAX_FEEDBACK,
    FILTER_DEADBAND,
    make,
  };

  if (typeof window !== 'undefined') window.SpeciesFX = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
