"""The character's solid, carved from the outlines of its views and the relief of its depth drawing.

Everything here is counted in cells of a grid whose ``GRID`` rows run from the crown to the soles. Columns run to the
character's left, and z runs to its front. The body is one part: between its front and its back surface, each a height
over the front view. A tail is a tube that the profile shapes. A cape is no part of the solid: it is a sheet behind the
body that the back view and the profile shape."""

import numpy as np

from .drawings import ROWS, STEP
from .field import (blur, blur_inside, blur_line, distance, inflate, label, outline_distance, resize, runs, sample,
                    smoothstep, tamed)

GRID = ROWS // STEP
"""Rows of the carver's grid."""

PARTS = ('body', 'cape', 'tail')
"""What a character is made of; a point of its surface belongs to one of them, by its number here."""

UNDER = 3
"""Cells that the body keeps from the outside of a cape."""

JOIN = 0.03
"""Share of the height up to which a gap in the profile belongs to what lies on both of its sides."""

LEVELS = 96
"""Steps from the middle of a round body to its rim at which the profile is read."""


class Arm:
    """One arm in the front view: the middle and the radius of its palm, and the column where it meets the body."""

    def __init__(self, sign, palm, radius, pit, span):
        self.sign, self.palm, self.radius, self.pit, self.span = sign, palm, radius, pit, span
        self.top = self.bottom = 0
        """The rows between which the arm meets the body, which ``_limbs`` finds."""


class Sheet:
    """Cloth behind the character: the signed distance to its outline in the front view, and the z of its outside."""

    def __init__(self, edge, back):
        self.edge, self.back = edge, back


class Part:
    """A piece of the solid between two surfaces over a plane: the signed distance to its outline, and the heights of
    its front, its back, and its middle. The plane is the front view and the heights are z, or, for a ``sideways``
    piece, the plane is the profile and the heights run to the character's left."""

    def __init__(self, name, edge, front, back, middle, sideways=False):
        self.number = PARTS.index(name)
        self.edge, self.front, self.back, self.middle, self.sideways = edge, front, back, middle, sideways


def _arms(front):
    """Both arms of the front view, the picture's left one (-1) and its right one (1)."""
    rows, columns = front.shape
    mask = front > 0.5
    inside = distance(mask)
    covered = np.where(mask.any(0))[0]
    across = np.arange(columns) + 0.5 - columns / 2
    arms = {}
    for sign in (-1, 1):
        span = abs((covered[-1] if sign > 0 else covered[0]) + 0.5 - columns / 2)
        hand = np.where(across * sign > span * 0.74, inside, 0)
        y, x = np.unravel_index(int(hand.argmax()), hand.shape)
        reach = int(0.06 * rows)
        pit = None
        # Inward to the first column that is covered from the arm down to the hips.
        for column in range(int(x), columns // 2, -sign):
            line = mask[:, column]
            start = y
            if not line[y]:
                near = np.where(line[max(0, y - reach):y + reach])[0]
                if not len(near):
                    continue
                start = max(0, y - reach) + int(near[np.abs(near - reach).argmin()])
            end = start
            while end < rows and line[end]:
                end += 1
            if end - y > 0.24 * rows:
                pit = column
                break
        if pit is None:
            pit = int(columns / 2 + sign * span * 0.3)
        arms[sign] = Arm(sign, (float(y), float(x)), float(hand[y, x]), pit, float(span))
    return arms


def _limbs(mask, arms):
    """The arms with their hands, from the pits outward, and how far each place belongs to an arm, from 0 to 1, which
    fades in across the shoulder."""
    rows, columns = mask.shape
    across = np.arange(columns) + 0.5 - columns / 2
    down = np.arange(rows)
    limb = np.zeros_like(mask)
    weight = np.zeros(mask.shape, np.float32)
    for sign, arm in arms.items():
        y, x = int(arm.palm[0]), int(arm.palm[1])
        wrist = int(x - sign * arm.radius * 1.1)
        beyond = (np.arange(columns) - wrist) * sign >= 0
        limb |= mask & beyond[None] & (np.abs(down - y) < 0.2 * rows)[:, None]
        places = np.where(limb[:, wrist])[0]
        top, bottom = (places[0], places[-1] + 1) if len(places) else (y - 2, y + 2)
        for column in range(wrist, arm.pit, -sign):
            touching = [run for run in runs(mask[:, column]) if run[0] < bottom and top < run[1]]
            if touching:
                top, bottom = min(run[0] for run in touching), max(run[1] for run in touching)
                limb[top:bottom, column] = True
        arm.top, arm.bottom = int(top), int(bottom)
        pit = abs(arm.pit + 0.5 - columns / 2)
        fade = smoothstep(0.72, 1.1, across * sign / pit)
        level = (smoothstep(top - 0.05 * rows, top + 0.01 * rows, down)
                 * (1 - smoothstep(bottom - 0.01 * rows, bottom + 0.05 * rows, down)))
        within = np.where((across * sign < pit)[None], level[:, None], blur(limb.astype(np.float32), 1.5) > 0.15)
        weight = np.maximum(weight, within * fade[None])
    return limb, np.clip(blur(weight, 2.0), 0, 1)


def _without_strands(cover, keep=None, least=2.0):
    """The coverage without strands and strings thinner than twice ``least`` cells, except near the cells ``keep``."""
    cells = resize(cover, cover.shape[0] // STEP, cover.shape[1] // STEP) > 0.5
    near = distance(~(distance(cells) > least)) < least + 1.2
    if keep is not None:
        near = near | keep
    return cover * np.clip(resize(blur(near.astype(np.float32), 0.6), *cover.shape) * 2 - 0.5, 0, 1)


def _pieces(mask, least):
    """The connected pieces of a mask with at least ``least`` cells, each as a mask."""
    parts, count = label(mask)
    size = np.bincount(parts.ravel(), minlength=count + 1)
    return [parts == part for part in range(1, count + 1) if size[part] >= least]


def _marked(views, name):
    """What of each view shows the cape or the tail, in pixels: a dict of soft masks, or None when the character has no
    such part. Cloth of a cape's color that hangs in front of the body, such as a tabard, is none of it."""
    if any(view.parts is None for view in views.values()):
        return None
    marks = {}
    tabard = np.zeros(GRID, bool)
    for side in ('left', 'right', 'front', 'back'):
        view = views[side]
        cover = resize(view.cover, GRID, view.cover.shape[1] // STEP) > 0.5
        mask = (resize(view.parts[name], *cover.shape) > 0.5) & cover
        body = cover & ~mask
        kept = np.zeros_like(mask)
        found = _pieces(mask, 0.0005 * GRID * GRID)
        largest = max((piece.sum() for piece in found), default=0)
        for piece in found:
            if piece.sum() < 0.03 * largest:
                continue
            rows = piece.any(1)
            if side in ('left', 'right') and name == 'cape':
                both = rows & body.any(1)
                ahead = [np.where(piece[y])[0].mean() - np.where(body[y])[0].mean() for y in np.where(both)[0]]
                if ahead and np.mean(ahead) > 0:
                    tabard |= rows
                    continue
            if side == 'front' and (rows & tabard).sum() > 0.5 * rows.sum():
                continue
            kept |= piece
        near = resize((distance(~kept, 3) < 2).astype(np.float32), *view.cover.shape)
        marks[side] = view.parts[name] * np.clip(near * 2 - 0.5, 0, 1)
    shown = {'cape': ('back',), 'tail': ('left', 'right')}[name]
    size = min(float((marks[side] * views[side].cover).sum()) for side in shown) / STEP ** 2
    return marks if size > {'cape': 0.01, 'tail': 0.0015}[name] * GRID * GRID else None


def _bridges(tail, body, cape):
    """What a cape hides of a tail in the profile: bands from the body to the tail's pieces, from one to the next, where
    the cape covers the way."""
    out = np.zeros_like(tail)
    reached = body
    pieces = _pieces(tail, 12)
    while pieces:
        # Places on a shortest way between two pieces have distances to both that add up to the gap between them.
        ways = [distance(~piece) + distance(~reached) for piece in pieces]
        gaps = [way[piece].min() for way, piece in zip(ways, pieces)]
        nearest = int(np.argmin(gaps))
        piece = pieces.pop(nearest)
        band = (ways[nearest] < gaps[nearest] + 1.5) & ~piece & ~reached
        if gaps[nearest] > 1.5 and (band & cape).sum() > 0.7 * band.sum():
            out |= band
        reached = reached | piece
    return out


def _own_profile(side, axis):
    """The profile without what stands apart from it, and the share of it that was left out.

    The body is the widest run of each row down to the arms, and below them the run nearest to the trunk's middle, so
    that a thick tail is not taken for the legs."""
    rows, depth = side.shape
    gap = JOIN * rows
    lines = []
    for row in side > 0.5:
        joined = []
        for a, b in runs(row):
            if joined and a - joined[-1][1] < gap:
                joined[-1] = (joined[-1][0], b)
            else:
                joined.append((a, b))
        lines.append(joined)
    widest = [max(line, key=lambda run: run[1] - run[0], default=None) for line in lines]
    trunk = [sum(run) / 2 for run in widest[axis:axis + int(0.25 * rows)] if run]
    trunk = float(np.median(trunk)) if trunk else depth / 2
    own = np.zeros(side.shape, bool)
    for y, line in enumerate(lines):
        if not line:
            continue
        a, b = widest[y] if y < axis + 0.1 * rows else min(
            line, key=lambda run: (max(run[0] - trunk, trunk - run[1], 0), run[0] - run[1]))
        own[y, a:b] = True
    alone = np.where(blur(own.astype(np.float32), 0.7) > 0.12, side, 0)
    return alone, 1 - float((alone > 0.5).sum() / max(1, (side > 0.5).sum()))


def _nearest_rows(solid):
    """For each row the nearest one with anything in it."""
    covered = np.where(solid.any(1))[0]
    r = np.arange(len(solid))
    after = np.clip(np.searchsorted(covered, r), 0, len(covered) - 1)
    before = np.maximum(after - 1, 0)
    return np.where(np.abs(covered[before] - r) < np.abs(covered[after] - r), covered[before], covered[after])


def _ends(side):
    """Where each row of a soft profile ends in front and behind, in cells from its middle column; rows without any take
    those of their neighbors."""
    rows, depth = side.shape
    solid = side > 0.5
    r = np.arange(rows)
    first, last = solid.argmax(1), depth - 1 - solid[:, ::-1].argmax(1)
    inner, outer = side[r, first], side[r, np.maximum(first - 1, 0)]
    low = first - (inner - 0.5) / np.maximum(inner - outer, 1e-3)
    inner, outer = side[r, last], side[r, np.minimum(last + 1, depth - 1)]
    high = last + (inner - 0.5) / np.maximum(inner - outer, 1e-3)
    nearest = _nearest_rows(solid)
    return high[nearest] + 0.5 - depth / 2, low[nearest] + 0.5 - depth / 2


def _without_bumps(line, width):
    """A line of heights without what stands out over fewer than ``width`` rows, which may change from row to row."""
    n = len(line)
    half = np.broadcast_to(np.maximum(np.asarray(width) / 2, 1).astype(int), (n,))

    def over(values, pick):
        return np.array([pick(values[max(0, i - half[i]):i + half[i] + 1]) for i in range(n)])

    return np.minimum(over(over(line, np.min), np.max), line)


def _girth(side):
    """A profile read as a round body: for each row and each of ``LEVELS`` steps from the middle (0) to the rim (1), z
    of the front and of the back."""
    rows, depth = side.shape
    rise = np.sqrt(2 * inflate(np.clip(side, 0, 1)))
    share = rise / np.maximum(rise.max(1, keepdims=True), 0.5)
    z = np.arange(depth) + 0.5 - depth / 2
    r = np.arange(rows)
    front, back = np.zeros((rows, LEVELS), np.float32), np.zeros((rows, LEVELS), np.float32)
    for i, level in enumerate(np.clip(np.linspace(0, 1, LEVELS), 0.02, 0.985)):
        reached = share >= level
        first, last = reached.argmax(1), depth - 1 - reached[:, ::-1].argmax(1)
        low, high = share[r, np.maximum(first - 1, 0)], share[r, first]
        back[:, i] = z[first] - np.clip((high - level) / np.maximum(high - low, 1e-6), 0, 1) * (first > 0)
        low, high = share[r, np.minimum(last + 1, depth - 1)], share[r, last]
        front[:, i] = z[last] + np.clip((high - level) / np.maximum(high - low, 1e-6), 0, 1) * (last < depth - 1)
    nearest = _nearest_rows(side > 0.5)
    return front[nearest], back[nearest]


def _relax(mask, slope_y, slope_x, hold, sweeps=60):
    """The surface over a mask whose slopes follow the given ones and which stays near 0 where ``hold`` is large: least
    squares by red-black relaxation."""
    inside = np.pad(mask, 1).astype(np.float32)
    z = np.zeros_like(inside)
    slope_y, slope_x = np.pad(slope_y, 1), np.pad(slope_x, 1)
    c = (slice(1, -1), slice(1, -1))
    down, right = inside[c] * inside[2:, 1:-1], inside[c] * inside[1:-1, 2:]
    up, left = inside[c] * inside[:-2, 1:-1], inside[c] * inside[1:-1, :-2]
    wanted = (up * (slope_y[c] + slope_y[:-2, 1:-1]) + left * (slope_x[c] + slope_x[1:-1, :-2])
              - down * (slope_y[c] + slope_y[2:, 1:-1]) - right * (slope_x[c] + slope_x[1:-1, 2:])) / 2
    total = np.maximum(down + right + up + left + hold, 1e-6)
    yy, xx = np.indices(wanted.shape)
    red = ((yy + xx) & 1).astype(bool)
    halves = (red & (inside[c] > 0), ~red & (inside[c] > 0))
    for sweep in range(sweeps + 1):
        relax = 1.7 if sweep < sweeps else 1.0
        for half in halves:
            mean = (wanted + down * z[2:, 1:-1] + right * z[1:-1, 2:] + up * z[:-2, 1:-1] + left * z[1:-1, :-2]) / total
            z[c] = np.where(half, z[c] + relax * (mean - z[c]), z[c])
    return z[c]


def _mirrored(a, shift):
    return np.roll(a[:, ::-1], shift, 1)


def _same_on_both_sides(nearness, mask, headed):
    """The nearness with its head alike on both sides of the best axis. These drawings are often lit from one side, and
    what such light adds on one side it takes away on the other."""
    zone = mask & (headed > 0.5)[:, None]
    if zone.sum() < 50:
        return nearness
    fine = np.where(zone, nearness - blur_inside(nearness, zone, len(mask) * 0.05), 0)
    best, at = -1.0, 0
    for shift in range(-8, 9):
        both = zone & _mirrored(zone, shift)
        a, b = fine[both], _mirrored(fine, shift)[both]
        alike = float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum() + 1e-9)) * both.sum() / zone.sum()
        if alike > best:
            best, at = alike, shift
    both = mask & _mirrored(mask, at)
    amount = headed * np.clip((best - 0.1) / 0.2, 0, 1)
    return np.where(both, nearness + (_mirrored(nearness, at) - nearness) / 2 * amount[:, None], nearness)


def _relieved(base, nearness, scale, mask, arm, headed, shown):
    """A surface with the relief that a depth drawing shows. ``base`` is its height over the middle, and the drawing's
    brightness, ``scale`` cells for the whole range, counts only by its slopes: they are limited in steepness, fade out
    at the rim and where the drawing does not show this part (``shown``), and keep near the base over any longer way."""
    wide = blur_inside(nearness, mask, len(mask) * 0.02)
    slope_y, slope_x = np.gradient(np.where(mask, nearness, wide) * scale)
    base_y, base_x = np.gradient(np.where(mask, base, 0))
    slope_y, slope_x = slope_y - base_y, slope_x - base_x
    gentle = tamed(slope_y, slope_x, mask, len(mask) * 0.03, (0.70 - 0.34 * headed)[:, None])
    slope_y, slope_x = slope_y * gentle, slope_x * gentle
    steep = np.hypot(slope_y, slope_x)
    limit = 1.1 * (1 - 0.3 * arm)
    keep = limit * np.tanh(steep / limit) / np.maximum(steep, 1e-6)
    keep = keep * smoothstep(1.5, 4.5, distance(mask & (shown > 0.5), 6))
    reach = np.minimum(len(mask) * 0.03, 0.8 * base + 0.5)
    relief = _relax(mask, slope_y * keep, slope_x * keep, 1 / reach ** 2)
    most = (0.35 - 0.17 * headed[:, None]) * base + 1.5 - 0.7 * headed[:, None]
    return base + np.where(arm > 0.5, relief, most * np.tanh(relief / most))


def _to_the_rim(height, edge):
    """The heights with those in the last cells before the outline made anew: a round surface falls there with the root
    of the distance to the edge, too steeply for the cells of the grid, which would show as steps along it."""
    thick = distance(edge > 0, 12)
    for _ in range(6):
        thick = np.maximum.reduce([thick, *(np.roll(thick, by, axis) for by in (-1, 1) for axis in (0, 1))])
    slope = np.stack(np.gradient(blur(edge, 1.0)))
    slope /= np.maximum(np.hypot(*slope), 0.3)
    line = np.clip(0.45 * thick, 1.0, 2.5)
    inward = np.clip(line - edge, 0, None) * (edge > -1)
    y, x = np.indices(edge.shape, np.float32)
    return sample(height, y + slope[0] * inward, x + slope[1] * inward, None) * np.sqrt(np.clip(edge / line, 0.02, 1))


def _brims(spread, usual_spread, high, usual_high, low, usual_low, middle, until):
    """How much of each row is a brim or a rim, from 0 to 1: a disc, which stands out in front, behind, and at both
    sides over the same rows. A nose above a scarf does not."""
    def out(far, near):
        return np.clip((far - near) / np.maximum(near, 1.0) / 0.12, 0, 1)

    sides = [out(spread, usual_spread), out(high - middle, usual_high - middle), out(middle - low, middle - usual_low)]
    disc = np.minimum(np.minimum(sides[0], sides[1]), sides[2]) * (np.arange(len(spread)) < until)
    for a, b in runs(disc > 0.05):
        center = a + int(disc[a:b].argmax())
        tall = [next(d - c for c, d in runs(side > 0.05) if c <= center < d) for side in sides]
        if min(tall) < 0.4 * max(tall):
            disc[a:b] = 0
    return blur_line(disc, 0.8)


class Figure:
    """The character in the carver's grid: its outlines, its arms, and its parts."""

    def __init__(self, views):
        self.marks = {name: _marked(views, name) for name in ('cape', 'tail')}
        """What of each view shows the cape and the tail, in pixels, or None without that part."""
        own = {side: view.cover * self.unmarked(side, view) for side, view in views.items()}
        front = own['front']
        self.rows, self.columns = front.shape[0] // STEP, front.shape[1] // STEP
        cells = resize(front, self.rows, self.columns)
        self.arms = _arms(cells)
        self.limb, self.arm = _limbs(cells > 0.5, self.arms)
        self.cover = _without_strands(front, distance(~self.limb) < 3)
        """Coverage of the body alone in the front view, in pixels."""
        self.front = resize(self.cover, self.rows, self.columns)
        self.axis = int(round(sum(arm.palm[0] for arm in self.arms.values()) / 2))
        """The row of the hands, which the arms follow."""
        self.across = np.arange(self.columns) + 0.5 - self.columns / 2
        self.pit = sum(abs(arm.pit + 0.5 - self.columns / 2) for arm in self.arms.values()) / 2
        """Columns from the middle to where the arms meet the body."""
        self.depth = views['left'].cover.shape[1] // STEP
        """Columns of the profile, whose z is counted from its middle."""
        side = _without_strands((own['left'] + own['right']) / 2)
        self.side, apart = _own_profile(resize(side, self.rows, self.depth), self.axis)
        self.apart = apart > 0.02
        """Whether the profile shows something apart from the body that no mark explains, which was left out."""
        if self.marks['cape']:
            self._complete_back(resize((views['left'].cover + views['right'].cover) / 2, self.rows, self.depth))
        self.relief, self.shown = {}, {}
        for name in ('front', 'back'):
            near = views[name].relief
            self.relief[name] = None if near is None else resize(near, self.rows, self.columns)
            self.shown[name] = resize(self.unmarked(name, views[name]), self.rows, self.columns)
        self.scale = None
        """Cells of depth for the whole range of the relief's brightness, which the body tells."""
        self.parts = [self._body()]
        self.cape = self._cape(views) if self.marks['cape'] else None
        if self.marks['tail']:
            self.parts.append(self._tail(views))

    def unmarked(self, side, view):
        """Where a view shows the body alone: 1 there and 0 where it shows the cape or the tail."""
        body = np.ones_like(view.cover)
        for marks in self.marks.values():
            if marks:
                body = body * (1 - marks[side])
        return body

    def _marked_profile(self, views, name):
        """The cape or the tail as both profiles show it, in pixels."""
        return sum(self.marks[name][side] * views[side].cover for side in ('left', 'right')) / 2

    def _complete_back(self, whole):
        """Give the profile the back that the cape hides: the body is about as deep as the front view shows it wide, and
        ends before the cape does."""
        rows = self.rows
        hidden = np.where(whole > 0.5, whole - self.side, 0) > 0.5
        behind = blur_line((hidden.sum(1) > 2).astype(np.float32), 2.0) > 0.3
        mask = (self.front > 0.5) & (np.abs(self.across) < 1.05 * self.pit)[None]
        lines = [runs(line, 3) for line in mask]
        wide = [max((b - a for a, b in line), default=0) * (1.1 if len(line) > 1 else 0.76) for line in lines]
        high, low = _ends(self.side)
        last = _ends(whole)[1]
        back = np.maximum(np.minimum(low, high - blur_line(wide, 0.008 * rows)), last + 0.011 * rows)
        back = np.where(behind, blur_line(back, 0.008 * rows), low)
        z = np.arange(self.depth) + 0.5 - self.depth / 2
        filled = np.clip(z - back[:, None] + 0.5, 0, 1) * np.clip(high[:, None] - z + 0.5, 0, 1)
        self.side = np.where(behind[:, None], filled, self.side)

    def _shape(self, mask, soft):
        """How far each place of a mask stands out when it is round, as a share of the most in its row."""
        swollen = np.clip(blur(np.clip(soft, 0, 1), 1.6) * 2 - 0.5, 0, 1)
        return np.sqrt(2 * inflate(np.where(mask, np.maximum(swollen, 0.25), 0)))

    def _body(self):
        """The body with its arms, as one part."""
        rows, axis, arm = self.rows, self.axis, self.arm
        edge = outline_distance(self.cover, STEP)
        mask = edge > 0
        rise = self._shape(mask, self.front)
        trunk = mask & ~self.limb & (arm < 0.6)
        most = np.maximum(blur_line(np.where(trunk, rise, 0).max(1), rows * 0.006), 1.0)
        share = np.clip(rise / most[:, None], 0, 1)
        r = np.arange(rows)
        crown = int(np.where(mask.any(1))[0][0])
        above = axis - crown
        headed = 1 - smoothstep(axis - 0.32 * above, axis - 0.22 * above, r)
        self.headed = headed

        # The profile without what is only narrow in height, such as a nose or a brim, which comes back below with a
        # width of its own.
        window = rows * 0.045 + (max(0.3 * above, rows * 0.045) - rows * 0.045) * headed
        high, low = _ends(self.side)
        usual_high, usual_low = _without_bumps(high, window), -_without_bumps(-low, window)
        thin = usual_high - usual_low < 0.25 * (high - low)
        usual_high, usual_low = np.where(thin, high, usual_high), np.where(thin, low, usual_low)
        z = np.arange(self.depth) + 0.5 - self.depth / 2
        core = (self.side * np.clip(usual_high[:, None] - z + 0.5, 0, 1)
                * np.clip(z - usual_low[:, None] + 0.5, 0, 1))

        # Round in plan: what stands out most in the front view is as deep as the profile's middle.
        level = np.sqrt(1 - share ** 2) * (LEVELS - 1)
        row = np.repeat(r[:, None], self.columns, 1).astype(np.float32)
        core_front, core_back = _girth(core)
        full_front, full_back = _girth(self.side)
        middle = blur_line((core_front[:, -2] + core_back[:, -2]) / 2, rows * 0.012)
        usual_high, usual_low = blur_line(core_front[:, 0], 1.0), blur_line(core_back[:, 0], 1.0)
        high, low = np.maximum(blur_line(high, 0.7), usual_high), np.minimum(blur_line(low, 0.7), usual_low)

        half = self.columns / 2
        widths = [max((run for run in runs(line) if run[0] < half + 3 and run[1] > half - 3),
                      key=lambda run: run[1] - run[0], default=(int(half), int(half) + 1)) for line in trunk]
        spread = np.array([(b - a) / 2 for a, b in widths])
        center = np.array([(a + b) / 2 - half for a, b in widths])
        disc = _brims(spread, _without_bumps(spread, window), high, usual_high, low, usual_low, middle,
                      axis + 0.1 * rows)[:, None]
        plan = np.sqrt(np.clip(1 - ((self.across - center[:, None]) / np.maximum(spread[:, None], 1.0)) ** 2, 0, 1))

        # The arms are round limbs of their own about the shoulders' depth, and the hands are flatter.
        near_arms = slice(max(0, axis - 3), axis + 4)
        self.arm_z = float(middle[near_arms].mean())
        thick = (core_front[near_arms, LEVELS // 3] - core_back[near_arms, LEVELS // 3]).mean()
        self.arm_half = 0.5 * float(thick)
        cap = np.full(self.columns, 0.5 * thick)
        for sign, one in self.arms.items():
            wrist = (one.palm[1] + 0.5 - half) * sign - one.radius * 1.15
            hand = smoothstep(wrist - 0.03 * rows, wrist + 0.035 * rows, self.across * sign)
            cap = cap * (1 - hand) + one.radius * 0.40 * hand
        flat = cap[None] * np.tanh(rise / cap[None])
        center_z = middle[:, None] * (1 - arm) + self.arm_z * arm

        heights = []
        sides = (('front', 1, core_front, full_front, usual_high, high),
                 ('back', -1, core_back, full_back, usual_low, low))
        for name, sign, inner, outer, usual, far in sides:
            inner, outer = [np.maximum((sample(table, row, level, None) - middle[:, None]) * sign, 0)
                            for table in (inner, outer)]
            extra = np.maximum((far - usual) * sign, 0)[:, None]
            base = outer * (1 - disc) + (inner + extra * plan) * disc
            full = np.abs(usual - middle)[:, None] * share
            nearness, shown = self.relief[name], self.shown[name]
            if nearness is not None:
                seen = mask & (shown > 0.5)
                nearness = np.where(seen, blur_inside(nearness, seen, 1.2), blur_inside(nearness, seen, rows * 0.03))
                nearness = _same_on_both_sides(nearness, mask, headed)
                # What the drawing shows standing out over some width, such as a beard, reaches the profile over that
                # width.
                out = nearness - blur_inside(nearness, mask, rows * 0.06)
                peak = np.maximum(np.where(trunk, out, 0).max(1), 0.05)[:, None]
                stands = blur(smoothstep(0.10, 0.22, out) * smoothstep(0.5, 0.95, out / peak), 1.5) * (1 - arm)
                base = base + stands * shown * np.maximum(full - base, 0)
            base = blur(np.where(mask, base, 0), 0.7) * (1 - arm) + flat * arm
            height = base
            if nearness is not None:
                scale = self._scale_of(nearness, base, trunk & (shown > 0.5)) or self.scale or 0.3 * rows
                self.scale = scale if self.scale is None else (self.scale + scale) / 2
                height = _relieved(base, nearness, scale, mask, arm, headed, shown)
                reach = np.where(trunk, height, 0).max(1)
                over = blur_line(np.clip(reach / np.maximum(np.abs(far - middle), 1.0), 1, None), 1.5)
                height = np.where(arm > 0.5, height, height / over[:, None])
            heights.append(_to_the_rim(np.maximum(height, 0.3 * base), edge))
        self.middle, self.high, self.low = middle, high, low
        return Part('body', edge, center_z + heights[0], center_z - heights[1], center_z)

    def _scale_of(self, nearness, base, trunk):
        """Cells of depth for the whole range of a drawing's brightness: how far the rows of the trunk stand out against
        how much their brightness changes. None when too little of the trunk shows."""
        wide = blur_inside(nearness, self.front > 0.5, self.rows * 0.02)
        found = []
        for y in range(int(self.rows * 0.12), int(self.rows * 0.9), 3):
            line = trunk[y]
            if line.sum() > 8:
                values = wide[y][line]
                found.append(base[y][line].max() / max(0.12, np.percentile(values, 97) - np.percentile(values, 6)))
        return min(float(np.median(found)), 0.55 * self.rows) if len(found) > 20 else None

    def _cape(self, views):
        """A sheet as wide as the front and the back view show it. The profile tells where its middle hangs and how far
        its sides reach around the body, and the relief its folds."""
        rows = self.rows
        cover = np.maximum(*(self.marks['cape'][side] * views[side].cover for side in ('front', 'back')))
        edge = outline_distance(_without_strands(cover), STEP)
        mask = edge > 0
        profile = resize(self._marked_profile(views, 'cape'), rows, self.depth)
        front, back = _ends(profile)
        back = blur_line(back, 1.5)
        # The sides come forward to the body's middle at most, and stay behind the arms.
        limit = self.middle - 1
        top, bottom = (sum(getattr(arm, name) for arm in self.arms.values()) / 2 for name in ('top', 'bottom'))
        beside = (np.arange(rows) > top - 0.03 * rows) & (np.arange(rows) < bottom + 0.02 * rows)
        limit = np.where(beside, np.minimum(limit, self.arm_z - self.arm_half), limit)
        reach = blur_line(np.maximum(np.minimum(front, limit) - back - 0.011 * rows, 0), 0.015 * rows)
        last, first = _ends(np.clip(0.5 + edge / 2, 0, 1))
        center = blur_line((first + last) / 2, 0.02 * rows)[:, None]
        half = blur_line((last - first) / 2, 0.01 * rows)[:, None]
        share = np.clip((self.across - center) / np.maximum(half, 1), -1, 1)
        outer = back[:, None] + reach[:, None] * (1 - np.sqrt(1 - 0.9 * share ** 2)) / (1 - np.sqrt(0.1))
        nearness, shown = self.relief['back'], resize(self.marks['cape']['back'], rows, self.columns)
        if nearness is not None:
            seen = mask & (shown > 0.5)
            fold = blur_inside(nearness, seen, 1.2) - blur_inside(nearness, seen, 0.025 * rows)
            deep = 0.011 * rows
            shown = np.clip(blur(seen.astype(np.float32), 2), 0, 1)
            outer = outer - deep * np.tanh(fold * (self.scale or 0) / deep) * shown
        outer = blur(outer, 0.8)
        body = self.parts[0]
        body.back = np.where(mask, np.maximum(body.back, outer + UNDER), body.back)
        return Sheet(edge, outer)

    def _tail(self, views):
        """A tube in the character's middle, as thick as the profile shows it, that begins inside the body."""
        rows, depth = self.rows, self.depth
        shown = self._marked_profile(views, 'tail')
        mask = resize(shown, rows, depth) > 0.5
        body = self.side > 0.5
        if self.marks['cape']:
            hidden = _bridges(mask, body, resize(self._marked_profile(views, 'cape'), rows, depth) > 0.3)
            mask |= hidden
            shown = np.maximum(shown, resize(hidden.astype(np.float32), *shown.shape))
        joint = mask & (distance(~body, 6) < 5)
        root = float(distance(mask)[joint].max()) if joint.any() else 0.0
        inside = body & (distance(~mask) < np.clip(1.3 * root, 4, 0.05 * rows))
        cover = np.maximum(shown, resize(inside.astype(np.float32), *shown.shape))
        self.tail = resize(cover, rows, depth)
        """The tail in the profile, with its root inside the body."""
        edge = outline_distance(cover, STEP)
        half = np.sqrt(2 * inflate(np.where(edge > 0, np.maximum(self.tail, 0.25), 0)))
        return Part('tail', edge, half, -half, np.zeros_like(half), sideways=True)


class Volume:
    """The solid as a field over (row, column, depth), positive inside, and which part each place belongs to."""

    def __init__(self, figure):
        self.rows, self.columns, self.cells = figure.rows, figure.columns, figure.depth
        boxes = [self._box(part) for part in figure.parts]
        self.low = min(box[2].start for box in boxes)
        """z at which the first cell begins."""
        depth = max(box[2].stop for box in boxes) - self.low
        self.field = np.full((self.rows, self.columns, depth), -6, np.float32)
        self.owner = np.zeros(self.field.shape, np.int8)
        for part, box in zip(figure.parts, boxes):
            inside = self._inside(part, box)
            place = (*box[:2], slice(box[2].start - self.low, box[2].stop - self.low))
            there = self.field[place]
            self.owner[place] = np.where(inside > there, part.number, self.owner[place])
            if part.sideways:
                # A tail grows out of the body without a crease.
                blend = np.clip(0.5 + (inside - there) / 6, 0, 1)
                near = np.minimum(inside, there) > -4
                there[...] = there + (inside - there) * blend + 3 * blend * (1 - blend) * near
            else:
                np.maximum(there, inside, out=there)
        trunk = (self.field > 0) & (self.owner == 0) & ~figure.limb[..., None]
        any_x = trunk.any(1)
        half = self.columns / 2
        self.side_most = {1: np.where(any_x, half - trunk[:, ::-1].argmax(1), -1e6),
                          -1: np.where(any_x, half - trunk.argmax(1), -1e6)}
        """How far out the body reaches on the character's left (1) and right (-1), by row and depth."""

    def _box(self, part):
        """The rows, columns, and z that a part's field covers."""
        inside, near = part.edge > 0, part.edge > -4.5
        rows, places = (np.where(near.any(axis))[0] for axis in (1, 0))
        low, high = int(np.floor(part.back[inside].min())) - 3, int(np.ceil(part.front[inside].max())) + 3
        rows, places = slice(int(rows[0]), int(rows[-1]) + 1), slice(int(places[0]), int(places[-1]) + 1)
        if not part.sideways:
            return rows, places, slice(low, high)
        half, middle = self.columns // 2, self.cells // 2
        return rows, slice(max(0, low + half), min(self.columns, high + half)), slice(places.start - middle,
                                                                                     places.stop - middle)

    def _inside(self, part, box):
        """A part's field: how far a place is inside both surfaces and the outline, which counts more near the part's
        middle, so that the rim is round."""
        rows, columns, depth = box
        if part.sideways:
            plane = rows, slice(depth.start + self.cells // 2, depth.stop + self.cells // 2)
            heights = np.arange(columns.start, columns.stop) + 0.5 - self.columns / 2
        else:
            plane = rows, columns
            heights = np.arange(depth.start, depth.stop) + 0.5
        front, back, middle = (a[plane][..., None] for a in (part.front, part.back, part.middle))
        edge = part.edge[plane]
        loose = np.minimum(blur(edge, 2.5), edge + 1.5)[..., None]
        near = np.exp(-((heights - middle) / (0.012 * self.rows)) ** 2)
        rim = loose * (1 - near) + edge[..., None] * near
        inside = np.minimum(np.minimum(front - heights, heights - back), rim).astype(np.float32)
        return inside.transpose(0, 2, 1) if part.sideways else inside

    def part_at(self, cells):
        """The number of the part that each point, given in cells, belongs to."""
        index = np.round(cells).astype(int)
        top = np.array(self.owner.shape) - 1
        return self.owner[tuple(np.clip(index, 0, top).T)]


def surface(field):
    """Surface nets of a field that is positive inside: points in cell coordinates and quads wound outward."""
    field = np.pad(field, 2, constant_values=-6)
    solid = field > 0
    shape = np.array(field.shape) - 1
    count = np.zeros(shape, np.int8)
    for a, b, c in np.ndindex(2, 2, 2):
        count += solid[a:shape[0] + a, b:shape[1] + b, c:shape[2] + c]
    active = (count > 0) & (count < 8)
    number = np.full(shape, -1, np.int32)
    cells = np.argwhere(active)
    number[active] = np.arange(len(cells))
    total, crossings = np.zeros((len(cells), 3)), np.zeros(len(cells))
    for axis in range(3):
        others = [i for i in range(3) if i != axis]
        for offset in np.ndindex(2, 2):
            start = cells.copy()
            start[:, others] += offset
            end = start.copy()
            end[:, axis] += 1
            a, b = field[tuple(start.T)], field[tuple(end.T)]
            crossed = (a > 0) != (b > 0)
            point = start.astype(float)
            point[:, axis] += a / np.where(crossed, a - b, 1)
            total[crossed] += point[crossed]
            crossings += crossed
    quads = []
    for axis in range(3):
        u, v = ((1, 2), (2, 0), (0, 1))[axis]
        edges = np.argwhere(solid[tuple(slice(1, None) if i == axis else slice(None) for i in range(3))]
                            != solid[tuple(slice(None, -1) if i == axis else slice(None) for i in range(3))])
        edges = edges[(edges[:, u] > 0) & (edges[:, v] > 0)]
        corners = []
        for du, dv in ((1, 1), (0, 1), (0, 0), (1, 0)):
            cell = edges.copy()
            cell[:, u] -= du
            cell[:, v] -= dv
            corners.append(number[tuple(cell.T)])
        quad = np.stack(corners, 1)
        ends_outside = solid[tuple(edges.T)]
        quad[~ends_outside] = quad[~ends_outside][:, ::-1]
        quads.append(quad)
    return total / crossings[:, None] - 2, np.concatenate(quads)


def cloth(sheet, low):
    """A sheet as points in the cells of a solid that begins at ``low``, and as quads that face back."""
    edge = np.pad(sheet.edge, 1, constant_values=-5)
    inside = edge > 0
    squares = np.stack([edge[:-1, :-1], edge[:-1, 1:], edge[1:, 1:], edge[1:, :-1]], -1)
    active = (squares > 0).any(-1)
    number = np.full(active.shape, -1, np.int32)
    places = np.argwhere(active)
    number[active] = np.arange(len(places))
    # A point goes to the middle of its square, or to where the outline crosses it.
    corners, values = np.array(((0, 0), (0, 1), (1, 1), (1, 0)), float), squares[active]
    total, crossings = np.zeros((len(places), 2)), np.zeros(len(places))
    for i in range(4):
        a, b = values[:, i], values[:, (i + 1) % 4]
        crossed = (a > 0) != (b > 0)
        share = a[crossed] / (a[crossed] - b[crossed])
        total[crossed] += corners[i] + share[:, None] * (corners[(i + 1) % 4] - corners[i])
        crossings += crossed
    within = np.where(crossings[:, None] > 0, total / np.maximum(crossings, 1)[:, None], 0.5)
    points = places + within - 1
    heights = sample(sheet.back, points[:, 0], points[:, 1], None) - low - 0.5
    row, column = np.where(inside)
    quads = np.stack([number[row + down, column + along] for down, along in ((-1, -1), (-1, 0), (0, 0), (0, -1))], 1)
    return np.column_stack([points, heights]), quads


def _piece_of(count, faces):
    """A number per point that all points of one connected piece share."""
    piece = np.arange(count)
    while True:
        low = piece[faces].min(1)
        joined = piece.copy()
        for corner in range(faces.shape[1]):
            np.minimum.at(joined, faces[:, corner], low)
        joined = joined[joined]
        if (joined == piece).all():
            return piece
        piece = joined


def without_crumbs(points, faces, least=0.004):
    """The surface without loose pieces of fewer than the share ``least`` of its faces."""
    piece = _piece_of(len(points), faces)[faces[:, 0]]
    size = np.bincount(piece, minlength=len(points))
    faces = faces[size[piece] >= least * len(faces)]
    used, compact = np.unique(faces, return_inverse=True)
    return points[used], compact.reshape(faces.shape)
