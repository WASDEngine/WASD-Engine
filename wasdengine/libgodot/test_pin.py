"""Exercise the post-publication pin command offline, including the real archive checks."""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

import pin

OLD, NEW = "4.8-wasd.2", "4.8-wasd.3"
TAG = f"libgodot-{NEW}"
SHA = "a" * 64
URL = f"https://github.com/WASDEngine/WASD-Engine/releases/download/libgodot-{OLD}/manifest.json"


class PinTest(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "checkout"
        root = mock.patch.object(pin, "ROOT", self.root)
        root.start()
        self.addCleanup(root.stop)
        self.command = mock.patch.object(pin, "run", side_effect=self.fake_cli)
        self.calls = self.command.start()
        self.addCleanup(self.command.stop)
        self.write(pin.BUILD, f"godot_tag=4.8-stable\nversion={NEW}\n")
        self.write(pin.INDEX, f"  runtimeVersion: z.string().default('{OLD}'),\n"
                   f"  runtimeManifestUrl: z.string().default('{URL}'),\n"
                   f"  runtimeManifestSha256: z.string().default('{SHA}'),\n")
        self.write(pin.DESKTOP, f"folder: 'libgodot', version: '{OLD}', manifestSha256: '{SHA}'")
        self.write(f"{pin.PLUGIN}/tests/controller.spec.ts",
                   f"runtimeVersion: '{OLD}', runtimeManifestUrl: '{URL}', runtimeManifestSha256: '{SHA}'")
        self.write(f"{pin.PLUGIN}/tests/engine-choice.spec.ts", f"const manifest = {{ format: 1, version: '{OLD}' }}")
        for name in ("README.md", "README.zh.md"):
            self.write(f"{pin.PLUGIN}/{name}", f'| `runtimeVersion` | `{OLD}` | `{URL}` `{SHA}` /runtime/{OLD}" `libgodot-{OLD}`')
        self.write("wasdengine/FORK.md", f"Current `libgodot-{OLD}`. Historical {OLD} unchanged.")
        self.write(pin.RECORD, "old record")
        self.release = Path(temp.name) / "release"
        self.release.mkdir()
        self.manifest = self.release / "manifest.json"
        stage = Path(temp.name) / "stage"
        stage.mkdir()
        (stage / "runner").write_bytes(b"runner")
        (stage / "library").write_bytes(b"library")
        for platform, arch in (("darwin", "arm64"), ("linux", "x64"), ("win32", "x64")):
            output = io.StringIO()
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                self.assertEqual(0, pin.runtime.main([
                    "package", "--stage", str(stage), "--out", str(self.release), "--version", NEW,
                    "--platform", platform, "--arch", arch, "--godot", "4.8-stable",
                    "--runner", "runner", "--library", "library", "--repository", "WASDEngine/WASD-Engine",
                ]), output.getvalue())
        self.published = TAG
        self.diff = self.dirty = ""
        self.pairing_fails = False
        self.downloaded = None

    def write(self, name: str, text: str) -> None:
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")

    def fake_cli(self, *args: str) -> str:
        if args[:3] == ("gh", "release", "view"):
            self.assertEqual(args[3:6], (TAG, "--repo", "github.com/WASDEngine/WASD-Engine"))
            self.assertIn("isDraft == false", args[-1])
            return self.published
        if args[:2] == ("gh", "api"):
            self.assertIn(f"repos/WASDEngine/WASD-Engine/git/ref/tags/{TAG}", args)
            return "b" * 40
        if args[:2] == ("git", "diff"):
            self.assertEqual(args[3:], ("b" * 40, "HEAD", "--", *pin.INPUTS))
            return self.diff
        if args[:2] == ("git", "status"):
            return self.dirty
        if args[:3] == ("gh", "release", "download"):
            self.assertEqual(args[3:7], (TAG, "--repo", "github.com/WASDEngine/WASD-Engine", "--dir"))
            self.downloaded = Path(args[-1])
            shutil.copytree(self.release, self.downloaded, dirs_exist_ok=True)
            return ""
        if args[:1] == ("node",):
            self.assertEqual(args[-1], pin.README)
            if "--write" in args:
                self.write(pin.RECORD, "new record")
                if self.pairing_fails:
                    raise subprocess.CalledProcessError(1, args)
            return ""
        raise AssertionError(args)

    def snapshot(self) -> dict[str, bytes]:
        return {p.relative_to(self.root).as_posix(): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def invoke(self, success: bool, version: str = NEW) -> str:
        before = self.snapshot()
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            self.assertEqual(pin.main([version]), 0 if success else 1, output.getvalue())
        if self.downloaded:
            self.assertFalse(self.downloaded.exists())
        if not success:
            self.assertEqual(before, self.snapshot())
        return output.getvalue()

    def test_exact_manifest_bytes_and_both_pins_update_together(self) -> None:
        self.manifest.write_bytes(self.manifest.read_bytes() + b"  \n")
        digest = hashlib.sha256(self.manifest.read_bytes()).hexdigest()
        self.assertIn(digest, self.invoke(True))
        for name, data in self.snapshot().items():
            if name == pin.RECORD:
                self.assertEqual(data, b"new record")
            elif name == "wasdengine/FORK.md":
                self.assertEqual(data.decode(), f"Current `{TAG}`. Historical {OLD} unchanged.")
            elif name != pin.BUILD:
                self.assertIn(NEW, data.decode())
                self.assertNotIn(OLD, data.decode())
                if not name.endswith("engine-choice.spec.ts"):
                    self.assertIn(digest, data.decode())
        self.invoke(True)
        self.manifest.write_bytes(self.manifest.read_bytes() + b"\n")
        self.assertIn("differs from the existing pin", self.invoke(False))

    def test_preflight_stops_before_downloading(self) -> None:
        self.invoke(False, OLD)
        self.calls.assert_not_called()
        self.published = ""
        self.assertIn("not published", self.invoke(False))
        self.published = TAG
        self.diff = pin.BUILD
        self.assertIn("differ", self.invoke(False))
        self.diff, self.dirty = "", "?? wasdengine/libgodot/patches/new.patch"
        self.assertIn("uncommitted", self.invoke(False))
        self.assertIsNone(self.downloaded)

    def test_manifest_and_archive_failures_leave_every_file_alone(self) -> None:
        valid = json.loads(self.manifest.read_bytes())
        for key, value in (("version", OLD), ("godot", "4.7-stable"), ("artifacts", {})):
            with self.subTest(key=key):
                self.manifest.write_text(json.dumps({**valid, key: value}))
                self.invoke(False)
        valid["artifacts"]["linux-x64"]["url"] = "https://example.invalid/archive"
        self.manifest.write_text(json.dumps(valid))
        self.assertIn("artifacts.linux-x64.url", self.invoke(False))

    def test_archive_sha_mismatch(self) -> None:
        (self.release / f"{TAG}-win32-x64.tar.gz").write_bytes(b"damaged")
        self.assertIn("SHA-256", self.invoke(False))

    def test_pin_drift_fails_before_writing_and_pairing_failure_rolls_back(self) -> None:
        self.pairing_fails = True
        self.assertIn("non-zero exit status", self.invoke(False))
        self.write(pin.DESKTOP, "another version")
        self.assertIn("check existing pins", self.invoke(False))


class PreparedVersionTest(unittest.TestCase):
    def test_build_help_and_release_workflow_default_match(self) -> None:
        version = pin.field(pin.BUILD, r"^version=(\S+)")
        self.assertNotEqual(OLD, version)
        self.assertIn(f"runtime version (default {version})", pin.read(pin.BUILD))
        workflow = pin.ROOT / ".github/workflows/wasd-libgodot.yml"
        if workflow.exists():  # The workflow itself uses a sparse checkout of the runtime folder.
            self.assertIn(f"        default: {version}\n", workflow.read_text(encoding="utf-8"))
