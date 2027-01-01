"""The character's skin: flat patches of its surface, packed into one square, and what each point of it takes from the
drawings. Every place takes the color of the drawing that sees it straightest, never an average, so that the drawings'
fine strokes stay sharp; only along the line where two drawings meet do their tones come together."""

import numpy as np

from .drawings import ROWS, STEP
from .field import bleed, blur, distance, resize, sample, smoothstep, tamed
from .mesh import beside, normals, spread, unit

BODY, CAPE, TAIL = range(3)
"""The numbers of ``carve.PARTS``."""

FRONT, BACK, LEFT, RIGHT, UP, DOWN = range(6)
"""The directions that a patch is laid out from."""

DIRECTIONS = np.array([(0, -1, 0), (0, 1, 0), (1, 0, 0), (-1, 0, 0), (0, 0, 1), (0, 0, -1)], float)

LIKED = {BODY: (1.3, 1.3, 1, 1, 0.82, 0.82), CAPE: (1.7, 1.7, 0.9, 0.9, 0.5, 0.5), TAIL: (0.1, 0.1, 1.5, 1.5, 0.1, 0.1)}
"""How much each part likes its patches seen from each direction."""

PALE = (0.010, 0.020)
"""Steps of the relief's brightness below which fine and broad detail is the noise of its 256 grays."""


def _joined(key, across):
    """A number per triangle that all triangles of a connected patch with the same key share."""
    patch = np.arange(len(key))
    while True:
        low = patch.copy()
        for side in range(3):
            near = across[:, side]
            same = near >= 0
            same[same] = key[near[same]] == key[same]
            low[same] = np.minimum(low[same], patch[near[same]])
        low = low[low]
        if (low == patch).all():
            return patch
        patch = low


def patches(points, triangles, part, pit):
    """Divide the surface: the direction that each triangle is laid out from, and the number of its patch. ``part``
    numbers each triangle's part, and ``pit`` is how far out the arms begin."""
    smooth, flat = normals(points, triangles)
    facing = unit(smooth[triangles].sum(1) + flat)
    across = beside(triangles, len(points))
    score = facing @ DIRECTIONS.T * np.array([LIKED[i] for i in range(3)])[part]
    agreed = score.copy()
    for _ in range(24):
        agreed = 0.5 * score + 0.5 * (agreed[across] * (across >= 0)[..., None]).sum(1) / 3
    direction = agreed.argmax(1)
    # A triangle that its patch would see from behind or from the side goes its own way.
    lost = (facing * DIRECTIONS[direction]).sum(1) < 0.10
    direction[lost] = score[lost].argmax(1)
    out = points[triangles].mean(1)[:, 0]
    zone = np.where((np.abs(out) > pit) & (part == BODY), np.sign(out), 0).astype(int) + 1 + 3 * part
    area = np.linalg.norm(np.cross(points[triangles[:, 1]] - points[triangles[:, 0]],
                                   points[triangles[:, 2]] - points[triangles[:, 0]]), axis=1)
    for turn in range(12):
        patch = _joined(direction * 9 + zone, across)
        small = np.bincount(patch, area, len(triangles))[patch] < 0.004 * area.sum()
        if not small.any() or turn == 11:
            return direction, patch
        # A crumb joins the patch beside it that suits it best.
        votes = {}
        crumbs = np.where(small)[0]
        for side in range(3):
            near = across[crumbs, side]
            there = near >= 0
            there[there] = patch[near[there]] != patch[crumbs[there]]
            for crumb, vote in zip(patch[crumbs[there]], direction[near[there]]):
                votes.setdefault(crumb, []).append(vote)
        for crumb, near in votes.items():
            mine = patch == crumb
            direction[mine] = max(set(near), key=lambda one: (score[mine][:, one].mean()
                                                              + near.count(one) / len(near) / 10))


def _flattened(points, triangles, direction):
    """Each triangle's corners as its direction sees them, in meters."""
    x, y, z = np.moveaxis(points[triangles], -1, 0)
    across = np.choose(direction[:, None], [x, -x, y, -y, x, x])
    return np.stack([across, np.where(direction[:, None] < UP, z, np.where(direction[:, None] == UP, y, -y))], -1)


def cover(corners, size, reach=1.0):
    """Which triangle covers each texel of a square of ``size`` texels, or -1, and where in it the texel lies, as the
    weights of its corners. Texels up to ``reach`` outside an edge count too."""
    p = corners * size - 0.5
    a, e1, e2 = p[:, 0], p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]
    double = e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]
    low, high = np.floor(p.min(1) - reach).astype(int), np.ceil(p.max(1) + reach).astype(int)
    span = np.where(np.abs(double) > 1e-9, (high - low + 1).max(1), 0)
    length = np.stack([np.linalg.norm(p[:, (i + 2) % 3] - p[:, (i + 1) % 3], axis=1) for i in range(3)], 1)
    tall = np.abs(double)[:, None] / np.maximum(length, 1e-6)
    face = -np.ones((size, size), np.int32)
    weight = np.zeros((size, size, 3), np.float32)
    nearest = np.full((size, size), -1e9, np.float32)
    below = 0
    for n in (4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 256, 512, 1024, 2048):
        chosen = np.where((span > below) & (span <= n))[0]
        below = n
        step = max(1, 4_000_000 // (n * n))
        for start in range(0, len(chosen), step):
            s = chosen[start:start + step]

            def each(values):
                return values[s][:, None, None]

            x = each(low[:, 0]) + np.arange(n)[None, None]
            y = each(low[:, 1]) + np.arange(n)[None, :, None]
            dx, dy = x - each(a[:, 0]), y - each(a[:, 1])
            b1 = (dx * each(e2[:, 1]) - dy * each(e2[:, 0])) / each(double)
            b2 = (dy * each(e1[:, 0]) - dx * each(e1[:, 1])) / each(double)
            b0 = 1 - b1 - b2
            inside = np.minimum(np.minimum(b0 * each(tall[:, 0]), b1 * each(tall[:, 1])), b2 * each(tall[:, 2]))
            x, y = np.broadcast_arrays(x, y)
            hit = (inside > -reach) & (x >= 0) & (x < size) & (y >= 0) & (y < size)
            number = np.broadcast_to(s[:, None, None], hit.shape)[hit]
            x, y, near = x[hit], y[hit], np.minimum(inside[hit], 0)
            corner = np.stack([b0[hit], b1[hit], b2[hit]], 1)
            order = np.argsort(near, kind='stable')
            order = order[near[order] > nearest[y[order], x[order]]]
            x, y = x[order], y[order]
            nearest[y, x], face[y, x], weight[y, x] = near[order], number[order], corner[order]
    weight = np.clip(weight, 0, 1)
    return face, weight / np.maximum(weight.sum(-1, keepdims=True), 1e-6)


def _turned(corners, quarter):
    """Flat corners turned by so many quarter turns."""
    x, y = corners[..., 0], corners[..., 1]
    return np.stack(((x, y), (-y, x), (-x, -y), (y, -x))[quarter], -1)


def pack(points, triangles, direction, patch, grid=256):
    """Lay the patches into the unit square, all at one scale: corners per triangle. The largest goes first, each to the
    lowest free place, on a grid of ``grid`` cells."""
    flat = _flattened(points, triangles, direction)
    numbers, index = np.unique(patch, return_inverse=True)
    e1, e2 = flat[:, 1] - flat[:, 0], flat[:, 2] - flat[:, 0]
    area = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]) / 2
    size = np.bincount(index, area)
    pieces = [flat[index == i] for i in range(len(numbers))]

    def cells(corners, scale):
        """The cells that a patch touches, and its lowest corner."""
        scaled = corners * scale
        low = scaled.reshape(-1, 2).min(0)
        scaled = scaled - low
        width, height = np.ceil(scaled.reshape(-1, 2).max(0)).astype(int) + 1
        if max(width, height) > grid:
            return None, low
        n = max(width, height)
        return cover(scaled / n, n)[0][:height, :width] >= 0, low

    fill = 0.80
    while True:
        scale = np.sqrt(fill * grid * grid / size.sum())
        taken = np.zeros((grid, grid), np.float32)
        places = {}
        for i in np.argsort(-size):
            free = np.conj(np.fft.rfft2(taken))
            best = None
            for quarter in range(4 if size[i] > 0.01 * size.sum() else 2):
                shape, low = cells(_turned(pieces[i], quarter), scale)
                if shape is None:
                    continue
                height, width = shape.shape
                hits = np.fft.irfft2(np.conj(free * np.fft.rfft2(shape.astype(np.float32), (grid, grid))), (grid, grid))
                y, x = np.where(hits[:grid - height + 1, :grid - width + 1] < 0.5)
                if not len(y):
                    continue
                cost = np.maximum(y + height, x + width) * 1000.0 + y + x
                at = int(cost.argmin())
                if best is None or cost[at] < best[0]:
                    best = cost[at], int(y[at]), int(x[at]), quarter, shape, low
            if best is None:
                break
            _, y, x, quarter, shape, low = best
            taken[y:y + shape.shape[0], x:x + shape.shape[1]] += shape
            places[i] = y, x, quarter, low
        if len(places) == len(pieces):
            break
        fill *= 0.955
    out = np.empty_like(flat)
    for i, (y, x, quarter, low) in places.items():
        out[index == i] = (_turned(pieces[i], quarter) * scale - low + (x, y)) / grid
    return out


class _Look:
    """What one drawing shows of one part: colors that go on past the part's outline, colors from further inside it, the
    slopes of its fine relief, and how far each place shows the part."""

    def __init__(self, view, own, headed):
        shape = view.cover.shape
        half = resize(view.cover * own, shape[0] // 2, shape[1] // 2) > 0.5
        inside = distance(half)
        thick = inside
        for _ in range(5):
            thick = np.maximum.reduce([thick, *(np.roll(thick, by, axis) for by in (-1, 1) for axis in (0, 1))])
        solid = (resize((inside > np.minimum(1.6, 0.55 * thick)).astype(np.float32), *shape) > 0.5).astype(np.float32)
        self.rgb = bleed(view.rgb, solid)
        outside = distance(~half, 16)
        self.shown = np.clip(resize(blur(3 - outside, 0.7), *shape), 0, 1)
        # A surface that faces up or down takes the color from further in, not that of the outline's rim.
        depth = resize(blur(np.where(half, inside - 0.5, 0.5 - outside), 1.5), *shape) * 2
        slope_y, slope_x = np.gradient(depth)
        steep = np.maximum(np.hypot(slope_y, slope_x), 0.3)
        inward = np.clip(np.minimum(11, 1.1 * resize(blur(thick, 2.0), *shape)) - depth, 0, 24) / steep
        y, x = np.indices(shape, np.float32)
        down, along = blur(slope_y * inward, 3), blur(slope_x * inward, 3)
        self.deep = blur(sample(self.rgb, y + down, x + along, None), 1.5)
        self.slope = None
        if view.relief is not None:
            self.slope = self._fine_slope(bleed(view.relief[..., None], solid)[..., 0], solid, headed)

    @staticmethod
    def _fine_slope(relief, solid, headed):
        """The slopes of the relief's detail that is too fine for the mesh, without the noise of the drawing's grays."""
        levels = [blur(relief, sigma) for sigma in (2, 5, 14)]
        detail = np.zeros_like(relief)
        for fine, broad, noise in zip(levels, levels[1:], PALE):
            band = fine - broad
            detail += np.sign(band) * np.maximum(np.abs(band) - noise, 0)
        slope = np.stack(np.gradient(detail), -1) * ROWS * 0.36
        gentle = tamed(slope[..., 0], slope[..., 1], solid > 0.5, ROWS * 0.012, (0.42 - 0.20 * headed)[:, None])
        slope = slope * gentle[..., None]
        steep = np.maximum(np.hypot(slope[..., 0], slope[..., 1]), 1e-6)[..., None]
        return slope * np.tanh(steep / 0.8) / (steep / 0.8) * blur(solid, 2.0)[..., None]


class Skin:
    """The drawings as projectors: the color and the fine relief that they give to points on the character, in meters,
    which is ``height`` tall."""

    VIEWS = ('front', 'back', 'left', 'right')

    def __init__(self, figure, volume, views, height):
        self.figure, self.volume, self.height = figure, volume, height
        headed = np.repeat(figure.headed, STEP).astype(np.float32)
        self.looks = {(name, BODY): _Look(views[name], figure.unmarked(name, views[name]), headed)
                      for name in self.VIEWS}
        for part, marks in ((CAPE, figure.marks['cape']), (TAIL, figure.marks['tail'])):
            for name in self.VIEWS if marks else ():
                if (marks[name] * views[name].cover).sum() > 400:
                    self.looks[name, part] = _Look(views[name], marks[name], 0 * headed)
        self.broad = {key: blur(look.rgb, ROWS * 0.008) for key, look in self.looks.items()}
        self.seen = self.gains = None

    def _place(self, name, points):
        """The row and the column of points in a drawing."""
        scale = ROWS / self.height
        across = points[:, 0] if name in ('front', 'back') else -points[:, 1]
        return ROWS - points[:, 2] * scale - 0.5, across * scale + self.looks[name, BODY].rgb.shape[1] / 2 - 0.5

    def _reaching(self, points, triangles):
        """How far each profile drawing shows a mesh's points. A profile shows only what reaches out furthest: of the
        legs the near one, and not the head behind an ear."""
        scale = self.figure.rows / self.height
        row = self.figure.rows - points[:, 2] * scale - 0.5
        arm = sample(self.figure.arm, row, points[:, 0] * scale + self.figure.columns / 2 - 0.5, None)
        trunk = 1 - np.clip((arm - 0.35) / 0.4, 0, 1)
        level = -points[:, 1] * scale - self.volume.low - 0.5
        seen = []
        for sign in (1, -1):
            furthest = np.maximum(self.volume.side_most[sign], -self.figure.columns)
            reach = points[:, 0] * sign * scale
            seen.append(np.clip((reach - sample(furthest, row, level, None) + 6) / 3, 0, 1) * trunk)
        return spread(triangles, np.stack(seen, 1), 4).astype(np.float32)

    def _weights(self, points, facing, part, seen):
        """How much each drawing has of the color of points with these broad normals, a column per drawing. The rows of
        points that no drawing shows are 0."""
        level = np.maximum(np.hypot(facing[:, 0], facing[:, 1]), 1e-3)
        ahead, aside = -facing[:, 1] / level, facing[:, 0] / level
        body, tail = part == BODY, part == TAIL
        # A hidden place of the body takes what the drawing opposite shows there; the lining of a cape does not.
        least = np.where(body, 0.03, 0)
        weights = np.zeros((len(points), 4), np.float32)
        weights[:, 0] = np.maximum(ahead, least) * 1.25 * ~tail
        weights[:, 1] = np.maximum(-ahead, least) * 1.1 * ~tail
        for i, sign in ((2, 1), (3, -1)):
            side = np.maximum(aside * sign, 0) * 1.02 * np.where(body, seen[:, i - 2], 1)
            reach = points[:, 0] * sign * self.figure.rows / self.height
            weights[:, i] = np.where(tail, smoothstep(-2.5, 2.5, reach), side)
        for i, name in enumerate(self.VIEWS):
            for number in (BODY, CAPE, TAIL):
                mine = part == number
                if not mine.any():
                    continue
                look = self.looks.get((name, number))
                weights[mine, i] *= sample(look.shown, *self._place(name, points[mine]), None) if look else 0
        most = weights.max(1, keepdims=True)
        sharp = (weights / np.maximum(most, 1e-6)) ** 10
        return np.where(most > 0.004, sharp / np.maximum(sharp.sum(1, keepdims=True), 1e-6), 0)

    def prepare(self, points, triangles, facing, part):
        """Set for the points of the mesh what ``paint`` and ``lean`` need: ``seen``, how far the profiles show them,
        and ``gains``, which bring the tones of drawings together where they meet on the surface. Each tone goes half of
        the way to their mix at the seam, and less and less further in."""
        self.seen = self._reaching(points, triangles)
        weights = self._weights(points, facing, part, self.seen)
        tones = np.zeros((len(points), 4, 3))
        for i, name in enumerate(self.VIEWS):
            for number in np.unique(part):
                if (name, number) in self.looks:
                    mine = part == number
                    tones[mine, i] = sample(self.broad[name, number], *self._place(name, points[mine]), None)
        tones = np.log2(np.maximum(tones, 0.02))
        mix = (tones * weights[..., None]).sum(1)
        self.gains = np.zeros((len(points), 4, 3), np.float32)
        for i in range(4):
            meet = np.clip(1 - np.abs(weights[:, i] - 0.5) / 0.45, 0, 1)[:, None]
            step = np.concatenate([np.clip(mix - tones[:, i], -0.6, 0.6) * meet, meet], 1)
            total = step.copy()
            for _ in range(5):
                step = spread(triangles, step, 8) * 0.8
                total += step
            self.gains[:, i] = total[:, :3] / np.maximum(total[:, 3:], 0.25)

    def _shown(self, points, facing, part, seen):
        """For each drawing of each part the points that take something from it, where it shows them, and how much."""
        weights = self._weights(points, facing, part, seen)
        for (name, number), look in self.looks.items():
            i = self.VIEWS.index(name)
            mine = np.where((part == number) & (weights[:, i] > 0.004))[0]
            if len(mine):
                yield look, i, mine, self._place(name, points[mine]), weights[mine, i][:, None]

    def paint(self, points, facing, part, seen, gains):
        """The colors of points, and where no drawing shows one, as a mask. ``seen`` and ``gains`` are those of the mesh
        there."""
        color = np.zeros((len(points), 3), np.float32)
        hidden = np.ones(len(points), bool)
        level = _lying(facing)
        for look, i, mine, place, weight in self._shown(points, facing, part, seen):
            shade = sample(look.rgb, *place, None)
            lying = np.where(level[mine, 0] > 0)[0]
            if len(lying):
                share = level[mine[lying]]
                shade[lying] = shade[lying] * (1 - share) + sample(look.deep, *(a[lying] for a in place), None) * share
            color[mine] += shade * 2 ** gains[mine, i] * weight
            hidden[mine] = False
        return color, hidden

    def lean(self, points, facing, part, seen):
        """How the fine relief leans the surface at points: what to take from their normals."""
        out = np.zeros((len(points), 3), np.float32)
        level = _lying(facing)
        for look, _, mine, place, weight in self._shown(points, facing, part, seen):
            if look.slope is not None:
                slope = sample(look.slope, *place, None) * weight * (1 - level[mine])
                out[mine, 2] -= slope[:, 0]
                out[mine, 0] += slope[:, 1]
        return out


def _lying(facing):
    """How much a surface faces up or down, from 0 to 1, where a drawing shows it only as a line."""
    return np.clip((np.abs(facing[:, 2:]) - 0.72) / 0.2, 0, 1)


def filled(triangles, values, hidden):
    """Values of a mesh's points with the hidden ones taken from the points around them, from the rim inward."""
    if not hidden.any() or hidden.all():
        return values
    edges = np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]])
    edges = np.concatenate([edges, edges[:, ::-1]])
    values, missing = values.astype(np.float64), hidden.copy()
    while missing.any():
        use = edges[~missing[edges[:, 1]] & missing[edges[:, 0]]]
        number = np.bincount(use[:, 0], minlength=len(values))
        reached = number > 0
        if not reached.any():
            values[missing] = values[~missing].mean(0)
            break
        for i in range(values.shape[1]):
            total = np.bincount(use[:, 0], values[use[:, 1], i], len(values))
            values[reached, i] = total[reached] / number[reached]
        missing &= ~reached
    soft = spread(triangles, values, 6)
    return np.where(hidden[:, None], soft, values).astype(np.float32)
