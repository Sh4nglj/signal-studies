"""Render Knock: a hand behind a frosted, gridded membrane, for the CYD.

Each frame stores one byte per pixel. The board multiplies the fixed glass
plate by value / 128, so 128 leaves the glass unchanged, lower values are
shadow and printed ink, higher values are sheen on the stretched membrane.
Values move in steps of 3 around 128, finer than the panel's RGB565 can show.
Each byte is stored as its difference from the median edge predictor of its
left, upper and upper-left neighbours, then each frame is zlib-compressed.
"""

import argparse
from pathlib import Path
import struct
import time
import zlib

import numpy as np
from PIL import Image
from scipy import ndimage

from choreography import DISTANCE, HEIGHT, SCALE, SECONDS, WIDTH, ease, perform
from membrane import Membrane
from raster import Camera, rasterize
from rig import Hand

ROOT = Path(__file__).resolve().parents[1]
FPS = 15
STEP = 3
FRAMES = int(round(FPS * SECONDS))
UNITY = 128
# Shadow layers from far to near: distance behind the membrane (m), blur
# sigma (px) and darkness. Only what nearly touches resolves.
LAYERS = [(0.45, 24, 0.26), (0.22, 16, 0.38), (0.11, 10, 0.50), (0.055, 6.0, 0.61),
          (0.025, 3.4, 0.70), (0.010, 1.8, 0.77), (0.003, 0.9, 0.81)]
DOT = 8                                 # sensor dots, the only print on the sheet
INK_LIGHT, INK_PASS = 52, 0.32          # ink reflects room light and passes a little backlight
LIGHT = np.array([-0.50, 0.55, 0.67]) / np.linalg.norm([-0.50, 0.55, 0.67])


def glass_plate():
    rng = np.random.default_rng(551)
    y, x = np.mgrid[0:HEIGHT, 0:WIDTH]
    light = 74 + 132 * np.exp(-((x - 122) / 170) ** 2 - ((y - 128) / 215) ** 2)
    light -= 22 * (y / HEIGHT) ** 2 + 6 * (x / WIDTH) ** 2
    smooth = light.copy()
    for width, height, amplitude in [(9, 10, 3.3), (42, 4, 1.5), (90, 92, 1.25)]:
        texture = Image.fromarray(rng.standard_normal((height, width)).astype(np.float32))
        light += amplitude * np.asarray(texture.resize((WIDTH, HEIGHT), Image.Resampling.BICUBIC))
    return np.clip(np.rint(light), 0, 255).astype(np.uint8), smooth


PLATE, PLATE_SMOOTH = glass_plate()
_y, _x = np.mgrid[0:HEIGHT, 0:WIDTH]
BEZEL = ease(1, 7, np.minimum(np.minimum(_x, WIDTH - 1 - _x), np.minimum(_y, HEIGHT - 1 - _y)))


def pool(image, factor):
    h, w = image.shape[:2]
    return image.reshape(h // factor, factor, w // factor, factor, *image.shape[2:]).mean((1, 3))


def blur(layer, sigma):
    """Gaussian blur of a 2x layer, returned at 1x. sigma is in 1x pixels."""
    if sigma <= 2.5:
        return pool(ndimage.gaussian_filter(layer, 2 * sigma, mode="nearest"), 2)
    small = pool(layer, 2)
    if sigma <= 8:
        return ndimage.gaussian_filter(small, sigma, mode="nearest")
    tiny = ndimage.gaussian_filter(pool(small, 2), sigma / 2, mode="nearest")
    size = (small.shape[1], small.shape[0])
    return np.asarray(Image.fromarray(tiny.astype(np.float32)).resize(size, Image.Resampling.BILINEAR))


def shadow(gap):
    """Darkness at 1x from the gap (m) between skin and membrane at 2x."""
    dark = np.zeros((gap.shape[0] // 2, gap.shape[1] // 2))
    for distance, sigma, strength in LAYERS:
        dark += (strength - dark) * blur(1 - ease(0.4 * distance, distance, gap), sigma)
    # Skin on the membrane prints sharply, with a lighter rim around the print.
    contact = 1 - ease(0.0002, 0.0018, gap)
    fine, soft = blur(contact, 0.55), blur(contact, 2.4)
    penumbra = 1 - ease(0.57, 0.74, dark)
    dark *= 1 - 0.6 * np.maximum(soft - fine, 0) * penumbra
    dark += (0.88 - dark) * fine
    return dark


class Renderer:
    def __init__(self):
        self.hand = Hand()
        self.camera = Camera(WIDTH, HEIGHT, SCALE, DISTANCE, supersample=2)
        self.membrane = Membrane(WIDTH, HEIGHT, SCALE, DISTANCE)
        y2, x2 = np.mgrid[0:HEIGHT * 2, 0:WIDTH * 2]
        self.screen2 = ((x2 + 0.5) / 2, (y2 + 0.5) / 2)
        y4, x4 = np.mgrid[0:HEIGHT * 4, 0:WIDTH * 4]
        self.from4 = np.array([(y4 + 0.5) / 2 - 0.5, (x4 + 0.5) / 2 - 0.5])
        nodes_y, nodes_x = np.mgrid[0:HEIGHT // DOT, 0:WIDTH // DOT]
        self.nodes = (nodes_x * DOT + DOT / 2, nodes_y * DOT + DOT / 2)

    def stage(self, t):
        world, surface, arm, arm_faces = perform(self.hand, t)
        vertices = np.concatenate([surface, arm])
        faces = np.concatenate([self.hand.faces, arm_faces + len(surface)])
        return vertices, faces

    def frames(self, preroll=False):
        """Advance the performance and the membrane, yielding each frame's depth.

        With preroll the loop plays once unseen first, so the membrane already
        carries the end of the loop into its first frame.
        """
        previous = self.camera.project(self.stage(-1 / FPS)[0])[:, :2] / 2
        for index in range(FRAMES * (2 if preroll else 1)):
            seen = index - (FRAMES if preroll else 0)
            index = index % FRAMES
            t = index / FPS
            vertices, faces = self.stage(t)
            screen = self.camera.project(vertices)[:, :2] / 2
            velocity = (screen - previous) * FPS
            previous = screen
            depth, carried = rasterize(self.camera, vertices, faces, velocity)
            front = np.where(np.isfinite(depth), depth, -1.0)
            m = self.membrane
            cells = front.reshape(m.ny, 4, m.nx, 4).max((1, 3))
            flow = pool(carried, 4).transpose(2, 0, 1)
            m.step(cells, flow, 1 / FPS)
            if seen >= 0:
                yield index, t, depth

    def compose(self, depth):
        m = self.membrane
        x2, y2 = m.inverse(*self.screen2)
        # Sub-pixel drift is invisible but would change every printed dot in
        # every frame. Pin the sheet where it has moved less than that.
        sx2, sy2 = self.screen2
        drift = np.hypot(x2 - sx2, y2 - sy2)
        settle = ease(0.08, 0.3, drift)
        x2, y2 = sx2 + (x2 - sx2) * settle, sy2 + (y2 - sy2) * settle
        bulge2 = m.sample(m.bulge, x2, y2)
        dark = shadow(bulge2 - depth)
        transmit = 1 - dark

        # The stretched membrane catches the room light on its upper left slopes.
        bulge = ndimage.gaussian_filter(pool(bulge2, 2), 1.5)
        gy, gx = np.gradient(bulge, 1 / SCALE)
        normal = np.stack([-gx, gy, np.ones_like(gx)])
        normal /= np.linalg.norm(normal, axis=0)
        facing = np.tensordot(LIGHT, normal, 1) - LIGHT[2]
        facing = np.sign(facing) * np.maximum(np.abs(facing) - 0.004, 0)
        half = (LIGHT + [0, 0, 1]) / np.linalg.norm(LIGHT + [0, 0, 1])
        glint = np.maximum(np.tensordot(half, normal, 1), 0) ** 40 - half[2] ** 40
        # The sheet is clamped in the frame. Its steep last millimetre is hidden by the bezel.
        shade = 1 + 0.7 * facing * BEZEL
        sheen = 45 * np.maximum(glint, 0) * BEZEL

        # The sensor memory, antialiased at 4x. The sheet carries no other print.
        x4 = ndimage.map_coordinates(x2, self.from4, order=1, mode="nearest")
        y4 = ndimage.map_coordinates(y2, self.from4, order=1, mode="nearest")
        sx = np.repeat(np.repeat(np.hypot(*np.gradient(x2, 0.5)), 2, 0), 2, 1)
        sy = np.repeat(np.repeat(np.hypot(*np.gradient(y2, 0.5)), 2, 0), 2, 1)
        sx, sy = np.maximum(sx, 0.05), np.maximum(sy, 0.05)
        pixel = 0.25
        memory = m.sample(m.memory, *self.nodes)
        radius = 1.35 * np.clip((memory - 0.07) / 0.93, 0, 1) ** 0.6
        ix = np.clip(np.rint((x4 - DOT / 2) / DOT), 0, WIDTH // DOT - 1).astype(int)
        iy = np.clip(np.rint((y4 - DOT / 2) / DOT), 0, HEIGHT // DOT - 1).astype(int)
        apart = np.hypot((x4 - ix * DOT - DOT / 2) / sx, (y4 - iy * DOT - DOT / 2) / sy)
        dots = np.clip((radius[iy, ix] - apart) / pixel + 0.5, 0, 1)
        cover = 0.85 * pool(dots, 4)

        base = transmit * shade
        ink = INK_LIGHT / PLATE_SMOOTH + INK_PASS * base
        value = UNITY * (base * (1 - cover) + ink * cover + sheen / PLATE_SMOOTH)
        film = (UNITY + STEP * np.rint((value - UNITY) / STEP)).clip(2, 254).astype(np.uint8)

        # Side study: the hand lit without diffusion, under the dots.
        lit = np.where(np.isfinite(depth), depth, np.nan)
        ly, lx = np.gradient(lit, 1 / (2 * SCALE))
        n = 1 / np.sqrt(1 + lx * lx + ly * ly)
        key = np.clip((-0.62 * lx * n + 0.48 * ly * n + 0.62 * n), 0, 1)
        surface = np.where(np.isfinite(depth), np.nan_to_num(48 + 170 * key), 228)
        study = pool(surface, 2) * (1 - 0.75 * cover)
        return film, study.astype(np.uint8)


def predict(film):
    """Residuals after the median edge predictor, modulo 256, as the board undoes them."""
    f = film.astype(np.int16)
    left, up, corner = np.zeros_like(f), np.zeros_like(f), np.zeros_like(f)
    left[:, 1:], up[1:], corner[1:, 1:] = f[:, :-1], f[:-1], f[:-1, :-1]
    high, low = np.maximum(left, up), np.minimum(left, up)
    guess = np.where(corner >= high, low, np.where(corner <= low, high, left + up - corner))
    return (f - guess).astype(np.uint8)


def display_image(film):
    # Matches the fixed grain, plate multiply and RGB565 conversion in the firmware.
    index = np.arange(WIDTH * HEIGHT, dtype=np.uint32)
    noise = index * np.uint32(0x9E3779B1)
    noise ^= noise >> 16
    noise *= np.uint32(0x85EBCA6B)
    noise ^= noise >> 13
    light = np.minimum((PLATE.flatten().astype(np.int32) * film.flatten() + 64) >> 7, 255)
    gray = np.clip(light + (noise >> 29).astype(np.int32) - 3, 0, 255)
    red, green = gray >> 3, gray >> 2
    rgb = np.stack(((red << 3) | (red >> 2), (green << 2) | (green >> 4), (red << 3) | (red >> 2)), axis=-1)
    return Image.fromarray(rgb.reshape(HEIGHT, WIDTH, 3).astype(np.uint8))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", type=Path, help="Also write a looping GIF at the LCD resolution")
    parser.add_argument("--study", type=Path, help="Also write the side-by-side study GIF")
    parser.add_argument("--still", type=float, nargs="+", help="Only render these seconds into --preview (PNG)")
    args = parser.parse_args()
    renderer = Renderer()
    started = time.time()
    if args.still:
        if not args.preview:
            parser.error("--still requires --preview")
        wanted = {int(round(s * FPS)) for s in args.still}
        panels = []
        for index, t, depth in renderer.frames():
            if index in wanted:
                film, study = renderer.compose(depth)
                print(f"t={t:5.2f}  {len(zlib.compress(predict(film).tobytes(), 9)):6,} bytes")
                pair = Image.new("L", (WIDTH * 2 + 2, HEIGHT), 35)
                pair.paste(Image.fromarray(study), (0, 0))
                pair.paste(display_image(film).convert("L"), (WIDTH + 2, 0))
                panels.append(pair)
            if index >= max(wanted):
                break
        sheet = Image.new("L", (len(panels) * (WIDTH * 2 + 8) - 8, HEIGHT), 0)
        for k, panel in enumerate(panels):
            sheet.paste(panel, (k * (WIDTH * 2 + 8), 0))
        sheet.save(args.preview)
        print(f"{len(panels)} stills in {time.time() - started:.0f} s")
        return

    compressed, previews, studies = [], [], []
    for index, t, depth in renderer.frames(preroll=True):
        film, study = renderer.compose(depth)
        compressed.append(zlib.compress(predict(film).tobytes(), level=9))
        if args.preview or args.study:
            image = display_image(film)
            previews.append(image)
            if args.study:
                pair = Image.new("L", (WIDTH * 2 + 2, HEIGHT), 35)
                pair.paste(Image.fromarray(study), (0, 0))
                pair.paste(image.convert("L"), (WIDTH + 2, 0))
                studies.append(pair)
        if index % FPS == FPS - 1:
            print(f"Rendered {index + 1}/{FRAMES} in {time.time() - started:.0f} s", flush=True)
    m = renderer.membrane
    print(f"Membrane at the loop point: bulge {np.abs(m.bulge).max() * 1000:.2f} mm, "
          f"drag {np.abs(m.displacement()).max():.2f} px, memory {m.memory.max():.3f}")
    lengths = [len(blob) for blob in compressed]
    offsets = [0, *np.cumsum(lengths)]
    header = struct.pack("<4H", WIDTH, HEIGHT, FPS, len(lengths))
    table = struct.pack(f"<{len(offsets)}I", *offsets)
    film_path = ROOT / "assets" / "film.bin"
    (ROOT / "assets" / "plate.bin").write_bytes(PLATE.tobytes())
    film_path.write_bytes(header + table + b"".join(compressed))
    print(f"{len(lengths)} frames, {film_path.stat().st_size:,} bytes, peak {max(lengths):,} bytes/frame")
    if args.preview:
        previews[0].save(args.preview, save_all=True, append_images=previews[1:],
                         duration=round(1000 / FPS), loop=0, optimize=False)
    if args.study:
        studies[0].save(args.study, save_all=True, append_images=studies[1:],
                        duration=round(1000 / FPS), loop=0, optimize=False)


if __name__ == "__main__":
    main()
