"""Tests of the add-ons with which a Mac and a Windows PC package games for browsers: which files they take, how they are
described, packed, and installed with the build beside the one for Windows, and what they refuse. The engine, the builds,
Emscripten's SDK, and the compiled game program are miniatures.

Run with: python3 -B -m unittest discover --start-directory wasdengine/unreal --pattern 'test_*.py'
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, Optional
from unittest import mock

import test_build
import test_runtime as mac
import test_windows as win
from test_windows_addon import command, utf16

runtime = mac.runtime
addon = runtime.web_addon
selection = runtime.selection

HERE = Path(__file__).resolve().parent
WINDOWS = win.win.KEY
PROGRAM = f"{addon.BINARIES}/UnrealGame-Wasm-Shipping"
STAND_IN = f"{addon.SDK}/{addon.SDK_ROOT}"
SCRIPT = f"{addon.SCRIPTS}/Wasm/Wasm.Automation.dll"
# What packaging reads of the component, and what it does not: compilers' files, documentation, and what belongs to a
# plugin that the Mac build lacks.
TAKEN = [
    addon.EMSCRIPTEN_VERSION, addon.SCRIPT_RECORD, SCRIPT, f"{addon.PLATFORM}/Build/Template/index.html", f"{addon.PLATFORM}/Config/WasmEngine.ini",
    f"{addon.PLATFORM}/Content/Font.uasset", f"{addon.PLATFORM}/Plugins/EnhancedInput/EnhancedInput_Wasm.uplugin",
    f"{addon.PLATFORM}/Plugins/WasmAudio/WasmAudio.uplugin", f"{addon.PLATFORM}/Shaders/Private/Wasm.ush",
]
LEFT = [
    f"{addon.PLATFORM}/Docs/Guide.md", f"{addon.PLATFORM}/Plugins/Niagara/Niagara_Wasm.uplugin", f"{addon.PLATFORM}/Plugins/WasmAudio/Source/Audio.cpp",
    f"{addon.PLATFORM}/Source/Runtime/Launch.cpp", f"{addon.SCRIPTS}/Wasm/Wasm.Automation.xml",
]
LINKED = '"/engine/Lib/libz.a"\n"/engine/Lib/libOodleData.a" "Launch.o"\n-o "WasdGame-Wasm-Shipping.js"\n'
# Compresses as the stand-in for Node.js does: "node -e <script> <file> <copy>".
NODE = '#!/bin/sh\n[ "$1" = -e ] || exit 1\n{ printf "packed "; cat "$3"; } >"$4"\n'

FIXTURE = tempfile.TemporaryDirectory()


def setUpModule() -> None:
    """Make an engine with Epic's component, the release of both builds, Emscripten's SDK, and the compiled game program."""
    root = Path(FIXTURE.name)
    # Every program and library of the Windows build names the shader that the editor's own library declares.
    program = win.pe() + utf16("/Engine/Private/Bloom.usf")
    with mock.patch.object(win, "pe", return_value=program):
        windows_manifest = win.make_release(str(root / "win"))
    engine = root / "win/UE_5.9"
    for path in (*TAKEN, *LEFT, *(file for files in addon.ENGINE_NOTICES.values() for file in files), *(file for _, file in addon.LIBRARIES.values())):
        win.put(engine / path, f"text of {path}".encode())
    win.put(engine / addon.EMSCRIPTEN_VERSION, b"6.0.10\n")
    win.put(engine / addon.SCRIPT_RECORD, {})
    for file in addon.SDK_NOTICES.values():
        win.put(root / "sdk" / file, f"text of {file}".encode())
    win.put(root / "sdk" / addon.SDK_VERSION, b'"6.0.10"\n')
    make_game(root / "game")
    mac.make_stage(str(root / "mac/stage"))
    win.put(root / "mac/stage/Engine/Binaries/Mac/libUnrealEditor-Renderer.dylib", utf16("/Engine/Private/Bloom.usf"))
    mac.make_plugin(str(root / "mac/plugin"))
    mac.package(str(root / "mac/stage"), str(root / "mac/plugin"), str(root / "mac/release"))
    name = runtime.manifest_name(mac.SOURCE)
    command("merge", "--manifest", str(root / "mac/release" / name), "--manifest", windows_manifest, "--out", str(root / "release"))
    install(root / "release" / name, root / "builds")
    install(root / "release" / name, root / "builds", WINDOWS)


def tearDownModule() -> None:
    """Delete the miniatures."""
    FIXTURE.cleanup()


def install(manifest: Path, root: Path, target: str = runtime.MAC) -> Path:
    """Install a build that a manifest lists, with its add-ons."""
    return Path(command("install", "--manifest", str(manifest), "--target", target, "--root", str(root)))


def make_game(folder: Path) -> None:
    """Write the game program for browsers as Unreal's build tool leaves it."""
    compiled = folder / "Binaries/Wasm/WasdGame-Wasm-Shipping"
    win.put(Path(f"{compiled}.js"), b"script")
    win.put(Path(f"{compiled}.js.symbols"), b"symbols")
    win.put(Path(f"{compiled}.wasm"), b"program" + utf16("/Engine/Private/Bloom.usf"))
    place = "$(ProjectDir)/Binaries/Wasm/WasdGame-Wasm-Shipping"
    win.put(Path(f"{compiled}.target"), {
        "TargetName": "WasdGame", "Configuration": "Shipping", "Platform": "Wasm", "Project": "../../WasdGame.uproject", "Launch": f"{place}.js",
        "BuildPlugins": ["WinPlugin", "WasmAudio", "EnhancedInput"],
        "BuildProducts": [{"Path": f"{place}.{ending}", "Type": "Executable"} for ending in ("js", "js.symbols", "wasm")],
        "RuntimeDependencies": [
            {"Path": path, "Type": "UFS"} for path in (
                "$(ProjectDir)/WasdGame.uproject", "$(EngineDir)/Config/BaseEngine.ini", "$(EngineDir)/Platforms/Wasm/Content/Font.uasset",
                "$(EngineDir)/Platforms/Wasm/Docs/Guide.md", "$(EngineDir)/Binaries/Win64/Support.dll",
            )
        ],
    })
    win.put(folder / "Intermediate/Build/Wasm/WasdGame/WasdGame-Wasm-Shipping.js.rsp", LINKED.encode())


class WebAddonTest(unittest.TestCase):
    def setUp(self) -> None:
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name, "copy")
        shutil.copytree(FIXTURE.name, self.root)
        self.engine = self.root / "win/UE_5.9"
        self.mac, self.windows = (self.root / "builds" / target for target in runtime.TARGETS)
        self.release = self.root / "release"
        self.manifest = self.release / runtime.manifest_name(mac.SOURCE)
        self.stage = self.root / "addon"
        self.compressed = 0
        compress = mock.patch.object(addon, "compress", self.compress)
        compress.start()
        self.addCleanup(compress.stop)

    def compress(self, node: str, file: str, packed: str) -> None:
        """Write the copy that Node.js would, in no time."""
        self.assertEqual(node, "node")
        self.compressed += 1
        Path(packed).write_bytes(b"packed " + Path(file).read_bytes())

    def make(self, build: Optional[Path] = None) -> Dict[str, Any]:
        """Stage the add-on, for the Mac build unless another is named, and give its description."""
        shutil.rmtree(self.stage, ignore_errors=True)
        command("stage-web-addon", "--engine", str(self.engine), "--build", str(build or self.mac), "--game", str(self.root / "game"), "--sdk", str(self.root / "sdk"),
                "--stage", str(self.stage))
        return runtime.read_json(str(self.stage / "targets/web.json"))

    def pack(self, manifest: Path, target: str = runtime.MAC, *options: str) -> Path:
        """Pack the staged add-on, and give the new manifest's path."""
        return Path(command("package-addon", "--stage", str(self.stage), "--manifest", str(manifest), "--target", target, "--part-bytes", "600", *options))

    def with_windows_addon(self) -> Path:
        """Pack an add-on for Windows beside the build, and give the manifest that lists it."""
        stage = self.root / "windows"
        win.put(stage / "targets/windows/WasdWindowsTarget.uplugin", {})
        win.put(stage / "Engine/Binaries/Win64/Support.dll")
        win.put(stage / "targets/windows.json", {
            "format": 1, "id": "a" * 16, "build": "61469031", "gamePlugins": [], "shaderPlugins": [], "plugin": "targets/windows/WasdWindowsTarget.uplugin",
            "files": ["Engine/Binaries/Win64/Support.dll", "targets/windows/WasdWindowsTarget.uplugin"],
        })
        return Path(command("package-addon", "--stage", str(stage), "--manifest", str(self.manifest), "--part-bytes", "600"))

    def test_brings_what_packaging_reads_and_describes_it(self) -> None:
        description = self.make()
        self.assertEqual(description["files"], sorted([
            *TAKEN, *(PROGRAM + ending for ending in (".js", ".target", ".wasm", ".wasm.br")),
            f"{STAND_IN}/em++", f"{STAND_IN}/emscripten-version.txt", addon.NOTICES,
        ]))
        self.assertEqual([path for path, _, _ in runtime.stage_entries(str(self.stage))], sorted([*description["files"], "targets/web.json"]))
        program = (self.root / "game/Binaries/Wasm/WasdGame-Wasm-Shipping.wasm").read_bytes()
        self.assertEqual((self.stage / f"{PROGRAM}.wasm").read_bytes(), program)
        self.assertEqual((self.stage / f"{PROGRAM}.wasm.br").read_bytes(), b"packed " + program)
        self.assertEqual(description["web"], {
            "sdk": "EmscriptenStandIn", "notices": "targets/web/NOTICES.txt", "program": {"sha1": hashlib.sha1(program).hexdigest(), "packed": f"{PROGRAM}.wasm.br"},
        })
        # WasmAudio is the component's own, and declares no shaders; the Mac build lacks WinPlugin, whose shaders a game would need.
        self.assertEqual((description["build"], description["gamePlugins"], description["shaderPlugins"]), ("61469031", ["EnhancedInput", "WasmAudio", "WinPlugin"], []))

    def test_a_windows_pc_gets_the_same_program_with_what_its_own_scripts_take(self) -> None:
        libraries = {name: f"{addon.SCRIPTS}/net10.0/runtimes/{name}" for name in ("osx-arm64/native/liboo2core.dylib", "win-x64/native/oo2core.dll")}
        for path in libraries.values():
            win.put(self.engine / path)
        on_mac = self.make()
        manifest = self.pack(self.manifest)
        on_windows = self.make(self.windows)
        self.assertEqual(self.compressed, 1)
        # The Windows build has the plugin WinPlugin, whose shaders the game needs.
        self.assertEqual((on_mac["shaderPlugins"], on_windows["shaderPlugins"]), ([], ["WinPlugin"]))
        self.assertEqual(on_mac["web"], on_windows["web"])
        mac_only, windows_only = set(on_mac["files"]).difference(on_windows["files"]), set(on_windows["files"]).difference(on_mac["files"])
        # Only the Mac build here has the plugin that the first descriptor extends.
        self.assertEqual(mac_only, {f"{addon.PLATFORM}/Plugins/EnhancedInput/EnhancedInput_Wasm.uplugin", f"{STAND_IN}/em++", libraries["osx-arm64/native/liboo2core.dylib"]})
        self.assertEqual(windows_only, {f"{STAND_IN}/em++.bat", libraries["win-x64/native/oo2core.dll"]})
        both = self.pack(manifest, WINDOWS)
        self.assertEqual(both.name, f"manifest-{mac.SOURCE}-{on_mac['id']}-{on_windows['id']}.json")
        artifacts = runtime.read_json(str(both))["artifacts"]
        self.assertEqual(artifacts[runtime.MAC]["targets"]["web"]["id"], on_mac["id"])
        self.assertEqual(artifacts[WINDOWS]["targets"]["web"]["parts"][0]["url"], f"{mac.BASE_URL}unreal-{mac.VERSION}-win32-x64-web-games-{on_windows['id']}.1.tar.gz")
        notes = (self.release / "RELEASE-NOTES.md").read_text(encoding="utf-8")
        for computer in ("Macs", "Windows PCs"):
            self.assertIn(f"An add-on for {computer} holds what packaging games for browsers takes there", notes)
        command("verify", "--manifest", str(both))
        installed = install(both, self.root / "installed", WINDOWS)
        for path in on_windows["files"]:
            self.assertEqual((installed / path).read_bytes(), (self.stage / path).read_bytes(), path)

    def test_an_add_on_for_a_published_build_goes_into_a_release_of_its_own(self) -> None:
        listed = self.with_windows_addon()
        tag = f"unreal-{mac.VERSION}-add-ons.1"
        self.make()
        manifest = self.pack(listed, runtime.MAC, "--release", tag)
        before, after = (runtime.read_json(str(path))["artifacts"][runtime.MAC] for path in (listed, manifest))
        releases = f"https://github.com/{mac.REPOSITORY}/releases"
        web = after["targets"].pop("web")
        self.assertEqual({part["url"].rsplit("/", 1)[0] for part in web["parts"]}, {f"{releases}/download/{tag}"})
        # The build, its plugin, and the other add-on stay where they are.
        self.assertEqual(after, before)
        notes = (self.release / "RELEASE-NOTES.md").read_text(encoding="utf-8")
        self.assertIn(f"The build is in the release [unreal-{mac.VERSION}]({releases}/tag/unreal-{mac.VERSION}), and this release adds to it. WASD Engine downloads", notes)
        self.assertIn("An add-on for Macs holds what packaging games for browsers takes there", notes)
        self.assertNotIn("what packaging games for Windows takes there", notes)
        self.assertIn("LICENSE.md in the build's archives", notes)
        command("verify", "--manifest", str(manifest))

    @unittest.skipUnless(os.name == "nt", "a batch file runs on Windows only")
    def test_the_stand_in_for_windows_compiles_nothing(self) -> None:
        self.make(self.windows)
        result = subprocess.run([str(self.stage / STAND_IN / "em++.bat"), "-o", "game.js"], capture_output=True, text=True, timeout=10)
        self.assertEqual((result.returncode, result.stdout, result.stderr.strip()), (1, "", "Emscripten's SDK is not installed: em++ -o game.js"))

    def test_turns_on_the_plugins_with_shaders_that_the_mac_build_has(self) -> None:
        record = runtime.read_json(str(self.mac / "runtime.json"))
        win.put(self.mac / "runtime.json", {**record, "plugins": sorted([*record["plugins"], "WinPlugin"])})
        self.assertEqual(self.make()["shaderPlugins"], ["WinPlugin"])

    def test_the_receipt_names_the_engines_program_and_the_files_that_every_build_with_the_add_on_holds(self) -> None:
        # The add-on for Windows brings a file that this receipt names too, and a computer may lack that add-on.
        self.mac = install(self.with_windows_addon(), self.root / "both")
        self.make()
        receipt = selection.read_unreal_json(str(self.stage / f"{PROGRAM}.target"))
        place = "$(EngineDir)/Binaries/Wasm/UnrealGame-Wasm-Shipping"
        self.assertEqual((receipt["TargetName"], receipt["Launch"]), ("UnrealGame", f"{place}.js"))
        self.assertNotIn("Project", receipt)
        self.assertEqual([entry["Path"] for entry in receipt["BuildProducts"]], [f"{place}.js", f"{place}.wasm"])
        self.assertEqual([entry["Path"] for entry in receipt["RuntimeDependencies"]], ["$(EngineDir)/Config/BaseEngine.ini", "$(EngineDir)/Platforms/Wasm/Content/Font.uasset"])

    def test_the_stand_in_answers_for_the_sdk_and_compiles_nothing(self) -> None:
        self.make()
        version = (self.stage / STAND_IN / "emscripten-version.txt").read_bytes()
        self.assertEqual(version, b'"6.0.10"\n')
        compiler = self.stage / STAND_IN / "em++"
        self.assertTrue(os.access(compiler, os.X_OK))
        if os.name != "nt":
            result = subprocess.run([str(compiler), "-o", "game.js"], capture_output=True, text=True, timeout=10)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (1, "", "Emscripten's SDK is not installed: em++ -o game.js\n"))

    def test_the_notices_name_the_software_that_the_program_holds(self) -> None:
        self.make()
        text = (self.stage / addon.NOTICES).read_text(encoding="utf-8")
        self.assertTrue(text.startswith("\n\nThis game also holds this software"))
        line = "=" * 80
        self.assertEqual([part.strip() for part in text.split(line)[1::2]], ["emdawnwebgpu", "emdawnwebgpu", *addon.SDK_NOTICES, "zlib"])
        for path in (*addon.ENGINE_NOTICES["emdawnwebgpu"], *addon.SDK_NOTICES.values(), addon.LIBRARIES["libz.a"][1]):
            self.assertIn(f"\ntext of {path}\n", text)

    def test_refuses_a_program_that_links_a_library_without_notices(self) -> None:
        rules = self.root / "game/Intermediate/Build/Wasm/WasdGame/WasdGame-Wasm-Shipping.js.rsp"
        win.put(rules, LINKED.encode() + b"/engine/Lib/libNew.a\n")
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"links libNew\.a; name whose software it is"):
            self.make()
        self.assertFalse(self.stage.exists())
        rules.unlink()
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"must hold one WasdGame-Wasm-Shipping\.js\.rsp.*it holds 0"):
            self.make()

    def test_refuses_an_engine_without_the_component_and_another_sdk(self) -> None:
        win.put(self.root / "sdk" / addon.SDK_VERSION, b'"6.0.11"\n')
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"holds Emscripten 6\.0\.11; the engine takes 6\.0\.10"):
            self.make()
        (self.engine / addon.EMSCRIPTEN_VERSION).unlink()
        with self.assertRaisesRegex(runtime.RuntimeToolError, "lacks Epic's component for browsers; add platform_Wasm"):
            self.make()

    def test_refuses_a_program_with_shaders_that_the_mac_build_does_not_declare(self) -> None:
        win.put(self.root / "game/Binaries/Wasm/WasdGame-Wasm-Shipping.wasm", utf16("/Engine/Private/Bloom.usf", "/Plugin/New/New.usf"))
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"the editor in .* does not declare the browser game's shaders of /Plugin/New/New\.usf"):
            self.make()

    def test_joins_a_release_with_the_add_on_for_windows_and_installs_with_both(self) -> None:
        with_windows = self.with_windows_addon()
        self.mac = install(with_windows, self.root / "both")
        description = self.make()
        manifest = self.pack(with_windows)
        self.assertEqual(manifest.name, f"manifest-{mac.SOURCE}-{description['id']}-{'a' * 16}.json")
        targets = runtime.read_json(str(manifest))["artifacts"][runtime.MAC]["targets"]
        self.assertEqual(targets["windows"], runtime.read_json(str(with_windows))["artifacts"][runtime.MAC]["targets"]["windows"])
        self.assertEqual((targets["web"]["id"], targets["web"]["files"]), (description["id"], len(description["files"]) + 1))
        self.assertEqual(targets["web"]["parts"][0]["url"], f"{mac.BASE_URL}unreal-{mac.VERSION}-darwin-arm64-web-games-{description['id']}.1.tar.xz")
        notes = (self.release / "RELEASE-NOTES.md").read_text(encoding="utf-8")
        for title in ("Windows", "browsers"):
            self.assertIn(f"An add-on for Macs holds what packaging games for {title} takes there", notes)
        command("verify", "--manifest", str(manifest))
        installed = install(manifest, self.root / "installed")
        self.assertEqual(sorted(os.listdir(installed / "targets")), ["web", "web.json", "windows", "windows.json"])
        for path in description["files"]:
            self.assertEqual((installed / path).read_bytes(), (self.stage / path).read_bytes(), path)
        # A newer add-on for browsers, made from a build that has the first, brings the same files and keeps the one for Windows.
        self.mac = installed
        self.assertEqual(self.make()["id"], description["id"])
        win.put(self.root / "game/Binaries/Wasm/WasdGame-Wasm-Shipping.js", b"changed")
        changed = self.make()
        self.assertNotEqual(changed["id"], description["id"])
        self.assertEqual(changed["files"], description["files"])
        again = runtime.read_json(str(self.pack(manifest)))["artifacts"][runtime.MAC]["targets"]
        self.assertEqual((again["web"]["id"], again["windows"]), (changed["id"], targets["windows"]))

    def test_refuses_a_file_that_the_add_on_for_windows_brings_too(self) -> None:
        # The app deletes an add-on's files when it installs a newer one.
        self.mac = install(self.with_windows_addon(), self.root / "both")
        path = self.mac / "targets/windows.json"
        described = runtime.read_json(str(path))
        win.put(path, {**described, "files": sorted([*described["files"], TAKEN[0]])})
        win.put(self.mac / TAKEN[0], b"6.0.10\n")
        with self.assertRaisesRegex(runtime.RuntimeToolError, f"the add-on for windows brings {TAKEN[0]} too"):
            self.make()

    def test_refuses_a_description_that_names_files_it_lacks_and_a_stage_with_two(self) -> None:
        description = self.make()
        web = description["web"]
        for wrong in (
            {"web": {**web, "sdk": "Elsewhere"}}, {"web": {**web, "notices": "NOTICES.txt"}}, {"web": {**web, "program": {**web["program"], "packed": "other.br"}}},
            {"web": {**web, "program": {**web["program"], "sha1": "short"}}}, {"web": {**web, "more": 1}}, {"plugin": addon.NOTICES},
        ):
            with self.subTest(wrong=wrong), self.assertRaises(runtime.RuntimeToolError):
                runtime.parse_description({**description, **wrong}, "web", "targets/web.json")
        with self.assertRaises(runtime.RuntimeToolError):
            runtime.parse_description(description, "windows", "targets/web.json")
        shutil.rmtree(self.stage)
        self.stage.mkdir()
        with self.assertRaisesRegex(runtime.RuntimeToolError, "must hold one staged add-on, found 0"):
            self.pack(self.manifest)

    def test_a_manifest_lists_no_add_on_for_another_system(self) -> None:
        self.make()
        manifest = runtime.read_json(str(self.pack(self.manifest)))
        artifact = manifest["artifacts"][runtime.MAC]
        artifact["targets"] = {"linux": artifact["targets"]["web"]}
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"targets\.linux: no add-on is for that system"):
            runtime.parse_manifest(manifest, "manifest")

    @unittest.skipIf(os.name == "nt", "build.sh runs on macOS only, and its stand-ins are POSIX shell scripts")
    def test_build_sh_compiles_packs_and_installs_it(self) -> None:
        tools = self.root / "tools"
        for name, text in {**test_build.STAND_INS, "node": NODE}.items():
            test_build.write(str(tools / name), text)
        # The stand-in for .NET compiles as Unreal's build tool does, into the project that its arguments name.
        test_build.write(str(self.engine / "Engine/Binaries/ThirdParty/DotNet/10.0/mac-arm64/dotnet"), "\n".join((
            "#!/bin/sh", '[ "$2 $3 $4" = "WasdGame Wasm Shipping" ] || exit 1', f'[ "$WASM_EMSDK_ROOT" = "{(self.root / "sdk").resolve()}" ] || exit 1',
            'for arg; do case "$arg" in -project=*) project=${arg#-project=} ;; esac; done', f'cp -R "{self.root}/game/" "$(dirname "$project")/"', "",
        )))
        build = ["bash", str(HERE / "build.sh"), "--out", str(self.root / "out"), "--engine", str(self.engine), "--web-addon", str(self.manifest)]
        env = dict(os.environ, PATH=os.pathsep.join((str(tools), os.path.dirname(sys.executable), os.environ.get("PATH", ""))))
        env.pop("WASM_EMSDK_ROOT", None)
        result = subprocess.run(build, env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 1)
        self.assertIn("--web-addon needs the SDK of Emscripten 6.0.10: pass --emsdk <dir>", result.stderr)
        self.assertFalse((self.root / "out").exists())
        build += ["--emsdk", str(self.root / "sdk"), "--install", str(self.root / "runtime")]
        result = subprocess.run(build, env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = self.root / "runtime" / runtime.MAC
        description = runtime.read_json(str(installed / "targets/web.json"))
        self.assertTrue((installed / f"{PROGRAM}.wasm.br").read_bytes().startswith(b"packed program"))
        # The manifest lists the Windows build too, which gets an add-on of its own.
        made = result.stderr.rsplit("made ", 1)[1].strip()
        targets = [artifact["targets"]["web"]["id"] for artifact in runtime.read_json(made)["artifacts"].values()]
        self.assertEqual(made, f"{self.release}/manifest-{mac.SOURCE}-{'-'.join(targets)}.json")
        self.assertEqual((targets[0], len(set(targets))), (description["id"], 2))
        # A clone from before the engine had its component is of no use.
        shutil.rmtree(self.root / "out/engine/Engine/Platforms")
        result = subprocess.run(build, env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("was cloned before the engine had its component for browsers", result.stderr)

    @unittest.skipIf(os.name == "nt", "build.sh runs on macOS only")
    def test_build_sh_makes_one_thing_alone_and_needs_the_component(self) -> None:
        def refusal(*options: str) -> str:
            result = subprocess.run(["bash", str(HERE / "build.sh"), "--out", str(self.root / "out"), "--engine", str(self.engine), *options],
                                    env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 1, result.stderr)
            return result.stderr

        tools = self.root / "tools"
        for name, text in test_build.STAND_INS.items():
            test_build.write(str(tools / name), text)
        env = dict(os.environ, PATH=os.pathsep.join((str(tools), os.environ.get("PATH", ""))))
        alone = "--plugin-only, --windows-addon, --mac-addon, and --web-addon each make one thing alone; pass one of them"
        for options in (("--web-addon", "m", "--windows-addon", "m"), ("--mac-addon", "m", "--windows-addon", "m"), ("--web-addon", "m", "--plugin-only", "--install", "r"), ("--windows-addon", "m", "--plugin-only", "--install", "r")):
            with self.subTest(options=options):
                self.assertIn(alone, refusal(*options))
        (self.engine / addon.EMSCRIPTEN_VERSION).unlink()
        self.assertIn("lacks Epic's component for browsers; add platform_Wasm in the Epic Games Launcher", refusal("--web-addon", "m"))
        self.assertFalse((self.root / "out").exists())


class CompressTest(unittest.TestCase):
    @unittest.skipIf(shutil.which("node") is None, "Node.js compresses the file")
    def test_writes_a_copy_that_holds_the_same_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, "program.wasm")
            data = b"the same words again and again " * 400
            file.write_bytes(data)
            packed = f"{file}.br"
            addon.compress("node", str(file), packed)
            self.assertLess(os.path.getsize(packed), len(data) // 20)
            with self.assertRaisesRegex(runtime.RuntimeToolError, r"node could not compress .*missing\.wasm: "):
                addon.compress("node", str(Path(folder, "missing.wasm")), packed)
            script = "process.stdout.write(require('node:zlib').brotliDecompressSync(require('node:fs').readFileSync(process.argv[1])))"
            self.assertEqual(subprocess.run(["node", "-e", script, packed], capture_output=True, check=True).stdout, data)


if __name__ == "__main__":
    unittest.main()
