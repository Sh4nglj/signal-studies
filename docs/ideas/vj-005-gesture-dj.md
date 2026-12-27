# VJ-005 / Dual-Deck Gesture DJ — Concept & Architecture Seed

> **Status:** Superseded by the formal specification in [docs/specs/vj-005-gesture-dj.md](../specs/vj-005-gesture-dj.md) and [GitHub Issue #10](https://github.com/Sh4nglj/signal-studies/issues/10). Retained as historical concept context (explicitly out of scope for `vj-003-scyphozoa` per [ADR-0002](../adr/0002-implicit-fusion-over-control-knobs.md)).

## 1. Core Concept

A zero-install, browser-based audiovisual DJ console played with bare hands in front of a webcam. Rather than simulating traditional club decks, it strips away technical beatmatching friction so anyone can drop in two songs, blend them fluidly with intuitive hand gestures, watch two jellyfish organisms fuse in real time across the crossfade, and color both tracks with jellyfish **Species** sonic DNA.

## 2. Non-Professional / Simplified DJ Workflow

- **Two-track sequential loading:** Drop or load Track A, then drop or load Track B at any time to transition between songs continuously.
- **Zero manual beatmatching or pitch-riding:** Upon upload/decode, the browser automatically analyzes each track's tempo (BPM), onset energy, and beatgrid phase offline (`OfflineAudioContext` / onset autocorrelation).
- **Automatic sync & transition alignment:** When Track B enters or triggers a switch, playback rate / time-stretch and phase lock align Track B to Track A's beatgrid automatically (with quantized phrase/bar handoff so cuts and crossfades always land musically without manual nudging).
- **Safe musical guardrails:** Built-in low-end clash prevention (automatic bass swap during mid-crossfade) and peak limiting so casual gestures stay mix-ready.

## 3. Split Left/Right Hand-Gesture Grammar

Unlike `vj-003-scyphozoa`'s symmetric single-instrument grammar, VJ-005 assigns explicit deck roles to each hand (using handedness-aware tracking):

- **Deck selection by hand:**
  - **Left hand** controls Deck A (current / previous track).
  - **Right hand** controls Deck B (incoming / next track).
- **Vertical hand height (`y`):**
  - Maps continuously to per-deck **volume** and **low-frequency kill / EQ sweep** (e.g., lowering a hand attenuates bass/low-end first before pulling down level, or splitting height/palm tilt between channel gain and low-cut filter).
- **Wave / swipe gesture:**
  - A deliberate horizontal wave across the frame triggers an **automatic beat-aligned crossfade** from the active deck to the incoming deck (with hands-free transition curves).
- **Optional secondary nuance (keep minimal):**
  - Fist / hold for momentary dub wash or low-pass dive during transitions; two-hand spread for shared dub echo throw across the transition.

## 4. Dual-Jellyfish Visual Fusion

- Each deck is paired with a jellyfish **Species** (either assigned automatically from track spectral profile or selectable per deck).
- Instead of `vj-003`'s transient one-shot species switch, the active crossfade ratio (`mix ∈ [0, 1]`) continuously drives **live dual-species visual fusion**:
  - Two organisms' canal/muscle fields, tentacles, and dark-field tints blend in proportion to the audio mix (`uFA` / `uFB` / `uFront` / `s.mix`).
  - Each deck's onset/spectral bands modulate its corresponding organism's contractions, bioluminescence, and turbulence so the viewer can *see* the two songs merging and trading energy.

## 5. Shared Jellyfish Species Sonic DNA (Applied Across Both Tracks)

Retain the six jellyfish **Species** sonic identities (*Aurelia*, *Corona*, *Specimen*, *Alarm*, *Chrysaora*, *Phyllorhiza*) as a **live audio coloration / dub-FX layer** that can be applied simultaneously to both decks (or morphed across Deck A's and Deck B's species):

- **Aurelia:** Glassy high-harmonic shimmer & airy tape sheen.
- **Corona:** Sub-heavy resonant warmth & fleshy low-mid saturation.
- **Specimen:** Dry, clinical transient framing & tight micro-filtering.
- **Alarm:** Pitched resonant rim pings & heightened harmonic tension.
- **Chrysaora:** Wide stereo detuned resonance & electric crackle accents.
- **Phyllorhiza:** Metallic resonant comb/FM coloration & deeper room ambience.

Neutral controls keep both uploaded songs clean and transparent; engaging **Species** coloration or hand FX infuses both tracks cohesively without clashing with their musical keys.

## 6. Direct Reusable Foundations from VJ-003 / Scyphozoa

Completing the `vj-003-scyphozoa` overhaul leaves four production-tested, zero-build modules that VJ-005 can reuse or adapt directly:

1. **Handedness-aware 60 Hz hand tracking (`hands.js` + `hand/worker.js`):** Preserves Left/Right identity cleanly across crossings with consistent 2D+3D smoothing and race-free lifecycle handling.
2. **Conditioner architecture (`ride.js`):** Continuous deadbands, dt-independent smoothing, exit-velocity guards, and Node `node --test` verification patterns.
3. **High-FPS dual-field WebGL2 renderer (`body.js`, `fields.js`, `screen.js`):** Already supports dual-species field textures (`uFA`/`uFB`), radial/crossfade morphing, mipmapped print post-processing, `OffscreenCanvas` async baking, and `Positive` species tinting.
4. **External audio Dub-FX bus & Species sound profiles (`sound.js`):** Click-free automation, dual-tap crossfade delay, sub-unity dub feedback, and transparent-at-neutral external audio routing.

## 7. Next Step When Starting VJ-005

Start a fresh session with `/grill-with-docs` (and `/prototype` for offline BPM/beatgrid auto-sync + left/right hand-height EQ/volume ergonomics) before writing a spec for `vj-005-*`.
