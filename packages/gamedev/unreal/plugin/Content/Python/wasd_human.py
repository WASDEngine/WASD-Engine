"""Build a playable MetaHuman from the user's installed Creator content in Unreal Agent Mode."""

import json
import random
import re
from pathlib import Path

import unreal


_ROOT = "/Game/MetaHumans"
_OPTIONAL = "/MetaHumanCharacter/Optional"
_CORE_DATA = "Install MetaHuman Creator Core Data from the Epic Games Launcher and restart Unreal."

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
    """Creator cannot finish this request. Only our own messages can reach the caller."""


def _core_data():
    # Creator can assert on missing body textures during TryAddObjectToEdit. Check the
    # same files as its editor module before even loading a preset for editing.
    content = unreal.PluginBlueprintLibrary.get_plugin_content_dir("MetaHumanCharacter")
    data = Path(unreal.Paths.convert_relative_path_to_full(content)) / "Optional"
    if not any((data / "BodyTextures").glob("*.uasset")) or not any((data / "TextureSynthesis").rglob("*.ar")):
        raise _Unavailable(_CORE_DATA)
    return data


def _candidates(data, spec):
    presets = sorted((data / "Presets").rglob("*.uasset"))
    if not presets:
        raise _Unavailable(_CORE_DATA)
    if spec.get("metahuman_preset"):
        presets = [p for p in presets if p.stem.casefold() == spec["metahuman_preset"].casefold()]
    else:
        random.Random(spec["seed"]).shuffle(presets)
    return [f"{_OPTIONAL}/{p.relative_to(data).with_suffix('').as_posix()}" for p in presets]


def _face_texture(data, spec, current):
    """Approximate age with Creator's wrinkle bands while preserving stubble and marks."""
    if "age" not in spec:
        return current
    files = list((data / "TextureSynthesis").rglob("texture_attributes.json"))
    if len(files) != 1:
        return current
    attributes = json.loads(files[0].read_text(encoding="utf-8-sig"))["attributes"]
    wrinkles = attributes["Face Wrinkles"]
    band = "Medium"
    if spec["age"] < 35:
        band = "Low"
    elif spec["age"] >= 60:
        band = "High"
    target = wrinkles["names"].index(band)
    traits = [attributes[key]["values"] for key in ("Face Stubble", "Face Marks")]
    choices = [
        i for i, level in enumerate(wrinkles["values"])
        if level == target and all(t[i] == t[current] for t in traits)
    ]
    if current in choices or not choices:
        return current
    return random.Random(spec["seed"]).choice(choices)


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
    selected = random.Random(spec["seed"]).choice(matches or hair)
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

    # Both blocking calls return void, including on authentication and service failures.
    quality = spec["quality"]
    skin = character.skin_settings.copy()
    texture = _face_texture(data, spec, skin.skin.face_texture_index)
    if not character.has_high_resolution_textures or texture != skin.skin.face_texture_index:
        sizes = unreal.RequestTextureResolution
        size = {"cinematic": sizes.RES8K, "hero": sizes.RES4K, "game": sizes.RES2K, "crowd": sizes.RES2K}[quality]
        skin.skin.face_texture_index = texture
        sources = skin.desired_texture_sources_resolutions
        sources.face_albedo = sources.face_normal = sources.face_cavity = sources.face_animated_maps = size
        sources.body_albedo = sources.body_normal = sources.body_cavity = sources.body_masks = size
        editor.commit_skin_settings(character, skin)
        request = unreal.MetaHumanCharacterTextureRequestParams(blocking=True, report_progress=False)
        editor.request_texture_sources(character, request)
        if not character.has_high_resolution_textures:
            raise _Unavailable("Creator could not download textures. Check MetaHuman sign-in and connectivity.")
    if not editor.can_build_meta_human(character):
        rigs = unreal.MetaHumanRigType
        rig = rigs.JOINTS_ONLY if quality == "crowd" else rigs.JOINTS_AND_BLEND_SHAPES
        request = unreal.MetaHumanCharacterAutoRiggingRequestParams(blocking=True, report_progress=False, rig_type=rig)
        editor.request_auto_rigging(character, request)
        if not editor.can_build_meta_human(character):
            raise _Unavailable("Creator could not finish the rig. Check MetaHuman sign-in and connectivity.")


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


def create_human(spec):
    """Return verified editable and playable assets, or a reason and whether fallback is safe."""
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
        dirty = unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages()
        prefix = folder.casefold() + "/"
        if (content / folder[6:]).exists() or any(p.get_name().casefold().startswith(prefix) for p in dirty):
            return {"ok": False, "reason": f"{folder} already exists. Choose a new name.", "fallback": False}
        if not hasattr(unreal, "MetaHumanCharacterEditorSubsystem"):
            raise _Unavailable("Enable the MetaHuman Creator plugin in Unreal.")
        flags = unreal.SystemLibrary.get_command_line().lower().split()
        if not {"-agentmode", "-unattended", "-nometahumanaccountportalloginfallback", "-nop4"}.issubset(flags):
            raise _Unavailable("Restart Unreal in WASD Engine to use unattended MetaHuman sign-in.")
        data = _core_data()
        candidates = _candidates(data, spec)
        if not candidates:
            return {"ok": False, "reason": "Choose an installed MetaHuman preset name.", "fallback": False}
        editor = unreal.get_editor_subsystem(unreal.MetaHumanCharacterEditorSubsystem)
        tools = unreal.AssetToolsHelpers.get_asset_tools()
        params = _build_params(spec["quality"], folder)
        for path in candidates:
            stage = "opening a Creator preset"
            preset = unreal.load_asset(path)
            if not isinstance(preset, unreal.MetaHumanCharacter):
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
                if "gender" in spec and not _matches_body(editor, character, spec["gender"]):
                    if spec.get("metahuman_preset"):
                        return {"ok": False, "reason": "The preset and body type conflict. Choose one.", "fallback": False}
                    continue
                stage = "styling and rigging the character"
                _prepare(editor, character, spec, data)
                stage = f"assembling {folder}"
                building = True
                editor.build_meta_human(character, params)
            finally:
                if editor.is_object_added_for_editing(character):
                    editor.remove_object_to_edit(character)
                if not building:
                    # Only discard this invocation's unsaved draft. Once assembly starts
                    # there may be other packages referring to it. Never delete those.
                    if (content / f"{source[6:]}.uasset").exists() or not assets.delete_loaded_asset(character):
                        raise _Unavailable(f"Check {source} before retrying. Creator could not discard its draft.")
                    fallback = True

            stage = f"saving {folder}"
            if not _assembled(assets, blueprint):
                raise _Unavailable(f"Could not verify the assembled face, body and clothes. Check {folder} before retrying.")
            if not assets.save_directory(folder) or not all(
                (content / f"{package[6:]}.uasset").is_file() for package in (source, blueprint)
            ):
                raise _Unavailable(f"Could not save the complete MetaHuman. Check {folder} before retrying.")
            return {
                "ok": True, "character": source, "blueprint": blueprint, "preset": preset.get_name(),
                "note": "Age uses approximate wrinkle bands. Outfit styles adjust supported garment colors.",
            }
        raise _Unavailable("No installed Creator preset matched. Choose a specific MetaHuman preset.")
    except _Unavailable as error:
        return {"ok": False, "reason": str(error), "fallback": fallback}
    except Exception as error:
        # Unreal exceptions can contain external service messages and local paths.
        reason = f"MetaHuman failed while {stage} ({type(error).__name__}). Check the Unreal log."
        return {"ok": False, "reason": reason, "fallback": fallback}
