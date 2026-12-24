"""Import the rigged MakeHuman export into the current Unreal project."""

from pathlib import Path

import unreal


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
    return {"ok": True, "mesh": package}
