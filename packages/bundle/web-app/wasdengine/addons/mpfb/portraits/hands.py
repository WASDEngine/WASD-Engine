"""Paint the two HM08 hands in their original UVs, before atlas packing."""

import numpy as np


# Right-hand surface vertices over the fitted finger joints. The back and palm
# have separate UV islands, so sample each joint on both. Each row lists
# nail root, dorsal MCP/PIP/DIP, then palmar joints and fingertip pad.
_DIGITS = (
    (2766, (3231, 3639, 2687), (3649, 3193, 2689, 2738)),  # thumb
    (2068, (3135, 1970, 1984), (3105, 2001, 2014, 2026)),
    (2260, (3110, 2130, 2176), (3111, 2246, 2206, 2218)),
    (2452, (3116, 2354, 2368), (3117, 2327, 2398, 2410)),
    (2644, (2515, 2546, 2560), (3156, 2577, 2598, 2530)),
)


def _ease(t, a, b):
    t = np.clip((t - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _patch(maps, start, end, margin):
    """A small view in pixel units. Y points down the digit or along a crease."""
    delta = end - start
    length = np.linalg.norm(delta)
    u, v = delta / length
    i, j = np.maximum(np.floor(np.minimum(start, end) - margin), 0).astype(int)
    r, s = np.ceil(np.maximum(start, end) + margin).astype(int)
    color, height, orm = (a[j:s, i:r] for a in maps)
    x = np.arange(color.shape[1], dtype="f") + float(i) + .5 - start[0]
    y = np.arange(color.shape[0], dtype="f")[:, None] + float(j) + .5 - start[1]
    return color, height, orm, x * v - y * u, x * u + y * v, length


def _nail(maps, plate, rng, thumb):
    # HM08's fingernails group begins each plate at the cuticle center,
    # tip center, and two corners. Vertices five and six span the sidewalls.
    root, tip = plate[:2]
    width = np.linalg.norm(plate[6] - plate[5]) * .5
    rgb, height, orm, x, y, length = _patch(maps, root, tip, 1.65 * width)
    x /= width
    t = y / length
    x -= rng.uniform(-.04, .04) * np.sin(np.pi * t)
    # A rounded nail plate, narrower near the root. Distances in texels
    # keep the thin free edge legible even on the two smallest digits.
    extent = .99 - .10 * np.clip(1 - t, 0, 1)
    lateral = (extent - np.abs(x)) * width
    base = y - length * (.13 * x**2 + .09 * x**4)
    end = length * (1 - .07 * x**2 - .21 * x**6) - y
    edge = np.minimum(lateral, np.minimum(base, end))
    cover = _ease(edge, -1.05, 1.)
    edge_width = length * rng.uniform(.066, .116)
    keratin = _ease(end + .45 * np.sin(6 * x), edge_width + 1.3, edge_width - 1.3)
    arc = rng.uniform(.18, .25) if thumb else rng.uniform(.085, .165)
    moon = _ease(y - length * (arc - .44 * x**2), 2., -2.)
    # Retain the individual's nail-bed color but lose the source's baked
    # glints. Fine striations run from the matrix toward the free edge.
    phase = rng.uniform(-np.pi, np.pi)
    fibers = np.sin(28 * x + phase + 1.4 * np.sin(7 * x) + .4 * t)
    fibers += .63 * np.sin(45 * x - phase)
    bed = np.median(rgb[cover > .7], axis=0)
    rose = np.array([.76, .50, .48], "f")
    skin_patch = rgb[(t < -.06) & (t > -.28) & (abs(x) < .75)]
    skin = np.median(skin_patch, axis=0) if len(skin_patch) else bed
    # A translucent nail bed picks up color through the center, fading
    # into the slightly paler skin at the side walls.
    core = np.exp(-1.9 * x**2 - 3.1 * (t - .51)**2)
    color = .34 * bed + .24 * skin + .34 * rose + .08 * rgb
    color += core[..., None] * np.array([.017, -.032, -.028], "f")
    color += (.044 * x**2 - .041 * np.exp(-(base / 3.3)**2))[..., None]
    color += (.003 * fibers - .027 * np.exp(-((end - edge_width - 1) / 2.)**2))[..., None]
    color += moon[..., None] * np.array([.049, .078, .076], "f")
    color += keratin[..., None] * (np.array([.84, .762, .667], "f") - color) * .66

    # The rolled cuticle and its narrow shadow fade out before the free edge.
    root_mask = _ease(t, .84, .58)
    groove = np.exp(-((edge + 1.15) / 1.16)**2) * root_mask
    rim = np.exp(-((edge + 3.35) / 1.56)**2) * root_mask
    rgb += (color - rgb) * cover[..., None]
    rgb *= (1 - .15 * groove + .063 * rim)[..., None]
    smooth = np.median(height[cover > .7]) + .132 - .109 * x**2 + .003 * fibers
    # Arch the plate gently toward its sides and tip so the highlight
    # moves across the nail as the finger turns.
    arch = np.maximum(0, 1 - (x / extent.clip(.5, 1))**2)
    smooth += .041 * width * arch * _ease(base, 0, 11) * _ease(end, 0, 9)
    height += (smooth - height) * cover + .054 * rim - .069 * groove
    rough = orm[..., 1]
    rough += (.348 - .047 * core + .047 * keratin + .009 * fibers - rough) * cover + .026 * rim
    orm[..., 0] *= 1 - .108 * groove


def _crease(rgb, height, orm, relief):
    rgb *= 1 - relief[..., None] * np.array([.094, .146, .133], "f")
    height -= .127 * relief
    orm[..., 0] *= 1 - .091 * relief
    orm[..., 1] += .032 * relief


def _joint(maps, start, end, radius, palm, wear, rng):
    rgb, height, orm, x, y, _ = _patch(maps, start, end, radius)
    x /= radius
    y /= radius
    warmth = _ease(x*x + y*y, 1, 0)**2
    rgb += warmth[..., None] * np.array([.017, -.014, -.013], "f")
    # Joint flexion crosses the finger. A short broken secondary arc sits
    # on either side of the primary fold, strongest on the knuckles.
    phase = rng.uniform(-np.pi, np.pi)
    arc = y + rng.uniform(-.105, .105) * x + rng.uniform(.06, .19) * x*x * (1 if palm else -1)
    arc += .021 * np.sin(7 * x + phase) + .011 * np.sin(14 * x)
    span = _ease(abs(x), .977, .40) * (.88 + .12 * np.sin(11 * x + phase))
    w = max(.038, 1.15 / radius)
    fold = np.exp(-(arc / w)**2)
    fold += .66 * np.exp(-((arc + .16 - .12 * x*x) / w)**2) * _ease(x, -.75, .41)
    if not palm:
        fold += .59 * np.exp(-((arc - .20 + .09 * x) / w)**2) * _ease(x, .68, -.35)
        # Skin stretched over the knuckles breaks into short, fanning lines.
        for sign in (-1, 1):
            branch = arc + sign * (.29 + .08 * np.sin(4 * x + phase)) + .063 * x
            fold += .41 * np.exp(-(branch / w)**2 - ((x - .27 * sign) / .46)**2)
    _crease(rgb, height, orm, 1.35 * fold * span * wear)


def _pad(maps, center, joint, radius, rng):
    """Low-contrast, curved ridges on the finger pad."""
    rgb, height, orm, x, y, _ = _patch(maps, center, joint, radius)
    x /= radius
    y /= radius
    pad = _ease(x*x + y*y, 1, .08)
    core = x + rng.uniform(-.21, .21) + .14 * np.sin(3 * y)
    d = np.sqrt(core**2 + (.74 * y - .09)**2 + .017)
    ridges = np.cos(d * radius * 1.67)
    rgb += pad[..., None] * np.array([.024, -.012, -.008], "f")
    height += .032 * ridges * pad
    orm[..., 1] += .018 * pad * ridges


def _dorsum(maps, uv, wear, rng):
    """Extensor tendons fan out from the wrist, flanked by faint veins."""
    for wrist, (_, back, _) in zip((3573, 3238, 3574, 3575), _DIGITS[1:]):
        rgb, height, orm, x, y, length = _patch(maps, uv[wrist], uv[back[0]], 52)
        t = y / length
        span = _ease(t, 0, .38) * _ease(t, 1, .67)
        trail = x + 46 * t * (1 - t) * rng.uniform(-1., 1.)
        cord = np.exp(-(trail / 14)**2) * span
        wave = 5 * np.sin(13 * t + rng.uniform(-np.pi, np.pi))
        vessel = trail - rng.choice([-24., 24.]) + wave + 2.2 * np.sin(27 * t)
        vein = np.exp(-(vessel / 9)**2) * span * wear
        height += .16 * cord + .09 * vein
        rgb += .012 * cord[..., None] - vein[..., None] * np.array([.037, .009, -.004], "f")
        orm[..., 1] -= .013 * cord


def _palm(maps, uv, wear, rng, side):
    # Thenar, transverse and distal flexion creases are curved in UV
    # space. Their endpoints stay on the palmar side of the thumb web.
    for a, b, bow in ((3649, 3137, -.19), (3137, 3659, .10), (3142, 3661, .115)):
        rgb, height, orm, x, y, length = _patch(maps, uv[a], uv[b], 42)
        t = y / length
        span = _ease(t, 0, .20) * _ease(t, 1, .74)
        phase = rng.uniform(-np.pi, np.pi)
        arc = x * side - 4 * t * (1 - t) * bow * length
        arc += 1.8 * np.sin(16 * t + phase) + .67 * np.sin(35 * t)
        line = np.exp(-(arc / 1.65)**2) + .37 * np.exp(-(arc / 5.1)**2)
        fork = np.exp(-((arc - 3 - 31 * (t - .5)**2) / 1.4)**2)
        _crease(rgb, height, orm, wear * span * (1.11 * line + .48 * fork))


def apply(body, rgb, height, orm, seed, age):
    """Add fitted details to writable, bottom-up HM08 color, relief and ORM maps."""
    maps = rgb, height, orm
    mesh = body.data
    indices = np.empty(len(mesh.loops), "i")
    mesh.loops.foreach_get("vertex_index", indices)
    coords = np.empty((len(indices), 2), "f")
    mesh.uv_layers.active.data.foreach_get("uv", coords.ravel())
    # The selected landmarks are all interior vertices with a unique UV.
    coords *= (rgb.shape[1], rgb.shape[0])
    uv = np.zeros((len(mesh.vertices), 2), "f")
    uv[indices] = coords
    rng = np.random.default_rng(seed)
    wear = .69 + .42 * _ease(age, 20, 78)
    # The corresponding right-hand vertices in these HM08 rings precede
    # the left by 6668. This also works with rigs lacking finger bones.
    for side, hand in ((1, uv[6668:]), (-1, uv)):
        _dorsum(maps, hand, wear, rng)
        _palm(maps, hand, wear, rng, side)
        for finger, (nail, back, front) in enumerate(_DIGITS):
            plate = hand[nail:nail + 7]
            radius = np.linalg.norm(plate[6] - plate[5])
            for palm, anchors in ((False, (*back, nail)), (True, front)):
                for joint in range(1 if finger == 0 else 0, 3):
                    size = radius * (1.04, .84, .69)[joint]
                    _joint(maps, hand[anchors[joint]], hand[anchors[joint + 1]], size, palm, wear, rng)
            _pad(maps, hand[front[-1]], hand[front[-2]], radius * .60, rng)
            _nail(maps, plate, rng, finger == 0)
