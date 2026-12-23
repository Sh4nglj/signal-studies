# VJ-003 / Scyphozoa

[Signal Studies](../) · Six jellyfish, seven ways of reading them

A jellyfish seen from above, played by hand in front of a camera. The hand never enters the picture. It only turns values, and everything it changes lands on the beat.

![Aurelia as film, Specimen as a spiral of dots, Chrysaora as film](preview.jpg)

## Play

**[Open it in the browser](https://youwyouw.github.io/signal-studies/vj-003-scyphozoa/)**

**Tutorial** shows six gestures one by one and moves on once the camera has seen you do each of them. **Start** goes straight in. A laptop with Chrome, Edge or Safari works best. Turn the sound on.

Camera frames are read on your own device and thrown away. The piece also runs without a camera: the control bar has a slider for everything the hand does.

| Hand | What it does |
| --- | --- |
| Thumb to index finger | How hard it plays |
| Palm to the camera | Crisp and high |
| Back of the hand | Heavy kick and noise |
| Fist, held | The music goes under |
| Hand open again | It comes back on the beat |
| Two hands apart | Longer echo |
| Two fists, then both open | Another picture |

| Key | Action |
| --- | --- |
| 1 to 6 | Aurelia, Corona, Specimen, Alarm, Chrysaora, Phyllorhiza |
| Q W E R T Y U | Film, rays, rings, spiral, matrix, trace, metal |
| X | Another picture at random |
| D | Hold to go under |
| I | Negative or positive |
| G | Hold for a glitch burst |
| A | Automatic sequence |
| M / F / H | Mute / full screen / hide the controls |
| Space | Pause |

## Run locally

```sh
python serve.py
```

It opens [localhost:8000](http://localhost:8000). There is no build step and nothing to install besides Python. The camera needs localhost or HTTPS, so opening `index.html` directly is not enough.

## Source

| File | Purpose |
| --- | --- |
| `index.html` | Cover, control bar and styles |
| `main.js` | Joins picture, sound, hands and controls |
| `sound.js` | Everything you hear, made on the spot from a mains hum, clicks, noise and one chord |
| `hands.js`, `ride.js` | Read the camera, then calm the hand before it reaches the sound |
| `lesson.js`, `lines.js` | The tutorial and its drawn hands |
| `body.js`, `fields.js` | The six animals and their patterns |
| `gel.js` | The liquid metal |
| `screen.js` | Grain, characters, echo layers and torn scan lines |
| `hand/` | MediaPipe hand tracking |

Pitch and tempo both come from the wall socket. At 60 Hz the piece runs at 128.57 BPM, at 50 Hz it runs at 125. The rim of the animal has 19 segments and each owns one click, so that loop only meets the bar again after 19 bars.

Typeface, hand tracking and hand model are credited in [NOTICE.txt](NOTICE.txt).
