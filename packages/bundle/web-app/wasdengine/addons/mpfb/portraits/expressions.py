"""Fit MakeHuman expression units to a baked HM08 head and its fitted meshes."""

import gzip
from importlib import import_module
from pathlib import Path

import bpy
import numpy as np

from . import articulation, follicles, gaze


# Each mix has a jaw angle in radians. The speech modifiers layer over mouth_open.
# A star applies an action to both sides. Names match MPFB's expression/units.
_MIXES = {
    "blink_l": (0, {"eye-left-closure": 1}),
    "blink_r": (0, {"eye-right-closure": 1}),
    "mouth_open": (0.17, {"mouth-open": .42, "mouth-part-later": .14, "mouth-elevation": .08}),
    "mouth_narrow": (0.025, {"mouth-pursing": .57, "mouth-protusion": .14}),
    "mouth_wide": (0.02, {"mouth-retraction": .68, "mouth-part-later": .16, "mouth-corner-puller": .12}),
    "smile": (0, {"mouth-corner-puller": .68, "mouth-retraction": .22, "eye-*-slit": .14}),
    "grin": (0.04, {"mouth-corner-puller": .58, "mouth-upward-retraction": .26, "mouth-part-later": .2,
                    "mouth-elevation": .58, "eye-*-slit": .26, "eyebrows-*-extern-up": .09}),
    "sad": (0, {"mouth-depression": .65, "eyebrows-*-inner-up": .85, "eye-*-slit": .2, "mouth-pursing": .1}),
    "angry": (0, {"eyebrows-*-down": .92, "eye-*-slit": .25, "nose-*-dilatation": .5, "mouth-depression": .35}),
    "surprised": (0.09, {"eyebrows-*-up": 1, "eye-*-opened-up": .9, "mouth-open": .23, "mouth-protusion": .13}),
    "afraid": (0.045, {"eyebrows-*-inner-up": .9, "eyebrows-*-up": .38, "eye-*-opened-up": .8,
                       "mouth-depression-retraction": .38, "mouth-retraction": .35}),
    "disgusted": (0, {"nose-*-elevation": .88, "eye-*-slit": .43, "mouth-elevation": .66, "mouth-depression": .4}),
    "brows_up": (0, {"eyebrows-*-up": 1, "eyebrows-*-extern-up": .26}),
    "brows_down": (0, {"eyebrows-*-down": 1}),
    "squint": (0, {"eye-*-slit": .68, "eyebrows-*-down": .26}),
}
EXPRESSIONS = tuple(_MIXES)
SHAPES = EXPRESSIONS + articulation.CHANNELS


def _points(obj):
    points = np.empty((len(obj.data.vertices), 3), dtype=np.float32)
    obj.data.vertices.foreach_get("co", points.ravel())
    return points


def _key(obj, name, target):
    if obj.data.shape_keys is None:
        obj.shape_key_add(name="Basis", from_mix=False)
    key = obj.shape_key_add(name=name, from_mix=False)
    key.value = 0.0
    key.data.foreach_set("co", np.asarray(target, dtype=np.float32).ravel())


def _fitting(services, obj):
    """The asset's own HM08 attachment triangle and weights for each vertex."""
    if "wasd_roots" in obj.data:
        return follicles.fitting(obj.data)
    mapping = import_module("..entities.clothes.mhclo", services.__package__).Mhclo()
    mapping.load(services.ClothesService.find_clothes_absolute_path(obj))
    if len(mapping.verts) != len(obj.data.vertices):
        raise ValueError(f"Add the face before editing the topology of {obj.name}")
    rows = [mapping.verts[i] for i in range(len(mapping.verts))]
    return np.array([row["verts"] for row in rows]), np.array([row["weights"] for row in rows])


def _lift_cheeks(mesh, points, delta, name):
    # Spread the pull across neighboring cheek loops. A single compressed edge
    # in the source targets otherwise forms a sharp ridge beside the nose.
    x, y, z = (points - points[520]).T
    line = np.abs(x) - .031 + .46 * z
    strength = np.exp(-((line / .011) ** 2 + ((z - .013) / .017) ** 4 + ((y - .007) / .011) ** 4))
    edges = np.empty((len(mesh.edges), 2), "i")
    mesh.edges.foreach_get("vertices", edges.ravel())
    a, b = edges.T
    neighbors = np.bincount(edges.ravel(), minlength=len(points))
    amount = .75 * strength[:, None] / np.maximum(1, neighbors[:, None])
    for _ in range(5):
        offsets = np.zeros_like(delta)
        shift = delta[b] - delta[a]
        np.add.at(offsets, a, shift)
        np.add.at(offsets, b, -shift)
        delta += amount * offsets

    # The outer corners lead and the cheeks rise toward the lower eyelids.
    extent = .0024 if name == "grin" else .0016
    center = points[6828] + (.008, .001, -.021)
    distance = np.stack((np.abs(points[:, 0]), points[:, 1], points[:, 2]), axis=1) - center
    falloff = np.exp(-np.sum((distance / (.02, .018, .018)) ** 2, axis=1))
    delta[:, 2] += extent * falloff
    delta[:, 1] -= .4 * extent * falloff
    delta *= 1 + .055 * np.tanh(points[:, :1] / .02)


def _fit_face(services, body, points):
    root = Path(services.LocationService.get_mpfb_data()) / "targets/expression/units"
    weights = services.TargetService.get_macro_info_dict_from_basemesh(body)["race"]
    # Actions in the pack use decimeters, Y up. Preserve the character's
    # proportions when the head is larger or smaller than the reference head.
    scale = np.linalg.norm(points[6785] - points[1]) / .062
    units = {}

    def unit(action):
        if action not in units:
            shift = np.zeros_like(points)
            for family, weight in weights.items():
                if weight > 0:
                    with gzip.open(root / family / (action + ".target.gz"), "rt") as file:
                        rows = np.loadtxt(file)
                    shift[rows[:, 0].astype(int)] += rows[:, [1, 3, 2]] * (.1, -.1, .1) * weight * scale
            units[action] = shift
        return units[action]

    return articulation.Face(points, unit, scale)


def _expressions(face, body, eyes, names):
    points, unit = face.points, face.unit
    for name in names:
        if name.startswith("eyeLook"):
            delta, eye_delta = gaze.look(points, eyes, name)
            yield name, 0, delta, eye_delta
            continue
        if name in articulation.CHANNELS:
            angle, delta = face.action(name, lambda movement: _lift_cheeks(body.data, points, movement, name))
            yield name, angle, delta, None
            continue
        angle, mix = _MIXES[name]
        delta = np.zeros_like(points)
        for action, amount in mix.items():
            if "*" in action:
                delta += amount * (unit(action.replace("*", "left")) + unit(action.replace("*", "right")))
            else:
                delta += amount * unit(action)
        if name in ("blink_l", "blink_r"):
            gaze.close_lid(points, delta, 1 if name == "blink_l" else -1)
        if name in ("smile", "grin"):
            _lift_cheeks(body.data, points, delta, name)
        yield name, angle, delta, None


def _oral_material(obj, kind):
    """Keep gums and enamel distinct. Bake warm occlusion toward the molars."""
    material = obj.active_material
    nodes = material.node_tree.nodes
    image = nodes["diffuseTexture"].image.copy()
    image.name = "WASD_" + kind
    image.scale(1024, 1024)
    rgb = np.empty((1024 * 1024, 4), dtype=np.float32)
    image.pixels.foreach_get(rgb.ravel())
    if kind == "teeth":
        enamel = np.clip(1 - (rgb[:, 0] - rgb[:, 1]) * 4, 0, 1)[:, None]
        ivory = (.42 + .48 * rgb[:, :1]) * (.99, .935, .83)
        rgb[:, :3] = ivory * enamel + rgb[:, :3] * (1 - enamel) * (.85, .69, .63)
    else:
        rgb[:, :3] *= (.52, .38, .38)
    rgb[:, 3] = 1
    image.pixels.foreach_set(rgb.ravel())
    image.update()
    image.pack()
    material = bpy.data.materials.new("WASD_" + kind)
    obj.active_material = material
    tree = material.node_tree
    shader = tree.nodes.get("Principled BSDF")
    texture = tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    shader.inputs["Roughness"].default_value = .36
    depth = _points(obj)[:, 1]
    shade = np.exp(-55 * (depth - depth.min()))
    colors = np.ones((len(shade), 4), dtype=np.float32)
    colors[:, :3] = shade[:, None]
    obj.data.color_attributes.new("Occlusion", "FLOAT_COLOR", "POINT").data.foreach_set("color", colors.ravel())


def _bite(services, points, teeth):
    # All three corners of a teeth attachment land on the same row. The
    # lower teeth and gums follow the jaw, even where the two rows overlap.
    anchors, _ = _fitting(services, teeth)
    lower = anchors[:, 0] < 15060
    vertices = _points(teeth)
    # Narrow the space at the meeting edges of the upper incisors, preserving
    # the natural curve of each crown farther from the midline.
    contact = np.exp(-(vertices[:, 0] / .00175) ** 2) * ~lower
    vertices[:, 0] *= 1 - .85 * contact
    vertices[:, 1] -= .00065 * contact
    upper = vertices[~lower]
    front = upper[(abs(upper[:, 0]) < .005) & (upper[:, 1] < upper[:, 1].min() + .007)]
    # The edge of the incisors should just emerge as the lips part.
    vertices[:, 2] += points[520, 2] - .001 - front[:, 2].min()
    teeth.data.vertices.foreach_set("co", vertices.ravel())
    return vertices, lower


def _eyes(rig, head, eyes, points):
    # The center of each orbital helper remains stable when a cornea is removed.
    mesh = _points(eyes)
    names = ["eye_l", "eye_r"]
    previous = bpy.context.view_layer.objects.active
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        bones = rig.data.edit_bones
        for index, name in enumerate(names):
            bone = bones.get(name) or bones.new(name)
            bone.parent = bones[head]
            start = 14598 + 72 * index
            bone.head = points[start:start + 72].mean(axis=0)
            bone.tail = bone.head
            bone.tail.y -= .025
    finally:
        bpy.ops.object.mode_set(mode="OBJECT")
        bpy.context.view_layer.objects.active = previous
    eyes.vertex_groups.clear()
    for name, half in zip(names, (mesh[:, 0] >= 0, mesh[:, 0] < 0)):
        eyes.vertex_groups.new(name=name).add(np.flatnonzero(half).tolist(), 1, "REPLACE")
    return names


def animate(services, body, parts, shapes=None, eye_bones=True):
    """Bake facial actions on one dressed human before deleting the helper mesh."""
    if type(eye_bones) is not bool:
        raise ValueError("eye_bones must be True or False.")
    if shapes is not None and not isinstance(shapes, (list, tuple)):
        raise ValueError("Choose a list of shapes from " + ", ".join(SHAPES))
    names = list(SHAPES if shapes is None else shapes)
    if any(name not in SHAPES for name in names) or len(names) != len(set(names)):
        raise ValueError("Choose distinct shapes from " + ", ".join(SHAPES))
    if len(body.data.vertices) != 19158 or body.get("wasd_face"):
        raise ValueError("Add the face once, before deleting HM08 helpers")
    # A body that MPFB's own services shaped still has its shape in target keys.
    if body.data.shape_keys:
        services.TargetService.bake_targets(body)
    points = _points(body)
    # MPFB's rigs name this bone in three ways. A rig without it gets no gaze bones.
    head = next((name for name in ("head", "Head", "mixamorig:Head") if name in body.parent.data.bones), None)
    fitted = []
    for role in ("brows", "lashes"):
        obj = parts.get(role)
        if obj:
            fitted.append((obj, _points(obj), *_fitting(services, obj)))
    eyes = _points(parts["eyes"]) if parts.get("eyes") else np.empty((0, 3))
    teeth, tongue = parts.get("teeth"), parts.get("tongue")
    if teeth:
        dentition, lower = _bite(services, points, teeth)
        _oral_material(teeth, "teeth")
    if tongue:
        rest_tongue = _points(tongue)
        _oral_material(tongue, "tongue")

    face = _fit_face(services, body, points)
    lids = gaze.Lids(points, parts["eyes"].data) if len(eyes) else None
    for name, angle, delta, eye_delta in _expressions(face, body, eyes, names):
        # A blink and a gaze fit the lids to the eyes themselves.
        if lids and eye_delta is None and not name.startswith(("blink_", "eyeBlink")):
            lids.slide(delta)
        if eye_delta is not None and len(eyes):
            _key(parts["eyes"], name, eyes + eye_delta)
        _key(body, name, points + delta)
        for obj, rest, indices, weights in fitted:
            movement = np.einsum("ij,ijk->ik", weights, delta[indices])
            if obj.data.get("wasd_brows") is False and name.startswith(("blink_", "squint", "eyeBlink", "eyeSquint")):
                follicles.tilt(rest, movement)
            if np.max(np.abs(movement)) > .00005:
                _key(obj, name, rest + movement)
        if not angle and name not in face.slides:
            continue
        if teeth:
            moved = dentition.copy()
            moved[lower] = face.jaw(dentition[lower], name, angle)
            _key(teeth, name, moved)
        if tongue:
            _key(tongue, name, face.tongue(rest_tongue, name, angle))
    bones = _eyes(body.parent, head, parts["eyes"], points) if eye_bones and head and parts.get("eyes") else []
    body["wasd_face"] = True
    return {"shapes": names, "eye_bones": bones}
