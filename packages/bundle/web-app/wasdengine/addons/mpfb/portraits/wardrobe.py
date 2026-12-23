"""Dress the fitted rig with opaque fabric, tangent normals and joint-driven creases."""

import bpy
from io_scene_gltf2.blender.imp.pbrMetallicRoughness import get_settings_group
import numpy as np

from .complexion import _image


def _jersey(rgb, name, u, v):
    """Replace the printed chest panel with matching fabric cut from the back of the same tee."""
    if name in ("male_casualsuit02", "male_casualsuit04"):
        panel = np.broadcast_to(v < .402, rgb.shape[:2])
        cx, cy, radius, offset = .558, .167, .062, .384
    else:
        panel = (v < .432) | ((u > .722) & (v > .573))
        cx, cy, radius, offset = .789, .233, .078, .501
    if name != "female_sportsuit01":
        distance = np.hypot(u - cx, v - cy)
        rows, cols = np.nonzero(distance < radius + .015)
        fade = np.clip((distance[rows, cols] - radius) / .015, 0, 1)[:, None]
        sample = rgb[rows, cols - round(offset * rgb.shape[1])]
        rgb[rows, cols] = sample + (rgb[rows, cols] - sample) * fade
    if name in ("male_casualsuit02", "female_casualsuit02"):
        return
    # Keep the authored value range and knit of the neckline and alternate the piping.
    if name == "female_casualsuit01":
        dye, trim = (.12, .385, .38), (.91, .705, .418)
        rgb[~panel] *= (.69, .72, .78)
    else:
        dye, trim = (.61, .124, .209), (.94, .831, .756)
    patch = rgb[panel]
    ink = np.clip((patch[:, :1] - .21) / .72, 0, 1)
    cloth = ((patch[:, 1:2] + patch[:, 2:3]) / .875) * np.array(dye, "f")
    rgb[panel] = cloth * (1 - ink) + ink * np.array(trim, "f")


def _dye(graph, name, source, ao, quality):
    """Tailor only the pinned atlas layouts. Extra garments retain their original textures."""
    h, w = source.size[1], source.size[0]
    raw = np.empty((h, w, 4), "f")
    source.pixels.foreach_get(raw.ravel())
    # Work in the original sRGB bytes, with the atlas origin at the top left.
    rgb = raw[::-1, :, :3]
    u = (np.arange(w, dtype="f") + .5) / w
    v = (np.arange(h, dtype="f")[:, None] + .5) / h
    if name in ("female_casualsuit01", "female_casualsuit02", "female_sportsuit01",
                "male_casualsuit02", "male_casualsuit04"):
        _jersey(rgb, name, u, v)
    elif name == "male_casualsuit06":
        # The white tee has a wraparound print on both sides. Sample the blank band below it.
        band = np.clip(1 - np.maximum(np.abs(v - .16) - .055, 0) / .022, 0, 1)
        rows = np.flatnonzero(band)
        rgb[rows] += (rgb[rows + round(h * .16)] - rgb[rows]) * band[rows, :, None]
    elif name == "male_worksuit01":
        shirt = rgb[..., 0] > .94
        rgb *= (.56, .63, .66)
        rgb[shirt] = (.707, .663, .59)
    elif name == "female_elegantsuit01":
        rgb[v[:, 0] < .536] *= (.45, .49, .6)
    elif name == "male_elegantsuit01":
        rgb[rgb[..., 2] < .29] *= (.79, .884, 1.061)
    elif name == "shoes01":
        rgb *= (.36, .42, .51)
        rgb[(u > .833) & (v < .274)] *= (.68, .57, .53)
    if ao and ao.image and ao.image.size[:] == source.size[:]:
        shadow = np.empty_like(raw)
        ao.image.pixels.foreach_get(shadow.ravel())
        # Keep some contact shading in unlit previews and direct lighting.
        rgb *= .75 + .25 * shadow[::-1, :, :1]
    if quality == "hero" and "suit" in name:
        # Cross the warp and weft on a bias. Subtle value changes survive the stock GLB material.
        warp = np.sin(2 * np.pi * (u * 403 + v * 218))
        weft = np.cos(2 * np.pi * (v * 458 - u * 193))
        rgb *= 1 + (.034 * warp + .024 * weft)[..., None]
    return _image(graph, name + "_fabric", raw[..., :3])


def _drape(obj, name):
    """Ease the knit over the waist. Cloth gathers in oblique folds toward the side seams."""
    bones = obj.parent.data.bones
    verts = obj.data.vertices
    points = np.empty((len(verts), 3), "f")
    normals = np.empty_like(points)
    verts.foreach_get("co", points.ravel())
    verts.foreach_get("normal", normals.ravel())
    hip = bones["thigh_l"].head_local.z
    torso = bones["neck_01"].head_local.z - hip
    z = (points[:, 2] - hip) / torso
    x = points[:, 0] / (.266 * torso)
    waist = np.exp(-((z - .336) / .221) ** 4)
    change = .014 * waist
    for side in (-1, 1):
        # Each tuck tapers toward the middle and slopes lower where the material hangs free.
        s = x * side
        for level, slope, depth in ((.194, .061, .015), (.303, -.082, .016), (.49, .196, .012)):
            along = (z - level + slope * (1 - s**2) + .024 * side) / .034
            fold = np.exp(-along**2) - .55 * np.exp(-((along - 1.1) ** 2))
            change += depth * fold * np.exp(-((s - .57) / .48) ** 2)
    change *= np.clip((z - .165) * 19, 0, 1)
    if name == "female_casualsuit01":
        # Relax the tapered denim around the ankle and let the hem rest over the shoe tongue.
        ankle = bones["calf_l"].tail_local.z
        cuff = (points[:, 2] - ankle) / (hip - ankle)
        fall = np.clip(1 - cuff * 3.45, 0, 1) ** 2
        fold = np.sin(70 * cuff + 11 * points[:, 1] - 7 * x)
        change += fall * (.022 + .008 * fold)
        points[:, 2] -= fall * .012
    points += normals * (torso * change)[:, None]
    verts.foreach_set("co", points.ravel())
    obj.data.update()


def _socks(obj, name):
    """Keep the fitted socks under the trouser legs, even when shoes are equipped first."""
    obj["wasd_garment"] = name
    for other in obj.parent.children:
        garment = other.get("wasd_garment")
        if not garment or obj == other:
            continue
        if name.startswith("shoes"):
            shoes, pants = obj, other
        elif garment.startswith("shoes"):
            shoes, pants = other, obj
        else:
            continue
        style = pants["wasd_garment"]
        if "suit" not in style or style in ("female_casualsuit02", "female_elegantsuit01"):
            continue
        # Only the sock tube reaches this far above the ankle on the bundled shoes.
        for side in ("l", "r"):
            calf = shoes.parent.data.bones["calf_" + side]
            ankle = calf.tail_local
            axis = calf.head_local - ankle
            for vertex in shoes.data.vertices:
                point = vertex.co
                if point.x * ankle.x <= 0:
                    continue
                t = (point.z - ankle.z) / axis.z
                if t > .073:
                    center = ankle + t * axis
                    point += (center - point) * min(.32, 3.1 * (t - .073))
        shoes.data.update()


def _seams(mesh):
    """Store distances in meters from UV cuts and open hems in the second UV set."""
    loops = np.empty(len(mesh.loops), "i")
    mesh.loops.foreach_get("vertex_index", loops)
    uv = np.empty((len(loops), 2), "f")
    mesh.uv_layers.active.data.foreach_get("uv", uv.ravel())
    points = np.empty((len(mesh.vertices), 3), "f")
    mesh.vertices.foreach_get("co", points.ravel())
    edges = np.empty((len(mesh.edges), 2), "i")
    mesh.edges.foreach_get("vertices", edges.ravel())
    a, b = edges.T
    lengths = np.linalg.norm(points[a] - points[b], axis=1)[:, None]
    distance = np.full((len(points), 2), .09, "f")
    first = np.zeros_like(distance)
    first[loops] = uv
    distance[loops[np.any(np.abs(uv - first[loops]) > .0001, axis=1)], 0] = 0
    used = np.empty_like(loops)
    mesh.loops.foreach_get("edge_index", used)
    distance[edges[np.bincount(used, minlength=len(edges)) == 1], 1] = 0
    # Relax on mesh edges so one side of a sleeve never borrows a crease from the torso.
    for _ in range(16):
        previous = distance.copy()
        np.minimum.at(distance, a, previous[b] + lengths)
        np.minimum.at(distance, b, previous[a] + lengths)
        if np.array_equal(previous, distance):
            break
    # glTF flips the vertical texture coordinate during export.
    distance[:, 1] = 1 - distance[:, 1]
    layer = mesh.uv_layers.new(name="WASD_seams", do_init=False)
    layer.data.foreach_set("uv", distance[loops].ravel())
    mesh.uv_layers.active_index = 0


def dress(obj, name, quality):
    """Use the garment's authored maps with the standard glTF material model."""
    nodes = obj.active_material.node_tree.nodes
    source = nodes.get("diffuseTexture")
    relief = nodes.get("normalmapTexture")
    ao = nodes.get("aomapTexture")
    if not source or not source.image:
        raise ValueError(f"{name} has no diffuse texture.")
    if name in ("female_casualsuit01", "male_casualsuit04"):
        _drape(obj, name)
    _socks(obj, name)
    cloth = bpy.data.materials.new(obj.name)
    cloth.use_nodes = True
    graph = cloth.node_tree
    surface = graph.nodes["Principled BSDF"]
    shoe = name.startswith("shoes")
    surface.inputs["Roughness"].default_value = .49 if shoe else (.68 if name == "female_sportsuit01" else .81)
    surface.inputs["Specular IOR Level"].default_value = .28
    if "suit" in name or name == "shoes01":
        color = _dye(graph, name, source.image, ao, quality)
    else:
        texture = graph.nodes.new("ShaderNodeTexImage")
        texture.image = source.image
        color = texture.outputs["Color"]
    graph.links.new(color, surface.inputs["Base Color"])
    if quality != "crowd" and relief and relief.image:
        texture = graph.nodes.new("ShaderNodeTexImage")
        texture.image = relief.image
        normal = graph.nodes.new("ShaderNodeNormalMap")
        normal.inputs["Strength"].default_value = .78
        graph.links.new(texture.outputs["Color"], normal.inputs["Color"])
        graph.links.new(normal.outputs["Normal"], surface.inputs["Normal"])
    if quality != "crowd" and ao and ao.image:
        texture = graph.nodes.new("ShaderNodeTexImage")
        texture.image = ao.image
        output = graph.nodes.new("ShaderNodeGroup")
        output.node_tree = get_settings_group()
        graph.links.new(texture.outputs["Color"], output.inputs["Occlusion"])
    obj.data.materials.clear()
    obj.data.materials.append(cloth)
    if quality == "crowd":
        return
    obj.data.name = "WASD_Tailored_" + name
    _seams(obj.data)
    if "suit" in name:
        _creases(obj)


def _creases(obj):
    """Local folds compress toward each inside bend. WasdCharacter drives the same names on both sides."""
    bones = obj.parent.data.bones
    vertices = obj.data.vertices
    position = np.empty((len(vertices), 3), "f")
    normal = np.empty_like(position)
    vertices.foreach_get("co", position.ravel())
    vertices.foreach_get("normal", normal.ravel())
    for side in ("l", "r"):
        for part, segment, width, depth in (("Knee", "calf", .10, .007), ("Hip", "thigh", .12, .004),
                                            ("Elbow", "lowerarm", .075, .005)):
            bone = bones[segment + "_" + side]
            offset = position - bone.head_local[:]
            along = offset @ np.array((bone.tail_local - bone.head_local).normalized()[:])
            across = np.linalg.norm(offset, axis=1)
            weight = np.exp(-((along / (width * .62)) ** 2 + (across / width) ** 4))
            if weight.max() < .06:
                continue
            phase = (along + .15 * offset[:, 0]) * (12 / width)
            wave = np.cos(phase) - .22 * np.sin(phase * 2)
            change = depth * weight * (.38 + wave)
            if obj.data.shape_keys is None:
                obj.shape_key_add(name="Basis", from_mix=False)
            key = obj.shape_key_add(name=f"WASD_{part}_{side}", from_mix=False)
            key.value = 0.0
            key.data.foreach_set("co", (position + normal * change[:, None]).astype("f").ravel())
