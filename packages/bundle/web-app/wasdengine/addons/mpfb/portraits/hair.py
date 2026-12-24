"""Fit the licensed grooms and MakeHuman cards to a baked body in local metres."""

from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

from . import follicles


def _smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def _unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-10)


def _coords(obj):
    data = np.empty(len(obj.data.vertices) * 3, "f")
    obj.data.vertices.foreach_get("co", data)
    return data.reshape(-1, 3)


def _group(body, name):
    index = body.vertex_groups[name].index
    return np.array([v.co[:] for v in body.data.vertices if any(g.group == index for g in v.groups)])


def _head_tree(body):
    # MPFB's helpers include a hair envelope, sockets and clothes. Only the skin can stop a ray.
    xyz = _coords(body)[:13380]
    head = xyz[:, 2].max() - 0.45
    faces = [p.vertices[:] for p in body.data.polygons if p.vertices[0] < len(xyz) and xyz[p.vertices[0], 2] > head]
    return BVHTree.FromPolygons(xyz, faces)


def _colors(mesh, rgb, alpha):
    layer = mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="POINT")
    colors = np.ones((len(mesh.vertices), 4), "f")
    colors[:, :3] = rgb
    colors[:, 3] = alpha
    layer.data.foreach_set("color", colors.ravel())
    mesh.color_attributes.active_color = layer


def _material(obj, name, image=None, cutoff=None, *, layer=False, normal=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = False
    tree = mat.node_tree
    shader = tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = 0.76 if layer else 0.62
    shader.inputs["Specular IOR Level"].default_value = 0.055 if layer else 0.17
    if image:
        source = tree.nodes.new("ShaderNodeTexImage")
        source.image = image
        # The glTF exporter maps this node pair to alphaMode MASK. Unreal and Godot
        # can both depth-test the individual lashes and locks without sorting cards.
        if cutoff is not None:
            mask = tree.nodes.new("ShaderNodeMath")
            mask.operation = "GREATER_THAN"
            mask.inputs[1].default_value = cutoff
            tree.links.new(source.outputs["Alpha"], mask.inputs[0])
            tree.links.new(mask.outputs[0], shader.inputs["Alpha"])
    else:
        source = tree.nodes.new("ShaderNodeVertexColor")
        source.layer_name = "Color"
    tree.links.new(source.outputs["Color"], shader.inputs["Base Color"])
    if normal:
        relief = tree.nodes.new("ShaderNodeTexImage")
        relief.image = normal
        bump = tree.nodes.new("ShaderNodeNormalMap")
        bump.inputs["Strength"].default_value = 0.67
        tree.links.new(relief.outputs["Color"], bump.inputs["Color"])
        tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    if not layer:
        obj.data.materials.clear()
    obj.data.materials.append(mat)


def _texture(name, pixels, *, data=False):
    h, w = pixels.shape[:2]
    image = bpy.data.images.new(name, width=w, height=h, alpha=True, is_data=data)
    image.pixels.foreach_set(pixels.astype("f", copy=False).ravel())
    image.update()
    image.pack()
    return image


def _tint(obj, color, limit, *, lashes=False, cut=None):
    source = obj.active_material.node_tree.nodes["diffuseTexture"].image
    # Scale a private copy. Other people made in this worker may use the same source.
    image = source.copy()
    try:
        width, height = image.size
        if max(width, height) > limit:
            ratio = limit / max(width, height)
            width, height = round(width * ratio), round(height * ratio)
            image.scale(width, height)
        pixels = np.empty((height, width, 4), "f")
        image.pixels.foreach_get(pixels.ravel())
    finally:
        bpy.data.images.remove(image)
    rgb = pixels[:, :, :3]
    light = rgb.mean(axis=-1)
    solid = light[pixels[:, :, 3] > 0.35]
    median = np.median(solid) if solid.size else 0.5
    tint = 1 + 0.72 * (light - median) / max(median, 0.15)
    if cut:
        # Follow the grain of the painted locks. Long straight cards pack
        # their strands vertically, while curly and braided cuts change direction.
        detail = 4 * light - sum(np.roll(light, shift, axis=axis) for shift in (-2, 2) for axis in (0, 1))
        tint = 0.58 + 0.32 * tint + 0.50 * np.clip(detail, -0.45, 0.45)
        if cut in ("long01", "bob01", "bob02", "daisy", "sweep"):
            u = np.arange(width, dtype="f") / width
            v = np.arange(height, dtype="f")[:, None] / height
            comb = u + 0.002 * np.sin(u * 47 + 5 * v)
            tint += 0.085 * np.sin(2136 * comb) + 0.065 * np.sin(2917 * comb + v * 8)
    rgb[:] = np.clip(tint[:, :, None] * color, 0, 1)
    if lashes:
        # The pack's lower lashes occupy the lower right of the atlas. Keep
        # these finer and lighter so the lashes do not read as eyeliner.
        u = np.arange(width) / width
        v = np.arange(height)[:, None] / height
        lower = _smooth((0.50 - v) / 0.11) * _smooth((u - 0.29) / 0.09)
        rgb += lower[..., None] * (0.135, 0.093, 0.073)
        pixels[..., 3] **= 1.7 + lower
        pixels[..., 3] *= 1 - 0.5 * lower
    return _texture(source.name, pixels)


def _fine_hairs(body, obj, color, seed, male, brows):
    rng = np.random.default_rng((seed % (1 << 64), int(brows)))
    contact = follicles.build(body, obj, _coords(body), _coords(obj), rng, male, brows)
    palette = np.ones((32, 64, 4), "f")
    shade = np.linspace(.72, 1.36, 64) + np.linspace(0, .22, 32)[:, None]
    if brows:
        # The fine, pale hairs at the brow's edges should blend into the
        # skin at viewing distance. Keep their cores above the glTF mask.
        tone = np.linspace(0, 1, 64)
        tip = np.linspace(0, 1, 32)[:, None]
        shade = .79 + .84 * tone + .23 * tip
        palette[..., 3] = (.78 - .32 * tone) * (1 - .34 * tip**2)
    palette[..., :3] = color * shade[..., None]
    name = obj.active_material.name
    _material(obj, name, _texture(name + "_fibers", palette), .26 if brows else .2)
    return contact


def features(body, brows, lashes, *, color, seed, male, groom_brows, groom_lashes):
    """Fit the default brows and lashes to the moving face. Keep custom cards and their fitting data."""
    color = np.asarray(color)
    contacts = {}
    if brows:
        dye = np.minimum(color * .64 + .04, (.395, .32, .25))
        if np.ptp(color) < .08 and np.mean(color) > .3:
            dye = np.array((.285, .236, .207))
        if groom_brows:
            contacts["brows"] = _fine_hairs(body, brows, dye, seed, male, True)
        else:
            _material(brows, brows.active_material.name, _tint(brows, dye, 1024), .26)
    if lashes and groom_lashes:
        contacts["lashes"] = _fine_hairs(body, lashes, color * .24 + .059, seed, male, False)
    elif lashes:
        image = _tint(lashes, color * 0.20 + 0.052, 1024, lashes=True)
        tree = _head_tree(body)
        xyz = _coords(lashes)
        distances = np.array([tree.find_nearest(p)[3] for p in xyz])
        eye = _group(body, "helper-l-eye").mean(axis=0)
        tips = _smooth((distances - 0.001) / 0.006)
        lower = _smooth((eye[2] - xyz[:, 2]) / 0.004)
        xyz[:, 2] += (eye[2] - xyz[:, 2]) * tips * (0.07 + 0.11 * lower)
        lashes.data.vertices.foreach_set("co", xyz.ravel())
        _colors(lashes.data, 1, 1 - 0.9 * _smooth((distances - 0.001) / 0.005))
        _material(lashes, lashes.active_material.name, image, 0.2)
    return contacts


def _above_ears(ears, center, lon):
    # Leave space for the outer ear. Rays in this narrow wedge would otherwise
    # place short hair and the undercoat on the helix.
    edge = ears[:, 1] - center[1]
    width = np.abs(ears[:, 0]).mean()
    angle = np.arcsin(np.sin(lon))
    left = np.arctan2(edge.min() - 0.007, width)
    right = np.arctan2(edge.max() + 0.006, width)
    height = np.arctan2(ears[:, 2].max() - center[2] + 0.009, width)
    return height - _smooth(np.maximum(left - angle, angle - right) / 0.43)


def _scalp(tree, center, axes):
    """Project a batch of scalp directions onto this character's skin."""
    points = []
    for axis in axes.reshape(-1, 3):
        point = tree.ray_cast(center, axis, .17)[0]
        # The lowest rays can run down inside a thick neck and come out at the back, 20 cm or
        # more away, or nowhere. Those hairs grow from the nape, the skin nearest to the ray.
        points.append((tree.find_nearest(center + .11 * axis)[0] if point is None else point)[:])
    return np.array(points).reshape(axes.shape)


def _fit(body, paths, center, radius, ears, rng):
    # In the integer groom archives the scalp is centred at (0, 4300, 800).
    # Warp the curve bundle into this skull's frame, then seat every root on skin.
    paths = center + (paths / 100 - (0, 43, 8)) * (radius / (50, 59, 62))
    radial = _unit(paths[:, 0] - center)
    lon = np.arctan2(radial[:, 1], radial[:, 0])
    keep = np.arcsin(np.clip(radial[:, 2], -1, 1)) > _above_ears(ears, center, lon)
    paths, radial = paths[keep], radial[keep]
    tree = _head_tree(body)
    roots = paths[:, 0]
    # A slight peak between receding temples. Keep the asymmetry and local
    # variation on the skin, fading them out before the first locks cross.
    x, y, z = radial.T
    front = _smooth((-y - .37) / .4) * _smooth((.94 - z) / .32)
    temple = np.exp(-((np.abs(x) - .43) / .17)**2)
    rise = .027 + .08 * temple + .009 * np.sin(23 * x + 1.5) - .022 * np.exp(-(x / .13)**2)
    radial[:, 2] += front * (rise + rng.normal(0, .025, len(x)))
    radial = _unit(radial)
    hits = _scalp(tree, center, radial)
    lengths = np.linalg.norm(np.diff(paths, axis=1), axis=2).cumsum(axis=1)
    arc = np.pad(lengths, ((0, 0), (1, 0)))
    # Fade local corrections before they could disturb a braid or a long lock.
    correction = (hits - roots)[:, None] * (1 - _smooth(arc / 0.065))[..., None]
    loft = (.0032 * _smooth(arc / np.clip(arc[:, -1:] * .70, .002, .011)) - 0.0006)[..., None]
    paths += correction + loft * _unit(paths - center)
    paths[:, 1:-1] = 0.26 * (paths[:, :-2] + paths[:, 2:]) + 0.48 * paths[:, 1:-1]
    # Guides can intersect the curved scalp after fitting to a larger head.
    # Give the locks a small, gradual lift over the first few centimetres.
    indices = (arc > 0) & (arc < .043) & (paths[..., 2] > center[2] - .05)
    unit = _unit(paths[indices] - center)
    shell = _scalp(tree, center, unit)
    gap = np.sum((paths[indices] - shell) * unit, axis=1)
    lift = .0024 * _smooth(arc[indices] / .012)
    paths[indices] += unit * np.maximum(lift - gap, 0)[:, None]
    return paths, arc, tree


def _hairline(roots, ears, center, columns):
    """Estimate the perimeter of the groom, ignoring sparse outlying roots."""
    angle = np.arctan2(roots[:, 1], roots[:, 0])
    height = np.arcsin(np.clip(roots[:, 2], -1, 1))
    bins = 72
    index = np.rint(angle * bins / (2 * np.pi)).astype(int) % bins
    # Average the lowest few roots in each sector. Interpolate across empty
    # sectors (the part and the ears) before smoothing across the wrap seam.
    sectors = np.unique(index)
    low = [np.sort(height[index == i])[:3].mean() for i in sectors]
    lon = np.arange(columns) * (2 * np.pi / columns)
    edge = np.interp(lon, sectors * (2 * np.pi / bins), low, period=2 * np.pi)
    for step in (2, 1):
        edge = .5 * edge + .25 * (np.roll(edge, step) + np.roll(edge, -step))
    front = _smooth((-np.sin(lon) - .26) / .46)
    edge -= .037 + front * (.018 + .012 * np.sin(17 * lon) + .008 * np.sin(33 * lon))
    return np.maximum(edge, _above_ears(ears, center, lon) - .012)


def _undercoat(tree, center, edge, parted):
    """Follow the same boundary as the fine hairs, close enough to receive their shadows."""
    columns = len(edge)
    lon = np.arange(columns) * (2 * np.pi / columns)
    lat = np.linspace(edge, 1.564, columns // 5)
    directions = np.stack((np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)), -1).reshape(-1, 3)
    cover = _scalp(tree, center, directions)
    rise = _smooth(np.linspace(0, 1, len(lat)) / .13)
    cover += directions * np.repeat(.00038 + .00087 * rise, columns)[:, None]
    if parted:
        # Let the scalp show through a narrow line between opposing roots.
        part = (np.abs(directions[:, 0]) < .002) & (directions[:, 1] < -.035)
        cover[part] -= directions[part] * .00168
    grid = np.arange(len(cover)).reshape(lat.shape)
    pairs = np.stack((grid, np.roll(grid, -1, axis=1)), axis=2)
    faces = np.concatenate((pairs[:-1], pairs[1:, :, ::-1]), axis=-1).reshape(-1, 4)
    return cover, faces


def _roots(hair, columns, count, color, rng):
    """Layer fine root shadows over a soft density ramp. Leave a clear mipmap gutter."""
    v, u = np.ogrid[0:1:512j, 0:1:1024j]
    v = (v - .055) / .90
    path = u + .004 * np.sin(12 * np.pi * u + v * 13) + v * .038
    strand = 247 * path
    index = np.floor(strand).astype(int) % 247
    center = 1 - 2 * np.abs(strand % 1 - .5)
    onset = rng.uniform(.002, .086, 247)[index] + .013 * np.sin(38 * np.pi * path)
    fine = _smooth((v - onset) / .054) * _smooth(center)
    mass = _smooth((v - .29 * onset) / .165)
    rgba = np.ones((*path.shape, 4), "f")
    tint = rng.uniform(.76, 1.05, 247)[index] + .16 * center + rng.normal(0, .025, path.shape)
    rgba[..., :3] = color * tint[..., None]
    rgba[..., 3] = mass + (1 - mass) * fine * .32
    _material(hair, hair.name + "_roots_curly", _texture("Roots", rgba), 0.34, layer=True)
    row, col = np.divmod(np.arange(count)[:, None], columns)
    u = (col + (0, 1, 1, 0)) * 4 / columns
    v = .055 + (row + (0, 0, 1, 1)) / (columns // 5 - 1) * .90
    return np.stack((u, v), axis=2)


def _pigment(hair, uv, t, dye, gain, name, engine):
    if engine == "unreal":
        # Each row follows one pigment from root to tip. Every strip spans
        # the full width of the normal map so its tangent runs across the hair.
        along = np.linspace(0, 1, 32)
        tone = np.linspace(.30, 1.95, 32)
        shade = tone[:, None] * (.48 + .61 * _smooth(along / .43))
        light = np.clip(shade.reshape(-1, 1, 1) * dye, 0, 1)
        palette = np.ones((1024, 8, 4), "f")
        palette[..., :3] = np.where(light < .0031308, light * 12.92, 1.055 * light ** (1 / 2.4) - .055)
        band = np.rint((gain - .30) * (31 / 1.65)).clip(0, 31)
        uv[:len(gain), 1] = (band + .085 + uv[:len(gain), 1] * .83) / 32
        uv[:len(gain), 0] = .04 + .92 * uv[:len(gain), 0]

        # Round the highlights with a shallow cylindrical cross section.
        x = np.linspace(-.39, .39, 64)
        normals = np.ones((8, 64, 4), "f")
        normals[..., :3] = .5 + .5 * np.stack((x, np.zeros_like(x), np.sqrt(1 - x*x)), axis=1)
        normal = _texture("WASD_Fiber_Normal", normals, data=True)
        _material(hair, name, _texture(name, palette), normal=normal)
    else:
        gain *= np.repeat(.48 + .61 * _smooth(t / .43), 2)
        rgb = np.ones((len(uv), 3), "f")
        rgb[:len(gain)] = dye * gain[:, None]
        _colors(hair.data, rgb, 1)
        _material(hair, name)


def _curve(paths, samples):
    """Round bends of coarse guide strands with a Catmull-Rom spline."""
    u = np.linspace(0, paths.shape[1] - 1, samples)
    i = np.minimum(u.astype(int), paths.shape[1] - 2)
    t = (u - i)[None, :, None]
    pad = np.pad(paths, ((0, 0), (1, 1), (0, 0)), mode="edge")
    a, b, c, d = (pad[:, i + j] for j in range(4))
    return b + .5 * t * ((c - a) + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))


def _children(paths, count, tree, center, rng):
    """Fill gaps between nearby locks following the same flow, without bridging a part."""
    # Search around the body of each lock, then compare the curves along
    # their length. Matching roots alone would tie crossing locks together.
    knots = paths[:, np.linspace(0, paths.shape[1] - 1, 5).round().astype(int)]
    middle = knots[:, 1:4].mean(axis=1)
    lookup = KDTree(len(paths))
    for index, point in enumerate(middle):
        lookup.insert(point, index)
    lookup.balance()
    nearby = np.array([[i for _, i, _ in lookup.find_n(point, min(12, len(paths)))] for point in middle])
    offset = knots[nearby] - knots[:, None]
    separation = np.linalg.norm(offset, axis=3)
    # Prefer a small gap at the crown. A close match at both ends keeps
    # braids separate and prevents a short curl joining a much longer one.
    score = np.abs(separation - .005).mean(axis=2) + .35 * separation.max(axis=2)
    score[nearby == np.arange(len(paths))[:, None]] = np.inf
    match = score.argmin(axis=1)
    rows = np.arange(len(paths))
    mate = np.where(separation[rows, match].max(axis=1) <= .021, nearby[rows, match], rows)

    # Distribute a full pass over the guides before adding more siblings.
    passes = (count + len(paths) - 1) // len(paths)
    source = np.concatenate([rng.permutation(len(paths)) for _ in range(passes)])[:count]
    guide = paths[source]
    guide = guide + (paths[mate[source]] - guide) * rng.uniform(.24, .76, (count, 1, 1))
    roots = guide[:, 0] - center
    directions = _unit(roots + rng.normal(0, .0013, roots.shape))
    delta = _scalp(tree, center, directions) - guide[:, 0] - directions * .00024
    u = np.linspace(0., 1., paths.shape[1])[None, :, None]
    bow = rng.normal(0, .0016, roots.shape)
    drift = rng.normal(0, .0021, roots.shape)
    return guide + delta[:, None] * (1 - u) + drift[:, None] * u + bow[:, None] * np.sin(np.pi * u)


def _part(tree, center, rng, count):
    """Sweep fine root hairs out from the part and into the two sides of the groom."""
    u = np.linspace(0., 1., 10)
    sign = rng.choice([-1., 1.], (count, 1))
    crossing = .005 + .074 * rng.random((count, 1))**2
    x = sign * (crossing + u * rng.uniform(.31, .58, (count, 1)))
    angle = rng.uniform(.622, 1.93, (count, 1)) + rng.normal(.07, .052, (count, 1)) * u
    arc = np.sqrt(1 - x * x)
    axes = np.stack((x, -np.cos(angle) * arc, np.sin(angle) * arc), -1)
    skin = _scalp(tree, center, axes)
    height = rng.uniform(.0027, .008, (count, 1)) * np.sin(np.pi * u)**.6
    return skin + axes * (height - .0002 + u * .002)[..., None]


def _fringe(tree, center, edge, cut, rng, hero):
    """Comb small families of hairs from the forehead and temples into the main locks."""
    # Sample by arc length so the steep turn into the sideburns gets as
    # many roots per millimetre as the flatter section over the forehead.
    angles = np.linspace(-1.36, 1.36, 256)
    profile = np.interp(angles - np.pi / 2, np.arange(len(edge)) * (2 * np.pi / len(edge)),
                        edge, period=2 * np.pi)
    arc = np.r_[0., np.hypot(np.diff(angles) * np.cos(profile[1:]), np.diff(profile)).cumsum()]
    count = 660 if hero else 370
    family = np.repeat(np.arange(count), 5)
    n = len(family)
    position = (family + rng.random(n)) * (arc[-1] / count) + rng.normal(0, .015, n)
    yaw = np.interp(position, arc, angles)
    lat = np.interp(position, arc, profile)
    # Offset perpendicular to the boundary in the local tangent plane.
    slope = np.interp(position, arc, np.gradient(profile, arc)).clip(-1, 1)
    depth = rng.uniform(.004, .132, count)[family] + rng.normal(0, .026, n)
    scale = _smooth((depth + .034) / .14)
    yaw -= depth * slope
    lat += depth * np.sqrt(1 - slope**2)
    temple = _smooth((np.abs(yaw) - .58) / .44)
    side = np.tanh(9 * (yaw + (.29 if cut == "cascade" else 0)))
    sweep = {"cascade": 1.14, "crop": .28, "plaits": .77, "curls": .54}[cut]
    angle = side * (sweep + (1.40 - sweep) * temple)
    angle += .12 * np.sin(22 * yaw) + rng.normal(0, .088, count)[family] + rng.normal(0, .081, n)
    # The finest hairs grow almost flat. Longer ones arch back into the
    # groom. Vary the bend per lock and the tip length per individual hair.
    u = np.linspace(0, 1, 8 if hero else 6)
    bend = rng.normal(0, .24, count)[family] + rng.normal(0, .13, n)
    heading = angle[:, None] + bend[:, None] * u
    length = (.082 + .34 * scale) * rng.uniform(.65, 1.28, n)
    length *= 1 - temple * (.61 if cut == "crop" else .37)
    travel = length[:, None] * u
    phi = yaw[:, None] + travel * np.sin(heading) / np.cos(lat[:, None])
    theta = lat[:, None] + travel * np.cos(heading)
    axes = np.stack((np.sin(phi) * np.cos(theta), -np.cos(phi) * np.cos(theta), np.sin(theta)), -1)
    lift = rng.uniform(.007, .018, n) * length
    height = lift[:, None] * np.sin(2.45 * u) - .00013
    paths = _scalp(tree, center, axes) + axes * height[..., None]
    return paths, (.000102 + .000074 * scale[:, None]) * (1 if hero else 1.32)


def _ribbons(paths, width, rng, center):
    n, count = paths.shape[:2]
    distance = np.linalg.norm(np.diff(paths, axis=1), axis=2).cumsum(axis=1)
    arc = np.pad(distance, ((0, 0), (1, 0)))
    t = arc / np.maximum(arc[:, -1:], 1e-8)
    # Ribbon normals face away from the scalp. Carry the sign along each strand
    # so a curl that doubles back does not twist a quad through itself.
    tangent = _unit(np.gradient(paths, axis=1))
    across = _unit(np.cross(tangent, paths - center))
    twist = rng.normal(0, 0.26, (n, 1, 1))
    across = _unit(across + twist * np.cross(tangent, across))
    for step in range(1, count):
        flipped = np.sum(across[:, step - 1] * across[:, step], axis=-1) < 0
        across[flipped, step] *= -1
    # Stagger the point where adjacent tips begin to narrow. Preserve
    # coverage through the bend at the crown and keep the fine tips.
    tip = rng.uniform(.24, .42, (n, 1))
    taper = (.045 + .955 * _smooth((1 - t) / tip)) * rng.uniform(.68, 1.21, (n, 1))
    taper *= .22 + .78 * _smooth(arc / np.minimum(.031, .31 * arc[:, -1:] + 1e-8))
    offset = across * (width * taper)[..., None]
    ribbon = np.stack((paths - offset, paths + offset), axis=2).reshape(-1, 3)
    quads = np.arange(len(ribbon)).reshape(n, count, 2)[:, :-1, 0].reshape(-1, 1) + (0, 1, 3, 2)
    swing = _smooth(t) * np.clip(arc / 0.26, 0.12, 1) * _smooth(arc / 0.009)
    # Vary both neighboring locks and individual strands within each lock.
    middle = paths[:, count // 2] - center
    lock = .14 * np.sin(middle @ (212, 141, 185)) + .09 * np.cos(middle @ (126, -245, 83))
    gain = np.repeat(rng.lognormal(lock, .23).clip(.39, 1.91), count * 2)
    return ribbon, quads, t.ravel(), gain, np.repeat(swing, 2)


def _isolated(paths, hero, center, edge):
    # Count guide samples inside a roughly 12 mm cube. A few lonely
    # strands outside a lock need finer shading than its dense interior.
    cells = np.floor(paths / .004).astype(int)
    cells -= cells.min(axis=(0, 1)) - 1
    shape = cells.max(axis=(0, 1)) + 2
    index = np.ravel_multi_index(np.moveaxis(cells, 2, 0), shape)
    field = np.bincount(index.ravel(), minlength=shape.prod()).reshape(shape)
    for axis in range(3):
        field = field + np.roll(field, 1, axis) + np.roll(field, -1, axis)
    density = field.ravel()[index]
    return _exposed(paths, center, edge) | (density.min(axis=1) < (10 if hero else 4))


def _exposed(paths, center, edge):
    # A guide at the leading edge can still be surrounded by other hairs
    # at its tip. Soften those roots as well, particularly at the temples.
    root = _unit(paths[:, 0] - center)
    lon = np.arctan2(root[:, 1], root[:, 0])
    boundary = np.interp(lon, np.arange(len(edge)) * (2 * np.pi / len(edge)), edge, period=2 * np.pi)
    return (root[:, 1] < -.39) & (np.arcsin(root[:, 2].clip(-1, 1)) < boundary + .048)


def _wisps(hair, uv, color, gain):
    """Use the same cutout in both engines. Godot also blends its fine, translucent tips."""
    t = np.linspace(0, 1, 64)[:, None]
    tone = np.linspace(0, 1, 64)
    palette = np.ones((64, 64, 4), "f")
    shade = (.56 + .38 * _smooth(t / .48)) * (.7 + .60 * tone)
    palette[..., :3] = color * shade[..., None]
    palette[..., 3] = (.12 + .37 * _smooth(t / .46)) * (1 - .8 * _smooth((t - .61) / .39))
    uv[:, 0] = np.clip(gain / 2, .05, .95) + (uv[:, 0] - .5) * .026
    uv[:, 1] = uv[:, 1] * .94 + .03
    _material(hair, "WASD_hair_wisps", _texture("Wisps", palette), .19, layer=True)


def _locks(cut, paths, arc, edge, tree, center, rng, hero, width):
    """Group guides by length so the short hairs cost fewer triangles."""
    groups = []
    fine = []
    if cut == "crop":
        # Allocate most segments to the long, curved locks at the crown. A
        # three-point strip suffices on the clipped back and sides.
        short = arc[:, -1] < .015
        sides = _curve(paths[short], 3)
        sides[:, 1:, 2] -= (.0012, .0024)
        second = sides + rng.normal(0, .00083, (len(sides), 1, 3))
        normals = _unit(second[:, 0] - center)
        second[:, 0] = _scalp(tree, center, normals) - normals * .00032
        sides = np.concatenate((sides, second))
        # Short dark pairs outside the full sideburn look like isolated
        # ticks on the temple. Taper them into the translucent edge.
        border = _exposed(sides, center, edge)
        groups.append((sides[~border], .000139))
        fine.append((sides[border], .000102))
        guides = paths[~short]
        sparse = _isolated(guides, hero, center, edge)
        fine.append((_curve(guides[sparse], 16), .00015))
        guides = _curve(guides[~sparse], 16 if hero else 12)
        groups.append((guides, .000222 if hero else .00033))
        count = 8100 if hero else 2770
        groups.append((_children(_curve(guides, 13 if hero else 10), count, tree, center, rng), .000175 if hero else .000235))
    elif cut == "plaits":
        groups.append((paths, width))
        groups.append((_children(paths, 2160 if hero else 760, tree, center, rng), width * .60))
        groups.append((_part(tree, center, rng, 1600 if hero else 850), .000105))
    else:
        # Round changes of direction in the sparse guides before adding
        # finer hairs. This keeps loose curls from looking like bent wire.
        curls = cut == "curls"
        for _ in range(3 if curls else 1):
            paths[:, 1:-1] = .23 * (paths[:, :-2] + paths[:, 2:]) + .54 * paths[:, 1:-1]
        if cut == "cascade":
            # Tight reversals in a straight groom stick out as angular hooks
            # at the part. Discard these guides before making more from them.
            axis = _unit(np.diff(paths, axis=1))
            turns = np.sum(axis[:, 1:] * axis[:, :-1], axis=2)
            paths = paths[turns.min(axis=1) > (.85 if hero else .72)]
        samples = (30 if curls else 24) if hero else 16
        sparse = _isolated(paths, hero, center, edge)
        fine.append((_curve(paths[sparse], samples), width * .56))
        paths = paths[~sparse]
        groups.append((_curve(paths, samples), width * .88))
        count = (4750 if curls else 5600) if hero else 1280
        steps = (21 if curls else 17) if hero else 12
        groups.append((_children(_curve(paths, steps), count, tree, center, rng), width * .67))

    fine.append(_fringe(tree, center, edge, cut, rng, hero))
    batches = [_ribbons(p, w, rng, center) for p, w in groups]
    solid = sum(len(batch[0]) for batch in batches)
    solid_quads = sum(len(batch[1]) for batch in batches)
    batches.extend(_ribbons(p, w, rng, center) for p, w in fine if len(p))
    total = 0
    for batch, faces, *_ in batches:
        faces += total
        total += len(batch)
    return solid, solid_quads, map(np.concatenate, zip(*batches, strict=True))


def _groom(body, cut, color, quality, rng, center, radius, engine):
    with np.load(Path(__file__).parent / "grooms" / (cut + ".npz")) as archive:
        raw = archive["paths"].astype("f")
    raw = raw[np.linalg.norm(np.diff(raw, axis=1), axis=2).sum(axis=1) > 30]
    hero = quality == "hero"
    fraction, steps, width, columns = {
        "hero": (1.0, 25, .000245, 160),
        "game": (.42, 13, .00042, 120),
    }[quality]
    subset = rng.choice(len(raw), round(len(raw) * fraction), replace=False)
    samples = np.linspace(0, raw.shape[1] - 1, min(raw.shape[1], steps)).round().astype(int)
    ears = _group(body, "ears")
    paths, arc, tree = _fit(body, raw[subset][:, samples], center, radius, ears, rng)
    roots = _unit(paths[:, 0] - center)
    edge = _hairline(roots, ears, center, columns)
    solid, solid_quads, batches = _locks(cut, paths, arc, edge, tree, center, rng, hero, width)
    ribbon, quads, t, gain, swing = batches
    cover, cap = _undercoat(tree, center, edge, cut == "plaits")
    xyz = np.vstack((ribbon, cover))
    faces = np.vstack((quads, cap + len(ribbon))).astype("i")
    mesh = bpy.data.meshes.new("WASD_hair_" + cut)
    mesh.vertices.add(len(xyz))
    mesh.vertices.foreach_set("co", xyz.astype("f").ravel())
    mesh.loops.add(faces.size)
    mesh.loops.foreach_set("vertex_index", faces.ravel())
    mesh.polygons.add(len(faces))
    mesh.polygons.foreach_set("loop_start", np.arange(0, faces.size, 4, dtype="i"))
    mesh.update(calc_edges=True)
    mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), bool))

    uv = np.full((len(xyz), 2), 0.5, "f")
    uv[:len(ribbon), 0] = np.tile((0, 1), t.size)
    uv[:len(ribbon), 1] = np.repeat(t, 2)
    color = np.asarray(color)
    dye = np.where(color < 0.04045, color / 12.92, ((color + 0.055) / 1.055) ** 2.4)
    hair = bpy.data.objects.new(body.name + ".hair_" + cut, mesh)
    body.users_collection[0].objects.link(hair)
    hair.parent = body.parent
    hair.modifiers.new("Armature", "ARMATURE").object = body.parent
    prefix = "WASD_hair_fibers_silk_" if engine == "unreal" else "WASD_hair_fibers_"
    _pigment(hair, uv, t[:solid // 2], dye, gain[:solid], prefix + cut, engine)
    _wisps(hair, uv[solid:len(ribbon)], color, gain[solid:])
    indices = np.zeros(len(faces), "i")
    indices[solid_quads:len(quads)] = 1
    indices[len(quads):] = 2
    coords = uv[faces]
    coords[-len(cap):] = _roots(hair, columns, len(cap), color, rng)
    mesh.polygons.foreach_set("material_index", indices)
    mesh.uv_layers.new().data.foreach_set("uv", coords.ravel())
    swing = np.pad(swing, (0, len(cover)))
    if engine == "godot":
        # Half a million strand vertices would store every sway shape in full. WASD Materials moves
        # them by this share instead. The glTF exporter flips V.
        share = np.stack((swing, np.ones_like(swing)), axis=1)
        mesh.uv_layers.new(name="WASD_Sway", do_init=False).data.foreach_set("uv", share[faces].astype("f").ravel())
        mesh.uv_layers.active_index = 0
        swing = np.zeros_like(swing)
    return hair, xyz, swing


def _cards(body, hair, cut, color, quality, center, radius):
    xyz = _coords(hair)
    rel = (xyz - center) / radius
    # Preserve the artist's volume on the portrait cards. Ease the closely
    # fitted system cuts away from the crown and soften their scalp edges.
    if cut not in ("daisy", "sweep", "braided_bun"):
        lift = _smooth(rel[:, 2] + 0.18)
        xyz += _unit(rel) * (0.008 * lift[:, None])
    if cut in ("braided_bun", "short01", "short02", "long01"):
        # Tuck open perimeter edges at the temples into the scalp.
        indices = np.empty(len(hair.data.loops), "i")
        hair.data.loops.foreach_get("edge_index", indices)
        boundary = np.bincount(indices, minlength=len(hair.data.edges)) == 1
        tree = _head_tree(body)
        for i in {v for edge in hair.data.edges if boundary[edge.index] for v in edge.vertices}:
            if rel[i, 2] < -0.24 or rel[i, 1] > 0.45:
                continue
            hit, normal, _, distance = tree.find_nearest(xyz[i])
            if distance < 0.009:
                xyz[i] = hit - normal * 0.00025
    if cut == "afro01" and quality != "hero":
        # The plainer necks would cover the ends of its lowest cards here and there. A crowd's neck has the fewest
        # points, so that its skin lies farthest from the body's.
        off = {"game": .0025, "crowd": .007}[quality]
        tree = _head_tree(body)
        for i in np.flatnonzero(rel[:, 2] < -0.2):
            hit, normal, _, _ = tree.find_nearest(xyz[i])
            if (Vector(xyz[i]) - hit).dot(normal) < off:
                xyz[i] = hit + normal * off
    hair.data.vertices.foreach_set("co", xyz.ravel())
    if cut == "afro01":
        # Its cards lean every way. Light them as one round mass, or those that face down show as dark dashes.
        hair.data.normals_split_custom_set_from_vertices(_unit(rel))
    image = _tint(hair, color, {"crowd": 512, "game": 1024, "hero": 2048}[quality], cut=cut)
    name = body.name + ".hair_" + cut
    hair.name = name
    if cut.startswith(("afro", "braid")):
        name += "_curly"
    normal = hair.active_material.node_tree.nodes.get("normalmapTexture")
    relief = normal.image if normal and quality != "crowd" else None
    _material(hair, name, image, 0.34, normal=relief)
    whole = _smooth((np.linalg.norm(rel, axis=1) - 0.93) / 0.15)
    if cut == "afro01":
        # It thins out toward the scalp. A slender neck lies as deep, though the hair on it is as thick as above.
        whole = np.maximum(whole, _smooth(rel[:, 1] / 0.25) * _smooth((0.2 - rel[:, 2]) / 0.3))
    _colors(hair.data, 1, 0.14 + 0.86 * whole)
    return hair, xyz, _smooth((0.25 - rel[:, 2]) / 2.6)


def _rig(hair, xyz, swing, quality):
    """Keep the roots locked to the skull. Long ends follow the upper trunk."""
    rig = hair.parent
    neck = rig.data.bones["neck_01"]
    z = xyz[:, 2]
    follow = _smooth((neck.tail_local.z - z) / (neck.length * 1.23))
    trunk = _smooth((neck.head_local.z - z) / (neck.length * 1.46))
    # Quantize the blend for bulk assignment with Blender's vertex group API.
    hair.vertex_groups.clear()
    shoulder = np.rint(trunk * 64).astype(int)
    skull = np.rint((1 - follow) * 64).astype(int)
    for name, units in [("head", skull), ("neck_01", 64 - skull - shoulder), ("spine_03", shoulder)]:
        group = hair.vertex_groups.new(name=name)
        for value in np.unique(units):
            if value > 0:
                group.add(np.flatnonzero(units == value).tolist(), value / 64, "REPLACE")
    if quality == "crowd" or swing.max() < 0.06:
        return
    hair.shape_key_add(name="Basis", from_mix=False)
    for key, vector in [("Left", (0.043, 0, 0.004)), ("Right", (-0.043, 0, 0.004)), ("Back", (0, 0.04, 0.011))]:
        shape = hair.shape_key_add(name="WASD_Hair_" + key, from_mix=False)
        shape.value = 0.0
        target = xyz + swing[:, None] * vector
        shape.data.foreach_set("co", target.astype("f").ravel())


def style(body, hair, *, cut, color, seed, quality, engine="godot"):
    """Build a skinned combed groom or dress an existing MakeHuman hair object."""
    scalp = _group(body, "scalp")
    low, high = scalp.min(axis=0), scalp.max(axis=0)
    radius = (high - low) * (0.5, 0.55, 0.54)
    center = high - radius
    if hair is None:
        rng = np.random.default_rng(seed % (1 << 64))
        hair, xyz, swing = _groom(body, cut, color, quality, rng, center, radius, engine)
    else:
        hair, xyz, swing = _cards(body, hair, cut, color, quality, center, radius)
    _rig(hair, xyz, swing, quality)
    return hair
