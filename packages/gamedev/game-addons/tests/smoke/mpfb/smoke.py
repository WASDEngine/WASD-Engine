"""Exercise MPFB services, the creator and both engines' GLB layouts in a real headless worker."""

from pathlib import Path
import importlib
import json
import math
import os
import shutil
import struct
import tempfile
import warnings
import zlib

import bpy

ADDON_ID = "mpfb"
failures = []


def check(ok, message):
    if not ok:
        failures.append(message)
    return ok


def evaluated(obj):
    """(vertices, triangles, z height) of the object with its modifiers."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    owner = obj.evaluated_get(depsgraph)
    mesh = owner.to_mesh()
    zs = [v.co.z for v in mesh.vertices]
    result = (len(mesh.vertices), sum(len(p.vertices) - 2 for p in mesh.polygons), max(zs) - min(zs))
    owner.to_mesh_clear()
    return result


def main(folder):
    package = next((a.module for a in bpy.context.preferences.addons if a.module.split(".")[-1] == "mpfb"), None)
    if not check(package is not None, "MPFB is not enabled"):
        return
    services = importlib.import_module(package + ".services")
    exports = importlib.import_module(package + ".services.exportservice")
    HumanService, TargetService = services.HumanService, services.TargetService
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj)

    heights = []
    for height in (0.0, 1.0):
        macro = TargetService.get_default_macro_info_dict()
        macro["height"] = height
        human = HumanService.create_human(macro_detail_dict=macro)
        heights.append(evaluated(human)[2])
        bpy.data.objects.remove(human)
    check(heights[1] - heights[0] > 0.1, "the height slider changed the body by %.3f m" % (heights[1] - heights[0]))

    macro = TargetService.get_default_macro_info_dict()
    macro["gender"] = 1.0
    basemesh = HumanService.create_human(macro_detail_dict=macro)
    vertices, triangles, height = evaluated(basemesh)
    check(len(basemesh.data.vertices) == 19158, "base mesh has %d vertices with helpers" % len(basemesh.data.vertices))
    check(vertices == 13380 and 1.5 < height < 2.0, "visible body: %d vertices, %.2f m" % (vertices, height))

    rig = HumanService.add_builtin_rig(basemesh, "game_engine")
    if not check(rig is not None and rig.type == 'ARMATURE', "add_builtin_rig made no armature"):
        return
    bones = rig.data.bones
    check(len(bones) == 53 and [b.name for b in bones if b.parent is None] == ["Root"], "game_engine rig: %d bones" % len(bones))
    check(basemesh.parent == rig and any(m.type == 'ARMATURE' and m.object == rig for m in basemesh.modifiers),
          "the body is not bound to the rig")

    TargetService.bake_targets(basemesh)
    exports.ExportService.bake_modifiers_remove_helpers(basemesh, bake_masks=True)
    check(basemesh.data.shape_keys is None and len(basemesh.data.vertices) == 13380,
          "baked body: %d vertices, shape keys %s" % (len(basemesh.data.vertices), basemesh.data.shape_keys))
    # A face is built from the helper geometry, which is gone now: add_face says what to call it in place of.
    import wasd_mpfb
    try:
        wasd_mpfb.add_face(basemesh)
        check(False, "add_face took a body without its helper geometry")
    except ValueError as error:
        check("helpers" in str(error), "the refusal of a baked body does not name the call it replaces: %s" % error)

    rest = [v.co.copy() for v in basemesh.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh().vertices]
    basemesh.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh_clear()
    arm = rig.pose.bones["upperarm_l"]
    arm.rotation_mode = 'XYZ'
    arm.rotation_euler = (0.0, 0.0, math.radians(45))
    bpy.context.view_layer.update()
    posed_owner = basemesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
    moved = sum((a - b.co).length > 0.01 for a, b in zip(rest, posed_owner.to_mesh().vertices))
    posed_owner.to_mesh_clear()
    check(500 < moved < 6000, "posing upperarm_l moved %d vertices" % moved)
    arm.rotation_euler = (0.0, 0.0, 0.0)

    decimate = basemesh.modifiers.new("Decimate", 'DECIMATE')
    decimate.ratio = 0.25
    triangles = evaluated(basemesh)[1]
    check(triangles <= 8000, "decimated body has %d triangles" % triangles)

    path = os.path.join(folder, "mpfb_smoke.glb")
    bpy.ops.object.select_all(action='DESELECT')
    basemesh.select_set(True)
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    result = bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True)
    check(result == {'FINISHED'} and os.path.isfile(path), "glTF export failed: %s" % result)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj)
    bpy.ops.import_scene.gltf(filepath=path)
    armatures = [o for o in bpy.data.objects if o.type == 'ARMATURE']
    meshes = [o for o in bpy.data.objects if o.type == 'MESH' and o.find_armature()]
    check(len(armatures) == 1 and len(armatures[0].data.bones) == 53, "reimported armature is wrong")
    check(len(meshes) == 1 and evaluated(meshes[0])[1] == triangles, "reimported skinned body is wrong")


def second_root(package):
    return os.path.realpath(bpy.context.preferences.addons[package].preferences.mpfb_second_root)


def dressed(folder):
    """Dress a human from the asset pack, export it, and check the reimported character."""
    import wasd_addons  # the worker's module; a smoke test runs inside the worker

    assets = wasd_addons.assets(ADDON_ID)
    package = next(a.module for a in bpy.context.preferences.addons if a.module.split(".")[-1] == "mpfb")
    check(second_root(package) == os.path.realpath(assets), "MPFB's second root is %s, not the pack" % second_root(package))
    HumanService = importlib.import_module(package + ".services").HumanService
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj)
    body = HumanService.create_human()
    rig = HumanService.add_builtin_rig(body, "game_engine")

    def part(path, kind):
        return HumanService.add_mhclo_asset(os.path.join(assets, *path.split("/")), body, asset_type=kind, subdiv_levels=0)

    proxy = part("proxymeshes/proxy741/proxy741.proxy", "Proxymeshes")
    HumanService.set_character_skin(os.path.join(assets, "skins", "young_caucasian_male", "young_caucasian_male.mhmat"), body,
                                    skin_type="GAMEENGINE", material_instances=False)
    worn = [part("eyes/low-poly/low-poly.mhclo", "Eyes"), part("hair/short02/short02.mhclo", "Hair"),
            part("clothes/male_casualsuit01/male_casualsuit01.mhclo", "Clothes")]
    check(proxy is not None and len(proxy.data.vertices) == 741, "the low-poly proxy is missing or not 741 vertices")
    check(all(obj is not None and obj.find_armature() == rig for obj in worn), "eyes, hair, or clothes are not on the rig")
    check(proxy is not None and any(slot.material is not None for slot in proxy.material_slots), "the skin gave the proxy no material")
    path = os.path.join(folder, "mpfb_dressed.glb")
    bpy.ops.object.select_all(action='DESELECT')
    for obj in [rig, proxy, *worn]:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    result = bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True)
    check(result == {'FINISHED'} and os.path.isfile(path), "glTF export of the dressed human failed: %s" % result)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj)
    bpy.ops.import_scene.gltf(filepath=path)
    skinned = [o for o in bpy.data.objects if o.type == 'MESH' and o.find_armature()]
    check(len(skinned) == 4, "the reimported character has %d skinned meshes, not 4" % len(skinned))
    check(any(img.size[0] > 0 for img in bpy.data.images), "the reimported character has no textures")
    # Factory settings reset add-on preferences; the worker runs MPFB's setup again.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    check(second_root(package) == os.path.realpath(assets), "after factory settings, MPFB's second root is %s" % second_root(package))


def clear():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def read_glb(path):
    with path.open("rb") as stream:
        magic, version, length, size, kind = struct.unpack("<4sIII4s", stream.read(20))
        assert (magic, version, length, kind) == (b"glTF", 2, path.stat().st_size, b"JSON")
        return json.loads(stream.read(size))


def rows(path, data, index, width):
    """One accessor of a GLB as an array."""
    import numpy as np
    binary = path.read_bytes()
    accessor = data["accessors"][index]
    kind = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]]

    def read(part, kind, count):
        start = 28 + struct.unpack("<I", binary[12:16])[0] + data["bufferViews"][part["bufferView"]]["byteOffset"]
        return np.frombuffer(binary, kind, count, start)

    if "sparse" not in accessor:
        return read(accessor, kind, accessor["count"] * width).reshape(-1, width)
    filled = accessor["sparse"]
    table = np.zeros((accessor["count"], width), kind)
    table[read(filled["indices"], "<u4", filled["count"])] = read(filled["values"], kind, filled["count"] * width).reshape(-1, width)
    return table


def jpeg_size(stream, end):
    """Skip metadata up to the JPEG frame header without decoding the full map."""
    assert stream.read(2) == b"\xff\xd8"
    while stream.tell() + 4 <= end:
        prefix, marker, size = struct.unpack(">BBH", stream.read(4))
        assert prefix == 0xFF and marker not in (0xDA, 0xD9)
        assert size >= 2 and stream.tell() + size - 2 <= end
        if marker in (0xC0, 0xC1, 0xC2):
            assert size >= 8
            height, width = struct.unpack(">xHH", stream.read(5))
            return width, height
        stream.seek(size - 2, os.SEEK_CUR)
    raise AssertionError("Missing JPEG frame header")


def check_skin_maps(path, data, dimensions, *, crowd=False, jpeg_albedo=False):
    """Read just the embedded image headers linked to the exported skin."""
    skin, = [m for m in data["materials"] if ".body" in m["name"]]
    pbr = skin["pbrMetallicRoughness"]
    maps = [pbr["baseColorTexture"]]
    if not crowd:
        maps.extend([skin["normalTexture"], pbr["metallicRoughnessTexture"]])
        assert skin["occlusionTexture"]["index"] == pbr["metallicRoughnessTexture"]["index"]
    sources = [data["textures"][ref["index"]]["source"] for ref in maps]
    assert len(set(sources)) == len(maps)
    with path.open("rb") as stream:
        stream.seek(12)
        json_size, = struct.unpack("<I", stream.read(4))
        stream.seek(20 + json_size)
        length, kind = struct.unpack("<I4s", stream.read(8))
        assert kind == b"BIN\0" and length % 4 == 0
        start = stream.tell()
        for source in sources:
            image = data["images"][source]
            view = data["bufferViews"][image["bufferView"]]
            offset = view.get("byteOffset", 0)
            end = offset + view["byteLength"]
            assert end <= length
            stream.seek(start + offset)
            if image["mimeType"] == "image/jpeg":
                assert jpeg_albedo and source == sources[0]
                actual = jpeg_size(stream, start + end)
            else:
                assert image["mimeType"] == "image/png" and view["byteLength"] >= 24
                assert stream.read(16) == b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
                actual = struct.unpack(">II", stream.read(8))
            assert actual == dimensions, (image.get("name"), actual, dimensions)


def expect_error(operation, message):
    try:
        operation()
    except ValueError as error:
        assert message.lower() in str(error).lower(), str(error)
    else:
        raise AssertionError(f"Accepted invalid {message}")


def check_complexion(creator, body):
    """Measure color separately from the pores and creases that move in light."""
    import numpy as np

    c = creator.complexion
    # A common UV boundary. Do not draw dark pixels into the adjacent skin
    # while softening the small colored speckles in the source pigment.
    source = np.empty((64, 512, 3), "f")
    source[:, :256] = (.60, .42, .36)
    source[:, 256:] = (.13, .07, .05)
    source[:, :250:3, 1] -= .036
    delta = (source[..., 0] - source[..., 1])[:, :240].std()
    c._even_pigment(source)
    assert (source[..., 0] - source[..., 1])[:, :240].std() < .35 * delta
    assert np.allclose(source[:, 255], (.60, .42, .36), atol=.002)
    assert np.allclose(source[:, 256], (.13, .07, .05), atol=.002)

    # The furrows between the pores go on from one tile to the next.
    grain, pits = importlib.import_module(creator.__name__ + ".dermis")._pores(np.random.default_rng(3))
    furrows = np.where(pits < 1, grain + .092 * pits, np.nan)
    for tile in (furrows, furrows.T):
        assert np.nanmean(abs(tile[0] - tile[-1])) < 1.5 * np.nanmean(abs(np.diff(tile, axis=0)))

    # Sample the cheek in head space at a fixed resolution. Test both scan
    # profiles against a plain complexion to isolate added color variation.
    landmarks, _ = c._frame(body)
    z, x = np.mgrid[-32:-18:128j, 25:43:160j].astype("f")
    xyz = np.stack((x, np.zeros_like(x), z), axis=-1)
    for profile, tone in (("soft", (.64, .47, .42)), ("defined", (.4, .25, .2))):
        skin = np.full_like(xyz, tone)
        orm = np.ones_like(skin)
        height = c._face(skin, orm, xyz, landmarks, profile, 36, .1, np.random.default_rng(19))
        assert (skin[..., 0] - skin[..., 1]).std() < .005
        assert np.allclose(skin.mean(axis=(0, 1)), tone, atol=.02)
        assert c._relief(height, orm)[..., :2].std() > .008
        assert orm[..., 1].std() > .01


def exercise(folder):
    from collections import Counter
    from contextlib import redirect_stdout
    from io import StringIO

    from mathutils.bvhtree import BVHTree
    import numpy as np
    import wasd_mpfb as creator

    clear()
    target = Path(folder) / "Anna.glb"
    for args, expected in [
        ({"engine": "other"}, "engine"), ({"quality": "cheap"}, "quality"), ({"preset": "unknown"}, "preset"),
        ({"gender": "unknown"}, "gender"), ({"age": 91}, "age"), ({"build": {"weight": float("nan")}}, "weight"),
        ({"hair": "../bad"}, "hair"), ({"eyes": "ink"}, "eyes"), ({"seed": True}, "seed"), ({"seed": 7.0}, "seed"),
        ({"rig": "mixamo"}, "rig"), ({"face": "block"}, "face"), ({"ethnicity": {"asian": 0}}, "share"),
        ({"quality": "crowd", "hair": "cascade"}, "hair"), ({"cc0": True, "scan": "soft"}, "scan"),
        ({"cc0": True, "hair": "daisy"}, "hair"), ({"outfit": ["missing"]}, "clothes"), ({"capture": 1}, "capture"),
        ({"quality": "crowd", "capture": True}, "face controls"), ({"gender": 1.5}, "gender"), ({"gender": True}, "gender"),
        ({"hair_color": (255, 0, 0)}, "hair_color"), ({"hair_color": (.2, .1)}, "hair_color"), ({"skin": "toon01"}, "young_asian_female"),
    ]:
        expect_error(lambda: creator.create(target, **args), expected)
        assert not bpy.data.objects and not target.exists()
    expect_error(lambda: creator.create("relative.glb"), "absolute")

    def identity(seed):
        body = creator.human(seed=seed, quality="game", cc0=True, hair=False)
        xyz = np.empty((19158, 3), "f")
        body.data.vertices.foreach_get("co", xyz.ravel())
        assert np.isfinite(xyz).all()
        assert 1.35 < np.ptp(xyz[:13380, 2]) < 2.1
        # The bare soles stand on the floor whatever length the legs drew. Shoes go below them.
        assert abs(xyz[:13380, 2].min()) < 1e-5
        # Behind the lips the skin has the color of the gums. A pure red there glows in an open grin.
        mesh, image = body.data, next(n.image for n in body.active_material.node_tree.nodes if n.type == "TEX_IMAGE" and "albedo" in n.image.name)
        corner = next(loop.index for loop in mesh.loops if loop.vertex_index == 565)
        u, v = mesh.uv_layers.active.data[corner].uv
        width, height = image.size
        pixel = 4 * (int(v * height) * width + int(u * width))
        red, green, blue = image.pixels[pixel:pixel + 3]
        assert .3 < red < .5 and .25 < green / red < .5 and .25 < blue / red < .5, (red, green, blue)
        clear()
        return xyz

    first = identity(7)
    assert np.allclose(first, identity(7), atol=1e-6)
    assert np.max(abs(first - identity(-7))) > .002
    # Any integer is a seed: zlib.crc32 of a name fills 32 bits.
    assert np.max(abs(first - identity(2**70 + 7))) > .002
    # A script computes its numbers with NumPy, takes a color with its alpha from Blender, and may set the gender on
    # MakeHuman's scale.
    def recipe(*args, **options):
        return creator.design.recipe(creator._assets, creator.EYE_COLORS, *args, **options)

    plain = recipe("male", 40, {"asian": 1, "african": 3}, looks=.5, makeup=.25, build={"weight": .75}, seed=7, hair_color=(.5, .25, .125))
    assert plain == recipe(1, np.float32(40), {"asian": np.int64(1), "african": np.float64(3)}, looks=np.float32(.5), makeup=np.float16(.25),
                           build={"weight": np.float32(.75)}, seed=np.int32(7), hair_color=np.array((.5, .25, .125, 1)))
    between = [recipe(share, 30, cc0=True) for share in (.3, .7)]
    assert [(person["male"], person["gender"]) for person in between] == [(False, .3), (True, .7)]
    assert ["female" in str(person["paths"]["skin"]) for person in between] == [True, False]
    # The neck of the heaviest man the sliders allow is so thick that some of the hair's rays run down inside it. His
    # hair still grows from his head, not from a point 30 cm away.
    creator.human("male", age=35, seed=1904271863, build={"weight": 1, "muscle": 1}, quality="game")
    crop = bpy.data.objects["Human.hair_crop"].data.vertices
    xyz = np.empty((len(crop), 3), "f")
    crop.foreach_get("co", xyz.ravel())
    assert np.linalg.norm(xyz - np.median(xyz, axis=0), axis=1).max() < .25
    clear()

    # Hair that nobody named follows the ancestry on every tier.
    def hair(gender, ethnicity, tier):
        return creator.design.recipe(creator._assets, creator.EYE_COLORS, gender, 30, ethnicity, **tier)["hair"]

    for tier in ({}, {"quality": "game"}, {"quality": "crowd"}, {"cc0": True}, {"anatomy": "legacy"}):
        assert hair("female", "african", tier) == hair("male", {"african": 2, "asian": 1}, tier) == "afro01"
        assert hair("female", "asian", tier) == ("cascade" if tier in ({}, {"quality": "game"}) else "long01")

    # So does the straight crop of a preset. The plaits, buns and curls of the others stay.
    def cast(preset, **options):
        cuts, choose = [], creator.design.recipe

        def stop(*args, **given):
            cuts.append(choose(*args, **given)["hair"])
            raise InterruptedError
        creator.design.recipe = stop
        try:
            creator.create(target, preset, **options)
        except InterruptedError:
            return cuts[0]
        finally:
            creator.design.recipe = choose

    for tier in ({}, {"quality": "game"}, {"quality": "crowd"}, {"cc0": True}, {"anatomy": "legacy"}):
        strands = tier in ({}, {"quality": "game"})
        for preset in ("detective", "mechanic"):
            assert cast(preset, ethnicity={"african": 2, "asian": 1}, **tier) == "afro01"
            assert cast(preset, ethnicity="asian", **tier) == cast(preset, **tier) == ("crop" if strands else "short01")
            assert cast(preset, ethnicity="african", hair="long01", **tier) == "long01"
        assert cast("lead", ethnicity="african", **tier) == "afro01"
        assert cast("mentor", ethnicity="asian", **tier) == cast("mentor", **tier) == ("curls" if strands else "short01")
        assert cast("director", ethnicity="african", **tier) == cast("director", **tier) == ("braided_bun" if strands else "ponytail01")

    # Keep a user object selected while making several people in the same worker.
    bpy.ops.mesh.primitive_cube_add()
    original = bpy.context.object
    swatch = bpy.data.materials.new("Unused swatch")
    stores = ("objects", "meshes", "armatures", "images", "materials", "shape_keys", "node_groups")
    before = {k: set(getattr(bpy.data, k)) for k in stores}
    feedback = StringIO()
    with redirect_stdout(feedback):
        hero = creator.create(target, "lead", seed=7, engine="godot")
    assert "Extracting primitive:" not in feedback.getvalue()
    # A script may print the result as JSON.
    assert json.loads(json.dumps(hero)) == hero
    data = read_glb(target)
    assert hero["credit"] == data["asset"]["copyright"]
    assert all(key in hero["credit"] for key in ("Perry-Smith", "Bystedt", "by/3.0", "by-sa/4.0"))
    assert data["skins"][0]["joints"] and len(data["skins"][0]["joints"]) == hero["bones"] == 55
    assert {"eye_l", "eye_r", "pelvis", "upperarm_l", "head"} <= {n["name"] for n in data["nodes"]}
    meshes = data["meshes"]
    assert not any(any(m.get("weights", [])) for m in meshes), "The character must start at rest"
    # Godot stores a shape for every vertex of its mesh. The skin that no expression moves is a mesh of its own.
    face, still = [m for m in meshes if "WASD_Adult_" in m["name"]]
    assert face["extras"]["targetNames"] == list(creator.FACE_SHAPES)
    assert len(face["primitives"][0]["targets"]) == hero["expressions"] == 67
    assert still["name"].endswith(".body") and "targets" not in still["primitives"][0] and "extras" not in still
    assert face["primitives"][0]["material"] == still["primitives"][0]["material"]
    points = [data["accessors"][m["primitives"][0]["attributes"]["POSITION"]]["count"] for m in (face, still)]
    assert 0 < points[0] < points[1]
    assert all({"JOINTS_0", "WEIGHTS_0", "NORMAL", "TEXCOORD_0"} <= set(p["attributes"])
               for mesh in meshes for p in mesh["primitives"])
    mats = data["materials"]
    skin = mats[face["primitives"][0]["material"]]
    assert "body_wasd_folds" in skin["name"] and "TEXCOORD_1" in face["primitives"][0]["attributes"]
    check_skin_maps(target, data, (4096, 4096), jpeg_albedo=True)
    # The game's history and backups leave out a larger file.
    assert hero["bytes"] < 100 * 1024 * 1024
    # Godot's headless import compresses the maps for the graphics processor only when it is told to.
    settings = target.with_name("Anna.glb.import")
    assert 'importer="scene"' in settings.read_text() and "gltf/embedded_image_handling=2" in settings.read_text()
    assert skin.get("alphaMode", "OPAQUE") == "OPAQUE"
    eyes = next(m for m in mats if ".eyes_" in m["name"])
    assert eyes["name"].split(".eyes_")[1].startswith("hazel_shaded")
    assert eyes.get("alphaMode", "OPAQUE") == "OPAQUE"
    assert {"baseColorTexture", "metallicRoughnessTexture"} <= set(eyes["pbrMetallicRoughness"])
    for part, actions in ((".eyelash", {"blink_l", "blink_r"}), (".eyebrow", {"brows_up", "brows_down"})):
        fibers = next(m for m in meshes if part in mats[m["primitives"][0]["material"]]["name"])
        primitive = fibers["primitives"][0]
        assert mats[primitive["material"]]["alphaMode"] == "MASK"
        assert data["accessors"][primitive["attributes"]["POSITION"]]["count"] > 1000
        assert actions <= set(fibers["extras"]["targetNames"])
    groom = next(m for m in meshes if "WASD_hair_" in m["name"])
    assert "COLOR_0" in groom["primitives"][0]["attributes"]
    # Godot's strands sway by the share in their second UV set. A shape key would store all of them again.
    assert all("TEXCOORD_1" in p["attributes"] and "targets" not in p for p in groom["primitives"])
    # Keep opaque locks, translucent wisps and the fitted undercoat on
    # separate surfaces so a soft hairline cannot punch holes in the crown.
    layers = [mats[p["material"]] for p in groom["primitives"]]
    assert layers[0]["name"].startswith("WASD_hair_fibers_")
    assert layers[0].get("alphaMode", "OPAQUE") == "OPAQUE"
    assert layers[1]["name"].startswith("WASD_hair_wisps") and "_roots" in layers[2]["name"]
    assert all(m["alphaMode"] == "MASK" and "baseColorTexture" in m["pbrMetallicRoughness"] for m in layers[1:])
    # Each ribbon has two more vertices than triangles. Count separate
    # locks independently of how many samples describe each bend.
    locks = groom["primitives"][0]
    points = data["accessors"][locks["attributes"]["POSITION"]]["count"]
    triangles = data["accessors"][locks["indices"]]["count"] // 3
    assert (points - triangles) // 2 > 9500
    assert any("WASD_Knee_l" in m.get("extras", {}).get("targetNames", []) for m in meshes)
    assert "animations" not in data and hero["triangles"] > 100000

    # Unreal gets one skin and a mesh for each set of shapes, with a uniform morph array across its sections, including
    # sections which lack a particular expression in the original fitted meshes. Its import copies a whole mesh for each
    # shape, so no expression may share one with the hair, and it renames all shapes when two meshes share a name.
    path = target.with_name("Detective.glb")
    game = creator.create(path, "detective", engine="unreal", quality="game", seed=zlib.crc32(b"Detective"))
    assert not path.with_name("Detective.glb.import").exists()
    data = read_glb(path)
    check_skin_maps(path, data, (1024, 512))
    places = {n["mesh"]: i for i, n in enumerate(data["nodes"]) if "mesh" in n}
    assert sorted(places) == list(range(len(data["meshes"]))) and all(data["nodes"][i]["skin"] == 0 for i in places.values())
    assert [m["name"] for m in data["meshes"]] == ["Detective", "Detective_2", "Detective_3", "Detective_4"]
    # The skeletal mesh that Unreal joins them to is named after the node whose index comes first as text.
    assert min(places.values(), key=str) == places[0] and data["nodes"][places[0]]["name"] == "Detective"
    sets = [m.get("extras", {}).get("targetNames", []) for m in data["meshes"]]
    assert sets[0] == list(creator.FACE_SHAPES) and sorted(sets[1]) == ["WASD_Hair_Back", "WASD_Hair_Left", "WASD_Hair_Right"]
    assert sum(map(len, sets)) == len({key for keys in sets for key in keys}) and [] in sets and "WASD_Knee_l" in sum(sets, [])
    labels = [[data["materials"][p["material"]]["name"] for p in m["primitives"]] for m in data["meshes"]]
    assert all(any(part in name for name in labels[0]) for part in (".body", ".eyebrow", ".eyelash", "teeth", "tongue", ".eyes_"))
    assert all(name.startswith(("WASD_hair_fibers_silk_", "WASD_hair_wisps")) for name in labels[1])
    assert sum(".body" in name for name in sum(labels, [])) == 2
    assert sum(data["accessors"][p["indices"]]["count"] // 3 for m in data["meshes"] for p in m["primitives"]) == game["triangles"]
    assert any(m["name"].startswith("WASD_hair_wisps") and m["alphaMode"] == "MASK" for m in data["materials"])
    assert game["bytes"] < hero["bytes"] and game["triangles"] < hero["triangles"]
    fibers = next(m for m in data["materials"] if m["name"].startswith("WASD_hair_fibers_silk_"))
    albedo = fibers["pbrMetallicRoughness"]["baseColorTexture"]
    assert fibers["doubleSided"] and fibers["normalTexture"]["index"] != albedo["index"]
    for mesh, keys in zip(data["meshes"], sets):
        assert mesh.get("weights", []) == [0] * len(keys)
        for part in mesh["primitives"]:
            assert len(part.get("targets", [])) == len(keys)
            points = data["accessors"][part["attributes"]["POSITION"]]["count"]
            assert all(data["accessors"][t["POSITION"]]["count"] == points for t in part.get("targets", []))
            # A hero's strands are half of the file. Their sway stores no normals, and Unreal then keeps the strands' own.
            assert all(("NORMAL" in t) == (mesh is not data["meshes"][1]) for t in part.get("targets", []))
            assert ("COLOR_0" in part["attributes"]) == (mesh is data["meshes"][0])
            weights = data["accessors"][part["attributes"]["WEIGHTS_0"]]
            assert (weights["componentType"], weights.get("normalized")) == (5123, True)
    # The painted teeth share a mesh with the face. Interchange reads
    # red on unpainted sections unless they have explicit white colors.
    color = data["accessors"][data["meshes"][0]["primitives"][0]["attributes"]["COLOR_0"]]
    assert color["componentType"] == 5121 and color["normalized"] and color["type"] == "VEC4"
    view = data["bufferViews"][color["bufferView"]]
    with path.open("rb") as stream:
        stream.seek(12)
        size, = struct.unpack("<I", stream.read(4))
        stream.seek(28 + size + view["byteOffset"])
        assert stream.read(color["count"] * 4) == b"\xff" * (color["count"] * 4)
    assert bpy.context.object == original and bpy.context.selected_objects == [original]
    assert swatch.users == 0
    for k in stores:
        now = set(getattr(bpy.data, k))
        assert now == before[k], (k, now - before[k], before[k] - now)
    clear()
    bpy.ops.import_scene.gltf(filepath=str(path))
    loaded = [o for o in bpy.data.objects if o.type == "MESH" and o.find_armature()]
    assert len(loaded) == 4 and len({o.find_armature() for o in loaded}) == 1
    reloaded = next(o for o in loaded if o.name == "Detective")
    assert len(reloaded.find_armature().data.bones) == 55
    blocks = reloaded.data.shape_keys.key_blocks
    assert all(blocks.get(name) for name in creator.FACE_SHAPES)
    rest, posed = [np.empty(3 * len(reloaded.data.vertices), "f") for _ in range(2)]
    blocks[0].data.foreach_get("co", rest)
    for name in creator.FACE_SHAPES:
        blocks[name].data.foreach_get("co", posed)
        assert np.isfinite(posed).all() and .0003 < abs(rest - posed).max() < .06, name
    clear()

    # A first import with Godot's own settings stored the maps uncompressed in files, byte for byte as the model holds
    # them, with Godot's mark. Other models' files and the user's pictures are not among them.
    assert "note" not in hero
    data, model = read_glb(target), target.read_bytes()
    views = {image["mimeType"]: data["bufferViews"][image["bufferView"]] for image in data["images"]}
    start = 28 + struct.unpack("<I", model[12:16])[0]
    maps = {kind: model[start + view["byteOffset"]:][:view["byteLength"]] for kind, view in views.items()}

    def store(name, picture, mark='generator_parameters={\n"md5": "f22447e6091e1316b0fc0c3f22e58924"\n}\n'):
        target.with_name(name).write_bytes(picture)
        target.with_name(name + ".import").write_text('[remap]\n\nimporter="texture"\n' + mark)

    store("Anna_Human.png", maps["image/png"])
    store("Anna_Human_1.jpg", maps["image/jpeg"])
    store("Anna_male_worksuit01_fabric.png", b"of the clothes that she wore before")
    store("Anna_portrait.png", b"the user's", "")
    for other in ("two.glb", "new.gltf", "old.FBX", "red.blend", "big.dae", "far.vrm"):
        target.with_name("Anna_" + other).touch()
        store(f"Anna_{other.split('.')[0]}_Human.png", b"another model's")
    chosen = '[remap]\n\nimporter="scene"\n\n[params]\n\nnodes/root_scale=2.0\ngltf/embedded_image_handling=1\ngltf/texture_map_mode=1\n'
    settings.write_text(chosen)
    # The game shows a stored map that the project painted over, so its settings stay, as every other choice does.
    choose = creator.delivery._godot_settings
    target.with_name("Anna_Human.png").write_bytes(b"painted over")
    assert choose(target) == (None, None)
    # Once the model is deleted, nothing shows that map, and nothing tells it from the others. The same goes for one
    # that Git LFS has not fetched.
    target.unlink()
    for stand_in in (None, b"version https://git-lfs.github.com/spec/v1\n", b""):
        if stand_in is not None:
            target.write_bytes(stand_in)
        text, note = choose(target)
        assert text.decode() == chosen.replace("handling=1", "handling=2") and "painted" in note, note
    target.write_bytes(model)
    target.with_name("Anna_Human.png").write_bytes(maps["image/png"])
    plain = creator.create(target, "runner", quality="game", cc0=True, capture=False)
    assert "credit" not in plain and "copyright" not in read_glb(target)["asset"]
    assert settings.read_text() == chosen.replace("handling=1", "handling=2")
    assert "Anna.glb.import" in plain["note"] and plain["note"].endswith(
        ": Anna_Human.png, Anna_Human_1.jpg, Anna_male_worksuit01_fabric.png."), plain["note"]
    assert "painted" not in plain["note"]
    for own in ("gltf/embedded_image_handling=3\n", "gltf/embedded_image_handling=2\n", "gltf/embedded_image_handling=0\r\n"):
        settings.write_bytes(own.encode())
        assert choose(target) == (None, None)
    # A Web or phone game with many people can leave out the 52 capture controls. The people still speak and feel.
    assert plain["expressions"] == 15
    data = read_glb(target)
    face, still = [m for m in data["meshes"] if "WASD_Adult_" in m["name"]]
    assert face["extras"]["targetNames"] == list(creator.EXPRESSIONS)
    # Where the rest of the skin ends, the face goes on beneath it. What lies behind the skin would show through a crack
    # between two edges, which an expression opens by however little.
    def outline(mesh):
        section = mesh["primitives"][0]
        points = [tuple(p) for p in rows(target, data, section["attributes"]["POSITION"], 3).tolist()]
        corners = [points[i] for i in rows(target, data, section["indices"], 1).ravel()]
        sides = Counter(frozenset((corners[i], corners[i - i % 3 + (i + 1) % 3])) for i in range(len(corners)))
        return set(points), {point for side, count in sides.items() if count == 1 for point in side}

    (points, end), (_, edge) = outline(face), outline(still)
    assert len(edge & points) > 50 and not edge & end
    lite = creator.create(target, "runner", quality="crowd", engine="unreal")
    assert lite["bones"] == 53 and lite["expressions"] == 0 and lite["bytes"] < plain["bytes"]
    data = read_glb(target)
    assert [m["name"] for m in data["meshes"]] == ["Anna"] and all("targets" not in p for p in data["meshes"][0]["primitives"])
    # Her plaits need hero or game quality. This bob has the outline nearest to theirs.
    assert any(".hair_bob02" in m["name"] for m in data["materials"])
    check_skin_maps(target, data, (512, 512), crowd=True)
    body = creator.human(hair="daisy", scan=False, quality="cinematic", seed=2**70)
    check_complexion(creator, body)
    # The fitted plate should catch a narrower highlight than the knuckle.
    # Read only the relevant texels, avoiding an extra full 8K buffer.
    nodes = body.active_material.node_tree.nodes
    orm = next(n.image for n in nodes if n.type == "TEX_IMAGE" and "_orm" in n.image.name)
    uv = {loop.vertex_index: body.data.uv_layers.active.data[loop.index].uv.copy() for loop in body.data.loops}
    width, height = orm.size

    def roughness(point):
        x, y = int(point.x * width), int(point.y * height)
        return orm.pixels[4 * (y * width + x) + 1]

    for hand in (0, 6668):
        for root, knuckle in ((2766, 2687), (2068, 1984), (2260, 2176), (2452, 2368), (2644, 2560)):
            center = (uv[hand + root] + uv[hand + root + 1]) / 2
            assert roughness(center) + .1 < roughness(uv[hand + knuckle])
    expect_error(lambda: creator.add_face(body, shapes=["bad"]), "shapes")
    report = creator.add_face(body)
    assert report["eye_bones"] == ["eye_l", "eye_r"]
    keys = body.data.shape_keys

    def motion(blocks, action):
        rest, posed = [np.empty((len(blocks[0].data), 3), "f") for _ in range(2)]
        blocks[0].data.foreach_get("co", rest.ravel())
        blocks[action].data.foreach_get("co", posed.ravel())
        return posed - rest

    # Exercise the fitted rig before export. The two mouth corners move
    # independently. Lip contact can be restored with the jaw still open.
    face = {name: motion(keys.key_blocks, name) for name in report["shapes"]}
    assert len(face) == 67 and set(face) == set(creator.FACE_SHAPES)
    for side, near, far in (("Left", 10374, 3706), ("Right", 3706, 10374)):
        smile = face["mouthSmile" + side]
        assert smile[near, 2] > .004 and abs(smile[far, 2]) < .0001
        assert np.allclose(face["eyeBlink" + side], face["blink_" + side[0].lower()])
    opening = face["jawOpen"]
    assert opening[474, 2] - opening[493, 2] > .012
    closed = opening + face["mouthClose"]
    assert np.linalg.norm(closed[474] - closed[493]) < .0001
    assert np.allclose(face["jawLeft"], -face["jawRight"])
    parts = creator._parts(body)
    teeth = parts["Teeth"].data.shape_keys.key_blocks
    slide = motion(teeth, "jawLeft")
    moved = slide[:, 0] > .001
    assert moved.any() and (~moved).any()
    assert np.allclose(slide[moved], slide[moved][0], atol=1e-6)
    opened = motion(teeth, "jawOpen")
    assert np.allclose(opened[~moved], 0) and opened[moved, 2].min() < -.01
    tongue = motion(parts["Tongue"].data.shape_keys.key_blocks, "tongueOut")
    assert tongue[:, 1].min() < -.02 and abs(tongue[:, 1]).min() < .012
    eyes = parts["Eyes"].data.shape_keys.key_blocks
    for side, sign in (("Left", 1), ("Right", -1)):
        active = np.array([v.co.x * sign > 0 for v in eyes[0].data])
        for direction in ("Up", "Down", "In", "Out"):
            delta = motion(eyes, "eyeLook" + direction + side)
            assert abs(delta[active]).max() > .001 and np.allclose(delta[~active], 0)
    expect_error(lambda: creator.add_face(body), "once")
    # The bulge of the cornea stays behind the lids of narrowed and wide eyes, and the upper lid in front of a lower one
    # that two shapes raise past it.
    rest = np.array([v.co for v in keys.key_blocks[0].data])
    globes = BVHTree.FromPolygons([v.co for v in eyes[0].data], [p.vertices[:] for p in parts["Eyes"].data.polygons])
    narrow = ["eyeSquintLeft", "eyeSquintRight"]
    raised = narrow + ["cheekSquintLeft", "cheekSquintRight"]
    for shapes in (["squint"], ["disgusted"], ["surprised"], narrow, raised):
        posed = rest + sum(face[name] for name in shapes)
        for offset in (0, 6784):
            upper, lower = (posed[np.sort(rim - offset)] for rim in (creator.follicles.UPPER, creator.follicles.LOWER))
            for x, y, z in (*upper, *lower):
                globe = globes.ray_cast((x, -1, z), (0, 1, 0))[0]
                assert globe is None or y < globe.y, (shapes, y - globe.y)
            upper = upper[np.argsort(upper[:, 0])]
            height, depth = (np.interp(lower[:, 0], upper[:, 0], upper[:, axis]) for axis in (2, 1))
            past = lower[:, 2] > height
            assert past.any() == (shapes is raised) and (depth[past] < lower[past, 1]).all(), (shapes, depth[past] - lower[past, 1])
    # A blink on top of them hides the lower rim behind the upper lid.
    posed = (rest + sum(face[name] for name in raised + ["blink_l", "blink_r"])).tolist()
    skin = BVHTree.FromPolygons(posed, [p.vertices[:] for p in body.data.polygons if max(p.vertices) < 13380])
    for rim in (creator.follicles.LOWER, creator.follicles.LOWER - 6784):
        for x, y, z in (posed[index] for index in rim[3:-3]):
            assert skin.ray_cast((x, -1, z), (0, 1, 0))[0].y < y - .0005, (x, y, z)

    for kind, action in (("Eyelashes", "blink_l"), ("Eyebrows", "brows_up")):
        fibers = creator._parts(body)[kind]
        fit, weights = creator.follicles.fitting(fibers.data)
        assert np.allclose(weights.sum(axis=1), 1)
        delta = motion(fibers.data.shape_keys.key_blocks, action)
        expected = np.einsum("ij,ijk->ik", weights, motion(keys.key_blocks, action)[fit])
        assert np.isfinite(delta).all() and np.max(abs(delta)) > .001
        # The roots must follow the same skin even when lash tips curl downward.
        stride = 2 * creator.follicles._STEPS
        assert np.allclose(delta[::stride], expected[::stride], atol=1e-6)
        if kind == "Eyelashes":
            assert (delta - expected)[:, 2].min() < -.001
        else:
            assert np.allclose(delta, expected, atol=1e-6)
            palette = next(n.image for n in fibers.active_material.node_tree.nodes if n.type == "TEX_IMAGE")
            alpha = np.asarray(palette.pixels[:])[3::4]
            assert .26 < alpha.min() < .4 and .7 < alpha.max() < 1

    expect_error(lambda: creator.export(body, target, texture_size=8193), "8192")
    # A person is finished without its settings when they cannot be changed.
    for file in target.parent.glob("Anna_Human*"):
        file.unlink()
    settings.write_text(chosen)
    settings.chmod(0o444)
    assert b"handling=2" in choose(target)[0]
    small = creator.export(body, target, texture_size=512, refine=False)
    assert os.access(settings, os.W_OK) or "note" not in small and settings.read_text() == chosen
    settings.chmod(0o644)
    if os.name == "posix":
        import resource
        limits = resource.getrlimit(resource.RLIMIT_FSIZE)

        def fill(path):
            """Let no file grow or change from here on, as on a full disk."""
            made = choose(path)
            resource.setrlimit(resource.RLIMIT_FSIZE, (0, limits[1]))
            return made

        creator.delivery._godot_settings = fill
        try:
            small = creator.export(body, target, texture_size=512, refine=False)
        finally:
            resource.setrlimit(resource.RLIMIT_FSIZE, limits)
            creator.delivery._godot_settings = choose
        assert "note" not in small and settings.read_text() == chosen
    assert tuple(orm.size) == (8192, 8192)
    assert body.data.shape_keys == keys and len(body.data.vertices) == 19158
    assert "Elvaerwyn" in small["credit"] and "Perry-Smith" not in small["credit"]
    data = read_glb(target)
    check_skin_maps(target, data, (512, 512), jpeg_albedo=True)
    assert "elvs_daisy_hair" in data["asset"]["copyright"]
    # WASD Engine 1.2.1 to 1.3.0 saved no credit with a person, only marks on the scanned skin and the hair.
    credit = body["wasd_credit"]
    del body["wasd_credit"]
    body["wasd_scan"], parts["Hair"]["wasd_cut"] = "soft", "daisy"
    old = creator.export(body, target, texture_size=512, refine=False)
    assert all(key in old["credit"] for key in ("Perry-Smith", "Elvaerwyn")) and old["credit"] == read_glb(target)["asset"]["copyright"]
    # An empty one is a person of system assets alone.
    body["wasd_credit"] = ""
    assert "credit" not in creator.export(body, target, texture_size=512, refine=False)
    body["wasd_credit"] = credit
    # A face's own NLA clip must survive the clothing masks and subdivision.
    blink = keys.key_blocks["blink_l"]
    for frame, value in ((1, 0.), (3, 1.), (5, 0.)):
        blink.value = value
        blink.keyframe_insert("value", frame=frame)
    action = keys.animation_data.action
    action.name = "Wink"
    keys.animation_data.action = None
    keys.animation_data.nla_tracks.new().strips.new("Wink", 1, action)
    creator.export(body, target, texture_size=512, refine=True)
    assert any(a["name"] == "Wink" and any(c["target"]["path"] == "weights" for c in a["channels"])
               for a in read_glb(target)["animations"])
    # A failure after fitting must neither replace a good GLB nor delete the active human.
    saved = target.read_bytes()
    source = creator.delivery.interchange.prepare
    def fail(*args):
        print("Export diagnostic")
        raise ValueError("Interrupted export")
    try:
        creator.delivery.interchange.prepare = fail
        with redirect_stdout(feedback):
            expect_error(lambda: creator.create(target, quality="crowd"), "Interrupted export")
        assert "Export diagnostic" in feedback.getvalue()
    finally:
        creator.delivery.interchange.prepare = source
    assert target.read_bytes() == saved and body.data.shape_keys == keys
    clear()


def clips(folder):
    from mathutils.bvhtree import BVHTree
    import wasd_mpfb
    # A human for a crowd: the 1,460-triangle proxy, less what its clothes hide, with painted low-poly eyes and
    # without brows, lashes, or teeth, and dressed in one asset given by its name. Its rig waves and has an NLA track
    # that nods and a muted one that idles: the export writes the wave and the nod as its clips, and neither the idle nor
    # another action of the file that moves the same bones, and leaves the tracks as they were.
    clear()
    body = wasd_mpfb.human("male", age=35, detail="low", outfit="male_casualsuit01", hair="afro01")
    arm = body.parent.pose.bones["upperarm_l"]
    arm.rotation_mode = 'XYZ'
    actions = {}
    for name, keys in (("Bow", ((1, 0.0), (10, 30.0))), ("Idle", ((1, 0.0), (8, 5.0))), ("Nod", ((1, 0.0), (6, 15.0))),
                       ("Wave", ((1, 0.0), (12, 60.0), (24, 0.0)))):
        if body.parent.animation_data is not None:
            body.parent.animation_data.action = None
        for frame, angle in keys:
            arm.rotation_euler = (0.0, 0.0, math.radians(angle))
            arm.keyframe_insert("rotation_euler", frame=frame)
        actions[name] = body.parent.animation_data.action
        actions[name].name = name
    tracks = body.parent.animation_data.nla_tracks
    tracks.new().strips.new("Nod", 1, actions["Nod"])
    muted = tracks.new()
    muted.strips.new("Idle", 1, actions["Idle"])
    muted.mute = True
    path = os.path.join(folder, "mpfb_crowd.glb")
    made = wasd_mpfb.export(body, path, texture_size=512)
    proxy = next((count for name, count in made["triangles"].items() if "proxy741" in name), 0)
    check(500 < proxy <= 1460 and not any(name.split(".")[-1].startswith("Human") for name in made["triangles"]) and made["bones"] == 53 and made["bytes"] < 4000000
          and not any(word in name for name in made["triangles"] for word in ("eyebrow", "eyelashes", "teeth"))
          and any("male_casualsuit01" in name for name in made["triangles"]),
          "a human for a crowd has %s and %d bytes" % (made["triangles"], made["bytes"]))
    data = open(path, "rb").read()
    scene = json.loads(data[20:20 + struct.unpack("<I", data[12:16])[0]])
    clips = {clip.get("name"): {scene["nodes"][channel["target"]["node"]].get("name") for channel in clip["channels"]} for clip in scene.get("animations", [])}
    check(sorted(clips) == ["Nod", "Wave"] and "upperarm_l" in clips["Wave"] and muted.mute and not muted.strips[0].mute,
          "the waving human's file has the clips %s, and the muted track is muted %s with its strip muted %s"
          % ({name: len(nodes) for name, nodes in clips.items()}, muted.mute, muted.strips[0].mute))
    check(any("WASD_Adult_" in mesh["name"] for mesh in scene["meshes"]), "an adult for a crowd is exported without the bind-pose marker")
    # The cards of an afro lean every way. Lit as one round mass, none of them is a dark dash in light hair.
    afro = next(mesh for mesh in scene["meshes"] if "afro01" in mesh["name"])["primitives"][0]["attributes"]
    at, normals = (rows(Path(path), scene, afro[key], 3) for key in ("POSITION", "NORMAL"))
    out = at - (at.min(0) + at.max(0)) / 2
    away = (normals * out).sum(1) / (out ** 2).sum(1) ** .5
    check(away.min() > .5, "a card of the afro faces the head: %.2f" % away.min())
    # The crowd guide thins such a person with Decimate modifiers, above the Armature modifier or below it.
    for part in body.parent.children:
        if "male_casualsuit01" in part.name or "proxy741" in part.name:
            part.modifiers.new("Decimate", "DECIMATE").ratio = .3
    thin = wasd_mpfb.export(body, path, texture_size=512)["triangles"]
    check(all(thin[name] < .4 * count if name.endswith(("male_casualsuit01", "proxy741")) else thin[name] == count
              for name, count in made["triangles"].items()), "a thinned human for a crowd has %s of %s" % (thin, made["triangles"]))
    clear()
    body = wasd_mpfb.human("female", age=12, detail="low", hair=False, outfit=())
    check(not any("WASD_Adult_" in part.data.name for part in body.parent.children if part.type == "MESH"), "a child for a crowd received the adult marker")
    # The neck that is drawn hides no hair on the nape, which is as thick there as above, also where the neck is slender.
    for quality in ("crowd", "game"):
        clear()
        body = wasd_mpfb.human("female", quality=quality, hair="afro01", outfit=())
        hair = next(part for part in body.parent.children if "afro01" in part.name)
        skin = next((part for part in body.parent.children if "proxy741" in part.name), body)
        points = [point.co.copy() for point in hair.data.vertices]
        low, back = (sorted(point[axis] for point in points)[int(share * len(points))] for axis, share in ((2, .15), (1, .5)))
        neck = BVHTree.FromPolygons([point.co for point in skin.data.vertices],
                                    [face.vertices[:] for face in skin.data.polygons if skin != body or max(face.vertices) < 13380])
        nape = [index for index, point in enumerate(points) if point.z < low and point.y > back]
        off = min((points[index] - spot).dot(normal) for index in nape for spot, normal, _, _ in [neck.find_nearest(points[index])])
        thick = min(hair.data.color_attributes["Color"].data[index].color[3] for index in nape)
        check(len(nape) > 100 and off > .002 and thick > .4,
              "%d points of an afro at quality %s end %.4f m off the nape, %.2f of the hair thick" % (len(nape), quality, off, thick))
    # A modifier would take the shape keys of a face or of clothes that crease with it: the refusal names the modifier.
    clear()
    body = wasd_mpfb.human("male", quality="game", hair=False)
    suit = next(part for part in body.parent.children if "suit" in part.name)
    suit.modifiers.new("Thinner", "DECIMATE").ratio = .3
    try:
        wasd_mpfb.export(body, path)
        check(False, "a Decimate modifier on a mesh with shape keys was ignored")
    except ValueError as error:
        check("Thinner" in str(error) and "shape_key_clear" in str(error), "the refusal of a modifier says %s" % error)
    suit.shape_key_clear()
    before = sum(len(face.vertices) - 2 for face in suit.data.polygons)
    check(wasd_mpfb.export(body, path)["triangles"][suit.name] < .4 * before, "clothes without shape keys were not thinned")


def bare(folder):
    # MPFB's own services build a body on rigs that human() does not finish. Its shape is still in their target keys:
    # the export writes the body in that shape, and add_face makes it the rest shape of a face that moves.
    import wasd_addons
    import wasd_mpfb
    from bl_ext.wasd.mpfb.services import HumanService, TargetService
    path = os.path.join(folder, "bare.glb")
    eyes = os.path.join(wasd_addons.assets("mpfb"), "eyes", "high-poly", "high-poly.mhclo")
    skin = os.path.join(wasd_addons.assets("mpfb"), "skins", "young_asian_male", "young_asian_male.mhmat")
    for rig, head in (("mixamo", "mixamorig:Head"), ("default", "head")):
        clear()
        macro = TargetService.get_default_macro_info_dict()
        macro["height"] = 1.0
        body = HumanService.create_human(macro_detail_dict=macro)
        HumanService.add_builtin_rig(body, rig)
        HumanService.set_character_skin(skin, body, skin_type="GAMEENGINE")
        HumanService.add_mhclo_asset(eyes, body, asset_type="Eyes", subdiv_levels=0)
        targets, height = list(body.data.shape_keys.key_blocks.keys()), evaluated(body)[2]

        def stands():
            data = read_glb(Path(path))
            # MPFB's own materials are see-through, and a game would draw the inside of the head through the face.
            check([m["name"] for m in data["materials"] if m.get("alphaMode")] == [], "a bare body has a see-through skin or eyes")
            skin = next(m for m in data["meshes"] if "high-poly" not in m["name"])
            parts = [data["accessors"][m["primitives"][0]["attributes"]["POSITION"]] for m in data["meshes"] if "high-poly" not in m["name"]]
            return max(part["max"][1] for part in parts) - min(part["min"][1] for part in parts), skin.get("extras", {}).get("targetNames", [])

        wasd_mpfb.export(body, path)
        tall, names = stands()
        check(abs(tall - height) < .002 and names == [] and list(body.data.shape_keys.key_blocks.keys()) == targets,
              "a bare body of %.3f m is exported %.3f m tall with the shapes %s" % (height, tall, names))
        made = wasd_mpfb.add_face(body)
        bones = body.parent.data.bones
        check(made["eye_bones"] == ["eye_l", "eye_r"] and all(bones[name].parent.name == head for name in made["eye_bones"]),
              "the eyes of a bare body on the %s rig hang on %s" % (rig, made["eye_bones"]))
        wasd_mpfb.export(body, path)
        # A person with a face that carries no quality, as WASD Engine 1.3.0 saved it, keeps its maps of 2048 pixels and
        # its finer mesh, whose crown is rounded off by 3 mm.
        check_skin_maps(Path(path), read_glb(Path(path)), (2048, 2048), crowd=True)
        tall, names = stands()
        check(abs(tall - height) < .005 and names == list(wasd_mpfb.FACE_SHAPES), "a bare body of %.3f m with a face is %.3f m tall and has %d shapes" % (height, tall, len(names)))


def carried(folder):
    # A prop on a bone goes with the bone in both engines, with what hangs on it. A part that is hidden or locked while
    # someone works on the others, or a hidden rig, is exported and stays so. hide_viewport leaves a part out, as does a
    # place outside of the view layer, where a cutter may be parked.
    import wasd_mpfb
    import numpy as np
    from mathutils import Euler, Matrix
    path = Path(folder, "carried.glb")
    for engine in ("godot", "unreal"):
        clear()
        body = wasd_mpfb.human("male", detail="low", engine=engine)
        rig = body.parent
        props = {}

        def hang(name, parent, bone=None, count=1):
            """Hang a flat fan of triangles, told apart by their count, or an empty on a bone or on another prop."""
            mesh = bpy.data.meshes.new(name) if count else None
            if mesh:
                mesh.from_pydata([(0, 0, 0)] + [(.03 - .01 * i, 0, .1 * i) for i in range(count + 1)], [],
                                 [(0, i + 1, i + 2) for i in range(count)])
            prop = props[name] = bpy.data.objects.new(name, mesh)
            bpy.context.collection.objects.link(prop)
            prop.parent = parent
            if bone:
                prop.parent_type, prop.parent_bone = "BONE", bone
            prop.matrix_basis = Matrix.LocRotScale((.01, .02, 0), Euler((.3, 1.2, -.4)), (2, 1, -1))
            return prop

        sword = hang("Sword", rig, "hand_r")
        gem = hang("Gem", sword, count=2)
        hang("Shine", gem, count=3)
        hang("Lamp", hang("Handle", rig, "hand_l", count=0), count=4)
        hang("Mark", sword, count=0)
        sheath = hang("Sheath", sword, count=5)
        sheath.hide_viewport = True
        hang("Strap", sheath, count=6)
        for parked in (hang("Cutter", gem, count=7), hang("Spare", rig, "hand_l", count=8)):
            hang(parked.name + "Tip", parked, count=9)
            bpy.context.collection.objects.unlink(parked)
        gem.hide_select = True
        bpy.context.view_layer.update()
        places = {name: np.array([(x, z, -y) for x, y, z in (prop.matrix_world @ v.co for v in prop.data.vertices)])
                  for name, prop in props.items() if prop.data}
        hair = next(part for part in rig.children if "short02" in part.name)
        for obj in (rig, hair):
            obj.hide_set(True)
        # The hand is raised as the export starts, and the sword with it.
        rig.pose.bones["upperarm_r"].rotation_mode = "XYZ"
        rig.pose.bones["upperarm_r"].rotation_euler.z = 1
        # On a Mac, NumPy warns of divisions by zero in products of single precision that hold none.
        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            made = wasd_mpfb.export(body, path)
        carries = {"Sword": 1, "Gem": 2, "Shine": 3, "Lamp": 4}
        check(rig.hide_get() and hair.hide_get() and gem.hide_select and hair.name in made["triangles"]
              and {name: count for name, count in made["triangles"].items() if name in props} == carries,
              "a person with a sword and hidden hair has %s for %s" % (made["triangles"], engine))
        if failures:
            return
        # The exporter would put a skinned mesh that hangs on a prop in a wrong place.
        cape = hang("Cape", sword)
        cape.modifiers.new("Armature", "ARMATURE").object = rig
        expect_error(lambda: wasd_mpfb.export(body, path), "Cape hangs on Sword but has an Armature modifier")
        data = read_glb(path)
        nodes, joints = data["nodes"], data["skins"][0]["joints"]
        if engine == "godot":
            above = {nodes[i]["name"]: node["name"] for node in nodes for i in node.get("children", []) if nodes[i]["name"] in props}
            check(above == {"Sword": "hand_r", "Gem": "Sword", "Shine": "Gem", "Handle": "hand_l", "Lamp": "Handle"}
                  and not any("skin" in node for node in nodes if node["name"] in props), "the props hang on %s" % above)
            continue
        check(not any(nodes[i].get("children") for i in range(len(nodes)) if nodes[i].get("name") in props)
              and all(i in joints for joint in joints for i in nodes[joint].get("children", [])), "a joint of Unreal's carries a node")
        for name, count in carries.items():
            section, = [p for m in data["meshes"] for p in m["primitives"] if data["accessors"][p["indices"]]["count"] == 3 * count]
            used = section["attributes"]
            at, normals = (rows(path, data, used[key], 3) for key in ("POSITION", "NORMAL"))
            check(max(min(np.linalg.norm(point - corner) for point in at) for corner in places[name]) < 1e-4,
                  "the %s is at %s, not at %s" % (name, at, places[name]))
            turn = rows(path, data, section["indices"], 1).ravel()
            front = np.cross(at[turn[1]] - at[turn[0]], at[turn[2]] - at[turn[0]])
            check((normals @ front > .99 * np.linalg.norm(front)).all(), "the %s is lit from its back" % name)
            bound = {nodes[joints[i]]["name"] for i in rows(path, data, used["JOINTS_0"], 4)[:, 0]}
            check(bound == {"hand_l" if name == "Lamp" else "hand_r"} and (rows(path, data, used["WEIGHTS_0"], 4) == [65535, 0, 0, 0]).all(),
                  "the %s hangs on %s" % (name, bound))


folder = tempfile.mkdtemp(prefix="wasd-smoke-mpfb-")
try:
    main(folder)
    if not failures:
        exercise(folder)
    if not failures:
        clips(folder)
    if not failures:
        bare(folder)
    if not failures:
        carried(folder)
    if not failures:
        dressed(folder)
except Exception as error:  # report, do not crash the harness
    import traceback
    traceback.print_exc()
    failures.append("%s: %s" % (type(error).__name__, error))
finally:
    shutil.rmtree(folder, ignore_errors=True)
if failures:
    print("SMOKE_FAIL " + "; ".join(failures))
    raise SystemExit(1)
print("SMOKE_PASS " + ADDON_ID)
