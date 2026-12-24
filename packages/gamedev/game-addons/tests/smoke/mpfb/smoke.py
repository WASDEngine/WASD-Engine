"""Exercise MPFB services, the creator and both engines' GLB layouts in a real headless worker."""

from pathlib import Path
import importlib
import json
import math
import os
import shutil
import struct
import tempfile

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
        assert kind == b"BIN\0"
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
    from contextlib import redirect_stdout
    from io import StringIO

    import numpy as np
    import wasd_mpfb as creator

    clear()
    target = Path(folder) / "Anna.glb"
    for args, expected in [
        ({"engine": "other"}, "engine"), ({"quality": "cheap"}, "quality"), ({"preset": "unknown"}, "preset"),
        ({"gender": "unknown"}, "gender"), ({"age": 91}, "age"), ({"build": {"weight": float("nan")}}, "weight"),
        ({"hair": "../bad"}, "hair"), ({"eyes": "ink"}, "eyes"), ({"seed": True}, "seed"),
        ({"rig": "mixamo"}, "rig"), ({"face": "block"}, "face"), ({"ethnicity": {"asian": 0}}, "share"),
        ({"quality": "crowd", "hair": "cascade"}, "hair"), ({"cc0": True, "scan": "soft"}, "scan"),
        ({"cc0": True, "hair": "daisy"}, "hair"), ({"outfit": ["missing"]}, "clothes"),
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
        clear()
        return xyz

    first = identity(7)
    assert np.allclose(first, identity(7), atol=1e-6)
    assert np.max(abs(first - identity(-7))) > .002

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
    data = read_glb(target)
    assert hero["credit"] == data["asset"]["copyright"]
    assert all(key in hero["credit"] for key in ("Perry-Smith", "Bystedt", "by/3.0", "by-sa/4.0"))
    assert data["skins"][0]["joints"] and len(data["skins"][0]["joints"]) == hero["bones"] == 55
    assert {"eye_l", "eye_r", "pelvis", "upperarm_l", "head"} <= {n["name"] for n in data["nodes"]}
    meshes = data["meshes"]
    assert not any(any(m.get("weights", [])) for m in meshes), "The character must start at rest"
    face = next(m for m in meshes if "WASD_Adult_" in m["name"])
    assert face["extras"]["targetNames"] == list(creator.FACE_SHAPES)
    assert len(face["primitives"][0]["targets"]) == hero["expressions"] == 67
    assert all({"JOINTS_0", "WEIGHTS_0", "NORMAL", "TEXCOORD_0"} <= set(p["attributes"])
               for mesh in meshes for p in mesh["primitives"])
    mats = data["materials"]
    skin = mats[face["primitives"][0]["material"]]
    assert "body_wasd_folds" in skin["name"] and "TEXCOORD_1" in face["primitives"][0]["attributes"]
    check_skin_maps(target, data, (8192, 8192), jpeg_albedo=True)
    assert skin.get("alphaMode", "OPAQUE") == "OPAQUE"
    eyes = next(m for m in mats if ".eyes_" in m["name"])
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
    assert "WASD_Hair_Left" in groom["extras"]["targetNames"]
    # Keep opaque locks, translucent wisps and the fitted undercoat on
    # separate surfaces so a soft hairline cannot punch holes in the crown.
    layers = [mats[p["material"]] for p in groom["primitives"]]
    assert layers[0]["name"].startswith("WASD_hair_fibers_")
    assert layers[0].get("alphaMode", "OPAQUE") == "OPAQUE"
    assert layers[1]["name"].startswith("WASD_hair_wisps") and "_roots" in layers[2]["name"]
    assert all(m["alphaMode"] == "MASK" and "baseColorTexture" in m["pbrMetallicRoughness"] for m in layers[1:])
    assert all(len(p["targets"]) == len(groom["extras"]["targetNames"]) for p in groom["primitives"])
    # Each ribbon has two more vertices than triangles. Count separate
    # locks independently of how many samples describe each bend.
    locks = groom["primitives"][0]
    points = data["accessors"][locks["attributes"]["POSITION"]]["count"]
    triangles = data["accessors"][locks["indices"]]["count"] // 3
    assert (points - triangles) // 2 > 9500
    assert any("WASD_Knee_l" in m.get("extras", {}).get("targetNames", []) for m in meshes)
    assert "animations" not in data and hero["triangles"] > 100000

    # Unreal gets one skin and a uniform morph array across sections, including
    # sections which lack a particular expression in the original fitted meshes.
    path = target.with_name("Detective.glb")
    game = creator.create(path, "detective", engine="unreal", quality="game")
    data = read_glb(path)
    check_skin_maps(path, data, (1024, 512))
    mesh, = data["meshes"]
    node, = [n for n in data["nodes"] if "mesh" in n]
    assert node["skin"] == 0 and node["mesh"] == 0 and len(mesh["primitives"]) >= 8
    keys = mesh["extras"]["targetNames"]
    assert set(creator.FACE_SHAPES) <= set(keys)
    assert mesh["weights"] == [0] * len(keys)
    assert any(m["name"].startswith("WASD_hair_wisps") and m["alphaMode"] == "MASK" for m in data["materials"])
    assert game["bytes"] < hero["bytes"] and game["triangles"] < hero["triangles"]
    fibers = next(m for m in data["materials"] if m["name"].startswith("WASD_hair_fibers_silk_"))
    albedo = fibers["pbrMetallicRoughness"]["baseColorTexture"]
    assert fibers["doubleSided"] and fibers["normalTexture"]["index"] != albedo["index"]
    for part in mesh["primitives"]:
        assert len(part["targets"]) == len(keys)
        points = data["accessors"][part["attributes"]["POSITION"]]["count"]
        assert data["accessors"][part["attributes"]["COLOR_0"]]["count"] == points
        assert all(data["accessors"][t["POSITION"]]["count"] == points for t in part["targets"])
    # The painted teeth share a mesh with the body. Interchange reads
    # red on unpainted sections unless they have explicit white colors.
    color = data["accessors"][mesh["primitives"][0]["attributes"]["COLOR_0"]]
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
    reloaded, = [o for o in bpy.data.objects if o.type == "MESH" and o.find_armature()]
    assert len(reloaded.find_armature().data.bones) == 55
    blocks = reloaded.data.shape_keys.key_blocks
    assert all(blocks.get(name) for name in creator.FACE_SHAPES)
    rest, posed = [np.empty(3 * len(reloaded.data.vertices), "f") for _ in range(2)]
    blocks[0].data.foreach_get("co", rest)
    for name in creator.FACE_SHAPES:
        blocks[name].data.foreach_get("co", posed)
        assert np.isfinite(posed).all() and .0003 < abs(rest - posed).max() < .06, name
    clear()

    plain = creator.create(target, "runner", quality="game", cc0=True)
    assert "credit" not in plain and "copyright" not in read_glb(target)["asset"]
    lite = creator.create(target, "runner", quality="crowd", engine="unreal")
    assert lite["bones"] == 53 and lite["expressions"] == 0 and lite["bytes"] < plain["bytes"]
    data = read_glb(target)
    assert all("targets" not in p for p in data["meshes"][0]["primitives"])
    check_skin_maps(target, data, (512, 512), crowd=True)
    body = creator.human(hair="daisy", scan=False)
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
    small = creator.export(body, target, texture_size=512, refine=False)
    assert tuple(orm.size) == (8192, 8192)
    assert body.data.shape_keys == keys and len(body.data.vertices) == 19158
    assert "Elvaerwyn" in small["credit"] and "Perry-Smith" not in small["credit"]
    data = read_glb(target)
    check_skin_maps(target, data, (512, 512), jpeg_albedo=True)
    assert "elvs_daisy_hair" in data["asset"]["copyright"]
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
    import wasd_mpfb
    # A human for a crowd: the 1,460-triangle proxy, less what its clothes hide, with painted low-poly eyes and
    # without brows, lashes, or teeth, and dressed in one asset given by its name. Its rig waves and has an NLA track
    # that nods and a muted one that idles: the export writes the wave and the nod as its clips, and neither the idle nor
    # another action of the file that moves the same bones, and leaves the tracks as they were.
    clear()
    body = wasd_mpfb.human("male", age=35, detail="low", outfit="male_casualsuit01")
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
    clear()
    body = wasd_mpfb.human("female", age=12, detail="low", hair=False, outfit=())
    check(not any("WASD_Adult_" in part.data.name for part in body.parent.children if part.type == "MESH"), "a child for a crowd received the adult marker")


folder = tempfile.mkdtemp(prefix="wasd-smoke-mpfb-")
try:
    main(folder)
    if not failures:
        exercise(folder)
    if not failures:
        clips(folder)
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
