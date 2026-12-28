# VJ-005 / Beatgrid Reliability & Bar-1 Human Verification — Specification

> **Status:** Approved design · Implements Phase 1 on branch `feat/vj-005-beatgrid-reliability` · Extends [VJ-005 / Gesture DJ Specification](./vj-005-gesture-dj.md).

## Problem Statement

When importing real-world local audio tracks (MP3, WAV, OGG, FLAC) into `vj-005-gesture-dj`, the beat grid (BPM and single-beat phase) is generally accurate, yet **4-beat bar alignment (Bar 1 / downbeat phase)** and **long-track phase lock** frequently fail:

1. **Single-envelope Bar-1 ambiguity:** `beatgrid.js` currently scores bar candidates `m ∈ {0, 1, 2, 3}` using only a scalar onset envelope (`0.65 * lowFlux + 0.35 * fullFlux`) and defaults to `m = 0` unless another beat exceeds it by `> 6%`. On four-on-the-floor electronic music (equal kicks on 1–4 with claps/snares on 2 and 4), Beat 2 or Beat 4 often outscores Beat 1. On pop/hip-hop/breakbeat tracks or tracks with pickup intros/MP3 padding, scalar onset energy cannot separate harmonic/phrase downbeats from backbeat snares.
2. **Long-track BPM quantization drift:** Fine BPM scanning currently steps at `0.05 BPM` over a single 48-second window. Over a 4-minute track at 125 BPM, a `0.05 BPM` error drifts by ~96 ms (~0.2 beats), causing audible flamming during extended layers.
3. **Missing 4-beat manual correction & verification loop:** The current deck calibration bar only exposes `÷2`, `×2`, `Tap`, `-15 ms`, and `+15 ms`. Shifting a misidentified Bar 1 by one beat requires ~33 clicks, nudging does not re-align an already playing synced secondary deck, there is no confidence badge to warn the performer before layering in, there is no auditory click check, and manual corrections are lost when reloading the same file.

## Solution Overview

Introduce a **two-phase, GitHub Pages–compatible reliability architecture** that preserves ADR-0001 (zero-build static browser runtime + zero-dependency `node --test` harness):

- **Phase 1 (Zero-Dependency Multi-Feature DSP + Human Verification Loop — this branch):**
  1. Upgrade offline DSP analysis with 3-band rhythmic decomposition (Kick/Sub, Snare/Mid, Air/Crash), beat-synchronous spectral/harmonic novelty, full-track phase-slope BPM refinement (`±0.005 BPM` precision), tempo-drift detection, active-section cue detection, and calibrated `downbeatConfidence` + `barScores[4]`.
  2. Expose a pure neural-activation constant-grid fitter (`Beatgrid.fitConstantGridToActivations`) so Phase 2 worker outputs plug directly into the same tested grid model.
  3. Add deterministic audio-content fingerprinting (`Beatgrid.computeAudioFingerprint`) and `localStorage` persistence so every human-verified grid is remembered permanently across reloads and file renames.
  4. Extend `Decks` with `shiftBar`, `setDownbeatAt`, `resyncPhaseToMaster`, `setGridVerified`, playhead-anchored `setDeckBpm`, a lightweight local Web Audio click metronome (`setMetronome`), and optional `bar` quantize mode.
  5. Upgrade the HUD & Waveform with unmistakable Bar-1 styling, live 4-beat phase LEDs (`1 2 3 4`), confidence badges (`VERIFIED` / `GRID OK` / `CHECK BAR 1` / `CHECK BPM`), a collapsible per-deck **Grid Check** strip (`< 1b`, `1b >`, `Set 1`, `Drop`, `Tick`, `Re-sync`, `Lock ✓`), direct waveform beat-click Bar-1 assignment, and keyboard shortcuts (`[`, `]`, `\`).

- **Phase 2 (Browser Neural Beat & Downbeat Worker — follow-up phase):**
  - Run MIT-licensed `beat_this_small0.onnx` (INT8 quantized, ~3–4 MB) via `onnxruntime-web` inside a dedicated Web Worker (`beat/worker.js`) using `executionProviders: ['webgpu', 'wasm']` and `ort.env.wasm.numThreads = 1`.
  - Requires **no `SharedArrayBuffer` / COOP+COEP headers**, so it runs directly on **GitHub Pages** alongside lazy Cache API asset loading (or local vendoring) and falls back seamlessly to Phase 1 DSP when offline or in Node tests.

## Detailed Design — Phase 1

### 1. Beatgrid DSP & Helper Seam (`vj-005-gesture-dj/beatgrid.js`)

#### Multi-Band & Harmonic Feature Extraction
During feature accumulation (chunked asynchronously in `analyzeBufferAsync` and synchronously in `analyzeBuffer`):
- **Sub/Kick band (`eLow`, ~30–160 Hz):** first-order low-pass RMS energy (log-compressed) capturing bass drums.
- **Snare/Mid band (`eMid`, ~200–2500 Hz):** band-passed RMS energy (`lp2500 - lp200`) capturing snares, claps, and percussive attacks.
- **Air/Crash band (`eHigh`, >3500 Hz):** high-pass RMS energy (`x - lp3500`) capturing cymbals, crashes, and open hats.
- **Full-band energy (`eFull`)** for broad transient framing.
- **Coarse spectral/harmonic bands (6 log-spaced octave-like filterbank bands across ~55 Hz – 3500 Hz):** accumulated per beat interval to measure **beat-synchronous harmonic/timbral change** (`chromaNovelty`), which peaks strongly on chord changes and bass-root transitions at Bar 1.

#### Full-Track Phase-Slope BPM Refinement & Drift Detection
After coarse autocorrelation + epoch-folding BPM detection (`coarseBpm` / `fineBpm`) and initial `beatPhase`:
1. Walk every beat index `k` across the full track, locating the local onset peak within `±15%` of `beatDuration` around `beatPhase + k * beatDuration`.
2. Keep high-confidence peaks (above adaptive median threshold) and perform weighted linear regression on `(k, t_peak(k) - (beatPhase + k * beatDuration))` to solve for residual slope `ΔbeatDur` and intercept `Δphase`.
3. Update `bpm = 60 / (beatDuration + ΔbeatDur)` (rounded to 3 decimal places, e.g. `128.000`) and `beatPhase`, eliminating 4-minute quantization drift.
4. Compute weighted RMS timing residual `driftMs` across beats; flag `tempoDrift = true` when beats consistently wander away from a constant grid (`driftMs > 28 ms` across sufficient active beats).

#### Multi-Cue 4-Beat Bar-1 Disambiguation & Confidence
For each candidate bar phase `m ∈ {0, 1, 2, 3}`, combine normalized scores across active beats:
- **Beat-1 Accent Score (`onset(m)`):** local peak of low + full onset flux at `m`.
- **Harmonic/Timbral Novelty (`harmonicChange(m)`):** L1/cosine distance between the 6-band spectral profile of the beat *preceding* `m` vs the beat *starting at* `m` (plus 4-beat bar-to-bar contrast).
- **Backbeat Snare/Clap Template (`snareTemplate(m)`):** excess mid/snare flux on `m+1` and `m+3` relative to `m` and `m+2` (strong signature of 4/4 backbeat grooves where beats 2 & 4 carry snares/claps).
- **Crash / Structural Entry (`airChange(m)`):** excess high-band onset on `m` (crashes and phrase restarts).
- **First Active Bar Anchor (`firstActiveBarSec`):** highest-energy 4-bar region's Bar-1 timestamp, so the performer can jump past silent/ambient intros with one click (`Drop`).

Combine into `barScores[4]` (normalized probabilities summing to 1) and derive:
- `downbeatConfidence`: calibrated `[0, 1]` from margin `(top1 - top2) / (top1 + ε)` weighted by overall `confidence` (and penalized if `tempoDrift` is true or track has too few active bars).
- `gridStatus`:
  - `'check_bpm'` if `confidence < 0.30` or `tempoDrift`
  - `'check_bar'` if `confidence >= 0.30` and `downbeatConfidence < 0.62`
  - `'ok'` otherwise (or `'verified'` once user confirms/caches).

Preserve backward compatibility: when beat 1 is clearly accented (like synthetic click tracks and procedural demos), `bestBarM` selects beat 1 accurately with high confidence.

#### Pure Calibration, Neural Fitting & Fingerprint Helpers
Exported on `window.Beatgrid` and `module.exports`:
- `shiftDownbeatBeats(grid, deltaBeats)`: rotates `downbeat` by `deltaBeats * beatDuration` modulo `barDuration`, keeping `beatPhase` invariant.
- `setDownbeatAt(grid, trackPosSec)`: snaps `trackPosSec` to the nearest beat on the existing grid (`beatPhase + k * beatDuration`) and promotes that beat to Bar 1 (`downbeat = nearestBeat % barDuration`).
- `computeAudioFingerprint(audioBuffer)`: fast deterministic string hash (e.g. `v1:<durationMs>:<sampleRate>:<hex64>`) derived from 64 evenly sampled RMS/peak buckets across the track so identical audio matches regardless of filename.
- `fitConstantGridToActivations(beatProbs, downbeatProbs, fps, opts)`: fits a constant-BPM DJ grid `(bpm, beatPhase, downbeat, confidence, downbeatConfidence, barScores, tempoDrift)` from frame-level neural activation curves (50 fps for `Beat This!`), ready for Phase 2 and unit-tested in Phase 1.

### 2. Dual-Deck Sync, Calibration & Metronome Seam (`vj-005-gesture-dj/deck.js`)

- **New Deck State Fields (exposed in `snapshotDeck`)**:
  - `confidence`, `downbeatConfidence`, `barScores`, `tempoDrift`, `firstActiveBarSec`, `fingerprint`, `gridVerified`, `gridStatus` (`'verified' | 'ok' | 'check_bar' | 'check_bpm' | 'none'`), `metronome`.
- **New Public Methods on `Decks.make(ctx, opts)`**:
  - `shiftBar(deckId, deltaBeats, opts)`: shifts Bar 1 by `deltaBeats` (typically `-1` or `+1`), preserving `beatPhase`. If `opts.resync !== false` and this deck is currently playing as a synced Secondary deck, optionally aligns playback phase via `resyncPhaseToMaster`.
  - `setDownbeatAt(deckId, trackPosSec, opts)`: promotes the beat nearest to `trackPosSec` (defaulting to current deck playhead) to Bar 1.
  - `resyncPhaseToMaster(deckId)`: when both decks are playing and `deckId` is not Master, computes Master's exact fractional `beatInBar + beatPhase` at `ctx.currentTime` and crossfade-jumps (`JUMP_XFADE_SEC`) the deck to the nearest matching bar+beat phase near its current position.
  - `setGridVerified(deckId, verified)`: marks the deck grid as user-verified (updating `gridStatus` to `'verified'`) and returns a serializable calibration record `{ fingerprint, bpm, downbeat, beatPhase, verified }`.
  - `applyGridCalibration(deckId, record)`: applies a cached or manual calibration record cleanly after load/analysis.
  - `setQuantizeMode(mode)` / `getQuantizeMode()`: switches default quantization between `'beat'` and `'bar'` for `Layer In` / `Bass Swap`.
  - `setMetronome(deckId, enabled)`: toggles a lightweight click-track audition synthesizer for that deck (high woodblock ping `1400 Hz` on Bar 1, soft click `800 Hz` on Beats 2/3/4, routed straight to `masterGain` bypassing Species FX so timing is razor-sharp; auto-disables on stop/load or `Lock ✓`).
- **Playhead-Anchored BPM Calibration (`setDeckBpm`)**:
  - When updating BPM manually (`÷2`, `×2`, `Tap`), anchor the phase adjustment around the deck's current playhead (when playing or seeked > 0) so the grid line under the playhead stays pinned instead of jumping.

### 3. Waveform & Human Verification HUD (`waveform.js`, `index.html`, `main.js`)

- **Waveform Bar-1 Visual Clarity (`waveform.js`)**:
  - Render **Bar 1 lines** distinctly thicker/brighter with a solid top accent tick (`barTick` color) and bold bar number, contrasting sharply against subtle Beat 2/3/4 lines.
  - Add **Grid Check edit mode** per deck (`waveform.setGridEditDeck(deckId | null)`):
    - Highlights that deck's beat markers as interactive targets.
    - Clicking a beat marker (or anywhere in that deck's scrolling lane while in Grid Edit mode) promotes the nearest beat to **Bar 1** (`onSetDownbeat(deckId, trackSec)`) instead of seeking.
    - Clicking the overview strip still seeks normally so the performer can jump anywhere in the song while checking the grid.
- **Deck Card Confidence Badge & 4-Beat Phase LEDs (`index.html`, `main.js`)**:
  - Add a compact 4-dot phase indicator (`1 2 3 4`) per deck in the deck header (lighting up the active beat; beat `1` emphasized with solid fill/accent).
  - Add a clickable grid status pill per deck: `VERIFIED`, `GRID OK`, `CHECK BAR 1`, or `CHECK BPM`. Clicking toggles the deck's inline **Grid Check Strip**.
  - When a **newly imported local file** finishes analysis with `gridStatus === 'check_bar'` or `'check_bpm'`, automatically expand its **Grid Check Strip** (without interrupting playback on the other deck). Cached verified tracks restore automatically and stay collapsed with `VERIFIED`.
- **Inline Grid Check Strip (`index.html`, `main.js`)**:
  - Compact monochrome row matching VJ-005's scientific-plate aesthetic:
    - `< 1b` · `1b >` (Shift Bar 1 by `±1` beat)
    - `Set 1` (Set nearest beat at playhead as Bar 1)
    - `Drop` (Jump to `firstActiveBarSec`)
    - `Tick` (Toggle local Bar-1 / 2-3-4 click metronome)
    - `Re-sync` (Re-align Secondary phase to Master immediately)
    - `Lock ✓` (Mark verified, stop Tick, save to `localStorage` cache, collapse strip)
  - Existing `÷2 / ×2 / Tap / - / +` stay immediately accessible in the deck calibration group.
  - Add a compact `Q: Beat / Bar` toggle in the `mix-bar` so performers can choose bar-locked vs beat-locked `Layer In` / `Bass Swap`.
- **Keyboard Shortcuts**:
  - `[` / `]`: Shift Bar 1 `-1` / `+1` beat on the focused deck.
  - `\`: Set Bar 1 at current playhead on the focused deck.
- **Local Persistence (`main.js`)**:
  - `localStorage` key `vj005.gridCache.v1` storing up to 500 LRU entries keyed by `fingerprint` (`{ bpm, downbeat, beatPhase, verified, updatedAt }`).

## Detailed Design — Phase 2 (Planned Follow-Up)

- Directory `vj-005-gesture-dj/beat/`:
  - `beat/worker.js`: loads `onnxruntime-web` with `ort.env.wasm.numThreads = 1` and `executionProviders: ['webgpu', 'wasm']` (100% compatible with GitHub Pages without COOP/COEP headers).
  - Resamples decoded mono PCM to `22050 Hz`, computes 128-band 50 fps log-mel spectrogram, runs quantized `beat_this_small0.onnx` (MIT), and returns `{ beatProbs, downbeatProbs, fps }` to main thread.
  - Main thread passes activations to `Beatgrid.fitConstantGridToActivations()` and updates the deck grid seamlessly if the deck has not been manually verified.
  - Asset delivery: Cache API–backed lazy loader (zero repo bloat) with optional local vendor override; falls back to Phase 1 DSP on any failure or offline state.

## Testing & Verification Plan (Phase 1)

1. **`tests/beatgrid.test.js`:**
   - Four-on-the-floor with loud 2/4 snares & beat-1 harmonic change identifies Beat 1 correctly (where the old scalar scorer flipped to Beat 2/4).
   - Long track (60+ s) with fractional BPM (e.g. `123.45 BPM`) refines BPM within `±0.03 BPM` via phase-slope regression.
   - `downbeatConfidence` is high on clear 4/4 grooves and low on ambiguous uniform clicks (triggering `gridStatus: 'check_bar'`).
   - `shiftDownbeatBeats`, `setDownbeatAt`, `computeAudioFingerprint`, and `fitConstantGridToActivations` unit contracts.
2. **`tests/deck.test.js`:**
   - `shiftBar`, `setDownbeatAt`, `resyncPhaseToMaster`, `setGridVerified`, `applyGridCalibration`, `setQuantizeMode('bar')`, and `setMetronome` scheduling & cleanup.
3. **`tests/waveform.test.js` & `tests/exports.test.js`:**
   - Bar-1 visual style separation, Grid Edit mode beat-click callback (without seeking), and dual-export (`window.*` + CommonJS) contract coverage for all new exports.
4. **Live Browser Verification:**
   - Serve static `vj-005-gesture-dj` locally and verify zero console errors, 4-beat phase LEDs, Bar-1 visual prominence, Grid Check strip toggles, `< 1b` / `1b >` / `Set 1` / `Tick` / `Lock ✓`, `localStorage` reload persistence, and `Q: Beat / Bar` toggle.
