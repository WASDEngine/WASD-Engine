"""Tests of build.sh's clone of the installed engine: a later build uses a finished clone again while the engine stays the
same version, and clones anew after a build that was stopped while it cloned and after an update of the engine. Each
build stops when it compiles the plugin, since the stand-in engine's RunUAT.sh fails. Then of --plugin-only, which puts
the plugin that a stand-in RunUAT.sh compiles into an installed build whole or not at all.

Run with: python3 -B -m unittest discover --start-directory wasdengine/unreal --pattern 'test_*.py'
"""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
import unittest
from typing import List

BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "build.sh")

# The programs that build.sh asks about the computer, as a Mac with Apple silicon and Xcode answers, and a cp without the
# option for sharing blocks, which only macOS has.
STAND_INS = {
    "uname": "#!/bin/sh\n[ \"$1\" = -s ] && echo Darwin || echo arm64\n",
    "xcode-select": "#!/bin/sh\necho /Applications/Xcode.app/Contents/Developer\n",
    "cp": "#!/bin/sh\n[ \"$1\" = -cR ] && shift && set -- -R \"$@\"\nexec /bin/cp \"$@\"\n",
}

# A RunUAT.sh that compiles the plugin into the folder that -Package= names, as BuildPlugin lays it out.
COMPILES_PLUGIN = """#!/bin/sh
for arg; do case "$arg" in -Package=*) package=${arg#-Package=} ;; esac; done
mkdir -p "$package/Binaries/Mac" "$package/Intermediate"
echo '{}' >"$package/WasdEngine.uplugin"
echo library >"$package/Binaries/Mac/libUnrealEditor-WasdEngine.dylib"
echo object >"$package/Intermediate/object.o"
"""

# A cp that fails while it copies the compiled plugin, after WasdEngine.uplugin and before the binaries.
FAILS_IN_PLUGIN = '#!/bin/sh\ncase "$2" in */plugin) mkdir -p "$3" && /bin/cp "$2/WasdEngine.uplugin" "$3/"; exit 1 ;; esac\n' + STAND_INS["cp"].split("\n", 1)[1]


def write(path: str, text: str) -> None:
    """Write a program or another text file, and its folders."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as stream:
        stream.write(text)
    os.chmod(path, 0o755)


def files_below(folder: str) -> List[str]:
    """Every file below a folder, relative to it."""
    return sorted(os.path.relpath(os.path.join(parent, name), folder) for parent, _, names in os.walk(folder) for name in names)


@unittest.skipIf(os.name == "nt", "build.sh runs on macOS only, and its stand-ins are POSIX shell scripts")
class EngineCloneTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.bin = os.path.join(directory.name, "bin")
        self.engine = os.path.join(directory.name, "UE_5.9")
        self.out = os.path.join(directory.name, "out")
        self.clone = os.path.join(self.out, "engine")
        for name, text in STAND_INS.items():
            write(os.path.join(self.bin, name), text)
        write(os.path.join(self.engine, "Engine", "Build", "InstalledBuild.txt"), "")
        write(os.path.join(self.engine, "Engine", "Build", "Build.version"), '{"PatchVersion": 0}')
        write(os.path.join(self.engine, "Engine", "Build", "BatchFiles", "RunUAT.sh"), "#!/bin/sh\nexit 1\n")
        creator = os.path.join(self.engine, "Engine", "Plugins", "MetaHuman", "MetaHumanCharacter")
        write(os.path.join(creator, "MetaHumanCharacter.uplugin"), "{}")
        write(os.path.join(creator, "Binaries", "Mac", "libUnrealEditor-MetaHumanCharacterEditor.dylib"), "editor")
        write(os.path.join(self.engine, "Engine", "Binaries", "ThirdParty", "EOSSDK", "Mac", "libEOSSDK-Mac-Shipping.dylib"), "sdk")
        self.data = os.path.join(creator, "Content", "Optional")
        for item in ("BodyTextures/skin.uasset", "TextureSynthesis/TS/compressed.ar", "Presets/Ada.uasset",
                     "Grooms/Bindings/Hair/WI_Hair_A.uasset", "Clothing/WI_DefaultGarment.uasset",
                     "Animation/Idle.uasset", "Body/FixedCompatibility/body.dna"):
            write(os.path.join(self.data, item), "asset")

    def build(self, expected: str = "compiling the plugin failed") -> str:
        """Run a build up to its first use of the clone, and give what it said."""
        env = dict(os.environ, PATH=self.bin + os.pathsep + os.environ.get("PATH", ""))
        result = subprocess.run(["bash", BUILD, "--out", self.out, "--engine", self.engine], env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(expected, result.stderr)
        return result.stderr

    def test_stops_before_cloning_if_creator_core_data_is_incomplete(self) -> None:
        os.remove(os.path.join(self.data, "TextureSynthesis", "TS", "compressed.ar"))
        self.assertIn("TextureSynthesis", self.build("Install MetaHuman Creator Core Data"))
        self.assertFalse(os.path.exists(self.clone))

    def test_uses_a_finished_clone_again(self) -> None:
        self.assertIn(f"cloning {self.engine} into", self.build())
        self.assertEqual(files_below(self.clone), files_below(self.engine))
        compiled = os.path.join(self.clone, "Engine", "Intermediate", "compiled")
        write(compiled, "")
        self.assertNotIn("cloning", self.build())
        self.assertTrue(os.path.exists(compiled))

    def test_clones_anew_after_a_build_that_was_stopped_while_it_cloned(self) -> None:
        write(os.path.join(self.out, "engine.partial", "Engine", "Build", "InstalledBuild.txt"), "")
        self.build()
        self.assertEqual(files_below(self.clone), files_below(self.engine))
        self.assertFalse(os.path.exists(f"{self.clone}.partial"))

    def test_clones_anew_after_an_update_of_the_engine(self) -> None:
        self.build()
        write(os.path.join(self.clone, "Engine", "Intermediate", "compiled"), "")
        write(os.path.join(self.engine, "Engine", "Build", "Build.version"), '{"PatchVersion": 1}')
        self.assertIn("was cloned from another version of the engine", self.build())
        self.assertEqual(files_below(self.clone), files_below(self.engine))
        with open(os.path.join(self.clone, "Engine", "Build", "Build.version"), encoding="utf-8") as stream:
            self.assertEqual(stream.read(), '{"PatchVersion": 1}')


@unittest.skipIf(os.name == "nt", "build.sh runs on macOS only, and its stand-ins are POSIX shell scripts")
class PluginOnlyTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.bin = os.path.join(directory.name, "bin")
        engine = os.path.join(directory.name, "UE_5.9")
        root = os.path.join(directory.name, "runtime")
        self.build = os.path.join(root, "darwin-arm64")
        for name, text in STAND_INS.items():
            write(os.path.join(self.bin, name), text)
        write(os.path.join(engine, "Engine", "Build", "InstalledBuild.txt"), "")
        write(os.path.join(engine, "Engine", "Build", "Build.version"), '{"PatchVersion": 0}')
        write(os.path.join(engine, "Engine", "Build", "BatchFiles", "RunUAT.sh"), COMPILES_PLUGIN)
        write(os.path.join(self.build, "runtime.json"), "{}")
        write(os.path.join(self.build, "WasdEngine-0123456789abcdef", "WasdEngine.uplugin"), "{}")
        self.command = ["bash", BUILD, "--out", os.path.join(directory.name, "out"), "--engine", engine, "--install", root, "--plugin-only"]

    def run_build(self, cp: str = STAND_INS["cp"]) -> subprocess.CompletedProcess[str]:
        """Compile the plugin and put it into the build with a cp that behaves as given."""
        write(os.path.join(self.bin, "cp"), cp)
        env = dict(os.environ, PATH=self.bin + os.pathsep + os.environ.get("PATH", ""))
        return subprocess.run(self.command, env=env, capture_output=True, text=True, timeout=60)

    def test_replaces_the_plugin_of_another_source(self) -> None:
        result = self.run_build()
        self.assertEqual(result.returncode, 0, result.stderr)
        source = re.search(r"compiling WASD Engine's plugin ([0-9a-f]{16})", result.stderr)
        assert source is not None
        plugin = f"WasdEngine-{source[1]}"
        self.assertEqual(sorted(os.listdir(self.build)), [plugin, "runtime.json"])
        self.assertEqual(files_below(os.path.join(self.build, plugin)), [os.path.join("Binaries", "Mac", "libUnrealEditor-WasdEngine.dylib"), "WasdEngine.uplugin"])

    def test_leaves_no_part_of_a_plugin_whose_copy_failed(self) -> None:
        result = self.run_build(FAILS_IN_PLUGIN)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(sorted(os.listdir(self.build)), ["WasdEngine-0123456789abcdef", "runtime.json"])
        self.assertEqual(self.run_build().returncode, 0)
        self.assertNotIn("WasdEngine-0123456789abcdef", os.listdir(self.build))


if __name__ == "__main__":
    unittest.main()
