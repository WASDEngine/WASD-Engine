"""Array helpers that the carver and the painter share: blurs, distances, resampling, fills, and connected parts.
numpy only, so that they run without a scene."""

import math

import numpy as np


def smoothstep(low, high, x):
    """0 below ``low``, 1 above ``high``, and an S-curve between them."""
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def runs(row, least=1):
    """The runs of True places in ``row`` that are at least ``least`` long, as (start, end) pairs."""
    steps = np.diff(np.r_[0, np.asarray(row).astype(np.int8), 0])
    starts, ends = np.where(steps == 1)[0], np.where(steps == -1)[0]
    return [(int(a), int(b)) for a, b in zip(starts, ends) if b - a >= least]


def _box_sizes(sigma):
    """Three box widths whose running means come close to a Gaussian of ``sigma``."""
    ideal = math.sqrt(4 * sigma * sigma + 1)
    low = int(ideal) | 1
    if low > ideal:
        low -= 2
    count = round((12 * sigma * sigma - 3 * low * low - 12 * low - 9) / (-4 * low - 4))
    return [low if i < count else low + 2 for i in range(3)]


def blur(a, sigma, axes=(0, 1)):
    """Gaussian blur along ``axes``; beyond an edge its last value goes on."""
    a = np.asarray(a, np.float32)
    if sigma <= 0.05:
        return a
    reach = max(1, math.ceil(sigma * 3))
    kernel = np.exp(-np.arange(-reach, reach + 1) ** 2 / (2 * sigma * sigma)).astype(np.float32)
    kernel /= kernel.sum()
    for axis in axes:
        b = np.moveaxis(a, axis, 0)
        n = len(b)
        if 2 * reach + 1 > 24 and n > 8:
            # Long kernels take three box blurs by running sums, whose cost does not grow with the reach.
            for size in _box_sizes(sigma):
                half = size // 2
                padded = np.concatenate([np.repeat(b[:1], half + 1, 0), b, np.repeat(b[-1:], half, 0)])
                total = np.cumsum(padded, 0, dtype=np.float64)
                b = ((total[size:] - total[:-size]) / size).astype(np.float32)
        else:
            padded = np.concatenate([np.repeat(b[:1], reach, 0), b, np.repeat(b[-1:], reach, 0)])
            out = np.zeros_like(b)
            for i, weight in enumerate(kernel):
                out += weight * padded[i:i + n]
            b = out
        a = np.moveaxis(b, 0, axis)
    return np.ascontiguousarray(a)


def blur_line(values, sigma):
    """Gaussian blur of a 1D array."""
    return blur(np.asarray(values, np.float32)[:, None], sigma, (0,))[:, 0]


def blur_inside(a, mask, sigma):
    """Blur of the values inside a mask by those inside alone."""
    weight = mask.astype(np.float32)
    if a.ndim > weight.ndim:
        weight = weight[..., None]
    return blur(a * weight, sigma) / np.maximum(blur(weight, sigma), 1e-4)


def distance(mask, limit=3000):
    """Distance of each True pixel to the nearest False one, at most ``limit``."""
    h, w = mask.shape
    index = np.arange(w, dtype=np.float32)
    left = np.maximum.accumulate(np.where(mask, -1e6, index), 1)
    right = np.minimum.accumulate(np.where(mask, 1e6, index)[:, ::-1], 1)[:, ::-1]
    along = np.minimum(np.minimum(index - left, right - index), limit).astype(np.float32) ** 2
    out = along.copy()
    for step in range(1, h):
        square = float(step * step)
        if step > limit or square >= out.max():
            break
        np.minimum(out[step:], along[:-step] + square, out=out[step:])
        np.minimum(out[:-step], along[step:] + square, out=out[:-step])
    return np.sqrt(out).astype(np.float32)


def signed_distance(cover):
    """Distance in pixels to the edge of a soft mask (coverage from 0 to 1), positive inside."""
    inside = cover > 0.5
    d = distance(inside) - distance(~inside)
    d = np.where(inside, d - 0.5, d + 0.5)
    fine = np.clip(cover - 0.5, -0.5, 0.5) * 0.5 + d * 0.5
    return np.where(np.abs(d) < 1.5, fine, d).astype(np.float32)


def outline_distance(cover, step, reach=5):
    """Signed distance to the outline of ``cover`` in cells of ``step`` by ``step`` pixels, positive inside, exact to
    a fraction of a cell and cut off at ``reach`` cells."""
    limit = reach * step
    inside = cover > 0.5
    d = np.where(inside, distance(inside, limit + 2) - 0.5, 0.5 - distance(~inside, limit + 2))
    fine = np.clip(cover - 0.5, -0.5, 0.5) + np.sign(d) * np.maximum(np.abs(d) - 0.5, 0)
    d = np.where(np.abs(d) < 1, fine, d)
    cells = resize(blur(d, step * 0.45), cover.shape[0] // step, cover.shape[1] // step)
    return np.clip(cells / step, -reach, reach)


def sample(a, y, x, fill=0.0):
    """Bilinear lookup at fractional rows and columns. Outside, the value is ``fill``, or that of the nearest edge
    when ``fill`` is None."""
    h, w = a.shape[:2]
    y0, x0 = np.floor(y).astype(int), np.floor(x).astype(int)
    fy, fx = (y - y0).astype(np.float32), (x - x0).astype(np.float32)
    if a.ndim == 3:
        fy, fx = fy[..., None], fx[..., None]

    def at(row, column):
        value = a[np.clip(row, 0, h - 1), np.clip(column, 0, w - 1)]
        if fill is None:
            return value
        ok = (row >= 0) & (row < h) & (column >= 0) & (column < w)
        return np.where(ok[..., None] if a.ndim == 3 else ok, value, fill)

    top = at(y0, x0) * (1 - fx) + at(y0, x0 + 1) * fx
    bottom = at(y0 + 1, x0) * (1 - fx) + at(y0 + 1, x0 + 1) * fx
    return (top * (1 - fy) + bottom * fy).astype(np.float32)


def resize(a, height, width):
    """Resample to a size: by area when it shrinks, linearly when it grows."""
    for axis, n in ((0, height), (1, width)):
        old = a.shape[axis]
        if old == n:
            continue
        b = np.moveaxis(a, axis, 0)
        shape = (-1,) + (1,) * (b.ndim - 1)
        if n < old:
            total = np.concatenate([np.zeros_like(b[:1], np.float64), np.cumsum(b, 0, dtype=np.float64)])
            edges = np.linspace(0, old, n + 1)
            i = np.minimum(edges.astype(int), old - 1)
            f = (edges - i).reshape(shape)
            b = np.diff(total[i] * (1 - f) + total[i + 1] * f, axis=0) / (old / n)
        else:
            places = np.clip((np.arange(n) + 0.5) * old / n - 0.5, 0, old - 1)
            i = np.minimum(places.astype(int), old - 2)
            f = (places - i).reshape(shape)
            b = b[i] * (1 - f) + b[i + 1] * f
        a = np.moveaxis(b, 0, axis).astype(np.float32)
    return np.ascontiguousarray(a)


def _halved(a):
    """An even-sized array's 2 x 2 sums."""
    return a[::2, ::2] + a[1::2, ::2] + a[::2, 1::2] + a[1::2, 1::2]


def _evened(a):
    """The array with a row and a column of zeros where its size is odd."""
    h, w = a.shape[:2]
    return np.pad(a, [(0, h % 2), (0, w % 2)] + [(0, 0)] * (a.ndim - 2))


def bleed(values, weight):
    """H x W x C values carried outward from where ``weight`` is 1 to where it is 0, from coarse to fine."""
    stack = []
    v = weight.astype(np.float32)
    c = values * v[..., None]
    while min(v.shape) > 2:
        stack.append((c, v))
        total = _halved(_evened(v))
        v = np.minimum(total, 1)
        c = _halved(_evened(c)) / np.maximum(total, 1e-6)[..., None] * v[..., None]
    out = c / np.maximum(v[..., None], 1e-6)
    for c, v in reversed(stack):
        h, w = v.shape
        up = np.repeat(np.repeat(out, 2, 0), 2, 1)[:h, :w]
        if min(h, w) > 8:
            up = (up + np.roll(up, 1, 0) + np.roll(up, 1, 1) + np.roll(up, (1, 1), (0, 1))) / 4
        out = c + up * (1 - v[..., None])
    return out


def inflate(mask, sweeps=60):
    """The membrane over a mask: u with a Laplacian of -1 inside and 0 outside, so that sqrt(2u) is how far a limb of
    that outline stands out when it is round. Multigrid with red-black relaxation."""
    small = min(mask.shape) <= 12
    if small:
        u = np.zeros(mask.shape, np.float32)
    else:
        h, w = mask.shape
        coarse = _halved(_evened(mask.astype(np.float32))) / 4
        u = resize(inflate(coarse, sweeps), coarse.shape[0] * 2, coarse.shape[1] * 2)[:h, :w] * 4
    u, inside = np.pad(u, 1), np.pad(mask, 1)
    yy, xx = np.indices(u.shape)
    red = ((yy + xx) & 1).astype(bool)
    relax = 1.0 if small else 1.6
    for _ in range(sweeps):
        for half in (red, ~red):
            mean = np.zeros_like(u)
            mean[1:-1, 1:-1] = (u[:-2, 1:-1] + u[2:, 1:-1] + u[1:-1, :-2] + u[1:-1, 2:] + 1) / 4
            u = np.where(half, (u + relax * (mean - u)) * inside, u)
    return u[1:-1, 1:-1]


def label(mask):
    """Connected parts of a mask by its four neighbours: the number of each pixel's part, 0 outside, and how many parts
    there are."""
    out = np.zeros(mask.shape, np.int32)
    parent = [0]

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    above = []
    for y, row in enumerate(mask):
        current = []
        for a, b in runs(row):
            part = 0
            for c, d, other in above:
                if c < b and a < d:
                    other = root(other)
                    if part and other != part:
                        parent[max(other, part)] = min(other, part)
                    part = min(other, part) if part else other
            if not part:
                part = len(parent)
                parent.append(part)
            out[y, a:b] = part
            current.append((a, b, part))
        above = current
    names, compact = np.unique([root(i) for i in range(len(parent))], return_inverse=True)
    return compact[out], len(names) - 1


def tamed(slope_y, slope_x, mask, reach, most):
    """Slopes made gentler around the places where they are steeper than ``most`` on average over ``reach``, by one
    factor for all of a neighborhood, which keeps their pattern. Returns that factor."""
    steep = np.sqrt(np.maximum(blur_inside(slope_y ** 2 + slope_x ** 2, mask, reach), 1e-12))
    return np.minimum(most / steep, 1)
