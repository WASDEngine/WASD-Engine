#!/usr/bin/env python3
"""Pin a published LibGodot release in Desktop and the plugin. Never run its binaries.

Run after the release workflow finishes, from a checkout with its commit and
the project's Node dependencies. Requires Git, GitHub CLI and Python 3.8+.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import runtime  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = "WASDEngine/WASD-Engine"
BUILD = "wasdengine/libgodot/build.sh"
INPUTS = (BUILD, "wasdengine/libgodot/patches", "wasdengine/libgodot/godot_runner.c", "wasdengine/libgodot/runtime.py")
PLUGIN = "packages/gamedev/godot"
INDEX = f"{PLUGIN}/src/index.ts"
DESKTOP = "apps/desktop/scripts/wasdengine-libgodot.ts"
README = f"{PLUGIN}/README.md"
RECORD = f"{PLUGIN}/README.i18n.yaml"


def run(*args: str) -> str:
    return subprocess.run(args, cwd=ROOT, check=True, text=True, stdout=subprocess.PIPE).stdout.strip()


def read(name: str) -> str:
    return (ROOT / name).read_bytes().decode("utf-8")


def field(name: str, pattern: str) -> str:
    values = re.findall(pattern, read(name), re.MULTILINE)
    if len(values) != 1:
        raise ValueError(f"expected one match for {pattern!r} in {name}")
    return values[0]


def check_sources(tag: str) -> None:
    """Resolve the published tag on GitHub, independent of any local tag or remote configuration."""
    published = run("gh", "release", "view", tag, "--repo", f"github.com/{REPOSITORY}",
                    "--json", "tagName,isDraft", "--jq", "select(.isDraft == false) | .tagName")
    if published != tag:
        raise ValueError(f"{tag} is not published")
    commit = run("gh", "api", "--hostname", "github.com", f"repos/{REPOSITORY}/git/ref/tags/{tag}",
                 "--jq", 'select(.object.type == "commit") | .object.sha')
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError(f"{tag} does not point to a release commit")
    try:
        changed = run("git", "diff", "--name-only", commit, "HEAD", "--", *INPUTS)
    except subprocess.CalledProcessError as error:
        raise ValueError(f"cannot compare {tag} with HEAD, fetch the release commit {commit} first") from error
    dirty = run("git", "status", "--porcelain", "--untracked-files=all", "--", *INPUTS)
    if changed or dirty:
        raise ValueError(f"LibGodot inputs differ from {tag} or have uncommitted changes:\n{changed or dirty}")


def download(version: str, directory: str) -> str:
    """Check the release's exact platform set and every archive, then hash the original manifest bytes."""
    run("gh", "release", "download", f"libgodot-{version}", "--repo", f"github.com/{REPOSITORY}", "--dir", directory)
    path = str(Path(directory) / runtime.MANIFEST_FILE)
    manifest = runtime.load_manifest(path)
    if manifest["godot"] != field(BUILD, r"^godot_tag=(\S+)"):
        raise ValueError(f"unexpected Godot version {manifest['godot']}")
    if set(manifest["artifacts"]) != {"darwin-arm64", "linux-x64", "win32-x64"}:
        raise ValueError(f"unexpected runtime platforms: {sorted(manifest['artifacts'])}")
    runtime.command_verify(argparse.Namespace(
        manifest=path, dir=directory, version=version, base_url=runtime.release_url(REPOSITORY, version, ""),
    ))
    return runtime.sha256_file(path)


def update_pins(version: str, digest: str) -> None:
    """Preflight every occurrence before writing. Restore the originals if writing or pairing fails."""
    old = field(INDEX, r"^ +runtimeVersion: .*\.default\('([0-9.]+-wasd\.[0-9]+)'\),")
    sha = field(INDEX, r"^ +runtimeManifestSha256: .*\.default\('([a-f0-9]{64})'\),")
    if version == old and sha != digest:
        raise ValueError(f"published manifest for {version} differs from the existing pin")
    url = runtime.release_url(REPOSITORY, old, runtime.MANIFEST_FILE)
    docs = (f"| `runtimeVersion` | `{old}`", f"`{url}`", f"`{sha}`", f"/runtime/{old}\"", f"`libgodot-{old}`")
    targets = {
        INDEX: (f".default('{old}')", f".default('{url}')", f".default('{sha}')"),
        DESKTOP: (f"folder: 'libgodot', version: '{old}'", f"manifestSha256: '{sha}'"),
        f"{PLUGIN}/tests/controller.spec.ts": (
            f"runtimeVersion: '{old}'", f"runtimeManifestUrl: '{url}'", f"runtimeManifestSha256: '{sha}'",
        ),
        f"{PLUGIN}/tests/engine-choice.spec.ts": (f"const manifest = {{ format: 1, version: '{old}'",),
        README: docs,
        f"{PLUGIN}/README.zh.md": docs,
        "wasdengine/FORK.md": (f"`libgodot-{old}`",),
    }
    originals = {name: read(name) for name in (*targets, RECORD)}
    updates = {}
    for name, fragments in targets.items():
        text = originals[name]
        for fragment in fragments:
            if text.count(fragment) != 1:
                raise ValueError(f"expected one {fragment!r} in {name}, check existing pins")
            text = text.replace(fragment, fragment.replace(old, version).replace(sha, digest))
        updates[name] = text
    if old == version:
        return
    pairing = ("node", "--import", "tsx/esm", "scripts/verify-translation-pairing.ts")
    run(*pairing, README)
    written = []
    try:
        for name, text in updates.items():
            runtime.write_text_atomic(str(ROOT / name), text)
            written.append(name)
        written.append(RECORD)
        run(*pairing, "--write", README)
        run(*pairing, README)
    except BaseException:
        for name in reversed(written):
            runtime.write_text_atomic(str(ROOT / name), originals[name])
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", help="prepared runtime version, e.g. 4.8-wasd.3")
    version = parser.parse_args(argv).version
    try:
        if not re.fullmatch(r"\d+(?:\.\d+){1,2}-wasd\.\d+", version) or version != field(BUILD, r"^version=(\S+)"):
            raise ValueError(f"{version!r} must match the prepared runtime version in {BUILD}")
        check_sources(f"libgodot-{version}")
        with tempfile.TemporaryDirectory(prefix="wasd-libgodot-") as directory:
            digest = download(version, directory)
        update_pins(version, digest)
    except (OSError, ValueError, subprocess.CalledProcessError, runtime.RuntimeToolError) as error:
        print(f"pin.py: error: {error}", file=sys.stderr)
        return 1
    print(f"Pinned libgodot-{version}, manifest SHA-256 {digest}. Review the changes before committing.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
