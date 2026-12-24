"""Opaque, independently articulated eyes with fitted corneal reflections and iris pigmentation."""

import bmesh
import numpy as np

from .complexion import IRISES, _ease, _image, _material, _points


def _iris(x, y, r, base, rng):
    """Layer fine stromal fibers, a scalloped collarette and the dark rim of the iris."""
    angle = np.arctan2(y, x) / (2 * np.pi)

    def ring(count, shift=0):
        # Periodic angular noise keeps fibers continuous over the atan2 seam.
        samples = rng.standard_normal(count, dtype="f")
        u = (angle + shift) * count
        floor = np.floor(u)
        i = floor.astype("i")
        t = u - floor
        return samples[i % count] * (1 - t) + samples[(i + 1) % count] * t

    edge = .56 + .04 * ring(33) + .02 * ring(73)
    inner = _ease(r - edge, .045, -.08)
    warp = .004 * ring(24) * np.sin(7 * r) + .007 * inner
    rays = .082 * ring(38, warp) + .086 * ring(121, warp) + .066 * ring(207, -.005 * r)
    # Broken spokes near the collarette fan out as the dilator muscles radiate.
    fan = ring(73, .025 * (r - .5) * ring(19))
    rays += .086 * ring(153, -.012 * inner) * np.sin(22 * r + 2.8 * ring(68))
    fibers = _ease(fan, -.3, 1.75) * np.exp(-((r - edge - .1) / .18) ** 2)
    ridges = .05 * np.sin(65 * r + 2 * ring(8)) * _ease(r, .6, .88)
    pits = _ease(ring(43, warp), .5, 2.) * np.exp(-((r - edge) / .13) ** 2)
    amber = np.array([.51, .297, .136], "f")
    gold = .27 * inner + .19 * fibers + .047 * ring(27, .014 * r)
    pigment = base + (amber - base) * gold[..., None]
    pigment *= (.82 + rays + ridges + .21 * fibers + .16 * np.exp(-((r - edge) / .026) ** 2)
                - .20 * pits - .14 * inner)[..., None]
    # Light admitted through the top of the cornea scatters from the lower iris.
    pigment *= (.77 + .47 * _ease(y, .54, -.54))[..., None]
    pigment *= (1 - .56 * _ease(r + .013 * ring(87), .77, .96))[..., None]
    pupil = _ease(r + .005 * ring(87), .359, .299)
    pigment += (np.array([.026, .022, .027], "f") - pigment) * pupil[..., None]
    return pigment


def _tile(side, base, rng, sign):
    # Coordinates in iris radii. Both eyes share a palette and pupil size but
    # each eye has a distinct set of fibers, vessels and pigmentation.
    axis = ((np.arange(side, dtype="f") + .5) / side - .5) * 6
    x, y = np.meshgrid(axis, axis)
    r = np.hypot(x, y)
    # The peripheral sclera is warmer and darker than the ring near the limbus.
    peripheral = _ease(r, .95, 2.2)
    white = np.array([.498, .49, .481], "f")
    rgb = white - peripheral[..., None] * np.array([.16, .21, .201], "f")
    # Conjunctival redness increases on the nasal side, near the tear duct.
    inner = _ease(-sign * x, 1.15, 2.13)
    rgb -= inner[..., None] * np.array([.012, .082, .06], "f")
    for direction in (-1, 1):
        # Tiny vessels fed from the periphery fade before reaching the iris.
        u = direction * x
        for origin in rng.uniform(-1., 1., 8):
            t = u + rng.uniform(0, 1)
            line = y - (origin + .12 * np.sin(7 * t) + .033 * np.sin(23 * t) + .012 * np.sin(56 * t))
            vessel = _ease(np.abs(line), .022, .002) * _ease(u, 1.09, 2.05)
            rgb -= vessel[..., None] * np.array([.003, .054, .048], "f")
    core = r < 1.095
    iris = _iris(x[core], y[core], r[core], base, rng)
    rgb[core] += (iris - rgb[core]) * _ease(r[core], 1.095, .937)[:, None]
    # Keep the shade diffuse so the gaze can travel without a hard moving line.
    above = _ease(y + .12 * x**2, .06, .9)
    below = _ease(-y + .08 * x**2, .44, 1.13)
    rgb *= (1 - .24 * above - .13 * below)[..., None]
    # Keep the wet reflection sharp over the pupil and diffuse it across the sclera.
    roughness = .125 + .13 * _ease(r, .67, 1.14) + .08 * peripheral
    return rgb, roughness


def _surface(mesh):
    # Keep the outer shell of the MPFB eye. Opaque glTF avoids sorting the
    # transparent cornea against animated lashes, hair and the opposite eye.
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        inside = [v for v in bm.verts if v.index % 532 >= 256]
        bmesh.ops.delete(bm, geom=inside, context="VERTS")
        bm.to_mesh(mesh)
    finally:
        bm.free()


def _cornea(normals, coords):
    """Center the glossy dome over the pupil without moving the fitted eyelid contact surface."""
    # A smaller radius of curvature over the iris focuses the moving catchlight.
    # Blend into the fitted sclera before the corners of the eye.
    radial = np.linalg.norm(coords, axis=1)
    tangent = coords * (.86 / np.maximum(1., radial[:, None]))
    front = -np.sqrt(1 - np.sum(tangent * tangent, axis=1))
    dome = np.column_stack((tangent[:, 0], front, tangent[:, 1]))
    blend = _ease(radial, 1.44, .62) * _ease(normals[:, 1], -.28, -.72)
    normals += (dome - normals) * blend[:, None]
    return normals / np.linalg.norm(normals, axis=1, keepdims=True)


def finish(body, eyes, iris, size, seed, crowd):
    """Place the two irises in their apertures and bake portable glTF materials."""
    mesh = eyes.data
    if not crowd:
        _surface(mesh)
    xyz = _points(mesh)
    uv = np.zeros((len(xyz), 2), "f")
    face = _points(body.data)
    normals = np.empty_like(xyz)
    mesh.vertices.foreach_get("normal", normals.ravel())
    for sign in (1, -1):
        select = xyz[:, 0] * sign > 0
        pts = xyz[select][:, (0, 2)]
        diameter = np.ptp(pts[:, 0])
        mid = (pts.min(0) + pts.max(0)) * .5
        # The orbital joint can sit several mm above the lid opening. Center
        # each eye in its own aperture with the top rim under the upper lid.
        offset = 0 if sign > 0 else 6784
        inner, outer, upper, lower = face[np.array([6850, 6805, 6785, 6828]) - offset]
        mid[0] += .52 * ((inner[0] + outer[0]) * .5 - mid[0]) - sign * diameter * .009
        mid[1] = (upper[2] + lower[2]) * .5 + diameter * .020
        coords = (pts - mid) / (diameter * .174)
        uv[select] = np.clip(coords / 6 + .5, .01, .99)
        if not crowd:
            normals[select] = _cornea(normals[select], coords)
        if sign < 0:
            uv[select, 0] += 1
    uv[:, 0] *= .5
    indices = np.empty(len(mesh.loops), "i")
    mesh.loops.foreach_get("vertex_index", indices)
    mesh.uv_layers.active.data.foreach_set("uv", uv[indices].ravel())
    mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), bool))
    if not crowd:
        mesh.normals_split_custom_set_from_vertices(normals)
    rng = np.random.default_rng(seed)
    side = min(size // 2, 512)
    tint = np.array(IRISES[iris], "f")
    rgb, roughness = zip(*[_tile(side, tint, rng, sign) for sign in (1, -1)])
    # WASD Materials leaves the lids' shade to an eye with this ending. WASD Face knows a person by ".eyes_".
    name = body.name + ".eyes_" + iris + "_shaded"
    tree, inputs = _material(eyes, name, np.concatenate(rgb, axis=1), .21)
    if not crowd:
        texture = _image(tree, name + "_roughness", np.concatenate(roughness, axis=1)[..., None], True)
        tree.links.new(texture, inputs["Roughness"])
