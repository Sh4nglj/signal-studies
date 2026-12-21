# VJ-002 / Possession

An interactive study for a 240 × 320 ESP32 display. A hand approaches from behind a translucent membrane, presses against it, follows the trace of a stylus, and recedes into the fog.

![Possession — contact sheet](preview/contact-sheet.webp)

[Film loop](preview/film.mp4) · [Render study](preview/study.mp4) · [Touch study](preview/chase.mp4) · [Detailed notes in Chinese](README.zh-CN.md)

## Two modes

- **Film.** A 17-second, 255-frame silent loop at a target of 15 fps. The hand taps three times, opens, presses into the membrane, then lets go. The distortion and pressure marks slowly settle.
- **Touch.** A finger or stylus draws the hand out of the fog. It hesitates, pursues the point of contact, and holds on. After five seconds of stillness it opens its palm. Moving away forces it to detach; lifting the stylus lets it sink back into the fog. When left alone, it occasionally approaches on its own.

Press **BOOT** to switch modes. The selected mode is remembered across power cycles. Both modes run offline, without audio or a prism.

## Hardware

ESP32-2432S028R (CYD), 240 × 320 resistive touchscreen, and a USB data cable. The firmware supports ILI9341 and ST7789 display variants. All three assets needed by the firmware are included.

With PlatformIO installed, run from this directory:

```sh
pio device list
pio run -e cyd_ili9341
pio run -e cyd_ili9341 -t upload
```

For an ST7789 display, use `cyd_st7789` instead. Select the actual serial port with `--upload-port` if necessary. Uploading replaces the firmware on the board.

The ILI9341 settings use a 20 MHz SPI transfer and orientation register value `0x00` from the original AITRIP board. If an ordinary CYD appears mirrored, change the orientation value to `0x48` in [src/main.cpp](src/main.cpp).

Entering touch mode for the first time may prompt for four-point calibration. Hold the screen while pressing RST to recalibrate. The existing firmware preference namespace is retained for compatibility with previously saved calibration and mode settings.

## Image and motion

The hand is a subdivided, articulated mesh derived from Rocketbox. Depth-dependent diffusion gives the image its frosted-glass appearance. A damped membrane deforms around the hand, with a slow pressure memory and a hidden grid of points that appear under contact and fade after release.

For the film, the renderer stores a grayscale modulation of the fixed glass texture. Frames are predicted and zlib-compressed, then decoded directly on the ESP32. The interaction uses pre-rendered hand shadows at a range of distances and poses, mixed in real time. A skin-depth map shapes the membrane under the palm. Hand behavior, pressure, and membrane dynamics are calculated on the device; only changed screen tiles are transmitted, with rendering and display updates running on separate cores.

## Desktop simulation

The interaction core can also run on a computer. With a C++17 compiler and Python 3.12:

```sh
python -m pip install numpy scipy Pillow
g++ -O2 -std=c++17 -o chase_host tools/chase_host.cpp
./chase_host assets/hand.bin frames.raw 56
python tools/chase.py --host frames.raw preview/chase.gif
```

On Windows, use a C++ compiler such as Zig (`python -m pip install ziglang`, then `python -m ziglang c++` in place of `g++`), name the executable `chase_host.exe`, and invoke it with `./chase_host.exe`.

The host runs a scripted 56-second touch sequence and records the simulated screen. Add `idle` for autonomous motion, `check` to compare tile updates against a full redraw, or `log` for state transitions. The host estimates device performance; its timings are not physical-board measurements.

## Rendering and source

```sh
python tools/render.py --still 3.5 9.6 11.2 --preview stills.png
python tools/render.py --preview preview/knock.gif --study preview/knock-study.gif
python tools/chase.py --sprites
```

The second command regenerates the film, glass texture and original GIF previews. The third rebuilds the hand sprites. The repository includes compact MP4 versions of the original previews; the supplied firmware assets are unchanged.

| File | Purpose |
| --- | --- |
| `src/main.cpp` | Display, film playback, touch input and calibration |
| `src/chase_core.cpp` | Interaction, hand motion, membrane and incremental rendering |
| `tools/rig.py` | Hand mesh and joints |
| `tools/choreography.py` | Movement and contact choreography |
| `tools/membrane.py` | Membrane mechanics |
| `tools/render.py` | Depth diffusion, film rendering and encoding |
| `tools/chase.py` | Hand sprites and touch preview |
| `assets/` | Embedded film, glass texture, hand sprites and mesh data |

## Credits

Depth diffusion inspired by Depth Buffer Studio / JY8627 ([still image](https://www.youtube.com/watch?v=6A0JxZXtb-8&t=230s), [animation](https://www.youtube.com/watch?v=X4nray8BM1U&t=227s)).

Hand geometry and skeletal data are derived from [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox), via [Avatar Studio](https://github.com/memoriesrohit/avatar-studio). See [assets/NOTICE.txt](assets/NOTICE.txt) for the source revision and MIT notices.
