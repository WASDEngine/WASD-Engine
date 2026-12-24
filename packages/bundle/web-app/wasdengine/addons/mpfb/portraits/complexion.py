"""Fit scan relief to an HM08 head and bake the individual's game materials."""

from pathlib import Path
from tempfile import TemporaryDirectory

import bpy
from io_scene_gltf2.blender.imp.pbrMetallicRoughness import get_settings_group
import numpy as np

from . import design, follicles, joints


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
    rgba = np.empty((height, width, 4), "f")
    np.clip(rgb, 0, 1, out=rgba[..., :3])
    rgba[..., 3] = 1
    image.pixels.foreach_set(rgba.ravel())
    del rgba
    image.update()
    # Only encode full-resolution pigment as a photograph. Normal and
    # packed data maps need exact values in all three channels.
    if not linear and width >= design.MAPS["hero"]:
        with TemporaryDirectory() as folder:
            image.file_format = "JPEG"
            image.filepath_raw = str(Path(folder) / "skin.jpg")
            image.save(quality=96)
            image.pack()
            image.filepath_raw = ""
    else:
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


# The game tier enlarges the head into its own tile. The 8K skin can shade the
# face at native UVs without sacrificing any of the body's texel density.
_ORIGIN = np.array([.699, .341], "f")
_SPAN = .284
_LUMA = np.array([.3, .55, .15], "f")


def _atlas(mesh, side, points, native_origin=None):
    """Project head coordinates into a face tile or a window of the original skin."""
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
    if native_origin is None:
        uv[select] = tile[select] + (1, 0)
        uv[:, 0] *= .5
        layer.foreach_set("uv", uv.ravel())
        pixels = tile * side - .5
    else:
        pixels = uv * design.BAKE - native_origin - .5

    triangles = np.empty((len(mesh.loop_triangles), 3), "i")
    mesh.loop_triangles.foreach_get("loops", triangles.ravel())
    triangles = triangles[select[triangles[:, 0]]]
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


def _even_pigment(color):
    """Separate the wearer's broad complexion from small, uneven dye patches."""
    # Filter at the source resolution before the 8K expansion. Two box passes
    # give a triangular kernel. Replicate the border so UV edges never wrap.
    nearby = color
    for _ in range(2):
        for axis in (0, 1):
            radius = max(1, round(color.shape[axis] * .007))
            width = 2 * radius + 1
            pad = [(0, 0)] * 3
            pad[axis] = (radius + 1, radius)
            total = np.pad(nearby, pad, mode="edge")
            np.cumsum(total, axis=axis, out=total)
            rows = total.swapaxes(0, axis)
            nearby = ((rows[width:] - rows[:-width]) / width).swapaxes(0, axis)

    # Keep the lips, brows, deep creases and UV boundaries sharp. Retain
    # more local light and dark detail than variation in hue.
    delta = color - nearby
    blend = _ease(np.max(np.abs(delta), axis=2), .125, .045)
    color -= blend[..., None] * (.84 * delta - .24 * (delta @ _LUMA)[..., None])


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
    light = np.array([.625, .453, .376], "f")
    deep = np.array([.417, .285, .235], "f")
    target = (1 - fair) * deep + fair * light
    warmth = rng.uniform(-.026, .026)
    target += np.array([warmth, 0, -warmth], "f") + rng.uniform(-.047, .034)
    _even_pigment(color)
    # A shift that darkens the skin would leave the inside of the mouth a pure red. Give it the color of the gums.
    # A fingertip lies beside the upper part of its place in the map.
    for low, high, left in ((.006, .1175, .752), (.1175, .143, .764)):
        mouth = color[int(low * h):int(high * h), int(left * w):int(.931 * w)]
        mouth *= np.array([.41, .125, .13], "f") / np.median(mouth, axis=(0, 1))
        mouth -= (target - median) * .84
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


def _specks(x, z, pitch, rng):
    """A sparse scattering of pigment spots in millimeters, stable between texture sizes."""
    # Give each cell a different spot with its own offset and radius. Taper the
    # edge to zero before the cell boundary so there is no repeating square grid.
    grid = rng.random((256, 256, 4), dtype="f")
    u, v = x / pitch, z / pitch
    i, j = np.floor(u).astype("i"), np.floor(v).astype("i")
    dx, dz, radius, strength = grid[j % 256, i % 256].T
    xoff = u - i.astype("f") - .31 - .38 * dx
    zoff = v - j.astype("f") - .31 - .38 * dz
    dist = (xoff**2 + zoff**2) / (.08 + .22 * radius)**2
    return _ease(dist, 1, .06) * strength**3


def _lip_relief(x, z, landmarks, rng):
    """Fine grooves fan out from the lip opening, thinning near the mouth corners."""
    relative = x / landmarks[7192, 0]
    height = landmarks[474, 2] - landmarks[492, 2]
    mid = landmarks[474, 2] + relative**2 * (landmarks[7192, 2] - landmarks[474, 2])
    t = (z - mid) / max(height, 5)
    upper = .66 + .17 * np.exp(-((np.abs(relative) - .28) / .20)**2)
    thickness = np.where(t > 0, upper, .98)
    lip = _ease(relative**2 + (t / thickness)**2, 1.15, .56)
    path = x * (1 + .12 * t) + .22 * np.sin(2.7 * x + 4.1 * t)
    lines = _sample(rng.standard_normal((32, 256), dtype="f"), 128 + path * 2, 16 + t * 1.8)
    return lip, t, lip * _ease(lines, .1, 1.22)


def _face(rgb, orm, xyz, landmarks, scan, age, makeup, rng):
    """Bake head-space pigment, surface relief and oil distribution at rest."""
    active = xyz[..., 1] < 27
    x, y, z = xyz[active].T
    a = np.abs(x)
    skin = rgb[active]
    front = _ease(y, 27, 7)
    detail = front * _ease(z, -125, -97) * _ease(z, 82, 61)
    # Match the flush to the unpainted skin. Sample the wearer's cheeks
    # before laying down scanned pigment.
    sample = skin[(a > 22) & (a < 44) & (z < -18) & (z > -28)]
    if not len(sample):
        sample = skin
    tone = np.median(sample, axis=0)
    fair = _ease(tone[1], .28, .51)
    if scan:
        u, v, mask = _register(x, y, z, landmarks)
        pigment = _sample(_scan(scan, "color"), u, v)
        # Exclude holes and the photographed eyes, lips and nostrils. Preserve
        # individual coloring, attenuating stubble for the soft profile.
        mask *= front * _ease(pigment.min(1), 12, 55)
        if scan == "soft":
            mask *= 1 - .81 * _ease(v + .24 * np.abs(u - 416), 525, 638)
        # Transfer bounded light and dark detail. The donor's skin color
        # and its capillary pattern would stack with the fitted complexion.
        contrast = .045 * np.tanh((pigment @ _LUMA - 120) / 28)
        skin *= 1 + (contrast * mask)[:, None]

    # Keep the texture's real surface variation separate from our freckles.
    height = rgb @ _LUMA
    height[active] = skin @ _LUMA

    def field(period):
        grid = rng.standard_normal((512, 512), dtype="f")
        return _sample(grid, 256 + (x + .12 * y) / period, 256 + z / period)

    # Keep fine variation in roughness, pore relief and the contours of
    # creases. Blood flow gives the cheeks broad, smooth warmth.
    flush = field(4.2) + .59 * field(1.65)
    grain = field(.38)
    cheek = np.exp(-((a - 38) / 19)**2 - ((z + 23) / 16)**2)
    nose = np.exp(-(x / 12)**2 - ((z + 24) / 25)**2)
    brow = np.exp(-(x / 39)**2 - ((z - 33) / 17)**2)
    eye = ((a - 31) / 16)**2 + ((z - 2) / 8)**2
    lid = np.exp(-eye * .72) * _ease(z, -2, 4)
    lip, lip_y, grooves = _lip_relief(x, z, landmarks, rng)
    lip *= front
    grooves *= front
    exposed = detail * (1 - lip) * _ease(eye, .47, 2.1)
    specks = _specks(x + .36 * flush, z + .16 * grain, 3.1, rng)
    specks += .69 * _specks(z, x + .16 * y, 1.75, rng)
    density = np.exp(-((z + 20) / 15)**2) + .17 + .27 * _ease(age, 21, 63)
    spots = rng.uniform(.025, .084) * density * exposed * specks
    skin *= 1 - spots[:, None] * np.array([.94, 1, 1.04], "f")
    flush_strength = .41 + .59 * fair
    blush = (cheek + .38 * nose) * front * (.15 + .8 * makeup) * flush_strength
    skin += blush[:, None] * np.array([.022, -.019, -.012], "f")

    # Soften the baked shadow on the source skin to let the game's light
    # reach the orbit. Fit the trough to the individual's lower lid.
    distance = ((a - 31) / 17)**2 + ((z + 1.5) / 11.5)**2
    orbit = front * _ease(distance, 2.65, .14)
    skin += (tone - skin) * (.91 * orbit[:, None])
    arc = z - landmarks[6828, 2] + 4.2 - .016 * (a - 30)**2
    trough = front * np.exp(-((a - 28) / 15)**2 - (arc / 4.9)**2)
    fold = trough * np.exp(-((arc + .28 * flush) / .72)**2)
    skin *= 1 - (lid * front * (.012 + .13 * makeup))[:, None] * np.array([.85, 1.1, 1.06], "f")
    skin *= 1 - trough[:, None] * np.array([.031, .049, .026], "f")
    if age > 32:
        fold += 2 * _ease(age, 32, 76) * detail * _creases(x, z, landmarks, flush)

    # Follow the actual lid margins across both eyes. The inner corner and
    # waterline are warmer and smoother than the skin below the lash roots.
    wet = np.zeros_like(x)
    for side, offset in ((1, 0), (-1, 6784)):
        lower = landmarks[follicles.LOWER - offset]
        upper = landmarks[follicles.UPPER - offset]
        along = side * x
        u = (along - side * lower[0, 0]) / abs(lower[-1, 0] - lower[0, 0])
        region = (u > -.1) & (u < 1.06) & (np.abs(z) < 12) & (y < 0)
        t = u[region]
        rim = z[region] - np.interp(along[region], side * lower[:, 0], lower[:, 2])
        duct = np.exp(-((t - .045) / .085)**2 - ((rim - .67) / 1.26)**2)
        line = np.exp(-(rim / .57)**2) * _ease(t, -.05, .08) * _ease(t, 1.05, .89)
        wet[region] = np.maximum(line, duct)
        crease = z[region] - np.interp(along[region], side * upper[:, 0], upper[:, 2])
        fold[region] += 2.1 * np.exp(-((crease - 3.3) / .84)**2 - ((t - .52) / .43)**4)
    skin *= 1 - .065 * fold[:, None]
    skin += wet[:, None] * np.array([.073, -.027, -.008], "f")

    # Fine grooves break up the lower lip's highlight.
    skin *= 1 - lip[:, None] * (.043 + makeup * .17) * np.array([.54, .95, .39], "f")
    skin *= 1 - .108 * grooves[:, None]
    pores = _ease(grain + .47 * field(.73), .50, 1.78) * exposed * (.65 + .48 * nose + .28 * cheek)
    skin *= 1 - .033 * pores[:, None]
    skin += (.004 * grain * detail)[:, None]
    rgb[active] = skin
    rough = (.54 + (.023 * _ease(age, 40, 80) + .022 * flush + .018 * grain) * detail
             - front * (.094 * nose + .055 * brow + .042 * cheek)
             - lip * (.057 + .031 * _ease(lip_y, .2, -.28)))
    # Roughen the moist line exactly where the lips meet. A mirror-like
    # glint along the closed mouth otherwise reads as exposed teeth.
    seam = front * np.exp(-(lip_y / .28)**2) * _ease(a / landmarks[7192, 0], 1.15, .88)
    rough += .24 * seam - .22 * wet
    orm[..., 1][active] = np.clip(rough + .092 * pores + .061 * grooves, .29, .73)
    orm[..., 0][active] *= 1 - .055 * front * np.exp(-eye) - .32 * seam

    # The grain and the lip grooves affect the normal map. Freckles stay flat.
    height[active] += .033 * detail * grain - .185 * pores - .119 * grooves - .057 * fold
    return height


def _relief(height, orm):
    """Bake tangent-space normals and darken the cavities in the occlusion channel."""
    relief = np.ones_like(orm)
    for axis in (0, 1):
        slope = np.roll(height, 1, axis) - np.roll(height, -1, axis)
        slope += .16 * (np.roll(height, 3, axis) - np.roll(height, -3, axis))
        relief[..., 1 - axis] = np.clip(slope, -.34, .34)
    relief /= np.linalg.norm(relief, axis=2, keepdims=True)
    relief *= .5
    relief += .5
    cavity = height - sum(np.roll(height, step, axis) for step in (-4, 4) for axis in (0, 1)) / 4
    orm[..., 0] *= np.clip(1 + cavity * 1.17, .43, 1)
    return relief


def _contact(body, xyz, rgb, orm, contacts):
    """Soften the roots of subpixel hairs, even after mipmapping or on renderers without contact shadows."""
    _, unit = _frame(body)
    center = _points(body.data)[14598:14742].mean(0)
    active = (xyz[..., 1] < 16) & (xyz[..., 2] > -14) & (xyz[..., 2] < 40)
    x, _, z = xyz[active].T
    # Project contact points into quarter-millimeter cells.
    for role, points in contacts.items():
        brow = role == "brows"
        samples = (points - center) / unit
        u, v = np.rint(samples[:, (0, 2)] * 4 + (320, 96)).astype("i").T
        mask = np.zeros((320, 640), "f")
        np.add.at(mask, (v.clip(0, 319), u.clip(0, 639)), 1)
        blur = (1, 2, 3, 4, 4) if brow else (1, 1, 2)
        for axis in (0, 1):
            for step in blur:
                mask = .25 * (np.roll(mask, step, axis) + np.roll(mask, -step, axis)) + .5 * mask
        depth = _sample(mask, x * 4 + 320, z * 4 + 96)
        shade = (1 - np.exp(-depth * (3.6 if brow else 13))) * (.35 if brow else .50)
        rgb[active] *= 1 - shade[:, None]
        orm[..., 0][active] *= 1 - .41 * shade
        orm[..., 1][active] += .22 * shade


def _shrink(image, step):
    """Average each square of step by step texels. Slopes and colors keep their mean, as in a mipmap."""
    h, w = image.shape[:2]
    return image.reshape(h // step, step, w // step, step, 3).mean((1, 3)) if step > 1 else image


def _hero(body, source, scan, size, seed, age, makeup, contacts, rng):
    from . import dermis

    full = design.BAKE
    step = full // size
    rgb, height, orm = dermis.bake(body, source, full, seed, age)
    # Address the original face chart at exact texel centers. Never resample
    # the rest of the body or change UVs on polygons crossing this window.
    x, y = np.floor(_ORIGIN * full).astype("i")
    side = int(np.ceil(_SPAN * full))
    head = np.s_[y:y + side, x:x + side]
    local, _ = _frame(body)
    xyz = _atlas(body.data, side, local, np.array([x, y], "f"))
    # Facial relief includes the source luminance. Blend just its residual
    # into the zero-centered body height to avoid a ridge at the jaw.
    base = rgb[head] @ _LUMA
    detail = _face(rgb[head], orm[head], xyz, local, scan, age, makeup, rng)
    front = _ease(xyz[..., 1], 27, 7)
    height[head] += front * (detail - base - height[head])
    _contact(body, xyz, rgb[head], orm[head], contacts)
    del detail, base, front, xyz
    name = body.name + ".body"
    if body.get("wasd_engine") == "godot":
        _fold_masks(body.data, local)
        name += "_wasd_folds"
    rgb = _shrink(rgb, step)
    tree, inputs = _material(body, name, rgb, .54)
    del rgb

    # Include the four rows on either side needed for cavity shading. Keep the
    # same edge sampling as the smaller maps without 8K derivative buffers.
    relief = np.empty((size, size, 3), "f")
    surface = np.empty_like(relief)
    for start in range(0, full, 128):
        rows = np.arange(start - 4, start + 132) % full
        block = orm[rows]
        normals = _relief(height[rows], block)
        band = slice(start // step, (start + 128) // step)
        relief[band] = _shrink(normals[4:-4], step)
        surface[band] = _shrink(block[4:-4], step)
    del height, orm
    _pbr(tree, inputs, name, relief, surface)


def _skin(body, scan, size, seed, age, makeup, crowd, contacts):
    rng = np.random.default_rng(seed)
    source = _skin_source(body, rng)
    if size >= design.MAPS["hero"]:
        _hero(body, source, scan, size, seed, age, makeup, contacts, rng)
        return
    side = size if crowd else size // 2
    rgb = np.empty((side, size, 3), "f")
    rgb[:, :side] = _tile(source, side, (0, 0), 1)
    name = body.name + ".body"
    joints.apply(body, rgb[:, :side], seed, age)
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
    height = np.empty(rgb.shape[:2], "f")
    height[:, :side] = rgb[:, :side] @ _LUMA
    height[:, side:] = _face(rgb[:, side:], orm[:, side:], xyz, local, scan, age, makeup, rng)
    _contact(body, xyz, rgb[:, side:], orm[:, side:], contacts)
    relief = _relief(height, orm)
    tree, inputs = _material(body, name, rgb, .54)
    _pbr(tree, inputs, name, relief, orm)


def finish(body, eyes, *, scan, iris, size, seed, age, makeup, contacts):
    """Bake an opaque skin and two corneas before building expression shapes."""
    from .eyes import finish as bake_eyes

    crowd = len(eyes.data.vertices) == 96
    key = 0 if seed is None else 2 * abs(seed) + int(seed < 0)
    _skin(body, scan, size, key, age, makeup, crowd, contacts)
    bake_eyes(body, eyes, iris, size, key, crowd)
