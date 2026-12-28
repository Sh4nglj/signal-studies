/* demo.js
   Offline procedural electronic demo track synthesizer for VJ-005 / Gesture DJ.
   Generates two contrasting-tempo stereo AudioBuffers (122 BPM and 128 BPM) with
   cleanly separated sub/kick low-end and upper percussion/harmonic layers so
   beatmatching and Bass-Swap layering work out of the box with zero binary assets. */
(function () {
  'use strict';

  const TAU = Math.PI * 2;

  const TRACKS = [
    {
      id: 'demo-a',
      name: 'Deep Tide (122 BPM)',
      bpm: 122,
      bars: 16,
      seed: 101,
      style: 'dub',
    },
    {
      id: 'demo-b',
      name: 'Solar Drift (128 BPM)',
      bpm: 128,
      bars: 16,
      seed: 202,
      style: 'electro',
    },
  ];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function stampMono(l, r, start, grain, gainL, gainR) {
    const n = l.length;
    const len = grain.length;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx >= n) break;
      const s = grain[i];
      l[idx] += s * gainL;
      r[idx] += s * gainR;
    }
  }

  function makeKick(sr, baseHz, startHz, durSec) {
    const len = Math.floor(sr * durSec);
    const out = new Float32Array(len);
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const freq = baseHz + (startHz - baseHz) * Math.exp(-t * 36);
      phase += (TAU * freq) / sr;
      const amp = Math.exp(-t * 11.5) * (1 - Math.exp(-t * 500));
      const click = Math.exp(-t * 160) * Math.sin(TAU * 1400 * t) * 0.22;
      out[i] = Math.sin(phase) * amp + click;
    }
    return out;
  }

  function makeHat(sr, durSec, rand, bright) {
    const len = Math.floor(sr * durSec);
    const out = new Float32Array(len);
    let prev1 = 0;
    let prev2 = 0;
    const decay = bright ? 18 : 42;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      // 2nd-order difference high-pass for crisp metallic noise > 4 kHz
      const hp = n - 1.55 * prev1 + 0.62 * prev2;
      prev2 = prev1;
      prev1 = n;
      const metal = Math.sin(TAU * 6120 * t) * 0.16 + Math.sin(TAU * 8370 * t) * 0.12;
      const env = Math.exp(-t * decay) * (1 - Math.exp(-t * 1200));
      out[i] = (hp * 0.55 + metal) * env;
    }
    return out;
  }

  function makeClap(sr, rand) {
    const len = Math.floor(sr * 0.22);
    const out = new Float32Array(len);
    let lp = 0;
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      // Bandpass ~1.2-3.5 kHz
      lp += 0.34 * (n - lp);
      const bp = lp - 0.82 * prev;
      prev = lp;
      const burst =
        (t < 0.012 ? 1.0 : 0) +
        (t >= 0.014 && t < 0.025 ? 0.85 : 0) +
        (t >= 0.028 ? Math.exp(-(t - 0.028) * 19) * 0.9 : 0);
      out[i] = bp * burst * 1.4;
    }
    return out;
  }

  function makeSubNote(sr, freqHz, durSec, bright) {
    const len = Math.floor(sr * durSec);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const attack = Math.min(1, t / 0.012);
      const release = Math.exp(-t / (durSec * 0.55));
      const fund = Math.sin(TAU * freqHz * t);
      const harm2 = Math.sin(TAU * freqHz * 2 * t) * (bright ? 0.32 : 0.16);
      const harm3 = bright ? Math.sin(TAU * freqHz * 3 * t) * 0.12 * Math.exp(-t * 12) : 0;
      out[i] = (fund + harm2 + harm3) * attack * release;
    }
    return out;
  }

  function makeChordStab(sr, freqs, durSec) {
    const len = Math.floor(sr * durSec);
    const out = new Float32Array(len);
    const inv = 1 / freqs.length;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.min(1, t / 0.008) * Math.exp(-t * 5.2);
      let s = 0;
      for (let f = 0; f < freqs.length; f++) {
        const hz = freqs[f];
        s += Math.sin(TAU * hz * t) * 0.65 + Math.sin(TAU * hz * 2.003 * t) * 0.25 * Math.exp(-t * 8);
      }
      out[i] = s * inv * env;
    }
    return out;
  }

  function makeArpPluck(sr, freqHz, durSec) {
    const len = Math.floor(sr * durSec);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.min(1, t / 0.004) * Math.exp(-t * 11.5);
      const fm = Math.sin(TAU * freqHz * 2 * t) * 1.6 * Math.exp(-t * 18);
      out[i] = (Math.sin(TAU * freqHz * t + fm) * 0.72 + Math.sin(TAU * freqHz * 3 * t) * 0.18 * Math.exp(-t * 16)) * env;
    }
    return out;
  }

  function renderDubTrack(l, r, sr, bpm, bars, rand) {
    const beatSec = 60 / bpm;
    const stepSec = beatSec / 4;
    const totalSteps = bars * 16;

    const kick = makeKick(sr, 45, 155, 0.30);
    const hatClosed = makeHat(sr, 0.065, rand, false);
    const hatOpen = makeHat(sr, 0.17, rand, true);
    const clap = makeClap(sr, rand);

    // F minor sub notes (F1, F1, Ab1, G1)
    const subFreqs = [43.65, 43.65, 51.91, 49.0];
    const subGrains = subFreqs.map(f => makeSubNote(sr, f, stepSec * 2.2, false));

    // Dub minor 7th stabs (F4, Ab4, C5, Eb5) + transposed variation (G4, Bb4, D5, F5)
    const chordA = makeChordStab(sr, [349.23, 415.30, 523.25, 622.25], 0.36);
    const chordB = makeChordStab(sr, [392.00, 466.16, 587.33, 698.46], 0.36);
    const echoStepSamples = Math.round(stepSec * 3 * sr);

    for (let step = 0; step < totalSteps; step++) {
      const pos = Math.round(step * stepSec * sr);
      const bar = Math.floor(step / 16);
      const s = step % 16;

      // Four-on-the-floor kick
      if (s % 4 === 0) {
        stampMono(l, r, pos, kick, 0.56, 0.56);
      }

      // Rolling off-kick sub-bass
      if (s === 2 || s === 6 || s === 10 || s === 14 || (bar % 2 === 1 && s === 15)) {
        const sub = subGrains[bar % subGrains.length];
        const amp = s === 15 ? 0.24 : 0.34;
        stampMono(l, r, pos, sub, amp, amp);
      }

      // Crisp offbeat open hat & 16th closed hats (stereo panned)
      if (s % 4 === 2) {
        stampMono(l, r, pos, hatOpen, 0.26, 0.21);
      } else if (s % 2 === 1) {
        const pan = s % 4 === 1 ? 0.20 : 0.14;
        stampMono(l, r, pos, hatClosed, pan, 0.34 - pan);
      }

      // Sparse rim/clap on beat 2 & 4 every second bar
      if (s === 4 || s === 12) {
        stampMono(l, r, pos, clap, 0.16, 0.20);
      }

      // Dub chord stabs with stereo ping-pong echo taps
      if (s === 3 || (bar % 2 === 1 && s === 11)) {
        const stab = bar % 4 === 3 ? chordB : chordA;
        stampMono(l, r, pos, stab, 0.26, 0.18);
        stampMono(l, r, pos + echoStepSamples, stab, 0.11, 0.19);
        stampMono(l, r, pos + echoStepSamples * 2, stab, 0.12, 0.07);
      }
    }
  }

  function renderElectroTrack(l, r, sr, bpm, bars, rand) {
    const beatSec = 60 / bpm;
    const stepSec = beatSec / 4;
    const totalSteps = bars * 16;

    const kick = makeKick(sr, 50, 178, 0.24);
    const hatClosed = makeHat(sr, 0.055, rand, false);
    const hatOpen = makeHat(sr, 0.15, rand, true);
    const clap = makeClap(sr, rand);

    // A minor energetic bassline (A1, A2, G1, E1)
    const bassMap = [
      makeSubNote(sr, 55.0, stepSec * 1.7, true),
      makeSubNote(sr, 110.0, stepSec * 1.4, true),
      makeSubNote(sr, 49.0, stepSec * 1.7, true),
      makeSubNote(sr, 65.41, stepSec * 1.5, true),
    ];

    // Bright FM arpeggio plucks (A4, C5, E5, G5, B5, E5, C5, G4)
    const arpFreqs = [440.0, 523.25, 659.25, 783.99, 987.77, 659.25, 523.25, 392.0];
    const arpGrains = arpFreqs.map(f => makeArpPluck(sr, f, 0.18));

    for (let step = 0; step < totalSteps; step++) {
      const pos = Math.round(step * stepSec * sr);
      const bar = Math.floor(step / 16);
      const s = step % 16;

      // Driving 128 BPM kick
      if (s % 4 === 0) {
        stampMono(l, r, pos, kick, 0.54, 0.54);
      }

      // Syncopated octave bass
      if (s === 2 || s === 5 || s === 10 || s === 14) {
        const bIdx = s === 5 ? 1 : (bar % 4 === 3 ? 2 : (s === 14 ? 3 : 0));
        stampMono(l, r, pos, bassMap[bIdx], 0.30, 0.30);
      }

      // Snappy clap on 2 & 4
      if (s === 4 || s === 12) {
        stampMono(l, r, pos, clap, 0.26, 0.24);
      }

      // Energetic hi-hat groove
      if (s % 4 === 2) {
        stampMono(l, r, pos, hatOpen, 0.24, 0.28);
      } else {
        const accent = s % 2 === 0 ? 0.14 : 0.20;
        stampMono(l, r, pos, hatClosed, accent, 0.32 - accent);
      }

      // Stereo FM arpeggio melody line (strong > 650 Hz presence)
      if (s % 2 === 0 || s === 7 || s === 15) {
        const note = arpGrains[(step + bar) % arpGrains.length];
        const panR = ((step % 4) / 3) * 0.22 + 0.08;
        const panL = 0.36 - panR;
        stampMono(l, r, pos, note, panL, panR);
      }
    }
  }

  function softLimitStereo(l, r) {
    const ceil = 0.94;
    const invTanh = 1 / Math.tanh(1.15);
    for (let i = 0; i < l.length; i++) {
      l[i] = Math.tanh(l[i] * 1.15) * invTanh * ceil;
      r[i] = Math.tanh(r[i] * 1.15) * invTanh * ceil;
    }
  }

  function resolveSpec(specOrIndex) {
    if (typeof specOrIndex === 'number') {
      return TRACKS[specOrIndex] || TRACKS[0];
    }
    if (typeof specOrIndex === 'string') {
      const upper = specOrIndex.toUpperCase();
      if (upper === 'A' || specOrIndex === 'demo-a') return TRACKS[0];
      if (upper === 'B' || specOrIndex === 'demo-b') return TRACKS[1];
    }
    if (specOrIndex && typeof specOrIndex === 'object') {
      return Object.assign({}, TRACKS[0], specOrIndex);
    }
    return TRACKS[0];
  }

  function synthesizeTrack(ctx, specOrIndex, opts) {
    if (!ctx || typeof ctx.createBuffer !== 'function') {
      throw new TypeError('synthesizeTrack requires an AudioContext with createBuffer()');
    }
    const base = resolveSpec(specOrIndex);
    const o = opts || {};
    const bpm = o.bpm || base.bpm;
    const bars = o.bars || base.bars;
    const sr = o.sampleRate || ctx.sampleRate || 48000;
    const seed = o.seed !== undefined ? o.seed : base.seed;
    const beatDuration = 60 / bpm;
    const duration = bars * 4 * beatDuration;
    const length = Math.max(1, Math.round(duration * sr));

    const buffer = ctx.createBuffer(2, length, sr);
    const l = buffer.getChannelData(0);
    const r = buffer.getChannelData(1);
    const rand = mulberry32(seed);

    if (base.style === 'electro') {
      renderElectroTrack(l, r, sr, bpm, bars, rand);
    } else {
      renderDubTrack(l, r, sr, bpm, bars, rand);
    }

    softLimitStereo(l, r);

    return {
      id: base.id,
      name: base.name,
      bpm,
      bars,
      beatDuration,
      duration: length / sr,
      buffer,
    };
  }

  function synthesizePair(ctx, opts) {
    return {
      A: synthesizeTrack(ctx, 0, opts),
      B: synthesizeTrack(ctx, 1, opts),
    };
  }

  const api = {
    TRACKS,
    synthesizeTrack,
    synthesizePair,
  };

  if (typeof window !== 'undefined') window.Demo = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
