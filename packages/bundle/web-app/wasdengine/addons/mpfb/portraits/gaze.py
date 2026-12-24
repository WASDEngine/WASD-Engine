"""Local gaze and lid contact on a fitted HM08 head, in Blender metres."""

import numpy as np
from mathutils.bvhtree import BVHTree

from . import follicles

# A lid that moves stays this far in front of the eyeball, or as far as it is at rest if that is less.
_LID = .002


def _rims(points, side):
    # In HM08 the lid indices on the right are offset by 6784. Include the
    # corners beyond the lashes so both rims have a common span.
    offset = 0 if side == 1 else 6784
    top = np.r_[6850, follicles.UPPER, 6805] - offset
    bottom = np.r_[6850, follicles.LOWER, 6808, 6805] - offset
    x = side * points[:, 0]
    width = x[top[-1]] - x[top[0]]
    u = np.clip((x - x[top[0]]) / width, 0, 1)
    arc = 4 * u * (1 - u)
    return x, width, arc, top[np.argsort(x[top])], bottom[np.argsort(x[bottom])]


def _falloff(distance, radius):
    return np.maximum(0, 1 - (distance / radius) ** 2) ** 2


class Lids:
    """The lids of both eyes, which slide over the bulge of the cornea instead of cutting through it."""

    def __init__(self, points, eyes):
        self.points, z = points, points[:, 2]
        self.eyes = BVHTree.FromPolygons([v.co for v in eyes.vertices], [p.vertices[:] for p in eyes.polygons])
        self.near, self.sides = np.zeros(len(points)), []
        for side in (1, -1):
            x, width, arc, top, bottom = _rims(points, side)
            upper = np.interp(x, x[top], z[top])
            lower = np.interp(x, x[bottom], z[bottom])
            near = (arc > 0) * _falloff(np.maximum(0, np.maximum(z - upper, lower - z)), .27 * width)
            self.near += near
            self.sides.append((bottom, near * arc * (z > (upper + lower) / 2)))
        skin = np.flatnonzero(self.near)
        ahead = self._ahead(points[skin])
        front = (ahead > 0) & np.isfinite(ahead)
        self.skin, self.rest = skin[front], np.minimum(ahead[front], _LID)

    def _ahead(self, places):
        """How far each place lies in front of an eyeball. Infinite where there is none behind it."""
        hits = [self.eyes.ray_cast((x, -1, z), (0, 1, 0))[0] for x, _, z in places.tolist()]
        return np.array([np.inf if hit is None else hit.y for hit in hits]) - places[:, 1]

    def slide(self, delta):
        """Bring the lids that a shape moves forward, out of the eyeball."""
        push = np.zeros(len(delta))
        push[self.skin] = self.rest - self._ahead(self.points[self.skin] + delta[self.skin])
        push = self.near * np.maximum(0, push)
        # The upper lid arches as far forward as the lower one. Else a blink or a second shape pushes that through it.
        for bottom, upper in self.sides:
            push = np.maximum(push, upper * push[bottom].max())
        delta[self.skin, 1] -= push[self.skin]


def close_lid(points, delta, side):
    """Refit MPFB's upper-lid fold and raise the lower lid to meet it."""
    x, width, arc, top, bottom = _rims(points, side)
    y, z = points[:, 1], points[:, 2]
    upper = np.interp(x, x[top], z[top])
    lower = np.interp(x, x[bottom], z[bottom])
    depth = np.interp(x, x[bottom], y[bottom])
    # Keep the lift on the lower lid, rolling forward around the globe.
    support = np.clip((upper - z) / np.maximum(upper - lower, .0002), 0, 1)
    support *= _falloff(z - lower, .27 * width) * _falloff(y - depth, .23 * width)
    lift = .18 * arc * support * np.maximum(upper - lower, 0)

    # Fit against the raised edge, with a small overlap for subdivision.
    # Scale each column of the source fold together so its crease survives.
    top = top[1:-1]
    contact = np.interp(x[top], x[bottom], z[bottom] + lift[bottom] + delta[bottom, 2])
    travel = z[top] - contact + .036 * width
    gain = travel / np.maximum(.0005, -delta[top, 2])
    delta[:, 2] *= np.interp(x, x[top], np.clip(gain, .4, 1.8))
    delta[:, 1] -= .125 * np.maximum(0, -delta[:, 2]) + .65 * lift
    delta[:, 2] += lift

    # Meet in depth too. A recessed lower rim leaves a visible slit when
    # looking up at a closed eye, especially after Catmull-Clark smoothing.
    upper_edge = np.interp(x[bottom], x[top], y[top] + delta[top, 1])
    gap = np.clip(y[bottom] + delta[bottom, 1] - upper_edge - .00045, 0, .0021)
    delta[:, 1] -= np.interp(x, x[bottom], gap) * support * np.minimum(arc * 3, 1)


def look(points, eyeball_points, name):
    """Rotate one fitted eye about its bone pivot and carry both lids with it."""
    side = 1 if name.endswith("Left") else -1
    direction = name.removeprefix("eyeLook").removesuffix("Left").removesuffix("Right")
    angle = np.deg2rad({"Up": 13, "Down": -16, "In": -20 * side, "Out": 20 * side}[direction])
    axis = 2 if direction in ("Up", "Down") else 0
    c, s = np.cos(angle), np.sin(angle)

    # Use the orbital helper rather than the centre of the trimmed cornea.
    start = 14598 if side == 1 else 14670
    pivot = points[start:start + 72].mean(axis=0)
    select = side * eyeball_points[:, 0] > 0
    eye = np.zeros_like(eyeball_points)
    relative = eyeball_points[select] - pivot
    a, b = relative[:, axis], relative[:, 1]
    eye[select, axis] = (c - 1) * a - s * b
    eye[select, 1] = s * a + (c - 1) * b

    # Give the upper and lower rims the same travel at each position along
    # the opening so an added blink still seals. Pin the tear duct and corners.
    x, width, arc, top, bottom = _rims(points, side)
    y, z = points[:, 1], points[:, 2]
    upper = np.interp(x, x[top], z[top])
    lower = np.interp(x, x[bottom], z[bottom])
    depth = np.interp(x, x[bottom], y[bottom])
    distance = np.maximum(0, np.maximum(z - upper, lower - z))
    support = arc * _falloff(distance, .32 * width)
    support *= _falloff(np.maximum(0, abs(y - depth) - .004), .22 * width)
    body = np.zeros_like(points)
    body[:, axis] = support * width * s * (.23 if axis == 2 else .05)
    return body, eye
