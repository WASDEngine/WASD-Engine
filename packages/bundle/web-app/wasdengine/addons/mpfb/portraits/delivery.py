"""Stage non-destructive, skinned character exports. Keep the artist's working rig in the scene."""

from contextlib import contextmanager, ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory

import bpy
import numpy as np

from . import design, interchange


def credits(spec):
    notices = []
    if spec["scan"]:
        notices.append("Infinite by Lee Perry-Smith via Morgan McGuire, Guedis Cardenas and Keijiro Takahashi. "
                       "https://github.com/keijiro/InfiniteScan CC BY 3.0 https://creativecommons.org/licenses/by/3.0/ "
                       "WASD adapted the facial depth and pigment.")
    hair = spec["hair"]
    if hair in design.GROOMS:
        notices.append("Hair Styles by Daniel Bystedt https://www.blender.org/download/demo-files/#hair CC BY-SA. "
                       "WASD fitted, shaded and rigged the strands under CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/")
    if hair in design.CARDS:
        source = {"daisy": 1859, "sweep": 2796, "braided_bun": 2177}[hair]
        notices.append(f"{design.CARDS[hair]} by Elvaerwyn https://www.makehumancommunity.org/node/{source} "
                       "CC BY 2.5 SE https://creativecommons.org/licenses/by/2.5/se/ WASD adapted the fit, shading and rig.")
    return " ".join(notices)


def destination(path):
    path = Path(path)
    if not path.is_absolute() or path.suffix.lower() != ".glb":
        raise ValueError("Use an absolute file path ending in .glb.")
    return path


def _proxy_cuffs(proxy):
    # MPFB transfers a dense clothing mask to a proxy with just 741 vertices.
    # Losing the whole polygon touching a hidden vertex cuts off a sleeve or neck.
    # Keep one more ring of the proxy under each cuff and taper it into the cloth.
    mesh = proxy.data
    edges = np.array([edge.vertices[:] for edge in mesh.edges])
    seam = np.zeros(len(mesh.vertices), bool)
    for mask in proxy.modifiers:
        if mask.type != "MASK" or not mask.invert_vertex_group:
            continue
        group = proxy.vertex_groups[mask.vertex_group]
        hidden = np.array([any(g.group == group.index and g.weight > 0 for g in v.groups) for v in mesh.vertices])
        border = edges[hidden[edges[:, 0]] != hidden[edges[:, 1]]]
        keep = border[hidden[border]]
        group.remove(keep.tolist())
        seam[keep] = True
    for index in np.flatnonzero(seam):
        v = mesh.vertices[int(index)]
        v.co -= v.normal * .009
    mesh.update()


def _link_clips(source, target):
    """Retain the action slots and NLA clips when rebuilding the shape keys."""
    if not source.animation_data:
        return
    data = target.animation_data_create()
    original = source.animation_data
    if original.action:
        data.action = original.action
        data.action_slot = original.action_slot
    for track in original.nla_tracks:
        if track.mute:
            continue
        out = data.nla_tracks.new()
        out.name = track.name
        for strip in track.strips:
            if strip.mute:
                continue
            if strip.type != "CLIP":
                raise ValueError("Bake facial NLA transitions into action clips before exporting.")
            link = out.strips.new(strip.name, int(strip.frame_start), strip.action)
            link.action_slot = strip.action_slot


@contextmanager
def _stage(obj, smooth, proxy):
    """Evaluate masks and Catmull-Clark on each key in isolation, never on the posed rig."""
    source = obj.data
    copy = obj.copy()
    copy.data = source.copy()
    cage = copy.data
    result = None
    bpy.context.collection.objects.link(copy)
    try:
        for modifier in list(copy.modifiers):
            if modifier.type != "MASK":
                copy.modifiers.remove(modifier)
        if proxy:
            _proxy_cuffs(copy)
        if smooth:
            subsurf = copy.modifiers.new("Finish", "SUBSURF")
            subsurf.levels = 1
            subsurf.uv_smooth = "PRESERVE_BOUNDARIES"
        keys = source.shape_keys
        if keys:
            copy.shape_key_clear()
        graph = bpy.context.evaluated_depsgraph_get()

        def evaluate(key):
            coords = np.empty(3 * len(cage.vertices), "f")
            key.data.foreach_get("co", coords)
            cage.vertices.foreach_set("co", coords)
            cage.update()
            graph.update()
            return copy.evaluated_get(graph)

        owner = evaluate(keys.key_blocks[0]) if keys else copy.evaluated_get(graph)
        result = bpy.data.meshes.new_from_object(owner, preserve_all_data_layers=True, depsgraph=graph)
        result.name = source.name
        obj.data = result
        if keys:
            obj.shape_key_add(name="Basis", from_mix=False)
            coords = np.empty(3 * len(result.vertices), "f")
            for key in keys.key_blocks[1:]:
                evaluate(key).data.vertices.foreach_get("co", coords)
                new = obj.shape_key_add(name=key.name, from_mix=False)
                new.data.foreach_set("co", coords)
                new.value = key.value
            _link_clips(keys, result.shape_keys)
        yield
    finally:
        obj.data = source
        bpy.data.objects.remove(copy, do_unlink=True)
        bpy.data.meshes.remove(cage)
        if result:
            bpy.data.meshes.remove(result)


def _resize(meshes, limit, undo):
    """Only replace oversized images, keeping the original pixels and rectangular atlas proportions."""
    reduced = {}
    for mat in {m for obj in meshes for m in obj.data.materials if m and m.node_tree}:
        for node in mat.node_tree.nodes:
            if node.type != "TEX_IMAGE" or not node.image:
                continue
            image = node.image
            longest = max(image.size)
            if longest <= limit:
                continue
            if image not in reduced:
                small = reduced[image] = image.copy()
                undo.callback(bpy.data.images.remove, small)
                if image.is_dirty:
                    pixels = np.empty(len(image.pixels), "f")
                    image.pixels.foreach_get(pixels)
                    small.pixels.foreach_set(pixels)
                small.scale(*(max(1, round(axis * limit / longest)) for axis in image.size))
                small.pack()
            undo.callback(setattr, node, "image", image)
            node.image = reduced[image]


def _animation(owners, undo):
    animate = False
    for owner in owners:
        data = owner.animation_data
        if not data:
            continue
        animate |= data.action is not None
        for track in data.nla_tracks:
            for strip in track.strips:
                if strip.mute:
                    continue
                if track.mute:
                    undo.callback(setattr, strip, "mute", False)
                    strip.mute = True
                else:
                    animate = True
    return animate


def write(body, proxy, path, texture_size, refine):
    target = destination(path)
    quality = body.get("wasd_quality", "game")
    limit = texture_size if texture_size is not None else design.MAPS[quality]
    if type(limit) is not int or not 128 <= limit <= design.MAPS["hero"]:
        raise ValueError(f"texture_size must be an integer from 128 to {design.MAPS['hero']}.")
    if refine is None:
        refine = limit >= 2048
    if not isinstance(refine, bool):
        raise ValueError("refine takes True or False.")
    rig = body.parent
    meshes = [o for o in rig.children if o.type == "MESH" and not (proxy and o == body)]
    credit = body.get("wasd_credit", "")
    engine = body.get("wasd_engine", "godot")
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent, prefix=".wasd-human-") as folder:
        staged = Path(folder) / "model.glb"
        with ExitStack() as undo:
            selected = list(bpy.context.selected_objects)
            undo.callback(setattr, bpy.context.view_layer.objects, "active", bpy.context.view_layer.objects.active)
            for obj in selected:
                undo.callback(obj.select_set, True)
            undo.callback(bpy.ops.object.select_all, action="DESELECT")
            for obj in meshes:
                smooth = refine and not proxy and (obj == body or obj.data.name.startswith("WASD_Tailored_")
                                                    or ".hair_long01" in obj.name or ".hair_short02" in obj.name)
                if smooth or any(m.type == "MASK" for m in obj.modifiers):
                    undo.enter_context(_stage(obj, smooth, obj == proxy))
            _resize(meshes, limit, undo)
            owners = [rig] + [obj.data.shape_keys for obj in meshes if obj.data.shape_keys]
            animate = _animation(owners, undo)
            bpy.ops.object.select_all(action="DESELECT")
            for obj in [rig, *meshes]:
                obj.select_set(True)
            bpy.context.view_layer.objects.active = rig
            bpy.context.view_layer.update()
            status = bpy.ops.export_scene.gltf(
                filepath=str(staged), export_format="GLB", use_selection=True, export_copyright=credit,
                export_apply=False, export_morph=True, export_morph_normal=True, export_animations=animate,
                export_anim_single_armature=False, export_vertex_color="ACTIVE", export_all_vertex_colors=True,
            )
            if "FINISHED" not in status:
                raise RuntimeError("Blender could not export this character.")
        keys = body.data.shape_keys
        required = [k.name for k in keys.key_blocks[1:] if not k.mute] if keys and not proxy else []
        triangles = interchange.prepare(staged, engine, target.stem, required)
        staged.replace(target)
    report = dict(bytes=target.stat().st_size, triangles=triangles, bones=len(rig.data.bones))
    if credit:
        report["credit"] = credit
    return report
