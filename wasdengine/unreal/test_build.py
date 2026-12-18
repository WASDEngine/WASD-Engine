"""Tests of build.sh's clone of the installed engine: a later build uses a finished clone again while the engine stays the
same version, and clones anew after a build that was stopped while it cloned and after an update of the engine. Each
build stops when it compiles the plugin, since the stand-in engine's RunUAT.sh fails.

Run with: python3 -B -m unittest discover --start-directory wasdengine/unreal --pattern 'test_*.py'
"""

from __future__ import annotations

import os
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

    def build(self) -> str:
        """Run a build up to its first use of the clone, and give what it said."""
        env = dict(os.environ, PATH=self.bin + os.pathsep + os.environ.get("PATH", ""))
        result = subprocess.run(["bash", BUILD, "--out", self.out, "--engine", self.engine], env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("compiling the plugin failed", result.stderr)
        return result.stderr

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


if __name__ == "__main__":
    unittest.main()
