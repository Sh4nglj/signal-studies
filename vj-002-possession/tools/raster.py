"""Perspective rasterizer: the nearest surface per pixel and what it carries."""

import numpy as np


class Camera:
    """A pinhole at distance metres in front of the glass, looking along -Z.

    scale is pixels per metre on the glass plane at z = 0, before supersampling.
    """

    def __init__(self, width, height, scale, distance, supersample=2):
        self.width, self.height = width * supersample, height * supersample
        self.supersample = supersample
        self.distance = distance
        self.focal = scale * distance * supersample

    def project(self, vertices):
        x, y, z = np.asarray(vertices, float).T
        inverse = 1 / (self.distance - z)
        return np.column_stack((self.width / 2 + self.focal * x * inverse,
                                self.height / 2 - self.focal * y * inverse, inverse))


def rasterize(camera, vertices, faces, attributes=None):
    """Return the z of the nearest surface (-inf where empty) and its attributes."""
    pixels = camera.project(vertices)
    triangles = pixels[faces]
    low = np.maximum(np.floor(triangles[:, :, :2].min(1)).astype(int), 0)
    high = np.minimum(np.ceil(triangles[:, :, :2].max(1)).astype(int), [camera.width, camera.height])
    size = (high - low).clip(min=0)
    count = size[:, 0] * size[:, 1]
    # Enumerate only samples in each triangle's bounding rectangle.
    ids = np.repeat(np.arange(len(faces)), count)
    offset = np.arange(len(ids)) - (np.cumsum(count) - count)[ids]
    px = low[ids, 0] + offset % size[ids, 0]
    py = low[ids, 1] + offset // size[ids, 0]
    a, b, c = triangles.transpose(1, 0, 2)
    edge_b, edge_c = b - a, c - a
    area = edge_b[:, 0] * edge_c[:, 1] - edge_c[:, 0] * edge_b[:, 1]
    dx, dy = px + 0.5 - a[ids, 0], py + 0.5 - a[ids, 1]
    with np.errstate(invalid="ignore", divide="ignore"):
        u = (dx * edge_c[ids, 1] - dy * edge_c[ids, 0]) / area[ids]
        v = (dy * edge_b[ids, 0] - dx * edge_b[ids, 1]) / area[ids]
        inside = (u >= 0) & (v >= 0) & (u + v <= 1)
    i, u, v, px, py = ids[inside], u[inside], v[inside], px[inside], py[inside]
    # 1/w interpolates linearly in screen space, giving perspective-correct depth.
    values = a[i, 2] + u * edge_b[i, 2] + v * edge_c[i, 2]
    buffer = np.zeros((camera.height, camera.width))
    np.maximum.at(buffer, (py, px), values)
    depth = np.full(buffer.shape, -np.inf)
    hit = buffer > 0
    depth[hit] = camera.distance - 1 / buffer[hit]
    if attributes is None:
        return depth, None
    corner = np.asarray(attributes, float)[faces]
    win = values >= buffer[py, px]
    i, u, v = i[win], u[win, None], v[win, None]
    carried = corner[i, 0] + u * (corner[i, 1] - corner[i, 0]) + v * (corner[i, 2] - corner[i, 0])
    field = np.zeros(buffer.shape + (corner.shape[2],))
    field[py[win], px[win]] = carried
    return depth, field


def tube(points, radii, sides=18):
    """A closed loft through a polyline with one radius per point."""
    points = np.asarray(points, float)
    radii = np.asarray(radii, float)
    tangent = np.gradient(points, axis=0)
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    helper = np.array([1.0, 0.0, 0.0]) if abs(tangent[0, 0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    normals, binormals = [], []
    n = np.cross(tangent[0], helper)
    n /= np.linalg.norm(n)
    for t in tangent:
        # Parallel transport keeps the rings from twisting along the arm.
        n = n - t * (n @ t)
        n /= np.linalg.norm(n)
        normals.append(n)
        binormals.append(np.cross(t, n))
    normals, binormals = np.array(normals), np.array(binormals)
    angle = np.arange(sides) * 2 * np.pi / sides
    rings = (points[:, None] + radii[:, None, None] * (np.cos(angle)[None, :, None] * normals[:, None]
                                                       + np.sin(angle)[None, :, None] * binormals[:, None]))
    vertices = np.concatenate([rings.reshape(-1, 3), points[[0, -1]]])
    rows = len(points)
    a = np.arange((rows - 1) * sides)
    b = a - a % sides + (a + 1) % sides
    faces = [np.stack([a, b, a + sides], 1), np.stack([b, b + sides, a + sides], 1)]
    start, end = rows * sides, rows * sides + 1
    ring0 = np.arange(sides)
    ring1 = (rows - 1) * sides + ring0
    faces.append(np.stack([np.full(sides, start), (ring0 + 1) % sides, ring0], 1))
    faces.append(np.stack([np.full(sides, end), ring1, ring1 - ring1 % sides + (ring1 + 1) % sides], 1))
    return vertices, np.concatenate(faces)
