# VJ-005 / Gesture DJ — Product & Engineering Specification

> **Status:** Approved specification · Tracked in [GitHub Issue #10](https://github.com/Sh4nglj/signal-studies/issues/10) (`ready-for-agent`) · Supersedes [concept note](../ideas/vj-005-gesture-dj.md).

## Problem Statement

Casual and expressive browser performers want to drop two songs into a web app and perform live audiovisual DJ mixes—cutting low frequencies, swelling deep reverb, coloring tracks with jellyfish **Species** sonic character, and jumping smoothly forward or backward through tracks—using bare hands in front of a webcam without installing club software, learning manual pitch-riding or beatmatching, or navigating dense hardware-style control racks.

The existing `vj-003-scyphozoa` study is intentionally scoped as a single-instrument procedural synthesizer with implicit controls (per ADR-0002) and cannot load, beat-sync, visualize waveforms for, or transition between two full songs. Meanwhile, naive webcam DJ prototypes frequently fail in live play: free hand movement causes accidental track scrubbing while sweeping filters, hands leaving the camera frame either leave tracks stuck muffled or latch false fists, blending two full-range songs creates muddy low-end bass clashes, and lacking mouse/keyboard fallback makes desktop testing or camera-free play impossible.

## Solution

Build **VJ-005 / Gesture DJ** as a standalone, zero-build browser audiovisual DJ study that combines automatic offline tempo/beatgrid alignment, a three-stage **Bass-Swap** mixing workflow, an orthogonal split-hand gesture-to-FX grammar, a toggleable dual-layer waveform HUD, and a single global **Species**-bound jellyfish visual and sonic engine:

1. **Zero-friction beatmatching on load:** Load any two local audio tracks (or start immediately with two built-in procedurally synthesized demo tracks at contrasting tempos); offline analysis automatically extracts BPM and beatgrid phase, locks incoming tracks via low-latency vinyl-style rate sync (`playbackRate`) with octave (`0.5x`/`2x`) folding and `±20%` clamping, and smoothly returns single-deck playback to native tempo once the prior track exits.
2. **Three-stage Bass-Swap layering:** Any time Track A is playing, the performer can bring in Track B quantized to the beat with its low-end cut (`~260 Hz` high-pass) so rhythms layer cleanly; triggering a switch swaps full-range low-end to Track B on the beat while keeping Track A playing through a high-frequency filter (`~650 Hz`) for musical continuity until faded out or replaced by the next track in an endless A↔B cycle.
3. **Orthogonal bare-hand FX & Beat Jump performance:** Leveraging 60 Hz handedness-aware tracking, the **Right Hand** controls Master bipolar filtering (center bypass, raise to cut lows, lower to sweep low-pass) and pinch-locked horizontal **Beat Jump** seeking (preventing accidental scrubs), while the **Left Hand** controls Master Reverb/Dub wet send, palm/back **Species** FX coloration, and single-fist Freeze/Wash build-ups. Two hands together scale macro **Species** spread (`apart`) and advance mixing stages via a quantized **Double-Fist Pop** with natural pre-swap build-up.
4. **Unified global Species audiovisual identity over dual waveforms:** One active jellyfish **Species** (`Aurelia`, `Corona`, `Specimen`, `Alarm`, `Chrysaora`, or `Phyllorhiza`) governs both the full-bleed WebGL2 jellyfish visual and the Master-bus audio coloration chain, reacting live to mixed low/mid/high audio energy and pulsing on switches. A semi-transparent, hideable bottom HUD overlays stacked beat-aligned scrolling waveforms plus thin full-track overview bars, paired with complete mouse, touch, and keyboard control parity.

## User Stories

### Startup, Audio Loading & Out-of-the-Box Demo

1. As a first-time visitor, I want two contrasting-tempo demo tracks to be synthesized and ready immediately on startup, so that I can test auto-beatmatching, **Bass-Swap** layering, and gesture FX without hunting for local audio files.
2. As a performer, I want to drag and drop local audio files (MP3, WAV, OGG, FLAC) onto either Deck A or Deck B at any time, so that I can mix my own music library directly in the browser.
3. As a performer, I want file-picker load buttons on both decks alongside drag-and-drop, so that loading tracks works reliably on laptops and tablets alike.
4. As a performer, I want loading and analyzing a new track into the idle or outgoing deck to run asynchronously without stuttering or glitching the currently playing audio, so that live sets stay uninterrupted.
5. As a performer, I want to run the entire application directly from a static server or GitHub Pages with zero build step and zero installation, so that it stays lightweight and instantly accessible.

### Automatic Offline Tempo Analysis & Beatgrid Synchronization

6. As a non-professional DJ, I want every loaded track to be automatically analyzed offline for BPM and beatgrid downbeat phase upon decode, so that I never have to manually beatmatch.
7. As a performer, I want the currently playing primary deck to act as the Master BPM reference, so that incoming tracks automatically stretch and phase-lock to the active groove.
8. As a performer, I want tracks at half-time or double-time tempos (for example, 85 BPM against 170 BPM) to automatically fold by `0.5x` or `2x` before sync clamping, so that compatible songs lock naturally instead of playing comically fast or slow.
9. As a performer, I want automatic tempo stretch to be clamped within a musical ceiling (`±20%`), so that extreme BPM mismatches never degrade into unmusical pitch distortion.
10. As a performer, I want Master BPM to remain strictly locked while two tracks are layered together, so that concurrent playback never drifts out of phase or audibly warps against itself.
11. As a performer, I want the surviving primary deck to smoothly glide back toward its native BPM over 4–6 seconds once the outgoing deck has exited and only one deck is playing, so that my set naturally regains tempo headroom for future tracks.
12. As a performer mixing atypical or drumless tracks, I want minimal UI calibration controls (`÷2`, `×2`, manual tap tempo, and subtle beat-phase nudge), so that I can quickly correct rare offline analysis misdetections.

### Three-Stage Bass-Swap Mixing & Continuous Deck Handoff

13. As a performer, I want Deck A to start playing full-range while Deck B waits silently queued, so that my mix begins cleanly with one clear foundation.
14. As a performer, I want to bring Track B into the mix at any moment quantized to the next beat or bar boundary with its low-end automatically cut (~260 Hz high-pass), so that its percussion and upper harmonies layer cleanly over Track A without muddying the kick and bass.
15. As a performer, I want triggering a mix switch (**Bass Swap**) to hand full-range low-end cleanly to Track B on the next beat or bar boundary while keeping Track A playing through a high-pass filter (~650 Hz), so that Track A's hi-hats and air continue riding smoothly over the new drop.
16. As a performer, I want the outgoing deck's high-frequency layer to keep playing as long as I like until I explicitly fade it out, drop a new track into its slot, or let it finish naturally at track end, so that I control how long the two tracks intertwine.
17. As a performer, I want triggering **Clear Old** to smoothly fade out the outgoing high-frequency deck over 2–4 bars, so that transitions exit gracefully without abrupt cuts.
18. As a performer, I want dropping a third song into the outgoing deck slot to smoothly fade out the old high-frequency track, load the new track as queued, and flip primary/secondary deck roles automatically, so that I can perform continuous A↔B↔C sets indefinitely.
19. As a performer, I want a single sequential mix-stage advance action (`Layer In → Bass Swap → Clear Old`) available via both UI button/hotkey and a hands-free gesture, so that I always know what the next transition step will do.
20. As a performer, I want independent per-deck mute/stop controls in the HUD alongside sequential progression, so that I can immediately isolate or silence either track if needed.

### Orthogonal Left/Right Bare-Hand Gesture Performance

21. As a bare-hand performer, I want the **Conditioner** to cleanly distinguish my left hand from my right hand even across hand crossings, so that each hand keeps its dedicated musical role reliably.
22. As a bare-hand performer, I want raising my **Right Hand** above neutral to apply a smooth Master high-pass filter (low-end cut) and lowering it below neutral to apply a smooth Master low-pass filter, with a clean neutral deadband in the middle, so that I can sculpt transitions intuitively while preserving the underlying per-deck **Bass-Swap** state.
23. As a bare-hand performer, I want pinching my **Right Hand** thumb and index finger and dragging horizontally to preview and commit a quantized **Beat Jump** (`±4`, `±8`, `±16`, or `±32` beats) on the currently focused deck, so that I can jump through intros or reach drops effortlessly without losing beat sync.
24. As a bare-hand performer, I want normal unpinched horizontal movement of my **Right Hand** to never trigger track seeking, so that expressive hand motion during filter sweeps never causes accidental jumps.
25. As a bare-hand performer, I want raising my **Left Hand** to smoothly increase Master Reverb and Dub Echo wet send and lowering it to return dry, so that I can pull the entire mix into deep atmospheric space on command.
26. As a bare-hand performer, I want turning my **Left Hand** between palm and back-of-hand to continuously modulate the active **Species** signature Master FX character, so that wrist rotation shapes sonic texture organically.
27. As a bare-hand performer, I want closing only my **Left Hand** into a fist to engage a momentary Freeze/Wash build-up (attenuating low-end while suspending wet reverb/echo tails) and opening it to slam back in on the next quantized beat, so that I can perform tight tension-and-release drops.
28. As a bare-hand performer, I want spreading both open hands apart to amplify macro **Species** FX intensity and stereo width while expanding the jellyfish visual, so that two-hand gestures deliver climax-level audiovisual payoff.
29. As a bare-hand performer, I want closing both fists together (~0.3 s) to enter a subtle pre-switch build-up wash and opening both fists together (**Double-Fist Pop**) to commit the next mix stage (`Layer In`, `Bass Swap`, or `Clear Old`) cleanly on the beat, so that a full track handoff feels physically continuous and intentional.
30. As a bare-hand performer, I want using only my left hand or only my right hand in frame to work seamlessly on its respective controls, so that I do not have to keep both arms raised at all times.
31. As a bare-hand performer, I want removing my hands from the camera frame to smoothly glide hand-driven filter, wet send, and **Species** FX modulation back to neutral over ~0.6 seconds while letting wet tails decay naturally, so that resting my hands or loading a song never leaves the mix stuck muffled or clipped.
32. As a bare-hand performer, I want 3D-assisted fist validation and exit-velocity guards in the **Conditioner**, so that curling fingers during a pinch or moving a hand out of view never triggers a false ghost-fist Freeze or accidental stage switch.

### Single Global Species Visual & Master FX Coupling

33. As an audiovisual performer, I want one globally selected jellyfish **Species** (`Aurelia`, `Corona`, `Specimen`, `Alarm`, `Chrysaora`, or `Phyllorhiza`) to govern both the displayed jellyfish morphology and the Master-bus sonic coloration chain simultaneously, so that what I see always matches what I hear.
34. As a performer, I want each of the six **Species** to provide a distinct, musical Master audio coloration profile—clean/transparent at neutral gesture and vividly expressive under hand modulation—protected by Master peak limiting so mixes stay club-safe.
35. As a performer, I want to switch **Species** using UI selectors or number keys `1–6` without crowding the bare-hand gesture vocabulary, so that **Species** selection never collides with mixing gestures.
36. As a performer, I want to keep independent keyboard shortcuts for the visual **Reading** modes (`Film`, `Rays`, `Rings`, `Spiral`, `Matrix`, `Trace`, `Metal`, `Polar`), so that I can vary visual texture without altering the audio sound.
37. As a performer, I want the single jellyfish organism to react live to the mixed Master audio's low, mid, and high frequency energy (kick contraction, tentacle motion, bioluminescence), so that the organism feels organically driven by both blended songs.
38. As a performer, I want switching **Species** or firing a **Bass Swap** to trigger a smooth dual-field visual morph and subtle energy pulse in the jellyfish, so that structural musical moments register unmistakably on screen.
39. As a performer, I want a compact corner camera hand-tracking monitor matching the monochrome scientific-plate aesthetic, so that I can verify hand detection, handedness, and pinch/fist state at a glance without cluttering the jellyfish.

### Dual-Layer Waveform HUD & Non-Camera Control Parity

40. As a performer, I want the jellyfish visual to occupy the full viewport with a semi-transparent dual-waveform HUD anchored cleanly at the bottom, so that visual immersion remains primary.
41. As a performer, I want a single hotkey and toggle button to hide or reveal the bottom HUD, so that I can enter a pure full-screen projection/stage view whenever desired.
42. As a performer, I want the primary waveform HUD to display Track A and Track B stacked vertically as beat-aligned scrolling waveforms anchored on a fixed center playhead with visible beat and bar markers, so that I can visually verify beatgrid alignment and phase lock in real time.
43. As a performer, I want the scrolling waveforms to visually indicate each deck's active EQ/filter state (full-range vs low-cut layer vs queued) and highlight which deck currently holds **Beat Jump** focus, so that deck roles are immediately legible during fast transitions.
44. As a performer, I want pinching and dragging to show a live target beat-jump preview marker on the focused waveform before I release, so that I know the exact phrase or drop I am jumping into.
45. As a performer, I want each deck to include a thin full-track overview strip showing overall song structure, playhead progress, and jump preview, so that I retain macro orientation while watching the zoomed beatgrid view.
46. As a camera-free user or desktop tester, I want direct click and drag seeking on both the scrolling waveform and overview strip, one-click deck focus switching, clickable mix-stage controls, and baseline sliders for Master filter, Reverb/Dub, and **Species** FX depth, so that the entire DJ workflow is playable with mouse/touch and keyboard alone.
47. As a performer, I want UI FX sliders to act as latched baseline values that bare-hand gestures smoothly modulate on top of, so that I can optionally hold a persistent sonic tint even after lowering my hands.

### Runtime Reliability & Resilience

48. As a performer, I want all audio gain, filter frequency, and wet-send transitions to use click-free automation ramping and sub-unity feedback ceilings, so that aggressive gestures never produce pops, clicks, or runaway feedback.
49. As a performer, I want WebGL context loss to recover gracefully without leaving a permanently blank canvas, so that long sessions remain resilient.
50. As a developer maintaining the study, I want deterministic zero-dependency `node --test` coverage across the audio engine, **Conditioner**, waveform viewport math, and dual-export contracts, so that regressions in beat sync, gesture ergonomics, or transition logic are caught immediately.

## Implementation Decisions

- **Standalone Zero-Build Study Architecture (ADR-0001 & ADR-0002 Aligned):**
  - Implemented as an independent browser study separate from `vj-003-scyphozoa`, keeping `vj-003-scyphozoa` untouched per ADR-0002.
  - Preserves the zero-build static runtime (plain browser JS/GLSL runnable via static HTTP server or GitHub Pages with no bundler and no runtime npm dependencies) paired with a zero-dependency `node --test` harness per ADR-0001.
  - Every pure or testable module uses the established dual-export pattern (browser `window.*` global plus guarded CommonJS `module.exports`).
  - Reuses the proven WebGL2 jellyfish rendering modules (**Species** field baking, dual-field morphing, print post-processing, liquid metal **Reading**) and the 60 Hz handedness-aware MediaPipe hand-tracking architecture from `vj-003-scyphozoa`.

- **Procedural Demo Synthesizer & Local Audio Ingestion:**
  - Provides a lightweight offline procedural demo generator that synthesizes two contrasting electronic tracks into in-memory `AudioBuffer` instances at startup—using distinct native BPMs (such as 122 BPM and 128 BPM) and clearly separated sub/kick low-end versus upper percussion/harmonic layers so auto-beatmatching and **Bass-Swap** high-end layering are immediately audible out of the box with zero committed binary audio files.
  - Supports local audio drag-and-drop and file picker loading onto either deck using Web Audio decoding, running offline analysis asynchronously so the active deck never drops frames or glitches audio.

- **Offline Beatgrid Analyzer & Vinyl-Style Sync Engine:**
  - Computes track BPM, onset envelope, downbeat anchor, and waveform peak pyramid offline upon track decode.
  - Synchronizes playback speed using native `AudioBufferSourceNode.playbackRate` (pitch-coupled vinyl DJ behavior for zero latency and clean transients).
  - Resolves tempo alignment relative to the active Master deck: automatically checks `0.5x` and `2x` octave equivalents to select the closest musical ratio, then clamps effective rate adjustment within `±20%`.
  - Locks Master BPM rigidly whenever two decks play concurrently. Once the outgoing deck finishes fading out or stops (returning to single-deck playback), smoothly glides the active deck's `playbackRate` back toward `1.0` (native BPM) over 4–6 seconds when within the sync band.
  - Exposes deck-level calibration hooks (`halfTempo`, `doubleTempo`, `tapTempo`, `nudgeBeatPhase`) for manual override when needed.

- **Three-Stage Bass-Swap Mixing State Machine:**
  - Models dual-deck playback around explicit **Primary** (full-range master) and **Secondary** (incoming or outgoing filtered) deck roles, rotating roles automatically across endless A↔B transitions:
    - **Solo:** Primary plays full-range (`bypass` deck EQ); Secondary is loaded/queued at zero gain.
    - **Layer In:** Quantized to the next beat/bar boundary, Secondary starts phase-locked to Primary's beatgrid through a dedicated per-deck high-pass filter (~260 Hz) so its low-end stays removed while upper rhythms blend in.
    - **Bass Swap:** Quantized to the next beat/bar boundary, Secondary's per-deck filter opens to full-range (becoming the new Primary), while the previous Primary shifts into a higher per-deck high-pass filter (~650 Hz) and continues playing as an upper-frequency air/percussion layer.
    - **Clear Old / Load Next:** Triggering **Clear Old** ramps the outgoing high-frequency deck smoothly to zero over 2–4 bars and stops it, returning to **Solo**. Dropping a new audio file onto the outgoing slot triggers an accelerated smooth fade-out of the old layer, replaces the buffer as queued Secondary, and leaves the active full-range deck as Primary. Natural track-end stops the finished deck cleanly.
  - Independent per-deck mute/stop commands remain available alongside sequential stage progression.

- **Orthogonal A+ Split-Hand Gesture Grammar & DJ Conditioner:**
  - Builds a dedicated **DJ Conditioner** sitting between the handedness-aware **Hand Tracking** module and the Audio/Visual engines, applying dt-independent smoothing, continuous deadbands, hysteresis, 3D+2D fist validation, and exit-velocity guards against ghost fists.
  - **Right Hand (Time & Filter):**
    - Vertical axis `y` maps continuously (with a clean center deadband) to a Master-bus bipolar filter: upward sweeps high-pass cutoff (cutting low-end across the combined mix), downward sweeps low-pass cutoff (muffling highs). Per-deck **Bass-Swap** filters sit upstream, so returning the Right Hand to neutral restores the exact active A/B low-end split.
    - **Pinch-Locked Beat Jump:** Closing thumb-to-index pinch (`gap` below lock threshold with hysteresis while open fingers distinguish pinch from fist) captures an anchor X position. Horizontal drag maps offset into quantized beat-jump deltas (`±4`, `±8`, `±16`, `±32` beats) on the currently **Focused Deck** (defaulting to Primary, auto-switchable or clickable to Secondary on the waveform HUD). While held, the target offset previews visually on the focused waveform; releasing the pinch commits a phase-locked jump preserving beatgrid alignment. Unpinched horizontal hand movement never seeks.
  - **Left Hand (Space & Species FX):**
    - Vertical axis `y` maps continuously to Master Reverb and Dub Echo wet send.
    - Palm/back rotation (`facing`) maps continuously to the active **Species** Master FX coloration/intensity axis (palm = crisp/light, back of hand = deep/intense).
    - Single left-hand fist (`shut`, while Right Hand is absent or open) engages momentary **Freeze / Wash** build-up (attenuating Master low-end while feeding and holding wet tail resonance); opening releases back to full-range on the next quantized beat.
  - **Two-Hand Coordination:**
    - Two-hand separation (`apart`, when both hands are open) drives macro **Species** FX intensity and stereo width, coupled to jellyfish scale/expansion.
    - **Double-Fist Pop:** Closing both fists together for a brief dwell (~0.3 s) smoothly engages a subtle pre-switch build-up wash (avoiding jarring abrupt cancellation of single-left-fist Freeze); opening both fists simultaneously fires the next sequential mix stage (`Layer In → Bass Swap → Clear Old`) quantized to the next beat/bar boundary.
  - **Hand-Leave Spring-Back & Latched UI Baselines:**
    - When a hand exits the frame, its continuous gesture offsets smoothly spring back to zero over ~0.6 s while Reverb/Echo tails decay naturally without abrupt gating.
    - UI FX sliders supply persistent baseline values; live hand offsets combine additively/clamped on top of those baselines so performers can either run pure momentary gestures (baselines at zero) or lock a persistent sonic mood.

- **Single Global Species Master FX Bus & Visual Engine:**
  - Master signal flow: `Deck A (Per-Deck Bass-Swap EQ & Gain) + Deck B (Per-Deck Bass-Swap EQ & Gain) → Master Bipolar Filter → Species Coloration & Parallel Reverb/Dub Send Bus → Master Peak Limiter/Soft Clipper → Audio Analyser → Destination`.
  - All automation uses smooth time-constant ramping (`setTargetAtTime` / linear crossfades) with strict sub-unity feedback caps on delay/comb paths to guarantee click-free, non-oscillating audio.
  - Defines six distinct **Species** Master FX profiles tuned to remain musically transparent at neutral gesture and unmistakably distinct under hand modulation:
    - **Aurelia:** High-harmonic airy sheen + crystalline long-tail shimmer reverb.
    - **Corona:** Warm analog saturation + sub-resonant warmth and dark echo.
    - **Specimen:** Tight transient framing + subtle crisp bit-grain clarity.
    - **Alarm:** High-resonance bandpass sweep + beat-synced dub delay throws.
    - **Chrysaora:** Wide stereo detuned chorus/phaser + electric high-frequency sparkle.
    - **Phyllorhiza:** Metallic comb/flanger coloration + deep room ambience.
  - Switching **Species** (UI selector or keys `1–6`) crossfades Master coloration parameters smoothly and triggers the jellyfish renderer's dual-field morphological transition. **Reading** modes stay accessible via dedicated hotkeys as pure visual overlays.
  - Real-time low/mid/high band envelopes extracted from the Master analyser drive jellyfish bell contractions, tentacle wave turbulence, and bioluminescence, augmented by visual impulse accents on **Bass Swap** events.

- **Dual-Layer Waveform Renderer & Control Surface:**
  - Full-bleed WebGL2 jellyfish canvas with a toggleable (`H` key / button) semi-transparent bottom HUD and compact corner monochrome hand monitor.
  - **Dual-Layer Waveform HUD:**
    - Primary zoomed scrolling canvas locks both Deck A and Deck B to a shared fixed center playhead, scaling time-to-pixel width by each deck's effective playback rate so beat/bar grid lines align vertically whenever synced. Renders active deck role badges, EQ tinting (full-range vs low-cut layer), focused-deck outline, and live **Beat Jump** ghost target indicators.
    - Thin companion full-track overview bars per deck show complete track waveform envelopes, current playhead progress, and jump previews.
  - **Full Non-Camera Parity:** Clicking or dragging directly on either overview bar or scrolling waveform performs quantized seeking (and sets deck focus); HUD buttons and keyboard shortcuts cover play/pause, mix-stage advance (`Enter`/`Tab`), per-deck mute/clear, **Species** (`1–6`), **Reading** hotkeys, HUD toggle, BPM calibration (`÷2`/`×2`/Tap/Nudge), and baseline FX sliders.

## Testing Decisions

- **Testing Philosophy:** Every automated test exercises public module seams and asserts externally observable behavior—sync invariants, phase-lock accuracy, EQ transition states, click-free parameter continuity, gesture state transitions, and viewport geometry—never internal helper details, so tests survive refactors cleanly.
- **Confirmed Testing Seams (4 high-level boundaries):**
  1. **Audio Beatgrid & Dual-Deck Engine Seam (`node --test` + recording fake `AudioContext`):** Feeds synthetic click tracks, dual-tempo loops, phase-shifted audio buffers, and procedural demo buffers through the offline Beatgrid Analyzer, Dual-Deck Mixing Engine, and **Species** Master FX Bus to verify: BPM & downbeat detection accuracy (including `0.5x`/`2x` octave folding and `±20%` clamping), quantized **Layer In** entry with `~260 Hz` high-pass on B, quantized **Bass Swap** transferring full-range to B while shifting A to `~650 Hz` high-pass, **Clear Old** fade-out and new-track-drop role rotation, strict Master BPM lock during dual-deck layering plus smooth 4–6 s native BPM glide after returning to solo playback, quantized **Beat Jump** (`±4`/`±8`/`±16`/`±32` beats) preserving phase lock, click-free gain/filter automation, sub-unity feedback ceilings, and distinct Master FX routing across all six **Species**, bipolar Master filter, and Freeze/Wash decay.
  2. **Hand Tracking → DJ Conditioner Seam (`node --test` + synthetic 2D/3D hand landmark sequences):** Drives synthetic landmark streams through Hand Tracking and the **DJ Conditioner** step API to verify: Left/Right handedness separation across crossings, orthogonal axis mapping (Left = Reverb/Dub + **Species** `facing` + single-fist Freeze/Wash; Right = Master bipolar filter + Pinch-Drag **Beat Jump**), zero accidental **Beat Jump** triggers when unpinched, quantized jump preview and commit on pinch release, **Double-Fist Pop** build-up leading into quantized mix-stage advancement without conflicting with single-left-fist Freeze, two-hand `apart` macro **Species** scaling, ~0.6 s smooth momentary spring-back on hand exit combined cleanly with UI latched baselines, and zero ghost-fist latches on exit or curl.
  3. **Waveform Viewport & Dual-Export Contract Seam (`node --test`):** Tests the pure dual-layer waveform viewport math (fixed center playhead alignment, rate-scaled beatgrid vertical alignment between Deck A and Deck B across differing native BPMs, **Beat Jump** ghost preview coordinates, overview strip click-to-time mapping) and verifies zero-build browser global (`window.*`) and Node CommonJS dual-export parity across every study module.
  4. **Live Browser End-to-End Seam (Obscura headless / live browser verification):** Loads the static page with no build step using **Obscura** (with `--allow-private-network` for local loopback serving via CLI/CDP) and live browser checks to verify: zero console or WebGL errors on startup, automatic procedural demo generation and playback, bottom dual-layer waveform HUD rendering and toggleable visibility, full mouse/keyboard parity (waveform click/drag seek, sequential **Bass-Swap** stage progression, `1–6` **Species** and **Reading** hotkeys, BPM calibration controls), live jellyfish audio reactivity and transition pulses, and graceful WebGL context-loss recovery.
- **Prior Art:** Reuses the exact zero-dependency testing conventions proven in `vj-003-scyphozoa`—specifically the VM-based browser-global/CommonJS dual-export contract test, the lightweight recording fake `AudioContext` helper, and the synthetic 2D/3D hand-landmark sequence fixture helper.

## Out of Scope

- **Pitch-preserving time-stretch / Key Lock** (`AudioWorklet` WSOLA or phase vocoder DSP); vinyl-style `playbackRate` beatmatching is intentionally chosen for zero dependencies, minimal latency, and clean transients.
- **Dual-Species visual and audio crossfade fusion** (assigning separate **Species** to Deck A and Deck B simultaneously); VJ-005 binds one global **Species** to both visual morphology and Master FX coloration for clarity.
- **Spatial screen-zone ("Air Pad") gesture mapping** and three-or-more deck mixing.
- **Headphone cue split-mono routing, Web MIDI/DJ controller hardware integration, built-in audio/video recording export, or third-party music streaming APIs.**
- **Build tooling, bundlers, TypeScript compilation pipelines, or runtime npm dependencies** (excluded per ADR-0001).

## Further Notes

- Grounded in the repo's canonical domain vocabulary (**Species**, **Reading**, **Conditioner**, **Dive** / **Sink** / **Surface**), ADR-0001 (zero-build runtime with zero-dependency Node test harness), and ADR-0002 (keeping dual-deck DJ workflows cleanly separated from `vj-003-scyphozoa`).
- New VJ-005 concepts introduced in this specification (**Bass Swap**, **Layer In**, **Beat Jump**, **Double-Fist Pop**, **Master BPM**) should be added to the project glossary if promoted to shared repo vocabulary during implementation.
