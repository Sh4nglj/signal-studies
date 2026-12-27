# VJ-003 / Scyphozoa — Primary-Source Technical Audit & Extension Research

> **Scope:** Complete primary-source code audit of `vj-003-scyphozoa/` (`index.html`, `main.js`, `sound.js`, `hands.js`, `ride.js`, `lesson.js`, `lines.js` structure, `body.js`, `fields.js`, `gel.js`, `screen.js`, `hand/worker.js`, `serve.py`). Every claim cites exact file paths, line numbers, and symbol names.

---

## 1. Executive Summary & Overall Quality Scorecard

`vj-003-scyphozoa` is an unusually cohesive, zero-framework browser audiovisual instrument (~1,800 lines of hand-written JS/GLSL plus MediaPipe Tasks Vision 0.10.21 and a 298 KB vector-hand tutorial dataset). Its conceptual design is genuinely strong: wall-socket mains frequency (60 Hz / 50 Hz) locks pitch and tempo to integer cycles per sixteenth note; a 19-segment jellyfish rim generates a 19-against-16 (304-step) polyrhythm; six biologically grounded procedural species feed a unified WebGL 2 print/grain/echo post-processor; and `ride.js` introduces musical gesture conditioning (deadbands, flip blanking, fist-depth quantization) between raw MediaPipe output and the synth.

However, primary-source inspection reveals **significant engineering roughness** typical of rapid prototype development:

- **Hand-tracking & gesture smoothness flaws:** A hard ±0.22 discontinuity cliff in palm-turn (`A.colour`), 320 ms stale-hand freezing that defeats velocity-based fist rejection on hand exit, landmark-9-only identity matching that causes up to ~460 ms of inverted palm/back readings when hands cross, unsmoothed raw 3D landmarks mixed with smoothed 2D landmarks, an un-reset `H.apart`/`H.tilt` latch, and a degraded `Quantize OFF` path that drops 3D fist guards, age gating, and hand-leave holds.
- **Audio discontinuities & state bugs:** Unclamped `setValueAtTime` snaps on `pump.gain`, `upper.gain`, and `stab.gain` (causing clicks on overlapping kicks/chords); a `put()` helper bug that breaks slow wet/room recovery on surfacing; `wet.gain` getting permanently stuck when toggling Quantize off; `tape[1]` self-oscillation (>1.5× small-signal loop gain) that keeps sounding through Blackout (`B`) and Pause (`Space`); hidden-tab `S.events` accumulation bursting thousands of events on tab return; sample-rate-dependent IIR coefficients across procedural buffers; and frame-rate-dependent onset detection in `Line in`/`Load track`.
- **Rendering & performance bottlenecks:** `PRINT` executes **76–95 texture fetches per full-screen pixel** even at default settings (`knob.blur = 0.18`); `body.js:F()` samples both `uFA` and `uFB` on every lookup for a morphing feature hardcoded off in `main.js`; Metal mode runs **80 full-screen Jacobi passes per frame** plus 60 texture taps/px (and 232 `exp()`/px on Phyllorhiza); `E.body.lite = true` adaptive downgrade is dead code (`l.n` never exceeds 300); and synchronous Canvas 2D species baking stalls the main thread during startup and `New individual`.
- **Rich dormant seams for high-impact extensions:** Full GPU cross-species morphing (`uFA`/`uFB`/`uFront`/seam), a third polar dot lattice (`uLay = 2`), golden-angle divergence (`uDiv`), feedback spin (`uSpin`), a wired `S.ear` master `AnalyserNode`, `S.stab`, `arcP.pan`, and multiple unused MediaPipe hand DOFs (`h.x`, `h.y`, `h.size`, `h.v`, wrist roll, individual fingers) are already present in the codebase.

### Quality Scorecard by Subsystem

| Subsystem | Files | Score | Key Verdict |
| --- | --- | --- | --- |
| **Hand Tracking & Worker** | `hand/worker.js`, `hands.js` | **6.0 / 10** | Solid off-thread MediaPipe packaging & Bayer monitor; undermined by 26 ms throttle cap, landmark-9-only ID matching, 320 ms stale-hand hold, GPU fallback leak, and mixed 2D/3D smoothing. |
| **Gesture Conditioning & EFX Smoothness** | `ride.js`, `main.js`, `sound.js` | **6.5 / 10** | Good musical intent in `ride.js` (asymmetric force lag, flip blanking, fist lookback), but marred by ±0.22 `colour` cliff, reverse-tape delay-time jumps, unsmoothed sliders & visual echo steps, and broken `Quantize OFF` parity. |
| **Audio Synthesis & Reactivity** | `sound.js`, `main.js` | **7.0 / 10** | Inspired mains-locked synthesis and dub/room topology; hurt by `setValueAtTime` clicks, `put()` surfacing bug, self-oscillating echo surviving Pause/Blackout, hidden-tab event storm, and sample-rate/frame-rate assumptions. |
| **Visual Rendering & Simulation** | `body.js`, `fields.js`, `gel.js`, `screen.js` | **6.5 / 10** | Striking biological patterns and cohesive print pipeline; held back by 76–95 taps/px `PRINT` cost, double `F()` fetches, 80-pass cold Jacobi solver, synchronous 2048px Canvas baking stalls, and dead `lite` fallback. |
| **Tutorial, UI & Edge Cases** | `lesson.js`, `lines.js`, `index.html`, `serve.py` | **7.0 / 10** | Clean vector hand playback and restrained typography; several edge-case traps (Step 3 unwinnable during 2-bar floor or suspended audio, irreversible `form = false`, Trace UI lie, no WebGL context-loss handler). |

---

## 2. Architecture & Dataflow Map (Primary-Source Verified)

All modules attach to `window` via IIFEs loaded in order in `vj-003-scyphozoa/index.html:106-115` with no build step.

```mermaid
flowchart LR
  subgraph Input["Inputs & Tracking"]
    CAM["Webcam Video\n(hands.js:62)"] -->|"createImageBitmap\n<=512px, >26ms"| WRK["Web Worker\n(hand/worker.js:32)\nMediaPipe 0.10.21"]
    WRK -->|"{hands, ms, t}"| HND["hands.js\ntake() / read() / step()"]
    UI["Sliders / Keys / Mouse\n(main.js:198-214)"] --> MAIN
    EXT["Line in / Load track\n(main.js:90-105)"] -->|"AnalyserNode 2048\nrAF onset"| MAIN
  end

  subgraph Control["Conditioning & Orchestration"]
    HND -->|"Quantize ON"| RIDE["ride.js\nstep() -> force, colour,\napart, tilt, shut, turns"]
    HND -->|"Quantize OFF\nhands.play()"| MAIN["main.js\nframe() 60Hz\ncontrol() 33ms\nscheduler 25ms"]
    RIDE --> MAIN
    MAIN -->|"watched(dt)"| LES["lesson.js + lines.js\n6-step gesture judge\n& Path2D hand overlay"]
  end

  subgraph Audio["Web Audio Graph (sound.js)"]
    MAIN -->|"S.set() @ 33ms\nS.run() @ 25ms"| SND["sound.js\nMains-locked 16th clock\n19-seg ticks, hum, kick,\nchord, noise, tape, room"]
    SND -->|"S.events queue\ndrained in rAF"| MAIN
  end

  subgraph Visual["WebGL 2 & Physics Pipeline"]
    FLD["fields.js\n6 species Canvas 2D\n+ JellyCompose"] -->|"2048px RGBA8\nmipmapped"| BDY["body.js\nDisc, 6 line modes,\n3 dot lattices, veil,\nseg, PIV, feed+blur"]
    MAIN -->|"pulses, drops, ring"| GEL["gel.js\n1387-particle 2D PBF"]
    GEL -->|"1387 pts"| SCR["screen.js\nMetal: splat->mask->\n80x FILM->WAVE->LIGHT"]
    BDY -->|"T.light"| SCR
    SCR -->|"KEEP 16Hz -> PRINT\n-> ink() -> TEAR"| CVS["#view WebGL2 Canvas"]
  end
```

### Key Clocks & Execution Loops

| Loop | Location | Rate | Responsibility |
| --- | --- | --- | --- |
| Main render loop | `main.js:182` (`loop`) | `requestAnimationFrame` | Pumps camera (`hands.pump`), updates monitor (`monitor`), runs `frame(dt)` (`values`, `events`, `listen`, `turning`, `teach`, `gel.step`, `E.draw`). |
| Audio scheduler | `main.js:72` | `setInterval(..., 25)` | Calls `S.late()` and `S.run(ctx.currentTime + lookahead)` (0.12–0.37 s visible, 1.3 s hidden). |
| Audio control sync | `main.js:216` | `setInterval(control, 33)` | Pushes `play.*`, `knob.*`, `lanes`, `shut`, `black`, `run` into `S.set()`. Decoupled from both rAF and 25 ms scheduler. |
| Camera frame pump | `hands.js:59` | Gated `t - sent > 26` ms inside rAF | Resizes video to ≤512 px `ImageBitmap` and posts to `hand/worker.js` when `!busy`. |
| Monitor mirror | `hands.js:46` | Gated `t - drawn < 40` ms (25 Hz) | 112×84 Bayer 4×4 dither + skeleton overlay on `#mon`. |
| Visual echo capture | `screen.js:216` | Gated `echoT > 1/16` (16 Hz) | Downsamples `T.light` into 32-layer `TEXTURE_2D_ARRAY` (`T.echo`). |

---

## 3. Deep Audit: Hand Tracking & Gesture-to-EFX Smoothness

This is the highest-leverage quality gap in the instrument. Below are every verified tracking, hysteresis, ramping, and transition issue.

### 3.1 Capture, Worker & Lifecycle Issues

1. **26 ms pump gate caps tracking at ~30 Hz on 60 Hz displays (`hands.js:59`, `hands.js:62`)**
   - `getUserMedia` requests `frameRate: { ideal: 60 }` (`hands.js:62`), yet `H.pump` checks `t - sent > 26` (`hands.js:59`). On a standard 60 Hz display (16.67 ms/frame), 16.67 < 26 forces every alternate rAF to skip, capping camera inference at **30 Hz** (~33.3 ms) regardless of GPU speed, adding ~16.7 ms unnecessary latency.
2. **WASM/GPU memory leak and crash loop on GPU→CPU fallback (`hands.js:67-68`, `hand/worker.js:23-38`)**
   - When `H.how === 'GPU' && count > 12 && H.ms > 70`, `hands.js:68` posts `{ open: 1, gpu: false }`.
   - `hand/worker.js:23-29` re-fetches the 7.8 MB `model.wasm`, re-runs synchronous JS CRC32 + uncompressed ZIP `pack()` (`hand/worker.js:10-21`), and constructs a new `HandLandmarker` **without calling `finder.close()` on the previous GPU instance**, leaking its WASM/GL resources.
   - If the fallback `make('CPU')` throws, `hand/worker.js:34` posts `{ fail }`. In `hands.js:67`, `if (!work)` is false, so `busy` resets to `false` while `finder` may be `null` (or stale), causing subsequent `pump()` frames to error repeatedly every 33 ms with no recovery or user message.
3. **`H.start()` / `H.stop()` async race (`hands.js:60-74`)**
   - `H.stop()` (`hands.js:74`) stops tracks and sets `H.state = 'off'`, but does not abort an in-flight `getUserMedia` or worker initialization inside `H.start()` (`hands.js:62-71`). If `stop()` runs while `start()` is awaiting permission, `start()` resumes, attaches the stream, and sets `H.state = 'on'`, leaking an active webcam stream.
   - Calling `H.start()` while a previous frame is still executing in the worker resets `busy = false` (`hands.js:72`), allowing two concurrent frame messages in `worker.js`.

### 3.2 Identity Matching, Stale-Hand Hold & Feature Extraction

4. **Landmark-9-only identity matching causes ~460 ms inverted palm/back flips (`hands.js:18-24`, `hands.js:32`)**
   - `take()` matches detected hands to `H.list` solely by 2D distance of landmark 9 (middle MCP, `p[18], p[19]`) with threshold `bd = .45` (`hands.js:20`), ignoring `f.side` (MediaPipe handedness) and velocity.
   - Handedness is tracked via a clamped integrator `best.vote = clamp(best.vote + (f.side === 'Right' ? 1 : -1), -14, 14)` (`hands.js:23`), and `facing` multiplies `cross` by `(h.vote >= 0 ? 1 : -1)` (`hands.js:32`).
   - When two hands cross within 0.45 units (or swap slots), `vote` takes **14+ frames (~460 ms at 30 Hz)** to cross zero. During that entire window, `h.facing` has the **opposite sign**, inverting Heavy/Crisp and triggering spurious `turning` lockouts in `ride.js:35`. Even on a single hand entering edge-on, a 1-frame handedness misread flips `vote` across `0` and snaps `cross * ±1` discontinuously.
5. **320 ms stale-hand hold defeats exit-velocity fist rejection (`hands.js:35`, `ride.js:20`, `ride.js:33`)**
   - `H.step()` keeps a disappeared hand in `H.list` for `Math.max(320, 160 + H.ms * 3)` ms (`hands.js:35`) with frozen coordinates `h.x, h.y` and frozen `h.shut`. (`h.held` checked on L35 is never assigned anywhere.)
   - Meanwhile, `ride.js:20` updates velocity `h.v` every rAF using `h.x - h.lx` (`0` while frozen) with `τ = 0.09 s`. Within ~100 ms of leaving the camera frame, a fast-moving hand's `h.v` decays below `0.9`, allowing `ride.js:33` (`closing > .10`) to **falsely latch a fist (`R.shut = true`) on a hand that already exited**, directly contradicting the stated goal in `ride.js:7-8`.
6. **Asymmetric 2D vs 3D smoothing & non-frame-rate-independent landmark EMA (`hands.js:21-23`, `hands.js:30-31`)**
   - `best.p` (2D landmarks) is smoothed using an adaptive alpha `al = clamp(1 - Math.exp(-dt * (12 + sp * 60)), .35, .97)` driven **only by palm center speed** (`q[18..19]`), not fingertip speed — so fast pinching with a stationary palm hits the floor `al = .35`. That `.35` lower clamp breaks frame-rate independence across 15–60 Hz tracking rates.
   - `f.w` (3D `worldLandmarks`) is **unsmoothed** (`hands.js:30`) before computing `reach` and `pinch`, then averaged directly with smoothed 2D `flat` in `h.grip = (flat + reach) / 2` (`hands.js:31`), creating a phase mismatch during rapid curls.
   - Newly spawned hands initialize with hardcoded defaults `gap: .5, facing: 0, open: 1, grip: 1, pinch: .6` (`hands.js:21`) rather than first-frame readings, causing an artificial ~150 ms ramp from neutral even after `ride.js:21` passes `age > .12`.
7. **`H.apart` and `H.tilt` are never reset on single-hand return (`hands.js:36`)**
   - `H.apart` and `H.tilt` only update inside `if (H.list.length > 1)` (`hands.js:36`). If two hands were wide apart (`H.apart = 1.0`), one leaves, and later a second hand enters close together, `H.apart` starts at `1.0` and decays slowly (`τ = 0.10 s` in `hands.js` + `τ = 0.9 s` in `ride.js:46`), causing a spurious echo surge.

### 3.3 Gesture-to-EFX Smoothness, Ramping & Discontinuities

| Parameter / Transition | Location | Current Behavior | Musical / Visual Impact |
| --- | --- | --- | --- |
| **Palm/back neutral zone (`A.colour`)** | `ride.js:38` | `Math.abs(L.facing) < .22 ? 0 : L.facing` | **Hard ±0.22 cliff.** Turning palm slowly through neutral jumps `A.colour` (and slider `#k-colour`) abruptly from `0` to `±22`, creating a lurch into Heavy/Crisp instead of a smooth deadband ramp. |
| **Two-hand echo tap switch (`S.tap`)** | `sound.js:189-190`, `main.js:150, 153` | `S.tap` steps `3 -> 4 -> 6` sixteenths; audio ramps `delayTime` with `τ = 0.09 s`; visual `layers` uses raw unsmoothed `S.tap / 3`. | **Audio:** Initial delay-time derivative for `3->4` is $\Delta d/\tau = 0.117/0.09 = 1.3 > 1$, and for `4->6` is $0.234/0.09 = 2.6 > 1$, momentarily **reversing the tape playhead**! **Visual:** Echo layers snap discontinuously in size/lag. |
| **Fist surfacing wet/room recovery** | `sound.js:180, 191` | `put = back ? (p, v, at) => p.setTargetAtTime(v, at, .022) : to`, ignoring 4th argument `back ? .25 : k` and `back ? .3 : .1`. | **Broken slow recovery.** `wet.gain` and `roomOut.gain` snap back in 22 ms instead of the intended 250–300 ms, making surfacing sound harsher than designed. |
| **Quantize OFF parity gap** | `main.js:129-130`, `hands.js:40` | Bypasses `ride.js` conditioning; uses 2D-only `open < .16` for `fist`; drops age gate, pair hysteresis, flip blanking, and hand-leave hold; uses non-dt-independent `k * .5` (`main.js:130`). | Pinches or camera-pointing gestures falsely trigger `fist -> Quiet` (`level -> 0`); removing hand abruptly snaps `force`/`colour` back to stale slider values instead of holding; `lv > .12` cliff (`sound.js:181`) chops `S.force`/`S.density`. |
| **Manual slider vs Auto-return fight** | `main.js:126, 179, 204` | Between `15 s < ride.away <= 40 s` (`ride.used === true`), `knob.force` drifts to `0.55` and `knob.colour` to `0` even if user manually drags sliders. | Sliders actively fight mouse/touch input for 25 seconds after a hand leaves the camera. |
| **Fist lookback buffer frame-rate coupling** | `ride.js:33, 37` | `past` capped at 90 frames (`if (past.length > 90) past.shift()`) while looking back `0.50 s`. | On 240 Hz displays, 90 frames is only `0.375 s`, truncating the pre-fist force memory. |
| **UI knobs (Blur, Grain, ASCII, Glitch, Echo)** | `main.js:152-153, 204`, `screen.js:115` | Applied raw without smoothing; `big: knob.ascii > .55 ? 1 : 0` is a binary step. | Dragging sliders produces stepped visual jumps, especially giant 3× ASCII blocks popping in at 55%. |
| **Auto-mode handoff** | `main.js:76, 126, 143` | `alone = ride.away > 15 && !shut`; when returning to `S.auto`, `S.bar = 32 + (S.bar + 1) % 4` (`main.js:76`), and `knob` drifts toward center (`main.js:126`). | Generally smooth 15 s handoff, though resetting `S.bar` to `32..35` always restarts the 64-bar form right after the first drop and triggers `tide()` 24 bars later. |

---

## 4. Deep Audit: Audio Engine & External Audio Reactivity

### 4.1 Clocking, Scheduling & Event Queue

1. **Solid Web Audio lookahead, undermined by hidden-tab `S.events` storm (`main.js:72, 79-83, 182`)**
   - `setInterval(..., 25)` (`main.js:72`) schedules `S.run()` ahead of `ctx.currentTime` (good: immune to rAF jitter).
   - **Severe bug:** When `document.hidden` is true, `loop()` returns immediately (`main.js:182`), so `events()` (`main.js:79-83`) stops draining `S.events`. Meanwhile, the 25 ms `setInterval` continues scheduling audio 1.3 s ahead and pushing `kick`, `tick`, `hum`, `hat`, and `chord` events into `S.events` unboundedly. Returning to the tab after minutes in the background fires **thousands of queued `kick()`/`tick()`/`squeeze()` calls in a single frame** (plus `q.sort()` on a huge array).
2. **Inconsistent latency compensation (`main.js:39, 80, 175`)**
   - `heard()` (`main.js:39`) and `events()` (`main.js:80`) use `ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0)`, while `marks()` (`main.js:175`) uses `ctx.currentTime - (ctx.outputLatency || 0)`. On browsers where `outputLatency === 0`, the `#beat` indicator runs ahead of the visual contraction by `baseLatency`.

### 4.2 Synthesis Artifacts, Gain Staging & State Bugs

3. **Audible click hazards from raw `setValueAtTime` cuts (`sound.js:144, 148-149, 164`)**
   - **Kick ducking snap (`sound.js:148-149`):** `pump.gain.setValueAtTime(1, t)` and `upper.gain.setValueAtTime(1, t)` jump instantaneously to `1.0` before ramping down over 8 ms. On syncopated 16th kicks (`lvl > 3`, `q = 14` → `q = 0`, 234 ms apart), `pump.gain` has not yet reached `1.0`, causing a step click across rumble/drone/hiss/wall and upper bus.
   - **Overlapping dub chord cut (`sound.js:164`):** `stab.gain.setValueAtTime(0, t)` hard-zeroes the chord envelope. When deep (`z = 1`), chord decay stretches by `w = 2.9` (`0.16 s` hold + `0.18 s` tau), so in Mode 1 (`STAB = [3, 6, 14]`), `q = 6` arrives 351 ms after `q = 3` while the previous stab is still at ~35% amplitude → audible pop.
   - **Bar-boundary rumble overlap & hard stop (`sound.js:144`):** Every bar (`q === 0`), a new looping `rumSrc` starts at `t` while the old `rumSrc` stops at `t + .02` with no crossfade, doubling sub-bass for 20 ms then cutting abruptly. Also, `S.setMains()` (`sound.js:195`) never stops `rumSrc`, leaving the old-BPM rumble playing until bar 0.
4. **Tape delay self-oscillation survives Pause (`Space`) and Blackout (`B`) (`sound.js:41, 190-193`, `main.js:77`)**
   - `tape[1]` chains `d -> hp -> lp -> sat (shape(1.6)) -> fb -> d` (`sound.js:41`). Because `tanh(1.6x)/tanh(1.6)` has small-signal gain `1.6 / tanh(1.6) ≈ 1.735` and `tape[1].fb.gain` reaches `0.90` (`sound.js:190-191`), loop gain exceeds `1.56`, driving sustained self-oscillation at high `echo + apart`.
   - `cut` (sent on Pause or Blackout, `main.js:77`) only mutes `dry.gain` (`sound.js:193`), leaving `wet.gain` open — so an oscillating tape delay continues droning indefinitely while paused or blacked out.
5. **`wet.gain` permanently stuck if Quantize is turned off while sunk (`sound.js:191`, `main.js:200`)**
   - `if (Q) put(wet.gain, 1 - .38 * d - .06 * h, ...)` (`sound.js:191`) is guarded by `if (Q)`. Toggling Quantize off (`wire()`, `main.js:200`) calls `S.calm()` and sets `quant = false`; `wet.gain` is never restored to `1`, staying attenuated until Quantize is re-enabled.
6. **Sample-rate-dependent filter coefficients in procedural buffers (`sound.js:43, 49, 51, 59-60, 62, 64, 66-67, 75`)**
   - One-pole smoothers and resonators inside `room` (`m += (l - m) * .0045`, `l += ... * k`), `hiss` (`.16`, `.90`), `crackle` (pole `r = .93`), `heavyB` (`.22`), `hatB` (`.62`), `openB` (`.55`, `.62`), `rumbleB` (`.0024`), `arcB` (`.55`), `zapB` (`r = .992`), and `ticks` (`.5`) use raw per-sample constants unscaled by `ctx.sampleRate`. At 96 kHz (common on audio interfaces), cutoffs shift up an octave and resonator decays halve.
7. **Unused / dead audio nodes & seams (`sound.js:33, 171, 186`)**
   - `S.ear` (`AnalyserNode`, `sound.js:33`) is wired to `sum` and never read.
   - `S.stab` (`sound.js:171`) is never called.
   - `arcP.pan` reads `c.pan` (`sound.js:186`), which `main.js:77` never passes.

### 4.3 External Audio Input (`Line in` & `Load track`)

8. **Frame-rate-dependent onset detector (`main.js:90-94`)**
   - `listen()` polls `AnalyserNode` inside `frame()` using per-frame AGC decay (`ext.max[i] * .9993`), per-frame flux average (`mix(ext.avg, flux, .05)`), and single-frame spectral flux (`e[0] - ext.prev`). On a 120 Hz display, per-frame `flux` is ~half as large while AGC decays twice as fast, degrading kick detection sensitivity relative to 60 Hz.
9. **`Load track` bypasses FX and Blackout (`main.js:99`, `sound.js:40, 193`)**
   - `createMediaElementSource` connects to `S.input` (`extIn -> sum`), bypassing `send` (tape echo), `roomIn`, `tone`/`tone2`, `steps` (bitcrush), and `dry.gain` (`cut`). Thus Blackout (`B`) does not mute a loaded track, and Echo/Blur/ASCII/Grain/Heavy-Crisp do not process its audio (only fist depth `d` lowpasses `extIn` at `sound.js:193`).
10. **iOS/Safari user-gesture expiry on `Line in` (`main.js:104`)**
    - `line()` awaits `getUserMedia` *before* calling `begin()` (`sound()`). On Safari/iOS, awaiting permission can invalidate the user-gesture token needed to create/resume `AudioContext`.

---

## 5. Deep Audit: Visual Engine, Rendering & Performance

### 5.1 Major GPU & CPU Bottlenecks

1. **`PRINT` shader executes 76–95 texture fetches per full-screen pixel at defaults (`screen.js:96-123`, `main.js:152`)**
   - At default `knob.blur = 0.18`, `blur = 0.18^1.7 * 46 = 2.50` (`main.js:152`). At 1080p, `uBlur = 2.50 > 0.6`, enabling the 16-tap Vogel-disk blur `soft(pn, uBlur)` (`screen.js:96`) plus 3 echo array fetches inside `raw(p)` (`screen.js:105-106`) = 19 fetches per `raw()` call.
   - `PRINT` calls `raw()` **4 times per pixel** (`v`, `c0`, `c0 + dx`, `c0 - dx` at `screen.js:117`) to compute ASCII cell luminance, and a **5th time** when `uDots > 0.002` (`screen.js:123`) → **76–95 texture lookups per fragment at full canvas resolution** every frame.
2. **Double texture fetch in `body.js:F()` for hardcoded-off morphing (`body.js:58-59`, `main.js:158`)**
   - `F(p, lod)` unconditionally evaluates `mix(textureLod(uFA, q, lod), textureLod(uFB, q, lod), grown(length(p)))`, yet `main.js:158` hardcodes `a: now.body, b: now.body, mix: 0, front: -1`. Every `SURF_F` pixel makes **10** `textureLod` calls instead of 5, and `LINE_V`/`DOT_V` double their vertex texture fetches for zero visual effect.
3. **Liquid Metal (`gel.js` + `screen.js:metal()`) heavy pass & math budget**
   - **80 full-screen Jacobi passes per frame (`screen.js:203`):** The 6-level Poisson thickness solver (`FILM`) clears the coarsest level every frame and runs `[5, 7, 10, 14, 18, 26]` = 80 render-target switches and full-quad draws per frame instead of warm-starting from the previous frame.
   - **60 texture taps/px + 232 `exp()`/px on Phyllorhiza (`screen.js:50, 73-81`):** `LIGHT` invokes 4-tap `bic()` 15 times per fragment (60 taps/px). For `kind === 5` (Phyllorhiza), `relief()` loops 58 `exp()` terms and is called 4 times for finite-difference normals = **232 `exp()` evaluations per pixel**.
   - **3× redundant `Math.sqrt` per particle pair in `gel.js` (`gel.js:24, 47, 52`):** Across 1,387 particles (~15k–20k neighbor pairs), `viscosity`, `density`, and `pressure` each recompute `Math.sqrt(r2)` independently (~90k–120k `sqrt` calls/frame when `dt > 0.02` triggers 2 substeps).
   - **Frame-rate-dependent PBF stiffness (`gel.js:32, 40`):** `stiff = .04 * h * (dt * 60)` scales position projection linearly with `dt` (PBF stiffness scales with `dt²`), and toggling between 1 and 2 substeps at `dt > 0.02` shifts apparent fluid viscosity/stiffness.
4. **Synchronous Canvas 2D baking stalls startup & `New individual` (`main.js:218`, `fields.js:102-255`)**
   - `prepare()` (`main.js:218`) bakes species 1–5 at 2048×2048 on the main thread every 160 ms after boot. `darkfield` issues >9,100 Canvas 2D draw calls plus a two-pass canal union; `phyllorhiza` draws 12,800 arcs plus an `O(9000 × 176)` Poisson-disc rejection loop (`fields.js:244-248`). Each build blocks the main thread for 50–250 ms, causing startup hitches and `New individual` freezes.
5. **Memory leaks & VRAM footprint (`fields.js:82-83`, `screen.js:174-176`, `body.js:281`)**
   - `nets` cache in `fields.js:82-83` permanently retains every generated canal network by seed — clicking `New individual` (`N`) leaks memory indefinitely.
   - Combined desktop GPU textures (`6 × 2048²` mipmapped fields ≈ 128 MB + `T.page` 6-layer RGBA8 ≈ 45 MB + `T.light`/`T.old`/`T.acc` RGBA16F ≈ 45 MB + metal pyramid/echo) consume **~240 MB VRAM**, even when only 1 species is active.
6. **Per-frame GC churn (`main.js:146-158`, `body.js:340`, `screen.js:204, 217`, `hands.js:19, 30`)**
   - Allocates `Float32Array`s (`P`, `drops`, `lay`), 5–10 `Object.assign({}, common, set)` uniform bags, nested state objects, and `[5, 9, 13, 17].map(...)` arrays on every frame.
7. **Adaptive performance fallback is half-broken (`main.js:182`, `body.js:305-311, 344`)**
   - `scale` downscales by `0.82` after 45 slow frames (`raw > 0.040`) and **never recovers** (even if caused by startup field baking or leaving Metal mode).
   - Once `scale <= 0.5`, `main.js:182` sets `E.body.lite = true`. In `body.js:344`, `lite` only halves tentacle count when `l.n > 300`, **but the maximum `l.n` in `LIMB` (`body.js:305-311`) is `152`!** `lite` is completely dead code.
8. **No WebGL context-loss recovery (`screen.js:143`)**
   - Neither `webglcontextlost` nor `webglcontextrestored` is handled; GPU resets leave `#view` permanently blank.

### 5.2 Dead / Unused Visual Infrastructure (Ready-Made Seams)

- **Cross-species morphing (`body.js:58-59, 86, 338, 343`):** `uFA`, `uFB`, `uFront` (radial growth wave + glowing `seam`), and limb crossfade `s.mix` are fully implemented in GLSL/JS, hardcoded off at `main.js:158`.
- **Third dot lattice (`body.js:162-165`):** `uLay` supports `0` (square matrix), `1` (golden-angle spiral), and `2` (192-column polar ray-nodes), but `LOOK` (`main.js:21-22`) only uses `0` and `1`.
- **Unused spatial/kinetic uniforms (`main.js:158`):** `div: 0` (phyllotaxis divergence angle in `DOT_V`/`LINE_V` mode 5), `spin: 0` (feedback trail rotation in `FEED`), `pan: [0, 0]`, `relief: 1` (line height displacement scale).

---

## 6. Deep Audit: Tutorial, UI Controls & Edge-Case Bugs

1. **Tutorial Step 3 (`Fist`) can become stuck or unwinnable (`lesson.js:45`, `sound.js:130`, `main.js:137`)**
   - Step 3 requires `s.deep >= 0.55`. If the user enters/restarts the Tutorial within 2 bars (~3.7 s) of surfacing, `sound.js:130` caps `sea.z` at `0.22`, stalling the progress bar at 40% with no explanation.
   - If `AudioContext` is suspended (e.g., interrupted by iOS camera permission dialog), `ctx.currentTime` freezes → `drift()` gets `dt = 0` → `deep` stays `0` permanently, making Step 3 unwinnable.
2. **Tutorial hold-timer memory bug (`lesson.js:43-44`)**
   - In Step 1 (`Pinch`) and Step 2 (`Turn`), `b >= 1 && !hold('w', true, s.dt, .08)` short-circuits when `b < 1`, so `m['w']` is never cleared on release — cumulative brief touches can prematurely satisfy the hold threshold.
3. **Tutorial beat-crossing edge check (`lesson.js:78`)**
   - `Math.floor(s.beat) !== Math.floor(s.beat - s.dt * (s.rate || 2.14))` estimates the previous frame's beat using rAF `dt` rather than storing the previous `s.beat`, risking missed transitions under jitter.
4. **Irreversible `form = false` when toggling Parts (`main.js:199`)**
   - Clicking `Kick`, `Hum`, `Clicks`, or `Chord` sets `form = false`, permanently disabling the 64-bar arrangement (`S.auto`) with no UI control to re-enable it.
5. **Spacebar Pause resets musical form (`main.js:212`, `sound.js:173`)**
   - Unpausing calls `S.start(ctx.currentTime + .05)`, resetting `S.step = 0` and `S.bar = -1`. In `Auto` mode, this drops the kick for 4 bars every time the performer pauses and resumes.
6. **`Trace` mode leaves stale species button highlighted (`main.js:158, 188`)**
   - Switching to `Trace` disables all 6 `[data-body]` buttons (`main.js:188`) and renders Specimen (`body = 2`, `main.js:158`), but leaves whatever previous species button (`goal.body`) marked `aria-pressed="true"`.
7. **Undocumented two-hand tilt control (`hands.js:36`, `ride.js:39, 46`, `main.js:77, 157-158`)**
   - Tilting the line between two hands controls audio filter cutoff (`±0.30`), body twist (`±1.1`), and metal lamp rotation (`±0.8`), yet neither `README.md` nor `lesson.js` mentions it.
8. **Monitor initial auto-levels flash (`hands.js:13, 49`)**
   - `H.levels` initializes to `[0, 1]`, causing the monitor mirror to blow out white for the first ~10 frames until `H.levels[1]` ramps toward 255.
9. **`serve.py` browser launch before bind (`serve.py:16-17`)**
   - Calls `webbrowser.open('http://localhost:8000')` before binding `ThreadingHTTPServer(('127.0.0.1', 8000))`, opening a broken/wrong tab if port 8000 is already occupied.

---

## 7. Extensible Features: Sound & Visual Opportunities

Every proposal below builds directly on verified seams in `vj-003-scyphozoa/` and respects its dark-field scientific-plate / Berlin-Detroit dub-techno aesthetic.

### 7.1 Sound Extensions

| # | Feature | Existing Code Seams | Aesthetic Fit & Details | Impact / Effort |
| --- | --- | --- | --- | --- |
| **S1** | **Species-Coupled Sonic Profiles (6 Animal Voices)** | `main.js:12-18` (`BODY`), `sound.js:15-20` (`MIX`, `HUM`, `STAB`), `sound.js:71-78` (`kit`), `sound.js:85-86` (`RATIO`) | Currently all 6 species share the exact same sound for a given visual mode. Give each animal subtle harmonic/timbral DNA: *Aurelia* (glassy high-harmonic hum), *Corona* (sub-heavy fleshy rumble + resonant hum LP), *Specimen* (clinical dry clicks), *Alarm* (19-segment pitched bioluminescent rim pings synced to `uStep19`), *Chrysaora* (wider detuned minor-9th chord + dense arc crackle), *Phyllorhiza* (filtered metallic FM ticks + deeper room). | **Very High / Medium** |
| **S2** | **Unlock Unused Hand DOFs for Expressive Synthesis** | `hands.js:27-33` (`h.x`, `h.y`, `h.size`, `h.p`), `ride.js:20` (`h.v`), `sound.js:170-171, 184-186` (`S.zap`, `S.stab`, `arcP.pan`) | Wire single-hand `h.x` → stereo pan (`c.pan`, already wired to `arcP.pan` at `sound.js:186`, extend to chord/ticks); `h.size` (camera proximity) → dry/room depth (`near.gain` vs `roomOut.gain`); `h.y` → filter resonance (`f1.Q`/`humF.Q`) or chord harmonic tension; wrist roll → tape wow depth (`wd.gain`); fast flick (`h.v > thresh`) → beat-quantized `S.stab()` (currently dead!) + `S.zap(v, pan)` + canal lightning `strike()`. | **Very High / Low-Med** |
| **S3** | **Playable External Audio Dub-FX Bus (`Load track` / `Line in`)** | `main.js:98-105`, `sound.js:40, 187-193` (`extIn`, `send`, `tone`, `steps`) | Route `extIn` through an optional FX send into `tone`/`tone2`, `steps`, `send` (tape echo), and `roomIn` (and through `dry.gain` for Blackout!). Turns `Load track` from a passive visualizer into a live hand-controlled dub-FX deck over any song. | **High / Low** |
| **S4** | **True Decimating Bitcrusher + Safe Dub Tape Freeze** | `sound.js:35-36` (`steps`), `sound.js:41, 190-191` (`tape`) | Replace/supplement amplitude-only `steps` with an `AudioWorklet` sample-and-hold decimator tied to `ASCII`; add a soft-limited tape-feedback ceiling (or dedicated "Hold Echo / Dub Throw" latch) so high echo swells cleanly without runaway infinite howl on Pause/Blackout. | **Medium-High / Medium** |
| **S5** | **19-Segment Rim Sequencer & Chord Progression Modulation** | `sound.js:76, 156-161` (`S.score`, `S.key`) | Expose subtle harmonic drift beyond the fixed `8/9` bar-6/7 shift (e.g., per-individual modal scale seeded by `S.seed`, or finger-spread shifting chord inversion) and allow mouse-click angle on the bell rim to directly accent/mutate the corresponding 19-segment click (`seg`). | **Medium / Low** |

### 7.2 Visual Extensions

| # | Feature | Existing Code Seams | Aesthetic Fit & Details | Impact / Effort |
| --- | --- | --- | --- | --- |
| **V1** | **Activate Dormant Cross-Species Morphing & Polar Node Lattice** | `body.js:58-59, 86, 162-165, 338, 343`, `main.js:158` (`uFA`, `uFB`, `uFront`, `s.mix`, `uLay = 2`, `uDiv`, `uSpin`) | Zero new GLSL required! Sweep `uFront` (`0 → 1`) and `s.mix` during species changes so the new jellyfish physically grows outward across a luminous biological seam (`body.js:86`) while tentacles/veils cross-morph. Expose `uLay = 2` as an 8th reading (**Polar**) and wire `uDiv` (golden-angle divergence) & `uSpin` (feedback swirl) to `play.tilt` / `env.chord`. | **Very High / Low** |
| **V2** | **Spectral `S.ear` Audio-Visual Micro-Reactivity** | `sound.js:33` (`S.ear`), `body.js:60-66` (`packet`), `screen.js:84` (`uHum` standing wave) | Read 4 logarithmic bands (sub, low-mid, upper-mid, air) from the already-wired `S.ear` `AnalyserNode`. Drive bioluminescent packet velocity (`uFlow`), micro-membrane turbulence (`uNoise`), and Metal Bessel standing-wave mode order (`screen.js:84`) continuously from the full mix (including reverb tails and tape echoes), not just discrete triggers. | **High / Low** |
| **V3** | **Optional Direct Hand-Field & Liquid Metal Coupling ("Touch / Current")** | `hands.js:32` (`h.x`, `h.y`, `h.size`), `gel.js:36-56`, `body.js:68-74` (`flow`), `screen.js:31-36` (`uDrop`), `main.js:158` (`tilt`, `pan`, `zoom`) | Keep default "hands as knobs" intact, and add an opt-in **Spatial** toggle: hand `(x, y)` tilts the 3D jellyfish (`tiltTo`, currently mouse-only), hand proximity (`h.size`) modulates `zoom`, and hand velocity injects real-time wave drops (`uDrop`) into the Metal ripple solver and fluid vortices into `body.js:flow()`. | **High / Medium** |
| **V4** | **Restrained Scientific-Plate Color & Halation Modes** | `screen.js:125-129` (`PRINT`), `body.js:224, 228` | Extend `Negative / Positive` with 2–3 authentic scientific print stocks: **Cyanotype** (Prussian blue/cream), **Dark-Field Bioluminescence** (cold cyan-violet glow on obsidian with subtle chromatic dispersion on `TEAR`), and **Amber Oscilloscope / Riso Red** — preserving the tactile printed-paper aesthetic. | **Medium-High / Low** |
| **V5** | **Rendering Pipeline Modernization (60–120 fps High-DPI)** | `screen.js:96-123, 203`, `body.js:59`, `fields.js`, `gel.js` | Eliminate the 76–95 taps/px `PRINT` bottleneck (compute cell luminance from a 1-tap downsampled/mipmapped `T.light` instead of 3× 16-tap `soft()`), short-circuit `body.js:F()` when `uFront < 0`, warm-start `FILM` Jacobi (80 → ~16 passes), deduplicate `Math.sqrt` in `gel.js`, and move `fields.js` Canvas baking to an `OffscreenCanvas` worker. Frees massive GPU/CPU headroom for Retina rendering and eliminates startup/reseed hitches. | **Very High / Medium** |

### 7.3 Cross-Modal & Live Performance Extensions

| # | Feature | Existing Code Seams | Aesthetic Fit & Details | Impact / Effort |
| --- | --- | --- | --- | --- |
| **X1** | **Smoothness Overhaul & Quantize-OFF Parity** | `hands.js`, `ride.js`, `sound.js:180-193`, `main.js:122-154` | Replace the ±0.22 `A.colour` cliff with a continuous soft deadband; use handedness-aware matching in `hands.js`; freeze `h.v` or clear `h.shut` on stale-hand timeout; fix `put()` surfacing ramp, `wet.gain` stuck bug, `S.tap` visual/audio smoothing (e.g. dual-tap crossfade delay instead of playhead-reversing pitch jump!), and `Quantize OFF` 3D fist protection. | **Very High / Low-Med** |
| **X2** | **Dual-Screen VJ Output & Loop Recording** | `main.js`, `index.html`, `sound.js` | Add a clean **Projector Output** pop-out window (synced via `BroadcastChannel` or canvas `captureStream()`) with zero HUD/panel chrome, plus one-click WebM capture combining `#view.captureStream()` and `ctx.createMediaStreamDestination()`. | **High / Medium** |
| **X3** | **Web MIDI In/Out & Scene Snapshots** | `main.js:26, 204`, `ride.js`, `sound.js` | Map `ride` outputs (`force`, `colour`, `apart`, `tilt`, `deep`) and beat clock to Web MIDI CC/Clock out (turning webcam hands into a MIDI controller for external gear) and allow MIDI controllers to drive all 7 knobs + quantized scene snapshots when performing without a camera. | **Medium-High / Medium** |

---

## 8. Prioritized Roadmap Candidates (Ready for `/grill-with-docs`)

### Phase 1 — Correctness, Smoothness & Audio Hygiene (High Impact, Low Effort)
1. **Fix audio glitches & state bugs (`sound.js`, `main.js`):**
   - Replace `setValueAtTime` snaps on `pump.gain`, `upper.gain`, and `stab.gain` with `cancelAndHoldAtTime` / short 3–5 ms ramps; crossfade `rumSrc` and stop it on `setMains`.
   - Fix `put()` 4th-argument bug on `surface(t)` (`sound.js:180, 191`), restore `wet.gain` when toggling Quantize off, clamp `tape` effective feedback < 1 (or mute `wet.gain` on Pause/Blackout), and route `extIn` through `dry.gain` (or master cut).
   - Drain/drop stale `S.events` while `document.hidden` (`main.js:72, 80`); preserve `S.bar` on Spacebar pause/resume; allow re-enabling `form = true` in UI.
   - Normalize procedural buffer IIR coefficients by `ctx.sampleRate` (`sound.js:43-75`) and make `listen()` onset detection `dt`-independent (`main.js:90-94`).
2. **Fix hand-tracking & gesture smoothness (`hands.js`, `ride.js`, `main.js`):**
   - Continuous deadband for `A.colour` (`ride.js:38`); smooth `S.tap` visual echo and tame `tape[0]` delay-time jump (`τ` or crossfaded dual-tap) to eliminate backward-tape artifacts.
   - Handedness-aware + velocity-predicted tracking match in `hands.js:18-24`; initialize new hands from first frame; smooth 3D `worldLandmarks`; drop `h.shut` immediately when hand stops being detected (no 320 ms ghost-fist).
   - Bring `Quantize OFF` to parity (3D `h.shut`, `age > .12`, `dt`-independent smoothing, hand-leave hold); separate manual slider edits from `ride.away > 15` auto-centering; relax 26 ms pump gate to allow 60 Hz tracking when GPU inference `< 12 ms`.
   - Fix `hand/worker.js` GPU fallback `finder.close()` leak & `H.start`/`H.stop` async race; fix `lesson.js` Step 1/2 `hold()` reset and Step 3 two-bar floor / suspended-audio trap.

### Phase 2 — Performance & Zero-Shader-Cost Feature Unlocks (High Impact, Low–Medium Effort)
3. **Eliminate rendering bottlenecks (`screen.js`, `body.js`, `fields.js`, `gel.js`):**
   - Decouple ASCII cell-luminance read from 16-tap `soft()` blur in `PRINT` (cutting ~76 taps/px to ~20); short-circuit `body.js:F()` when `uFront < 0`; warm-start Metal `FILM` Jacobi solver; cache `r` across `gel.js` neighbor loops; evict old seeds from `Fields.nets`; fix `E.body.lite` and allow `scale` recovery; add `webglcontextlost` handling; move `fields.js` baking to an `OffscreenCanvas` worker.
4. **Activate dormant visual & sonic seams (`body.js`, `main.js`, `sound.js`):**
   - Wire radial cross-species morphing (`uFront` + `s.mix` + seam), `uLay = 2` (**Polar** reading), `uDiv`, and `uSpin`.
   - Wire `S.ear` spectral bands into `uFlow`/`uNoise`/Metal standing-wave modes.
   - Route `Load track` optionally into the dub-FX bus (`tone`, `steps`, `send`, `roomIn`).

### Phase 3 — Expressive Instrument Depth (High Impact, Medium Effort)
5. **Species-coupled sound design & expanded hand DOFs:**
   - Give each of the 6 jellyfish species distinct harmonic/percussive character in `sound.js`.
   - Map `h.x`, `h.y`, `h.size`, wrist roll, and flick velocity (`h.v`) to stereo pan (`c.pan`), room depth, filter resonance, `S.stab()`/`S.zap()`/`strike()`, and opt-in **Spatial** hand-to-water/metal coupling.
   - Document two-hand tilt in `README.md` and `lesson.js`; add scientific print palettes (Cyanotype, Bioluminescent Dark-Field) and projector pop-out / Web MIDI I/O.
