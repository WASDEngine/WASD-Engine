"""Offline tests for MetaHuman preparation, assembly and MakeHuman import in Unreal."""

import json
import runpy
import shutil
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import Mock, call, patch

SCRIPT = Path(__file__).resolve().parents[2] / "packages/gamedev/unreal/plugin/Content/Python/wasd_human.py"
FOLDER = "/Game/MetaHumans/Mika"
SOURCE = FOLDER + "/Source/Mika"
ACTOR = FOLDER + "/BP_Mika"
STOCK = "/MetaHumanCharacter/Optional/Presets"


class Character:
    def __init__(self, name):
        self.name = name
        self.has_high_resolution_textures = True
        self.eyes = Obj(eye_left=Obj(iris=Obj()), eye_right=Obj(iris=Obj()))
        self.eyes_settings = Obj(copy=lambda: self.eyes)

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


class CreatorFixture(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.content = Path(folder.name)
        self.data = self.content / "Optional"
        for item in ("BodyTextures/B.uasset", "TextureSynthesis/T/model.ar"):
            path = self.data / item
            path.parent.mkdir(parents=True)
            path.touch()
        self.spec = dict(name="Mika", seed=17, preset="lead", gender="female", quality="hero",
                         age=62, eyes="hazel", hair_color="brown", outfit="work")
        self.unreal = u = Mock()
        u.Paths.convert_relative_path_to_full.return_value = str(self.content)
        u.SystemLibrary.get_command_line.return_value = "-AgentMode -unattended -NoMetaHumanAccountPortalLoginFallback"
        u.MetaHumanCharacter = Character
        u.SkeletalMeshComponent = Mesh
        u.ChaosClothComponent = Cloth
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
        presets = "/MetaHumanCharacter/Optional/Presets"
        self.loaded = {presets + "/Ada": self.original, ACTOR: self.actor}
        u.load_asset.side_effect = lambda path: self.loaded.get(path, path)
        self.directories = []
        u.get_default_object.return_value.get_editor_property.return_value = self.directories
        self.library = {presets: [self._preset(presets + "/Ada")]}
        registry = u.AssetRegistryHelpers.get_asset_registry.return_value
        registry.get_assets_by_path.side_effect = lambda path, **kwargs: self.library.get(path)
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
        editor.can_build_meta_human.return_value = True
        self.addCleanup(editor.request_high_resolution_textures.assert_not_called)
        with patch.dict(sys.modules, {"unreal": u}):
            create = runpy.run_path(str(SCRIPT))["create_human"]
        self.create = lambda spec, epic_cloud=False: create(spec, epic_cloud, ".unfinished")
        self.mark = self.content / FOLDER[6:] / ".unfinished"

    @staticmethod
    def _preset(path, textures=None, kind="MetaHumanCharacter"):
        return Obj(asset_name=path.split("/")[-1], package_name=path, asset_class_path=Obj(asset_name=kind),
                   get_tag_value=lambda key: textures if key == "bHasHighResolutionTextures" else None)

    def _save(self, folder):
        self.assertEqual(folder, FOLDER)
        for package in (SOURCE, ACTOR):
            path = self.content / (package[6:] + ".uasset")
            path.parent.mkdir(exist_ok=True, parents=True)
            path.touch()
        return True


class CreatorTests(CreatorFixture):
    def setUp(self):
        super().setUp()
        self.addCleanup(self.editor.request_auto_rigging.assert_not_called)
        self.addCleanup(self.editor.request_texture_sources.assert_not_called)
        self.addCleanup(self.editor.commit_skin_settings.assert_not_called)

    def test_hero_styled_on_a_copy_then_assembled_with_its_local_rig(self):
        result = self.create(self.spec)
        self.assertTrue(result["ok"], result)
        self.assertEqual((result["character"], result["blueprint"], result["preset"]), (SOURCE, ACTOR, "Ada"))
        self.tools.duplicate_asset.assert_called_once_with("Mika", FOLDER + "/Source", self.original)
        self.editor.remove_object_to_edit.assert_called_once_with(self.draft)
        self.assets.delete_loaded_asset.assert_not_called()
        self.pigment.set_float.assert_called_once()
        self.shirt.set_color.assert_called_once()
        self.assertEqual(self.draft.eyes.eye_left.iris.primary_color_u, self.draft.eyes.eye_right.iris.primary_color_u)
        self.assertIn("retains its age", result["note"])
        params = self.editor.build_meta_human.call_args.args[1]
        self.assertEqual(params.pipeline_quality, self.unreal.MetaHumanQualityLevel.HIGH)
        self.assertEqual(params.common_folder_path, FOLDER + "/Common")

    def test_exact_preset_keeps_colors_and_uses_an_existing_rig(self):
        result = self.create(dict(name="Mika", seed=0, metahuman_preset="Ada", quality="cinematic"))
        self.assertTrue(result["ok"], result)
        self.pigment.set_float.assert_not_called()
        self.shirt.set_color.assert_not_called()
        self.editor.commit_eyes_settings.assert_not_called()
        self.assertEqual(self.editor.build_meta_human.call_args.args[1].pipeline_type,
                         self.unreal.MetaHumanDefaultPipelineType.CINEMATIC)

    def test_preflight_requires_core_data_and_unattended_editor_flags(self):
        self.unreal.SystemLibrary.get_command_line.return_value = "-AgentMode -unattended"
        self.assertIn("Agent Mode", self.create(self.spec)["reason"])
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

    def test_the_folder_is_marked_as_unfinished_from_right_before_the_assembly_on(self):
        marked = []
        self.editor.commit_eyes_settings.side_effect = lambda *_args: marked.append(self.mark.parent.exists())
        self.editor.build_meta_human.side_effect = lambda *_args: marked.append(self.mark.is_file())
        self.assertTrue(self.create(self.spec)["ok"])
        self.assertEqual(marked, [False, True])
        # WASD Engine deletes the mark once it has this answer.
        self.assertTrue(self.mark.is_file())

    def test_files_that_came_into_the_folder_during_the_preparation_are_neither_marked_nor_built_over(self):
        folder = self.mark.parent
        # In a project with source control, Unreal saves the draft as it copies the preset.
        for path, ok in ((folder / "Source", True), (folder / "Source/Mika.uasset", True), (folder / "Source/Own.uasset", False),
                         (folder / "Own.uasset", False)):
            def arrive(*_args, path=path):
                (path.parent if path.suffix else path).mkdir(parents=True)
                if path.suffix:
                    path.touch()

            with self.subTest(path=path.relative_to(folder)):
                shutil.rmtree(folder, ignore_errors=True)
                self.editor.build_meta_human.reset_mock()
                self.assets.delete_loaded_asset.reset_mock()
                self.editor.commit_eyes_settings.side_effect = arrive
                result = self.create(self.spec)
                self.assertEqual(result["ok"], ok, result)
                self.assertEqual(self.mark.is_file(), ok)
        self.assertEqual(result, {"ok": False, "reason": f"{FOLDER} already exists. Choose a new name.", "fallback": False, "taken": FOLDER})
        self.editor.build_meta_human.assert_not_called()
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)
        self.assertTrue((folder / "Own.uasset").is_file())

    def test_an_unexpected_error_of_an_assembly_says_where_to_look(self):
        self.assets.save_directory.side_effect = KeyError("no such package")
        result = self.create(self.spec)
        self.assertEqual(result, {"ok": False, "reason": f"MetaHuman failed while saving {FOLDER}. KeyError: 'no such package'. "
                                                       f"Check {FOLDER} before retrying.", "fallback": False})

    def test_no_assembly_starts_in_a_folder_that_cannot_be_marked(self):
        self.mark.parent.parent.touch()
        result = self.create(self.spec)
        self.assertTrue(result["fallback"], result)
        self.assertIn(f"assembling {FOLDER}", result["reason"])
        self.editor.build_meta_human.assert_not_called()
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_body_mismatch_discards_draft_without_cloud_request(self):
        result = self.create(dict(self.spec, gender="male"))
        self.assertTrue(result["fallback"])
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_no_clothes_no_success(self):
        self.instance.try_add_slot_selection.side_effect = None
        self.instance.try_add_slot_selection.return_value = False
        result = self.create(self.spec)
        self.assertIn("outfit", result["reason"])
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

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

    def test_missing_local_textures_skip_the_exact_preset_before_editing(self):
        root = "/MetaHumanCharacter/Optional/Presets"
        self.library[root].append(self._preset(root + "/Eve"))
        self.original.has_high_resolution_textures = False
        result = self.create(dict(self.spec, metahuman_preset="Ada"))
        self.assertIn("high-resolution textures", result["reason"])
        self.unreal.load_asset.assert_called_once_with("/MetaHumanCharacter/Optional/Presets/Ada")
        self.tools.duplicate_asset.assert_not_called()
        self.editor.try_add_object_to_edit.assert_not_called()

    def test_stock_presets_skip_asset_loads_and_allow_local_fallback(self):
        root = "/MetaHumanCharacter/Optional/Presets"
        self.library[root] = [self._preset(root + "/Ada", "False")]
        result = self.create(self.spec)
        self.assertTrue(result["fallback"])
        self.assertIn("high-resolution textures", result["reason"])
        self.assertIn("enable High-fidelity MetaHumans in Settings > General", result["reason"])
        self.unreal.load_asset.assert_not_called()
        self.tools.duplicate_asset.assert_not_called()

    def test_model_input_cannot_enable_epic_services(self):
        self.original.has_high_resolution_textures = False
        result = self.create(dict(self.spec, epic_cloud=True))
        self.assertTrue(result["fallback"])
        self.tools.duplicate_asset.assert_not_called()

    def test_opt_in_never_submits_other_projects_presets_or_redirects(self):
        self.directories.append(Obj(path="/Game/Cast"))
        self.library["/Game/Cast"] = [self._preset("/Game/Cast/Custom", "False")]
        self.loaded["/Game/Cast/Custom"] = Character("Custom")
        # A redirect under the stock folder resolves outside it.
        self.original.get_path_name = lambda: "/Game/Cast/Custom.Custom"
        result = self.create(self.spec, True)
        self.assertTrue(result["fallback"])
        self.assertNotIn("Settings", result["reason"])
        self.tools.duplicate_asset.assert_not_called()

    def test_prepared_project_preset_stays_local_even_with_epic_enabled(self):
        path = "/Game/Cast/Custom"
        self.directories.append(Obj(path="/Game/Cast"))
        self.library["/Game/Cast"] = [self._preset(path, "True")]
        self.loaded[path] = Character("Custom")
        result = self.create(self.spec, True)
        self.assertEqual(result["preset"], "Custom")

    def test_project_library_skips_unsaved_and_unrelated_assets(self):
        path = "/Game/Cast/Ready"
        self.directories.append(Obj(path="/Game/Cast/"))
        self.library["/Game/Cast"] = [self._preset(path, "True"), self._preset("/Game/Cast/Hat", kind="StaticMesh")]
        self.library["/Game/Elsewhere"] = [self._preset("/Game/Elsewhere/Other")]
        self.dirty.return_value = [Obj(get_name=lambda: "/metahumancharacter/optional/presets/ada")]
        prepared = self.loaded[path] = Character("Ready")
        result = self.create(self.spec)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["preset"], "Ready")
        self.tools.duplicate_asset.assert_called_once_with("Mika", FOLDER + "/Source", prepared)
        self.assertEqual(self.unreal.load_asset.call_args_list[0].args, (path,))

    def test_incomplete_rig_discards_only_the_draft_before_styling(self):
        self.editor.can_build_meta_human.return_value = False
        result = self.create(self.spec)
        self.assertIn("facial rig", result["reason"])
        self.editor.commit_eyes_settings.assert_not_called()
        self.editor.remove_object_to_edit.assert_called_once_with(self.draft)
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)
        self.editor.build_meta_human.assert_not_called()

    def test_rig_invalidated_during_styling_is_not_rebuilt(self):
        self.editor.can_build_meta_human.side_effect = [True, False]
        self.assertIn("invalidated", self.create(self.spec)["reason"])
        self.editor.build_meta_human.assert_not_called()
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_incomplete_rig_and_failed_cleanup_stop_before_assembly(self):
        self.editor.can_build_meta_human.return_value = False
        self.assets.delete_loaded_asset.return_value = False
        result = self.create(dict(self.spec, quality="crowd"))
        self.assertFalse(result["fallback"])
        self.editor.build_meta_human.assert_not_called()

    def test_incomplete_blueprint_prevents_second_character(self):
        self.components.pop()
        result = self.create(self.spec)
        self.assertFalse(result["fallback"])
        self.assertIn("clothes", result["reason"])
        self.assets.save_directory.assert_not_called()
        self.assets.delete_loaded_asset.assert_not_called()

    def test_an_error_logged_during_a_complete_assembly_is_only_noted(self):
        # Unreal raises what a script logged as an error once the call has returned.
        logged = (f"MetaHumanCharacterEditorSubsystem: {FOLDER}/Common/Face_ControlBoard_CtrlRig : Cannot break link "
                  f"A.B -> C.D in package {self.content}/Face\n  RuntimeWarning: more")
        self.editor.build_meta_human.side_effect = RuntimeError(logged)
        result = self.create(self.spec)
        self.assertTrue(result["ok"], result)
        self.assertEqual((result["character"], result["blueprint"]), (SOURCE, ACTOR))
        self.assets.save_directory.assert_called_once_with(FOLDER)
        self.editor.remove_object_to_edit.assert_called_once_with(self.draft)
        self.assets.delete_loaded_asset.assert_not_called()
        self.assertIn("retains its age", result["note"])
        self.assertIn("Face_ControlBoard_CtrlRig : Cannot break link A.B -> C.D", result["note"])
        self.assertNotIn("\n", result["note"])

    def test_an_error_logged_while_closing_or_saving_a_complete_character_does_not_lose_it(self):
        self.editor.remove_object_to_edit.side_effect = RuntimeError("MetaHumanCharacterEditorSubsystem: Accessed None")
        for left, reason in ((False, "Could not save the complete MetaHuman"), (True, None)):
            # The first save raises what a script logged meanwhile. The second one takes what is left and tells of it.
            saves = iter([RuntimeError("EditorAssetLibrary: Accessed None"), left])

            def save(folder, saves=saves, left=left):
                answer = next(saves)
                if left:
                    self._save(folder)
                if isinstance(answer, Exception):
                    raise answer
                return answer

            with self.subTest(left=left):
                self.assets.save_directory.side_effect = save
                shutil.rmtree(self.mark.parent, ignore_errors=True)
                result = self.create(self.spec)
                self.assertEqual(result["ok"], reason is None, result)
                if reason:
                    self.assertIn(reason, result["reason"])
                    self.assertFalse(result["fallback"])

    def test_what_creator_deleted_of_a_finished_character_is_collected(self):
        collect = self.unreal.SystemLibrary.collect_garbage
        collect.side_effect = RuntimeError("SystemLibrary: Accessed None")
        result = self.create(self.spec)
        self.assertTrue(result["ok"], result)
        collect.assert_called_once_with()

    def test_an_error_logged_during_an_incomplete_assembly_fails_with_its_text(self):
        self.editor.build_meta_human.side_effect = RuntimeError("MetaHumanCharacterEditorSubsystem: the face has no rig")
        self.components.pop()
        result = self.create(self.spec)
        self.assertFalse(result["ok"])
        self.assertFalse(result["fallback"])
        self.assertIn("clothes", result["reason"])
        self.assertIn("the face has no rig", result["reason"])
        self.assets.save_directory.assert_not_called()
        self.assets.delete_loaded_asset.assert_not_called()

    def test_an_unexpected_error_names_its_step_and_its_first_line(self):
        self.unreal.load_asset.side_effect = KeyError("no such preset\nmore")
        self.assertEqual(self.create(self.spec)["reason"],
                         "MetaHuman failed while opening a Creator preset. KeyError: 'no such preset\\nmore'")
        self.unreal.load_asset.side_effect = RuntimeError("no such preset\nmore")
        result = self.create(self.spec)
        self.assertEqual(result["reason"], "MetaHuman failed while opening a Creator preset. RuntimeError: no such preset")
        self.assertTrue(result["fallback"])
        self.assertFalse(self.create(dict(self.spec, metahuman_preset="Ada"))["fallback"])

    def test_every_seed_has_its_own_order_of_presets(self):
        for name in "ABCDEFGHIJKL":
            self.library[STOCK].append(self._preset(f"{STOCK}/{name}", "False" if name > "F" else "True"))
        with patch.dict(sys.modules, {"unreal": self.unreal}):
            candidates = runpy.run_path(str(SCRIPT))["_candidates"]
        for epic_cloud in (False, True):
            orders = [candidates(dict(self.spec, seed=seed), set(), epic_cloud)
                      for seed in (5, -5, 2 ** 31 - 1, -2 ** 31, 1 - 2 ** 31, 0, -1)]
            self.assertEqual(len({tuple(order) for order in orders}), len(orders))
            self.assertEqual({tuple(sorted(order)) for order in orders}, {tuple(sorted(orders[0]))})

    def test_early_blueprint_and_unsaved_packages_are_not_success(self):
        self.assets.get_metadata_tag.return_value = ""
        self.assertFalse(self.create(self.spec)["fallback"])
        self.assets.save_directory.assert_not_called()
        self.assets.get_metadata_tag.return_value = "High"
        self.assets.save_directory.side_effect = None
        shutil.rmtree(self.mark.parent)
        result = self.create(self.spec)
        self.assertFalse(result["fallback"])
        self.assertIn("save", result["reason"])


class EpicTests(CreatorFixture):
    def setUp(self):
        super().setUp()
        self.library[STOCK] = [self._preset(STOCK + "/Ada", "False")]
        self.original.get_path_name = lambda: STOCK + "/Ada.Ada"
        self.original.has_high_resolution_textures = self.draft.has_high_resolution_textures = False
        self.unreal.MetaHumanCharacterTextureRequestParams = Obj
        self.unreal.MetaHumanCharacterAutoRiggingRequestParams = Obj
        self.unreal.RequestTextureResolution = Obj(RES8K=Obj(value=8192), RES2K=Obj(value=2048))
        self.draft.skin_settings = Obj(copy=lambda: Obj(desired_texture_sources_resolutions=Obj()))
        self.draft.get_editor_property = Mock(return_value=False)
        self.editor.can_build_meta_human.return_value = False
        self.editor.request_texture_sources.side_effect = self._download
        self.editor.request_auto_rigging.side_effect = self._rig

    def _download(self, character, request):
        self.assertIs(character, self.draft)
        self.assertEqual(request, Obj(blocking=True, report_progress=False))
        settings = self.editor.commit_skin_settings.call_args.args[1]
        size = settings.desired_texture_sources_resolutions.face_albedo.value
        normal = Obj(get_editor_property=lambda name: {"size_x": size, "size_y": size}[name])
        auxiliary = Obj(get_editor_property=lambda name: 2048)
        character.has_high_resolution_textures = True
        face, body = self.unreal.FaceTextureType, self.unreal.BodyTextureType
        character.synthesized_face_textures_info = {
            face.BASECOLOR: auxiliary, face.NORMAL: normal, face.CAVITY: auxiliary,
            face.BASECOLOR_ANIMATED_CM1: auxiliary, face.NORMAL_ANIMATED_WM1: auxiliary,
            face.BASECOLOR_ANIMATED_CM2: auxiliary, face.NORMAL_ANIMATED_WM2: auxiliary,
            face.BASECOLOR_ANIMATED_CM3: auxiliary, face.NORMAL_ANIMATED_WM3: auxiliary,
        }
        character.high_res_body_textures_info = {body.BODY_BASECOLOR: auxiliary, body.BODY_NORMAL: normal}

    def _rig(self, character, request):
        self.assertIs(character, self.draft)
        self.assertTrue(character.has_high_resolution_textures)
        self.editor.can_build_meta_human.return_value = True
        full = self.unreal.MetaHumanRigType.JOINTS_AND_BLEND_SHAPES
        character.get_editor_property.return_value = request.rig_type == full

    def test_requested_8k_source_maps_and_full_rig_on_one_stock_draft(self):
        result = self.create(self.spec, True)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["preset"], "Ada")
        self.assertIn("8K", result["note"])
        self.assertFalse(self.original.has_high_resolution_textures)
        self.editor.request_texture_sources.assert_called_once()
        resolutions = self.editor.commit_skin_settings.call_args.args[1].desired_texture_sources_resolutions
        self.assertEqual(len(vars(resolutions)), 8)
        self.assertTrue(all(res.value == 8192 for res in vars(resolutions).values()))
        full = self.unreal.MetaHumanRigType.JOINTS_AND_BLEND_SHAPES
        self.editor.request_auto_rigging.assert_called_once_with(
            self.draft, Obj(blocking=True, report_progress=False, rig_type=full)
        )
        self.editor.build_meta_human.assert_called_once()

    def test_explicit_crowd_quality_requests_smaller_sources_and_joints(self):
        result = self.create(dict(self.spec, quality="crowd"), True)
        self.assertTrue(result["ok"], result)
        resolutions = self.editor.commit_skin_settings.call_args.args[1].desired_texture_sources_resolutions
        self.assertTrue(all(res.value == 2048 for res in vars(resolutions).values()))
        rig = self.editor.request_auto_rigging.call_args.args[1].rig_type
        self.assertEqual(rig, self.unreal.MetaHumanRigType.JOINTS_ONLY)

    def test_opt_in_body_mismatch_discards_draft_before_sending_anything(self):
        result = self.create(dict(self.spec, gender="male"), True)
        self.assertTrue(result["fallback"])
        self.editor.request_texture_sources.assert_not_called()
        self.editor.request_auto_rigging.assert_not_called()
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_partial_texture_success_never_sends_face_or_starts_assembly(self):
        def partial(character, request):
            self._download(character, request)
            character.high_res_body_textures_info.clear()

        self.editor.request_texture_sources.side_effect = partial
        result = self.create(self.spec, True)
        self.assertTrue(result["fallback"])
        self.assertIn("Settings > General", result["reason"])
        self.editor.request_auto_rigging.assert_not_called()
        self.editor.build_meta_human.assert_not_called()
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_cinematic_requires_full_resolution_normals(self):
        def partial(character, request):
            self._download(character, request)
            normal = self.unreal.FaceTextureType.NORMAL
            character.synthesized_face_textures_info[normal] = Obj(get_editor_property=lambda key: 2048)

        self.editor.request_texture_sources.side_effect = partial
        result = self.create(dict(self.spec, quality="cinematic"), True)
        self.assertIn("textures", result["reason"])
        self.editor.request_auto_rigging.assert_not_called()
        self.editor.build_meta_human.assert_not_called()

    def test_hero_requires_blendshapes_and_never_substitutes_a_named_preset(self):
        self.editor.request_auto_rigging.side_effect = None
        self.editor.can_build_meta_human.return_value = True
        result = self.create(dict(self.spec, metahuman_preset="Ada"), True)
        self.assertFalse(result["fallback"])
        self.assertIn("facial rig", result["reason"])
        self.editor.build_meta_human.assert_not_called()
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_service_exception_does_not_disclose_response_details(self):
        for request, missing in ((self.editor.request_auto_rigging, "facial rig"), (self.editor.request_texture_sources, "textures")):
            self.assets.delete_loaded_asset.reset_mock()
            self.draft.has_high_resolution_textures = False
            request.side_effect = RuntimeError("private service response")
            result = self.create(self.spec, True)
            self.assertTrue(result["fallback"])
            self.assertIn(missing, result["reason"])
            self.assertIn("reconnect to Epic", result["reason"])
            self.assertNotIn("private", result["reason"])
            self.assets.delete_loaded_asset.assert_called_once_with(self.draft)

    def test_an_error_logged_by_a_finished_request_does_not_lose_what_it_brought(self):
        def finish(work):
            def call(character, request):
                work(character, request)
                raise RuntimeError("private service response")
            return call

        self.editor.request_texture_sources.side_effect = finish(self._download)
        self.editor.request_auto_rigging.side_effect = finish(self._rig)
        result = self.create(self.spec, True)
        self.assertTrue(result["ok"], result)
        self.assertNotIn("private", result["note"])
        self.assets.delete_loaded_asset.assert_not_called()

    def test_nothing_that_unreal_logs_or_raises_is_quoted_while_epic_takes_part(self):
        self.editor.build_meta_human.side_effect = RuntimeError("private account name")
        result = self.create(self.spec, True)
        self.assertTrue(result["ok"], result)
        self.assertNotIn("private", result["note"])
        shutil.rmtree(self.mark.parent)
        self.components.pop()
        self.assertTrue(self.create(self.spec, True)["reason"].endswith(f"Check {FOLDER} before retrying."))
        shutil.rmtree(self.mark.parent)
        self.unreal.load_asset.side_effect = RuntimeError("private account name")
        self.assertEqual(self.create(self.spec, True)["reason"], "MetaHuman failed while opening a Creator preset. RuntimeError.")


def model(path, meshes):
    """Write a GLB whose meshes hold the given shapes, each with how far it moves a point in meters."""
    accessors = []

    def target(move):
        accessors.append({"min": [0, -move, 0], "max": [0, 0, 0]})
        return {"POSITION": len(accessors) - 1}

    scene = json.dumps({
        "meshes": [{"extras": {"targetNames": list(shapes)}, "primitives": [{"targets": [target(m) for m in shapes.values()]}]}
                   if shapes else {"primitives": [{}]} for shapes in meshes],
        "accessors": accessors,
    }).encode()
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 20 + len(scene)) + struct.pack("<I4s", len(scene), b"JSON") + scene)


class MakeHumanTests(unittest.TestCase):
    def test_only_the_new_ribbons_get_a_directional_material(self):
        unreal = Mock()
        with patch.dict(sys.modules, {"unreal": unreal}):
            light = runpy.run_path(str(SCRIPT.with_name("wasd_makehuman.py")))["_light_fibers"]
        mesh, assets = Mock(), Mock()
        original = Mock()
        slots = [Obj(material_slot_name=name, material_interface=original) for name in
                 ("WASD_hair_wisps", "WASD_hair_fibers_crop", "WASD_hair_fibers_silk_crop")]
        mesh.get_editor_property.return_value = slots
        edit = unreal.MaterialEditingLibrary
        edit.recompile_material.return_value = []
        material = unreal.AssetToolsHelpers.get_asset_tools.return_value.create_asset.return_value
        folder = "/Game/People/A"
        self.assertIsNone(light(mesh, folder, assets))
        self.assertEqual([slot.material_interface for slot in slots], [original, original, material])
        mesh.set_editor_property.assert_called_once_with("materials", slots)
        pins = unreal.MaterialProperty
        self.assertEqual({c.args[2] for c in edit.connect_material_property.call_args_list},
                         {pins.MP_BASE_COLOR, pins.MP_NORMAL, pins.MP_ROUGHNESS, pins.MP_SPECULAR, pins.MP_ANISOTROPY})
        self.assertEqual([c.args[0] for c in assets.save_loaded_asset.call_args_list], [material, mesh])

    def _import(self, unreal, slots, quality="hero"):
        """Import a person whose mesh arrives with a whole rig and these material slots."""
        with patch.dict(sys.modules, {"unreal": unreal}):
            load = runpy.run_path(str(SCRIPT.with_name("wasd_makehuman.py")))["import_human"]
        unreal.SkeletalMesh = Mock
        unreal.InterchangeGenericAssetsPipeline = Mock
        unreal.InterchangeProjectSettingsScript.get_pipeline_stack_from_source_data.return_value = []
        unreal.get_editor_subsystem.return_value.does_directory_exist.return_value = False
        bones = ["pelvis", "head", "foot_l", "hand_r", "eye_l", "eye_r"]
        component = unreal.new_object.return_value
        component.get_num_bones.return_value = len(bones)
        component.get_bone_name.side_effect = bones.__getitem__
        mesh = Mock()
        mesh.get_editor_property.side_effect = {"skeleton": Mock(), "materials": slots}.__getitem__
        mesh.get_path_name.return_value = "/Game/People/A/A.A"
        mesh.get_all_morph_target_names.return_value = [] if quality == "crowd" else ["blink_l", "mouth_open", "smile"]
        unreal.AssetImportTask.return_value.get_objects.return_value = [mesh]
        with tempfile.TemporaryDirectory() as folder:
            unreal.Paths.convert_relative_path_to_full.return_value = folder
            unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks.side_effect = (
                lambda _tasks: (Path(folder) / "People/A/A.uasset").touch())
            glb = Path(folder) / "A.glb"
            model(glb, [{}])
            return load({"name": "A", "quality": quality}, str(glb), ".unfinished")

    def _masks(self):
        """A stand-in for Unreal, and what makes an imported material of an alpha mode and a blend mode in it."""
        unreal = Mock()

        class Instance(Mock):
            pass

        class Overrides(Obj):
            def set_editor_property(self, name, value):
                setattr(self, name, value)

        def instance(alpha, blend):
            overrides = Overrides(override_blend_mode=True)
            return Instance(alpha=alpha, overrides=overrides, usages=[], get_blend_mode=Mock(return_value=blend),
                            get_editor_property=Mock(return_value=overrides))

        unreal.MaterialInstanceConstant = Instance
        edit = unreal.MaterialEditingLibrary
        edit.has_material_usage.side_effect = lambda material, usage: usage in material.usages
        edit.set_material_usage_override.side_effect = lambda material, usage: material.usages.append(usage)
        edit.get_material_instance_scalar_parameter_value.side_effect = lambda material, name: {"AlphaMode": material.alpha}[name]
        edit.recompile_material.return_value = []
        return unreal, instance

    def test_masks_cut_their_strands_out(self):
        for quality in ("crowd", "hero"):
            for saved in (True, False):
                with self.subTest(quality=quality, saved=saved):
                    unreal, instance = self._masks()
                    blend, edit, assets = unreal.BlendMode, unreal.MaterialEditingLibrary, unreal.get_editor_subsystem.return_value
                    assets.save_loaded_asset.return_value = saved
                    # Hair as Interchange makes it with Substrate and without, a solid part, glass, and a material of the project.
                    hair = instance(1, blend.BLEND_TRANSLUCENT_COLORED_TRANSMITTANCE)
                    cut = instance(1, blend.BLEND_MASKED)
                    solid = instance(0, blend.BLEND_OPAQUE)
                    glass = instance(2, blend.BLEND_TRANSLUCENT_COLORED_TRANSMITTANCE)
                    slots = [Obj(material_slot_name=f"Part_{index}", material_interface=material)
                             for index, material in enumerate((hair, solid, cut, glass, Mock(), None))]
                    result = self._import(unreal, slots, quality)
                    unreal.load_asset.assert_called_once_with("/InterchangeAssets/gltf/MaterialInstances/MI_Default_Mask_DS")
                    edit.set_material_instance_parent.assert_called_once_with(hair, unreal.load_asset.return_value)
                    self.assertFalse(hair.overrides.override_blend_mode)
                    self.assertTrue(glass.overrides.override_blend_mode)
                    self.assertIn(call(hair, False), assets.save_loaded_asset.call_args_list)
                    self.assertEqual(result, {"ok": True, "mesh": "/Game/People/A/A"} if saved else
                                     {"ok": False, "reason": "Unreal could not save the material of Part_0."})

    def test_every_part_may_follow_the_shapes_in_a_game(self):
        for quality in ("crowd", "hero"):
            with self.subTest(quality=quality):
                unreal, instance = self._masks()
                blend, assets = unreal.BlendMode, unreal.get_editor_subsystem.return_value
                morphs = unreal.MaterialUsage.MATUSAGE_MORPH_TARGETS
                saved = []

                def save(asset, _only_if_is_dirty, saved=saved):
                    saved.append((asset, list(getattr(asset, "usages", ()))))
                    return True

                assets.save_loaded_asset.side_effect = save
                skin = instance(0, blend.BLEND_OPAQUE)
                hair = instance(1, blend.BLEND_TRANSLUCENT_COLORED_TRANSMITTANCE)
                # An earlier part of the same material, or Unreal itself, may have set it.
                eyes = instance(0, blend.BLEND_OPAQUE)
                eyes.usages.append(morphs)
                slots = [Obj(material_slot_name=f"Part_{index}", material_interface=material)
                         for index, material in enumerate((skin, hair, eyes, skin))]
                self.assertEqual(self._import(unreal, slots, quality), {"ok": True, "mesh": "/Game/People/A/A"})
                # A crowd has no shapes, so only its mask changes.
                self.assertEqual(saved, [(hair, [])] if quality == "crowd" else [(skin, [morphs]), (hair, [morphs])])

    def test_an_error_logged_while_a_material_saves_loses_no_person(self):
        for left in (False, True):
            with self.subTest(left=left):
                unreal, instance = self._masks()
                unsaved = []

                def save(asset, only_if_is_dirty, unsaved=unsaved, left=left):
                    if only_if_is_dirty:
                        return asset not in unsaved
                    if left:
                        unsaved.append(asset)
                    # As for a check of the project's own that runs on each save.
                    raise RuntimeError("AssetCheck: Accessed None trying to read Budget")

                unreal.get_editor_subsystem.return_value.save_loaded_asset.side_effect = save
                hair = instance(1, unreal.BlendMode.BLEND_TRANSLUCENT_COLORED_TRANSMITTANCE)
                fibers = instance(0, unreal.BlendMode.BLEND_OPAQUE)
                slots = [Obj(material_slot_name="WASD_hair_wisps", material_interface=hair),
                         Obj(material_slot_name="WASD_hair_fibers_silk_crop", material_interface=fibers)]
                self.assertEqual(self._import(unreal, slots), {"ok": True, "mesh": "/Game/People/A/A"} if not left else
                                 {"ok": False, "reason": "Unreal could not save the hair material."})

    def test_import_requires_every_shape_of_the_file(self):
        unreal = Mock()
        with patch.dict(sys.modules, {"unreal": unreal}):
            load = runpy.run_path(str(SCRIPT.with_name("wasd_makehuman.py")))["import_human"]
        unreal.get_editor_subsystem.return_value.does_directory_exist.return_value = False
        unreal.SkeletalMesh = Mock
        unreal.InterchangeGenericAssetsPipeline = Mock
        unreal.InterchangeProjectSettingsScript.get_pipeline_stack_from_source_data.return_value = []
        mesh = Mock()
        mesh.get_editor_property.side_effect = {"skeleton": Mock(), "materials": []}.__getitem__
        unreal.AssetImportTask.return_value.get_objects.return_value = [mesh]
        component = unreal.new_object.return_value
        mesh.get_path_name.return_value = "/Game/People/A/A.A"
        face = dict.fromkeys(["blink_l", "smile", "mouth_open"], .01)
        capture = face | dict.fromkeys(["jawOpen", "mouthSmileRight"], .01)
        clothes = {"WASD_Knee_l": .007}
        for quality, meshes, lost, missing in (
            ("hero", [capture, clothes, {}], [], None),
            ("game", [face, clothes], [], None),
            ("game", [capture, clothes], ["jawOpen"], "jawOpen"),
            ("game", [face, clothes], ["WASD_Knee_l"], "WASD_Knee_l"),
            # Unreal keeps no shape that moves nothing, as a fold of the other leg can be.
            ("hero", [face, clothes | {"WASD_Knee_r": .00001}], ["WASD_Knee_r"], None),
            ("game", [clothes, {}], [], "blink_l, mouth_open, smile"),
            ("crowd", [{}], [], None),
        ):
            with self.subTest(quality=quality, meshes=meshes, lost=lost), tempfile.TemporaryDirectory() as folder:
                unreal.Paths.convert_relative_path_to_full.return_value = folder
                bones = ["pelvis", "head", "foot_l", "hand_r"]
                if quality != "crowd":
                    bones.extend(["eye_l", "eye_r"])
                component.get_num_bones.return_value = len(bones)
                component.get_bone_name.side_effect = bones.__getitem__
                mesh.get_all_morph_target_names.return_value = [key for shapes in meshes for key in shapes if key not in lost]
                glb = Path(folder) / "A.glb"
                model(glb, meshes)

                def save(_tasks, root=Path(folder)):
                    # Whatever ends the import from here on, the folder is known as its own.
                    self.assertEqual([path.name for path in (root / "People/A").iterdir()], [".unfinished"])
                    (root / "People/A/A.uasset").touch()

                import_asset_tasks = unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks
                import_asset_tasks.reset_mock()
                import_asset_tasks.side_effect = save
                result = load({"name": "A", "quality": quality}, str(glb), ".unfinished")
                self.assertEqual(result["ok"], missing is None, result)
                if missing is not None:
                    self.assertIn(f"/Game/People/A. It lacks {missing}.", result["reason"])
                again = load({"name": "A", "quality": quality}, str(glb), ".unfinished")
                self.assertIn("/Game/People/A already holds other assets", again["reason"])
                import_asset_tasks.assert_called_once()

    def test_import_makes_one_mesh_of_all_that_share_the_skeleton(self):
        unreal = Mock()
        with patch.dict(sys.modules, {"unreal": unreal}):
            load = runpy.run_path(str(SCRIPT.with_name("wasd_makehuman.py")))["import_human"]
        unreal.get_editor_subsystem.return_value.does_directory_exist.return_value = False
        unreal.SkeletalMesh = Mock

        class Assets(Mock):
            pass

        unreal.InterchangeGenericAssetsPipeline = Assets
        assets = Assets(mesh_pipeline=Obj(combine_skeletal_meshes_behavior="DO_NOT_COMBINE"))
        materials = Obj(mesh_pipeline=Obj(combine_skeletal_meshes_behavior="DO_NOT_COMBINE"))
        settings = unreal.InterchangeProjectSettingsScript.get_pipeline_stack_from_source_data
        settings.return_value = [assets, materials]
        task = unreal.AssetImportTask.return_value
        task.get_objects.return_value = [Mock(), Mock()]
        options = unreal.InterchangePipelineStackOverride.return_value
        together = unreal.InterchangeCombineSkeletalMeshesBehavior.BY_SKELETON

        def check(tasks):
            self.assertEqual(tasks, [task])
            self.assertIs(task.options, options)
            self.assertEqual([call.args for call in options.add_pipeline.call_args_list], [(assets,), (materials,)])
            self.assertIs(assets.mesh_pipeline.combine_skeletal_meshes_behavior, together)
            self.assertEqual(materials.mesh_pipeline.combine_skeletal_meshes_behavior, "DO_NOT_COMBINE")

        unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks.side_effect = check
        with tempfile.TemporaryDirectory() as folder:
            unreal.Paths.convert_relative_path_to_full.return_value = folder
            result = load({"name": "A", "quality": "hero"}, "A.glb", ".unfinished")
        self.assertIn("Unreal imported 2.", result["reason"])
        unreal.InterchangeManager.create_source_data.assert_called_once_with("A.glb")
        settings.assert_called_once_with(False, unreal.InterchangeManager.create_source_data.return_value)

    def test_an_error_logged_during_the_import_loses_no_person_that_arrived(self):
        unreal = Mock()
        with patch.dict(sys.modules, {"unreal": unreal}):
            load = runpy.run_path(str(SCRIPT.with_name("wasd_makehuman.py")))["import_human"]
        unreal.get_editor_subsystem.return_value.does_directory_exist.return_value = False
        unreal.SkeletalMesh = Mock
        unreal.InterchangeGenericAssetsPipeline = Mock
        unreal.InterchangeProjectSettingsScript.get_pipeline_stack_from_source_data.return_value = []
        mesh = Mock()
        mesh.get_editor_property.side_effect = {"skeleton": Mock(), "materials": []}.__getitem__
        mesh.get_path_name.return_value = "/Game/People/A/A.A"
        bones = ["pelvis", "head", "foot_l", "hand_r"]
        component = unreal.new_object.return_value
        component.get_num_bones.return_value = len(bones)
        component.get_bone_name.side_effect = bones.__getitem__
        mesh.get_all_morph_target_names.return_value = []
        for arrived in ([mesh], []):
            with self.subTest(arrived=len(arrived)), tempfile.TemporaryDirectory() as folder:
                unreal.Paths.convert_relative_path_to_full.return_value = folder
                unreal.AssetImportTask.return_value.get_objects.return_value = arrived

                def save(_tasks, root=Path(folder)):
                    (root / "People/A/A.uasset").touch()
                    # As for a Blueprint of the project's own that runs after each import.
                    raise RuntimeError("AssetTools: Accessed None trying to read Badge\nBP_Tidy: line 3")

                unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks.side_effect = save
                glb = Path(folder) / "A.glb"
                model(glb, [{}])
                result = load({"name": "A", "quality": "crowd"}, str(glb), ".unfinished")
                # A second import would find the files of the first.
                unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks.assert_called_once()
                unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks.reset_mock()
                if arrived:
                    self.assertEqual(result, {"ok": True, "mesh": "/Game/People/A/A"})
                else:
                    self.assertFalse(result["ok"])
                    self.assertRegex(result["reason"], "Unreal imported 0. AssetTools: Accessed None trying to read Badge$")

    def test_an_error_of_a_character_that_unreal_still_loads_does_not_stop_the_import(self):
        unreal = Mock()
        settings = unreal.InterchangeProjectSettingsScript.get_pipeline_stack_from_source_data
        # As for the face animation of a MetaHuman that was assembled right before.
        settings.side_effect = [RuntimeError("InterchangeProjectSettingsScript: Provided Skeleton A does not match B"), []]
        self.assertEqual(self._import(unreal, []), {"ok": True, "mesh": "/Game/People/A/A"})
        # One that comes again is the project's own trouble, and nothing gets imported without its settings.
        settings.side_effect = [RuntimeError("Skeleton A"), RuntimeError("Project settings are broken")]
        with self.assertRaisesRegex(RuntimeError, "Project settings are broken"):
            self._import(unreal, [])

    def test_import_marks_no_folder_that_was_there(self):
        unreal = Mock()
        with patch.dict(sys.modules, {"unreal": unreal}):
            load = runpy.run_path(str(SCRIPT.with_name("wasd_makehuman.py")))["import_human"]
        exists = unreal.get_editor_subsystem.return_value.does_directory_exist
        with tempfile.TemporaryDirectory() as folder:
            unreal.Paths.convert_relative_path_to_full.return_value = folder
            person = Path(folder) / "People/A"
            # Unreal can know a folder of assets that nobody has saved yet.
            exists.return_value = True
            self.assertFalse(load({"name": "A", "quality": "hero"}, "A.glb", ".unfinished")["ok"])
            self.assertFalse(person.exists())
            exists.return_value = False
            person.mkdir(parents=True)
            self.assertFalse(load({"name": "A", "quality": "hero"}, "A.glb", ".unfinished")["ok"])
            self.assertEqual(list(person.iterdir()), [])
        unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks.assert_not_called()
