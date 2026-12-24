"""Import the rigged MakeHuman export into the current Unreal project."""

import json
import struct
from pathlib import Path

import unreal


def _shapes(glb):
    """Name the shapes of a GLB that move a point by half a millimeter or more. Unreal keeps none that moves nothing."""
    with open(glb, "rb") as file:
        # 12 bytes about the file, then the size and the type of its first chunk, which is the scene's JSON.
        size = struct.unpack("<12xI4x", file.read(20))[0]
        scene = json.loads(file.read(size))
    found = set()
    for mesh in scene["meshes"]:
        names = mesh.get("extras", {}).get("targetNames", [])
        for part in mesh["primitives"]:
            for name, target in zip(names, part.get("targets", [])):
                box = scene["accessors"][target["POSITION"]]
                if max(abs(move) for move in box["min"] + box["max"]) >= .0005:
                    found.add(name)
    return found


def _saved(assets, asset):
    try:
        return assets.save_loaded_asset(asset, False)
    except RuntimeError:
        # A script failed meanwhile, which does not tell whether the save did. A second one takes only what is left.
        return assets.save_loaded_asset(asset, True)


def _fit_materials(mesh, assets):
    """Let every part follow the shapes in a game, and cut the strands of the brows, the lashes, and the masked hair out.

    Only an editor marks a material for shapes by itself, once one moves it there. In a game, a part whose material lacks
    the mark turns into Unreal's gray default material as soon as a shape moves it. With Substrate, Interchange makes a
    mask translucent, which draws strands in the wrong order and with a pale edge, so a mask gets the parent that Unreal
    has for it.
    """
    edit = unreal.MaterialEditingLibrary
    shapes = unreal.MaterialUsage.MATUSAGE_MORPH_TARGETS
    moves = len(mesh.get_all_morph_target_names()) > 0
    parent = unreal.load_asset("/InterchangeAssets/gltf/MaterialInstances/MI_Default_Mask_DS")
    for slot in mesh.get_editor_property("materials"):
        material = slot.material_interface
        if not isinstance(material, unreal.MaterialInstanceConstant):
            continue
        # The importer writes glTF's OPAQUE, MASK, and BLEND as 0, 1, and 2.
        mask = edit.get_material_instance_scalar_parameter_value(material, "AlphaMode") == 1
        uncut = parent and mask and material.get_blend_mode() != unreal.BlendMode.BLEND_MASKED
        if uncut:
            edit.set_material_instance_parent(material, parent)
            overrides = material.get_editor_property("base_property_overrides")
            overrides.set_editor_property("override_blend_mode", False)
            material.set_editor_property("base_property_overrides", overrides)
            edit.update_material_instance(material)
        unmarked = moves and not edit.has_material_usage(material, shapes)
        if unmarked:
            edit.set_material_usage_override(material, shapes)
        if (uncut or unmarked) and not _saved(assets, material):
            return f"Unreal could not save the material of {slot.material_slot_name}."
    return None


def _light_fibers(mesh, destination, assets):
    """Give the opaque ribbons a directional highlight. Keep the masks on the wisps and scalp."""
    slots = mesh.get_editor_property("materials")
    for index, slot in enumerate(slots):
        if not str(slot.material_slot_name).lower().startswith("wasd_hair_fibers_silk_"):
            continue
        edit = unreal.MaterialEditingLibrary
        source = slot.material_interface
        color = edit.get_material_instance_texture_parameter_value(source, "BaseColorTexture")
        normal = edit.get_material_instance_texture_parameter_value(source, "NormalTexture")
        if not color or not normal:
            return "Unreal could not load the strand color and normal maps."

        # Keep the imported instance and its shared parent untouched. The new
        # material uses the same two maps and follows the deforming UV frame.
        tools = unreal.AssetToolsHelpers.get_asset_tools()
        material = tools.create_asset("M_WASD_Fibers", destination, unreal.Material, unreal.MaterialFactoryNew())
        if not material:
            return "Unreal could not create the hair material."
        material.set_editor_property("two_sided", True)
        edit.set_base_material_usage(material, unreal.MaterialUsage.MATUSAGE_SKELETAL_MESH)
        edit.set_base_material_usage(material, unreal.MaterialUsage.MATUSAGE_MORPH_TARGETS)
        prop = unreal.MaterialProperty
        # U spans the ribbon and V follows the strand. Positive anisotropy
        # broadens the lobe across the strand. Lower shading levels keep
        # ordinary lit specular with the same rounded normal.
        for y, (pin, value) in enumerate(((prop.MP_BASE_COLOR, color), (prop.MP_NORMAL, normal),
                                         (prop.MP_SPECULAR, .24), (prop.MP_ROUGHNESS, .54),
                                         (prop.MP_ANISOTROPY, .68))):
            if isinstance(value, float):
                node = edit.create_material_expression(material, unreal.MaterialExpressionConstant, -300, y * 210)
                node.set_editor_property("r", value)
            else:
                node = edit.create_material_expression(material, unreal.MaterialExpressionTextureSample, -300, y * 210)
                node.set_editor_property("texture", value)
            if not edit.connect_material_property(node, "", pin):
                return f"Unreal could not connect {pin} on the hair material."
        errors = edit.recompile_material(material)
        if errors:
            return f"Unreal could not compile the hair material. {errors[0]}"
        if not _saved(assets, material):
            return "Unreal could not save the hair material."
        slot.material_interface = material
        slots[index] = slot
        mesh.set_editor_property("materials", slots)
        if not _saved(assets, mesh):
            return "Unreal could not save the mesh with its hair material."
        break
    return None


def import_human(spec, glb, unfinished):
    """Import one skinned model, keep its materials together, and return the actual mesh path.

    The file `unfinished` marks the folder as this import's, whatever ends it. WASD Engine deletes it once this returned
    a mesh, and otherwise the whole folder.
    """
    name = spec["name"]
    destination = f"/Game/People/{name}"
    assets = unreal.get_editor_subsystem(unreal.EditorAssetSubsystem)
    content = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_content_dir()))
    directory = content / "People" / name
    if directory.exists() or assets.does_directory_exist(destination):
        reason = f"{destination} already holds other assets. Move or delete them, or choose a new name."
        return {"ok": False, "reason": reason, "fallback": False}
    directory.mkdir(parents=True)
    (directory / unfinished).touch()

    task = unreal.AssetImportTask()
    task.filename = glb
    task.destination_path = destination
    task.automated = True
    task.replace_existing = False
    task.save = True
    # The settings that the project imports such a file with, as copies. The task keeps only their paths.
    source = unreal.InterchangeManager.create_source_data(glb)
    find = unreal.InterchangeProjectSettingsScript.get_pipeline_stack_from_source_data
    try:
        settings = find(False, source)
    except RuntimeError:
        # The first asset that loads after a MetaHuman's assembly also brings in what that left to load, and Unreal raises
        # here what a script of it logs. The second call meets nothing of it.
        settings = find(False, source)
    task.options = unreal.InterchangePipelineStackOverride()
    for pipeline in settings:
        if isinstance(pipeline, unreal.InterchangeGenericAssetsPipeline):
            # The person's meshes share a skeleton. Unreal's own settings for glTF make a skeletal mesh of each.
            behavior = unreal.InterchangeCombineSkeletalMeshesBehavior.BY_SKELETON
            pipeline.mesh_pipeline.combine_skeletal_meshes_behavior = behavior
        task.options.add_pipeline(pipeline)
    logged = ""
    try:
        unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    except RuntimeError as error:
        # Once an import is over, Unreal raises the first script error that it logged, also when it succeeded, as when a
        # Blueprint of the project's own fails after it. What arrived tells whether it did.
        logged = f" {next(iter(str(error).splitlines()), '')[:300]}"
    meshes = [obj for obj in task.get_objects() if isinstance(obj, unreal.SkeletalMesh)]
    if len(meshes) != 1:
        reason = f"Expected one skeletal mesh in {destination}. Unreal imported {len(meshes)}.{logged}"
        return {"ok": False, "reason": reason}
    mesh = meshes[0]
    component = unreal.new_object(unreal.SkeletalMeshComponent)
    component.set_skeletal_mesh_asset(mesh)
    bones = {str(component.get_bone_name(i)) for i in range(component.get_num_bones())}
    if not mesh.get_editor_property("skeleton") or not {"pelvis", "head", "foot_l", "hand_r"} <= bones:
        return {"ok": False, "reason": f"Unreal did not import a usable skeleton in {destination}.{logged}"}
    needed = _shapes(glb)
    if spec["quality"] != "crowd":
        needed |= {"blink_l", "mouth_open", "smile", "eye_l", "eye_r"}
    missing = sorted(needed - bones - {str(key) for key in mesh.get_all_morph_target_names()})
    if missing:
        more = f", and {len(missing) - 5} more" if len(missing) > 5 else ""
        lost = ", ".join(missing[:5]) + more
        reason = f"Unreal did not import the whole rig in {destination}. It lacks {lost}.{logged}"
        return {"ok": False, "reason": reason}
    package = mesh.get_path_name().split(".", 1)[0]
    if not package.startswith(destination + "/") or not (content / (package[6:] + ".uasset")).is_file():
        return {"ok": False, "reason": f"Unreal did not save the skeletal mesh in {destination}.{logged}"}
    problem = None if spec["quality"] == "crowd" else _light_fibers(mesh, destination, assets)
    problem = problem or _fit_materials(mesh, assets)
    if problem:
        return {"ok": False, "reason": problem}
    return {"ok": True, "mesh": package}
