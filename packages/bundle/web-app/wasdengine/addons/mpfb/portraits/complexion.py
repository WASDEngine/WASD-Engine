"""Fit scan relief to an HM08 head and bake the individual's game materials."""

from pathlib import Path

import bmesh
import bpy
from io_scene_gltf2.blender.imp.pbrMetallicRoughness import get_settings_group
import numpy as np


# Iris base colors in sRGB, before the outer ring, pupil and amber fibers.
IRISES = {
    "brown": (.359, .236, .152),
    "dark": (.297, .189, .135),
    "hazel": (.39, .336, .234),
    "green": (.316, .407, .342),
    "blue": (.313, .473, .585),
    "gray": (.438, .487, .515),
}


def _ease(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _sample(image, x, y):
    """Bilinear samples with the origin at the center of the first texel."""
    x = np.clip(x, 0, image.shape[1] - 1.001)
    y = np.clip(y, 0, image.shape[0] - 1.001)
    i, j = x.astype("i"), y.astype("i")
    dx, dy = x - i.astype("f"), y - j.astype("f")
    if image.ndim == 3:
        dx, dy = dx[..., None], dy[..., None]
    a = image[j, i] * (1 - dx) + image[j, i + 1] * dx
    b = image[j + 1, i] * (1 - dx) + image[j + 1, i + 1] * dx
    return a * (1 - dy) + b * dy


def _scan(profile, channel):
    with np.load(Path(__file__).parent / "scan" / (profile + ".npz"), allow_pickle=False) as data:
        return data[channel].astype("f")


def _points(mesh):
    coords = np.empty((len(mesh.vertices), 3), "f")
    mesh.vertices.foreach_get("co", coords.ravel())
    return coords


def _frame(body):
    points = _points(body.data)
    # HM08 reserves 72 points per orbital helper for fitting both eye assets.
    centers = points[14598:14742].reshape(2, 72, 3).mean(axis=1)
    # One unit of the frontal scan is 1/62 of the distance between the eyes.
    unit = np.linalg.norm(centers[0] - centers[1]) / 62
    return (points - np.mean(centers, axis=0)) / unit, unit


def _register(x, y, z, landmarks):
    """Register the scan at the eye line, nose base, mouth and chin. Preserve the moving features."""
    nose, lip, chin = landmarks[[317, 474, 787], 2]
    height = np.interp(z, [chin, lip, nose, 0, 95], [855, 662, 574, 407, 27]).astype("f")
    width = 416 + 4.08 * x
    mask = _ease(np.abs(x), 64, 48) * _ease(y, 37, 4) * _ease(z, 74, 45) * _ease(z, chin + 3, lip - 18)
    mask *= _ease(((np.abs(x) - 31) / 22)**2 + ((z - 6) / 19)**2, .9, 1.65)
    mask *= _ease((x / 29)**2 + ((z - lip) / 15)**2, .78, 1.32)
    mask *= _ease((x / 18)**2 + ((z - nose) / 8)**2, .8, 1.5)
    return width, height, mask


def sculpt(body, scan):
    """Blend registered depth into the visible cheeks, bridge and forehead before rig and garment fitting."""
    if not scan:
        return
    local, unit = _frame(body)
    x, y, z = local[:13380].T
    u, v, mask = _register(x, y, z, local)
    depth = _sample(_scan(scan, "depth"), u / 2, v / 2) / 64
    # Ignore occluded parts of the donor. Limit changes to about 2 mm.
    residual = depth - y
    weight = mask * _ease(np.abs(residual), 16, 6)
    delta = np.tanh(residual / 5) * weight * 2
    points = _points(body.data)
    points[:len(delta), 1] += delta * unit
    body.data.vertices.foreach_set("co", points.ravel())
    body.data.update()


def _image(tree, name, rgb, linear=False):
    height, width = rgb.shape[:2]
    image = bpy.data.images.new(name, width, height, alpha=False, is_data=linear)
    rgba = np.ones((height, width, 4), "f")
    rgba[..., :3] = np.clip(rgb, 0, 1)
    image.pixels.foreach_set(rgba.ravel())
    image.update()
    image.pack()
    node = tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    return node.outputs["Color"]


def _material(obj, name, rgb, roughness):
    # Never recolor an MPFB image in place: another person can share its datablock.
    previous = obj.data.materials[0]
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    obj.data.materials[0] = material
    if previous.users == 0 and previous.name == obj.name + ".body":
        bpy.data.materials.remove(previous)
        material.name = name
    tree = material.node_tree
    inputs = tree.nodes["Principled BSDF"].inputs
    tree.links.new(_image(tree, name + "_albedo", rgb), inputs["Base Color"])
    inputs["Roughness"].default_value = roughness
    return tree, inputs


def _pbr(tree, inputs, name, relief, orm):
    normal = tree.nodes.new("ShaderNodeNormalMap")
    tree.links.new(_image(tree, name + "_normal", relief, True), normal.inputs["Color"])
    tree.links.new(normal.outputs["Normal"], inputs["Normal"])
    channels = tree.nodes.new("ShaderNodeSeparateColor")
    tree.links.new(_image(tree, name + "_orm", orm, True), channels.inputs["Color"])
    tree.links.new(channels.outputs["Green"], inputs["Roughness"])
    tree.links.new(channels.outputs["Blue"], inputs["Metallic"])
    output = tree.nodes.new("ShaderNodeGroup")
    output.node_tree = get_settings_group()
    tree.links.new(channels.outputs["Red"], output.inputs["Occlusion"])


# A regular MakeHuman skin uses less than a tenth of its width between the eyes. Give the
# face a separate tile. The 4% margin samples the original skin on both sides of the seam.
_ORIGIN = np.array([.699, .341], "f")
_SPAN = .284


def _atlas(mesh, side, points):
    """Move whole polygons to the face tile and interpolate head coordinates at its texels."""
    layer = mesh.uv_layers.active.data
    uv = np.empty((len(layer), 2), "f")
    layer.foreach_get("uv", uv.ravel())
    tile = (uv - _ORIGIN) / _SPAN
    inside = np.all((tile > .04) & (tile < .96), axis=1)
    loops = np.empty(len(layer), "i")
    mesh.loops.foreach_get("vertex_index", loops)
    inside &= loops < 13380
    starts = np.empty(len(mesh.polygons), "i")
    mesh.polygons.foreach_get("loop_start", starts)
    faces = np.logical_and.reduceat(inside, starts)
    select = np.repeat(faces, np.diff(starts, append=len(layer)))
    uv[select] = tile[select] + (1, 0)
    uv[:, 0] *= .5
    layer.foreach_set("uv", uv.ravel())

    triangles = np.empty((len(mesh.loop_triangles), 3), "i")
    mesh.loop_triangles.foreach_get("loops", triangles.ravel())
    triangles = triangles[select[triangles[:, 0]]]
    pixels = tile * side - .5
    xyz = np.zeros((side, side, 3), "f")
    xyz[..., 1] = 100  # outside the scan
    # Project one batch at a time to bound temporary memory on 4K faces.
    for start in range(0, len(triangles), 256):
        batch = triangles[start:start + 256]
        uv_tri = pixels[batch]
        origin = np.ceil(uv_tri.min(1)).astype("i")
        w, h = (np.floor(uv_tri.max(1)).astype("i") - origin + 1).T
        counts = w * h
        ids = np.repeat(np.arange(len(batch)), counts)
        offset = np.arange(len(ids)) - np.repeat(np.cumsum(counts) - counts, counts)
        x, y = origin[ids].T
        x, y = x + offset % w[ids], y + offset // w[ids]
        a, b, c = uv_tri.transpose(1, 2, 0)
        bx, by = b - a
        cx, cy = c - a
        det = bx * cy - by * cx
        dx, dy = x.astype("f") - a[0, ids], y.astype("f") - a[1, ids]
        denom = np.where(np.abs(det) > 1.e-7, det, np.nan)[ids]
        v = (dx * cy[ids] - dy * cx[ids]) / denom
        u = (dy * bx[ids] - dx * by[ids]) / denom
        weights = np.stack([1 - v - u, v, u], axis=1)
        keep = np.all(weights >= -1.e-5, axis=1)
        xyz[y[keep], x[keep]] = np.einsum("ij,ijk->ik", weights[keep], points[loops[batch[ids[keep]]]])
    return xyz


def _skin_source(body, rng):
    tree = body.data.materials[0].node_tree
    image = next((node.image for node in tree.nodes if node.type == "TEX_IMAGE" and node.image), None)
    if image is None:
        raise ValueError("Use a MakeHuman skin with a diffuse texture, such as young_asian_female.")
    raw = np.empty((image.size[1], image.size[0], 4), "f")
    image.pixels.foreach_get(raw.ravel())
    color = raw[:, :, :3]
    # Correct the exposure of each source against a forehead sample.
    h, w = color.shape[:2]
    sample = color[int(.46 * h):int(.506 * h), int(.785 * w):int(.812 * w)]
    median = np.median(sample, axis=(0, 1))
    fair = _ease(median[1], .23, .69)
    light = np.array([.73, .555, .463], "f")
    deep = np.array([.437, .291, .223], "f")
    target = (1 - fair) * deep + fair * light
    warmth = rng.uniform(-.026, .026)
    target += np.array([warmth, 0, -warmth], "f") + rng.uniform(-.047, .034)
    color += (target - median) * .84
    return color


def _tile(source, side, origin, span):
    x = (np.arange(side, dtype="f") + .5) / side * span
    return _sample(source, (origin[0] + x) * source.shape[1] - .5, (origin[1] + x[:, None]) * source.shape[0] - .5)


def _cheek_fold(a, z, landmarks):
    """Distance to the line running from the nose wing past the corner of the mouth."""
    nose, lip = landmarks[7102], landmarks[7192]
    t = (z - nose[2]) / (lip[2] - nose[2])
    arc = a - nose[0] - (lip[0] - nose[0]) * t - 6 * np.sin(1.87 * t)
    return arc, _ease(t, -.1, .25) * _ease(t, 1.42, .75)


def _fold_masks(mesh, local):
    """Godot reads smile and frown weights in UV2. Keep the material UVs active."""
    x, y, z = local.T
    a = np.abs(x)
    front = _ease(y, 22, 0) * _ease(a, 65, 48)
    cheek, length = _cheek_fold(a, z, local)
    under_eye = z + 12 - .017 * (a - 30)**2
    smile = np.maximum(length * np.exp(-(cheek / 4.1)**2),
                       .84 * np.exp(-((a - 36) / 14)**2 - (under_eye / 3.3)**2))
    brow = a - 4.2 - .14 * (z - 15)
    chin = z - local[492, 2] + 1.5 - .009 * x**2
    frown = np.maximum(np.exp(-((z - 15) / 12)**2 - (brow / 3.5)**2),
                       .83 * np.exp(-(x / 16)**2 - (chin / 4.3)**2))

    # The glTF exporter flips V. Unused points must arrive at (0, 0).
    masks = np.stack((front * smile, front * frown), axis=1)
    masks[masks < .01] = 0
    masks[:, 1] = 1 - masks[:, 1]
    indices = np.empty(len(mesh.loops), "i")
    mesh.loops.foreach_get("vertex_index", indices)
    layers = mesh.uv_layers
    layer = layers.new(name="WASD_Expression_Folds", do_init=False)
    layer.data.foreach_set("uv", masks[indices].ravel())
    layers.active_index = 0
    layers[0].active_render = True


def _creases(x, z, landmarks, flush):
    """Shallow permanent creases, following each wearer's brow, canthus and nasolabial fold."""
    a = np.abs(x)
    grain = .21 * flush
    forehead = _ease(a, 45, 23)
    lines = np.zeros_like(x)
    for level, curve, depth in ((31, .0017, .78), (37, .0031, 1), (45, .0025, .64)):
        arc = z - level + curve * x**2 + .86 * np.sin(x * .155 + level) + grain
        lines += depth * forehead * np.exp(-(arc / .54)**2)
    corner = a - landmarks[6805, 0]
    temple = _ease(corner, 0, 5) * _ease(corner, 18, 9)
    for incline in (-.52, -.11, .29):
        arc = z - landmarks[6805, 2] - (3 + corner) * incline + grain
        lines += temple * np.exp(-(arc / .45)**2)
    cheek, length = _cheek_fold(a, z, landmarks)
    lines += length * np.exp(-((cheek + grain) / 1.08)**2)
    return lines * np.clip(1 - .28 * flush, .2, 1.35)


def _face(rgb, orm, xyz, landmarks, scan, age, makeup, rng):
    """Bake pigment and regional reflectance in face space so they follow individual proportions."""
    active = xyz[..., 1] < 42
    x, y, z = xyz[active].T
    a = np.abs(x)
    u, v, mask = _register(x, y, z, landmarks)
    skin = rgb[active]
    lip_z = landmarks[474, 2]
    eye = ((a - 31) / 16)**2 + ((z - 2) / 8)**2
    lid = np.exp(-eye * .72) * _ease(z, -2, 4)
    blush = np.exp(-((a - 38) / 20)**2 - ((z + 24) / 16)**2)
    bridge = np.exp(-(x / 13)**2 - ((z + 24) / 26)**2)
    lip = _ease((x / landmarks[7192, 0])**2 + ((z - lip_z) / 10)**2, 1.12, .26)
    front = _ease(y, 27, 7)
    lip *= front
    if scan:
        pigment = _sample(_scan(scan, "color"), u, v)
        # Suppress holes and the photographed eye and lip borders. The soft profile attenuates stubble.
        mask *= _ease(pigment.min(1), 12, 55)
        if scan == "soft":
            mask *= 1 - .81 * _ease(v + .24 * np.abs(u - 416), 525, 638)
        skin += (pigment - 120) * mask[:, None] * (.00065 + skin * .00136)

    # Several source photographs have a dark crease painted all around
    # the orbit. Soften it toward the wearer's own upper cheek tone.
    cheek = skin[(a > 23) & (a < 42) & (z < -19) & (z > -27)]
    if len(cheek):
        orbit = front * np.exp(-.72 * (((a - 31) / 17)**2 + ((z + 2) / 10)**2))
        skin += (np.median(cheek, axis=0) - skin) * (.48 * orbit[:, None])

    # The fields live on the head in millimeters, so freckles and vessels
    # remain in place across texture budgets, outfits and expression poses.
    def mottling(period):
        samples = rng.standard_normal((256, 256), dtype="f")
        return _sample(samples, 128 + x / period, 128 + z / period)

    detail = front * _ease(z, -110, -95) * _ease(z, 82, 61)
    flush = mottling(4.2) + .63 * mottling(1.65)
    flecks = _ease(mottling(1.12), 1.16, 2.55)
    density = np.exp(-((z + 21) / 19)**2) + .24 * _ease(age, 21, 63)
    spots = rng.uniform(.07, .23) * density * flecks
    if age > 32:
        folds = _creases(x, z, landmarks, flush)
        skin *= 1 - (.19 * _ease(age, 32, 76) * detail * folds)[:, None]
    skin += (flush * detail)[:, None] * np.array([.003, -.008, -.009], "f")
    skin *= 1 - (spots * detail)[:, None] * np.array([.61, 1, .94], "f")
    skin += ((blush + .36 * bridge) * front * (.45 + makeup))[:, None] * np.array([.037, -.023, -.015], "f")
    skin *= 1 - (lid * front * (.042 + .29 * makeup))[:, None] * np.array([.85, 1.1, 1.06], "f")
    skin *= 1 - lip[:, None] * (.036 + makeup * .36) * np.array([.14, .96, .56], "f")
    skin[:, 0] += lip * (.013 + makeup * .026)
    # Break up large highlights. Pigment, pore relief and roughness share a seed.
    pores = rng.standard_normal(len(x), dtype="f")
    skin += (pores * detail * .009)[:, None]
    rgb[active] = skin
    rough = (.542 + .03 * _ease(age, 40, 80) + .026 * flush * detail
             - front * (.096 * bridge + .132 * lip + .061 * np.exp(-((z - 29) / 30)**2)))
    orm[..., 1][active] = np.clip(rough + pores * detail * .041, .29, .72)
    orm[..., 0][active] *= 1 - front * (.16 * np.exp(-eye) + .14 * np.exp(-((z - lip_z) / 1.7)**2) * lip)


def _skin(body, scan, size, seed, age, makeup, crowd):
    rng = np.random.default_rng(seed)
    source = _skin_source(body, rng)
    side = size if crowd else size // 2
    rgb = np.empty((side, size, 3), "f")
    rgb[:, :side] = _tile(source, side, (0, 0), 1)
    name = body.name + ".body"
    if crowd:
        _material(body, name, rgb, .54)
        return

    orm = np.empty_like(rgb)
    orm[:] = (1, .54, 0)
    local, _ = _frame(body)
    xyz = _atlas(body.data, side, local)
    if body.get("wasd_engine") == "godot":
        _fold_masks(body.data, local)
        name += "_wasd_folds"
    rgb[:, side:] = _tile(source, side, _ORIGIN, _SPAN)
    _face(rgb[:, side:], orm[:, side:], xyz, local, scan, age, makeup, rng)

    # A short baseline catches pores and a longer one the creases already in the skin map.
    light = rgb @ np.array([.3, .55, .15], "f")
    relief = np.ones_like(rgb)
    for axis in (0, 1):
        slope = np.roll(light, 1, axis) - np.roll(light, -1, axis)
        slope += .35 * (np.roll(light, 3, axis) - np.roll(light, -3, axis))
        relief[..., 1 - axis] = np.clip(slope * 1.53, -.23, .23)
    relief /= np.linalg.norm(relief, axis=2, keepdims=True)
    relief *= .5
    relief += .5
    cavity = light - sum(np.roll(light, step, axis) for step in (-4, 4) for axis in (0, 1)) / 4
    orm[..., 0] *= np.clip(1 + cavity * 1.75, .43, 1)
    tree, inputs = _material(body, name, rgb, .54)
    _pbr(tree, inputs, name, relief, orm)


def _iris(side, base, rng):
    # Each iris has its own branching radial fibers. Interpolate cyclic noise around
    # the pupil so detail is continuous across atan2's seam.
    axis = ((np.arange(side, dtype="f") + .5) / side - .5) * 6
    x, y = np.meshgrid(axis, axis)
    r = np.hypot(x, y)
    angle = np.arctan2(y, x) / (2 * np.pi)

    def ring(count, shift=0):
        samples = rng.standard_normal(count, dtype="f")
        return np.interp((angle + shift) * count, np.arange(count), samples, period=count).astype("f")

    fibers = ring(93, .009 * r) * .13 + ring(232, -.004 * r) * .073 + ring(312) * .057
    collarette = .56 + .035 * ring(55) + .022 * ring(160)
    spokes = _ease(r - collarette, .08, -.1)
    amber = np.array([.623, .416, .216], "f")
    pigment = base + (amber - base) * (.22 * spokes[..., None])
    pigment *= (1 + fibers + .15 * np.sin(10 * r + ring(51)) - .18 * spokes)[..., None]
    pigment *= (1 - .65 * _ease(r + .012 * ring(83), .78, .965))[..., None]
    pigment *= (1 - .27 * _ease(y, .09, .91))[..., None]
    pupil = _ease(r + .006 * ring(118), .386, .305)
    pigment += (np.array([.045, .039, .044], "f") - pigment) * pupil[..., None]
    # The sclera warms and darkens toward the corners. Leave catchlights to the renderer.
    white = np.array([.625, .615, .59], "f")
    peripheral = _ease(r, 1.0, 1.95)
    vessels = _ease(ring(154, .016 * np.sin(4 * r + ring(7))), 1.05, 2.4)
    peripheral *= 1 + .29 * vessels
    sclera = white - peripheral[..., None] * np.array([.142, .256, .218], "f")
    sclera *= (1 - .3 * _ease(y + .14 * x**2, .06, .85))[..., None]
    return pigment + (sclera - pigment) * _ease(r, .94, 1.09)[..., None]


def _eyes(body, eyes, iris, size, seed, crowd):
    mesh = eyes.data
    if not crowd:
        # In the high-poly asset each eye has a clear cornea over a recessed iris.
        # Keep one opaque, continuous surface that meets the eyelids through blinks.
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            inside = [v for v in bm.verts if v.index % 532 >= 256]
            bmesh.ops.delete(bm, geom=inside, context="VERTS")
            bm.to_mesh(mesh)
        finally:
            bm.free()
    xyz = _points(mesh)
    uv = np.zeros((len(xyz), 2), "f")
    face = _points(body.data)
    for sign in (1, -1):
        select = xyz[:, 0] * sign > 0
        pts = xyz[select][:, (0, 2)]
        diameter = np.ptp(pts[:, 0])
        mid = (pts.min(0) + pts.max(0)) * .5
        # The orbital joint sits up to 4 mm above the visible opening.
        # Align each iris with that opening to keep the neutral gaze level.
        offset = 0 if sign > 0 else 6784
        inner, outer, upper, lower = face[np.array([6850, 6805, 6785, 6828]) - offset]
        mid[0] += .36 * ((inner[0] + outer[0]) * .5 - mid[0]) - sign * diameter * .009
        mid[1] = (upper[2] + lower[2]) * .5 + diameter * .014
        # The iris and pupil rotate with the cornea. Separate tiles let the eye
        # shader shade the inner corners even on a single skinned mesh.
        uv[select] = np.clip((pts - mid) / (diameter * 1.13) + .5, .01, .99)
        if sign < 0:
            uv[select, 0] += 1
    uv[:, 0] *= .5
    indices = np.empty(len(mesh.loops), "i")
    mesh.loops.foreach_get("vertex_index", indices)
    mesh.uv_layers.active.data.foreach_set("uv", uv[indices].ravel())
    mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), bool))
    rng = np.random.default_rng(seed)
    side = min(size // 2, 512)
    tint = np.array(IRISES[iris], "f")
    rgb = np.concatenate([_iris(side, tint, rng), _iris(side, tint, rng)], axis=1)
    _material(eyes, body.name + ".eyes_" + iris, rgb, .215)


def finish(body, eyes, *, scan, iris, size, seed, age, makeup):
    """Bake an opaque skin and two corneas before building expression shapes."""
    crowd = len(eyes.data.vertices) == 96
    key = 0 if seed is None else 2 * abs(seed) + int(seed < 0)
    _skin(body, scan, size, key, age, makeup, crowd)
    _eyes(body, eyes, iris, size, key, crowd)
