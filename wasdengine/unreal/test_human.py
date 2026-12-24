"""Offline tests for MetaHuman preparation, assembly and MakeHuman import in Unreal."""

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
        u.SystemLibrary.get_command_line.return_value = "-AgentMode -unattended -NoMetaHumanAccountPortalLoginFallback -nop4"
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
            self.create = runpy.run_path(str(SCRIPT))["create_human"]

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
        self.unreal.SystemLibrary.get_command_line.return_value = "-AgentMode -unattended -nop4"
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

    def test_early_blueprint_and_unsaved_packages_are_not_success(self):
        self.assets.get_metadata_tag.return_value = ""
        self.assertFalse(self.create(self.spec)["fallback"])
        self.assets.save_directory.assert_not_called()
        self.assets.get_metadata_tag.return_value = "High"
        self.assets.save_directory.side_effect = None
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
        self.editor.request_texture_sources.side_effect = RuntimeError("private service response")
        result = self.create(self.spec, True)
        self.assertTrue(result["fallback"])
        self.assertNotIn("private", result["reason"])
        self.assets.delete_loaded_asset.assert_called_once_with(self.draft)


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

    def test_import_requires_both_sets_of_morphs_except_for_crowds(self):
        unreal = Mock()
        with patch.dict(sys.modules, {"unreal": unreal}):
            load = runpy.run_path(str(SCRIPT.with_name("wasd_makehuman.py")))["import_human"]
        unreal.get_editor_subsystem.return_value.does_directory_exist.return_value = False
        unreal.SkeletalMesh = Mock
        mesh = Mock()
        mesh.get_editor_property.side_effect = {"skeleton": Mock(), "materials": []}.__getitem__
        unreal.AssetImportTask.return_value.get_objects.return_value = [mesh]
        component = unreal.new_object.return_value
        mesh.get_path_name.return_value = "/Game/People/A/A.A"
        short = ["blink_l", "smile", "mouth_open"]
        full = ["jawOpen", "mouthSmileRight", "eyeBlinkLeft"]
        for quality, shapes, expected in (("hero", short, False), ("game", full, False),
                                          ("hero", short + full, True), ("crowd", [], True)):
            with self.subTest(quality=quality, shapes=shapes), tempfile.TemporaryDirectory() as folder:
                unreal.Paths.convert_relative_path_to_full.return_value = folder
                bones = ["pelvis", "head", "foot_l", "hand_r"]
                if quality != "crowd":
                    bones.extend(["eye_l", "eye_r"])
                component.get_num_bones.return_value = len(bones)
                component.get_bone_name.side_effect = bones.__getitem__
                mesh.get_all_morph_target_names.return_value = shapes

                def save(_tasks, root=Path(folder)):
                    path = root / "People/A/A.uasset"
                    path.parent.mkdir(parents=True)
                    path.touch()

                unreal.AssetToolsHelpers.get_asset_tools.return_value.import_asset_tasks.side_effect = save
                result = load({"name": "A", "quality": quality}, "A.glb")
                self.assertEqual(result["ok"], expected, result)
