"""The right hand of the Rocketbox rig as a smooth, posable surface.

Only the hand mesh and its 16 joints come from assets/motion.npz. The surface is
welded across its UV seams and Loop-subdivided twice, so the print it leaves on
the membrane has no facets. In every joint frame local X runs along the bone,
local Y leaves the palm and local Z points to the thumb side. A phalanx bends
towards the palm about its own Z axis and spreads about its own Y axis.
"""

from pathlib import Path

import numpy as np
from scipy import sparse
from scipy.sparse import csgraph
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[1]
FINGERS = ("Thumb", "Index", "Middle", "Ring", "Pinky")
# The hand frame when the palm faces the viewer: fingers up (+Y), palm towards
# the camera (+Z), thumb to the right of the screen (+X).
FACING = np.array([[0., 0., 1.], [1., 0., 0.], [0., 1., 0.]])


def axis_angle(axis, degrees):
    axis = np.asarray(axis, float)
    return Rotation.from_rotvec(np.radians(degrees) * axis / np.linalg.norm(axis)).as_matrix()


def loop_subdivide(faces, count):
    """One Loop step as a sparse matrix from old to new vertices, plus new faces."""
    pairs = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    edges, inverse = np.unique(np.sort(pairs, axis=1), axis=0, return_inverse=True)
    inverse = inverse.ravel()
    n_edges = len(edges)
    opposite = np.concatenate([faces[:, 2], faces[:, 0], faces[:, 1]])
    open_edge = np.bincount(inverse, minlength=n_edges) == 1
    a, b = edges.T
    rows, cols, vals = [], [], []

    def add(r, c, v):
        rows.append(np.asarray(r)), cols.append(np.asarray(c))
        vals.append(np.broadcast_to(np.asarray(v, float), np.shape(r)))

    # Edge points: 3/8 of each end and 1/8 of each opposite corner, or the
    # midpoint along an open border.
    middle = np.where(open_edge, 0.5, 0.375)
    add(count + np.arange(n_edges), a, middle)
    add(count + np.arange(n_edges), b, middle)
    inner = ~open_edge[inverse]
    add(count + inverse[inner], opposite[inner], 0.125)

    # Vertex points use Warren's weights inside and the 3/4, 1/8 rule on borders.
    valence = np.bincount(np.r_[a, b], minlength=count)
    border = np.zeros(count, bool)
    border[a[open_edge]] = border[b[open_edge]] = True
    beta = np.where(valence > 3, 3 / (8 * np.maximum(valence, 1)), 3 / 16)
    add(np.arange(count), np.arange(count), np.where(border, 0.75, 1 - valence * beta))
    for p, q in ((a, b), (b, a)):
        free = ~border[p]
        add(p[free], q[free], beta[p[free]])
        rim = border[p] & open_edge
        add(p[rim], q[rim], 0.125)
    matrix = sparse.csr_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))),
                               shape=(count + n_edges, count))
    # Rows stay affine where two border loops touch at one vertex.
    totals = np.asarray(matrix.sum(axis=1)).ravel()
    matrix = sparse.diags(1 / totals) @ matrix

    e01, e12, e20 = (count + inverse[k * len(faces):(k + 1) * len(faces)] for k in range(3))
    v0, v1, v2 = faces.T
    new = np.concatenate([np.stack([v0, e01, e20], 1), np.stack([v1, e12, e01], 1),
                          np.stack([v2, e20, e12], 1), np.stack([e01, e12, e20], 1)])
    return matrix.tocsr(), new


class Hand:
    def __init__(self, levels=2):
        with np.load(ROOT / "assets" / "motion.npz", allow_pickle=False) as data:
            names = [str(n) for n in data["names"]]
            parent = data["parent"]
            inverse_bind = data["inverse_bind"]
            joints, weighted, faces = data["joints"], data["weighted"], data["faces"]
        ids = {n: i for i, n in enumerate(names)}
        self.chain = ["RightHand"] + [f"RightHand{f}{k}" for f in FINGERS for k in (1, 2, 3)]
        self.index = {n: k for k, n in enumerate(self.chain)}
        self.parent = np.array([-1] + [self.index[names[parent[ids[n]]]] for n in self.chain[1:]])
        self.bind = np.linalg.inv(inverse_bind[[ids[n] for n in self.chain]])
        self.inverse_bind = inverse_bind[[ids[n] for n in self.chain]]
        self.rel = np.array([np.eye(4)] + [np.linalg.inv(self.bind[self.parent[k]]) @ self.bind[k]
                                           for k in range(1, len(self.chain))])
        # Bend and spread already present in the bind pose, measured in the parent frame.
        x = self.rel[:, :3, 0]
        self.bind_flex = np.degrees(np.arctan2(x[:, 1], x[:, 0]))
        self.bind_spread = np.degrees(np.arctan2(x[:, 2], x[:, 0]))

        # Keep the right hand skin and weld the copies made by its UV seams.
        weights = weighted[:, :, 3]
        rest = weighted.sum(axis=1)[:, :3]
        in_hand = np.array([n.startswith("RightHand") for n in names])
        dominant = joints[np.arange(len(joints)), weights.argmax(1)]
        triangles = faces[in_hand[dominant][faces].all(1)]
        used = np.unique(triangles)
        _, weld = np.unique(np.round(rest[used], 5), axis=0, return_inverse=True)
        weld = weld.ravel()
        lookup = np.zeros(len(rest), int)
        lookup[used] = weld
        triangles = lookup[triangles]
        count = weld.max() + 1
        first = np.zeros(count, int)
        first[weld[::-1]] = used[::-1]
        # Two thin rings at the wrist belong to the sleeve. Keep the hand itself.
        links = sparse.coo_matrix((np.ones(triangles.size), (triangles.ravel(), np.roll(triangles, 1, 1).ravel())),
                                  shape=(count, count))
        _, label = csgraph.connected_components(links, directed=False)
        main = np.bincount(label).argmax()
        triangles = triangles[label[triangles[:, 0]] == main]
        keep = np.flatnonzero(label == main)
        renumber = np.full(count, -1)
        renumber[keep] = np.arange(len(keep))
        triangles, first, count = renumber[triangles], first[keep], len(keep)
        self.rest = rest[first]
        to_chain = np.full(len(names), -1)
        to_chain[[ids[n] for n in self.chain]] = np.arange(len(self.chain))
        self.weights = np.zeros((count, len(self.chain)))
        for k in range(joints.shape[1]):
            target = to_chain[joints[first, k]]
            ok = (weights[first, k] > 0) & (target >= 0)
            np.add.at(self.weights, (np.flatnonzero(ok), target[ok]), weights[first, k][ok])
        self.weights /= self.weights.sum(axis=1, keepdims=True)

        smooth = sparse.identity(count, format="csr")
        for _ in range(levels):
            step, triangles = loop_subdivide(triangles, smooth.shape[0])
            smooth = step @ smooth
        self.smooth = smooth.tocsr()
        self.faces = triangles
        # Barycentre of each finger's last phalanx tip and of the palm, in joint frames.
        rest_h = np.c_[self.rest, np.ones(count)]
        self.tips = {}
        for finger in FINGERS:
            k = self.index[f"RightHand{finger}3"]
            local = (rest_h @ self.inverse_bind[k].T)[:, :3]
            owned = self.weights[:, k] > 0.5
            far = local[owned][np.argsort(local[owned][:, 0])[-6:]]
            self.tips[finger] = far.mean(axis=0)

    def pose(self, placement, angles):
        """World matrices for a hand frame placement and per-finger angles.

        angles maps a finger, or its position in FINGERS, to (bend at joint 1, joint 2, joint 3, spread) in
        degrees. Zero bend is a straight finger. Spread is positive towards the
        thumb side and is measured from the bind pose for the thumb.
        """
        world = np.zeros((len(self.chain), 4, 4))
        world[0] = placement
        for number, finger in enumerate(FINGERS):
            bends = angles[finger] if isinstance(angles, dict) else angles[number]
            for segment in (1, 2, 3):
                k = self.index[f"RightHand{finger}{segment}"]
                local = self.rel[k].copy()
                bend = bends[segment - 1] - self.bind_flex[k]
                spread = 0.0
                if segment == 1:
                    spread = bends[3] - (0 if finger == "Thumb" else self.bind_spread[k])
                twist = axis_angle([0, 1, 0], -spread) @ axis_angle([0, 0, 1], bend)
                local[:3, :3] = local[:3, :3] @ twist
                world[k] = world[self.parent[k]] @ local
        return world

    def surface(self, world):
        skin = world @ self.inverse_bind
        base = np.einsum("vj,jab,vb->va", self.weights, skin[:, :3, :3], self.rest)
        base += self.weights @ skin[:, :3, 3]
        return self.smooth @ base

    def point(self, world, joint, local):
        """A point given in a joint frame, in world space."""
        return world[self.index[joint], :3, :3] @ local + world[self.index[joint], :3, 3]

    def tip(self, world, finger):
        return self.point(world, f"RightHand{finger}3", self.tips[finger])


def placement(rotation, position):
    frame = np.eye(4)
    frame[:3, :3] = rotation @ FACING
    frame[:3, 3] = position
    return frame
