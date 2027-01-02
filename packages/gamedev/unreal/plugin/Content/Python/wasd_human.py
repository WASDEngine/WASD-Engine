"""Assemble a prepared MetaHuman or, with the user's opt-in, prepare an Epic stock preset."""

import random
import re
from pathlib import Path

import unreal


_ROOT = "/Game/MetaHumans"
_OPTIONAL = "/MetaHumanCharacter/Optional"
_STOCK = f"{_OPTIONAL}/Presets"
_CORE_DATA = "MetaHuman Creator Core Data is unavailable in this Unreal session."
_RECONNECT = "Check the connection and reconnect to Epic in Settings > General."

# Iris palette coordinates, hair pigment parameters and linear garment colors.
_IRIS = {
    "brown": (.86, .28), "dark": (.92, .09), "hazel": (.65, .48),
    "green": (.40, .58), "blue": (.10, .72), "gray": (.23, .48),
}
_HAIR = {
    "black": (.94, .04, 0), "dark": (.73, .08, 0), "brown": (.42, .22, 0),
    "auburn": (.32, .63, 0), "red": (.19, .87, 0), "blonde": (.09, .18, 0),
    "gray": (.46, .04, .62), "white": (.18, .05, .97),
}
_SHIRT = {
    "casual": (.09, .24, .31), "formal": (.025, .042, .083),
    "sport": (.48, .052, .023), "work": (.16, .20, .12),
}


class _Unavailable(Exception):
    """Creator cannot finish this request."""


def _core_data():
    # Creator can assert on missing body textures during TryAddObjectToEdit. Check the
    # same files as its editor module before even loading a preset for editing.
    content = unreal.PluginBlueprintLibrary.get_plugin_content_dir("MetaHumanCharacter")
    data = Path(unreal.Paths.convert_relative_path_to_full(content)) / "Optional"
    if not any((data / "BodyTextures").glob("*.uasset")) or not any((data / "TextureSynthesis").rglob("*.ar")):
        raise _Unavailable(_CORE_DATA)
    return data


def _random(spec):
    # Python takes a seed and its negative for the same one.
    return random.Random(spec["seed"] % 2 ** 32)


def _candidates(spec, dirty, epic_cloud):
    # Search Creator's preset library, including the project's configured folders.
    # Never cast arbitrary characters from elsewhere in the project or use unsaved edits.
    settings = unreal.get_default_object(unreal.MetaHumanCharacterEditorSettings)
    folders = {_STOCK}
    for entry in settings.get_editor_property("presets_directories"):
        path = entry.path.rstrip("/")
        if path:
            folders.add(path)
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    requested = spec.get("metahuman_preset", "").casefold()
    presets = set()
    stock = set()
    found = False
    for folder in folders:
        for asset in registry.get_assets_by_path(folder, recursive=True, include_only_on_disk_assets=True) or ():
            if str(asset.asset_class_path.asset_name) != "MetaHumanCharacter":
                continue
            if requested and str(asset.asset_name).casefold() != requested:
                continue
            found = True
            path = str(asset.package_name)
            if path.casefold() in dirty:
                continue
            # Project characters stay local. Only original Creator presets are eligible
            # for Epic's services, even when the user added other preset directories.
            if epic_cloud is True and path.startswith(_STOCK + "/"):
                stock.add(path)
            elif asset.get_tag_value("bHasHighResolutionTextures") != "False":
                presets.add(path)
    if requested and not found:
        raise _Unavailable("Choose an installed MetaHuman preset name.")
    paths, online = sorted(presets), sorted(stock)
    if not requested:
        rng = _random(spec)
        rng.shuffle(paths)
        rng.shuffle(online)
    return [(path, False) for path in paths] + [(path, True) for path in online]


def _matches_body(editor, character, gender):
    # Preset filenames do not encode a body type. Read Creator's actual parametric
    # measurement in the character's range, preserving both head and body geometry.
    for value in editor.get_body_constraints(character):
        if str(value.name) == "Masculine/Feminine":
            middle = (value.min_measurement + value.max_measurement) / 2
            return (value.target_measurement >= middle) == (gender == "female")
    return False


def _slots(instance):
    return {str(s.slot_name): s.selected_item for s in instance.get_slot_selections() if not s.selected_item.is_null()}


def _wear(preview, slot, path):
    wardrobe_item = unreal.load_asset(path)
    if not wardrobe_item:
        raise _Unavailable(_CORE_DATA)
    key = preview.try_add_item_from_wardrobe_item(slot, wardrobe_item)
    if key is None or not preview.default_instance.try_add_slot_selection(
        unreal.MetaHumanPipelineSlotSelection(slot_name=slot, selected_item=key)
    ):
        raise _Unavailable(f"Creator could not fit {slot.lower()}. Check the installed wardrobe.")


def _groom(data, spec):
    # Prefer the fitted hair on the preset. When it has none, select an installed
    # wardrobe item, never a raw groom without a binding.
    hair = sorted((data / "Grooms/Bindings/Hair").glob("WI_Hair_*.uasset"))
    if not hair:
        raise _Unavailable(_CORE_DATA)
    styles = {
        "lead": ("_L_", "_M_"), "runner": ("Braid", "Ponytail"), "director": ("Bun", "Bob"),
        "detective": ("_S_", "Crop"), "mechanic": ("_S_", "Fade"), "mentor": ("Curl", "_S_"),
    }
    matches = [path for path in hair if any(style in path.stem for style in styles[spec["preset"]])]
    selected = _random(spec).choice(matches or hair)
    return f"{_OPTIONAL}/Grooms/Bindings/Hair/{selected.stem}"


def _dress(editor, character, spec, data):
    preview = editor.get_preview_collection(character)
    instance = preview.default_instance
    slots = _slots(instance)
    if "Outfits" not in slots:
        _wear(preview, "Outfits", f"{_OPTIONAL}/Clothing/WI_DefaultGarment")
    if "hair_color" in spec and "Hair" not in slots:
        _wear(preview, "Hair", _groom(data, spec))
    editor.on_edit_preview_collection(character)
    editor.assemble_for_preview(character)
    slots = _slots(instance)
    if not instance.is_assembled() or "Outfits" not in slots:
        raise _Unavailable("Creator could not assemble a dressed preview. Check the installed wardrobe.")

    hair = {}
    if "hair_color" in spec:
        pigment, red, white = _HAIR[spec["hair_color"]]
        hair = {"Melanin": pigment, "Redness": red, "Whiteness": white}
    for slot in ("Hair", "Beard", "Mustache", "Eyebrows", "Outfits"):
        if slot not in slots:
            continue
        path = unreal.MetaHumanPaletteItemPath(item_key=slots[slot])
        for param in instance.get_instance_parameters(path):
            key = str(param.name)
            if slot == "Outfits" and key == "PrimaryColorShirt" and "outfit" in spec:
                if not param.set_color(unreal.LinearColor(*_SHIRT[spec["outfit"]], 1.0)):
                    raise _Unavailable("Creator could not apply the garment color.")
            elif slot != "Outfits" and key in hair:
                if not param.set_float(hair[key]):
                    raise _Unavailable("Creator could not apply the hair color.")
    editor.on_edit_preview_collection(character)
    if "Outfits" not in _slots(character.internal_collection.default_instance):
        raise _Unavailable("Creator could not keep the selected outfit.")


def _prepare(editor, character, spec, data):
    if "eyes" in spec:
        eyes = character.eyes_settings.copy()
        u, v = _IRIS[spec["eyes"]]
        for eye in (eyes.eye_left, eyes.eye_right):
            eye.iris.primary_color_u, eye.iris.primary_color_v = u, v
            eye.iris.secondary_color_u, eye.iris.secondary_color_v = u, v * .80
        editor.commit_eyes_settings(character, eyes)
    _dress(editor, character, spec, data)


def _has_sources(character, size):
    # Creator sets the flag when either group stores a single source. Verify
    # both groups and the animated face maps that assembly requires. Color and
    # auxiliary maps may be smaller than the full-resolution normal maps.
    if not character.has_high_resolution_textures:
        return False
    face, body = character.synthesized_face_textures_info, character.high_res_body_textures_info
    f, b = unreal.FaceTextureType, unreal.BodyTextureType
    required = (
        f.BASECOLOR, f.CAVITY, f.BASECOLOR_ANIMATED_CM1, f.BASECOLOR_ANIMATED_CM2, f.BASECOLOR_ANIMATED_CM3,
        f.NORMAL_ANIMATED_WM1, f.NORMAL_ANIMATED_WM2, f.NORMAL_ANIMATED_WM3,
    )
    for group, normal in ((face, f.NORMAL), (body, b.BODY_NORMAL)):
        if normal not in group:
            return False
        if any(group[normal].get_editor_property(axis) < size.value for axis in ("size_x", "size_y")):
            return False
    return all(key in face for key in required) and b.BODY_BASECOLOR in body


def _prepare_stock(editor, character, quality):
    # Creator checks Epic's saved session for the texture request. Stop on a failed
    # download before submitting face geometry. Both blocking calls return void.
    sizes = unreal.RequestTextureResolution
    size = sizes.RES8K if quality in ("cinematic", "hero") else sizes.RES2K
    if not _has_sources(character, size):
        skin = character.skin_settings.copy()
        sources = skin.desired_texture_sources_resolutions
        sources.face_albedo = sources.face_normal = sources.face_cavity = sources.face_animated_maps = size
        sources.body_albedo = sources.body_normal = sources.body_cavity = sources.body_masks = size
        editor.commit_skin_settings(character, skin)
        request = unreal.MetaHumanCharacterTextureRequestParams(blocking=True, report_progress=False)
        # What Epic's services answered stays in the Unreal log.
        _logged(editor.request_texture_sources, character, request)
        if not _has_sources(character, size):
            raise _Unavailable(f"Creator could not download all face and body textures. {_RECONNECT}")

    def ready():
        return editor.can_build_meta_human(character) and (
            quality == "crowd" or character.get_editor_property("has_face_dna_blendshapes")
        )

    if not ready():
        rigs = unreal.MetaHumanRigType
        rig = rigs.JOINTS_ONLY if quality == "crowd" else rigs.JOINTS_AND_BLEND_SHAPES
        request = unreal.MetaHumanCharacterAutoRiggingRequestParams(blocking=True, report_progress=False, rig_type=rig)
        _logged(editor.request_auto_rigging, character, request)
        if not ready():
            raise _Unavailable(f"Creator could not finish the facial rig. {_RECONNECT}")
    return size.value // 1024


def _build_params(quality, folder):
    pipelines = unreal.MetaHumanDefaultPipelineType
    levels = unreal.MetaHumanQualityLevel
    params = unreal.MetaHumanCharacterEditorBuildParameters()
    params.pipeline_type = pipelines.CINEMATIC if quality == "cinematic" else pipelines.OPTIMIZED
    params.pipeline_quality = {
        "cinematic": levels.CINEMATIC, "hero": levels.HIGH, "game": levels.MEDIUM, "crowd": levels.LOW,
    }[quality]
    params.absolute_build_path = _ROOT
    # Creator can upgrade common assets in place. Never rewrite another character's dependencies.
    params.common_folder_path = f"{folder}/Common"
    return params


def _assembled(assets, blueprint):
    # Creator writes MHExportQuality only after building and unpacking the character.
    # The Blueprint itself already exists when those steps fail.
    actor = unreal.load_asset(blueprint)
    if not actor or not assets.get_metadata_tag(actor, "MHExportQuality") or not actor.generated_class():
        return False
    system = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem)
    library = unreal.SubobjectDataBlueprintFunctionLibrary
    rigged = set()
    dressed = False
    for handle in system.k2_gather_subobject_data_for_blueprint(actor):
        component = library.get_object_for_blueprint(library.get_data(handle), actor)
        if isinstance(component, unreal.SkeletalMeshComponent):
            mesh = component.get_skeletal_mesh_asset()
            if mesh and mesh.get_editor_property("skeleton"):
                part = component.get_name().removesuffix("_GEN_VARIABLE")
                if part in ("Face", "Body"):
                    rigged.add(part)
                else:
                    dressed = True
        elif isinstance(component, unreal.ChaosClothComponent) and component.get_asset():
            dressed = True
    return len(rigged) == 2 and dressed


def _first_line(error):
    # Unreal's messages can go on for many lines. WASD Engine takes the local folders out of them.
    return next(iter(str(error).splitlines()), "")[:300]


def _logged(call, *args):
    # Unreal raises the first script error that a call logged once the call has returned, also when the call succeeded,
    # as with a control rig that cannot break a link. What the call was to make tells whether it did.
    try:
        call(*args)
    except RuntimeError as error:
        return _first_line(error)
    return ""


def _saved(assets, folder):
    try:
        return assets.save_directory(folder)
    except RuntimeError:
        # A script failed meanwhile, which does not tell whether the save did. A second one takes only what is left.
        return assets.save_directory(folder)


def create_human(spec, epic_cloud, unfinished):
    """Return verified editable and playable assets, or a reason and whether fallback is safe.

    Only the host's separate opt-in permits using Epic services for stock presets. With it, nothing that Unreal logs or
    raises is quoted, since that can repeat what the services answered and name the user's account.

    The file `unfinished` marks the folder as this assembly's, whatever ends it. WASD Engine deletes it once this returned,
    and the whole folder if the call was stopped.
    """
    name = spec["name"]
    if not re.fullmatch("[A-Za-z_][A-Za-z0-9_]*", name):
        return {"ok": False, "reason": "Use a portable character name.", "fallback": False}
    folder = f"{_ROOT}/{name}"
    source = f"{folder}/Source/{name}"
    blueprint = f"{folder}/BP_{name}"
    fallback = True
    stage = "checking Creator"
    try:
        assets = unreal.EditorAssetLibrary
        content = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_content_dir()))
        # A discarded draft can leave an empty registry path. Conversely, the asset
        # registry can miss unsaved nested packages. Check the disk and dirty packages.
        dirty = {p.get_name().casefold() for p in unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages()}
        prefix = folder.casefold() + "/"
        directory = content / folder[6:]
        draft = content / f"{source[6:]}.uasset"
        if directory.exists() or any(path.startswith(prefix) for path in dirty):
            return {"ok": False, "reason": f"{folder} already exists. Choose a new name.", "fallback": False, "taken": folder}
        if not hasattr(unreal, "MetaHumanCharacterEditorSubsystem"):
            raise _Unavailable("MetaHuman Creator is unavailable in this Unreal session.")
        flags = unreal.SystemLibrary.get_command_line().lower().split()
        if not {"-agentmode", "-unattended", "-nometahumanaccountportalloginfallback"}.issubset(flags):
            raise _Unavailable("Restart Unreal in WASD Engine to assemble a preset in Agent Mode.")
        data = _core_data()
        candidates = _candidates(spec, dirty, epic_cloud)
        editor = unreal.get_editor_subsystem(unreal.MetaHumanCharacterEditorSubsystem)
        tools = unreal.AssetToolsHelpers.get_asset_tools()
        params = _build_params(spec["quality"], folder)
        for path, online in candidates:
            stage = "opening a Creator preset"
            preset = unreal.load_asset(path)
            if not isinstance(preset, unreal.MetaHumanCharacter):
                continue
            if online and preset.get_path_name() != f"{path}.{preset.get_name()}":
                continue
            if not online and not preset.has_high_resolution_textures:
                continue
            # Duplicate a complete Creator preset, including its facial state, materials,
            # fitted grooms and clothing. Never edit or save the installed original.
            fallback = False
            character = tools.duplicate_asset(name, f"{folder}/Source", preset)
            if not character or character.get_path_name() != f"{source}.{name}":
                raise _Unavailable(f"Could not create {source}. Check the destination.")
            building = False
            try:
                if not editor.try_add_object_to_edit(character):
                    raise _Unavailable("Creator cannot edit this preset. Check installed Core Data.")
                # Creator checks for local face DNA and textures only on drafts open for editing.
                if not online and not editor.can_build_meta_human(character):
                    continue
                if "gender" in spec and not _matches_body(editor, character, spec["gender"]):
                    if spec.get("metahuman_preset"):
                        return {"ok": False, "reason": "The preset and body type conflict. Choose one.", "fallback": False}
                    continue
                stage = "styling the character"
                _prepare(editor, character, spec, data)
                note = (
                    "The preset retains its age, skin textures and facial rig. "
                    "Outfit styles adjust supported garment colors."
                )
                if online:
                    stage = "preparing the stock preset with Epic"
                    size = _prepare_stock(editor, character, spec["quality"])
                    note = f"Verified {size}K face and body normal maps on the source. Assembly can downsize maps."
                elif not editor.can_build_meta_human(character):
                    raise _Unavailable("Styling invalidated the local MetaHuman rig or textures.")
                stage = f"assembling {folder}"
                # The preparation can take minutes. What came into the folder meanwhile is not this call's to mark, except
                # for the draft, which Unreal saves as it copies the preset in a project with source control.
                if any(file.is_file() and file != draft for file in directory.rglob("*")):
                    return {"ok": False, "reason": f"{folder} already exists. Choose a new name.", "fallback": False, "taken": folder}
                directory.mkdir(parents=True, exist_ok=True)
                (directory / unfinished).touch()
                building = True
                logged = _logged(editor.build_meta_human, character, params)
                logged = f" Unreal logged an error during the assembly: {logged}" if logged and epic_cloud is not True else ""
            finally:
                if editor.is_object_added_for_editing(character):
                    # An error logged while the draft closes says nothing about the character.
                    _logged(editor.remove_object_to_edit, character)
                if not building:
                    # Only discard this invocation's unsaved draft. Once assembly starts
                    # there may be other packages referring to it. Never delete those.
                    if draft.exists() or not assets.delete_loaded_asset(character):
                        raise _Unavailable(f"Check {source} before retrying. Creator could not discard its draft.")
                    fallback = True

            stage = f"saving {folder}"
            if not _assembled(assets, blueprint):
                raise _Unavailable(f"Could not verify the assembled face, body and clothes. Check {folder} before retrying.{logged}")
            if not _saved(assets, folder) or not all(
                (content / f"{package[6:]}.uasset").is_file() for package in (source, blueprint)
            ):
                raise _Unavailable(f"Could not save the complete MetaHuman. Check {folder} before retrying.")
            # Creator deleted the baked hair of the far levels, which stays in memory until Unreal collects its garbage. Until
            # then the editor counts it as unsaved, and a later call would refuse to start the editor again.
            _logged(unreal.SystemLibrary.collect_garbage)
            return {
                "ok": True, "character": source, "blueprint": blueprint, "preset": preset.get_name(),
                "note": f"{note}{logged}",
            }
        option = "" if epic_cloud is True else (
            " The user can enable High-fidelity MetaHumans in Settings > General to use Epic's stock presets."
        )
        raise _Unavailable(
            f"No matching local MetaHuman preset has both a facial rig and high-resolution textures.{option} "
            "Use MakeHuman or a preset that the user prepared."
        )
    except _Unavailable as error:
        return {"ok": False, "reason": str(error), "fallback": fallback and not spec.get("metahuman_preset")}
    except Exception as error:
        said = "." if epic_cloud is True else f": {_first_line(error)}"
        reason = f"MetaHuman failed while {stage}. {type(error).__name__}{said}"
        if not fallback:
            # A draft or an assembly may have left something there.
            reason = f"{reason.rstrip('.')}. Check {folder} before retrying."
        return {"ok": False, "reason": reason, "fallback": fallback and not spec.get("metahuman_preset")}
