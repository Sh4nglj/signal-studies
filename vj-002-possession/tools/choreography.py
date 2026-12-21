"""Knock, wave, press, claw and let go: the hand's performance behind the membrane.

Positions on the glass are given in screen pixels. Depth is the z of the
hand's nearest point: negative behind the membrane, positive where it pushes
the membrane towards the viewer.
"""

import numpy as np
from scipy.interpolate import PchipInterpolator

from rig import FINGERS, axis_angle, placement
from raster import tube

WIDTH, HEIGHT = 240, 320
SCALE = 1700        # pixels per metre on the glass, about a third of life size
DISTANCE = 0.35     # eye to glass in metres
SECONDS = 17.0
PALM = np.array([0.05, 0.015, 0.0])  # palm centre in the hand joint frame


def ease(start, end, t):
    s = np.clip((t - start) / (end - start), 0, 1)
    return s * s * (3 - 2 * s)


class Track:
    """Monotone cubic through keys, so holds stay still and turns ease."""

    def __init__(self, *keys):
        self.times = np.array([k[0] for k in keys], float)
        values = np.array([np.atleast_1d(k[1]) for k in keys], float)
        self.curve = PchipInterpolator(self.times, values, axis=0)
        self.scalar = values.shape[1] == 1

    def __call__(self, t):
        value = self.curve(np.clip(t, self.times[0], self.times[-1]))
        return float(value[0]) if self.scalar else value


def pose(**fingers):
    return np.array([fingers[f] for f in FINGERS], float)


# Bend at joints 1, 2, 3 and spread, per finger, in degrees.
POINT = pose(Thumb=(50, 40, 20, -20), Index=(2, 4, 2, 3), Middle=(80, 95, 50, 0),
             Ring=(82, 95, 50, -2), Pinky=(85, 95, 50, -4))
OPEN = pose(Thumb=(8, 6, 6, -30), Index=(14, 12, 4, 8), Middle=(12, 10, 4, 1),
            Ring=(8, 9, 4, -5), Pinky=(2, 8, 4, -12))
# The rig's palm is cupped, so each finger needs its own bend to lie flat.
FLAT = pose(Thumb=(0, 0, 0, -40), Index=(17, 8, 0, 10), Middle=(14, 6, 0, 1),
            Ring=(9, 5, 0, -7), Pinky=(0, 2, 0, -15))
CLAW = pose(Thumb=(44, 34, 30, -8), Index=(30, 72, 42, 7), Middle=(30, 75, 44, 0),
            Ring=(32, 72, 42, -5), Pinky=(35, 68, 40, -11))
REST = pose(Thumb=(32, 15, 15, 0), Index=(18, 22, 10, 2), Middle=(22, 24, 12, 0),
            Ring=(26, 26, 12, -3), Pinky=(30, 26, 12, -6))

WAVE_START, WAVE_END, WAVE_HZ = 6.5, 8.35, 1.45

DEPTH = Track(
    (0, -0.62), (0.6, -0.62), (2.2, -0.14), (3.2, -0.028), (3.38, -0.012),
    # Three knocks. The third pushes and holds.
    (3.47, 0.0035), (3.56, 0.004), (3.74, -0.015), (3.95, -0.02),
    (4.12, -0.007), (4.22, 0.005), (4.31, 0.005), (4.5, -0.015), (4.68, -0.02),
    (4.86, -0.005), (5.0, 0.010), (5.25, 0.013), (5.5, 0.012), (5.72, -0.012), (5.95, -0.028),
    # The hand opens and waves a centimetre behind the membrane.
    (6.4, -0.016), (6.55, -0.010), (8.3, -0.010),
    # The palm presses, then the fingers dig in.
    (8.75, 0.004), (9.2, 0.016), (9.6, 0.019), (9.8, 0.019), (10.6, 0.020),
    (11.4, 0.021), (12.0, 0.022),
    # It gives way and sinks back into the dark.
    (12.4, 0.018), (12.9, 0.007), (13.2, 0.0), (13.6, -0.04), (14.4, -0.30),
    (15.2, -0.62), (17, -0.62))
PITCH = Track((0, 62), (3.0, 64), (5.55, 64), (6.35, 10), (8.3, 6), (9.2, 1), (12.0, 3),
              (13.2, 8), (14.6, 30), (15.6, 62), (17, 62))
ROLL = Track((0, -8), (5.55, -8), (6.35, 4), (8.3, 4), (9.2, 3), (12.0, 3), (13.2, 8),
             (14.6, -2), (15.6, -8), (17, -8))
YAW = Track((0, 14), (5.55, 12), (6.35, 0), (12.0, 0), (13.2, 4), (15.6, 14), (17, 14))
TIP = Track((0, (100, 176)), (0.6, (100, 176)), (3.2, (112, 150)), (3.56, (112, 148)),
            (3.95, (118, 142)), (4.22, (136, 126)), (4.6, (130, 132)), (5.0, (122, 140)),
            (5.6, (122, 140)), (15.8, (100, 176)), (17, (100, 176)))
CENTRE = Track((0, (104, 250)), (5.6, (124, 200)), (6.4, (122, 194)), (8.3, (122, 194)),
               (9.2, (120, 190)), (9.8, (120, 194)), (11.3, (120, 214)), (12.0, (120, 216)),
               (12.4, (120, 220)), (13.2, (116, 236)),
               (14.4, (108, 248)), (15.8, (104, 250)), (17, (104, 250)))


def wave(t):
    """Swing angle and how close the swing brings the fingers to the membrane."""
    envelope = ease(WAVE_START, WAVE_START + 0.35, t) * (1 - ease(WAVE_END - 0.45, WAVE_END, t))
    phase = 2 * np.pi * WAVE_HZ * (t - WAVE_START - 0.05)
    # The fingers brush the membrane where the swing is fastest.
    brush = envelope * max(0.0, np.cos(2 * phase)) ** 4
    return 13 * envelope * np.sin(phase), brush, phase, envelope


def tremor(t):
    strain = ease(10.7, 11.7, t) * (1 - ease(12.0, 12.35, t))
    shake = np.array([np.sin(2 * np.pi * 7.3 * t) + 0.6 * np.sin(2 * np.pi * 11.9 * t + 1.3),
                      np.sin(2 * np.pi * 8.9 * t + 0.4) + 0.5 * np.sin(2 * np.pi * 5.1 * t + 2.2),
                      np.sin(2 * np.pi * 6.1 * t + 2.9)])
    return strain * shake


def fingers(t):
    angles = POINT.copy()
    angles += (OPEN - angles) * ease(5.55, 6.3, t)
    _, _, phase, envelope = wave(t)
    for k in range(1, 5):
        # A ripple through the fingers, index first, while the hand swings.
        angles[k, 0] += 7 * envelope * np.sin(phase - 0.55 * k)
        angles[k, 1] += 5 * envelope * np.sin(phase - 0.55 * k - 0.4)
    angles += (FLAT - angles) * ease(8.3, 9.2, t)
    for k, delay in enumerate((0.25, 0.0, 0.08, 0.16, 0.24)):
        angles[k] += (CLAW[k] - angles[k]) * ease(9.7 + delay, 11.3 + delay, t)
    shake = tremor(t)
    angles[:, :3] += 2.0 * shake[0] * np.array([0.6, 1.0, 0.8])
    # Letting go starts with the little finger, as in Confined.
    for k, delay in enumerate((0.55, 0.36, 0.24, 0.12, 0.0)):
        angles[k] += (REST[k] - angles[k]) * ease(12.0 + delay, 12.65 + delay, t)
    angles += (POINT - angles) * ease(14.9, 16.4, t)
    return angles


def to_glass(pixel, z):
    """A pixel on the screen to x, y in metres at depth z."""
    stretch = (DISTANCE - z) / DISTANCE
    return np.array([(pixel[0] - WIDTH / 2) / SCALE * stretch,
                     -(pixel[1] - HEIGHT / 2) / SCALE * stretch])


def perform(hand, t):
    """World joints, hand surface and the arm behind it at time t."""
    swing, brush, _, _ = wave(t)
    shake = tremor(t)
    roll = ROLL(t) + swing + 0.8 * shake[1]
    rotation = axis_angle([0, 0, 1], roll) @ axis_angle([1, 0, 0], PITCH(t)) @ axis_angle([0, 1, 0], YAW(t))
    world = hand.pose(placement(rotation, np.zeros(3)), fingers(t))
    surface = hand.surface(world)
    depth = DEPTH(t) + 0.011 * brush + 0.0009 * shake[2]
    lift = depth - surface[:, 2].max()

    def wrist_for(anchor, pixel):
        return to_glass(pixel, anchor[2] + lift) - anchor[:2]

    centre = CENTRE(t)
    # The wave pivots on the elbow, well below the palm.
    centre = centre + np.array([-0.10 * SCALE * np.sin(np.radians(swing)), 0])
    weight = ease(5.55, 6.35, t) - ease(14.6, 15.8, t)
    xy = ((1 - weight) * wrist_for(hand.tip(world, "Index"), TIP(t))
          + weight * wrist_for(hand.point(world, "RightHand", PALM), centre))
    offset = np.array([xy[0], xy[1], lift]) + 0.0007 * shake * np.array([1, 1, 0])
    world[:, :3, 3] += offset
    surface += offset

    # The forearm continues back and down into the dark, then the upper arm.
    wrist = world[0, :3, 3]
    along = world[0, :3, 0]
    reach = (1 - weight) * np.array([-0.15, -0.42, -0.90]) + weight * np.array([-0.20, -0.66, -0.72])
    reach = axis_angle([0, 0, 1], swing) @ (reach / np.linalg.norm(reach))
    elbow = wrist + 0.27 * reach
    shoulder = elbow + 0.29 * np.array([-0.30, 0.30, -0.90]) / np.linalg.norm([-0.30, 0.30, -0.90])
    s = np.linspace(0, 1, 9)[:, None]
    forearm = wrist + 0.012 * along + s * (elbow - wrist - 0.012 * along)
    upper = elbow + s[1:] * (shoulder - elbow)
    points = np.concatenate([forearm, upper])
    radii = np.concatenate([0.024 + 0.012 * np.sin(np.pi * 0.5 * s.ravel()) ** 0.7,
                            0.037 + 0.012 * s[1:].ravel()])
    arm, arm_faces = tube(points, radii)
    return world, surface, arm, arm_faces
