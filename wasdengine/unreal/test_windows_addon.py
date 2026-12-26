"""Tests of the add-on with which a Mac packages games for Windows: which files it takes, how it is described, packed, and
installed with the Mac build, and what it refuses. The builds of both systems are miniatures.

Run with: python3 -B -m unittest discover --start-directory wasdengine/unreal --pattern 'test_*.py'
"""

from __future__ import annotations

import contextlib
import io
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List
from unittest import mock

import shaders
import test_build
import test_runtime as mac
import test_windows as win

runtime = mac.runtime
addon = runtime.windows_addon
selection = runtime.selection

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "targets/windows"
SETTINGS = ["Engine/Config/Mac/MacEngine.ini", "Engine/Config/Windows/WindowsEngine.ini"]
SCRIPTS = f"{selection.AUTOMATION}/AutomationScripts"
SHADERS = "Engine/Plugins/MetaHuman/WinPlugin/Shaders/Win.usf"
LIBRARY = "libUnrealEditor-WasdWindowsShaders.dylib"

# The release for both systems and Epic's engine, which each test copies instead of making them again.
FIXTURE = tempfile.TemporaryDirectory()


def utf16(*names: str) -> bytes:
    """A program's bytes that name shader files, as the engine keeps them."""
    return b"code" + b"".join(b"\0\0" + name.encode("utf-16-le") for name in names) + b"\0\0"


def command(*args: str) -> str:
    """Run a command of runtime.py, and give what it prints on stdout."""
    with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()) as printed, \
            mock.patch.object(runtime, "write_parts", mac.write_in_turn):
        parsed = runtime.build_parser().parse_args(args)
        parsed.run(parsed)
    return printed.getvalue().strip()


def setUpModule() -> None:
    """Make both releases, merge them, and install both builds."""
    root = Path(FIXTURE.name)
    windows_manifest = win.make_release(str(root / "win"))
    mac.make_stage(str(root / "mac/stage"))
    mac.make_plugin(str(root / "mac/plugin"))
    mac.package(str(root / "mac/stage"), str(root / "mac/plugin"), str(root / "mac/release"))
    name = runtime.manifest_name(mac.SOURCE)
    command("merge", "--manifest", str(root / "mac/release" / name), "--manifest", windows_manifest, "--out", str(root / "release"))
    for target in runtime.TARGETS:
        command("install", "--manifest", str(root / "release" / name), "--target", target, "--root", str(root / "builds"))
    engine = root / "win/UE_5.9"
    for library in ("osx-arm64/native/liboo2core.dylib", "win-x64/native/oo2core.dll"):
        win.put(engine / SCRIPTS / "Platforms/Windows/net10.0/runtimes" / library)
    windows = root / "builds" / win.win.KEY
    win.put(windows / addon.PROGRAM, win.pe() + utf16("/Engine/Private/Bloom.usf", "/Plugin/Win/Win.usf"))
    win.put(windows / SHADERS)
    win.put(root / "builds" / runtime.MAC / "Engine/Binaries/Mac/libUnrealEditor-Renderer.dylib", utf16("/Engine/Private/Bloom.usf"))
    # The Mac build holds a file that the Windows game's receipt names too.
    win.put(root / "builds" / runtime.MAC / win.win.BINARIES / "Support.dll", b"already there")
    win.put(root / "plugin/WasdWindowsTarget.uplugin", {})
    win.put(root / "plugin/Source/WasdWindowsShaders/Shaders.cpp")
    win.put(root / "plugin/Binaries/Mac" / LIBRARY, utf16("/Plugin/Win/Win.usf"))


def tearDownModule() -> None:
    """Delete the miniatures."""
    FIXTURE.cleanup()


class AddonTest(unittest.TestCase):
    def setUp(self) -> None:
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name, "copy")
        shutil.copytree(FIXTURE.name, self.root)
        self.mac, self.windows = (self.root / "builds" / target for target in runtime.TARGETS)
        self.release = self.root / "release"
        self.manifest = self.release / runtime.manifest_name(mac.SOURCE)
        self.stage = self.root / "addon"

    def make(self) -> Dict[str, Any]:
        """Stage the add-on, and give its description."""
        shutil.rmtree(self.stage, ignore_errors=True)
        command("stage-windows-addon", "--engine", str(self.root / "win/UE_5.9"), "--mac", str(self.mac), "--windows", str(self.windows),
                "--source", str(SOURCE), "--plugin", str(self.root / "plugin"), "--stage", str(self.stage))
        return runtime.read_json(str(self.stage / "targets/windows.json"))

    def pack(self, manifest: Path) -> Path:
        """Pack the staged add-on, and give the new manifest's path."""
        return Path(command("package-addon", "--stage", str(self.stage), "--manifest", str(manifest), "--part-bytes", "600"))

    def test_brings_what_the_mac_build_lacks_and_describes_it(self) -> None:
        description = self.make()
        self.assertEqual(description["files"], sorted([
            *addon.BESIDE, addon.PROGRAM, addon.RECEIPT, *SETTINGS, SHADERS,
            *(f"{SCRIPTS}/{folder}/automation.dll" for folder in ("BuildGraph", "Platforms/Microsoft", "Platforms/SteamDeck", "Platforms/Windows")),
            f"{SCRIPTS}/Platforms/Windows/net10.0/runtimes/osx-arm64/native/liboo2core.dylib",
            *(f"{selection.SCRIPT_RECORDS}/{name}.Automation.json" for name in ("BuildGraph", "Microsoft", "SteamDeck", "Win")),
            "targets/windows/WasdWindowsTarget.uplugin", f"targets/windows/Binaries/Mac/{LIBRARY}",
        ]))
        self.assertEqual([path for path, _, _ in runtime.stage_entries(str(self.stage))], sorted([*description["files"], "targets/windows.json"]))
        for path in SETTINGS:
            self.assertEqual((self.stage / path).read_bytes(), (SOURCE / path.replace("Engine/", "", 1)).read_bytes())
        self.assertEqual((description["build"], description["plugin"]), ("61469031", "targets/windows/WasdWindowsTarget.uplugin"))
        self.assertIn("WinPlugin", description["gamePlugins"])
        # The Mac build has no such plugin to turn on.
        self.assertEqual(description["shaderPlugins"], [])

    def test_turns_on_the_plugins_with_shaders_that_the_mac_build_has(self) -> None:
        for build in (self.mac, self.windows):
            record = runtime.read_json(str(build / "runtime.json"))
            record.update(plugins=sorted({*record["plugins"], "Niagara"}), gamePlugins=[*record["gamePlugins"], "Niagara"],
                          shaderPlugins=[*record["shaderPlugins"], "Niagara"])
            win.put(build / "runtime.json", record)
        self.assertEqual(self.make()["shaderPlugins"], ["Niagara"])

    def test_the_id_names_the_files_and_what_the_description_says(self) -> None:
        first = self.make()["id"]
        self.assertRegex(first, "^[0-9a-f]{16}$")
        self.assertEqual(self.make()["id"], first)
        win.put(self.windows / SHADERS, b"changed")
        second = self.make()["id"]
        record = runtime.read_json(str(self.windows / "runtime.json"))
        win.put(self.windows / "runtime.json", {**record, "gamePlugins": sorted(record["gamePlugins"], reverse=True)})
        self.assertEqual(len({first, second, self.make()["id"]}), 3)

    def test_adds_archives_and_a_manifest_to_the_release_and_installs_with_the_mac_build(self) -> None:
        description = self.make()
        before = {path.name: path.read_bytes() for path in self.release.iterdir()}
        manifest = self.pack(self.manifest)
        self.assertEqual(manifest, self.release / f"manifest-{mac.SOURCE}-{description['id']}.json")
        for name, data in before.items():
            if name != "RELEASE-NOTES.md":
                self.assertEqual((self.release / name).read_bytes(), data, name)
        self.assertIn("An add-on for Macs", (self.release / "RELEASE-NOTES.md").read_text(encoding="utf-8"))
        artifact = runtime.read_json(str(manifest))["artifacts"][runtime.MAC]
        record = artifact["targets"]["windows"]
        self.assertEqual((record["id"], record["files"]), (description["id"], len(description["files"]) + 1))
        self.assertGreater(len(record["parts"]), 1)
        self.assertEqual(record["parts"][0]["url"], f"{mac.BASE_URL}unreal-{mac.VERSION}-darwin-arm64-windows-games-{description['id']}.1.tar.xz")
        for path in (self.manifest, manifest):
            command("verify", "--manifest", str(path))
        installed = Path(command("install", "--manifest", str(manifest), "--target", runtime.MAC, "--root", str(self.root / "installed")))
        self.assertEqual(runtime.read_json(str(installed / "targets/windows.json")), description)
        for path in description["files"]:
            self.assertEqual((installed / path).read_bytes(), (self.stage / path).read_bytes(), path)

    def test_a_plugin_update_lists_the_same_add_on(self) -> None:
        self.make()
        manifest = self.pack(self.manifest)
        update = mac.package(str(self.root / "mac/stage"), str(self.root / "mac/plugin"), str(self.release), mac.OTHER_SOURCE, str(manifest))
        targets = runtime.read_json(str(manifest))["artifacts"][runtime.MAC]["targets"]
        self.assertEqual(update["artifacts"][runtime.MAC]["targets"], targets)

    def test_makes_a_new_add_on_from_a_build_that_has_one(self) -> None:
        self.make()
        manifest = self.pack(self.manifest)
        # The builder unpacks the builds that the manifest lists, the Mac's with its add-on.
        builds = self.root / "again"
        self.mac = Path(command("install", "--manifest", str(manifest), "--target", runtime.MAC, "--root", str(builds)))
        win.put(self.windows / SHADERS, b"changed")
        win.put(self.windows / addon.PROGRAM, win.pe() + utf16("/Plugin/Win/Win.usf"))
        description = self.make()
        self.assertIn(addon.PROGRAM, description["files"])
        self.assertLess(set(SETTINGS), set(description["files"]))
        again = self.pack(manifest)
        self.assertEqual(runtime.read_json(str(again))["artifacts"][runtime.MAC]["targets"]["windows"]["id"], description["id"])

    def test_refuses_a_game_with_shaders_that_only_windows_declares(self) -> None:
        win.put(self.root / "plugin/Binaries/Mac" / LIBRARY, b"library")
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"only Windows declares the shaders of /Plugin/Win/Win\.usf"):
            self.make()
        self.assertFalse(self.stage.exists())

    def test_refuses_a_mac_build_with_settings_of_its_own(self) -> None:
        win.put(self.mac / SETTINGS[1])
        with self.assertRaisesRegex(runtime.RuntimeToolError, "holds Engine/Config/Windows/WindowsEngine.ini already"):
            self.make()

    def test_refuses_builds_and_an_engine_of_different_versions(self) -> None:
        record = runtime.read_json(str(self.windows / "runtime.json"))
        win.put(self.windows / "runtime.json", {**record, "version": "5.9.0-wasd.3"})
        with self.assertRaisesRegex(runtime.RuntimeToolError, "different versions"):
            self.make()
        win.put(self.windows / "runtime.json", record)
        win.put(self.root / "win/UE_5.9/Engine/Build/Build.version", {"MajorVersion": 5, "MinorVersion": 9, "PatchVersion": 1, "Changelist": 7})
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"is not Unreal Engine 5\.9\.0"):
            self.make()

    def test_refuses_a_manifest_of_another_build_and_a_description_without_the_plugin(self) -> None:
        description = self.make()
        path = str(self.stage / "targets/windows.json")
        win.put(Path(path), {**description, "build": "61469032"})
        with self.assertRaisesRegex(runtime.RuntimeToolError, "lists no build for darwin-arm64"):
            self.pack(self.manifest)
        for wrong in ({"files": []}, {"id": "short"}, {"plugin": "other.uplugin"}, {"files": [*description["files"], "../outside"]}):
            with self.subTest(wrong=wrong), self.assertRaises(runtime.RuntimeToolError):
                runtime.parse_description({**description, **wrong}, "windows", path)

    def test_refuses_archives_that_hold_another_add_on_than_the_manifest_lists(self) -> None:
        self.make()
        manifest = self.pack(self.manifest)
        listed = runtime.read_json(str(manifest))
        listed["artifacts"][runtime.MAC]["targets"]["windows"]["id"] = "0" * 16
        win.put(manifest, listed)
        with self.assertRaisesRegex(runtime.RuntimeToolError, "add-on for windows differs"):
            command("install", "--manifest", str(manifest), "--target", runtime.MAC, "--root", str(self.root / "installed"))
        self.assertEqual(os.listdir(self.root / "installed"), [])

    @unittest.skipIf(os.name == "nt", "build.sh runs on macOS only, and its stand-ins are POSIX shell scripts")
    def test_build_sh_makes_packs_and_installs_it(self) -> None:
        tools = self.root / "tools"
        for name, text in test_build.STAND_INS.items():
            test_build.write(str(tools / name), text)
        engine = self.root / "win/UE_5.9"
        test_build.write(str(engine / "Engine/Build/BatchFiles/RunUAT.sh"), "\n".join((
            "#!/bin/sh", 'for arg; do case "$arg" in -Package=*) package=${arg#-Package=} ;; -Plugin=*) plugin=${arg#-Plugin=} ;; esac; done',
            'mkdir -p "$package/Binaries/Mac" "$package/Intermediate"', 'cp "$plugin" "$package/"',
            f'echo library >"$package/Binaries/Mac/{LIBRARY}"', 'echo object >"$package/Intermediate/object.o"', "",
        )))
        env = dict(os.environ, PATH=os.pathsep.join((str(tools), os.path.dirname(sys.executable), os.environ.get("PATH", ""))))
        result = subprocess.run([
            "bash", str(HERE / "build.sh"), "--out", str(self.root / "out"), "--engine", str(engine),
            "--windows-addon", str(self.manifest), "--install", str(self.root / "runtime"),
        ], env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = self.root / "runtime" / runtime.MAC
        description = runtime.read_json(str(installed / "targets/windows.json"))
        self.assertIn(f"targets/windows/Binaries/Mac/{LIBRARY}", description["files"])
        self.assertNotIn("targets/windows/Intermediate/object.o", description["files"])
        self.assertIn(f"made {self.release}/manifest-{mac.SOURCE}-{description['id']}.json", result.stderr)


class ShaderFilesTest(unittest.TestCase):
    def names(self, data: bytes) -> List[str]:
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "program")
            mac.write(path, data)
            return sorted(shaders.shader_files(path))

    def test_reads_the_names_between_other_data(self) -> None:
        self.assertEqual(self.names(utf16("/Engine/A.usf", "/Plugin/B C.usf")), ["/Engine/A.usf", "/Plugin/B C.usf"])
        self.assertEqual(self.names("/A.usf".encode("utf-16-le")), ["/A.usf"])
        self.assertEqual(self.names(b"e\0" + "/Engine/A.usf".encode("utf-16-le")), ["/Engine/A.usf"])
        self.assertEqual(self.names("%s.usf".encode("utf-16-le") + b"/Engine/A.usf"), [])


if __name__ == "__main__":
    unittest.main()
