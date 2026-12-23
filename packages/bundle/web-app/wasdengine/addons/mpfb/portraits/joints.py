"""Adjust pigment and skin folds on the two mirrored HM08 limb charts."""

import numpy as np


def _fade(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def _blur(patch, radius):
    """Separate broad changes in skin color from fine texture within the kneecap patch."""
    for axis in (0, 1):
        pad = [(0, 0)] * 3
        pad[axis] = (radius + 1, radius)
        total = np.cumsum(np.pad(patch, pad, mode="edge"), axis=axis)
        length = radius * 2 + 1
        if axis:
            patch = (total[:, length:] - total[:, :-length]) / length
        else:
            patch = (total[length:] - total[:-length]) / length
    return patch


def _pigment(rgb, u, v):
    # Some stock skins have a strong red cast and baked-in shadows over the
    # patella. Sample this leg's own outer skin before adjusting its center.
    side = rgb[(u > 40) & (u < 51) & (abs(v) < 14)]
    middle = rgb[(abs(u) < 9) & (abs(v) < 11)]
    if not len(side) or not len(middle):
        return
    tone = np.median(side, axis=0)
    r, g, _ = tone - np.median(middle, axis=0)
    red = _fade((g + .7 * (g - r) - .025) / .125)
    # The inner seam angles across the shin. Fade out before it.
    radius = ((u + .25 * v) / 39)**2 + ((v + 3) / 51)**2
    strength = _fade((1 - radius) / .82) * (.14 + .81 * red)
    base = _blur(rgb, max(1, round(rgb.shape[0] * .027)))
    # Preserve pores and most of the source mottling, including in lightened areas.
    target = tone * np.array([.998, .979, .974], "f")
    rgb += strength[..., None] * (target - base - .28 * (rgb - base))


def _folds(across, along, length, spread, age, rng):
    """A broken main crease with shorter, shallower lines on either side."""
    x = across / length
    y = along + .52 * np.sin(7 * x + rng.uniform(-3, 3)) + rng.uniform(-1.6, 1.6) * x
    lines = np.exp(-x**4 - (y / spread)**2)
    for sign in (-1, 1):
        t = x + rng.uniform(-.4, .4)
        d = y - sign * rng.uniform(2.3, 4.7) + rng.uniform(-2.5, 2.5) * t
        lines += .51 * np.exp(-(t / .78)**4 - (d / (.72 * spread))**2)
    return lines * (.58 + .73 * _fade((age - 18) / 53))


def _paint(rgb, height, orm, shape, lines):
    rgb *= (1 + .032 * shape - .055 * lines)[..., None]
    height += .14 * shape - .107 * lines
    orm[..., 0] *= 1 - .085 * lines
    orm[..., 1] = np.clip(orm[..., 1] + .053 * lines - .023 * shape, .24, .88)


def apply(body, rgb, seed, age, relief=()):
    """Correct knee color on every tier. Only heroes supply height and ORM for fine folds."""
    mesh = body.data
    layer = mesh.uv_layers.active.data
    uv = np.empty((len(layer), 2), "f")
    layer.foreach_get("uv", uv.ravel())
    indices = np.empty(len(layer), "i")
    mesh.loops.foreach_get("vertex_index", indices)
    size = rgb.shape[0]
    rng = np.random.default_rng([seed, 107])

    def patch(sign, landmarks, width, depth):
        # These vertices lie inside the chart, so all their loops agree.
        center = uv[np.isin(indices, landmarks)].mean(axis=0)
        x0, y0 = np.maximum(0, np.floor((center - (width, depth)) * size)).astype(int)
        x1, y1 = np.minimum(size, np.ceil((center + (width, depth)) * size)).astype(int)
        u = ((np.arange(x0, x1, dtype="f") + .5) / size - center[0]) * (1000 * sign)
        v = ((np.arange(y0, y1, dtype="f") + .5) / size - center[1]) * 1000
        rect = np.s_[y0:y1, x0:x1]
        return u[None, :], v[:, None], [m[rect] for m in (rgb, *relief)]

    # Offsets pair the opposite knee and elbow rings on the HM08 base mesh.
    # Local chart slopes convert thousandths of a UV tile to roughly mm.
    for sign, knee, arm in ((1, 0, 0), (-1, 6618, 6668)):
        u, v, maps = patch(sign, [11242 - knee, 11230 - knee], .054, .056)
        _pigment(maps[0], u, v)
        if not relief:
            continue
        x, y = 1.84 * u + .48 * v, 2.8 * v - .24 * u
        # Round the patella above the narrower tendon and hollow its edges.
        rim = (x / 21)**2 + (y / 27)**2
        shape = .83 * np.exp(-rim) - .44 * np.exp(-((rim - 1.27) / .68)**2)
        shape += .35 * np.exp(-(x / 10)**2 - ((y + 41) / 22)**2)
        lines = _folds(x, y + 26 - .012 * x**2, 21, 1.22, age, rng)
        lines += .48 * _folds(x, y - 28 + .006 * x**2, 19, .9, age, rng)
        _paint(*maps, shape, lines)

        # The flexion line behind the knee sits on the opposite side of the UV island.
        u, v, maps = patch(sign, [11244 - knee], .023, .014)
        x, y = 2.27 * u, 2.15 * v + .18 * u
        lines = _folds(x, y - 1 + .003 * x**2, 27, 1.08, age, rng)
        _paint(*maps, -.45 * np.exp(-(x / 22)**2 - (y / 9)**2), lines)

        # The inner elbow folds across the arm. The outer crease cups its tip.
        u, v, maps = patch(sign, [9998 - arm, 10032 - arm], .018, .024)
        x, y = 2.12 * v, 1.89 * u - .33 * v
        lines = _folds(x, y - .004 * x**2, 24, 1.18, age, rng)
        _paint(*maps, -.51 * np.exp(-(x / 22)**2 - (y / 9)**2), lines)

        u, v, maps = patch(sign, [10042 - arm, 10024 - arm], .017, .011)
        x, y = 2.84 * v + .39 * u, 2.22 * u
        tip = np.exp(-(x / 13)**2 - (y / 16)**2)
        lines = _folds(x, y - 6 + .016 * x**2, 13, .94, age, rng)
        _paint(*maps, tip - .68 * np.sqrt(tip), lines)
