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
  const NUM_BANDS = 6;
  const BAND_CUTOFFS_HZ = [160, 320, 680, 1450, 3200];
  const BPM_CHECK_THRESHOLD = 0.30;
  const DOWNBEAT_CHECK_THRESHOLD = 0.62;
  const DRIFT_WARN_MS = 28;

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
    const eMid = new Float32Array(numHops);
    const eHigh = new Float32Array(numHops);
    const eFull = new Float32Array(numHops);
    const bands = new Float32Array(numHops * NUM_BANDS);

    const baseBinSize = PYRAMID_LEVEL_SIZES[0];
    const baseBinCount = Math.max(1, Math.ceil(length / baseBinSize));
    const baseMin = new Float32Array(baseBinCount);
    const baseMax = new Float32Array(baseBinCount);
    const baseRms = new Float32Array(baseBinCount);

    const a0 = 1 - Math.exp((-2 * Math.PI * BAND_CUTOFFS_HZ[0]) / sr);
    const a1 = 1 - Math.exp((-2 * Math.PI * BAND_CUTOFFS_HZ[1]) / sr);
    const a2 = 1 - Math.exp((-2 * Math.PI * BAND_CUTOFFS_HZ[2]) / sr);
    const a3 = 1 - Math.exp((-2 * Math.PI * BAND_CUTOFFS_HZ[3]) / sr);
    const a4 = 1 - Math.exp((-2 * Math.PI * BAND_CUTOFFS_HZ[4]) / sr);
    let lp0 = 0;
    let lp1 = 0;
    let lp2 = 0;
    let lp3 = 0;
    let lp4 = 0;

    return {
      sr,
      length,
      duration: length / sr,
      audioBuffer,
      ch0,
      ch1,
      hopSize,
      envRate,
      hopSec,
      numHops,
      eLow,
      eMid,
      eHigh,
      eFull,
      bands,
      baseBinSize,
      baseBinCount,
      baseMin,
      baseMax,
      baseRms,
      processHopRange(startHop, endHop) {
        const hi = Math.min(numHops, endHop);
        for (let h = startHop; h < hi; h++) {
          const s0 = h * hopSize;
          const s1 = Math.min(length, s0 + hopSize);
          const count = s1 - s0;
          if (count <= 0) continue;

          let sumB0 = 0;
          let sumB1 = 0;
          let sumB2 = 0;
          let sumB3 = 0;
          let sumB4 = 0;
          let sumB5 = 0;
          let sumMid = 0;
          let sumFull = 0;
          if (ch1) {
            for (let i = s0; i < s1; i++) {
              const x = 0.5 * (ch0[i] + ch1[i]);
              lp0 += a0 * (x - lp0);
              lp1 += a1 * (x - lp1);
              lp2 += a2 * (x - lp2);
              lp3 += a3 * (x - lp3);
              lp4 += a4 * (x - lp4);
              const b0 = lp0;
              const b1 = lp1 - lp0;
              const b2 = lp2 - lp1;
              const b3 = lp3 - lp2;
              const b4 = lp4 - lp3;
              const b5 = x - lp4;
              const mid = b3 + b4;
              sumB0 += b0 * b0;
              sumB1 += b1 * b1;
              sumB2 += b2 * b2;
              sumB3 += b3 * b3;
              sumB4 += b4 * b4;
              sumB5 += b5 * b5;
              sumMid += mid * mid;
              sumFull += x * x;
            }
          } else {
            for (let i = s0; i < s1; i++) {
              const x = ch0[i];
              lp0 += a0 * (x - lp0);
              lp1 += a1 * (x - lp1);
              lp2 += a2 * (x - lp2);
              lp3 += a3 * (x - lp3);
              lp4 += a4 * (x - lp4);
              const b0 = lp0;
              const b1 = lp1 - lp0;
              const b2 = lp2 - lp1;
              const b3 = lp3 - lp2;
              const b4 = lp4 - lp3;
              const b5 = x - lp4;
              const mid = b3 + b4;
              sumB0 += b0 * b0;
              sumB1 += b1 * b1;
              sumB2 += b2 * b2;
              sumB3 += b3 * b3;
              sumB4 += b4 * b4;
              sumB5 += b5 * b5;
              sumMid += mid * mid;
              sumFull += x * x;
            }
          }

          const invCnt = 1 / count;
          const r0 = Math.sqrt(sumB0 * invCnt);
          const r1 = Math.sqrt(sumB1 * invCnt);
          const r2 = Math.sqrt(sumB2 * invCnt);
          const r3 = Math.sqrt(sumB3 * invCnt);
          const r4 = Math.sqrt(sumB4 * invCnt);
          const r5 = Math.sqrt(sumB5 * invCnt);
          const rmsMid = Math.sqrt(sumMid * invCnt);
          const rmsFull = Math.sqrt(sumFull * invCnt);

          eLow[h] = Math.log1p(25 * r0);
          eMid[h] = Math.log1p(25 * rmsMid);
          eHigh[h] = Math.log1p(25 * r5);
          eFull[h] = Math.log1p(25 * rmsFull);

          const off = h * NUM_BANDS;
          bands[off] = eLow[h];
          bands[off + 1] = Math.log1p(25 * r1);
          bands[off + 2] = Math.log1p(25 * r2);
          bands[off + 3] = Math.log1p(25 * r3);
          bands[off + 4] = Math.log1p(25 * r4);
          bands[off + 5] = eHigh[h];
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

  function normalizePositiveFlux(series) {
    const n = series.length;
    const out = new Float32Array(n);
    let maxV = 0;
    for (let i = 0; i < n; i++) {
      const d = i === 0 ? series[0] : Math.max(0, series[i] - series[i - 1]);
      out[i] = d;
      if (d > maxV) maxV = d;
    }
    if (maxV > 1e-6) {
      const inv = 1 / maxV;
      for (let i = 0; i < n; i++) out[i] *= inv;
    }
    return out;
  }

  function buildOnsetEnvelope(eLow, eFull, eMid, eHigh) {
    const n = eLow.length;
    const raw = new Float32Array(n);
    const lowFlux = new Float32Array(n);
    let maxLow = 0;
    for (let i = 0; i < n; i++) {
      const dLow = i === 0 ? eLow[0] : Math.max(0, eLow[i] - eLow[i - 1]);
      const dFull = i === 0 ? eFull[0] : Math.max(0, eFull[i] - eFull[i - 1]);
      lowFlux[i] = dLow;
      if (dLow > maxLow) maxLow = dLow;
      raw[i] = 0.65 * dLow + 0.35 * dFull;
    }
    if (maxLow > 1e-6) {
      const invL = 1 / maxLow;
      for (let i = 0; i < n; i++) lowFlux[i] *= invL;
    }

    const snareFlux = eMid ? normalizePositiveFlux(eMid) : new Float32Array(n);
    const highFlux = eHigh ? normalizePositiveFlux(eHigh) : new Float32Array(n);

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
      return { data: env, lowFlux, snareFlux, highFlux, maxVal: 0 };
    }

    const inv = 1 / maxVal;
    for (let i = 0; i < n; i++) env[i] *= inv;
    return { data: env, lowFlux, snareFlux, highFlux, maxVal };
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

  function sampleSeriesAt(arr, sec, hopSec) {
    const n = arr.length;
    const idx = sec / hopSec;
    const lo = Math.floor(idx);
    if (lo < 0 || lo >= n) return 0;
    const hi = Math.min(n - 1, lo + 1);
    const frac = idx - lo;
    return arr[lo] * (1 - frac) + arr[hi] * frac;
  }

  function localPeakAt(arr, sec, hopSec, radiusSec) {
    const n = arr.length;
    const c = Math.round(sec / hopSec);
    const r = Math.max(1, Math.round(radiusSec / hopSec));
    const lo = Math.max(0, c - r);
    const hi = Math.min(n - 1, c + r);
    let bestV = -1;
    let bestIdx = c;
    for (let i = lo; i <= hi; i++) {
      if (arr[i] > bestV) {
        bestV = arr[i];
        bestIdx = i;
      }
    }
    if (bestV <= 0) return { val: 0, time: sec };
    let refined = bestIdx;
    if (bestIdx > lo && bestIdx < hi) {
      const y0 = arr[bestIdx - 1];
      const y1 = arr[bestIdx];
      const y2 = arr[bestIdx + 1];
      const denom = y0 - 2 * y1 + y2;
      if (Math.abs(denom) > 1e-9) {
        refined = bestIdx + clamp(0.5 * (y0 - y2) / denom, -0.5, 0.5);
      }
    }
    return { val: bestV, time: refined * hopSec };
  }

  function refineBpmAndPhaseBySlope(env, hopSec, initialBpm, initialPhase, minBpm, maxBpm) {
    const n = env.length;
    const totalSec = n * hopSec;
    const initDur = 60 / initialBpm;
    const numBeats = Math.floor((totalSec - initialPhase) / initDur);
    if (numBeats < 8) {
      return { bpm: initialBpm, beatDuration: initDur, beatPhase: initialPhase, driftMs: 0, tempoDrift: false };
    }

    const searchRad = Math.min(0.085, initDur * 0.17);
    const obsK = [];
    const obsErr = [];
    const obsW = [];
    let trackShift = 0;
    let peakSum = 0;

    for (let k = 0; k < numBeats; k++) {
      const pred = initialPhase + k * initDur;
      const pk = localPeakAt(env, pred + trackShift, hopSec, searchRad);
      if (pk.val > 0.04) {
        const err = pk.time - pred;
        obsK.push(k);
        obsErr.push(err);
        obsW.push(pk.val);
        peakSum += pk.val;
        // Gently follow slow drift so beats minutes into a track stay inside the search window
        trackShift += 0.12 * (err - trackShift);
      }
    }

    if (obsK.length < 8) {
      return { bpm: initialBpm, beatDuration: initDur, beatPhase: initialPhase, driftMs: 0, tempoDrift: false };
    }

    const meanPeak = peakSum / obsK.length;
    const minW = Math.max(0.04, meanPeak * 0.25);

    function fitWeightedLine(useMask) {
      let sw = 0;
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let sxy = 0;
      let cnt = 0;
      for (let i = 0; i < obsK.length; i++) {
        if (obsW[i] < minW) continue;
        if (useMask && !useMask[i]) continue;
        const w = obsW[i];
        const x = obsK[i];
        const y = obsErr[i];
        sw += w;
        sx += w * x;
        sy += w * y;
        sxx += w * x * x;
        sxy += w * x * y;
        cnt++;
      }
      const denom = sw * sxx - sx * sx;
      if (cnt < 6 || sw <= 1e-9 || Math.abs(denom) <= 1e-9) return null;
      const slope = (sw * sxy - sx * sy) / denom;
      const intercept = (sy - slope * sx) / sw;
      return { slope, intercept, sw, cnt };
    }

    let fit = fitWeightedLine(null);
    if (!fit) {
      return { bpm: initialBpm, beatDuration: initDur, beatPhase: initialPhase, driftMs: 0, tempoDrift: false };
    }

    // One-pass IRLS outlier rejection (> 2.2 * MAD or > 35 ms) to ignore fills/syncopations
    const absRes = [];
    for (let i = 0; i < obsK.length; i++) {
      if (obsW[i] < minW) continue;
      absRes.push(Math.abs(obsErr[i] - (fit.intercept + fit.slope * obsK[i])));
    }
    absRes.sort((a, b) => a - b);
    const mad = absRes.length > 0 ? absRes[Math.floor(absRes.length * 0.5)] : 0.01;
    const cutoff = Math.max(0.025, mad * 2.5);
    const inliers = new Uint8Array(obsK.length);
    for (let i = 0; i < obsK.length; i++) {
      if (obsW[i] >= minW && Math.abs(obsErr[i] - (fit.intercept + fit.slope * obsK[i])) <= cutoff) {
        inliers[i] = 1;
      }
    }
    const robustFit = fitWeightedLine(inliers) || fit;

    let refinedDur = initDur;
    let refinedPhase = initialPhase;
    // Only accept bounded refinement (±1.5% BPM) so harmonic misfits cannot corrupt coarse BPM
    if (Math.abs(robustFit.slope) <= initDur * 0.015) {
      const candDur = initDur + robustFit.slope;
      const candBpm = 60 / candDur;
      if (candBpm >= minBpm && candBpm <= maxBpm) {
        refinedDur = candDur;
        refinedPhase = (((initialPhase + robustFit.intercept) % refinedDur) + refinedDur) % refinedDur;
      }
    }

    // Measure residual RMS timing drift against best-fit constant grid
    let resSqSum = 0;
    let wSum = 0;
    let activeBeats = 0;
    for (let i = 0; i < obsK.length; i++) {
      if (obsW[i] < minW) continue;
      const k = obsK[i];
      const expected = refinedPhase + k * refinedDur;
      const actual = initialPhase + k * initDur + obsErr[i];
      // Circular distance modulo beatDuration
      const rawDiff = actual - expected;
      const wrapped = (((rawDiff + refinedDur * 0.5) % refinedDur) + refinedDur) % refinedDur - refinedDur * 0.5;
      resSqSum += obsW[i] * wrapped * wrapped;
      wSum += obsW[i];
      activeBeats++;
    }
    const driftMs = wSum > 1e-9 ? Math.sqrt(resSqSum / wSum) * 1000 : 0;
    const bpm = Math.round(clamp(60 / refinedDur, minBpm, maxBpm) * 1000) / 1000;
    const finalDur = 60 / bpm;
    const tempoDrift = activeBeats >= 16 && driftMs > DRIFT_WARN_MS;

    return {
      bpm,
      beatDuration: finalDur,
      beatPhase: ((refinedPhase % finalDur) + finalDur) % finalDur,
      driftMs: Math.round(driftMs * 10) / 10,
      tempoDrift,
    };
  }

  function normalizeCueContrast(vals, minMeanFloor, minRelRange) {
    const floor = minMeanFloor !== undefined ? minMeanFloor : 0.05;
    const minRel = minRelRange !== undefined ? minRelRange : 0.04;
    let mean = 0;
    let maxV = -Infinity;
    let minV = Infinity;
    for (let m = 0; m < 4; m++) {
      mean += vals[m];
      if (vals[m] > maxV) maxV = vals[m];
      if (vals[m] < minV) minV = vals[m];
    }
    mean *= 0.25;
    const range = maxV - minV;
    const relRange = range / Math.max(Math.abs(mean), floor);
    if (range <= 1e-6 || relRange < minRel) {
      return { norm: [0, 0, 0, 0], strength: 0 };
    }
    const norm = [0, 0, 0, 0];
    for (let m = 0; m < 4; m++) {
      norm[m] = (vals[m] - mean) / range; // centered in [-1, 1]
    }
    return { norm, strength: clamp((relRange - minRel) * 2.2, 0, 1) };
  }

  function classifyGridStatus(info) {
    if (!info || !Number.isFinite(info.bpm) || info.bpm <= 0) return 'none';
    if (info.gridVerified || info.verified) return 'verified';
    const bpmConf = Number.isFinite(info.confidence) ? info.confidence : 0;
    const dbConf = Number.isFinite(info.downbeatConfidence) ? info.downbeatConfidence : 0;
    if (bpmConf < BPM_CHECK_THRESHOLD || info.tempoDrift) return 'check_bpm';
    if (dbConf < DOWNBEAT_CHECK_THRESHOLD) return 'check_bar';
    return 'ok';
  }

  function fftInPlace(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wLenR = Math.cos(ang);
      const wLenI = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let wR = 1;
        let wI = 0;
        for (let j = 0; j < half; j++) {
          const uR = re[i + j];
          const uI = im[i + j];
          const vR = re[i + j + half] * wR - im[i + j + half] * wI;
          const vI = re[i + j + half] * wI + im[i + j + half] * wR;
          re[i + j] = uR + vR;
          im[i + j] = uI + vI;
          re[i + j + half] = uR - vR;
          im[i + j + half] = uI - vI;
          const nextWR = wR * wLenR - wI * wLenI;
          wI = wR * wLenI + wI * wLenR;
          wR = nextWR;
        }
      }
    }
  }

  function computeBeatChroma(audioBuffer, beatPhase, beatDuration, numBeats) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function' || numBeats < 4) return null;
    const sr = audioBuffer.sampleRate || 48000;
    const len = audioBuffer.length || 0;
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
    const dec = Math.max(1, Math.round(sr / 6000)); // ~6 kHz effective rate -> Nyquist 3 kHz
    const effSr = sr / dec;
    const fftSize = 1024; // ~170 ms window, ~5.8 Hz bin spacing
    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);
    const win = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (fftSize - 1));
    }

    // Precompute bin -> pitch class [0..11] map for 65 Hz (C2) .. 1600 Hz
    const halfFft = fftSize >> 1;
    const binPc = new Int32Array(halfFft);
    binPc.fill(-1);
    for (let b = 1; b < halfFft; b++) {
      const f = (b * effSr) / fftSize;
      if (f < 65 || f > 1600) continue;
      const midi = Math.round(69 + 12 * Math.log2(f / 440));
      binPc[b] = ((midi % 12) + 12) % 12;
    }

    const chroma = new Float32Array(numBeats * 12);
    const energy = new Float32Array(numBeats);

    for (let k = 0; k < numBeats; k++) {
      // Sample post-transient sustain body starting at 28% into the beat
      const tStart = beatPhase + (k + 0.28) * beatDuration;
      const s0 = Math.floor(tStart * sr);
      if (s0 < 0 || s0 >= len) continue;
      for (let i = 0; i < fftSize; i++) {
        const idx = s0 + i * dec;
        let x = 0;
        if (idx < len) {
          x = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
        }
        re[i] = x * win[i];
        im[i] = 0;
      }
      fftInPlace(re, im);

      const dst = k * 12;
      let normSq = 0;
      for (let b = 1; b < halfFft; b++) {
        const pc = binPc[b];
        if (pc < 0) continue;
        const mag = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
        chroma[dst + pc] += mag;
      }
      for (let p = 0; p < 12; p++) {
        const v = Math.log1p(chroma[dst + p]);
        chroma[dst + p] = v;
        normSq += v * v;
      }
      const norm = Math.sqrt(normSq);
      energy[k] = norm;
      if (norm > 1e-5) {
        const inv = 1 / norm;
        for (let p = 0; p < 12; p++) chroma[dst + p] *= inv;
      }
    }
    return { chroma, energy };
  }

  function estimateBarDownbeat(features, beatDuration, beatPhase, bpmConfidence, tempoDrift) {
    const env = features.env;
    const lowFlux = features.lowFlux;
    const snareFlux = features.snareFlux;
    const highFlux = features.highFlux;
    const bands = features.bands;
    const hopSec = features.hopSec;
    const n = env.length;
    const totalSec = n * hopSec;
    const barDuration = beatDuration * 4;
    const numBeats = Math.max(0, Math.floor((totalSec - beatPhase) / beatDuration));

    if (numBeats < 4) {
      const uniform = [0.25, 0.25, 0.25, 0.25];
      return {
        downbeat: ((beatPhase % barDuration) + barDuration) % barDuration,
        barScores: uniform,
        downbeatConfidence: 0,
        firstActiveBarSec: beatPhase,
      };
    }

    const accentSum = [0, 0, 0, 0];
    const lowSum = [0, 0, 0, 0];
    const snareSum = [0, 0, 0, 0];
    const highSum = [0, 0, 0, 0];
    const harmSum = [0, 0, 0, 0];
    const harmW = [0, 0, 0, 0];
    const barCounts = [0, 0, 0, 0];

    // Precompute per-beat normalized spectral profile (6 bands) and total beat energy
    const beatSpec = bands ? new Float32Array(numBeats * NUM_BANDS) : null;
    const beatEnergy = new Float32Array(numBeats);

    for (let k = 0; k < numBeats; k++) {
      const t = beatPhase + k * beatDuration;
      const m = k % 4;
      const rad = Math.min(0.018, beatDuration * 0.05);
      const aV = localPeakAt(env, t, hopSec, rad).val;
      const lV = lowFlux ? localPeakAt(lowFlux, t, hopSec, rad).val : aV;
      const sV = snareFlux ? localPeakAt(snareFlux, t, hopSec, rad).val : 0;
      const hV = highFlux ? localPeakAt(highFlux, t, hopSec, rad).val : 0;

      accentSum[m] += aV;
      lowSum[m] += lV;
      snareSum[m] += sV;
      highSum[m] += hV;
      barCounts[m]++;

      if (beatSpec) {
        // Sample the post-transient sustain window [28%, 92%] of each beat so kick/snare attacks
        // don't mask sustained chord & bass-root changes across bar boundaries
        const susStart = t + beatDuration * 0.28;
        const susEnd = t + beatDuration * 0.92;
        const h0 = clamp(Math.floor(susStart / hopSec), 0, n - 1);
        const h1 = clamp(Math.ceil(susEnd / hopSec), h0 + 1, n);
        const cnt = Math.max(1, h1 - h0);
        let l1 = 0;
        const dst = k * NUM_BANDS;
        for (let b = 0; b < NUM_BANDS; b++) {
          let s = 0;
          for (let h = h0; h < h1; h++) s += bands[h * NUM_BANDS + b];
          const avg = s / cnt;
          beatSpec[dst + b] = avg;
          l1 += avg;
        }
        beatEnergy[k] = l1;
        if (l1 > 1e-5) {
          const invL1 = 1 / l1;
          for (let b = 0; b < NUM_BANDS; b++) beatSpec[dst + b] *= invL1;
        }
      } else {
        beatEnergy[k] = aV;
      }
    }

    // Beat-boundary & bar-boundary harmonic/chroma novelty (chord & bass-root transitions happen on Bar 1)
    const beatChroma = computeBeatChroma(features.audioBuffer, beatPhase, beatDuration, numBeats);
    if (beatChroma) {
      let meanCE = 0;
      for (let k = 0; k < numBeats; k++) meanCE += beatChroma.energy[k];
      meanCE /= Math.max(1, numBeats);

      for (let k = 1; k < numBeats; k++) {
        const w = clamp(Math.min(beatChroma.energy[k], beatChroma.energy[k - 1]) / (meanCE + 1e-6), 0, 2);
        if (w < 0.15) continue;
        // Cosine distance between consecutive beat 12-bin chroma vectors (0 = identical chord, 1 = orthogonal chord)
        let dot = 0;
        const p0 = (k - 1) * 12;
        const p1 = k * 12;
        for (let p = 0; p < 12; p++) dot += beatChroma.chroma[p0 + p] * beatChroma.chroma[p1 + p];
        const chromaDiff = Math.max(0, 1 - clamp(dot, 0, 1));
        const m = k % 4;
        harmSum[m] += chromaDiff * w;
        harmW[m] += w;
      }
    } else if (beatSpec) {
      let meanEnergy = 0;
      for (let k = 0; k < numBeats; k++) meanEnergy += beatEnergy[k];
      meanEnergy /= Math.max(1, numBeats);

      for (let k = 1; k < numBeats; k++) {
        const w = clamp(Math.min(beatEnergy[k], beatEnergy[k - 1]) / (meanEnergy + 1e-6), 0, 2);
        if (w < 0.15) continue;
        let diff = 0;
        const p0 = (k - 1) * NUM_BANDS;
        const p1 = k * NUM_BANDS;
        for (let b = 0; b < NUM_BANDS; b++) {
          const bw = (b >= 1 && b <= 4) ? 1.35 : 0.65;
          diff += bw * Math.abs(beatSpec[p1 + b] - beatSpec[p0 + b]);
        }
        const m = k % 4;
        harmSum[m] += diff * w;
        harmW[m] += w;
      }
    }

    const accentAvg = [0, 0, 0, 0];
    const lowAvg = [0, 0, 0, 0];
    const snareAvg = [0, 0, 0, 0];
    const highAvg = [0, 0, 0, 0];
    const harmAvg = [0, 0, 0, 0];
    let maxLowAvg = 0;
    let maxSnareAvg = 0;
    for (let m = 0; m < 4; m++) {
      const c = Math.max(1, barCounts[m]);
      accentAvg[m] = accentSum[m] / c;
      lowAvg[m] = lowSum[m] / c;
      snareAvg[m] = snareSum[m] / c;
      highAvg[m] = highSum[m] / c;
      harmAvg[m] = harmW[m] > 1e-6 ? harmSum[m] / harmW[m] : 0;
      if (lowAvg[m] > maxLowAvg) maxLowAvg = lowAvg[m];
      if (snareAvg[m] > maxSnareAvg) maxSnareAvg = snareAvg[m];
    }

    // Backbeat snare template: pure snare excess (mid flux above low kick flux) on beats 2 & 4 (m+1, m+3)
    // Pure crash excess: high-band (>3.2 kHz) energy beyond snare wire noise
    let maxHighAvg = 0;
    for (let m = 0; m < 4; m++) {
      if (highAvg[m] > maxHighAvg) maxHighAvg = highAvg[m];
    }
    const snarePure = [0, 0, 0, 0];
    const crashPure = [0, 0, 0, 0];
    for (let m = 0; m < 4; m++) {
      const lN = maxLowAvg > 1e-6 ? lowAvg[m] / maxLowAvg : 0;
      const sN = maxSnareAvg > 1e-6 ? snareAvg[m] / maxSnareAvg : 0;
      const hN = maxHighAvg > 1e-6 ? highAvg[m] / maxHighAvg : 0;
      snarePure[m] = Math.max(0, sN - 0.85 * lN);
      crashPure[m] = Math.max(0, hN - sN - 0.12);
    }
    // Strict symmetric 4/4 backbeat template: BOTH beat 2 (m+1) and beat 4 (m+3) must exceed downbeat snare flux
    const backbeatSupport = [0, 0, 0, 0];
    for (let m = 0; m < 4; m++) {
      const minBack = Math.min(snarePure[(m + 1) % 4], snarePure[(m + 3) % 4]);
      const maxDown = Math.max(snarePure[m], snarePure[(m + 2) % 4]);
      const minDown = Math.min(snarePure[m], snarePure[(m + 2) % 4]);
      const maxBack = Math.max(snarePure[(m + 1) % 4], snarePure[(m + 3) % 4]);
      if (minBack > maxDown) {
        backbeatSupport[m] = minBack - maxDown;
      } else if (minDown > maxBack) {
        backbeatSupport[m] = -(minDown - maxBack);
      } else {
        backbeatSupport[m] = 0;
      }
    }

    const cAccent = normalizeCueContrast(lowAvg, 0.10, 0.10);
    const cHarm = normalizeCueContrast(harmAvg, 0.04, 0.08);
    const cHigh = normalizeCueContrast(crashPure, 0.25, 0.10);
    // Backbeat support is already centered around 0; require clear symmetric backbeat (> 0.08)
    let bbMax = 0;
    for (let m = 0; m < 4; m++) {
      if (Math.abs(backbeatSupport[m]) > bbMax) bbMax = Math.abs(backbeatSupport[m]);
    }
    const bbStrength = bbMax > 0.08 ? clamp((bbMax - 0.08) * 3.0, 0, 1) : 0;
    const bbNorm = [0, 0, 0, 0];
    if (bbStrength > 0) {
      for (let m = 0; m < 4; m++) bbNorm[m] = backbeatSupport[m] / (bbMax * 2);
    }

    const wAccent = 0.36 * cAccent.strength;
    const wHarm = 0.44 * cHarm.strength;
    const wBackbeat = 0.28 * bbStrength;
    const wPrimary = wAccent + wHarm + wBackbeat;
    const wHigh = wPrimary > 0.05 ? 0.12 * cHigh.strength : 0;
    const wTotal = wPrimary + wHigh;
    const wDenom = Math.max(wTotal, 0.35);

    const combined = [0, 0, 0, 0];
    if (wTotal > 1e-6) {
      for (let m = 0; m < 4; m++) {
        combined[m] =
          (wAccent * cAccent.norm[m] +
           wHarm * cHarm.norm[m] +
           wBackbeat * bbNorm[m] +
           wHigh * cHigh.norm[m]) / wDenom;
      }
    }

    // Pick bestBarM (tie-break gently toward m = 0 when scores are virtually tied)
    let bestBarM = 0;
    let bestScore = combined[0];
    for (let m = 1; m < 4; m++) {
      if (combined[m] > bestScore + (bestBarM === 0 ? 0.03 : 1e-6)) {
        bestScore = combined[m];
        bestBarM = m;
      }
    }

    // Convert combined scores into normalized probabilities barScores[4]
    const barScores = [0, 0, 0, 0];
    const temp = 3.2 * clamp(wTotal, 0.2, 1.0);
    let expSum = 0;
    for (let m = 0; m < 4; m++) {
      const e = Math.exp((combined[m] - bestScore) * temp);
      barScores[m] = e;
      expSum += e;
    }
    for (let m = 0; m < 4; m++) {
      barScores[m] = Math.round((barScores[m] / expSum) * 1000) / 1000;
    }

    // Calibrated downbeat confidence from margin between top-1 and top-2 combined scores + cue strength
    const sorted = combined.slice().sort((a, b) => b - a);
    const margin = Math.max(0, sorted[0] - sorted[1]);
    const activeBars = numBeats / 4;
    const barFactor = clamp(activeBars / 3.5, 0.3, 1);
    const cueFactor = clamp(wTotal / 0.35, 0, 1);
    const bpmFactor = clamp((bpmConfidence || 0) / 0.45, 0.25, 1);
    let downbeatConfidence = clamp(margin * 2.15 * cueFactor * barFactor * bpmFactor, 0, 1);
    if (tempoDrift) downbeatConfidence = Math.min(downbeatConfidence, 0.45);
    downbeatConfidence = Math.round(downbeatConfidence * 1000) / 1000;

    const downbeat = ((beatPhase + bestBarM * beatDuration) % barDuration + barDuration) % barDuration;

    // Locate first active Bar-1 cue position (highest-energy or first >= 65% peak 4-bar section)
    let firstActiveBarSec = downbeat;
    const numBars = Math.floor((totalSec - downbeat) / barDuration);
    if (numBars >= 1) {
      const barE = new Float32Array(numBars);
      let maxBarE = 0;
      for (let br = 0; br < numBars; br++) {
        const k0 = bestBarM + br * 4;
        let s = 0;
        for (let j = 0; j < 4 && k0 + j < numBeats; j++) s += beatEnergy[k0 + j];
        barE[br] = s;
        if (s > maxBarE) maxBarE = s;
      }
      if (maxBarE > 1e-6) {
        let bestBar = 0;
        for (let br = 0; br < numBars; br++) {
          if (barE[br] >= maxBarE * 0.65) {
            bestBar = br;
            break;
          }
        }
        firstActiveBarSec = downbeat + bestBar * barDuration;
      }
    }

    return {
      downbeat,
      barScores,
      downbeatConfidence,
      firstActiveBarSec: Math.round(firstActiveBarSec * 10000) / 10000,
    };
  }

  function estimateTempoAndPhase(env, envRate, hopSec, opts, extraFeatures) {
    const o = opts || {};
    const minBpm = o.minBpm !== undefined ? o.minBpm : MIN_BPM;
    const maxBpm = o.maxBpm !== undefined ? o.maxBpm : MAX_BPM;
    const n = env.length;

    if (n < Math.ceil(envRate * 1.2)) {
      return {
        bpm: DEFAULT_BPM,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        firstActiveBarSec: 0,
      };
    }

    const win = selectActiveWindow(env, envRate);
    const wStart = win.start;
    const wLen = win.length;

    const minLag = Math.max(10, Math.floor((envRate * 60) / (maxBpm + 8)));
    const maxSearchLag = Math.min(Math.floor(wLen * 0.48), Math.ceil((envRate * 60) / (minBpm - 5)));
    const maxAcfLag = Math.min(Math.floor(wLen * 0.85), maxSearchLag * 4 + 4);

    if (maxSearchLag <= minLag) {
      return {
        bpm: DEFAULT_BPM,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        firstActiveBarSec: 0,
      };
    }

    // Zero-lag energy for normalization
    let zeroEnergy = 0;
    for (let i = 0; i < wLen; i++) {
      const v = env[wStart + i];
      zeroEnergy += v * v;
    }
    if (zeroEnergy < 1e-6) {
      return {
        bpm: DEFAULT_BPM,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        firstActiveBarSec: 0,
      };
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

    // Octave & 3:2 / 4:3 harmonic verification via epoch folding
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

    const coarseBeatDur = 60 / fineBpm;

    // Fine beat-phase search across active window first (immune to small coarse-BPM drift across 4+ min tracks)
    const phaseStep = Math.min(0.002, hopSec * 0.5);
    let bestPhase = 0;
    let bestPhaseScore = -1;
    const wStartSec = wStart * hopSec;
    const wEndSec = (wStart + wLen) * hopSec;

    for (let phi = 0; phi < coarseBeatDur; phi += phaseStep) {
      let sum = 0;
      let count = 0;
      const firstK = Math.ceil((wStartSec - phi) / coarseBeatDur);
      for (let t = phi + firstK * coarseBeatDur; t < wEndSec; t += coarseBeatDur) {
        sum += sampleSeriesAt(env, t, hopSec);
        count++;
      }
      const avg = count > 0 ? sum / count : 0;
      if (avg > bestPhaseScore) {
        bestPhaseScore = avg;
        bestPhase = phi;
      }
    }

    const initPhase = ((bestPhase % coarseBeatDur) + coarseBeatDur) % coarseBeatDur;

    // Full-track phase-slope regression to eliminate fractional BPM drift over long tracks
    const refined = refineBpmAndPhaseBySlope(env, hopSec, fineBpm, initPhase, minBpm, maxBpm);
    const bpm = refined.bpm;
    const beatDuration = refined.beatDuration;
    const beatPhase = refined.beatPhase;

    // Confidence derived from peak autocorrelation and folded peak contrast
    const peakAcf = sampleAcf((envRate * 60) / bpm);
    const confidence = clamp(0.55 * clamp(peakAcf * 1.4, 0, 1) + 0.45 * clamp((fineContrast - 1.5) / 6, 0, 1), 0, 1);

    const feat = Object.assign({ env, hopSec }, extraFeatures || {});
    const barEst = estimateBarDownbeat(feat, beatDuration, beatPhase, confidence, refined.tempoDrift);

    return {
      bpm,
      confidence: Math.round(confidence * 1000) / 1000,
      downbeatConfidence: barEst.downbeatConfidence,
      barScores: barEst.barScores,
      tempoDrift: refined.tempoDrift,
      driftMs: refined.driftMs,
      beatDuration,
      beatPhase,
      downbeat: barEst.downbeat,
      firstActiveBarSec: barEst.firstActiveBarSec,
    };
  }

  function computeAudioFingerprint(audioBuffer) {
    if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function') return '';
    const sr = Math.round(audioBuffer.sampleRate || 48000);
    const len = audioBuffer.length || 0;
    const durMs = Math.round((len / Math.max(1, sr)) * 1000);
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;

    // Dual 32-bit FNV-1a over 64 evenly spaced 256-sample buckets (quantized RMS + peak)
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    function mixByte(b) {
      h1 ^= b & 0xff;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= ((b * 31) ^ (h1 >>> 8)) & 0xff;
      h2 = Math.imul(h2, 0x01000193) >>> 0;
    }

    const buckets = 64;
    const win = 256;
    for (let k = 0; k < buckets; k++) {
      const start = len > win ? Math.floor((k * (len - win)) / (buckets - 1)) : 0;
      const end = Math.min(len, start + win);
      let sumSq = 0;
      let peak = 0;
      const cnt = Math.max(1, end - start);
      for (let i = start; i < end; i++) {
        const x = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
        const ax = Math.abs(x);
        if (ax > peak) peak = ax;
        sumSq += x * x;
      }
      const qRms = clamp(Math.round(Math.sqrt(sumSq / cnt) * 127), 0, 127);
      const qPeak = clamp(Math.round(peak * 127), 0, 127);
      mixByte(qRms);
      mixByte(qPeak);
    }

    const hex1 = h1.toString(16).padStart(8, '0');
    const hex2 = h2.toString(16).padStart(8, '0');
    return 'v1:' + durMs + ':' + sr + ':' + hex1 + hex2;
  }

  function finalizeAnalysis(acc, opts) {
    const peaks = buildPeakPyramid(acc);
    const fingerprint = acc.audioBuffer ? computeAudioFingerprint(acc.audioBuffer) : '';
    const onset = buildOnsetEnvelope(acc.eLow, acc.eFull, acc.eMid, acc.eHigh);
    if (onset.maxVal === 0) {
      const empty = {
        bpm: DEFAULT_BPM,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        firstActiveBarSec: 0,
        fingerprint,
        duration: acc.duration,
        sampleRate: acc.sr,
        onsetEnvelope: { data: onset.data, hopSec: acc.hopSec, sampleRate: acc.envRate },
        peaks,
      };
      empty.gridStatus = classifyGridStatus(empty);
      return empty;
    }

    const est = estimateTempoAndPhase(onset.data, acc.envRate, acc.hopSec, opts, {
      lowFlux: onset.lowFlux,
      snareFlux: onset.snareFlux,
      highFlux: onset.highFlux,
      bands: acc.bands,
      audioBuffer: acc.audioBuffer,
    });
    const out = {
      bpm: est.bpm,
      confidence: est.confidence,
      downbeatConfidence: est.downbeatConfidence,
      barScores: est.barScores,
      tempoDrift: est.tempoDrift,
      driftMs: est.driftMs,
      beatDuration: est.beatDuration || 60 / est.bpm,
      beatPhase: est.beatPhase,
      downbeat: est.downbeat,
      firstActiveBarSec: est.firstActiveBarSec,
      fingerprint,
      duration: acc.duration,
      sampleRate: acc.sr,
      onsetEnvelope: { data: onset.data, hopSec: acc.hopSec, sampleRate: acc.envRate },
      peaks,
    };
    out.gridStatus = classifyGridStatus(out);
    return out;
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

  function shiftDownbeatBeats(grid, deltaBeats) {
    if (!grid || !Number.isFinite(grid.bpm) || grid.bpm <= 0 || !Number.isFinite(deltaBeats)) {
      return grid ? { downbeat: grid.downbeat || 0, beatPhase: grid.beatPhase || 0 } : { downbeat: 0, beatPhase: 0 };
    }
    const beatDur = 60 / grid.bpm;
    const barDur = beatDur * 4;
    const baseDownbeat = Number.isFinite(grid.downbeat) ? grid.downbeat : 0;
    const nextDownbeat = (((baseDownbeat + deltaBeats * beatDur) % barDur) + barDur) % barDur;
    const nextBeatPhase = ((nextDownbeat % beatDur) + beatDur) % beatDur;
    return { downbeat: nextDownbeat, beatPhase: nextBeatPhase };
  }

  function setDownbeatAt(grid, trackPosSec) {
    if (!grid || !Number.isFinite(grid.bpm) || grid.bpm <= 0 || !Number.isFinite(trackPosSec)) {
      return grid ? { downbeat: grid.downbeat || 0, beatPhase: grid.beatPhase || 0, snappedSec: 0 } : { downbeat: 0, beatPhase: 0, snappedSec: 0 };
    }
    const beatDur = 60 / grid.bpm;
    const barDur = beatDur * 4;
    const basePhase = Number.isFinite(grid.beatPhase)
      ? grid.beatPhase
      : (Number.isFinite(grid.downbeat) ? ((grid.downbeat % beatDur) + beatDur) % beatDur : 0);
    const nearestK = Math.round((trackPosSec - basePhase) / beatDur);
    const snappedSec = basePhase + nearestK * beatDur;
    const downbeat = ((snappedSec % barDur) + barDur) % barDur;
    const beatPhase = ((downbeat % beatDur) + beatDur) % beatDur;
    return { downbeat, beatPhase, snappedSec, beatIndex: nearestK };
  }

  function fitConstantGridToActivations(beatProbs, downbeatProbs, fps, opts) {
    const o = opts || {};
    const rate = Number.isFinite(fps) && fps > 0 ? fps : 50;
    const hopSec = 1 / rate;
    const minBpm = o.minBpm !== undefined ? o.minBpm : MIN_BPM;
    const maxBpm = o.maxBpm !== undefined ? o.maxBpm : MAX_BPM;
    const n = beatProbs && beatProbs.length ? beatProbs.length : 0;

    if (n < Math.ceil(rate * 1.5)) {
      return {
        bpm: DEFAULT_BPM,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        gridStatus: 'check_bpm',
      };
    }

    // 1. Extract local beat activation peaks above threshold
    const minPeakGap = Math.max(2, Math.floor((rate * 60) / (maxBpm * 1.25)));
    const peakTimes = [];
    const peakVals = [];
    const thresh = o.beatThreshold !== undefined ? o.beatThreshold : 0.25;
    let lastIdx = -minPeakGap;
    for (let i = 1; i < n - 1; i++) {
      const v = beatProbs[i];
      if (v >= thresh && v >= beatProbs[i - 1] && v >= beatProbs[i + 1]) {
        if (i - lastIdx < minPeakGap) {
          if (peakVals.length > 0 && v > peakVals[peakVals.length - 1]) {
            const denom = beatProbs[i - 1] - 2 * v + beatProbs[i + 1];
            const frac = Math.abs(denom) > 1e-9 ? clamp(0.5 * (beatProbs[i - 1] - beatProbs[i + 1]) / denom, -0.5, 0.5) : 0;
            peakTimes[peakTimes.length - 1] = (i + frac) * hopSec;
            peakVals[peakVals.length - 1] = v;
            lastIdx = i;
          }
          continue;
        }
        const denom = beatProbs[i - 1] - 2 * v + beatProbs[i + 1];
        const frac = Math.abs(denom) > 1e-9 ? clamp(0.5 * (beatProbs[i - 1] - beatProbs[i + 1]) / denom, -0.5, 0.5) : 0;
        peakTimes.push((i + frac) * hopSec);
        peakVals.push(v);
        lastIdx = i;
      }
    }

    if (peakTimes.length < 4) {
      return {
        bpm: DEFAULT_BPM,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        gridStatus: 'check_bpm',
      };
    }

    // 2. Estimate median inter-beat interval (IBI) within valid BPM range
    const ibis = [];
    const minIbi = 60 / maxBpm;
    const maxIbi = 60 / minBpm;
    for (let i = 1; i < peakTimes.length; i++) {
      const dt = peakTimes[i] - peakTimes[i - 1];
      if (dt >= minIbi * 0.9 && dt <= maxIbi * 1.1) ibis.push(dt);
    }
    if (ibis.length === 0) {
      return {
        bpm: DEFAULT_BPM,
        confidence: 0,
        downbeatConfidence: 0,
        barScores: [0.25, 0.25, 0.25, 0.25],
        tempoDrift: false,
        driftMs: 0,
        beatDuration: 60 / DEFAULT_BPM,
        beatPhase: 0,
        downbeat: 0,
        gridStatus: 'check_bpm',
      };
    }
    ibis.sort((a, b) => a - b);
    const coarseDur = clamp(ibis[Math.floor(ibis.length * 0.5)], minIbi, maxIbi);
    const coarseBpm = 60 / coarseDur;

    // Circular mean phase around coarseDur
    let sinSum = 0;
    let cosSum = 0;
    for (let i = 0; i < peakTimes.length; i++) {
      const ang = (2 * Math.PI * (peakTimes[i] % coarseDur)) / coarseDur;
      sinSum += peakVals[i] * Math.sin(ang);
      cosSum += peakVals[i] * Math.cos(ang);
    }
    const angMean = Math.atan2(sinSum, cosSum);
    const initPhase = (((angMean / (2 * Math.PI)) * coarseDur) % coarseDur + coarseDur) % coarseDur;

    // Refine BPM & phase via full-track slope regression on neural beat activations
    const refined = refineBpmAndPhaseBySlope(beatProbs, hopSec, coarseBpm, initPhase, minBpm, maxBpm);
    const bpm = refined.bpm;
    const beatDuration = refined.beatDuration;
    const beatPhase = refined.beatPhase;
    const barDuration = beatDuration * 4;

    // Beat confidence from average activation at grid beats
    const totalSec = n * hopSec;
    const numBeats = Math.max(1, Math.floor((totalSec - beatPhase) / beatDuration));
    let beatHitSum = 0;
    const dbSums = [0, 0, 0, 0];
    const dbCounts = [0, 0, 0, 0];
    const rad = Math.min(0.035, beatDuration * 0.08);

    for (let k = 0; k < numBeats; k++) {
      const t = beatPhase + k * beatDuration;
      const bPk = localPeakAt(beatProbs, t, hopSec, rad).val;
      beatHitSum += bPk;
      if (downbeatProbs && downbeatProbs.length === n) {
        const dPk = localPeakAt(downbeatProbs, t, hopSec, rad).val;
        const m = k % 4;
        dbSums[m] += dPk;
        dbCounts[m]++;
      }
    }

    const confidence = Math.round(clamp((beatHitSum / numBeats) * 1.15, 0, 1) * 1000) / 1000;
    const dbAvgs = [0, 0, 0, 0];
    let dbSumAll = 0;
    let bestBarM = 0;
    for (let m = 0; m < 4; m++) {
      dbAvgs[m] = dbCounts[m] > 0 ? dbSums[m] / dbCounts[m] : 0;
      dbSumAll += dbAvgs[m];
      if (dbAvgs[m] > dbAvgs[bestBarM]) bestBarM = m;
    }

    const barScores = [0.25, 0.25, 0.25, 0.25];
    let downbeatConfidence = 0;
    if (dbSumAll > 1e-6) {
      for (let m = 0; m < 4; m++) {
        barScores[m] = Math.round((dbAvgs[m] / dbSumAll) * 1000) / 1000;
      }
      const sorted = dbAvgs.slice().sort((a, b) => b - a);
      const relMargin = (sorted[0] - sorted[1]) / (sorted[0] + 1e-6);
      const strength = clamp(sorted[0] * 1.6, 0, 1);
      downbeatConfidence = clamp(relMargin * strength * clamp(confidence / 0.5, 0.3, 1), 0, 1);
      if (refined.tempoDrift) downbeatConfidence = Math.min(downbeatConfidence, 0.45);
      downbeatConfidence = Math.round(downbeatConfidence * 1000) / 1000;
    }

    const downbeat = ((beatPhase + bestBarM * beatDuration) % barDuration + barDuration) % barDuration;
    const out = {
      bpm,
      confidence,
      downbeatConfidence,
      barScores,
      tempoDrift: refined.tempoDrift,
      driftMs: refined.driftMs,
      beatDuration,
      beatPhase,
      downbeat,
    };
    out.gridStatus = classifyGridStatus(out);
    return out;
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
    BPM_CHECK_THRESHOLD,
    DOWNBEAT_CHECK_THRESHOLD,
    DRIFT_WARN_MS,
    resolveSyncRate,
    analyzeBuffer,
    analyzeBufferAsync,
    tapTempoFromTimes,
    beatInfoAt,
    normalizePhasePreservingPos,
    quantizeSeekPosition,
    selectPyramidLevel,
    shiftDownbeatBeats,
    setDownbeatAt,
    computeAudioFingerprint,
    fitConstantGridToActivations,
    classifyGridStatus,
  };

  if (typeof window !== 'undefined') window.Beatgrid = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
