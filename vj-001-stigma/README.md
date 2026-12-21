# VJ-001 / Stigma

[Signal Studies](../) · Fold · Colony · Carbon

A browser instrument for performing with three images and a sound source. Trace a seam in fabric, move through a cluster of spores, or isolate a single carbon ring. The camera can stay still while the image reacts to sound.

![Fold in monochrome, Colony in red and black, Carbon in blue and white](preview.jpg)

## Play

Serve this folder over HTTP. With Python 3 installed, run the following command from the repository root.

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open [localhost:8000/vj-001-stigma/](http://localhost:8000/vj-001-stigma/) and press **Space** to play *Incision*, a one-minute, 128 BPM loop. The instrument uses relative paths and runs without a build step or external dependencies.

- **Import audio** opens a local track. Dropping a file onto the page works too.
- **Live input** takes a microphone or audio interface. Use localhost or HTTPS and grant microphone access. The page keeps live monitoring muted to prevent feedback.
- **Tap** sets the tempo. Tap four times, or type a BPM. Click the BPM label to resume automatic detection.
- **Auto** follows the built-in 32-bar sequence. Select a scene to stay with it.

## Frame a shot

1. Pick **Fold**, **Colony** or **Carbon**. Choose **Crop** and draw a rectangle on the canvas. The frame keeps the 16:9 output ratio.
2. Drag to move. Scroll or pinch at a point to zoom from 0.35× to 16×. On larger screens, click the source navigator to move to another detail.
3. **Hold** locks the camera onto a point in the moving material. Framing by hand engages it automatically. Turn it off to return to camera motion. The reset icon beside Hold restores the camera and texture.
4. Select a background under **Over**. Lower **Opacity** to mix the foreground with black, white or another moving source. **Blur** softens the foreground. **Roughness** adds uneven grain and edge displacement.
5. Pick **Mono**, **Blue / White** or **Red / Black**, or click either swatch for a custom color. **Invert** swaps the light and dark endpoints. Black and white background mattes stay neutral.

**Pulse** scales the audio response. **Glitch** shifts horizontal strips from recent frames. **ASCII** blends in a small bitmap glyph atlas. These controls are independent of the camera.

## Perform and record

Click an empty slot under **Shots** to store a camera position, texture, palette and effect settings. Click a thumbnail or press its key to recall the shot. An asterisk marks unsaved changes. Use the disk icon to update the selected shot, or the bin to clear it.

With at least two shots, choose a duration of 1, 2, 4, 8 or 16 bars and enable **Loop**. During playback, cuts follow the tempo in Q, W, E, R order, skipping empty slots. Changing the look or selecting a shot takes over from the loop. The transport loop button repeats the audio separately.

Shots are stored in this browser for this site address. Open **Controls** with the question mark and choose **Export shots** to take a JSON file to another browser or deployment. Use **Import shots** at the destination. The file contains settings and small previews. Audio stays on the device.

The monitor icon opens a clean projection window on desktop. Double-click that window for fullscreen. Press **REC** to start a take and press it again to download the composited video with audio. Keep the tab active. The browser determines the available recording format, usually WebM or MP4. Projected and recorded frames exclude editor controls and crop guides.

| Key | Action |
| --- | --- |
| Space | Play or pause, or stop live input |
| 1 / 2 / 3 | Fold / Colony / Carbon |
| A | Automatic sequence |
| Q / W / E / R | Recall a stored shot |
| D / X / H | Toggle editor / draw crop / hold camera |
| + / − | Zoom in / out |
| Arrow keys | Pan when the canvas has focus. Hold Shift for a larger step |
| C / I | Cycle palette / invert |
| G | Hold for a glitch burst |
| B | Toggle blackout |
| T | Tap tempo |
| F / Esc | Enter or exit fullscreen |
| ? | Controls and shot files |

## Source

| File | Purpose |
| --- | --- |
| `index.html`, `live.css` | Controls, responsive layout, media paths and demo waveform |
| `engine.js` | Noise fields, material coordinates, strands, particles, image layers and color mapping |
| `framing.js` | Camera gestures, navigator, saved shots and beat-based sequencing |
| `sound.js` | Frequency bands, low-frequency attacks and tempo estimation |
| `live.js` | Audio graph, playback, projection and capture |

The renderer reads the three JPEGs at their original dimensions. Fold uses 800 × 450, Colony 700 × 700 and Carbon 736 × 554. The seam and ring coordinates in `engine.js` are tied to these images. Update the coordinates as well as the files if you substitute new material. The recorded frames are opaque composites.
