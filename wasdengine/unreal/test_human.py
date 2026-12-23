"""Offline Creator contract tests. No editor, sign-in or cloud requests."""

import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import Mock, patch

SCRIPT = Path(__file__).resolve().parents[2] / "packages/gamedev/unreal/plugin/Content/Python/wasd_human.py"
FOLDER = "/Game/MetaHumans/Mika"
SOURCE = FOLDER + "/Source/Mika"
ACTOR = FOLDER + "/BP_Mika"


class Character:
    def __init__(self, name):
        self.name = name
        self.has_high_resolution_textures = False
        self.eyes = Obj(eye_left=Obj(iris=Obj()), eye_right=Obj(iris=Obj()))
        self.eyes_settings = Obj(copy=lambda: self.eyes)
        self.skin = Obj(skin=Obj(face_texture_index=0), desired_texture_sources_resolutions=Obj())
        self.skin_settings = Obj(copy=lambda: self.skin)

    def get_path_name(self):
        return f"{SOURCE}.{self.name}"

    def get_name(self):
        return self.name


class Mesh:
    def __init__(self, name):
        self.name = name

    def get_name(self):
        return self.name + "_GEN_VARIABLE"

    def get_skeletal_mesh_asset(self):
        return Obj(get_editor_property=lambda key: key == "skeleton")


class Cloth:
    def get_asset(self):
        return "garment"


class CreatorTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.content = Path(folder.name)
        self.data = self.content / "Optional"
        for item in ("BodyTextures/B.uasset", "TextureSynthesis/T/model.ar", "Presets/Ada.uasset"):
            path = self.data / item
            path.parent.mkdir(parents=True)
            path.touch()
        (self.data / "TextureSynthesis/T/texture_attributes.json").write_text(json.dumps({"attributes": {
            "Face Wrinkles": {"names": ["Low", "Medium", "High"], "values": [0, 1, 2, 2]},
            "Face Marks": {"values": [0, 0, 0, 0]}, "Face Stubble": {"values": [0, 0, 1, 0]},
        }}))
        self.spec = dict(name="Mika", seed=17, preset="lead", gender="female", quality="hero",
                         age=62, eyes="hazel", hair_color="brown", outfit="work")
        self.unreal = u = Mock()
        u.Paths.convert_relative_path_to_full.return_value = str(self.content)
        u.SystemLibrary.get_command_line.return_value = "-AgentMode -unattended -NoMetaHumanAccountPortalLoginFallback -nop4"
        u.MetaHumanCharacter = Character
        u.SkeletalMeshComponent = Mesh
        u.ChaosClothComponent = Cloth
        u.MetaHumanCharacterTextureRequestParams = u.MetaHumanCharacterAutoRiggingRequestParams = Obj
        u.MetaHumanCharacterEditorBuildParameters = u.MetaHumanPipelineSlotSelection = u.MetaHumanPaletteItemPath = Obj
        self.original = Character("Ada")
        self.draft = Character("Mika")
        self.tools = u.AssetToolsHelpers.get_asset_tools.return_value
        self.tools.duplicate_asset.return_value = self.draft
        self.assets = u.EditorAssetLibrary
        self.dirty = u.EditorLoadingAndSavingUtils.get_dirty_content_packages
        self.dirty.return_value = []
        self.assets.save_directory.side_effect = self._save
        self.assets.get_metadata_tag.return_value = "High"
        self.actor = Obj(generated_class=lambda: "Mika_C")
        loaded = {"/MetaHumanCharacter/Optional/Presets/Ada": self.original, ACTOR: self.actor}
        u.load_asset.side_effect = lambda path: loaded.get(path, path)
        self.components = [Mesh("Body"), Mesh("Face"), Cloth()]
        u.get_engine_subsystem.return_value.k2_gather_subobject_data_for_blueprint.return_value = self.components
        u.SubobjectDataBlueprintFunctionLibrary.get_data.side_effect = lambda handle: handle
        u.SubobjectDataBlueprintFunctionLibrary.get_object_for_blueprint.side_effect = lambda data, bp: data
        self.editor = editor = u.get_editor_subsystem.return_value
        editor.get_body_constraints.return_value = [
            Obj(name="Masculine/Feminine", min_measurement=-1, max_measurement=1, target_measurement=.6)
        ]
        self.preview = preview = editor.get_preview_collection.return_value
        self.draft.internal_collection = preview
        self.selections = [Obj(slot_name="Hair", selected_item=Obj(is_null=lambda: False))]
        preview.try_add_item_from_wardrobe_item.return_value = Obj(is_null=lambda: False)
        self.instance = instance = preview.default_instance
        instance.get_slot_selections.return_value = self.selections
        instance.try_add_slot_selection.side_effect = lambda selection: self.selections.append(selection) is None
        self.pigment = Obj(name="Melanin", set_float=Mock(return_value=True))
        self.shirt = Obj(name="PrimaryColorShirt", set_color=Mock(return_value=True))
        instance.get_instance_parameters.return_value = [self.pigment, self.shirt]
        editor.request_texture_sources.side_effect = lambda c, request: setattr(c, "has_high_resolution_textures", True)
        editor.can_build_meta_human.side_effect = [False, True]
        with patch.dict(sys.modules, {"unreal": u}):
            self.create = runpy.run_path(str(SCRIPT))["create_human"]

    def _save(self, folder):
        self.assertEqual(folder, FOLDER)
        for package in (SOURCE, ACTOR):
            path = self.content / (package[6:] + ".uasset")
            path.parent.mkdir(exist_ok=True, parents=True)
            path.touch()
        return True

    def test_hero_styled_on_a_copy_then_rigged_and_saved(self):
        result = self.create(self.spec)
        self.assertTrue(result["ok"], result)
        self.assertEqual((result["character"], result["blueprint"], result["preset"]), (SOURCE, ACTOR, "Ada"))
        self.tools.duplicate_asset.assert_called_once_with("Mika", FOLDER + "/Source", self.original)
        self.editor.remove_object_to_edit.assert_called_once_with(self.draft)
        self.assets.delete_loaded_asset.assert_not_called()
        self.pigment.set_float.assert_called_once()
        self.shirt.set_color.assert_called_once()
        self.assertEqual(self.draft.eyes.eye_left.iris.primary_color_u, self.draft.eyes.eye_right.iris.primary_color_u)
        self.assertEqual(self.draft.skin.skin.face_texture_index, 3)
        self.assertEqual(self.draft.skin.desired_texture_sources_resolutions.face_normal, self.unreal.RequestTextureResolution.RES4K)
        textures = self.editor.request_texture_sources.call_args.args[1]
        rig = self.editor.request_auto_rigging.call_args.args[1]
        self.assertTrue(textures.blocking and rig.blocking)
        self.assertFalse(textures.report_progress or rig.report_progress)
        self.assertEqual(rig.rig_type, self.unreal.MetaHumanRigType.JOINTS_AND_BLEND_SHAPES)
        params = self.editor.build_meta_human.call_args.args[1]
        self.assertEqual(params.pipeline_quality, self.unreal.MetaHumanQualityLevel.HIGH)
        self.assertEqual(params.common_folder_path, FOLDER + "/Common")

    def test_exact_preset_keeps_colors_and_uses_an_existing_rig(self):
        self.draft.has_high_resolution_textures = True
        self.editor.can_build_meta_human.side_effect = [True]
        result = self.create(dict(name="Mika", seed=0, metahuman_preset="Ada", quality="cinematic"))
        self.assertTrue(result["ok"], result)
        self.pigment.set_float.assert_not_called()
        self.shirt.set_color.assert_not_called()
        self.editor.commit_eyes_settings.assert_not_called()
        self.editor.request_auto_rigging.assert_not_called()
        self.editor.request_texture_sources.assert_not_called()
        self.assertEqual(self.editor.build_meta_human.call_args.args[1].pipeline_type,
                         self.unreal.MetaHumanDefaultPipelineType.CINEMATIC)

    def test_preflight_refuses_a_missing_texture_model_and_interactive_sign_in(self):
        self.unreal.SystemLibrary.get_command_line.return_value = "-AgentMode -unattended -nop4"
        self.assertIn("sign-in", self.create(self.spec)["reason"])
        self.unreal.SystemLibrary.get_command_line.return_value += " -NoMetaHumanAccountPortalLoginFallback"
        (self.data / "TextureSynthesis/T/model.ar").unlink()
        self.assertIn("Core Data", self.create(self.spec)["reason"])
        self.tools.duplicate_asset.assert_not_called()

    def test_conflicts_and_unknown_preset_block_fallback(self):
        self.assertFalse(self.create(dict(self.spec, metahuman_preset="Missing"))["fallback"])
        self.dirty.return_value = [Obj(get_name=lambda: SOURCE.lower())]
        self.assertFalse(self.create(self.spec)["fallback"])
        self.dirty.return_value = []
        (self.content / FOLDER[6:]).mkdir(parents=True)
        self.assertFalse(self.create(self.spec)["fallback"])
        self.tools.duplicate_asset.assert_not_called()

    def test_body_mismatch_discards_draft_without_cloud_request(self):
        result = self.create(dict(self.spec, gender="male"))
        self.assertTrue(result["fallback"])
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)
        self.editor.request_texture_sources.assert_not_called()

    def test_no_clothes_no_success(self):
        self.instance.try_add_slot_selection.side_effect = None
        self.instance.try_add_slot_selection.return_value = False
        result = self.create(self.spec)
        self.assertIn("outfit", result["reason"])
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)
        self.editor.request_texture_sources.assert_not_called()

    def test_adds_a_bound_groom_if_the_preset_has_no_hair(self):
        self.selections.clear()
        folder = self.data / "Grooms/Bindings/Hair"
        folder.mkdir(parents=True)
        for name in ("WI_Hair_L_Straight", "Hair_A", "WI_Hair_S_Crop"):
            (folder / f"{name}.uasset").touch()
        result = self.create(self.spec)
        self.assertTrue(result["ok"], result)
        self.preview.try_add_item_from_wardrobe_item.assert_called_with(
            "Hair", "/MetaHumanCharacter/Optional/Grooms/Bindings/Hair/WI_Hair_L_Straight"
        )

    def test_missing_sign_in_does_not_advance_to_rigging(self):
        self.editor.request_texture_sources.side_effect = None
        result = self.create(self.spec)
        self.assertIn("sign-in", result["reason"])
        self.assertTrue(result["fallback"])
        self.editor.request_auto_rigging.assert_not_called()
        self.editor.remove_object_to_edit.assert_called_once_with(self.draft)
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_incomplete_rig_and_failed_cleanup_stop_before_assembly(self):
        self.editor.can_build_meta_human.side_effect = [False, False]
        self.assets.delete_loaded_asset.return_value = False
        result = self.create(dict(self.spec, quality="crowd"))
        self.assertFalse(result["fallback"])
        self.assertEqual(self.editor.request_auto_rigging.call_args.args[1].rig_type, self.unreal.MetaHumanRigType.JOINTS_ONLY)
        self.editor.build_meta_human.assert_not_called()

    def test_incomplete_blueprint_prevents_second_character(self):
        self.components.pop()
        result = self.create(self.spec)
        self.assertFalse(result["fallback"])
        self.assertIn("clothes", result["reason"])
        self.assets.save_directory.assert_not_called()
        self.assets.delete_loaded_asset.assert_not_called()

    def test_early_blueprint_and_unsaved_packages_are_not_success(self):
        self.assets.get_metadata_tag.return_value = ""
        self.assertFalse(self.create(self.spec)["fallback"])
        self.assets.save_directory.assert_not_called()
        self.assets.get_metadata_tag.return_value = "High"
        self.assets.save_directory.side_effect = None
        self.editor.can_build_meta_human.side_effect = [True]
        result = self.create(self.spec)
        self.assertFalse(result["fallback"])
        self.assertIn("save", result["reason"])
