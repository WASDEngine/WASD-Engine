"""Fine brows and lashes whose roots stay on the moving HM08 face."""

import numpy as np
from mathutils.bvhtree import BVHTree


# Ordered from the inner to outer corner, on the two rims used by the blink.
UPPER = np.array([6847, 6886, 6844, 6841, 6838, 6785, 6784, 6790, 6793, 6796, 6799, 6802])
LOWER = np.array([6853, 6856, 6837, 6834, 6831, 6828, 6825, 6820, 6817, 6814, 6811])
_STEPS = 5


def _lashes(points, rng, male):
    """Arc each lash out of the lid. Shorter and more widely spaced on the lower rim."""
    paths, widths, anchors, blends, tones = [], [], [], [], []
    t = np.linspace(0, 1, _STEPS)
    for offset, side in ((0, 1), (6784, -1)):
        for upper, rim in ((True, UPPER), (False, LOWER)):
            n = 105 if upper else 48
            rim = rim - offset
            edge = points[rim]
            arc = np.r_[0., np.cumsum(np.linalg.norm(np.diff(edge, axis=0), axis=1))]
            u = (np.arange(n) + rng.random(n)) / n
            where = (.12 + .85 * u) * arc[-1]
            i = np.searchsorted(arc, where) - 1
            f = ((where - arc[i]) / (arc[i + 1] - arc[i]))[:, None]
            root = edge[i] * (1 - f) + edge[i + 1] * f
            root[:, 1] += rng.uniform(.00005, .00025, n)
            root[:, 2] += (.00029 if upper else -.00034) + rng.uniform(-.00014, .00014, n)
            # A shallow fan at the nose and longer swept clusters toward the temples.
            angle = side * (.86 * u - .22 + .09 * np.sin(u * 67) + rng.normal(0, .09, n))
            length = (.45 + .55 * np.sin(np.pi * u**1.5)) * rng.uniform(.73, 1.2, n)
            length *= (.0051 if male else .0063) if upper else .0025
            lift = (.32 if upper else -.54) + rng.normal(0, .105, n)
            curve = ((.31 if upper else -.20) * t + lift[:, None]) * t
            along = (.98 - .28 * t) * t
            dx = angle[:, None] * t
            dy = -np.cos(angle[:, None]) * along
            paths.append(root[:, None] + length[:, None, None] * np.stack((dx, dy, curve), axis=2))
            widths.append(rng.uniform(.65, 1.23, n) * (.000091 if upper else .000046))
            anchors.append(rim[np.stack((i, i + 1), axis=1)])
            blends.append(np.hstack((1 - f, f)))
            tones.append(rng.uniform(.05, .58, n) + (0 if upper else .38))
    return tuple(np.concatenate(group) for group in (paths, widths, anchors, blends, tones))


def _brows(body, points, cage, rng, male):
    """Plant the brow hairs on the moving skin, following the fitted brow's footprint."""
    t = np.linspace(0, 1, _STEPS)
    # Interpolate expression motion on the same triangles that hold the roots.
    indices = np.empty((len(body.data.loop_triangles), 3), 'i')
    body.data.loop_triangles.foreach_get('vertices', indices.ravel())
    indices = indices[(indices.max(1) < 13380) & (points[indices[:, 0], 2] > cage[:, 2].min() - .025)]
    tree = BVHTree.FromPolygons(points, indices, all_triangles=True)
    all_paths, anchors, weights, widths, tones = [], [], [], [], []
    n = 370 if male else 315
    arch = rng.uniform(.09, .145) * (.73 if male else 1)
    fullness = rng.uniform(.92, 1.10) * (.214 if male else .165)
    for side in (-1, 1):
        region = cage[cage[:, 0] * side > 0]
        x0, y0, z0 = region.min(0)
        width, _, height = np.ptp(region, axis=0)
        # A fuller inner third, with a few short, upright hairs at the nose.
        # The upper and lower rows meet in a ridge, then sweep down the tail.
        u = rng.beta(1.53, 1.87, (n, 1)) * .788 + .090
        row = rng.beta(1.75, 1.75, (n, 1)) * 2 - 1
        head = np.exp(-((u - .08) / .17)**2)
        tail = np.clip((u - .57) / .35, 0, 1)
        phase = rng.uniform(0, 2 * np.pi)
        # Adjacent hairs tend to share a direction. A small number grow
        # beyond the main contour, with finer tips and lighter pigmentation.
        fringe = rng.random((n, 1)) < .1
        flow = .11 * np.sin(51 * u + phase) + rng.normal(0, .09, (n, 1))
        sweep = rng.uniform(.073, .132, (n, 1)) * (1 - .46 * head - .27 * tail)
        along = u + sweep * t * (1 + head * (t - 1))
        center = .505 + arch * np.sin(4.92 * along - 1.25) - .21 * np.clip((along - .65) / .32, 0, 1)**1.4
        center += rng.uniform(-.018, .018) + .012 * np.sin(22 * along + phase)
        span = fullness * (1 - .54 * along**1.4) * (1 - .38 * tail)
        root = row * (1 + .41 * fringe) - .45 * head
        rise = .90 * head + .06 - .23 * tail + flow
        v = center + span * (root * (1 - .63 * t) + rise * t + .10 * np.sin(t * np.pi))
        xs = (x0 if side > 0 else x0 + width) + side * width * along
        zs = z0 + height * (v + (.050 if male else .138))
        # Ray cast each sample so long hairs bend around the temple.
        strand = np.empty((n, _STEPS, 3))
        keep = []
        for j in range(n):
            hits = [tree.ray_cast((x, y0 - .07, z), (0, 1, 0)) for x, z in zip(xs[j], zs[j])]
            if any(hit is None for hit, *_ in hits):
                continue
            for k, (hit, normal, face, _) in enumerate(hits):
                strand[j, k] = hit + normal * (.00014 + .00044 * np.sin(t[k] * 2.45))
                triangle = indices[face]
                a, b, c = points[triangle]
                e, f = b - a, c - a
                d = np.asarray(hit) - a
                area = np.cross(e, f)
                dual = area / max(area @ area, 1e-18)
                w1, w2 = np.cross(d, f) @ dual, np.cross(e, d) @ dual
                anchors.append(triangle)
                weights.append((1 - w1 - w2, w1, w2))
            keep.append(j)
        all_paths.append(strand[keep])
        fine = (.28 * head + .29 * tail + .13 * abs(row) + .20 * fringe).ravel()
        widths.append((rng.uniform(.000078, .000119, n) * (1 - fine))[keep])
        tones.append(np.clip(rng.uniform(.04, .73, n) + .54 * fine, 0, 1)[keep])
    return (np.concatenate(all_paths), np.concatenate(widths), np.asarray(anchors),
            np.asarray(weights), np.concatenate(tones))


def build(body, obj, points, cage, rng, male, brows):
    """Reuse the MPFB object's name and armature, replacing the two default cards with tapered strips."""
    if brows:
        paths, radii, indices, weights, tone = _brows(body, points, cage, rng, male)
    else:
        paths, radii, indices, weights, tone = _lashes(points, rng, male)
    t = np.linspace(0, 1, _STEPS)
    tangent = np.gradient(paths, axis=1)
    across = np.cross(tangent, (0, -1, 0))
    across /= np.maximum(np.linalg.norm(across, axis=2, keepdims=True), 1e-10)
    across *= (radii[:, None] * (1 - .935 * t**1.62))[..., None]
    coords = np.stack((paths + across, paths - across), axis=2).reshape(-1, 3)
    rows = np.arange(len(coords)).reshape(len(paths), _STEPS, 2)
    faces = rows[:, :-1, 0].reshape(-1, 1) + (0, 1, 3, 2)
    mesh = obj.data
    mesh.clear_geometry()
    mesh.from_pydata(coords, [], faces)
    mesh.update()
    mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), bool))
    obj.vertex_groups.clear()
    obj.vertex_groups.new(name="head").add(list(range(len(coords))), 1, "REPLACE")
    # UV.x chooses pigment. UV.y follows the hair from its root to the finer tip.
    uv = np.empty((len(paths), _STEPS, 2, 2), "f")
    uv[..., 0] = tone[:, None, None] * .94 + (.015, .045)
    uv[..., 1] = (.02 + .96 * t)[:, None]
    layer = mesh.uv_layers.active or mesh.uv_layers.new()
    layer.data.foreach_set("uv", uv.reshape(-1, 2)[faces].ravel())
    mesh["wasd_roots"] = indices.astype("i").ravel().tolist()
    mesh["wasd_weights"] = weights.astype("f").ravel().tolist()
    mesh["wasd_brows"] = brows
    # Only the base of a curved lash rests on the skin.
    return (paths if brows else paths[:, :1]).reshape(-1, 3)


def fitting(mesh):
    count = 3 if mesh["wasd_brows"] else 2
    repeat = 2 if mesh["wasd_brows"] else 2 * _STEPS
    return tuple(np.repeat(np.asarray(mesh[key]).reshape(-1, count), repeat, axis=0)
                 for key in ("wasd_roots", "wasd_weights"))


def tilt(rest, delta):
    """Fold upper lashes down with a blink instead of letting them point back up into the closed eye."""
    shift = delta.reshape(-1, _STEPS, 2, 3)
    path = rest.reshape(shift.shape)
    stems = path - path[:, :1]
    angle = np.clip(-shift[:, :1, :, 2] / .008, 0, 1) * .97
    shift[..., 1] += (np.cos(angle) - 1) * stems[..., 1] - np.sin(angle) * stems[..., 2]
    shift[..., 2] += np.sin(angle) * stems[..., 1] + (np.cos(angle) - 1) * stems[..., 2]
