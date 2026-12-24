"""Stage non-destructive, skinned character exports. Keep the artist's working rig in the scene."""

from contextlib import contextmanager, ExitStack, suppress
import json
from pathlib import Path
import re
import struct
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


def _marked_credits(body, meshes):
    """The notices of a person that WASD Engine 1.2.1 to 1.3.0 made, from the marks they left on the skin and hair."""
    hair = next((style for obj in meshes if (style := obj.get("wasd_groom") or obj.get("wasd_cut")) and obj != body), None)
    return credits(dict(scan=body in meshes and body.get("wasd_scan"), hair=hair))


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
def _baked(body):
    """Show a body in the shape of its target keys, which are not for a game."""
    source = body.data
    mesh = body.data = source.copy()
    try:
        coords = np.empty(3 * len(mesh.vertices), "f")
        body.shape_key_add(name="Shape", from_mix=True).data.foreach_get("co", coords)
        body.shape_key_clear()
        mesh.vertices.foreach_set("co", coords)
        mesh.update()
        yield
    finally:
        body.data = source
        bpy.data.meshes.remove(mesh)


@contextmanager
def _stage(obj, smooth, proxy):
    """Evaluate masks, Catmull-Clark and the caller's own modifiers in isolation, never on the posed rig."""
    source = obj.data
    copy = obj.copy()
    copy.data = source.copy()
    cage = copy.data
    result = None
    bpy.context.collection.objects.link(copy)
    try:
        for modifier in list(copy.modifiers):
            if modifier.type == "ARMATURE":
                copy.modifiers.remove(modifier)
        # Cut away what the clothes hide before a Decimate thins out the rest.
        for index, name in enumerate([m.name for m in copy.modifiers if m.type == "MASK"]):
            copy.modifiers.move(copy.modifiers.find(name), index)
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


def _prop(obj):
    """A prop with what hangs on it, also below an empty. One that hide_viewport or the view layer leaves out takes the
    rest with it."""
    if obj.hide_viewport or obj.type not in ("MESH", "EMPTY") or obj.name not in bpy.context.view_layer.objects:
        return []
    # On a bone itself, the exporter ignores the modifier. Below that, it misplaces the mesh.
    if obj.parent_type != "BONE" and any(m.type == "ARMATURE" and m.object for m in obj.modifiers):
        raise ValueError(f"{obj.name} hangs on {obj.parent.name} but has an Armature modifier. Remove the modifier, or "
                         "parent the mesh to the armature.")
    hung = [part for child in obj.children for part in _prop(child)]
    return [obj, *hung] if hung or obj.type == "MESH" else []


def _own_modifiers(obj):
    """The modifiers that a caller added to thin out or change this mesh. Shape keys do not survive any of them."""
    own = [m for m in obj.modifiers if m.show_viewport and m.type not in ("ARMATURE", "MASK")]
    if own and obj.data.shape_keys:
        raise ValueError(f"The {own[0].name} modifier on {obj.name} would lose its shape keys. For a lighter person use "
                         "quality='game' or 'crowd', or call shape_key_clear() on this mesh first.")
    return own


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


def _map_names(model, stem):
    """The names, without their endings, that Godot gives the files in which it stores a GLB's maps. None for other
    bytes, such as those that stand for a file of Git LFS."""
    try:
        size, = struct.unpack("<I", model[12:16])
        images = json.loads(model[20:20 + size]).get("images", [])
    except (struct.error, ValueError):
        return None
    names = []
    for index, image in enumerate(images):
        # It cuts off what follows the last dot, as in Human.body_albedo, and tells the same names apart by the index.
        name = re.split(r"[/\\]", image.get("name", ""))[-1]
        name = re.sub(r'[:?*"|%<>]', "_", name.rpartition(".")[0] if "." in name else name) or str(index)
        while name in names:
            name += f"_{index}"
        names.append(name)
    return {f"{stem}_{name}" for name in names}


def _godot_settings(target):
    """Choose the import settings with which Godot stores the maps as Basis Universal, which becomes the compressed
    format of each graphics processor.

    With its default, 1, a headless import leaves them uncompressed in files beside the model, at about three times the
    memory. Godot completes the settings as it imports the model. Of those that are there already, only that default
    changes, since every other value is the project's own choice. So is a stored map that the project painted over,
    which the game shows. Return the settings to write, or None, and what to tell about a change. Call this while the
    model that Godot imported is still in its place.
    """
    settings = target.with_name(target.name + ".import")
    if not settings.exists():
        return b'[remap]\n\nimporter="scene"\n\n[params]\n\ngltf/embedded_image_handling=2\n', None
    text, changed = re.subn(rb"(?m)^(gltf/embedded_image_handling=)1(?=\r?$)", rb"\g<1>2", settings.read_bytes())
    if not changed:
        return None, None
    # Godot marks the files that it stores maps in. Another model's name can start with this one's.
    beside = [file for file in target.parent.iterdir() if file.name.startswith(target.stem + "_")]
    models = tuple(file.stem + "_" for file in beside
                   if file.suffix.lower() in (".glb", ".gltf", ".vrm", ".fbx", ".blend", ".dae"))
    maps = sorted(file.with_suffix("") for file in beside if file.suffix == ".import" and file.with_suffix("").exists()
                  and not file.name.startswith(models)
                  and re.search(rb'generator_parameters=\{\s*"md5"', file.read_bytes()))
    # It stores each as the model holds it, byte for byte. The md5 in its mark is that of the decoded pixels. Those of
    # an earlier model in other clothes stay. Once the model is deleted, nothing shows a painted map, and nothing tells
    # it from the others.
    model = target.read_bytes() if maps and target.exists() else b""
    shown = _map_names(model, target.stem)
    if shown and any(file.stem in shown and file.read_bytes() not in model for file in maps):
        return None, None
    note = f"{settings.name} now has Godot compress the maps (gltf/embedded_image_handling=2 in place of its default, 1)."
    if maps:
        used = "the game uses them" if shown else "the game uses them or somebody painted them over"
        note += (f" Unless {used}, delete the files in which Godot stored the maps before, each with its "
                 f".import file: {', '.join(file.name for file in maps)}.")
    return text, note


def write(body, family, path, texture_size, refine):
    target = destination(path)
    proxy = family.get("Proxymeshes")
    # A person that WASD Engine 1.3.0 saved, or that MPFB's own services made, carries no quality.
    quality = body.get("wasd_quality") or ("crowd" if proxy else "game")
    close = "wasd_quality" not in body and body.get("wasd_face") and not proxy
    limit = texture_size if texture_size is not None else 2048 if close else design.MAPS[quality]
    if type(limit) is not int or not 128 <= limit <= design.BAKE:
        raise ValueError(f"texture_size must be an integer from 128 to {design.BAKE}.")
    if refine is None:
        refine = limit >= 2048
    if not isinstance(refine, bool):
        raise ValueError("refine takes True or False.")
    rig = body.parent
    # What a script has just linked is in the view layer after an update only.
    bpy.context.view_layer.update()
    props = [part for child in rig.children if child.parent_type == "BONE" for part in _prop(child)]
    parts = [child for child in rig.children if child.parent_type != "BONE"] + props
    meshes = [o for o in parts if o.type == "MESH" and not (proxy and o == body)]
    # A person made of system assets alone has an empty credit.
    credit = body.get("wasd_credit")
    if credit is None:
        credit = _marked_credits(body, meshes)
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
            # Only add_face makes shape keys that a game sets.
            if body.data.shape_keys and not body.get("wasd_face"):
                undo.enter_context(_baked(body))
            keys = body.data.shape_keys
            required = [k.name for k in keys.key_blocks[1:] if not k.mute] if keys and not proxy else []
            for obj in meshes:
                own = _own_modifiers(obj)
                smooth = refine and not own and not proxy and (
                    obj == body or obj.data.name.startswith("WASD_Tailored_")
                    or ".hair_long01" in obj.name or ".hair_short02" in obj.name)
                if smooth or own or any(m.type == "MASK" for m in obj.modifiers):
                    undo.enter_context(_stage(obj, smooth, obj == proxy))
            # A close-up needs a hero's whole skin map. Cloth and hair repeat, and show no more at that size.
            rest = min(limit, 2048) if texture_size is None and quality != "cinematic" else limit
            skin = proxy or body
            _resize([skin], limit, undo)
            _resize([obj for obj in meshes if obj != skin], rest, undo)
            owners = [rig] + [obj.data.shape_keys for obj in meshes if obj.data.shape_keys]
            animate = _animation(owners, undo)
            bpy.ops.object.select_all(action="DESELECT")
            for obj in [rig, *meshes, *props]:
                if obj.hide_get():
                    undo.callback(obj.hide_set, True)
                    obj.hide_set(False)
                if obj.hide_select:
                    undo.callback(setattr, obj, "hide_select", True)
                    obj.hide_select = False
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
        solid = [part.name for part in (body, *map(family.get, ("Proxymeshes", "Eyes", "Teeth", "Tongue"))) if part]
        triangles = interchange.prepare(staged, engine, target.stem, body.name, required, solid)
        settings = note = None
        # A settings file that another program holds, or that is read-only, stays as it is.
        if engine == "godot" and quality != "crowd":
            with suppress(OSError):
                settings, note = _godot_settings(target)
        staged.replace(target)
        if settings:
            file = target.with_name(target.name + ".import")
            try:
                # Those that are there keep their length. Written in place, they outlast a full disk.
                with file.open("r+b" if file.exists() else "wb") as stream:
                    stream.write(settings)
            except OSError:
                note = None
    report = dict(bytes=target.stat().st_size, triangles=triangles, bones=len(rig.data.bones))
    if credit:
        report["credit"] = credit
    if note:
        report["note"] = note
    return report
