"""The drawings of a character: read from their files, checked, and laid over each other in one frame.

Two sheets show a character, each with two figures side by side. ``body`` has the front and the back, arms stretched
out to the sides. ``sides`` has both profiles without the arms. Three more repaint those, and a build can do without
them: ``relief`` is ``body`` with each pixel's nearness to the viewer as its brightness, and ``body_parts`` and
``sides_parts`` are both in flat colors that tell a cape and a tail from the rest. Drawings never agree to the pixel, so
the back is bent onto the outline of the front, both profiles onto the outline between theirs, and each repainted
figure onto its own drawing."""

import numpy as np

from .field import bleed, blur, blur_inside, distance, inflate, label, resize, runs, sample, signed_distance

ROWS = 1152
"""Rows from the crown to the soles in the frame that all views share."""

STEP = 3
"""Pixels of that frame in one cell of the carver's grid."""

COARSE = 4
"""Pixels of that frame in one cell of the grid on which the views are bent onto each other."""


class DrawingProblem(Exception):
    """Why a sheet cannot be used, such as ``its two figures touch each other``."""


class DrawingProblems(Exception):
    """Sheets that no character can be built from: ``reasons`` has why, by the sheet's name."""

    def __init__(self, reasons):
        super().__init__('; '.join(f'{sheet}: {reason}' for sheet, reason in reasons.items()))
        self.reasons = reasons


class View:
    """One side of the character in the common frame: color, and coverage from 0 to 1. ``relief`` is nearness from 0 to
    1, and ``parts`` the coverage of the ``cape`` and of the ``tail``; both are None without their sheet."""

    def __init__(self, rgb, cover, place):
        self.rgb, self.cover, self.place = rgb, cover, place
        self.relief = self.parts = None
        self.twins = {}
        """The same figure on repainted sheets, as (values, coverage), until it is laid on the drawing."""


class Place:
    """Where a sheet shows a view: which of its two figures, that figure's box and middle, and whether the view shows it
    mirrored."""

    def __init__(self, figure, box, middle, mirrored):
        self.figure, self.box, self.middle, self.mirrored = figure, box, middle, mirrored


def read_picture(path):
    """A picture's pixels as H x W x 4 values from 0 to 1, the top row first."""
    import bpy
    image = bpy.data.images.load(path)
    try:
        width, height = image.size
        pixels = np.empty(width * height * 4, np.float32)
        image.pixels.foreach_get(pixels)
    finally:
        bpy.data.images.remove(image)
    return pixels.reshape(height, width, 4)[::-1].copy()


def _cut(rgba):
    """The color and the coverage of a sheet: by its alpha, or, without one, by the flat color along its border."""
    rgb = rgba[..., :3]
    if rgba[..., 3].min() < 0.5:
        return rgb, rgba[..., 3]
    border = [rgb[:6], rgb[-6:], rgb[:, :6], rgb[:, -6:]]
    key = np.median(np.concatenate([part.reshape(-1, 3) for part in border]), 0)
    away = np.sqrt(((rgb - key) ** 2).sum(-1))
    cover = np.clip((away - 0.10) / 0.22, 0, 1)
    clean = (rgb - (1 - cover[..., None]) * key) / np.maximum(cover[..., None], 0.15)
    return np.clip(np.where(cover[..., None] > 0.98, rgb, clean), 0, 1), cover


def _without_specks(cover):
    """The coverage without loose specks far smaller than a figure."""
    h, w = cover.shape[0] // 4, cover.shape[1] // 4
    parts, count = label(resize(cover, h, w) > 0.3)
    if count < 2:
        return cover
    size = np.bincount(parts.ravel())
    size[0] = 0
    small = (size > 0) & (size < 0.003 * size.max())
    if not small.any():
        return cover
    speck = distance(~small[parts], 2) < 1.5
    return cover * (resize(speck.astype(np.float32), *cover.shape) < 0.5)


def _figures(cover, strict):
    """The boxes (top, bottom, left, right) of a sheet's two figures."""
    h, w = cover.shape
    filled = (cover > 0.5).sum(0).astype(np.float32)
    near, far = int(w * 0.4), int(w * 0.6)
    gap = near + int(np.argmin(blur(filled[None, near:far], 2, (1,))[0] + np.abs(np.arange(near, far) - w / 2) * 0.002))
    boxes = []
    for a, b in ((0, gap), (gap, w)):
        mask = cover[:, a:b] > 0.5
        rows, columns = np.where(mask.sum(1) > 2)[0], np.where(mask.sum(0) > 2)[0]
        if len(rows) < 0.25 * h or len(columns) < 0.02 * w:
            raise DrawingProblem('it does not show two figures side by side')
        boxes.append((int(rows[0]), int(rows[-1]) + 1, int(a + columns[0]), int(a + columns[-1]) + 1))
    if filled[max(0, gap - 1):gap + 2].min() > 0.02 * h:
        raise DrawingProblem('its two figures touch each other')
    tall = [b - t for t, b, _, _ in boxes]
    if min(tall) < 0.85 * max(tall):
        raise DrawingProblem('its two figures have different sizes')
    for top, bottom, left, right in boxes if strict else ():
        if top < 2 or bottom > h - 2 or left < 2 or right > w - 2:
            raise DrawingProblem('a figure is cut off at the edge')
    return boxes


def _middle(cover, box):
    """The column about which a figure is most symmetric."""
    top, bottom, left, right = box
    wide = max(8, int((right - left) * 160 / (bottom - top)))
    mask = resize(cover[top:bottom, left:right], 160, wide)
    best, at = -np.inf, 0
    for shift in range(-wide // 6, wide // 6 + 1):
        mirrored = np.roll(mask[:, ::-1], shift, 1)
        score = np.minimum(mask, mirrored).sum() - 0.5 * np.maximum(mask, mirrored).sum()
        if score > best:
            best, at = score, shift
    return left + (wide + at) / 2 * (right - left) / wide


def _facing(cover, box):
    """Which way a figure seen from the side looks, by its feet: -1 to the left, 1 to the right, 0 when they are
    hidden."""
    top, bottom, left, right = box
    tall = bottom - top
    mask = cover[top:bottom, left:right] > 0.5
    foot = mask[int(0.965 * tall):int(0.99 * tall)].mean(0) > 0.5
    shin = mask[int(0.87 * tall):int(0.91 * tall)].mean(0) > 0.5
    feet = runs(foot, 3)
    if not feet:
        return 0
    a, b = max(feet, key=lambda run: run[1] - run[0])
    legs = [run for run in runs(shin, 3) if run[0] < b and a < run[1]]
    if not legs:
        return 0
    c, d = max(legs, key=lambda run: run[1] - run[0])
    ahead = ((a + b) - (c + d)) / 2 / tall
    return 0 if abs(ahead) < 0.008 else int(np.sign(ahead))


def _framed(values, cover, place, width):
    """A figure's values and coverage in the common frame, ``width`` columns about its middle."""
    top, bottom, left, right = place.box
    scale = (bottom - top) / ROWS
    across = (np.arange(width) + 0.5 - width / 2) * scale
    x = place.middle + (-across if place.mirrored else across) - 0.5
    y = top + (np.arange(ROWS) + 0.5) * scale - 0.5
    yy, xx = np.meshgrid(y, x, indexing='ij')
    # The other figure of the sheet never counts.
    alone = cover.copy()
    alone[:, :max(0, left - 2)] = 0
    alone[:, right + 2:] = 0
    return sample(values, yy, xx), sample(alone, yy, xx)


def _bend(target, moving, sigma=6.0, turns=60):
    """The smooth field of shifts (rows, columns) that lays the outline of ``moving`` on that of ``target``, both given
    as signed distances."""
    def near(a):
        return np.clip(a, -12, 12)

    h, w = target.shape
    yy, xx = np.meshgrid(np.arange(h, dtype=np.float32), np.arange(w, dtype=np.float32), indexing='ij')
    shift = np.zeros((2, h, w), np.float32)
    target = near(target)
    for _ in range(turns):
        now = near(sample(moving, yy + shift[0], xx + shift[1], None))
        slope = np.stack(np.gradient(now))
        miss = target - now
        shift += miss / (slope[0] ** 2 + slope[1] ** 2 + 0.08 * miss * miss + 0.05) * slope
        shift = np.stack([blur(shift[0], sigma), blur(shift[1], sigma)])
    return shift


def _coarse(cover):
    return resize(cover, cover.shape[0] // COARSE, cover.shape[1] // COARSE)


def _fine(shift, shape):
    return np.stack([resize(shift[0], *shape) * COARSE, resize(shift[1], *shape) * COARSE])


def _overlap(a, b):
    """The share of two outlines that both cover."""
    a, b = a > 0.5, b > 0.5
    return float((a & b).sum() / max(1, (a | b).sum()))


def _lay(view, outline):
    """Bend a view's drawing onto ``outline`` (a signed distance, or None to leave it), and its figures on repainted
    sheets onto the drawing."""
    shape = view.cover.shape
    yy, xx = np.meshgrid(np.arange(shape[0], dtype=np.float32), np.arange(shape[1], dtype=np.float32), indexing='ij')
    own = signed_distance(_coarse(view.cover))
    shifts = {name: _fine(_bend(own, signed_distance(_coarse(cover))), shape)
              for name, (_, cover) in view.twins.items()}
    if outline is not None:
        shift = _fine(_bend(outline, own), shape)
        y, x = yy + shift[0], xx + shift[1]
        view.rgb, view.cover = sample(view.rgb, y, x, None), sample(view.cover, y, x)
        shifts = {name: shift + np.stack([sample(part, y, x, None) for part in own_shift])
                  for name, own_shift in shifts.items()}
    inner = resize((distance(_coarse(view.cover) > 0.5, 3) > 1.2).astype(np.float32), *shape) > 0.5
    laid = {}
    for name, (values, cover) in view.twins.items():
        y, x = yy + shifts[name][0], xx + shifts[name][1]
        # The values of a repainted figure's inside go on to the drawing's outline.
        laid[name] = bleed(sample(values, y, x, None), (inner & (sample(cover, y, x) > 0.9)).astype(np.float32))
    if 'relief' in laid:
        view.relief = laid['relief'][..., 0]
    if 'parts' in laid:
        red, green, blue = np.moveaxis(laid['parts'], -1, 0)
        view.parts = {'cape': np.clip((red - np.maximum(green, blue) - 0.3) / 0.4, 0, 1),
                      'tail': np.clip((blue - red - 0.3) / 0.4, 0, 1)}
    view.twins = {}


def _shifted(view, target):
    """Move a view sideways to where it covers ``target`` best; the share of the outlines that then agree."""
    a, b = _coarse(target) > 0.5, _coarse(view.cover) > 0.5
    share, best = max((_overlap(a, np.roll(b, shift, 1)), -abs(shift), shift)[::2] for shift in range(-24, 25))
    if best:
        view.rgb, view.cover = np.roll(view.rgb, best * COARSE, 1), np.roll(view.cover, best * COARSE, 1)
        view.twins = {name: tuple(np.roll(a, best * COARSE, 1) for a in twin) for name, twin in view.twins.items()}
    return share


def _reach(cover, box):
    """How far down the outermost places of a figure lie, from 0 at the crown to 1 at the soles."""
    top, bottom, left, right = box
    edge = max(2, int(0.04 * (right - left)))
    ends = [cover[top:bottom, a:a + edge] > 0.5 for a in (left, right - edge)]
    return max(float(np.median(np.where(end.any(1))[0])) for end in ends) / (bottom - top)


def _read(path, strict):
    rgb, cover = _cut(read_picture(path))
    cover = _without_specks(cover)
    return rgb, cover, _figures(cover, strict)


def _front_and_back(path, strict):
    """Both figures of the ``body`` sheet in the common frame."""
    rgb, cover, boxes = _read(path, strict)
    spans = [(right - left) / (bottom - top) for top, bottom, left, right in boxes]
    if min(spans) < 0.7 or max(_reach(cover, box) for box in boxes) > 0.68:
        raise DrawingProblem('the arms are not stretched out to the sides')
    width = int(ROWS * max(1.1, max(spans) * 1.06)) // 12 * 12
    solid = bleed(rgb, (cover > 0.97).astype(np.float32))
    places = [Place(i, box, _middle(cover, box), i == 1) for i, box in enumerate(boxes)]
    return [View(*_framed(solid, cover, place, width), place) for place in places]


def check_body(path, strict):
    """Look at a ``body`` sheet alone, before the other sheets are drawn from it.

    Returns why no character can be carved from it, or with ``strict`` why another drawing would serve better; None when
    it is good."""
    try:
        _match('body', _front_and_back(path, strict), strict)
    except DrawingProblem as problem:
        return str(problem)
    return None


def _profiles(path, strict):
    """The left and the right side of the character, both looking toward the last column."""
    rgb, cover, boxes = _read(path, strict)
    width = int(ROWS * max(0.6, max((r - l) / (b - t) for t, b, l, r in boxes) * 1.1)) // 12 * 12
    if width > ROWS * 2.2:
        raise DrawingProblem('its figures are far wider than a profile without arms')
    solid = bleed(rgb, (cover > 0.97).astype(np.float32))
    views = [None, None]
    spare = []
    for i, (box, usual) in enumerate(zip(boxes, (-1, 1))):
        looks = _facing(cover, box) or usual
        place = Place(i, box, (box[2] + box[3]) / 2, looks < 0)
        view = View(*_framed(solid, cover, place, width), place)
        # A figure that looks to the left shows the character's left side.
        side = 0 if looks < 0 else 1
        if views[side] is None:
            views[side] = view
        else:
            spare.append(view)
    if spare:
        # Both profiles look the same way, so the second stands for the other side.
        views[views.index(None)] = spare[0]
    return views


def _not_relief(view, values, inside):
    """Why a figure of the ``relief`` sheet does not show its view's depth, or None when it does."""
    a, b = _coarse(view.cover) > 0.5, _coarse(inside) > 0.5
    inner = a & b & (distance(a, 6) > 2)
    nearness = _coarse(values[..., 0])
    if nearness[inner].std() < 0.05:
        return 'it is flat'
    fine = [(x - blur_inside(x, inner, 5))[inner] for x in (nearness, _coarse(view.rgb.mean(2)))]
    if np.corrcoef(*fine)[0, 1] > 0.95:
        return 'it is the drawing in gray, not its depth'
    # The middle of a limb is nearer than its rim.
    rise = np.sqrt(2 * inflate(a.astype(np.float32), 20))
    both = [(x - blur_inside(x, a, 8))[inner] for x in (nearness, rise)]
    return 'its near parts are dark' if np.corrcoef(*both)[0, 1] < -0.1 else None


def _add_twins(name, path, views):
    """Give views their figures on a repainted sheet, ``relief`` or ``parts``."""
    rgb = read_picture(path)[..., :3]
    values = rgb.mean(2, keepdims=True) if name == 'relief' else rgb
    cover = (rgb.max(2) > (0.03 if name == 'relief' else 0.35)).astype(np.float32)
    boxes = _figures(_without_specks(cover), False)
    twins = []
    for view in views:
        place, box = view.place, boxes[view.place.figure]
        # The sheet may show its figures elsewhere, so each is framed by its own box.
        old = place.box
        middle = (box[2] + box[3]) / 2 + (place.middle - (old[2] + old[3]) / 2) * (box[3] - box[2]) / (old[3] - old[2])
        twin = _framed(values, cover, Place(place.figure, box, middle, place.mirrored), view.cover.shape[1])
        if _overlap(_coarse(view.cover), _coarse(twin[1])) < 0.75:
            raise DrawingProblem('its figures have another outline')
        reason = _not_relief(view, *twin) if name == 'relief' else None
        if reason is not None:
            raise DrawingProblem(reason)
        twins.append(twin)
    for view, twin in zip(views, twins):
        view.twins[name] = twin


def _match(sheet, views, strict):
    """Move the second figure of a sheet to where it covers the first, whose outline it has to share."""
    first, second = views
    good, enough, which = (0.8, 0.7, 'the front and the back') if sheet == 'body' else (0.75, 0.6, 'the two profiles')
    if _shifted(second, first.cover) < (good if strict else enough):
        raise DrawingProblem(f'{which} do not have the same outline')


def read_drawings(sheets, redraw=()):
    """The character's ``front``, ``back``, ``left``, and ``right`` view in the common frame, as a dict, and why each
    repainted sheet that was left out cannot be used, as a dict too. The columns of the front and of the back run to the
    character's left, those of both sides to its front.

    ``sheets`` has the files by the names of the sheets. One that ``redraw`` names can be drawn again, so it has to be
    good; any other is used as long as it can be. Raises DrawingProblems with every sheet that is not."""
    pairs, problems, left_out = {}, {}, {}
    for sheet, read in (('body', _front_and_back), ('sides', _profiles)):
        try:
            pairs[sheet] = read(sheets[sheet], sheet in redraw)
        except DrawingProblem as problem:
            problems[sheet] = str(problem)
    for sheet, of, name in (('relief', 'body', 'relief'), ('body_parts', 'body', 'parts'),
                            ('sides_parts', 'sides', 'parts')):
        if sheets.get(sheet) is None or of not in pairs:
            continue
        try:
            _add_twins(name, sheets[sheet], pairs[of])
        except DrawingProblem as problem:
            (problems if sheet in redraw else left_out)[sheet] = str(problem)
    for sheet, views in pairs.items():
        try:
            _match(sheet, views, sheet in redraw)
        except DrawingProblem as problem:
            problems[sheet] = str(problem)
    if problems:
        raise DrawingProblems(problems)
    front, back = pairs['body']
    left, right = pairs['sides']
    between = (signed_distance(_coarse(left.cover)) + signed_distance(_coarse(right.cover))) / 2
    _lay(front, None)
    _lay(back, signed_distance(_coarse(front.cover)))
    _lay(left, between)
    _lay(right, between)
    return {'front': front, 'back': back, 'left': left, 'right': right}, left_out
