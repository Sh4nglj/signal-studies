"""Chase: the touch mode of Knock, its sprites and its desktop previews.

When the screen is pressed, the hand comes out of the dark towards the pen,
hesitant and curious, then follows it, sticking and slipping a little behind,
and presses back from behind the membrane. Held on one spot, it opens and lays
its palm on the glass and rubs. When the pen leaves, it waits, then withdraws, awkward.

The board cannot render the hand, so this file pre-renders its blurred shadow
(assets/hand.bin): the knocking pose at a range of distances from the
membrane, anchored at the index fingertip; the hand unfolding; the flat palm
at a range of distances, anchored at its centre; with skin depth maps for the
open hand, so the board can press the membrane into its shape. Everything
else is simulated on the board, in src/chase_core.cpp: the hand's behaviour,
the membrane and the pressure memory. tools/chase_host.cpp runs that same code on the desktop
with a scripted pen, and --host turns what it films into a GIF.
"""

import argparse
from pathlib import Path
import struct

import numpy as np
from PIL import ImageDraw

from choreography import DISTANCE, FLAT, PALM, POINT, SCALE, ease
from raster import Camera, rasterize, tube
from render import display_image, pool, shadow
from rig import Hand, axis_angle, placement

ROOT = Path(__file__).resolve().parents[1]
WIDTH, HEIGHT = 240, 320

# ---------------------------------------------------------------- sprites
# Three sets. The knocking hand by the signed distance from its fingertip to
# the membrane, in mm (negative presses the membrane out by that much); the
# hand unfolding into a flat palm, just off the glass; and the flat palm by its
# distance, anchored at the palm centre. Neighbouring sets meet in one same
# picture, so the board can switch between them unseen.
FINGER, OPENING, PALM_SET = 0, 1, 2
GAPS = [450, 330, 240, 170, 120, 85, 58, 40, 27, 18, 12, 8, 5, 3, 1.5, 0, -4, -8]
OPENNESS = [0, 0.2, 0.4, 0.6, 0.8, 1.0]
OPEN_GAP = 1.5                               # mm: it unfolds with its fingertip just off the glass
PALM_GAPS = [300, 120, 60, 30, 15, 8, 4, 1.5, 0, -4, -8]
LEFT, RIGHT, UP, DOWN = 160, 64, 48, 256     # finger sprites around the fingertip, 1x px
REACH = 240, 320                             # most the open hand can reach from its anchor on screen
FINGER_PITCH = 48                            # degrees: flatter than the film's knock, so the knuckles show
TIP = 32                                     # half size of the sharp window at full resolution
SHARP = 12                                   # gaps up to this keep a full-resolution tip
CELL = 8                                     # px per cell of the skin depth maps
HAND = None                                  # the rig, loaded once by render_sprites


def chase_world(hand, openness, pitch=64.0):
    """The rig posed: the knocking hand at 0 unfolding into a flat palm at 1.
    Returns its joints, the index fingertip, the palm centre and the contact
    point it is anchored at, which slides from the one to the other."""
    turn = ease(0.0, 1.0, openness)
    rotation = (axis_angle([0, 0, 1], -8 + 11 * turn) @ axis_angle([1, 0, 0], pitch + (2 - pitch) * turn)
                @ axis_angle([0, 1, 0], 12 - 12 * turn))
    angles = POINT.copy()
    for k, delay in enumerate((0.35, 0.0, 0.1, 0.2, 0.3)):
        angles[k] += (FLAT[k] - POINT[k]) * ease(delay, delay + 0.6, openness)
    world = hand.pose(placement(rotation, np.zeros(3)), angles)
    tip = hand.tip(world, "Index")
    palm = hand.point(world, "RightHand", PALM)
    return world, tip, palm, tip + (palm - tip) * turn


def palm_offset(hand, openness, gap, pitch):
    """Where the palm centre shows, in 1x px from the contact point on screen."""
    world, _, palm, contact = chase_world(hand, openness, pitch)
    camera = Camera(2, 2, SCALE, DISTANCE, supersample=1)
    z = hand.surface(world)[:, 2].max()
    at = camera.project([palm - contact + [0, 0, -gap / 1000 - z + contact[2]], [0, 0, -gap / 1000 - z + contact[2]]])
    return at[0, :2] - at[1, :2]


def chase_pose(hand, openness, pitch=64.0):
    """The knocking hand at 0 unfolding into a flat palm at 1.

    Returns the hand surface, the arm and its faces, and the contact point it
    is anchored at: the index fingertip at 0, sliding to the palm centre at 1.
    The middle, ring and little fingers uncurl one after another, the thumb last.
    """
    world, _, _, contact = chase_world(hand, openness, pitch)
    turn = ease(0.0, 1.0, openness)
    surface = hand.surface(world)
    # The forearm leaves the wrist back and down, as in the film.
    wrist, along = world[0, :3, 3], world[0, :3, 0]
    reach = (1 - turn) * np.array([-0.15, -0.42, -0.90]) + turn * np.array([-0.20, -0.66, -0.72])
    reach /= np.linalg.norm(reach)
    elbow = wrist + 0.27 * reach
    shoulder = elbow + 0.29 * np.array([-0.30, 0.30, -0.90]) / np.linalg.norm([-0.30, 0.30, -0.90])
    s = np.linspace(0, 1, 9)[:, None]
    forearm = wrist + 0.012 * along + s * (elbow - wrist - 0.012 * along)
    upper = elbow + s[1:] * (shoulder - elbow)
    points = np.concatenate([forearm, upper])
    radii = np.concatenate([0.024 + 0.012 * np.sin(np.pi * 0.5 * s.ravel()) ** 0.7,
                            0.037 + 0.012 * s[1:].ravel()])
    arm, arm_faces = tube(points, radii)
    return surface, arm, arm_faces, contact


def deepen(dark):
    """Darker mid-tones, so the hand reads through the fog; prints stay as they are."""
    return dark + 0.7 * dark * np.clip(0.88 - dark, 0, None)


def view(camera, pose, gap):
    """Darkness at 1x, and skin depth behind its nearest point at 2x (mm, inf where none)."""
    surface, arm, arm_faces, contact = pose
    faces = np.concatenate([HAND.faces, arm_faces + len(surface)])
    offset = np.array([-contact[0], -contact[1], -gap / 1000 - surface[:, 2].max()])
    depth, _ = rasterize(camera, np.concatenate([surface, arm]) + offset, faces)
    # The flat membrane sits at z = 0 and wraps any skin pushed past it.
    dark = deepen(shadow(np.maximum(-depth, 0)))
    skin = np.where(np.isfinite(depth), -depth * 1000 - gap, np.inf)
    return dark, skin


def depth_map(skin):
    """Nearest skin in each 8 px cell, in quarter millimetres; 255 where none or deeper than 63 mm."""
    h, w = skin.shape
    cells = skin.reshape(h // (2 * CELL), 2 * CELL, w // (2 * CELL), 2 * CELL).min((1, 3))
    return np.where(np.isfinite(cells), np.clip(np.rint(cells * 4), 0, 254), 255).astype(np.uint8)


def render_sprites():
    """All three sets, each sprite with its anchor, scale and maps."""
    global HAND
    HAND = Hand()
    sprites = []
    # Finger: as before, a fixed frame around the fingertip.
    width, height = 2 * max(LEFT, RIGHT), 2 * max(UP, DOWN)
    camera = Camera(width, height, SCALE, DISTANCE, supersample=2)
    pose = chase_pose(HAND, 0, FINGER_PITCH)
    cx, cy = width // 2, height // 2
    for gap in GAPS:
        dark, _ = view(camera, pose, gap)
        crop = dark[cy - UP:cy + DOWN, cx - LEFT:cx + RIGHT]
        scale = 2 if gap <= 60 else 4
        sprite = dict(set=FINGER, key=gap, scale=scale, left=LEFT, up=UP, image=pool(crop, scale),
                      palm=palm_offset(HAND, 0, gap, FINGER_PITCH))
        if gap <= SHARP:
            sprite["tip"] = dark[cy - TIP:cy + TIP, cx - TIP:cx + TIP]
        sprites.append(sprite)
        print(f"finger {gap:6.1f} mm, peak darkness {crop.max():.2f}", flush=True)

    # Opening and palm: framed around all they cover, within what the screen can show.
    width, height = 2 * REACH[0], 2 * REACH[1]
    camera = Camera(width, height, SCALE, DISTANCE, supersample=2)
    views = [(OPENING, p, chase_pose(HAND, p, FINGER_PITCH), OPEN_GAP) for p in OPENNESS]
    palm = chase_pose(HAND, 1, FINGER_PITCH)
    views += [(PALM_SET, gap, palm, gap) for gap in PALM_GAPS]
    rendered = [(kind, key, *view(camera, pose, gap)) for kind, key, pose, gap in views]
    seen = np.zeros((height, width), bool)
    for _, _, dark, _ in rendered:
        seen |= dark > 2 / 255
    ys, xs = np.nonzero(seen)
    # Edges on multiples of the depth cell, so maps and images share a grid at every scale.
    x0, x1 = xs.min() // CELL * CELL, -(-(xs.max() + 1) // CELL) * CELL
    y0, y1 = ys.min() // CELL * CELL, -(-(ys.max() + 1) // CELL) * CELL
    palm_depth = None
    for kind, key, dark, skin in rendered:
        crop = dark[y0:y1, x0:x1]
        near = kind == OPENING or key <= 15
        scale = 2 if near else 4
        sprite = dict(set=kind, key=key, scale=scale, left=width // 2 - x0, up=height // 2 - y0,
                      image=pool(crop, scale), palm=palm_offsets(kind, key))
        if kind == OPENING and key == 0:
            sprite["tip"] = dark[height // 2 - TIP:height // 2 + TIP, width // 2 - TIP:width // 2 + TIP]
        if near:
            maps = depth_map(skin[2 * y0:2 * y1, 2 * x0:2 * x1])
            if kind == PALM_SET:
                # The flat palm keeps one shape at every distance.
                palm_depth = maps if palm_depth is None else palm_depth
                maps = palm_depth
            sprite["depth"] = maps
        sprites.append(sprite)
        label = "opening" if kind == OPENING else "palm"
        print(f"{label} {key:6.1f}, peak darkness {crop.max():.2f}, {crop.shape[1]}x{crop.shape[0]} px", flush=True)
    return sprites


def palm_offsets(kind, key):
    """palm_offset for a sprite of the opening or palm set."""
    return palm_offset(HAND, key, OPEN_GAP, FINGER_PITCH) if kind == OPENING else palm_offset(HAND, 1, key, FINGER_PITCH)


def save_sprites(sprites, path):
    """Uncompressed, so the board reads it in place from flash.

    "KHN2", count, tip half size, depth cell size, three spare u16. Then per
    sprite 32 bytes: key (gap in 0.1 mm, or openness in 0.001), set, scale,
    width, height, the anchor's position in the image at 1x (left, up), the
    offsets of its image, tip window and depth map from the start of the file
    (0 when absent), the depth map's width and height, and where the palm
    centre shows from the anchor, in quarter pixels at 1x.
    Darkness is one byte, 0..255; depth is in 0.25 mm, 255 where there is no skin.
    """
    quantize = lambda a: np.clip(np.rint(a * 255), 0, 255).astype(np.uint8).tobytes()
    start = 16 + 32 * len(sprites)
    table, payload, shared = [], bytearray(), {}
    for s in sprites:
        h, w = s["image"].shape
        image = start + len(payload)
        payload += quantize(s["image"])
        tip = depth = 0
        if "tip" in s:
            tip = start + len(payload)
            payload += quantize(s["tip"])
        dh = dw = 0
        if "depth" in s:
            maps = s["depth"]
            dh, dw = maps.shape
            depth = shared.get(id(maps))
            if depth is None:
                depth = shared[id(maps)] = start + len(payload)
                payload += maps.tobytes()
        key = int(round(s["key"] * (10 if s["set"] != OPENING else 1000)))
        palm = np.rint(np.asarray(s["palm"]) * 4).astype(int)
        table.append(struct.pack("<hBBHHhhIIIHHhh", key, s["set"], s["scale"], w, h, s["left"], s["up"],
                                 image, tip, depth, dw, dh, *palm))
    header = b"KHN2" + struct.pack("<HHHHHH", len(sprites), TIP, CELL, 0, 0, 0)
    path.write_bytes(header + b"".join(table) + bytes(payload))
    return path.stat().st_size


def patch_palm_offsets(path):
    global HAND
    HAND = Hand()
    data = bytearray(path.read_bytes())
    count = struct.unpack_from("<H", data, 4)[0]
    for i in range(count):
        entry = 16 + 32 * i
        key, kind = struct.unpack_from("<hB", data, entry)
        value = key / (1000 if kind == OPENING else 10)
        palm = palm_offset(HAND, 0, value, FINGER_PITCH) if kind == FINGER else palm_offsets(kind, value)
        struct.pack_into("<hh", data, entry + 28, *np.rint(np.asarray(palm) * 4).astype(int))
        print(f"set {kind} key {value:6.1f}: palm at {palm[0]:6.1f}, {palm[1]:6.1f} px")
    path.write_bytes(bytes(data))


# ---------------------------------------------------------- the desktop run
def smooth(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


def scripted_pen(t):
    """A pen session, as in tools/chase_host.cpp: hold while it comes; drag
    slow, then fast; hold until it opens and rubs; drift a little, then pull
    away fast; lift. Touch and lift while it is still coming. Hold again until
    it opens, lift, and call the palm back as it leaves."""
    path = [(1.5, (150, 112)), (6.0, (150, 112)), (7.3, (96, 170)), (7.8, (178, 232)), (18.0, (178, 232)),
            (19.5, (188, 214)), (19.8, (110, 120)), (23.0, (110, 120)),
            (25.0, (112, 96)), (26.1, (112, 96)),
            (26.5, (162, 178)), (28.0, (162, 178)), (29.2, (120, 150)), (38.5, (120, 150)),
            (41.0, (132, 176)), (44.0, (132, 176))]
    if not (1.5 <= t < 23.0 or 25.0 <= t < 26.1 or 26.5 <= t < 38.5 or 41.0 <= t < 44.0):
        return None
    for (t0, a), (t1, b) in zip(path, path[1:]):
        if t < t1:
            s = smooth((t - t0) / (t1 - t0))
            return a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s


def host_gif(frames, path, pen=True, fps=25):
    """GIF from the screens filmed by tools/chase_host.cpp, the board's own code.
    With pen, a red ring marks where the scripted pen is down."""
    data = np.fromfile(frames, np.uint8).reshape(-1, HEIGHT, WIDTH)
    images = []
    for i, film in enumerate(data):
        image = display_image(film).convert("RGB")
        raw = scripted_pen(i / fps) if pen else None
        if raw is not None:
            draw = ImageDraw.Draw(image)
            draw.ellipse([raw[0] - 4, raw[1] - 4, raw[0] + 4, raw[1] + 4], outline=(255, 64, 32), width=2)
        images.append(image)
    images[0].save(path, save_all=True, append_images=images[1:], duration=round(1000 / fps), loop=0)
    print(f"{len(images)} frames to {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sprites", action="store_true", help="Render assets/hand.bin")
    parser.add_argument("--host", type=Path, nargs=2, metavar=("FRAMES", "GIF"),
                        help="Turn frames filmed by tools/chase_host.cpp into a GIF")
    parser.add_argument("--idle", action="store_true", help="With --host: the run was idle, mark no pen")
    parser.add_argument("--palm-offsets", action="store_true",
                        help="Write the palm offsets into an existing assets/hand.bin, without rendering")
    args = parser.parse_args()
    target = ROOT / "assets" / "hand.bin"
    if args.sprites:
        size = save_sprites(render_sprites(), target)
        print(f"hand.bin {size:,} bytes")
    if args.palm_offsets:
        patch_palm_offsets(target)
    if args.host:
        host_gif(*args.host, pen=not args.idle)


if __name__ == "__main__":
    main()
