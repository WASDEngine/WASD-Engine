"""Fit the licensed grooms and MakeHuman cards to a baked body in local metres."""

from pathlib import Path

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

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
    head = xyz[:, 2].max() - 0.23
    faces = [p.vertices[:] for p in body.data.polygons if p.vertices[0] < len(xyz) and xyz[p.vertices[0], 2] > head]
    return BVHTree.FromPolygons(xyz, faces)


def _colors(mesh, rgb, alpha):
    layer = mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="POINT")
    colors = np.ones((len(mesh.vertices), 4), "f")
    colors[:, :3] = rgb
    colors[:, 3] = alpha
    layer.data.foreach_set("color", colors.ravel())
    mesh.color_attributes.active_color = layer


def _material(obj, name, image=None, cutoff=None, *, undercoat=False, normal=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = False
    tree = mat.node_tree
    shader = tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = 0.76 if undercoat else 0.62
    shader.inputs["Specular IOR Level"].default_value = 0.055 if undercoat else 0.17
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
    if not undercoat:
        obj.data.materials.clear()
    obj.data.materials.append(mat)


def _texture(name, pixels):
    h, w = pixels.shape[:2]
    image = bpy.data.images.new(name, width=w, height=h, alpha=True)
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
    return np.array([tree.ray_cast(center, axis)[0][:] for axis in axes.reshape(-1, 3)]).reshape(axes.shape)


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


def _undercoat(tree, center, roots, columns, ears, parted):
    """Sample the lower envelope of the actual roots by longitude, inside the hairline."""
    angles = np.arctan2(roots[:, 1], roots[:, 0])
    index = np.round(angles * columns / (2 * np.pi)).astype(int) % columns
    floor = np.full(columns, np.pi / 2)
    np.minimum.at(floor, index, np.arcsin(np.clip(roots[:, 2], -1, 1)))
    lon = np.arange(columns) * (2 * np.pi / columns)
    floor = np.minimum(floor, (np.roll(floor, 1) + np.roll(floor, -1)) / 2)
    floor = np.maximum(floor - 0.034, _above_ears(ears, center, lon) - 0.02)
    floor = 0.50 * floor + 0.25 * (np.roll(floor, -1) + np.roll(floor, 1))
    floor += .072 * _smooth((-np.sin(lon) - .4) / .31)
    lat = np.linspace(floor, 1.564, columns // 4)
    directions = np.stack((np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)), -1).reshape(-1, 3)
    cover = _scalp(tree, center, directions)
    cover += directions * 0.00125
    cover[:columns] -= directions[:columns] * 0.00045
    if parted:
        # Let the scalp show through a narrow line between opposing roots.
        part = (np.abs(directions[:, 0]) < .002) & (directions[:, 1] < -.035)
        cover[part] -= directions[part] * .00168
    grid = np.arange(len(cover)).reshape(lat.shape)
    pairs = np.stack((grid, np.roll(grid, -1, axis=1)), axis=2)
    faces = np.concatenate((pairs[:-1], pairs[1:, :, ::-1]), axis=-1).reshape(-1, 4)
    return cover, faces


def _roots(hair, columns, count, color, rng):
    """Break up the edge of the undercoat with overlapping short, tapered hairs."""
    v, u = np.mgrid[0:512, 0:512] / 512
    path = u + 0.004 * np.sin(6 * np.pi * u + v * 22) + v * 0.066
    index = np.floor(181 * path).astype(int) % 181
    strand = np.abs((path * 181) % 1 - 0.5)
    start = rng.uniform(0.004, 0.064, 181)[index]
    taper = _smooth((v - start) / 0.06)
    rgba = np.ones((512, 512, 4), "f")
    tint = rng.uniform(.58, 1.14, 181)[index] - .42 * strand + rng.normal(0, .053, u.shape)
    rgba[..., :3] = color * tint[..., None]
    rgba[..., 3] = _smooth(4 * (taper - strand))
    _material(hair, hair.name + "_roots_curly", _texture("Roots", rgba), 0.34, undercoat=True)
    mesh = hair.data
    indices = np.zeros(len(mesh.polygons), "i")
    indices[-count:] = 1
    mesh.polygons.foreach_set("material_index", indices)
    row, col = np.divmod(np.arange(count)[:, None], columns)
    u = (col + (0, 1, 1, 0)) * 8 / columns
    v = 0.003 + (row + (0, 0, 1, 1)) / (columns // 4 - 1) * 0.96
    return np.stack((u, v), axis=2)


def _pigment(hair, uv, t, dye, gain, name, engine):
    if engine == "unreal":
        # Interchange's stock material reads the base texture. Each strand
        # follows one column of the palette, with its darker roots at v=0.
        along = np.linspace(0, 1, 64)[:, None]
        shade = np.linspace(0, 3, 128) * (0.59 + 0.50 * _smooth(along / 0.4))
        light = np.clip(shade[..., None] * dye, 0, 1)
        palette = np.ones((64, 128, 4), "f")
        palette[..., :3] = np.where(light < 0.0031308, light * 12.92, 1.055 * light ** (1 / 2.4) - 0.055)
        uv[:len(gain), 0] = np.clip(gain / 3, 0.04, 0.96) + (uv[:len(gain), 0] - 0.5) * 0.024
        uv[:, 1] = uv[:, 1] * 0.95 + 0.025
        _material(hair, name, _texture(name, palette))
    else:
        gain *= np.repeat(0.59 + 0.50 * _smooth(t / 0.4), 2)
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


def _children(paths, count, tree, center, rng, fringe=False):
    """Seat interpolated secondary hairs on skin and let their tips drift away from the guide."""
    guide = paths[rng.choice(len(paths), count)]
    roots = guide[:, 0] - center
    spread = rng.normal(size=roots.shape) * (.0025 if fringe else .002)
    if fringe:
        spread[:, 2] -= .0038
    directions = _unit(roots + spread)
    hits = _scalp(tree, center, directions)
    delta = hits - guide[:, 0] - directions * .0003
    u = np.linspace(0., 1., paths.shape[1])[None, :, None]
    bow = rng.normal(size=roots.shape) * (.0018 if fringe else .0028)
    drift = rng.normal(size=roots.shape) * (.0014 if fringe else .0028)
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


def _temples(tree, center, rng, count):
    """Lay fine swept hairs over the shoulder of the hairline, descending into sideburns."""
    u = np.linspace(0., 1., 5)
    side = rng.choice([-1., 1.], (count, 1))
    lat = rng.uniform(.07, .58, (count, 1))
    start = np.interp(lat, [.06, .25, .44, .58], [1.24, 1.11, .99, .79])
    yaw = start + rng.normal(0., .052, (count, 1)) + rng.uniform(.10, .27, (count, 1)) * u
    lat = lat + ((lat - .28) * .38 + rng.normal(0, .045, (count, 1))) * u
    axes = np.stack([side * np.sin(yaw) * np.cos(lat), -np.cos(yaw) * np.cos(lat), np.sin(lat)], -1)
    skin = _scalp(tree, center, axes)
    lift = rng.uniform(.0014, .0032, (count, 1)) * np.sin(2.3 * u)
    return skin + axes * (lift - .00018)[..., None]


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
    taper = (.04 + .96 * _smooth((1 - t) / .47)) * rng.uniform(.53, 1.23, (n, 1))
    taper *= 0.16 + 0.84 * _smooth(t / 0.26)
    offset = across * (width * taper)[..., None]
    ribbon = np.stack((paths - offset, paths + offset), axis=2).reshape(-1, 3)
    quads = np.arange(len(ribbon)).reshape(n, count, 2)[:, :-1, 0].reshape(-1, 1) + (0, 1, 3, 2)
    swing = _smooth(t) * np.clip(arc / 0.26, 0.12, 1) * _smooth(arc / 0.009)
    gain = np.repeat(rng.lognormal(0., .34, n), count * 2)
    return ribbon, quads, t.ravel(), gain, np.repeat(swing, 2)


def _locks(cut, paths, arc, roots, tree, center, rng, hero, width):
    """Group guides by length so the short hairs cost fewer triangles."""
    groups = []
    if cut == "crop":
        # Allocate most segments to the long, curved locks at the crown. A
        # three-point strip suffices on the clipped back and sides.
        short = arc[:, -1] < .015
        sides = _curve(paths[short], 3)
        sides[:, 1:, 2] -= (.0017, .0034)
        second = sides + rng.normal(0, .00083, (len(sides), 1, 3))
        normals = _unit(second[:, 0] - center)
        second[:, 0] = _scalp(tree, center, normals) - normals * .00032
        groups.append((np.concatenate((sides, second)), .000139))
        guides = paths[~short]
        groups.append((_curve(guides, 13), .000211 if hero else .00033))
        count = 2700 if hero else 1740
        groups.append((_children(_curve(guides, 10), count, tree, center, rng), .00010 if hero else .000157))
        groups.append((_temples(tree, center, rng, 1550 if hero else 920), .000093))
    else:
        groups.append((paths, width))
        if cut == "cascade":
            groups.append((_children(paths, 970 if hero else 710, tree, center, rng), .00010 if hero else .00017))
        if cut == "plaits":
            groups.append((_part(tree, center, rng, 1600 if hero else 850), .000105))

    # Follow the root sections of the actual groom with fine, short
    # flyaways that emerge from the skin ahead of the denser hairline.
    edge = (roots[:, 1] < -.40) & (roots[:, 2] < .69) & (arc[:, -1] > .018)
    if edge.any():
        tuft = _curve(paths[edge, :3], 5)
        groups.append((_children(tuft, 1650 if hero else 960, tree, center, rng, fringe=True), .000069))
    batches = [_ribbons(p, w, rng, center) for p, w in groups]
    total = 0
    for batch, faces, *_ in batches:
        faces += total
        total += len(batch)
    return map(np.concatenate, zip(*batches, strict=True))


def _groom(body, cut, color, quality, rng, center, radius, engine):
    with np.load(Path(__file__).parent / "grooms" / (cut + ".npz")) as archive:
        raw = archive["paths"].astype("f")
    raw = raw[np.linalg.norm(np.diff(raw, axis=1), axis=2).sum(axis=1) > 30]
    hero = quality == "hero"
    fraction, steps, width, columns = {
        "hero": (1.0, 25, .000245, 96),
        "game": (.42, 13, .00042, 80),
    }[quality]
    subset = rng.choice(len(raw), round(len(raw) * fraction), replace=False)
    samples = np.linspace(0, raw.shape[1] - 1, min(raw.shape[1], steps)).round().astype(int)
    ears = _group(body, "ears")
    paths, arc, tree = _fit(body, raw[subset][:, samples], center, radius, ears, rng)
    roots = _unit(paths[:, 0] - center)
    ribbon, quads, t, gain, swing = _locks(cut, paths, arc, roots, tree, center, rng, hero, width)
    cover, cap = _undercoat(tree, center, roots, columns, ears, cut == "plaits")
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
    _pigment(hair, uv, t, dye, gain, "WASD_hair_fibers_" + cut, engine)
    coords = uv[faces]
    coords[-len(cap):] = _roots(hair, columns, len(cap), color, rng)
    mesh.uv_layers.new().data.foreach_set("uv", coords.ravel())
    return hair, xyz, np.pad(swing, (0, len(cover)))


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
    hair.data.vertices.foreach_set("co", xyz.ravel())
    image = _tint(hair, color, {"crowd": 512, "game": 1024, "hero": 2048}[quality], cut=cut)
    name = body.name + ".hair_" + cut
    hair.name = name
    if cut.startswith(("afro", "braid")):
        name += "_curly"
    normal = hair.active_material.node_tree.nodes.get("normalmapTexture")
    relief = normal.image if normal and quality != "crowd" else None
    _material(hair, name, image, 0.34, normal=relief)
    _colors(hair.data, 1, 0.14 + 0.86 * _smooth((np.linalg.norm(rel, axis=1) - 0.93) / 0.15))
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
