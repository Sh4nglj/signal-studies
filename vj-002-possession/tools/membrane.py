"""A frosted elastic membrane with a printed grid, pushed from behind by the hand.

The membrane is sampled every 2 screen pixels in material coordinates, the
place each point occupies at rest. Three things move it:

* Height: the hand is an obstacle the sheet must stay in front of. Tension and
  inertia make it tent around a fingertip, ring when released and, after a
  long press, creep and recover slowly.
* Drag: skin in contact grips the sheet and pulls it sideways, with some slip.
* Draw-in: wherever the sheet bulges it needs more area, pulling material
  towards the bulge and bunching the printed lines on its slopes.

A pressure memory records where the sheet was touched and fades afterwards.
"""

import numpy as np
from scipy import ndimage
from scipy.fft import dstn, idstn


def laplace(field):
    """Five-point Laplacian with the sheet clamped to the frame."""
    p = np.pad(field, [(0, 0)] * (field.ndim - 2) + [(1, 1), (1, 1)])
    return (p[..., :-2, 1:-1] + p[..., 2:, 1:-1] + p[..., 1:-1, :-2] + p[..., 1:-1, 2:]
            - 4 * field)


class Membrane:
    def __init__(self, width, height, scale, distance, spacing=2):
        self.width, self.height, self.spacing = width, height, spacing
        self.scale, self.distance = scale, distance
        self.ny, self.nx = height // spacing, width // spacing
        gy, gx = np.mgrid[0:self.ny, 0:self.nx]
        self.x0 = (gx + 0.5) * spacing
        self.y0 = (gy + 0.5) * spacing
        shape = (self.ny, self.nx)
        self.bulge = np.zeros(shape)      # metres towards the viewer
        self.climb = np.zeros(shape)        # its velocity
        self.creep = np.zeros(shape)        # slow rest shape after a long press
        self.drag = np.zeros((2,) + shape)  # in-plane displacement in pixels
        self.slide = np.zeros((2,) + shape)
        self.pull = np.zeros((2,) + shape)  # draw-in towards the bulge
        self.memory = np.zeros(shape)
        self.pressure = np.zeros(shape)
        self.previous = None
        ky = np.arange(1, self.ny + 1)[:, None]
        kx = np.arange(1, self.nx + 1)[None, :]
        self.eigen = (2 * np.cos(np.pi * ky / (self.ny + 1)) - 2) + (2 * np.cos(np.pi * kx / (self.nx + 1)) - 2)

        # Physical constants, chosen for what reads at 20 fps on a small screen.
        self.wave_speed = 0.16      # m/s, tension of the sheet
        self.anchor = 2 * np.pi * 0.9
        self.damping = 16.0         # heavy: the sheet sinks back instead of ringing
        self.creep_in, self.creep_out = 2.0, 1.5
        self.shear_speed = 220.0    # px/s
        self.viscosity = 25.0       # cells^2/s
        self.shear_anchor = 2 * np.pi * 1.2
        self.shear_damping = 10.0
        self.grip = 0.45            # fraction of the skin's sideways motion passed on
        self.draw_in = 2.4
        self.pull_limit = 14.0      # px, where the draw-in saturates
        self.gather = 55.0          # px of gathering per unit slope of the smoothed tent
        self.stiffness = 45.0       # cells^2/s, damps short wrinkles in the sheet
        self.fade = 1.3             # seconds for the pressure memory

    # ------------------------------------------------------------------ maps
    def displacement(self):
        """In-plane displacement, eased back wherever the printed grid would fold."""
        u = self.drag + self.pull
        for _ in range(4):
            xy, xx = np.gradient(u[0], self.spacing)
            yy, yx = np.gradient(u[1], self.spacing)
            area = (1 + xx) * (1 + yy) - xy * yx
            keep = np.clip((area - 0.2) / 0.3, 0, 1)
            if keep.min() >= 1:
                break
            u = u * ndimage.gaussian_filter(ndimage.minimum_filter(keep, 5), 2.5)
        return u

    def forward(self):
        """Screen position in 1x pixels of every material node."""
        u = self.displacement()
        zoom = self.distance / (self.distance - self.bulge)
        cx, cy = self.width / 2, self.height / 2
        return (cx + (self.x0 + u[0] - cx) * zoom, cy + (self.y0 + u[1] - cy) * zoom)

    def _coords(self, x, y):
        return np.array([np.asarray(y) / self.spacing - 0.5, np.asarray(x) / self.spacing - 0.5])

    def sample(self, field, x, y):
        return ndimage.map_coordinates(field, self._coords(x, y), order=1, mode="nearest")

    def inverse(self, sx, sy, iterations=7):
        """Material coordinates of the membrane seen at screen positions."""
        fx, fy = self.forward()
        dx, dy = fx - self.x0, fy - self.y0
        x, y = sx.copy(), sy.copy()
        for _ in range(iterations):
            coords = self._coords(x, y)
            x = sx - ndimage.map_coordinates(dx, coords, order=1, mode="nearest")
            y = sy - ndimage.map_coordinates(dy, coords, order=1, mode="nearest")
        return x, y

    # --------------------------------------------------------------- physics
    def step(self, front, velocity, dt):
        """Advance one frame.

        front is the nearest hand z per membrane cell on screen (metres, -1
        where empty). velocity is the skin's screen velocity there (px/s).
        """
        fx, fy = self.forward()
        coords = self._coords(fx, fy)
        here = ndimage.map_coordinates(front, coords, order=1, mode="nearest")
        skin = np.array([ndimage.map_coordinates(v, coords, order=1, mode="nearest") for v in velocity])
        before = here if self.previous is None else self.previous
        self.previous = here
        # Only skin that was already there can carry the sheet with it. A cell
        # the hand has just entered would otherwise fling the membrane out.
        known = (here > -0.5) & (before > -0.5)
        rise = np.where(known, np.clip((here - before) / dt, 0.0, 0.25), 0.0)
        speed = np.hypot(*skin)
        skin *= np.minimum(1, 350 / np.maximum(speed, 1e-6))
        h_step = self.spacing / self.scale
        c2 = (self.wave_speed / h_step) ** 2
        s2 = (self.shear_speed / self.spacing) ** 2
        substeps = int(np.ceil(dt / 0.003125))  # keeps the explicit steps well inside stability
        small = dt / substeps
        for k in range(1, substeps + 1):
            obstacle = before + (here - before) * (k / substeps)
            relative = self.bulge - self.creep
            self.climb += small * (c2 * laplace(relative) - self.anchor ** 2 * relative
                                   - self.damping * self.climb + self.stiffness * laplace(self.climb))
            self.bulge += small * self.climb
            pushed = self.bulge < obstacle
            self.bulge[pushed] = obstacle[pushed]
            self.climb[pushed] = np.maximum(self.climb[pushed], rise[pushed])
            self.creep += small * ((self.bulge - self.creep) / self.creep_in - self.creep / self.creep_out)

            touching = (self.bulge - obstacle < 0.0015) & (obstacle > -0.5)
            # Viscosity damps the fine modes that stick and slip would excite.
            self.slide += small * (s2 * laplace(self.drag) - self.shear_anchor ** 2 * self.drag
                                   - self.shear_damping * self.slide + self.viscosity * laplace(self.slide))
            held = self.grip * skin + (1 - self.grip) * self.slide
            self.slide = np.where(touching, held, self.slide)
            self.drag += small * self.slide

        # Area drawn into the bulge: solve lap(psi) = |grad h|^2 / 2, pull = -k grad(psi).
        gy, gx = np.gradient(ndimage.gaussian_filter(self.bulge, 1.5), h_step)
        slope = np.minimum(np.hypot(gx, gy), 1.2)
        source = 0.5 * slope ** 2 * self.spacing ** 2
        psi = idstn(dstn(source, type=1) / self.eigen, type=1)
        py, px = np.gradient(psi, self.spacing)
        pull = -self.draw_in * ndimage.gaussian_filter(np.array([px, py]), (0, 2, 2))
        # Under a light knock the slopes are too gentle for that to show, so the
        # sheet is also gathered uphill in proportion to the height of the tent.
        dy, dx = np.gradient(ndimage.gaussian_filter(self.bulge, 5), h_step)
        pull += self.gather * np.array([dx, dy])
        self.pull = pull / (1 + np.hypot(*pull) / self.pull_limit)

        touching = (self.bulge - here < 0.0015) & (here > -0.5)
        self.pressure = touching * (0.3 + 0.7 * np.clip(self.bulge / 0.015, 0, 1))
        self.memory = np.maximum(self.memory * np.exp(-dt / self.fade), self.pressure)
