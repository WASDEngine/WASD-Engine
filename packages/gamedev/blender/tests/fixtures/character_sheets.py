"""Draws the sheets of a figure that is made of balls, so that every view, depth, and part of it is known exactly.

Lengths are shares of the figure's height: x runs to its left, y from its soles to its crown, and z to its front."""

import struct
import zlib

import numpy as np

SKIN, GREEN, BROWN = (0.85, 0.66, 0.5), (0.2, 0.5, 0.3), (0.35, 0.22, 0.15)
RED, PINK, DARK = (0.6, 0.1, 0.1), (0.9, 0.5, 0.55), (0.1, 0.1, 0.15)

LABEL = b'<x:xmpmeta xmlns:x="adobe:ns:meta/">made by an image model</x:xmpmeta>'
"""The metadata of every drawing, as image models write it."""

TAIL = ((0, 0.50, -0.06), (0, 0.42, -0.2), (0, 0.40, -0.33), (0, 0.46, -0.44))
"""Where the tail runs."""


def line(*places, start, end, color, part='body', count=30):
    """Balls along a line of places, from one radius to another."""
    places = np.array(places, float)
    length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(places, axis=0), axis=1))]
    along = np.linspace(0, length[-1], count)
    centers = np.stack([np.interp(along, length, places[:, i]) for i in range(3)], 1)
    return [(*center, radius, color, part) for center, radius in zip(centers, np.linspace(start, end, count))]


def cape_back(x, y):
    """Where the outside of the cape is at a place of the front view."""
    return -0.135 - 0.06 * (0.79 - y) / 0.6 + 0.006 * np.cos(x * 70)


def figure(tail=False, cape=False, arms='out'):
    """The balls of the figure: a place, a radius, a color, and a part each. ``arms`` are ``out`` to the sides, ``down``,
    or ``none``."""
    balls = [(0, 0.92, 0, 0.08, SKIN, 'body'), (0, 0.93, -0.012, 0.079, BROWN, 'body'), (0, 0.905, 0.082, 0.014, SKIN, 'body')]
    balls += [(side * 0.03, 0.935, 0.07, 0.013, DARK, 'body') for side in (-1, 1)]
    balls += line((0, 0.8, 0), (0, 0.87, 0), start=0.036, end=0.036, color=SKIN)
    balls += line((0, 0.56, 0), (0, 0.745, 0), start=0.085, end=0.1, color=GREEN)
    balls += line((-0.11, 0.775, 0), (0.11, 0.775, 0), start=0.045, end=0.045, color=GREEN)
    balls += line((-0.05, 0.52, 0), (0.05, 0.52, 0), start=0.075, end=0.075, color=BROWN)
    for side in (-1, 1):
        balls += line((side * 0.066, 0.48, 0), (side * 0.075, 0.06, 0), start=0.056, end=0.032, color=BROWN, count=60)
        balls += line((side * 0.075, 0.026, -0.015), (side * 0.08, 0.026, 0.09), start=0.027, end=0.025, color=DARK)
        if arms == 'none':
            continue
        places = [(0.13, 0.775, 0, 0.037, GREEN), (0.41, 0.775, 0, 0.024, SKIN), (0.44, 0.775, 0, 0.031, SKIN)]
        fingers = [((0.46, 0.775 + 0.014 * i, 0), (0.53, 0.775 + 0.034 * i, 0), 0.007) for i in (-1.5, -0.5, 0.5, 1.5)]
        fingers.append(((0.43, 0.8, 0), (0.437, 0.858, 0), 0.008))
        limb = line(places[0][:3], places[1][:3], start=0.037, end=0.024, color=GREEN, count=50)
        limb += line(places[1][:3], places[2][:3], start=0.024, end=0.031, color=SKIN)
        for root, tip, radius in fingers:
            limb += line(root, tip, start=radius, end=radius, color=SKIN)
        for x, y, z, radius, color, part in limb:
            if arms == 'down':
                x, y = 0.15 + 0.1 * (x - 0.13), 0.775 - (x - 0.13)
            balls.append((side * x, y, z, radius, color, part))
    if tail:
        balls += line(*TAIL, start=0.032, end=0.014, color=PINK, part='tail', count=80)
    if cape:
        for y in np.linspace(0.19, 0.79, 110):
            half = np.interp(y, (0.19, 0.79), (0.19, 0.115))
            balls += [(x, y, cape_back(x, y) + 0.008, 0.008, RED, 'cape') for x in np.linspace(-half, half, 60)]
    return balls


def view(balls, side, size):
    """One view of the balls, ``size`` pixels high from the soles to the crown: colors, coverage, nearness, and, by its
    name, the coverage of each part, all in an image whose middle column is x = 0."""
    fine = 2
    unit = size * fine
    half = int(0.62 * unit)
    high = int(1.02 * unit)
    near = np.full((high, 2 * half), -9.0)
    which = np.full(near.shape, -1)
    turn = {'front': (1, 1, 0, 2), 'back': (-1, -1, 0, 2), 'left': (-1, 1, 2, 0), 'right': (1, -1, 2, 0)}[side]
    for number, ball in enumerate(balls):
        u, v, w, radius = turn[0] * ball[turn[2]], ball[1], turn[1] * ball[turn[3]], ball[3]
        columns = np.arange(max(0, int((u - radius) * unit) + half - 1), min(2 * half, int((u + radius) * unit) + half + 2))
        rows = np.arange(max(0, high - int((v + radius) * unit) - 2), min(high, high - int((v - radius) * unit) + 1))
        across = (columns + 0.5 - half) / unit - u
        down = (high - rows - 0.5) / unit - v
        room = radius ** 2 - across[None] ** 2 - down[:, None] ** 2
        place = np.ix_(rows, columns)
        height = np.where(room > 0, w + np.sqrt(np.maximum(room, 0)), -9)
        closer = height > near[place]
        near[place] = np.where(closer, height, near[place])
        which[place] = np.where(closer, number, which[place])
    shown = which >= 0
    colors = np.array([ball[4] for ball in balls])[which]
    parts = np.array([ball[5] for ball in balls])[which]

    def small(values):
        values = values[:high // fine * fine].astype(float)
        return values.reshape(high // fine, fine, half * 2 // fine, fine, -1).mean((1, 3))

    cover = small(shown)
    rgb = small(colors * shown[..., None]) / np.maximum(cover, 1e-6)
    depth = small(np.where(shown, near, 0)) / np.maximum(cover, 1e-6)
    return rgb, cover[..., 0], depth[..., 0], {part: small(shown & (parts == part))[..., 0] for part in ('body', 'cape', 'tail')}


def pair(first, second, width=1600, height=900, apart=0.25):
    """A sheet with two images, whose middles are ``apart`` of its width from its middle and whose feet are level."""
    sheet = np.zeros((height, width, first.shape[2]))
    for image, middle in ((first, 0.5 - apart), (second, 0.5 + apart)):
        rows, columns = image.shape[:2]
        top, left = height - 90 - rows, int(middle * width) - columns // 2
        a, b = max(0, left), min(width, left + columns)
        t = max(0, top)
        place = sheet[t:top + rows, a:b]
        np.maximum(place, image[t - top:, a - left:b - left], out=place)
    return sheet


def sheets(tail=False, cape=False, size=660):
    """All five sheets of a figure, by their names, as images with values from 0 to 1."""
    balls, bare = figure(tail, cape), figure(tail, cape, arms='none')
    seen = {side: view(balls if side in ('front', 'back') else bare, side, size) for side in ('front', 'back', 'left', 'right')}

    def drawing(side):
        rgb, cover, _, _ = seen[side]
        return np.dstack([rgb, cover])

    def relief(side):
        _, cover, depth, _ = seen[side]
        low, high = depth[cover > 0.5].min(), depth[cover > 0.5].max()
        gray = np.clip(0.15 + 0.85 * (depth - low) / (high - low), 0, 1) * (cover > 0.5)
        return np.repeat(gray[..., None], 3, 2)

    def parts(side):
        _, _, _, of = seen[side]
        return np.stack([of['body'] + of['cape'], of['body'], of['body'] + of['tail']], 2)

    return {
        'body': pair(drawing('front'), drawing('back')), 'sides': pair(drawing('left'), drawing('right')),
        'relief': pair(relief('front'), relief('back')),
        **({'body_parts': pair(parts('front'), parts('back')), 'sides_parts': pair(parts('left'), parts('right'))}
           if tail or cape else {}),
    }


def save(path, image):
    """Write an image as a PNG file that carries LABEL."""
    values = (np.clip(image, 0, 1) * 255 + 0.5).astype(np.uint8)
    height, width, channels = values.shape
    rows = np.concatenate([np.zeros((height, 1), np.uint8), values.reshape(height, -1)], 1)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, {3: 2, 4: 6}[channels], 0, 0, 0))
                + chunk(b'iTXt', b'XML:com.adobe.xmp\0\0\0\0\0' + LABEL) + chunk(b'IDAT', zlib.compress(rows.tobytes(), 1))
                + chunk(b'IEND', b''))
    return path
