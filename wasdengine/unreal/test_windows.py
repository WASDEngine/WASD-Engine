"""A miniature Windows Launcher install, compiled targets and split release, tested on any host."""

from __future__ import annotations

import contextlib
import errno
import io
import json
import os
import shutil
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict
from unittest import mock

import build_windows as builder
import test_runtime as mac

runtime = mac.runtime
selection = runtime.selection
win = runtime.windows


def pe() -> bytes:
    """An x64 PE header without executable instructions."""
    header = bytearray(512)
    header[:2] = b"MZ"
    struct.pack_into("<I", header, 60, 64)
    header[64:68] = b"PE\0\0"
    struct.pack_into("<H", header, 68, 0x8664)
    struct.pack_into("<H", header, 88, 0x20B)
    return bytes(header)


def converter(version: str) -> bytes:
    """Apple's Metal Shader Converter for Windows, which states its version."""
    major, minor, patch = (int(number) for number in version.split("."))
    return pe() + struct.pack("<2I4H", 0xFEEF04BD, 0x10000, minor, major, 0, patch)


def put(path: Path, value: Any = b"fixture") -> None:
    """Write a byte or JSON fixture."""
    mac.write(str(path), value if isinstance(value, bytes) else json.dumps(value).encode())


def make_engine(folder: Path) -> None:
    """Build a minimal Launcher tree including Windows and Mac-only plugins."""
    root = folder / "UE_5.9"
    put(root / "Engine/Build/InstalledBuild.txt")
    put(root / "Engine/Build/Build.version", {"MajorVersion": 5, "MinorVersion": 9, "PatchVersion": 0, "Changelist": 61469031})
    for directory, _ in selection.FOLDERS:
        put(root / directory if directory.endswith(".json") else root / directory / "test.bin")
    for binary in selection.WIN_REQUIRED:
        put(root / binary, pe())
    put(root / selection.WIN_REDIST / "GameInputRedist.msi")
    for name in win.CRT:
        put(folder / "crt" / name, pe())
    put(folder / "crt/msvcp140_extra.dll", pe())
    put(root / win.BINARIES / "UnrealEditor.exe", pe())
    for name in selection.TEMPLATES:
        put(root / "Templates" / name / (name + ".uproject"), {})
        put(root / "Templates" / name / "Config/TemplateDefs.ini")
    dotnet = root / selection.DOTNET / "10.0.100/win-x64"
    for name in ("dotnet.exe", "LICENSE.txt", "ThirdPartyNotices.txt", "host/fxr.dll", "shared/coreclr.dll", "sdk/excluded.dll"):
        put(dotnet / name, pe())
    for name in ("Platforms/Windows", "Platforms/Microsoft", "Platforms/SteamDeck", "BuildGraph", "Turnkey", "Scripts", "Platforms/Mac"):
        put(root / selection.AUTOMATION / "AutomationScripts" / name / "automation.dll")
    for name in ("Win", "Microsoft", "SteamDeck", "BuildGraph", "Mac"):
        put(root / selection.SCRIPT_RECORDS / f"{name}.Automation.json", {})
    for name in mac.CORE_DATA:
        put(root / mac.DATA_FOLDER / name, b"asset")
    for name in (*mac.CREATOR_PLUGINS, "WinPlugin", "MacPlugin", "AllToolsets", "ToolsetRegistry", "PythonScriptPlugin"):
        descriptor: Dict[str, Any] = {"Modules": [{"Name": name, "Type": "Runtime"}]}
        if name == "MetaHumanCharacter":
            descriptor["Plugins"] = [{"Name": dependency} for dependency in ("RigLogic", "MetaHumanSDK")]
        if name in ("WinPlugin", "MacPlugin"):
            descriptor.update(EnabledByDefault=True, SupportedTargetPlatforms=["Mac" if name == "MacPlugin" else "Win64"])
        put(root / "Engine/Plugins/MetaHuman" / name / f"{name}.uplugin", descriptor)
    put(root / "Engine/Plugins/MetaHuman/WinPlugin/Source/WinPlugin/Shader.cpp", b"IMPLEMENT_GLOBAL_SHADER(Example)")
    for name in win.CREATOR_LIBRARIES:
        put(root / name, pe())
    put(root / win.BINARIES / "metalirconverter.dll", converter("3.0.6"))
    for name in selection.PROGRAMS:
        products = []
        if name == "UnrealEditor":
            products = [{"Path": item.replace("Engine/", "$(EngineDir)/", 1).replace("/", "\\"), "Type": "DynamicLibrary"}
                        for item in (*win.CREATOR_LIBRARIES, f"{win.BINARIES}/UnrealEditor.exe")]
            products.append({"Path": win.EDITOR, "Type": "Executable"})
        elif name == "ShaderCompileWorker":
            products = [{"Path": "$(EngineDir)/Binaries/Win64/metalirconverter.dll", "Type": "DynamicLibrary"}]
        put(root / win.BINARIES / f"{name}.target", {"BuildProducts": products, "RuntimeDependencies": []})


def compile_fixtures(folder: Path) -> None:
    """Add compiler products for the editor plugin and both game configurations."""
    put(folder / "plugin/WasdEngine.uplugin", {})
    for name in ("WasdEngine", "WasdEngineStart", "WasdMetaHumanSignIn"):
        put(folder / "plugin/Binaries/Win64" / f"UnrealEditor-{name}.dll", pe())
    put(folder / "game/WasdGame.uproject", {"Plugins": [{"Name": "MetaHumanCharacter", "Enabled": True}]})
    binaries = folder / "game/Binaries/Win64"
    put(binaries / "Support.dll", pe())
    for configuration, suffix in win.SUFFIXES.items():
        stem = "WasdGame" + suffix
        put(binaries / f"{stem}.exe", pe())
        put(binaries / f"{stem}.target", {
            "TargetName": "WasdGame", "Configuration": configuration, "Platform": "Win64", "Project": "../../WasdGame.uproject",
            "BuildPlugins": [*mac.CREATOR_PLUGINS, "WinPlugin"], "BuildProducts": [
                {"Path": f"$(ProjectDir)/Binaries/Win64/{stem}.exe", "Type": "Executable"},
                {"Path": f"$(ProjectDir)/Binaries/Win64/{stem}.pdb", "Type": "SymbolFile"},
            ],
            "RuntimeDependencies": [
                {"Path": "$(ProjectDir)\\WasdGame.uproject", "Type": "UFS"},
                {"Path": "$(ProjectDir)/Binaries/Win64/Support.dll", "Type": "NonUFS"},
            ],
        })


def stage(folder: Path) -> None:
    """Copy the selected files and rebase the game targets using the real stage command."""
    with contextlib.redirect_stderr(io.StringIO()):
        runtime.command_stage(runtime.build_parser().parse_args([
            "stage", "--target", win.KEY, "--crt", str(folder / "crt"), "--engine", str(folder / "UE_5.9"),
            "--plugin", str(folder / "plugin/WasdEngine.uplugin"), "--game", str(folder / "game"),
            "--stage", str(folder / "stage"), "--version", mac.VERSION,
        ]))


def make_release(directory: str) -> str:
    """Create a real gzip release in a scratch directory and return the manifest's path."""
    folder = Path(directory)
    make_engine(folder)
    compile_fixtures(folder)
    stage(folder)
    with contextlib.redirect_stderr(io.StringIO()), mock.patch.object(runtime, "write_parts", mac.write_in_turn):
        runtime.command_package(runtime.build_parser().parse_args([
            "package", "--stage", str(folder / "stage"), "--plugin", str(folder / "plugin"), "--source", mac.SOURCE,
            "--out", str(folder / "release"), "--repository", mac.REPOSITORY, "--part-bytes", "4096",
        ]))
    return str(folder / "release" / runtime.manifest_name(mac.SOURCE))


class WindowsRuntimeTest(unittest.TestCase):
    def setUp(self) -> None:
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.folder = self.root / "win"
        self.manifest = Path(make_release(str(self.folder)))
        self.stage = self.folder / "stage"
        self.install = self.root / "installed"

    def command(self, *args: str) -> None:
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            parsed = runtime.build_parser().parse_args(args)
            parsed.run(parsed)

    def test_windows_engine_ships_creator_and_no_desktop_editor_or_compiler(self) -> None:
        record = runtime.read_json(str(self.stage / "runtime.json"))
        self.assertEqual((record["platform"], record["arch"]), ("win32", "x64"))
        self.assertEqual(record["shaderPlugins"], ["WinPlugin"])
        self.assertNotIn("MacPlugin", record["plugins"])
        for plugin in mac.CREATOR_PLUGINS:
            self.assertIn(plugin, record["runtimePlugins"])
            self.assertIn(plugin, record["gamePlugins"])
        for file in ("NOTICE.txt", "LICENSE.md", *win.CREATOR_LIBRARIES, *selection.WIN_REQUIRED,
                     f"{win.BINARIES}/msvcp140.dll", f"{win.BINARIES}/Support.dll", f"{selection.WIN_REDIST}/GameInputRedist.msi",
                     f"{selection.SCRIPT_RECORDS}/Win.Automation.json",
                     f"{selection.AUTOMATION}/AutomationScripts/Platforms/Windows/automation.dll",
                     f"{selection.DOTNET}/10.0.100/win-x64/host/fxr.dll", f"{selection.DOTNET}/10.0.100/win-x64/vcruntime140.dll"):
            self.assertTrue((self.stage / file).is_file(), file)
        for file in ("XcodeStandIn", "GameApp", "Engine/WasdGame.uproject", f"{win.BINARIES}/msvcp140_extra.dll",
                     f"{win.BINARIES}/UnrealEditor.exe", f"{selection.SCRIPT_RECORDS}/Mac.Automation.json",
                     f"{selection.DOTNET}/10.0.100/win-x64/sdk", f"{selection.AUTOMATION}/AutomationScripts/Platforms/Mac"):
            self.assertFalse((self.stage / file).exists(), file)
        for name in ("UnrealGame", "UnrealGame-Win64-Shipping"):
            receipt = runtime.read_json(str(self.stage / win.BINARIES / (name + ".target")))
            self.assertEqual(receipt["Launch"], f"$(EngineDir)/Binaries/Win64/{name}.exe")
            self.assertEqual(receipt["BuildProducts"], [{"Path": receipt["Launch"], "Type": "Executable"}])
            self.assertNotIn("Project", receipt)
            self.assertEqual(receipt["RuntimeDependencies"], [{"Path": "$(EngineDir)/Binaries/Win64/Support.dll", "Type": "NonUFS"}])
            self.assertEqual((self.stage / win.BINARIES / (name + ".exe")).read_bytes(), pe())

    def test_gzip_archives_round_trip_and_are_reused_for_plugin_updates(self) -> None:
        self.command("verify", "--manifest", str(self.manifest))
        artifact = runtime.read_json(str(self.manifest))["artifacts"][win.KEY]
        self.assertGreater(len(artifact["parts"]), 1)
        for item in (*artifact["parts"], artifact["plugin"]):
            name = item["url"].rsplit("/", 1)[1]
            self.assertTrue(name.endswith(".tar.gz"))
            self.assertEqual((self.manifest.parent / name).read_bytes()[:2], b"\x1f\x8b")
        self.command("install", "--manifest", str(self.manifest), "--target", win.KEY, "--root", str(self.install))
        installed = self.install / win.KEY
        win.check_stage(str(installed))
        win.check_plugin(str(installed / ("WasdEngine-" + mac.SOURCE)))
        update = mac.package(str(self.stage), str(self.folder / "plugin"), str(self.manifest.parent), mac.OTHER_SOURCE, str(self.manifest))
        self.assertEqual(update["artifacts"][win.KEY]["parts"], artifact["parts"])

    def test_names_a_folder_for_paths_past_the_length_that_windows_opens(self) -> None:
        self.assertEqual(win.long_path("/builds/runtime"), "\\\\?\\" + os.path.abspath("/builds/runtime") if os.name == "nt" else "/builds/runtime")
        with mock.patch.object(win.os, "name", "nt"):
            self.assertEqual(win.long_path("C:\\src\\engine/runtime"), "\\\\?\\C:\\src\\engine\\runtime")
            self.assertEqual(win.long_path("\\\\pc\\share\\runtime"), "\\\\?\\UNC\\pc\\share\\runtime")
            self.assertEqual(win.long_path("\\\\?\\C:\\src\\runtime"), "\\\\?\\C:\\src\\runtime")

    @unittest.skipIf(os.name == "nt", "a link takes the place of the prefix that Windows has")
    def test_installs_and_replaces_a_build_whose_paths_are_too_long_for_windows(self) -> None:
        """Windows finds nothing below the root here, unless the root has the form for long paths."""
        self.install.mkdir()
        prefixed = self.root / "prefixed"
        prefixed.symlink_to(self.install, target_is_directory=True)

        def limited(function: Any) -> Any:
            def call(path: Any, *args: Any, **options: Any) -> Any:
                if str(path).startswith(str(self.install) + os.sep):
                    raise FileNotFoundError(errno.ENOENT, os.strerror(errno.ENOENT), str(path))
                return function(path, *args, **options)
            return call

        with mock.patch.object(win, "long_path", return_value=str(prefixed), create=True), \
             mock.patch.object(runtime, "open", limited(open), create=True), \
             mock.patch.object(runtime, "creator_inventory", limited(runtime.creator_inventory)), \
             mock.patch.object(runtime.shutil, "rmtree", limited(runtime.shutil.rmtree)):
            for _ in range(2):
                self.command("install", "--manifest", str(self.manifest), "--target", win.KEY, "--root", str(self.install))
        self.assertEqual(os.listdir(self.install), [win.KEY])
        win.check_stage(str(self.install / win.KEY))

    def test_system_tar_unpacks_hashed_downloads_from_a_unicode_working_directory(self) -> None:
        """Match systemTar in own-build.ts, including names without extensions and relative paths."""
        tar = Path(os.environ["SystemRoot"], "System32", "tar.exe") if os.name == "nt" else Path("/usr/bin/tar")
        artifact = runtime.read_json(str(self.manifest))["artifacts"][win.KEY]
        root = self.root / "用户 profile"
        held = root / ".download"
        stage = root / ".staging"
        plugin = stage / ("WasdEngine-" + mac.SOURCE)
        held.mkdir(parents=True)
        plugin.mkdir(parents=True)
        for entry in (artifact["plugin"], *artifact["parts"]):
            destination = plugin if entry is artifact["plugin"] else stage
            archive = held / entry["sha256"]
            shutil.copyfile(self.manifest.parent / entry["url"].rsplit("/", 1)[1], archive)
            relative = Path(os.path.relpath(archive, destination)).as_posix()
            subprocess.run([str(tar), "-xf", relative], cwd=destination, check=True,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        win.check_stage(str(stage))
        win.check_plugin(str(plugin))
        self.assertEqual(runtime.creator_inventory(str(stage), win.KEY), artifact["creatorDataSha256"])

    def test_rejects_the_wrong_machine_and_missing_creator_before_packing(self) -> None:
        editor = self.stage / win.CREATOR_LIBRARIES[0]
        foreign = bytearray(editor.read_bytes())
        struct.pack_into("<H", foreign, 68, 0xAA64)
        put(editor, bytes(foreign))
        with self.assertRaisesRegex(runtime.RuntimeToolError, "x64"):
            mac.package(str(self.stage), str(self.folder / "plugin"), str(self.manifest.parent))
        editor.unlink()
        with self.assertRaisesRegex(runtime.RuntimeToolError, "MetaHuman Creator requires"):
            runtime.creator_inventory(str(self.stage), win.KEY)

    def test_rejects_missing_ship_dependency_and_absolute_archive_paths(self) -> None:
        (self.folder / "game/Binaries/Win64/Support.dll").unlink()
        (self.stage / win.BINARIES / "Support.dll").unlink()
        with self.assertRaisesRegex(runtime.RuntimeToolError, "Support.dll"):
            win.install_game(str(self.folder / "game"), str(self.folder / "UE_5.9"), str(self.stage), "Shipping")
        for path in ("C:/temp/program.exe", "a:C", "C:\\Win", "..", "a/../bad", "//host/share"):
            self.assertFalse(runtime.is_runtime_path(path))
        with self.assertRaisesRegex(runtime.RuntimeToolError, "invalid path"):
            selection.receipt_path("$(EngineDir)/../outside")

    def test_refuses_a_mislabeled_manifest_without_replacing_the_existing_build(self) -> None:
        manifest = runtime.read_json(str(self.manifest))
        manifest["artifacts"]["darwin-arm64"] = manifest["artifacts"].pop(win.KEY)
        put(self.manifest, manifest)
        previous = self.install / runtime.MAC / "earlier"
        put(previous)
        with self.assertRaisesRegex(runtime.RuntimeToolError, "differs from the target"):
            self.command("install", "--manifest", str(self.manifest), "--target", runtime.MAC, "--root", str(self.install))
        self.assertTrue(previous.exists())

    def merge(self, other: Path) -> Path:
        output = self.root / "combined"
        self.command("merge", "--manifest", str(self.manifest), "--manifest", str(other), "--out", str(output))
        return output / self.manifest.name

    def make_mac(self) -> Path:
        folder = self.root / "mac"
        mac.make_stage(str(folder / "stage"))
        mac.make_plugin(str(folder / "plugin"))
        mac.package(str(folder / "stage"), str(folder / "plugin"), str(folder / "release"))
        return folder / "release" / self.manifest.name

    def test_one_pin_for_two_platforms_and_no_recompression(self) -> None:
        other = self.make_mac()
        merged = self.merge(other)
        notes = (merged.parent / "RELEASE-NOTES.md").read_text(encoding="utf-8")
        self.assertIn("WASD Engine uses Unreal® Engine.", notes)
        self.assertIn("independently of Epic Games", notes)
        self.assertIn(runtime.EPIC_LICENSE_URL, notes)
        self.command("verify", "--manifest", str(merged))
        for target, source in ((runtime.MAC, other), (win.KEY, self.manifest)):
            self.assertEqual(runtime.read_json(str(merged))["artifacts"][target], runtime.read_json(str(source))["artifacts"][target])
            self.command("install", "--manifest", str(merged), "--target", target, "--root", str(self.install))
            self.assertTrue((self.install / target / "runtime.json").is_file())

    def test_combines_plugins_in_another_release_of_the_same_repository_than_the_builds(self) -> None:
        other = self.make_mac()
        tag = f"unreal-{mac.VERSION}-plugin.2"

        def move(path: Path, downloads: str) -> None:
            manifest = runtime.read_json(str(path))
            plugin, = (artifact["plugin"] for artifact in manifest["artifacts"].values())
            plugin["url"] = f"{downloads}/{tag}/{plugin['url'].rsplit('/', 1)[1]}"
            put(path, manifest)

        downloads = mac.BASE_URL.rsplit("/", 2)[0]
        for path in (self.manifest, other):
            move(path, downloads)
        merged = self.merge(other)
        self.command("verify", "--manifest", str(merged))
        self.assertIn("this release adds to it. It holds WASD Engine's plugin", (merged.parent / "RELEASE-NOTES.md").read_text(encoding="utf-8"))
        shutil.rmtree(merged.parent)
        move(other, "https://github.com/another/repository/releases/download")
        with self.assertRaisesRegex(runtime.RuntimeToolError, "a different release location"):
            self.merge(other)

    def test_no_combined_manifest_for_mismatched_or_incomplete_archives(self) -> None:
        other = self.make_mac()
        with self.assertRaisesRegex(runtime.RuntimeToolError, "repeats"):
            self.merge(self.manifest)
        original = runtime.read_json(str(other))
        plugin = original["artifacts"][runtime.MAC]["plugin"]
        plugin["source"] = mac.OTHER_SOURCE
        put(other, original)
        with self.assertRaisesRegex(runtime.RuntimeToolError, "same version"):
            self.merge(other)
        plugin["source"] = mac.SOURCE
        put(other, original)
        put(other.parent / plugin["url"].rsplit("/", 1)[1], b"bad")
        with self.assertRaisesRegex(runtime.RuntimeToolError, "does not match"):
            self.merge(other)
        self.assertFalse((self.root / "combined").exists())


class WindowsBuilderTest(unittest.TestCase):
    def test_shell_free_automation_is_unattended(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            make_engine(root)
            with mock.patch.object(builder.subprocess, "CREATE_NO_WINDOW", 134217728, create=True), \
                 mock.patch.object(builder.subprocess, "run", return_value=mock.Mock(returncode=0)) as execute, \
                 mock.patch.dict(os.environ, UEBP_LOGFOLDER=str(root), UE_AGENT_MODE_PARENT="1234"), \
                 contextlib.redirect_stderr(io.StringIO()):
                builder.invoke(root / "UE_5.9", root / "plugin.log", "AutomationTool", ["BuildPlugin"])
            cmd, = execute.call_args.args
            options = execute.call_args.kwargs
            self.assertTrue(cmd[0].endswith("dotnet.exe"))
            self.assertEqual(options["creationflags"], 134217728)
            self.assertEqual(options["env"]["UE_AGENT_MODE"], "1")
            self.assertNotIn("UE_AGENT_MODE_PARENT", options["env"])
            self.assertNotIn("UEBP_LOGFOLDER", options["env"])
            self.assertEqual(options["env"]["uebp_LogFolder"], str(root / "UE_5.9/Engine/Saved/AutomationTool/Logs"))
            self.assertNotIn("shell", options)

    def test_full_build_and_local_update_preserve_the_installed_engine(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            make_engine(root)
            original = root / "UE_5.9"
            output = root / "out"
            install = root / "installed"
            args = builder.parser().parse_args([
                "--out", str(output), "--engine", str(original), "--install", str(install), "--crt", str(root / "crt"),
            ])
            calls = []

            def compile_target(clone: Path, log: Path, tool: str, command: list) -> None:
                self.assertNotEqual(clone, original)
                self.assertTrue((clone / "Engine/Build/InstalledBuild.txt").is_file())
                put(clone / "Engine/Saved/build.txt")
                if tool == "AutomationTool":
                    self.assertIn("-HostPlatforms=Win64", command)
                    self.assertIn("-unattended", command)
                    self.assertIn("-NoTargetPlatforms", command)
                    compile_fixtures(clone.parent)
                    (clone.parent / "game/WasdGame.uproject").unlink()
                    (clone.parent / "game").rename(clone.parent / "program")
                else:
                    self.assertIn("-architecture=x64", command)
                    self.assertEqual(command[1], "Win64")
                    game = clone.parent / "game"
                    if not (game / "Binaries").exists():
                        (clone.parent / "program/Binaries").rename(game / "Binaries")
                calls.append(log.name)

            with mock.patch.object(builder, "sys", platform="win32"), mock.patch.object(builder.platform, "machine", return_value="AMD64"), \
                 mock.patch.object(builder, "invoke", side_effect=compile_target), \
                 mock.patch.object(builder.runtime, "write_parts", mac.write_in_turn), \
                 contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
                builder.build(args)
                self.assertEqual(calls, ["plugin.log", "game-Development.log", "game-Shipping.log"])
                args.plugin_only = True
                builder.build(args)
                self.assertEqual(calls[3:], ["plugin.log"])
            self.assertFalse((original / "Engine/Saved").exists())
            win.check_stage(str(install / win.KEY))
            source = runtime.plugin_source(str(builder.PLUGIN))
            win.check_plugin(str(install / win.KEY / ("WasdEngine-" + source)))


if __name__ == "__main__":
    unittest.main()
