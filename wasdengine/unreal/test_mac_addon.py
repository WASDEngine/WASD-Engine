"""Tests of the add-on with which a Windows PC packages games for Macs: which files it takes, how it is described, packed,
and installed with the Windows build, what it refuses, and what its stand-in for Apple's Metal Developer Tools answers. The
builds of both systems are miniatures.

Run with: python3 -B -m unittest discover --start-directory wasdengine/unreal --pattern 'test_*.py'
"""

from __future__ import annotations

import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, Tuple

import test_build
import test_runtime as mac
import test_windows as win
from test_windows_addon import command, utf16

runtime = mac.runtime
addon = runtime.mac_addon
selection = runtime.selection

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "targets/macos"
SETTINGS = "Engine/Config/Windows/WindowsEngine.ini"
SCRIPTS = f"{selection.AUTOMATION}/AutomationScripts"
LIBRARY = "Engine/Binaries/Mac/libtbb.dylib"
# What both builds hold, with line ends of their own.
SHARED = "Engine/Config/BaseEngine.ini"

# The release for both systems and Epic's engine, which each test copies instead of making them again.
FIXTURE = tempfile.TemporaryDirectory()


def setUpModule() -> None:
    """Make both releases, merge them, and install both builds."""
    root = Path(FIXTURE.name)
    windows_manifest = win.make_release(str(root / "win"))
    stage = root / "mac/stage"
    mac.make_stage(str(stage))
    win.put(stage / addon.PROGRAM, b"program")
    win.put(stage / LIBRARY, b"library")
    win.put(stage / addon.RECEIPT, {
        "BuildProducts": [
            {"Path": "$(EngineDir)/Binaries/Mac/UnrealGame-Mac-Shipping", "Type": "Executable"},
            {"Path": "$(EngineDir)/Binaries/Mac/UnrealGame-Mac-Shipping.dSYM", "Type": "SymbolFile"},
        ],
        "RuntimeDependencies": [{"Path": "$(EngineDir)/Binaries/Mac/libtbb.dylib", "Type": "NonUFS"}, {"Path": "$(EngineDir)/Config/BaseEngine.ini", "Type": "UFS"}],
    })
    mac.make_plugin(str(root / "mac/plugin"))
    mac.package(str(stage), str(root / "mac/plugin"), str(root / "mac/release"))
    name = runtime.manifest_name(mac.SOURCE)
    command("merge", "--manifest", str(root / "mac/release" / name), "--manifest", windows_manifest, "--out", str(root / "release"))
    for target in runtime.TARGETS:
        command("install", "--manifest", str(root / "release" / name), "--target", target, "--root", str(root / "builds"))
    engine = root / "win/UE_5.9"
    win.put(engine / SCRIPTS / "Platforms/Apple/automation.dll")
    win.put(engine / selection.SCRIPT_RECORDS / "Apple.Automation.json", {})
    for library in ("osx-arm64/native/libclang.dylib", "win-x64/native/libclang.dll"):
        win.put(engine / SCRIPTS / "Platforms/Apple/net10.0/runtimes" / library)
    win.put(root / "builds" / runtime.MAC / addon.PROGRAM, b"program" + utf16("/Engine/Private/Bloom.usf"))
    windows = root / "builds" / win.win.KEY
    win.put(windows / SHARED, b"[Core.System]\r\n")
    win.put(windows / "Engine/Binaries/Win64/UnrealEditor-Renderer.dll", utf16("/Engine/Private/Bloom.usf"))
    win.put(engine / addon.MAC_CONVERTER, header("3.1.1"))
    win.put(root / "metal.exe", b"stand-in")


def header(version: str) -> bytes:
    """The header with the version of Apple's Metal Shader Converter for Macs."""
    return "".join(f"#define IR_VERSION_{name} {number}\n" for name, number in zip(("MAJOR", "MINOR", "PATCH"), version.split("."))).encode("utf-8")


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
        self.engine = self.root / "win/UE_5.9"
        self.release = self.root / "release"
        self.manifest = self.release / runtime.manifest_name(mac.SOURCE)
        self.stage = self.root / "addon"

    def make(self) -> Dict[str, Any]:
        """Stage the add-on, and give its description."""
        shutil.rmtree(self.stage, ignore_errors=True)
        command("stage-mac-addon", "--engine", str(self.engine), "--mac", str(self.mac), "--windows", str(self.windows),
                "--source", str(SOURCE), "--metal", str(self.root / "metal.exe"), "--stage", str(self.stage))
        return runtime.read_json(str(self.stage / "targets/macos.json"))

    def pack(self) -> Path:
        """Pack the staged add-on, and give the new manifest's path."""
        return Path(command("package-addon", "--stage", str(self.stage), "--manifest", str(self.manifest), "--target", win.win.KEY, "--part-bytes", "600"))

    def test_brings_what_the_windows_build_lacks_and_describes_it(self) -> None:
        description = self.make()
        self.assertEqual(description["files"], sorted([
            addon.PROGRAM, addon.RECEIPT, LIBRARY, SETTINGS, "GameApp/Info.plist",
            *(f"MetalStandIn/bin/{name}.exe" for name in ("metal", "metal-ar", "metal-pack", "metal-strip", "metallib")),
            *(f"{SCRIPTS}/Platforms/{system}/automation.dll" for system in ("Apple", "Mac")),
            f"{SCRIPTS}/Platforms/Apple/net10.0/runtimes/win-x64/native/libclang.dll",
            *(f"{selection.SCRIPT_RECORDS}/{system}.Automation.json" for system in ("Apple", "Mac")),
        ]))
        self.assertEqual([path for path, _, _ in runtime.stage_entries(str(self.stage))], sorted([*description["files"], "targets/macos.json"]))
        self.assertEqual((self.stage / SETTINGS).read_bytes(), (SOURCE / "Config/Windows/WindowsEngine.ini").read_bytes())
        self.assertEqual((description["build"], description["metal"]), ("61469031", "MetalStandIn"))
        self.assertEqual(description["gamePlugins"], mac.RUNTIME["gamePlugins"])
        self.assertEqual(description["shaderPlugins"], [])

    def test_the_settings_name_the_game_program_that_the_add_on_brings(self) -> None:
        self.assertIn(f'RequiredFile="{addon.RECEIPT}"', (SOURCE / "Config/Windows/WindowsEngine.ini").read_text(encoding="utf-8"))

    def test_turns_on_the_plugins_with_shaders_that_the_windows_build_has(self) -> None:
        for build, shaders in ((self.windows, []), (self.mac, ["Niagara", "OnlyOnMacs"])):
            record = runtime.read_json(str(build / "runtime.json"))
            names = {*record["plugins"], "Niagara", *shaders}
            win.put(build / "runtime.json", {**record, "plugins": sorted(names), "gamePlugins": sorted(names), "shaderPlugins": shaders})
        self.assertEqual(self.make()["shaderPlugins"], ["Niagara"])

    def test_adds_archives_and_a_manifest_to_the_release_and_installs_with_the_windows_build(self) -> None:
        description = self.make()
        manifest = self.pack()
        self.assertEqual(manifest, self.release / f"manifest-{mac.SOURCE}-{description['id']}.json")
        self.assertIn("An add-on for Windows PCs holds what packaging games for Macs takes there", (self.release / "RELEASE-NOTES.md").read_text(encoding="utf-8"))
        artifacts = runtime.read_json(str(manifest))["artifacts"]
        self.assertNotIn("targets", artifacts[runtime.MAC])
        record = artifacts[win.win.KEY]["targets"]["macos"]
        self.assertEqual((record["id"], record["files"]), (description["id"], len(description["files"]) + 1))
        self.assertEqual(record["parts"][0]["url"], f"{mac.BASE_URL}unreal-{mac.VERSION}-win32-x64-macos-games-{description['id']}.1.tar.gz")
        for path in (self.manifest, manifest):
            command("verify", "--manifest", str(path))
        installed = Path(command("install", "--manifest", str(manifest), "--target", win.win.KEY, "--root", str(self.root / "installed")))
        self.assertEqual(runtime.read_json(str(installed / "targets/macos.json")), description)
        for path in description["files"]:
            self.assertEqual((installed / path).read_bytes(), (self.stage / path).read_bytes(), path)

    def test_refuses_a_game_with_shaders_that_only_macs_declare(self) -> None:
        win.put(self.mac / addon.PROGRAM, utf16("/Engine/Private/Bloom.usf", "/Plugin/Mac/Mac.usf"))
        with self.assertRaisesRegex(runtime.RuntimeToolError, r"only Macs declare the shaders of /Plugin/Mac/Mac\.usf"):
            self.make()
        self.assertFalse(self.stage.exists())

    def test_refuses_converters_whose_shaders_no_game_has_linked(self) -> None:
        for windows, macs in (("3.1.0", "3.1.1"), ("3.0.6", "4.0.0")):
            win.put(self.windows / addon.WINDOWS_CONVERTER, win.converter(windows))
            win.put(self.engine / addon.MAC_CONVERTER, header(macs))
            with self.subTest(windows=windows), self.assertRaisesRegex(runtime.RuntimeToolError, f"version {windows} for Windows and {macs} for Macs"):
                self.make()
        self.assertFalse(self.stage.exists())

    def test_refuses_a_windows_build_with_settings_of_its_own_or_of_another_version(self) -> None:
        win.put(self.windows / SETTINGS)
        with self.assertRaisesRegex(runtime.RuntimeToolError, f"holds {SETTINGS} already"):
            self.make()
        (self.windows / SETTINGS).unlink()
        win.put(self.mac / "runtime.json", {**mac.RUNTIME, "version": "5.9.0-wasd.3"})
        with self.assertRaisesRegex(runtime.RuntimeToolError, "different versions"):
            self.make()

    def test_refuses_a_description_without_every_tool_that_unreal_looks_for(self) -> None:
        description = self.make()
        fewer = [path for path in description["files"] if not path.endswith("/metal-strip.exe")]
        for wrong in ({"files": fewer}, {"metal": "Elsewhere"}, {"metal": 1}, {"plugin": "targets/macos/x.uplugin"}):
            with self.subTest(wrong=wrong), self.assertRaises(runtime.RuntimeToolError):
                runtime.parse_description({**description, **wrong}, "macos", "macos.json")

    @unittest.skipIf(os.name == "nt", "build.sh runs on macOS only, and its stand-ins are POSIX shell scripts")
    def test_build_sh_compiles_the_stand_in_and_packs_and_installs_the_add_on(self) -> None:
        # The compiler and the linker write what their arguments name, as the real ones do.
        compiler = 'out=; for arg; do [ "$out" = next ] && out=$arg; [ "$arg" = -o ] && out=next; case "$arg" in /out:*) out=${arg#/out:} ;; esac; done'
        test_build.write(str(self.root / "sdk/upstream/bin/lld"), f'#!/bin/sh\n[ "$1 $2" = "-flavor link" ] || exit 1\n{compiler}\necho "linked $*" >"$out"\n')
        for name, text in {**test_build.STAND_INS, "clang": f'#!/bin/sh\n{compiler}\necho object >"$out"\n'}.items():
            test_build.write(str(self.root / "tools" / name), text)
        env = dict(os.environ, PATH=os.pathsep.join((str(self.root / "tools"), os.path.dirname(sys.executable), os.environ.get("PATH", ""))))
        env.pop("WASM_EMSDK_ROOT", None)
        build = ["bash", str(HERE / "build.sh"), "--out", str(self.root / "out"), "--engine", str(self.engine), "--mac-addon", str(self.manifest)]
        result = subprocess.run(build, env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 1)
        self.assertIn("--mac-addon needs the linker of Emscripten's SDK: pass --emsdk <dir>", result.stderr)
        self.assertFalse((self.root / "out").exists())
        build += ["--emsdk", str(self.root / "sdk"), "--install", str(self.root / "runtime")]
        result = subprocess.run(build, env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = self.root / "runtime" / win.win.KEY
        description = runtime.read_json(str(installed / "targets/macos.json"))
        # Windows gives a program for its desktop no console.
        self.assertIn("/subsystem:windows /entry:start", (installed / "MetalStandIn/bin/metal.exe").read_text(encoding="utf-8"))
        self.assertIn(f"made {self.release}/manifest-{mac.SOURCE}-{description['id']}.json", result.stderr)
        # Nothing here is compiled with Unreal, so the engine needs no clone.
        self.assertFalse((self.root / "out/engine").exists())


# What metal.c takes of Windows, for the C library of the computer that runs this test. A character is a byte, and a digest
# is what is at both ends of the data.
WINDOWS = """
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#define __declspec(kind)
#define __stdcall
#define start stand_in
#include METAL
#undef start
static WCHAR line[4096];
static int number_of(HANDLE file) { return (int)(long)file; }
HANDLE GetStdHandle(DWORD stream) { return (HANDLE)(stream == STDOUT ? 1L : 2L); }
int WriteFile(HANDLE file, const void *text, DWORD size, DWORD *written, void *none) { *written = size; return !none && write(number_of(file), text, size) >= 0; }
const WCHAR *GetCommandLineW(void) { return line; }
HANDLE CreateFileW(const WCHAR *path, DWORD access, DWORD shared, void *none, DWORD how, DWORD flags, HANDLE other) {
  char bytes[4096];
  size_t size = 0;
  do bytes[size] = (char)path[size]; while (path[size++]);
  return access == READ_AND_WRITE && shared == SHARED && how == EXISTING && !none && !flags && !other ? (HANDLE)(long)open(bytes, O_RDWR) : NO_FILE;
}
DWORD GetFileSize(HANDLE file, DWORD *high) { struct stat found; return !high && !fstat(number_of(file), &found) ? (DWORD)found.st_size : 0; }
HANDLE CreateFileMappingW(HANDLE file, void *none, DWORD pages, DWORD high, DWORD low, const WCHAR *name) {
  return pages == PAGES_TO_WRITE && !none && !high && !low && !name && GetFileSize(file, 0) ? file : 0;
}
void *MapViewOfFile(HANDLE pages, DWORD access, DWORD high, DWORD low, SIZE size) {
  void *view = access == VIEW_TO_WRITE && !high && !low && !size ? mmap(0, GetFileSize(pages, 0), PROT_READ | PROT_WRITE, MAP_SHARED, number_of(pages), 0) : MAP_FAILED;
  return view == MAP_FAILED ? 0 : view;
}
long BCryptHash(HANDLE kind, BYTE *key, DWORD key_size, BYTE *data, DWORD size, BYTE *digest, DWORD digest_size) {
  if (kind != SHA256 || key || key_size || digest_size != 32 || size < 16) return 1;
  memcpy(digest, data, 16);
  memcpy(digest + 16, data + size - 16, 16);
  return 0;
}
void ExitProcess(unsigned code) { exit((int)code); }
int main(int count, char **words) {
  WCHAR *end = line;
  for (int i = 1; i < count; i++) { for (char *at = words[i]; *at; at++) *end++ = (BYTE)*at; if (i + 1 < count) *end++ = ' '; }
  stand_in();
}
"""


def shader_library(modules: Tuple[bytes, ...], digests: Tuple[bytes, ...]) -> bytes:
    """Make a library of Apple's form, with a function for each module."""
    functions, start = struct.pack("<I", len(modules)), 0
    for module, digest in zip(modules, digests):
        tags = ((b"NAME", b"Main\0"), (b"HASH", digest), (b"OFFT", struct.pack("<3Q", 0, 0, start)), (b"MDSZ", struct.pack("<Q", len(module))))
        entry = b"".join(tag + struct.pack("<H", len(value)) + value for tag, value in tags) + b"ENDT"
        functions += struct.pack("<I", len(entry) + 4) + entry
        start += len(module)
    code = 88 + len(functions)
    return b"MTLB" + bytes(12) + struct.pack("<9Q", code + start, 88, len(functions), code, 0, code, 0, code, start) + functions + b"".join(modules)


@unittest.skipIf(os.name == "nt" or shutil.which("cc") is None, "a C compiler of a Mac or Linux compiles the stand-in for the test")
class MetalStandInTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.folder = Path(folder.name)
        source = HERE / "metal-stand-in/metal.c"
        subprocess.run(["cc", f'-DMETAL="{source}"', "-x", "c", "-", "-o", str(cls.folder / "metal")], input=WINDOWS, text=True, check=True, capture_output=True)

    def ask(self, name: str, *words: str) -> "subprocess.CompletedProcess[str]":
        """Start the stand-in by one of its names, with the line that Unreal starts it with."""
        return subprocess.run([str(self.folder / "metal"), f'"C:\\e\\MetalStandIn/bin/{name}.exe"', *words], capture_output=True, text=True, timeout=30)

    def strip(self, library: Path) -> "subprocess.CompletedProcess[str]":
        """Have metal-strip write over a library, as Unreal does with each shader's."""
        return self.ask("metal-strip", "-S ", f'-o="{library}"', f'"{library}"')

    def test_answers_as_apples_tools_do_and_makes_no_library(self) -> None:
        version = self.ask("metal", "-v", "--target=air64-apple-darwin18.7.0")
        self.assertEqual((version.returncode, version.stderr), (0, ""))
        # Unreal reads the version from a line of this form.
        self.assertRegex(version.stdout, r"\AApple metal version [0-9]+\.[0-9]+ \(metalfe-[0-9.]+\)\r?\nTarget: air64-apple-darwin[0-9.]+\r?\n")
        library = self.ask("metallib", "-o", "a.metallib", "a.air")
        self.assertEqual((library.returncode, library.stdout), (72, ""))
        self.assertIn("Apple's Metal Developer Tools are not installed: ", library.stderr)

    def test_metal_strip_lets_a_game_link_shaders_of_another_converter(self) -> None:
        flags = b" irc.version_major irc.version_minor irc.version_patch "
        modules = (b"a vertex shader" + flags + b"irc.version_min", b"a shader without flags", b"a pixel shader " + flags)
        renamed = tuple(module.replace(b"irc.version_minor", b"win.version_minor").replace(b"irc.version_patch", b"win.version_patch") for module in modules)
        library = self.folder / "J\u00fcrgen's shaders" / "MSCLibrary-1.metallib"
        library.parent.mkdir()
        library.write_bytes(shader_library(modules, (bytes(32),) * 3))
        result = self.strip(library)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))
        self.assertEqual(library.read_bytes(), shader_library(renamed, tuple(module[:16] + module[-16:] for module in renamed)))

    def test_metal_strip_fails_for_what_is_no_library(self) -> None:
        whole = shader_library((b"a vertex shader irc.version_minor",), (bytes(32),))
        library = self.folder / "wrong.metallib"
        for wrong in (b"", b"MTLB", b"not a library" * 9, whole[:100], whole[:-1], whole.replace(b"HASH", b"HUSH")):
            library.write_bytes(wrong)
            with self.subTest(wrong=wrong):
                result = self.strip(library)
                self.assertEqual((result.returncode, result.stdout), (1, ""))
                self.assertIn("The library of a shader cannot be changed: ", result.stderr)
                self.assertEqual(library.read_bytes(), wrong)
        library.unlink()
        self.assertEqual(self.strip(library).returncode, 1)
        self.assertEqual(self.ask("metal-strip").returncode, 1)


if __name__ == "__main__":
    unittest.main()
