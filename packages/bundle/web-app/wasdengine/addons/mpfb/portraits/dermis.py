"""Bake skin microstructure in the original MakeHuman body UVs."""

import numpy as np

from . import hands, joints


def _pores(rng):
    """Tileable pore openings and shallow, intersecting skin furrows."""
    n = 256
    y, x = np.mgrid[:n, :n].astype("f")

    def field(freq, slant):
        grid = rng.standard_normal((freq // 4, freq), dtype="f")
        u = (x + slant * y) * freq / n
        v = y * freq / (n * 4)
        i, j = np.floor(u).astype("i"), np.floor(v).astype("i")
        a, b = u - i.astype("f"), v - j.astype("f")
        lo = grid[j, i % freq] * (1 - a) + grid[j, (i + 1) % freq] * a
        # The slant has moved the columns by the time the tile starts over.
        j, i = (j + 1) % len(grid), i - (j + 1) // len(grid) * int(slant * freq)
        hi = grid[j, i % freq] * (1 - a) + grid[j, (i + 1) % freq] * a
        return lo * (1 - b) + hi * b

    furrows = np.minimum(field(96, .5), field(80, -1))
    pits = np.maximum(rng.standard_normal((n, n), dtype="f") - 1.32, 0)
    for axis in (0, 1):
        pits += .27 * (np.roll(pits, 1, axis) + np.roll(pits, -1, axis))
    return .037 * furrows - .092 * pits, np.minimum(pits, 1)


def bake(body, source, size, seed, age):
    """Upsample diffuse pigment separately from new, seed-specific surface relief."""
    rng = np.random.default_rng([seed, 821])
    grain, pits = _pores(rng)
    rgb = np.empty((size, size, 3), "f")
    height = np.empty((size, size), "f")
    orm = np.empty_like(rgb)
    # Interpolate the two axes separately. This bounds intermediate images
    # to the width of the output times the depth of one band of source rows.
    def axis(length):
        p = (np.arange(size, dtype="f") + .5) * (length / size) - .5
        p = np.clip(p, 0, length - 1.001)
        i = p.astype("i")
        return i, (p - i.astype("f"))[:, None]

    x, dx = axis(source.shape[1])
    y, dy = axis(source.shape[0])
    # Separate, nonrepeating pigment fields for the capillary network and
    # patches of melanin. Their spacing stays independent of the source skin.
    def field(step):
        length = size // step + 1
        values = rng.standard_normal((length, length), dtype="f")
        i, t = axis(length)
        return values[:, i] * (1 - t.T) + values[:, i + 1] * t.T, i, t

    def sample(data, band):
        values, i, t = data
        return values[i[band]] * (1 - t[band]) + values[i[band] + 1] * t[band]

    flush, pigment = field(38), field(9)
    for start in range(0, size, len(grain)):
        band = slice(start, start + len(grain))
        bottom = y[start]
        rows = source[bottom:y[band][-1] + 2]
        columns = rows[:, x] * (1 - dx) + rows[:, x + 1] * dx
        j = y[band] - bottom
        fraction = dy[band, None]
        rgb[band] = columns[j] * (1 - fraction) + columns[j + 1] * fraction
        # Bound the pigment independently of the pore relief. Large negative
        # excursions in green and blue otherwise leave red islands on the skin.
        melanin = .012 * np.tanh(sample(pigment, band))
        warmth = np.tanh(sample(flush, band))
        for channel, color in enumerate((.003, .006, .007)):
            rgb[band, :, channel] *= 1 + melanin + color * warmth
        height[band].reshape(len(grain), -1, len(grain))[:] = grain[:, None]
        orm[band, :, 0] = 1
        orm[band, :, 1].reshape(len(grain), -1, len(grain))[:] = (.54 + .081 * pits + .27 * grain)[:, None]
        orm[band, :, 2] = 0
    joints.apply(body, rgb, seed, age, relief=(height, orm))
    hands.apply(body, rgb, height, orm, seed, age)
    return rgb, height, orm
