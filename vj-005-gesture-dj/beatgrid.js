/* beatgrid.js
   Offline BPM, onset-envelope, downbeat phase anchor, and multi-resolution
   waveform peak pyramid analyzer + vinyl-style tempo sync math for VJ-005 / Gesture DJ.
   Dual-exported as window.Beatgrid (zero-build browser) and module.exports (Node tests). */
(function () {
  'use strict';

  const MIN_BPM = 65;
  const MAX_BPM = 185;
  const DEFAULT_BPM = 120;
  const MAX_STRETCH = 0.20;
  const MIN_RATE = 1 - MAX_STRETCH; // 0.8
  const MAX_RATE = 1 + MAX_STRETCH; // 1.2
  const NATIVE_RETURN_SEC = 5.0;
  const PYRAMID_LEVEL_SIZES = [256, 1024, 4096];
  const OVERVIEW_BINS = 512;
  const TARGET_ENV_RATE = 200; // ~5 ms onset envelope resolution
  const MAX_ANALYSIS_SEC = 48;

  function clamp(x, a, b) {
    return Math.max(a, Math.min(b, x));
  }

  function resolveSyncRate(trackBpm, masterBpm, opts) {
    const o = opts || {};
    const minRate = o.minRate !== undefined ? o.minRate : MIN_RATE;
    const maxRate = o.maxRate !== undefined ? o.maxRate : MAX_RATE;

    if (!Number.isFinite(trackBpm) || trackBpm <= 0 || !Number.isFinite(masterBpm) || masterBpm <= 0) {
      return {
        rate: 1.0,
        rawRate: 1.0,
        octave: 1,
        foldedBpm: Number.isFinite(trackBpm) && trackBpm > 0 ? trackBpm : null,
        effectiveBpm: Number.isFinite(trackBpm) && trackBpm > 0 ? trackBpm : null,
        clamped: false,
        withinBand: true,
      };
    }

    const octaves = [0.5, 1, 2];
    let bestOctave = 1;
    let bestFolded = trackBpm;
    let bestDist = Infinity;

    for (let i = 0; i < octaves.length; i++) {
      const oct = octaves[i];
      const folded = trackBpm * oct;
      const dist = Math.abs(Math.log2(masterBpm / folded));
      if (dist < bestDist - 1e-9) {
        bestDist = dist;
        bestOctave = oct;
        bestFolded = folded;
      }
    }

    const rawRate = masterBpm / bestFolded;
    const withinBand = rawRate >= minRate - 1e-9 && rawRate <= maxRate + 1e-9;
    const rate = clamp(rawRate, minRate, maxRate);
    const clamped = Math.abs(rate - rawRate) > 1e-9;

    return {
      rate,
      rawRate,
      octave: bestOctave,
      foldedBpm: bestFolded,
      effectiveBpm: bestFolded * rate,
      clamped,
      withinBand,
    };
  }

  function createFeatureAccumulator(audioBuffer) {
    const sr = audioBuffer.sampleRate || 48000;
    const length = audioBuffer.length || 0;
    const numCh = Math.max(1, audioBuffer.numberOfChannels || 1);
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = numCh > 1 ? audioBuffer.getChannelData(1) : null;

    const hopSize = Math.max(64, Math.round(sr / TARGET_ENV_RATE));
    const envRate = sr / hopSize;
    const hopSec = hopSize / sr;
    const numHops = Math.ceil(length / hopSize);

    const eLow = new Float32Array(numHops);
    const eFull = new Float32Array(numHops);

    const baseBinSize = PYRAMID_LEVEL_SIZES[0];
    const baseBinCount = Math.max(1, Math.ceil(length / baseBinSize));
    const baseMin = new Float32Array(baseBinCount);
    const baseMax = new Float32Array(baseBinCount);
    const baseRms = new Float32Array(baseBinCount);

    const alphaLp = 1 - Math.exp((-2 * Math.PI * 180) / sr);
    let lpState = 0;

    return {
      sr,
      length,
      duration: length / sr,
      ch0,
      ch1,
      hopSize,
      envRate,
      hopSec,
      numHops,
      eLow,
      eFull,
      baseBinSize,
      baseBinCount,
      baseMin,
      baseMax,
      baseRms,
      alphaLp,
      processHopRange(startHop, endHop) {
        const hi = Math.min(numHops, endHop);
        for (let h = startHop; h < hi; h++) {
          const s0 = h * hopSize;
          const s1 = Math.min(length, s0 + hopSize);
          const count = s1 - s0;
          if (count <= 0) continue;

          let sumLow = 0;
          let sumFull = 0;
          if (ch1) {
            for (let i = s0; i < s1; i++) {
              const x = 0.5 * (ch0[i] + ch1[i]);
              lpState += alphaLp * (x - lpState);
              sumLow += lpState * lpState;
              sumFull += x * x;
            }
          } else {
            for (let i = s0; i < s1; i++) {
              const x = ch0[i];
              lpState += alphaLp * (x - lpState);
              sumLow += lpState * lpState;
              sumFull += x * x;
            }
          }

          const rmsLow = Math.sqrt(sumLow / count);
          const rmsFull = Math.sqrt(sumFull / count);
          eLow[h] = Math.log1p(25 * rmsLow);
          eFull[h] = Math.log1p(25 * rmsFull);
        }
      },
      processPeakRange(startBin, endBin) {
        const hi = Math.min(baseBinCount, endBin);
        for (let b = startBin; b < hi; b++) {
          const s0 = b * baseBinSize;
          const s1 = Math.min(length, s0 + baseBinSize);
          const count = s1 - s0;
          if (count <= 0) continue;

          let mn = Infinity;
          let mx = -Infinity;
          let sumSq = 0;
          if (ch1) {
            for (let i = s0; i < s1; i++) {
              const x = 0.5 * (ch0[i] + ch1[i]);
              if (x < mn) mn = x;
              if (x > mx) mx = x;
              sumSq += x * x;
            }
          } else {
            for (let i = s0; i < s1; i++) {
              const x = ch0[i];
              if (x < mn) mn = x;
              if (x > mx) mx = x;
              sumSq += x * x;
            }
          }
          baseMin[b] = mn;
          baseMax[b] = mx;
          baseRms[b] = Math.sqrt(sumSq / count);
        }
      },
    };
  }

  function buildPeakPyramid(acc) {
    const levels = [];
    let prev = {
      samplesPerBin: acc.baseBinSize,
      binDuration: acc.baseBinSize / acc.sr,
      count: acc.baseBinCount,
      min: acc.baseMin,
      max: acc.baseMax,
      rms: acc.baseRms,
    };
    levels.push(prev);

    for (let li = 1; li < PYRAMID_LEVEL_SIZES.length; li++) {
      const spb = PYRAMID_LEVEL_SIZES[li];
      const factor = Math.max(1, Math.round(spb / prev.samplesPerBin));
      const count = Math.max(1, Math.ceil(acc.length / spb));
      const min = new Float32Array(count);
      const max = new Float32Array(count);
      const rms = new Float32Array(count);

      for (let b = 0; b < count; b++) {
        const p0 = b * factor;
        const p1 = Math.min(prev.count, p0 + factor);
        let mn = Infinity;
        let mx = -Infinity;
        let sumSq = 0;
        let cnt = 0;
        for (let p = p0; p < p1; p++) {
          if (prev.min[p] < mn) mn = prev.min[p];
          if (prev.max[p] > mx) mx = prev.max[p];
          sumSq += prev.rms[p] * prev.rms[p];
          cnt++;
        }
        min[b] = cnt > 0 ? mn : 0;
        max[b] = cnt > 0 ? mx : 0;
        rms[b] = cnt > 0 ? Math.sqrt(sumSq / cnt) : 0;
      }

      prev = {
        samplesPerBin: spb,
        binDuration: spb / acc.sr,
        count,
        min,
        max,
        rms,
      };
      levels.push(prev);
    }

    // Build fixed-width normalized overview strip from finest level
    const overview = new Float32Array(OVERVIEW_BINS);
    const src = levels[0];
    let peakMax = 0;
    for (let i = 0; i < OVERVIEW_BINS; i++) {
      const b0 = Math.floor((i * src.count) / OVERVIEW_BINS);
      const b1 = Math.max(b0 + 1, Math.floor(((i + 1) * src.count) / OVERVIEW_BINS));
      let amp = 0;
      for (let b = b0; b < b1 && b < src.count; b++) {
        const a = Math.max(Math.abs(src.min[b]), Math.abs(src.max[b]));
        if (a > amp) amp = a;
      }
      overview[i] = amp;
      if (amp > peakMax) peakMax = amp;
    }
    if (peakMax > 1e-6) {
      const inv = 1 / peakMax;
      for (let i = 0; i < OVERVIEW_BINS; i++) overview[i] *= inv;
    }

    return {
      sampleRate: acc.sr,
      duration: acc.duration,
      length: acc.length,
      levels,
      overview,
    };
  }

  function selectPyramidLevel(peaks, samplesPerPixel) {
    if (!peaks || !Array.isArray(peaks.levels) || peaks.levels.length === 0) return null;
    const spp = Number.isFinite(samplesPerPixel) && samplesPerPixel > 0 ? samplesPerPixel : 1;
    let chosen = peaks.levels[0];
    for (let i = 1; i < peaks.levels.length; i++) {
      if (peaks.levels[i].samplesPerBin <= spp) {
        chosen = peaks.levels[i];
      } else {
        break;
      }
    }
    return chosen;
  }

  function buildOnsetEnvelope(eLow, eFull) {
    const n = eLow.length;
    const raw = new Float32Array(n);
    const lowFlux = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const dLow = i === 0 ? eLow[0] : Math.max(0, eLow[i] - eLow[i - 1]);
      const dFull = i === 0 ? eFull[0] : Math.max(0, eFull[i] - eFull[i - 1]);
      lowFlux[i] = dLow;
      raw[i] = 0.65 * dLow + 0.35 * dFull;
    }

    // Local mean subtraction (adaptive threshold) using prefix sums in O(n)
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + raw[i];

    const halfWin = 16; // ±80 ms at 200 Hz
    const env = new Float32Array(n);
    let maxVal = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - halfWin);
      const b = Math.min(n, i + halfWin + 1);
      const localMean = (prefix[b] - prefix[a]) / (b - a);
      const v = Math.max(0, raw[i] - localMean * 0.85);
      env[i] = v;
      if (v > maxVal) maxVal = v;
    }

    if (maxVal < 1e-4) {
      return { data: env, lowFlux, maxVal: 0 };
    }

    const inv = 1 / maxVal;
    for (let i = 0; i < n; i++) env[i] *= inv;
    return { data: env, lowFlux, maxVal };
  }

  function selectActiveWindow(env, envRate) {
    const maxFrames = Math.floor(MAX_ANALYSIS_SEC * envRate);
    if (env.length <= maxFrames) {
      return { start: 0, length: env.length };
    }
    const prefix = new Float64Array(env.length + 1);
    for (let i = 0; i < env.length; i++) prefix[i + 1] = prefix[i] + env[i];

    let bestStart = 0;
    let bestEnergy = -1;
    const step = Math.max(1, Math.floor(envRate)); // 1-second stride
    for (let s = 0; s + maxFrames <= env.length; s += step) {
      const energy = prefix[s + maxFrames] - prefix[s];
      if (energy > bestEnergy) {
        bestEnergy = energy;
        bestStart = s;
      }
    }
    return { start: bestStart, length: maxFrames };
  }

  function foldScore(env, start, len, periodFrames, numBins) {
    const bins = new Float64Array(numBins);
    const counts = new Int32Array(numBins);
    for (let i = 0; i < len; i++) {
      const phase = ((start + i) % periodFrames) / periodFrames;
      const b = Math.min(numBins - 1, Math.floor(phase * numBins));
      bins[b] += env[start + i];
      counts[b]++;
    }
    for (let b = 0; b < numBins; b++) {
      if (counts[b] > 0) bins[b] /= counts[b];
    }
    // 3-bin circular smoothing for sub-bin robustness
    let bestVal = 0;
    let bestBin = 0;
    let meanVal = 0;
    for (let b = 0; b < numBins; b++) {
      const prev = bins[(b + numBins - 1) % numBins];
      const next = bins[(b + 1) % numBins];
      const sm = 0.25 * prev + 0.5 * bins[b] + 0.25 * next;
      meanVal += sm;
      if (sm > bestVal) {
        bestVal = sm;
        bestBin = b;
      }
    }
    meanVal /= numBins;
    return { peak: bestVal, contrast: meanVal > 1e-9 ? bestVal / meanVal : 0, bestBin };
  }

  function estimateTempoAndPhase(env, envRate, hopSec, opts) {
    const o = opts || {};
    const minBpm = o.minBpm !== undefined ? o.minBpm : MIN_BPM;
    const maxBpm = o.maxBpm !== undefined ? o.maxBpm : MAX_BPM;
    const n = env.length;

    if (n < Math.ceil(envRate * 1.2)) {
      return { bpm: DEFAULT_BPM, confidence: 0, beatPhase: 0, downbeat: 0 };
    }

    const win = selectActiveWindow(env, envRate);
    const wStart = win.start;
    const wLen = win.length;

    const minLag = Math.max(10, Math.floor((envRate * 60) / (maxBpm + 8)));
    const maxSearchLag = Math.min(Math.floor(wLen * 0.48), Math.ceil((envRate * 60) / (minBpm - 5)));
    const maxAcfLag = Math.min(Math.floor(wLen * 0.85), maxSearchLag * 4 + 4);

    if (maxSearchLag <= minLag) {
      return { bpm: DEFAULT_BPM, confidence: 0, beatPhase: 0, downbeat: 0 };
    }

    // Zero-lag energy for normalization
    let zeroEnergy = 0;
    for (let i = 0; i < wLen; i++) {
      const v = env[wStart + i];
      zeroEnergy += v * v;
    }
    if (zeroEnergy < 1e-6) {
      return { bpm: DEFAULT_BPM, confidence: 0, beatPhase: 0, downbeat: 0 };
    }
    const zeroMean = zeroEnergy / wLen;

    const acf = new Float32Array(maxAcfLag + 1);
    for (let lag = minLag; lag <= maxAcfLag; lag++) {
      let sum = 0;
      const count = wLen - lag;
      for (let i = 0; i < count; i++) {
        sum += env[wStart + i] * env[wStart + i + lag];
      }
      acf[lag] = sum / (count * zeroMean);
    }

    function sampleAcf(fLag) {
      const lo = Math.floor(fLag);
      if (lo < minLag || lo + 1 > maxAcfLag) return 0;
      const frac = fLag - lo;
      return acf[lo] * (1 - frac) + acf[lo + 1] * frac;
    }

    // Comb-harmonic score over valid BPM lag range
    const minValidLag = Math.max(minLag, Math.ceil((envRate * 60) / maxBpm));
    const maxValidLag = Math.min(maxSearchLag, Math.floor((envRate * 60) / minBpm));

    let bestLag = minValidLag;
    let bestScore = -1;
    const scores = new Float32Array(maxValidLag + 1);

    for (let lag = minValidLag; lag <= maxValidLag; lag++) {
      const bpm = (envRate * 60) / lag;
      // Very gentle log-Gaussian prior centered at 122 BPM so true 85 / 170 BPM easily dominate
      const octDist = Math.log2(bpm / 122);
      const prior = 0.90 + 0.10 * Math.exp(-0.5 * (octDist / 0.55) * (octDist / 0.55));
      const comb =
        acf[lag] +
        0.55 * sampleAcf(lag * 2) +
        0.28 * sampleAcf(lag * 3) +
        0.22 * sampleAcf(lag * 4);
      const s = comb * prior;
      scores[lag] = s;
      if (s > bestScore) {
        bestScore = s;
        bestLag = lag;
      }
    }

    // Parabolic refinement around integer bestLag for coarse center BPM
    let refinedLag = bestLag;
    if (bestLag > minValidLag && bestLag < maxValidLag) {
      const y0 = scores[bestLag - 1];
      const y1 = scores[bestLag];
      const y2 = scores[bestLag + 1];
      const denom = y0 - 2 * y1 + y2;
      if (Math.abs(denom) > 1e-9) {
        refinedLag = bestLag + clamp(0.5 * (y0 - y2) / denom, -0.5, 0.5);
      }
    }

    let coarseBpm = clamp((envRate * 60) / refinedLag, minBpm, maxBpm);

    // Octave & 3:2 / 4:3 harmonic verification via epoch folding (immune to integer-lag
    // quantization across 44.1 / 48 kHz sample rates):
    // 1. If 2x BPM is in range and its folded peak is nearly as strong as 1x (>= 0.78),
    //    then every half-beat carries a full beat impulse -> true tempo is 2x BPM.
    // 2. If a 3/4 or 3/2 harmonic ratio yields a substantially stronger folded beat peak
    //    (>= 1.25x), reject the spurious dotted-note harmonic and snap to the fundamental.
    const numBins = 64;
    if (coarseBpm * 2 <= maxBpm) {
      const baseFold = foldScore(env, wStart, wLen, (envRate * 60) / coarseBpm, numBins);
      const dblFold = foldScore(env, wStart, wLen, (envRate * 60) / (coarseBpm * 2), numBins);
      if (baseFold.peak > 0 && dblFold.peak >= baseFold.peak * 0.78) {
        coarseBpm *= 2;
      }
    }
    {
      const baseFold = foldScore(env, wStart, wLen, (envRate * 60) / coarseBpm, numBins);
      let bestHarmonicBpm = coarseBpm;
      let bestHarmonicPeak = baseFold.peak * 1.25;
      for (const ratio of [0.75, 1.5]) {
        const cand = coarseBpm * ratio;
        if (cand < minBpm || cand > maxBpm) continue;
        const candFold = foldScore(env, wStart, wLen, (envRate * 60) / cand, numBins);
        if (candFold.peak > bestHarmonicPeak) {
          bestHarmonicPeak = candFold.peak;
          bestHarmonicBpm = cand;
        }
      }
      coarseBpm = bestHarmonicBpm;
    }

    // Fine fractional BPM scan via epoch folding (±2.5 BPM in 0.05 BPM steps)
    let fineBpm = coarseBpm;
    let finePeak = -1;
    let fineContrast = 0;

    const scanLo = Math.max(minBpm, coarseBpm - 2.5);
    const scanHi = Math.min(maxBpm, coarseBpm + 2.5);
    for (let cand = scanLo; cand <= scanHi + 1e-6; cand += 0.05) {
      const period = (envRate * 60) / cand;
      const res = foldScore(env, wStart, wLen, period, numBins);
      if (res.peak > finePeak) {
        finePeak = res.peak;
        fineContrast = res.contrast;
        fineBpm = cand;
      }
    }

    // Round BPM cleanly to 2 decimal places
    const bpm = Math.round(fineBpm * 100) / 100;
    const beatDuration = 60 / bpm;

    // Confidence derived from peak autocorrelation and folded peak contrast
    const peakAcf = sampleAcf((envRate * 60) / bpm);
    const confidence = clamp(0.55 * clamp(peakAcf * 1.4, 0, 1) + 0.45 * clamp((fineContrast - 1.5) / 6, 0, 1), 0, 1);

    // Fine beat-phase search across full onset envelope (2 ms step -> ~250 steps)
    const phaseStep = Math.min(0.002, hopSec * 0.5);
    let bestPhase = 0;
    let bestPhaseScore = -1;

    function sampleEnvAt(sec) {
      const idx = sec / hopSec;
      const lo = Math.floor(idx);
      if (lo < 0 || lo >= n) return 0;
      const hi = Math.min(n - 1, lo + 1);
      const frac = idx - lo;
      return env[lo] * (1 - frac) + env[hi] * frac;
    }

    const totalSec = n * hopSec;
    for (let phi = 0; phi < beatDuration; phi += phaseStep) {
      let sum = 0;
      let count = 0;
      for (let t = phi; t < totalSec; t += beatDuration) {
        // Peak-weighted sample around beat t (±hopSec/2)
        sum += sampleEnvAt(t);
        count++;
      }
      const avg = count > 0 ? sum / count : 0;
      if (avg > bestPhaseScore) {
        bestPhaseScore = avg;
        bestPhase = phi;
      }
    }

    const beatPhase = ((bestPhase % beatDuration) + beatDuration) % beatDuration;

    // Bar downbeat disambiguation (m in {0, 1, 2, 3}): prefer m = 0 unless another beat is clearly accented (>6%)
    const barDuration = beatDuration * 4;
    const barScores = [0, 0, 0, 0];
    const barCounts = [0, 0, 0, 0];
    let bIdx = 0;
    for (let t = beatPhase; t < totalSec; t += beatDuration, bIdx++) {
      const m = bIdx % 4;
      // Take local max within ±12 ms so slight jitter doesn't weaken bar accents
      const v = Math.max(
        sampleEnvAt(t - 0.005),
        sampleEnvAt(t),
        sampleEnvAt(t + 0.005)
      );
      barScores[m] += v;
      barCounts[m]++;
    }
    for (let m = 0; m < 4; m++) {
      if (barCounts[m] > 0) barScores[m] /= barCounts[m];
    }

    let bestBarM = 0;
    let bestBarScore = barScores[0];
    for (let m = 1; m < 4; m++) {
      if (barScores[m] > barScores[0] * 1.06 && barScores[m] > bestBarScore) {
        bestBarScore = barScores[m];
        bestBarM = m;
      }
    }

    const downbeat = ((beatPhase + bestBarM * beatDuration) % barDuration + barDuration) % barDuration;

    return {
      bpm,
      confidence,
      beatDuration,
      beatPhase,
      downbeat,
    };
  }

  function finalizeAnalysis(acc, opts) {
    const peaks = buildPeakPyramid(acc);
    const onset = buildOnsetEnvelope(acc.eLow, acc.eFull);
    if (onset.maxVal === 0) {
      return {
        bpm: DEFAULT_BPM,
        confidence: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        duration: acc.duration,
        sampleRate: acc.sr,
        onsetEnvelope: { data: onset.data, hopSec: acc.hopSec, sampleRate: acc.envRate },
        peaks,
      };
    }

    const est = estimateTempoAndPhase(onset.data, acc.envRate, acc.hopSec, opts);
    return {
      bpm: est.bpm,
      confidence: est.confidence,
      beatDuration: est.beatDuration || 60 / est.bpm,
      beatPhase: est.beatPhase,
      downbeat: est.downbeat,
      duration: acc.duration,
      sampleRate: acc.sr,
      onsetEnvelope: { data: onset.data, hopSec: acc.hopSec, sampleRate: acc.envRate },
      peaks,
    };
  }

  function analyzeBuffer(audioBuffer, opts) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function') {
      throw new TypeError('Beatgrid.analyzeBuffer requires an AudioBuffer');
    }
    const acc = createFeatureAccumulator(audioBuffer);
    acc.processHopRange(0, acc.numHops);
    acc.processPeakRange(0, acc.baseBinCount);
    return finalizeAnalysis(acc, opts);
  }

  function defaultYield() {
    return new Promise(resolve => setTimeout(resolve, 0));
  }

  async function analyzeBufferAsync(audioBuffer, opts) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function') {
      throw new TypeError('Beatgrid.analyzeBufferAsync requires an AudioBuffer');
    }
    const o = opts || {};
    const yieldFn = typeof o.yieldFn === 'function' ? o.yieldFn : defaultYield;
    const isCancelled = () =>
      (typeof o.isCancelled === 'function' && o.isCancelled()) ||
      (o.signal && o.signal.aborted);
    const onProgress = typeof o.onProgress === 'function' ? o.onProgress : null;

    const acc = createFeatureAccumulator(audioBuffer);
    const chunkHops = Math.max(128, o.chunkHops || 1200); // ~6 seconds of audio per chunk
    const chunkBins = Math.max(256, Math.round((chunkHops * acc.hopSize) / acc.baseBinSize));
    const totalWork = acc.numHops + acc.baseBinCount;

    let h = 0;
    while (h < acc.numHops) {
      if (isCancelled()) return null;
      const nextH = Math.min(acc.numHops, h + chunkHops);
      acc.processHopRange(h, nextH);
      h = nextH;
      if (onProgress && totalWork > 0) onProgress(Math.min(0.9, h / totalWork));
      await yieldFn();
    }

    let b = 0;
    while (b < acc.baseBinCount) {
      if (isCancelled()) return null;
      const nextB = Math.min(acc.baseBinCount, b + chunkBins);
      acc.processPeakRange(b, nextB);
      b = nextB;
      if (onProgress && totalWork > 0) onProgress(Math.min(0.95, (acc.numHops + b) / totalWork));
      await yieldFn();
    }

    if (isCancelled()) return null;
    const result = finalizeAnalysis(acc, opts);
    if (onProgress) onProgress(1);
    return result;
  }

  function tapTempoFromTimes(timestampsSec, opts) {
    if (!Array.isArray(timestampsSec) || timestampsSec.length < 2) return null;
    const o = opts || {};
    const maxGapSec = o.maxGapSec !== undefined ? o.maxGapSec : 2.5;
    const minBpm = o.minBpm !== undefined ? o.minBpm : 40;
    const maxBpm = o.maxBpm !== undefined ? o.maxBpm : 240;

    // Walk backward from the most recent tap to take only the contiguous cluster
    const intervals = [];
    for (let i = timestampsSec.length - 1; i > 0; i--) {
      const dt = timestampsSec[i] - timestampsSec[i - 1];
      if (!Number.isFinite(dt) || dt <= 0) continue;
      if (dt > maxGapSec) break;
      intervals.push(dt);
    }
    if (intervals.length === 0) return null;

    let sum = 0;
    for (let i = 0; i < intervals.length; i++) sum += intervals[i];
    const meanDt = sum / intervals.length;
    if (meanDt <= 0) return null;

    const rawBpm = 60 / meanDt;
    return Math.round(clamp(rawBpm, minBpm, maxBpm) * 100) / 100;
  }

  function beatInfoAt(grid, trackPosSec) {
    if (!grid || !Number.isFinite(grid.bpm) || grid.bpm <= 0) return null;
    const bpm = grid.bpm;
    const downbeat = Number.isFinite(grid.downbeat) ? grid.downbeat : 0;
    const pos = Number.isFinite(trackPosSec) ? trackPosSec : 0;
    const beatDuration = 60 / bpm;
    const barDuration = beatDuration * 4;
    const beatFloat = (pos - downbeat) / beatDuration;
    const beatIndex = Math.floor(beatFloat);
    const beatPhase = ((beatFloat % 1) + 1) % 1;
    const barIndex = Math.floor(beatIndex / 4);
    const beatInBar = ((beatIndex % 4) + 4) % 4;
    const nextBeatIdx = Math.floor(beatFloat + 1e-6) + 1;
    const nextBarIdx = Math.floor(beatFloat / 4 + 1e-6) + 1;

    return {
      bpm,
      downbeat,
      beatDuration,
      barDuration,
      position: pos,
      beatFloat,
      beatIndex,
      beatPhase,
      barIndex,
      beatInBar,
      nextBeatTrackTime: downbeat + nextBeatIdx * beatDuration,
      nextBarTrackTime: downbeat + nextBarIdx * barDuration,
    };
  }

  function normalizePhasePreservingPos(deckLike, rawPos, beatDur) {
    const duration = Number.isFinite(deckLike && deckLike.duration) ? deckLike.duration : 0;
    if (duration <= 0) return Number.isFinite(rawPos) ? rawPos : 0;
    const maxPos = Math.max(0, duration - 0.005);
    if (rawPos >= 0 && rawPos < maxPos) return rawPos;

    if (deckLike && deckLike.loop && beatDur > 0) {
      const beatsInTrack = duration / beatDur;
      if (Math.abs(beatsInTrack - Math.round(beatsInTrack)) < 0.005) {
        return ((rawPos % duration) + duration) % duration;
      }
    }

    if (beatDur > 0) {
      let pos = rawPos;
      if (pos < 0) {
        pos += Math.ceil(-pos / beatDur) * beatDur;
      }
      if (pos >= maxPos) {
        pos -= Math.ceil((pos - maxPos) / beatDur) * beatDur;
      }
      return clamp(pos, 0, maxPos);
    }

    return clamp(rawPos, 0, maxPos);
  }

  function quantizeSeekPosition(targetSec, deckLike, opts) {
    if (!deckLike || !Number.isFinite(targetSec)) return 0;
    const duration = Number.isFinite(deckLike.duration) && deckLike.duration > 0 ? deckLike.duration : 0;
    if (duration <= 0) return Math.max(0, targetSec);

    const o = opts || {};
    const quantize = o.quantize !== false;
    const maxPos = Math.max(0, duration - 0.005);
    const clampedTarget = clamp(targetSec, 0, maxPos);
    const bpm = Number.isFinite(deckLike.bpm) && deckLike.bpm > 0
      ? deckLike.bpm
      : (Number.isFinite(deckLike.nativeBpm) && deckLike.nativeBpm > 0 ? deckLike.nativeBpm : 0);
    const beatDur = bpm > 0 ? 60 / bpm : 0;

    if (!quantize || beatDur <= 0) return clampedTarget;

    const stepDur = o.barLock ? beatDur * 4 : beatDur;
    if (deckLike.playing) {
      const curPos = Number.isFinite(o.currentPosition)
        ? o.currentPosition
        : (Number.isFinite(deckLike.offset)
          ? deckLike.offset
          : (Number.isFinite(deckLike.position) ? deckLike.position : 0));
      const deltaSteps = Math.round((clampedTarget - curPos) / stepDur);
      return normalizePhasePreservingPos(deckLike, curPos + deltaSteps * stepDur, beatDur);
    }
    const downbeat = Number.isFinite(deckLike.downbeat) ? deckLike.downbeat : 0;
    const deltaSteps = Math.round((clampedTarget - downbeat) / stepDur);
    return normalizePhasePreservingPos(deckLike, downbeat + deltaSteps * stepDur, beatDur);
  }

  const api = {
    MIN_BPM,
    MAX_BPM,
    DEFAULT_BPM,
    MAX_STRETCH,
    MIN_RATE,
    MAX_RATE,
    NATIVE_RETURN_SEC,
    PYRAMID_LEVEL_SIZES,
    OVERVIEW_BINS,
    resolveSyncRate,
    analyzeBuffer,
    analyzeBufferAsync,
    tapTempoFromTimes,
    beatInfoAt,
    normalizePhasePreservingPos,
    quantizeSeekPosition,
    selectPyramidLevel,
  };

  if (typeof window !== 'undefined') window.Beatgrid = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
