# VJ-005 / Gesture DJ

[Signal Studies](../) · Aurelia · Corona · Specimen · Alarm · Chrysaora · Phyllorhiza

A zero-build browser audiovisual DJ study for bare hands, mouse or keyboard. Drop two songs onto Deck A and Deck B — or start immediately with two built-in procedural demos — and mix them through automatic beatmatching, a three-stage **Bass Swap** workflow, split-hand Master FX, and a single **Species**-bound jellyfish stage over beat-aligned dual waveforms.

## Play

[Open it in the browser](https://sh4nglj.github.io/signal-studies/vj-005-gesture-dj/). Two contrasting-tempo tracks (**Deep Tide** at 122 BPM and **Solar Drift** at 128 BPM) are synthesized offline at startup with no external audio files.

- **Space** plays or pauses the Primary deck; **Enter** or **Tab** steps sequentially through **Solo → Layer In → Bass Swap → Clear Old**; **← / →** jump the focused deck backward or forward by 1 bar (`±4` beats).
- **Load** buttons or drag-and-drop onto Deck A, Deck B, or the stage replace tracks asynchronously (MP3, WAV, OGG, FLAC) without interrupting active playback.
- **Waveforms**: Click or drag on either the zoomed beat-aligned scrolling lanes or the full-track overview strips to switch focus and perform phase-locked quantized seeking.
- **Calibration & Bar-1 Verification**: Each deck displays live 4-beat phase LEDs (`1 2 3 4`) and a clickable grid status badge (`VERIFIED` / `GRID OK` / `CHECK BAR 1` / `CHECK BPM`). When Bar-1 confidence is low on a newly imported track, the inline **Grid Check** strip opens automatically with **◀ 1b / 1b ▶** (`[` / `]`), **Set 1** (`\`), **Drop** (jump to active rhythm), **Tick** (Bar-1 / 2-3-4 click metronome), **Re-sync**, and **Lock ✓** (saved in `localStorage` by audio content fingerprint). While Grid Check is open, click any beat line directly on that deck's waveform to set Bar 1. Use **÷2**, **×2**, **Tap**, and **- / +** (`±15 ms`) for tempo or micro-phase overrides, and **Q: Beat / Bar** to toggle beat vs. 4-beat bar quantization.
- **Baselines & Camera**: Baseline sliders for **Filter**, **Reverb**, and **Species FX** plus the momentary **Freeze** button work with zero camera required. Click **Camera [C]** to enable 60 Hz bare-hand tracking; live hand offsets layer smoothly on top of latched slider baselines and glide back to neutral over ~0.6 s when hands leave the frame.

Hand tracking runs on the device. No camera frame or local audio file leaves the browser.

## Bass-Swap workflow

1. **Solo**: Primary deck plays full-range (`20 Hz` bypass); Secondary waits queued.
2. **Layer In**: Quantized to the next beat, Secondary enters phase-locked and vinyl-synced (`playbackRate` with `0.5x`/`2x` octave folding and `±20%` clamping) through a `260 Hz` high-pass filter so upper rhythms blend cleanly without kick/bass clashes. **Master BPM** locks rigidly while both decks play.
3. **Bass Swap**: Quantized to the next beat, full-range low-end hands smoothly to the incoming deck (new Primary) while the outgoing deck shifts to a `650 Hz` high-pass air layer and triggers a visual contraction pulse.
4. **Clear Old / Load Next**: Trigger **Clear Old** to fade the outgoing air layer smoothly over 2 bars, or drop a new track directly onto the outgoing slot for continuous A ↔ B sets. Once back in solo playback, the surviving Primary glides smoothly back toward its native BPM over 5 seconds.

## Gestures

Handedness is tracked explicitly by **Left** vs **Right** hand across crossings; single-hand play works seamlessly with either hand alone.

| Hand | Gesture | Action |
| --- | --- | --- |
| Right | Raise / lower | Master bipolar filter: neutral center deadband, raise for high-pass (cut lows), lower for low-pass |
| Right | Pinch (thumb + index) & drag horizontally | Preview and commit quantized **Beat Jump** (`±4`, `±8`, `±16`, `±32` beats) on focused deck on release |
| Left | Raise / lower | Master parallel Reverb and beat-synced Dub Echo wet send |
| Left | Palm / back of hand | Modulate active **Species** Master FX coloration (palm = crisp, back = deep) |
| Left | Single fist (hold / open) | Momentary **Freeze / Wash** build-up; opening releases on the next quantized beat |
| Both | Open hands apart | Scale macro **Species** FX intensity, stereo width and jellyfish expansion |
| Both | Double fist (~0.3 s dwell), open both | **Double-Fist Pop** pre-swap build-up wash → advance next mix stage (`Layer In → Bass Swap → Clear Old`) on the beat |

## Keys

| Key | Action |
| --- | --- |
| Space | Play or pause Primary deck |
| Enter / Tab | Advance mix stage (`Solo → Layer In → Bass Swap → Clear Old`) |
| ← / → | Jump focused deck backward / forward 1 bar (`±4` beats, phase-locked) |
| [ / ] | Shift Bar 1 left / right by 1 beat on focused deck |
| \ | Anchor Bar 1 to the beat nearest the playhead on focused deck |
| 1 – 6 | Switch global **Species** visual & Master FX (`Aurelia`, `Corona`, `Specimen`, `Alarm`, `Chrysaora`, `Phyllorhiza`) |
| Q / W / E / R / T / Y / U / O | Switch visual **Reading** (`Film`, `Rays`, `Rings`, `Spiral`, `Matrix`, `Trace`, `Metal`, `Polar`) |
| F | Hold for momentary **Freeze / Wash** (quantized release) |
| C | Toggle webcam bare-hand tracking |
| I | Toggle Positive dark-field / Negative print |
| M | Mute or unmute master audio |
| H | Hide or reveal bottom waveform & deck HUD |

## Run locally

From the repository root, start a static server.

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open [localhost:8000/vj-005-gesture-dj/](http://localhost:8000/vj-005-gesture-dj/). If hand tracking does not start on Windows, run `python serve.py` inside `vj-005-gesture-dj/` instead.

Run the zero-dependency test suite from the repository root:

```sh
node --test vj-005-gesture-dj/tests/*.test.js
```

## Source

| File | Purpose |
| --- | --- |
| `index.html` | Full-bleed stage, corner hand monitor and dual-deck HUD layout |
| `main.js` | Runtime loop, UI/keyboard bindings, gesture wiring, visibility & WebGL recovery |
| `demo.js` | Offline procedural synthesizer for Deep Tide (122 BPM) and Solar Drift (128 BPM) |
| `beatgrid.js` | Offline BPM, onset envelope, downbeat phase, peak pyramid and vinyl sync math |
| `deck.js` | Dual-deck Web Audio engine, Bass-Swap state machine, Beat Jump and calibration |
| `fx.js` | Global **Species** Master FX bus, bipolar filter, Reverb/Dub send and Freeze/Wash |
| `waveform.js` | Beat-aligned scrolling dual waveforms, overview strips and pointer seek |
| `hands.js`, `conditioner.js` | 60 Hz handedness tracking, A+ split-hand DJ **Conditioner** and ghost-fist guards |
| `body.js`, `fields.js` | Procedural jellyfish anatomy fields and dual-field morphing |
| `gel.js` | Liquid metal surface simulation |
| `screen.js` | Monochrome print post-processing, echo layers and live spectral band extraction |
| `hand/` | MediaPipe hand landmarker worker and WASM runtime |
| `tests/` | Zero-dependency `node --test` suite across audio, gesture, waveform, export and resilience seams |

Third-party files are listed in [NOTICE.txt](NOTICE.txt).
