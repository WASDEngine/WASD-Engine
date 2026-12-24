"""Import the rigged MakeHuman export into the current Unreal project."""

from pathlib import Path

import unreal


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
        if not assets.save_loaded_asset(material, False):
            return "Unreal could not save the hair material."
        slot.material_interface = material
        slots[index] = slot
        mesh.set_editor_property("materials", slots)
        if not assets.save_loaded_asset(mesh, False):
            return "Unreal could not save the mesh with its hair material."
        break
    return None


def import_human(spec, glb):
    """Import one skinned model, keep its materials together, and return the actual mesh path."""
    name = spec["name"]
    destination = f"/Game/People/{name}"
    assets = unreal.get_editor_subsystem(unreal.EditorAssetSubsystem)
    content = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_content_dir()))
    directory = content / "People" / name
    if directory.exists() or assets.does_directory_exist(destination):
        return {"ok": False, "reason": f"{destination} already exists. Choose a new name.", "fallback": False}

    task = unreal.AssetImportTask()
    task.filename = glb
    task.destination_path = destination
    task.automated = True
    task.replace_existing = False
    task.save = True
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    meshes = [obj for obj in task.get_objects() if isinstance(obj, unreal.SkeletalMesh)]
    if len(meshes) != 1:
        return {"ok": False, "reason": f"Expected one skeletal mesh in {destination}. Unreal imported {len(meshes)}."}
    mesh = meshes[0]
    component = unreal.new_object(unreal.SkeletalMeshComponent)
    component.set_skeletal_mesh_asset(mesh)
    bones = {str(component.get_bone_name(i)) for i in range(component.get_num_bones())}
    if not mesh.get_editor_property("skeleton") or not {"pelvis", "head", "foot_l", "hand_r"} <= bones:
        return {"ok": False, "reason": f"Unreal did not import a usable skeleton in {destination}."}
    if spec["quality"] != "crowd":
        shapes = {str(key) for key in mesh.get_all_morph_target_names()}
        required = {"blink_l", "mouth_open", "smile", "eyeBlinkLeft", "jawOpen", "mouthSmileRight"}
        if not {"eye_l", "eye_r"} <= bones or not required <= shapes:
            return {"ok": False, "reason": f"Unreal did not import the facial rig in {destination}."}
    package = mesh.get_path_name().split(".", 1)[0]
    if not package.startswith(destination + "/") or not (content / (package[6:] + ".uasset")).is_file():
        return {"ok": False, "reason": f"Unreal did not save the skeletal mesh in {destination}."}
    if spec["quality"] != "crowd":
        problem = _light_fibers(mesh, destination, assets)
        if problem:
            return {"ok": False, "reason": problem}
    return {"ok": True, "mesh": package}
