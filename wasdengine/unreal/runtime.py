#!/usr/bin/env python3
"""Stage, package, install, and verify WASD Engine's Unreal runtime.

build.sh and build_windows.py run these commands. BUILD.md describes the runtime's layout, runtime.json, its add-ons, and
its manifests, selection.py which files of Unreal Engine the runtime takes, and windows_addon.py, mac_addon.py, and
web_addon.py which ones the add-ons take with which a Mac packages games for Windows, a Windows PC games for Macs, and both
games for browsers. The script needs only the standard library of Python 3.8 or newer. Staging for the Mac also runs
install_name_tool, strip, and codesign, and staging the add-on for browsers Node.js. Every failure prints one
"runtime.py: error:" line on stderr and exits with status 1. What it shares with the other tools' runtime scripts is in
../runtime_archive.py.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import contextlib
import functools
import gzip
import hashlib
import json
import os
import plistlib
import re
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from typing import Any, Collection, Dict, List, NamedTuple, Optional, Tuple

# The functions every tool's runtime script shares (../runtime_archive.py) and the runtime's contents (selection.py);
# python -I leaves this script's folder off sys.path.
sys.path[:0] = [os.path.dirname(os.path.dirname(os.path.abspath(__file__))), os.path.dirname(os.path.abspath(__file__))]

import mac_addon  # noqa: E402
import selection  # noqa: E402
import web_addon  # noqa: E402
import windows_addon  # noqa: E402
import windows_runtime as windows  # noqa: E402
from runtime_archive import (  # noqa: E402
    ARTIFACT_FIELDS,
    ARTIFACT_KEY_PATTERN,
    COPY_CHUNK_BYTES,
    FORMAT,
    REPOSITORY_PATTERN,
    RUNTIME_FILE,
    SHA256_PATTERN,
    archive_mtime,
    check_format,
    check_version,
    json_text,
    read_json,
    Record,
    require_fields,
    require_string,
    run,
    RuntimeToolError,
    sha256_file,
    write_text_atomic,
)

MAC = "darwin-arm64"
TARGETS = (MAC, windows.KEY)
# Unreal's name of each build's computer, what release notes call it, and the ending of its archives, which its tar reads.
COMPUTERS = {MAC: "Mac", windows.KEY: "Win64"}
COMPUTER_TITLES = {MAC: "Macs", windows.KEY: "Windows PCs"}
EXTENSIONS = {MAC: "tar.xz", windows.KEY: "tar.gz"}
RUNTIME_FIELDS = ("format", "version", "unreal", "build", "platform", "arch", "plugins", "runtimePlugins", "gamePlugins", "shaderPlugins")
PLUGIN_LISTS = ("plugins", "runtimePlugins", "gamePlugins", "shaderPlugins")
MANIFEST_FIELDS = ("format", "version", "unreal", "artifacts")
KEY_FIELDS = ("build", "files", "bytes", "parts", "plugin")
PLUGIN_FIELDS = ("source", *ARTIFACT_FIELDS)
# What a manifest says about one add-on, and what the add-on's own description in the build's folder says
# (packages/gamedev/unreal/src/targets.ts reads it): the fields of every add-on, and that of each system.
ADDON_FIELDS = ("id", "files", "bytes", "parts")
DESCRIPTION_FIELDS = ("format", "id", "build", "gamePlugins", "shaderPlugins", "files")
SYSTEM_FIELDS = {windows_addon.SYSTEM: "plugin", mac_addon.SYSTEM: "metal", web_addon.SYSTEM: "web"}
SHA1_PATTERN = re.compile(r"^[0-9a-f]{40}\Z")
# What the release notes say that an add-on holds.
ADDON_NOTES = {
    windows_addon.SYSTEM: ("Windows", "the game program for Windows, and a plugin of WASD Engine that contains parts of Epic's code for Windows"),
    mac_addon.SYSTEM: ("Macs", "the game program for Macs, and Unreal's packaging scripts for them"),
    web_addon.SYSTEM: ("browsers", "the game program for browsers, and the files of Epic's component for browsers that packaging reads"),
}
# The default assembly pipeline loads Creator's runtime modules, the SDK and facial rig in packaged games.
CREATOR_PLUGINS = {"MetaHumanCharacter", "MetaHumanSDK", "RigLogic"}
CREATOR = "Engine/Plugins/MetaHuman/MetaHumanCharacter"
CREATOR_FILES = (
    f"{CREATOR}/MetaHumanCharacter.uplugin",
    f"{CREATOR}/Binaries/Mac/libUnrealEditor-MetaHumanCharacterEditor.dylib",
    # MetaHumanSDKEditor authenticates to Epic's texture and rigging services through EOSShared.
    "Engine/Binaries/ThirdParty/EOSSDK/Mac/libEOSSDK-Mac-Shipping.dylib",
)
CREATOR_CONTENT = (
    "BodyTextures/*.uasset", "TextureSynthesis/**/*.ar", "Presets/**/*.uasset", "Grooms/Bindings/Hair/WI_Hair_*.uasset",
    "Clothing/WI_DefaultGarment.uasset", "Animation/**/*.uasset", "Body/**/*.dna",
)
UNREAL_PATTERN = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+\Z")
BUILD_PATTERN = re.compile(r"^[0-9]+\Z")
# The first 16 hexadecimal digits of the SHA-256 of the plugin's source, as packages/gamedev/unreal computes it, and of an
# add-on's files.
SOURCE_PATTERN = re.compile(r"^[0-9a-f]{16}\Z")
# The game program's own name, and the name that Unreal's packaging looks for.
GAME = "WasdGame"
EPIC_GAME = "UnrealGame"
SUFFIXES = {"Development": "", "Shipping": "-Mac-Shipping"}
# What WASD Engine writes into Info.plist of each game's app: the game's name and the identifier of its app.
APP_NAMES = {"CFBundleExecutable": "@NAME@", "CFBundleName": "@NAME@", "CFBundleIdentifier": "@IDENTIFIER@"}
# The folder of WASD Engine's compiled plugin inside an installed runtime, followed by the 16 digits of its source.
PLUGIN_FOLDER = "WasdEngine-"
# Epic's agreement, which release notes and download pages link to.
EPIC_LICENSE_URL = "https://www.unrealengine.com/en-US/eula/unreal"
# The tag of a release on GitHub.
TAG_PATTERN = re.compile(r"^[0-9A-Za-z][0-9A-Za-z._-]*\Z")
# What answers Unreal's questions about Xcode (xcode-stand-in/), once for each version that it may report: Unreal turns
# shaders into Metal libraries for an Xcode from 16.0 on, and leaves them as Metal source code below 9.4, which is how
# it runs on a Mac with an M1 or with macOS 14.
STAND_IN = "XcodeStandIn"
STAND_INS = {"Libraries": "16.0", "Source": "9.0"}
# Epic's agreement and the notice that the files in source form must come with, by their names in the runtime.
NOTICES = {"LICENSE.md": "LICENSE-UNREAL.md", "NOTICE.txt": "NOTICE.txt"}
# Where the packaged game's program looks for its libraries.
GAME_LIBRARIES = "@executable_path/../UE/Engine/Binaries/Mac"
FAT_MAGIC = 0xCAFEBABE
MACH_O_64 = b"\xcf\xfa\xed\xfe"
CPU_ARM64 = 0x0100000C
# A file that starts like a universal Mach-O file but lists more programs than this is a Java class.
MAX_SLICES = 16
# The macros that register a shader of the engine itself, which every game must bring cooked.
SHADER_MACRO = re.compile(r"\bIMPLEMENT_[A-Z_]*(?:SHADER|VERTEX_FACTORY)[A-Z_]*[0-9]?\s*\(")
# The module types that a game loads.
GAME_MODULES = ("Runtime", "RuntimeAndProgram", "RuntimeNoCommandlet", "CookedOnly", "ClientOnly", "ClientOnlyNoCommandlet", "ServerOnly")
SOURCE_SUFFIXES = (".cpp", ".h", ".inl")


def log(message: str) -> None:
    """Print one line for the person who builds.

    @param message: the line.
    """
    print(f"runtime.py: {message}", file=sys.stderr)


def run_tool(*argv: str) -> None:
    """Run one of Xcode's command line tools.

    @param argv: the program and its arguments.
    @raises RuntimeToolError: when it fails.
    """
    result = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False)
    if result.returncode != 0:
        raise RuntimeToolError(f"{argv[0]} failed with status {result.returncode}: {result.stdout.strip()[-2000:]}")


def arm64_slice(path: str) -> Optional[Tuple[int, int]]:
    """Find the Apple silicon program inside a universal Mach-O file.

    Each program of a universal file carries its own signature, so the bytes of one are a complete, signed file.

    @param path: file path.
    @returns: where the program starts and its length, or None when the file is not universal.
    @raises RuntimeToolError: when a universal file has no program for Apple silicon.
    """
    with open(path, "rb") as stream:
        header = stream.read(8)
        if len(header) < 8:
            return None
        magic, count = struct.unpack(">II", header)
        if magic != FAT_MAGIC or count > MAX_SLICES:
            return None
        for _ in range(count):
            cpu, _, offset, size, _ = struct.unpack(">IIIII", stream.read(20))
            if cpu == CPU_ARM64:
                return offset, size
    raise RuntimeToolError(f"{path} has no program for Apple silicon")


def is_foreign_program(path: str) -> bool:
    """Tell whether a file is a Mach-O program or library for Intel processors alone.

    @param path: file path.
    @returns: whether it is.
    """
    with open(path, "rb") as stream:
        header = stream.read(8)
    return header[:4] == MACH_O_64 and len(header) == 8 and struct.unpack("<I", header[4:])[0] != CPU_ARM64


def copy_file(source: str, target: str) -> None:
    """Copy one file of the engine, keeping of a universal program or library only the part for Apple silicon.

    @param source: file of the installed engine.
    @param target: path in the stage; its folder is made.
    """
    os.makedirs(os.path.dirname(target), exist_ok=True)
    part = arm64_slice(source)
    if part is None:
        shutil.copyfile(source, target)
    else:
        with open(source, "rb") as read, open(target, "wb") as write:
            read.seek(part[0])
            left = part[1]
            while left > 0:
                chunk = read.read(min(left, COPY_CHUNK_BYTES))
                if not chunk:
                    raise RuntimeToolError(f"{source} ends inside its program for Apple silicon")
                write.write(chunk)
                left -= len(chunk)
    os.chmod(target, 0o755 if os.stat(source).st_mode & stat.S_IXUSR else 0o644)


def trim_receipt(receipt: Dict[str, Any], stage: str, build: Optional[OwnBuild] = None) -> Dict[str, Any]:
    """Keep of a receipt the entries whose files the runtime holds; Unreal's packaging stops at a missing file.

    @param receipt: the parsed .target file.
    @param stage: the folder of the runtime, or of an add-on.
    @param build: the build that the add-on joins.
    @returns: the shorter receipt.
    """
    def held(entry: Dict[str, Any]) -> bool:
        path = selection.receipt_path(entry["Path"])
        return path is not None and (os.path.isfile(os.path.join(stage, path)) or (build is not None and build.holds(path)))

    return {**receipt, **{field: [entry for entry in receipt[field] if held(entry)] for field in ("BuildProducts", "RuntimeDependencies")}}


def write_unreal_json(path: str, value: Any) -> None:
    """Write a JSON file as Unreal's tools do, with tabs.

    @param path: file path.
    @param value: JSON-compatible value.
    """
    write_text_atomic(path, json.dumps(value, indent="\t") + "\n")


def engine_receipt(path: str, platform: str) -> Dict[str, Any]:
    """Turn the receipt of the game program into the one of Unreal's own game program, which has no project.

    @param path: the .target file of the compiled game program.
    @param platform: Unreal's name of the folder of its binaries, such as Mac.
    @returns: the receipt, in which the program lies in the engine's folder under the name that Unreal's packaging looks for.
    """
    receipt = selection.read_unreal_json(path)
    del receipt["Project"]
    text = json.dumps(receipt).replace(f"$(ProjectDir)/Binaries/{platform}/{GAME}", f"$(EngineDir)/Binaries/{platform}/{EPIC_GAME}")
    return {**json.loads(text.replace("$(ProjectDir)/", "$(EngineDir)/")), "TargetName": EPIC_GAME}


def install_game_program(game: str, stage: str, configuration: str) -> None:
    """Install one build of the game program under the name that Unreal's packaging looks for.

    The program looks for its libraries only inside the packaged game's app, and carries no symbols. Its receipt
    becomes the one of Unreal's own game program, which has no project.

    @param game: the folder of the game program's compiled project.
    @param stage: the runtime's folder.
    @param configuration: Development or Shipping.
    """
    suffix = SUFFIXES[configuration]
    binaries = os.path.join(game, "Binaries", "Mac")
    program = os.path.join(stage, selection.BINARIES, EPIC_GAME + suffix)
    copy_file(os.path.join(binaries, GAME + suffix), program)
    listing = subprocess.run(["otool", "-l", program], stdout=subprocess.PIPE, text=True, check=True).stdout
    own = [path for path in re.findall(r"cmd LC_RPATH\n.*\n +path (.+) \(offset", listing) if not path.startswith("@") or GAME in path]
    changes = [argument for path in own for argument in ("-delete_rpath", path)]
    run_tool("install_name_tool", *changes, "-add_rpath", GAME_LIBRARIES, program)
    run_tool("strip", "-S", "-x", program)
    run_tool("codesign", "--force", "--sign", "-", program)

    receipt = engine_receipt(os.path.join(binaries, f"{GAME}{suffix}.target"), "Mac")
    receipt["Launch"] = f"$(EngineDir)/Binaries/Mac/{EPIC_GAME}{suffix}"
    receipt = trim_receipt(receipt, stage)
    for product in receipt["BuildProducts"]:
        if product["Path"] == receipt["Launch"]:
            product["Type"] = "Executable"
    write_unreal_json(program + ".target", receipt)


def install_game_app(game: str, stage: str) -> None:
    """Keep the files that Xcode put around the game program, from which packaging makes a game's app without Xcode.

    Info.plist becomes XML that names the game and its app's identifier by the placeholders of APP_NAMES, which WASD
    Engine fills in as text, with no tool of Xcode's.

    @param game: the folder of the game program's compiled project.
    @param stage: the runtime's folder.
    """
    contents = os.path.join(game, "Binaries", "Mac", f"{GAME}.app", "Contents")
    for path in selection.files_below(contents, "."):
        name = os.path.normpath(path)
        if name.split(os.sep)[0] not in ("MacOS", "_CodeSignature"):
            copy_file(os.path.join(contents, name), os.path.join(stage, selection.GAME_APP, name))
    plist = os.path.join(stage, selection.GAME_APP, "Info.plist")
    with open(plist, "rb") as stream:
        info = plistlib.load(stream)
    write_text_atomic(plist, plistlib.dumps({**info, **APP_NAMES}, fmt=plistlib.FMT_XML).decode("utf-8"))


def install_own_files(stage: str, unreal: str, target: str = MAC) -> None:
    """Add what this folder holds for the runtime: the answers about Xcode, and the license with its notice.

    @param stage: the runtime's folder.
    @param unreal: the version of Unreal Engine.
    """
    here = os.path.dirname(os.path.abspath(__file__))
    stand_ins = STAND_INS if target == MAC else {}
    for name, version in stand_ins.items():
        contents = os.path.join(stage, STAND_IN, f"{name}.app", "Contents")
        for program in ("xcrun", "xcodebuild"):
            copy_file(os.path.join(here, "xcode-stand-in", program), os.path.join(contents, "Developer", "usr", "bin", program))
        with open(os.path.join(here, "xcode-stand-in", "Info.plist"), encoding="utf-8") as stream:
            write_text_atomic(os.path.join(contents, "Info.plist"), stream.read().replace("@VERSION@", version))
    for name, source in NOTICES.items():
        with open(os.path.join(here, source), encoding="utf-8") as stream:
            text = stream.read()
        write_text_atomic(os.path.join(stage, name), text.replace("@UNREAL@", unreal).replace("@YEAR@", str(time.gmtime().tm_year)))


def shader_plugins(root: str, plugins: List[selection.Plugin]) -> List[str]:
    """Find the plugins whose game modules register shaders with the engine.

    A game stops at its start when such a shader is compiled into its program and missing from its files, also when the
    game does not use the plugin, so packaging turns these plugins on while it cooks.

    @param root: the installed engine.
    @param plugins: the plugins compiled into the game program.
    @returns: the names, sorted.
    """
    found = []
    for plugin in plugins:
        source = os.path.join(root, plugin.folder, "Source")
        modules = [module["Name"] for module in plugin.descriptor.get("Modules", []) if module["Type"] in GAME_MODULES]
        paths = (os.path.join(directory, name) for directory, _, names in os.walk(source)
                 if any(f"/{module}/" in directory.replace(os.sep, "/") + "/" for module in modules) for name in names if name.endswith(SOURCE_SUFFIXES))
        if any(SHADER_MACRO.search(open(path, encoding="utf-8", errors="replace").read()) for path in paths):
            found.append(plugin.name)
    return sorted(found)


def engine_version(root: str) -> Tuple[str, str]:
    """Read which Unreal Engine a folder holds.

    @param root: the folder that holds Engine.
    @returns: its version, such as 5.9.0, and its build number.
    @raises RuntimeToolError: when it is not an engine that Epic's launcher installed, whose programs are compiled.
    """
    if not os.path.isfile(os.path.join(root, "Engine", "Build", "InstalledBuild.txt")):
        raise RuntimeToolError(f"{root} is not an Unreal Engine that Epic's launcher installed")
    version = selection.read_unreal_json(os.path.join(root, "Engine", "Build", "Build.version"))
    return f"{version['MajorVersion']}.{version['MinorVersion']}.{version['PatchVersion']}", str(version["Changelist"])


# Names that packaging leaves out of any package, as npm and electron-builder do, and so out of the app's copy of the
# plugin: those that start with ".", such as .DS_Store, and CVS, npm-debug.log, and *.orig. The app's
# pluginSourceDigits in packages/gamedev/unreal/src/own-build.ts leaves out the same.
UNSHIPPED_NAME = re.compile(r"\..*|CVS|npm-debug\.log|.*\.orig", re.S)


def plugin_files(folder: str) -> List[str]:
    """List the files of WASD Engine's plugin that its package ships: the .uplugin file and Source, as package.json says,
    without the names that packaging leaves out.

    @param folder: the plugin's source, packages/gamedev/unreal/plugin.
    @returns: their paths relative to the folder, '/'-separated, in the order in which WASD Engine hashes them.
    """
    found: List[str] = []

    def walk(inner: str) -> None:
        for name in sorted(os.listdir(os.path.join(folder, *inner.split("/")))):
            if UNSHIPPED_NAME.fullmatch(name):
                continue
            path = f"{inner}/{name}" if inner != "." else name
            if os.path.isdir(os.path.join(folder, *path.split("/"))):
                walk(path)
            else:
                found.append(path)

    walk(".")
    return [path for path in found if path.startswith("Source/") or ("/" not in path and path.endswith(".uplugin"))]


def content_digits(folder: str, paths: List[str], start: str = "") -> str:
    """Compute the 16 digits that name the content of files.

    @param folder: the folder of the files.
    @param paths: their paths relative to it, '/'-separated.
    @param start: text that the digits cover besides.
    @returns: the first 16 hexadecimal digits of the SHA-256 over the text and each file's path, size, and bytes.
    """
    digest = hashlib.sha256(start.encode("utf-8"))
    for path in paths:
        file = os.path.join(folder, *path.split("/"))
        digest.update(f"{path}\0{os.path.getsize(file)}\0".encode("utf-8"))
        with open(file, "rb") as stream:
            for chunk in iter(lambda: stream.read(COPY_CHUNK_BYTES), b""):
                digest.update(chunk)
    return digest.hexdigest()[:16]


def plugin_source(folder: str) -> str:
    """Compute the 16 digits that name the plugin's source, as WASD Engine does when it copies the plugin out of its app.

    @param folder: the plugin's source.
    @returns: the digits.
    """
    return content_digits(folder, plugin_files(folder))


def command_source(args: argparse.Namespace) -> None:
    """Copy the files of WASD Engine's plugin that its package ships, for Unreal's tools to compile, and print the digits
    that name their source on stdout.

    @param args: parsed arguments with plugin and copy.
    """
    if os.path.exists(args.copy):
        raise RuntimeToolError(f"{args.copy} exists; source makes the folder")
    for path in plugin_files(args.plugin):
        target = os.path.join(args.copy, *path.split("/"))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copyfile(os.path.join(args.plugin, *path.split("/")), target)
    print(plugin_source(args.plugin))


def creator_inventory(root: str, target: str = MAC) -> str:
    """Check Creator's files and identify the Core Data tree without reading gigabytes of content.

    @param root: an Epic installation, a stage or an unpacked runtime.
    @returns: SHA-256 over sorted UTF-8 path, NUL, decimal byte count and newline for each file under Optional.
    @raises RuntimeToolError: when Creator, its cloud library or a required content group is missing or empty.
    """
    required = (CREATOR_FILES[0], *windows.CREATOR_LIBRARIES) if target == windows.KEY else CREATOR_FILES
    for name in required:
        path = Path(root, name)
        if not path.is_file() or not path.stat().st_size:
            raise RuntimeToolError(f"MetaHuman Creator requires {path}")
    data = Path(root, CREATOR, "Content", "Optional")
    for pattern in CREATOR_CONTENT:
        if not any(path.is_file() for path in data.glob(pattern)):
            raise RuntimeToolError(f"Install MetaHuman Creator Core Data in Epic Games Launcher. Missing {data}/{pattern}")
    digest = hashlib.sha256()
    for name in sorted(selection.files_below(str(data), ".")):
        if selection.matches("/" + name, selection.WIN_UNUSED if target == windows.KEY else selection.UNUSED_FILES):
            continue
        path = data / name
        size = path.stat().st_size
        if not size or not path.is_file() or path.is_symlink():
            raise RuntimeToolError(f"MetaHuman Creator Core Data requires a nonempty plain file at {path}")
        digest.update(f"{name}\0{size}\n".encode())
    return digest.hexdigest()


def require_creator_plugins(names: List[str], where: str) -> None:
    """Check that the named plugins include the modules needed by MetaHuman characters."""
    missing = CREATOR_PLUGINS.difference(names)
    if missing:
        raise RuntimeToolError(f"{where} lacks MetaHuman plugins {', '.join(sorted(missing))}")


def command_stage(args: argparse.Namespace) -> None:
    """Copy the runtime's files out of an installed Unreal Engine and add the game program.

    @param args: parsed arguments with engine, game, plugin, stage, and version.
    """
    check_version(args.version)
    root, stage = args.engine, args.stage
    unreal, build = engine_version(root)
    if os.path.exists(stage):
        raise RuntimeToolError(f"{stage} exists; stage makes the folder")
    on_windows = args.target == windows.KEY
    platform = "Win64" if on_windows else "Mac"
    suffixes = windows.SUFFIXES if on_windows else SUFFIXES
    creator = creator_inventory(root, args.target)
    if on_windows:
        windows.crt_directory(args.crt)
    plugins = selection.find_plugins(root)
    game = selection.read_unreal_json(os.path.join(args.game, f"{GAME}.uproject"))
    users = [selection.read_unreal_json(args.plugin), *selection.template_projects(root)]
    needed = {name for user in users for name, on, optional in selection.references(user, platform) if on and not optional}
    chosen = selection.choose_plugins(plugins, game, needed, platform)
    names = {plugin.name for plugin in chosen}
    missing = sorted(needed - names)
    if missing:
        raise RuntimeToolError(f"the engine has no plugin {', '.join(missing)}, which WASD Engine's plugin or a template needs")
    binaries = os.path.join(args.game, "Binaries", platform)
    compiled = selection.read_unreal_json(os.path.join(binaries, f"{GAME}.target"))["BuildPlugins"]
    require_creator_plugins(compiled, f"{GAME}.target")
    shipping = f"{GAME}{suffixes['Shipping']}.target"
    shipped = selection.read_unreal_json(os.path.join(binaries, shipping))["BuildPlugins"]
    require_creator_plugins(shipped, shipping)
    if on_windows and set(compiled) != set(shipped):
        # A Blueprint can be packaged in either configuration. Only advertise plugins present in both.
        compiled = sorted(set(compiled).intersection(shipped))
    left_out = sorted(set(compiled) - names)
    if left_out:
        raise RuntimeToolError(f"the game program holds {', '.join(left_out)}, which the runtime leaves out; turn them off in {GAME}.uproject")

    files = [path for path in selection.select_files(root, plugins, chosen, platform)
             if on_windows or not is_foreign_program(os.path.join(root, path))]
    log(f"copying {len(files)} files with {len(chosen)} plugins of Unreal Engine {unreal}")

    def copy(path: str) -> None:
        source, dest = os.path.join(root, path), os.path.join(stage, path)
        if on_windows:
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(source, dest)
        else:
            copy_file(source, dest)

    with concurrent.futures.ThreadPoolExecutor() as pool:
        list(pool.map(copy, files))
    if creator_inventory(stage, args.target) != creator:
        raise RuntimeToolError("the staged MetaHuman Creator Core Data differs from the installed engine")
    for program in selection.PROGRAMS:
        receipt = os.path.join(stage, "Engine", "Binaries", platform, f"{program}.target")
        receipt_data = trim_receipt(selection.read_unreal_json(receipt), stage)
        if on_windows and program == "UnrealEditor":
            receipt_data.update(Launch=windows.EDITOR, LaunchCmd=windows.EDITOR)
        write_unreal_json(receipt, receipt_data)
    if on_windows:
        for configuration, suffix in suffixes.items():
            receipt_data = windows.install_game(args.game, root, stage, configuration)
            write_unreal_json(os.path.join(stage, selection.WIN_BINARIES, f"{EPIC_GAME}{suffix}.target"), receipt_data)
        windows.install_crt(args.crt, stage)
        windows.check_stage(stage)
    else:
        for configuration in SUFFIXES:
            install_game_program(args.game, stage, configuration)
        install_game_app(args.game, stage)
    install_own_files(stage, unreal, args.target)
    system, arch = args.target.split("-")
    runtime_plugins = [plugin.name for plugin in chosen if any(module["Type"] in GAME_MODULES for module in plugin.descriptor.get("Modules", []))]
    record = {
        "format": FORMAT, "version": args.version, "unreal": unreal, "build": build, "platform": system, "arch": arch,
        "plugins": sorted(names), "runtimePlugins": sorted(runtime_plugins), "gamePlugins": sorted(compiled),
        "shaderPlugins": shader_plugins(root, [plugins[name] for name in compiled]),
    }
    write_text_atomic(os.path.join(stage, RUNTIME_FILE), json_text(parse_runtime(record, RUNTIME_FILE)))


class OwnBuild(NamedTuple):
    """The build that an add-on is made for.

    @param folder: its folder.
    @param record: its runtime.json.
    @param addons: the paths of the files that add-ons brought to the folder, by the add-on's system.
    """

    folder: str
    record: Record
    addons: Dict[str, List[str]]

    def holds(self, path: str) -> bool:
        """Tell whether the build itself holds a file, which an add-on then leaves out.

        @param path: '/'-separated path in the build.
        @returns: whether it does.
        """
        return not any(path in brought for brought in self.addons.values()) and os.path.lexists(os.path.join(self.folder, path))


def start_addon(engine: str, folder: str, stage: str) -> OwnBuild:
    """Check what every add-on is made from.

    @param engine: the installed engine.
    @param folder: the folder of the build that the add-on joins.
    @param stage: the folder to make.
    @returns: the build.
    @raises RuntimeToolError: when the stage exists, or the build was made from another engine.
    """
    if os.path.exists(stage):
        raise RuntimeToolError(f"{stage} exists; staging makes the folder")
    record = parse_runtime(read_json(os.path.join(folder, RUNTIME_FILE)), folder)
    if engine_version(engine) != (record["unreal"], record["build"]):
        raise RuntimeToolError(f"{engine} is not Unreal Engine {record['unreal']} (build {record['build']}), from which {folder} was made")
    return OwnBuild(folder, record, {system: description["files"] for system, description in read_descriptions(folder).items()})


def finish_addon(stage: str, system: str, build: OwnBuild, description: Record) -> None:
    """Describe a staged add-on in targets/<system>.json, with an id of its files and of what the description says.

    @param stage: the folder of the add-on's files.
    @param system: what the games run on.
    @param build: the build that the add-on joins.
    @param description: the description without format, build, files, and id.
    @raises RuntimeToolError: when the build's add-on for another system brings a file of this one, which would go with
        the first of the two that a newer one replaces.
    """
    files = [path for path, _, _ in stage_entries(stage)]
    for other, brought in build.addons.items():
        shared = sorted(set(brought).intersection(files)) if other != system else []
        if shared:
            raise RuntimeToolError(f"the add-on for {other} brings {', '.join(shared)} too")
    record = {"format": FORMAT, "build": build.record["build"], **description, "files": files}
    record["id"] = content_digits(stage, files, json_text(record))
    name = description_file(system)
    os.makedirs(os.path.join(stage, os.path.dirname(name)), exist_ok=True)
    write_text_atomic(os.path.join(stage, name), json_text(parse_description(record, system, name)))
    log(f"collected {len(files)} files of the add-on {record['id']}, with which {build.folder} packages games for {system}")


def read_other_build(build: OwnBuild, folder: str) -> Record:
    """Read the runtime.json of the other system's build, whose game program an add-on takes.

    @param build: the build that the add-on joins.
    @param folder: the folder of the other build.
    @returns: the record.
    @raises RuntimeToolError: when the builds differ in their version.
    """
    record = parse_runtime(read_json(os.path.join(folder, RUNTIME_FILE)), folder)
    if [build.record[field] for field in ("version", "unreal", "build")] != [record[field] for field in ("version", "unreal", "build")]:
        raise RuntimeToolError(f"{build.folder} and {folder} hold different versions of the build")
    return record


def addon_settings(build: OwnBuild, source: str) -> Dict[str, str]:
    """List the settings files that an add-on brings from this repository.

    @param build: the build that the add-on joins.
    @param source: the add-on's folder below targets.
    @returns: where each file is, by its path in the build.
    @raises RuntimeToolError: when the build has one of them.
    """
    settings = {f"{selection.ENGINE}/{path}": os.path.join(source, path) for path in selection.files_below(source, "Config")}
    held = sorted(filter(build.holds, settings))
    if held:
        raise RuntimeToolError(f"{build.folder} holds {', '.join(held)} already; an add-on only adds files")
    return settings


def command_stage_windows_addon(args: argparse.Namespace) -> None:
    """Collect the add-on with which the Mac build packages games for Windows, and describe it in targets/windows.json.

    @param args: parsed arguments with engine, mac, windows, source, plugin, and stage.
    """
    mac = start_addon(args.engine, args.mac, args.stage)
    on_windows = read_other_build(mac, args.windows)
    windows_addon.check_shaders(args.mac, args.windows, args.plugin)
    settings = addon_settings(mac, args.source)
    needed = windows_addon.engine_files(args.engine, args.windows, sorted(set(on_windows["gamePlugins"]).difference(mac.record["plugins"])))
    files = {**{path: origin for path, origin in needed.items() if not mac.holds(path)}, **settings}
    # The add-on brings the compiled plugin, whose source is in this repository.
    files.update((f"{windows_addon.PLUGIN_FOLDER}/{path}", os.path.join(args.plugin, path)) for path, _, _ in stage_entries(args.plugin)
                 if path.split("/")[0] not in ("Source", "Intermediate"))
    for path, origin in files.items():
        copy_file(origin, os.path.join(args.stage, path))
    finish_addon(args.stage, windows_addon.SYSTEM, mac, {
        "gamePlugins": on_windows["gamePlugins"],
        # Packaging turns these on in the Mac build's editor. It lacks the others, whose shaders the add-on's plugin declares.
        "shaderPlugins": sorted(set(on_windows["shaderPlugins"]).intersection(mac.record["plugins"])),
        "plugin": windows_addon.PLUGIN,
    })


def command_stage_mac_addon(args: argparse.Namespace) -> None:
    """Collect the add-on with which the Windows build packages games for Macs, and describe it in targets/macos.json.

    @param args: parsed arguments with engine, windows, mac, source, metal, and stage.
    """
    build = start_addon(args.engine, args.windows, args.stage)
    on_mac = read_other_build(build, args.mac)
    mac_addon.check_shaders(args.windows, args.mac)
    mac_addon.check_converters(args.engine, args.windows)
    settings = addon_settings(build, args.source)
    needed = mac_addon.engine_files(args.engine, args.mac)
    files = {**{path: origin for path, origin in needed.items() if not build.holds(path)}, **settings}
    files.update((path, args.metal) for path in mac_addon.METAL_TOOLS)
    for path, origin in files.items():
        copy_file(origin, os.path.join(args.stage, path))
    finish_addon(args.stage, mac_addon.SYSTEM, build, {
        "gamePlugins": on_mac["gamePlugins"],
        # Packaging turns these on in the Windows build's editor, which declares the others' shaders anyway (check_shaders).
        "shaderPlugins": sorted(set(on_mac["shaderPlugins"]).intersection(build.record["plugins"])),
        "metal": mac_addon.METAL,
    })


def command_stage_web_addon(args: argparse.Namespace) -> None:
    """Collect the add-on with which a build packages games for browsers, and describe it in targets/web.json.

    The game program is the same for every build. Its compressed copy stays beside the compiled project's other files,
    since making it takes minutes.

    @param args: parsed arguments with engine, build, game, sdk, node, and stage.
    """
    stage, name = args.stage, GAME + web_addon.SUFFIX
    build = start_addon(args.engine, args.build, stage)
    computer = COMPUTERS[f"{build.record['platform']}-{build.record['arch']}"]
    web_addon.check_sdk(args.engine, args.sdk)
    compiled = os.path.join(args.game, "Binaries", "Wasm", name)
    web_addon.check_shaders(args.build, f"{compiled}.wasm")
    notices = web_addon.notices(args.engine, args.sdk, web_addon.linked_libraries(args.game, name))
    for path, origin in web_addon.engine_files(args.engine, build.record["plugins"], computer).items():
        if not build.holds(path):
            copy_file(origin, os.path.join(stage, path))
    program = os.path.join(stage, web_addon.BINARIES, EPIC_GAME + web_addon.SUFFIX)
    for ending in (".js", ".wasm"):
        copy_file(compiled + ending, program + ending)
    receipt = trim_receipt(engine_receipt(f"{compiled}.target", "Wasm"), stage, build)
    write_unreal_json(f"{program}.target", receipt)
    compiler = web_addon.COMPILERS[computer]
    stand_in = os.path.join(os.path.dirname(os.path.abspath(__file__)), "emscripten-stand-in", compiler)
    copy_file(stand_in, os.path.join(stage, web_addon.SDK, web_addon.SDK_ROOT, compiler))
    copy_file(os.path.join(args.sdk, web_addon.SDK_VERSION), os.path.join(stage, web_addon.SDK, web_addon.SDK_VERSION))
    os.makedirs(os.path.join(stage, os.path.dirname(web_addon.NOTICES)))
    write_text_atomic(os.path.join(stage, web_addon.NOTICES), notices)
    compressed = os.path.join(args.game, "Intermediate", f"{name}.wasm.br")
    if not os.path.exists(compressed) or os.path.getmtime(compressed) < os.path.getmtime(f"{compiled}.wasm"):
        log("compressing the game program for browsers, which takes some minutes")
        web_addon.compress(args.node, f"{compiled}.wasm", compressed)
    packed = f"{program}.wasm.br"
    copy_file(compressed, packed)
    with open(f"{program}.wasm", "rb") as stream:
        sha1 = hashlib.sha1(stream.read()).hexdigest()
    plugins = selection.find_plugins(args.engine)
    # The component has a plugin of its own, which is not among the engine's and declares no shaders.
    with_shaders = shader_plugins(args.engine, [plugins[plugin] for plugin in receipt["BuildPlugins"] if plugin in plugins])
    finish_addon(stage, web_addon.SYSTEM, build, {
        "gamePlugins": sorted(receipt["BuildPlugins"]), "shaderPlugins": sorted(set(with_shaders).intersection(build.record["plugins"])),
        "web": {"sdk": web_addon.SDK, "notices": web_addon.NOTICES, "program": {"sha1": sha1, "packed": os.path.relpath(packed, stage).replace(os.sep, "/")}},
    })


def description_file(system: str) -> str:
    """Name the file that describes the add-on for a system.

    @param system: what the games run on, such as windows.
    @returns: its path below the build's folder.
    """
    return f"targets/{system}.json"


def description_path(folder: str, system: str) -> str:
    """Return the path of the file that describes an add-on in a build.

    @param folder: the build, on Windows maybe an extended path, which takes no forward slashes.
    @param system: system that the add-on packages games for.
    @returns the path.
    """
    return os.path.join(folder, *description_file(system).split("/"))


def read_descriptions(folder: str) -> Dict[str, Record]:
    """Read the descriptions of the add-ons in the folder of a build, or of a staged one.

    @param folder: the folder.
    @returns: each description, by the add-on's system.
    """
    paths = {system: description_path(folder, system) for system in SYSTEM_FIELDS}
    return {system: parse_description(read_json(path), system, path) for system, path in paths.items() if os.path.exists(path)}


def parse_description(value: Any, system: str, where: str) -> Record:
    """Validate the description of an add-on.

    gamePlugins names the plugins that the system's game program holds, and shaderPlugins those of them that packaging
    must turn on. plugin names the editor plugin that cooks for Windows, and metal the folder that stands in for Apple's
    Metal Developer Tools. web names what stands in for Emscripten's SDK, the notices that every game carries, and the
    compressed copy of the game program with the SHA-1 of the program.

    @param value: parsed targets/<system>.json.
    @param system: what the games run on.
    @param where: file description for error messages.
    @returns: the validated description.
    @raises RuntimeToolError: when a field is missing, unknown, or invalid.
    """
    record = require_fields(value, (*DESCRIPTION_FIELDS, SYSTEM_FIELDS[system]), where)
    check_format(record, where)
    require_string(record, "id", where, SOURCE_PATTERN)
    require_string(record, "build", where, BUILD_PATTERN)
    for field in ("gamePlugins", "shaderPlugins", "files"):
        if not isinstance(record[field], list) or not all(isinstance(name, str) and name for name in record[field]):
            raise RuntimeToolError(f"{where}: {field} must be a list of names")
    if system == web_addon.SYSTEM:
        place = f"{where}: web"
        web = require_fields(record["web"], ("sdk", "notices", "program"), place)
        program = require_fields(web["program"], ("sha1", "packed"), f"{place}.program")
        require_string(program, "sha1", f"{place}.program", SHA1_PATTERN)
        named = [f"{require_string(web, 'sdk', place)}/{web_addon.SDK_VERSION}", require_string(web, "notices", place),
                 require_string(program, "packed", f"{place}.program")]
    elif system == mac_addon.SYSTEM:
        folder = require_string(record, "metal", where)
        named = [path.replace(mac_addon.METAL, folder, 1) for path in mac_addon.METAL_TOOLS]
    else:
        named = [require_string(record, "plugin", where)]
    if not set(named).issubset(record["files"]) or not all(is_runtime_path(path) for path in record["files"]):
        raise RuntimeToolError(f"{where}: files must name the add-on's files, with {', '.join(named)}")
    return record


def parse_runtime(value: Any, where: str) -> Record:
    """Validate the contents of runtime.json.

    plugins names the runtime's plugins, runtimePlugins those of them with code that games load, gamePlugins those that
    the game program holds, and shaderPlugins those of gamePlugins that packaging must turn on.

    @param value: parsed runtime.json.
    @param where: file description for error messages.
    @returns: the validated record.
    @raises RuntimeToolError: when a field is missing, unknown, or invalid.
    """
    record = require_fields(value, RUNTIME_FIELDS, where)
    check_format(record, where)
    check_version(require_string(record, "version", where))
    require_string(record, "unreal", where, UNREAL_PATTERN)
    require_string(record, "build", where, BUILD_PATTERN)
    if f"{record['platform']}-{record['arch']}" not in TARGETS:
        raise RuntimeToolError(f"{where}: platform {record['platform']!r} and arch {record['arch']!r} are not supported")
    for field in PLUGIN_LISTS:
        if not isinstance(record[field], list) or not all(isinstance(name, str) and name for name in record[field]):
            raise RuntimeToolError(f"{where}: {field} must be a list of names")
    outside = sorted(set().union(*(record[field] for field in PLUGIN_LISTS[1:])) - set(record["plugins"]))
    if outside:
        raise RuntimeToolError(f"{where}: {', '.join(outside)} must also be in plugins")
    for field in ("runtimePlugins", "gamePlugins"):
        require_creator_plugins(record[field], f"{where}.{field}")
    return record


def parse_file(value: Any, where: str, fields: Tuple[str, ...] = ARTIFACT_FIELDS) -> Record:
    """Validate one downloadable file of a manifest.

    @param value: parsed object.
    @param where: description for error messages.
    @param fields: the object's fields, with url, bytes, and sha256.
    @returns: the object.
    @raises RuntimeToolError: when it is invalid.
    """
    record = require_fields(value, fields, where)
    if not require_string(record, "url", where).startswith("https://"):
        raise RuntimeToolError(f"{where}.url must be an https URL")
    require_count(record, "bytes", where)
    require_string(record, "sha256", where, SHA256_PATTERN)
    return record


def require_count(record: Record, field: str, where: str) -> int:
    """Require a positive integer field.

    @param record: JSON object.
    @param field: field name.
    @param where: description of the object for error messages.
    @returns: the number.
    @raises RuntimeToolError: when it is something else.
    """
    value = record[field]
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise RuntimeToolError(f"{where}.{field} must be a positive integer")
    return value


def parse_parts(record: Record, where: str) -> None:
    """Validate the archives of a build or an add-on in a manifest, with what they unpack to.

    @param record: JSON object with files, bytes, and parts.
    @param where: description of the object for error messages.
    @raises RuntimeToolError: when one is invalid.
    """
    require_count(record, "files", where)
    require_count(record, "bytes", where)
    if not isinstance(record["parts"], list) or not record["parts"]:
        raise RuntimeToolError(f"{where}.parts must list an archive")
    for index, part in enumerate(record["parts"]):
        parse_file(part, f"{where}.parts[{index}]")


def parse_manifest(value: Any, where: str) -> Record:
    """Validate the contents of a manifest.

    @param value: parsed manifest.
    @param where: file description for error messages.
    @returns: the validated manifest.
    @raises RuntimeToolError: when a field is missing, unknown, or invalid.
    """
    manifest = require_fields(value, MANIFEST_FIELDS, where)
    check_format(manifest, where)
    check_version(require_string(manifest, "version", where))
    require_string(manifest, "unreal", where, UNREAL_PATTERN)
    if not isinstance(manifest["artifacts"], dict) or not manifest["artifacts"]:
        raise RuntimeToolError(f"{where}: artifacts must list a platform")
    for key, value_of_key in manifest["artifacts"].items():
        place = f"{where}: artifacts.{key}"
        if ARTIFACT_KEY_PATTERN.match(key) is None:
            raise RuntimeToolError(f"{where}: artifact key {key!r} is not <platform>-<arch>")
        # Older manifests can still be verified or replaced in the release folder. Only a matching inventory
        # permits reusing their engine archives for an updated plugin.
        fields = KEY_FIELDS
        if isinstance(value_of_key, dict) and "creatorDataSha256" in value_of_key:
            require_string(value_of_key, "creatorDataSha256", place, SHA256_PATTERN)
            fields = (*fields, "creatorDataSha256")
        if isinstance(value_of_key, dict) and "targets" in value_of_key:
            fields = (*fields, "targets")
        artifact = require_fields(value_of_key, fields, place)
        require_string(artifact, "build", place, BUILD_PATTERN)
        parse_parts(artifact, place)
        require_string(parse_file(artifact["plugin"], f"{place}.plugin", PLUGIN_FIELDS), "source", f"{place}.plugin", SOURCE_PATTERN)
        for system, value_of_system in artifact.get("targets", {}).items():
            place_of_system = f"{place}.targets.{system}"
            if system not in SYSTEM_FIELDS:
                raise RuntimeToolError(f"{place_of_system}: no add-on is for that system")
            parse_parts(require_fields(value_of_system, ADDON_FIELDS, place_of_system), place_of_system)
            require_string(value_of_system, "id", place_of_system, SOURCE_PATTERN)
    return manifest


def listed_files(artifact: Record) -> List[Record]:
    """List the downloads of one platform.

    @param artifact: the platform's part of a validated manifest.
    @returns: the build's archives, the plugin's, and then those of each add-on.
    """
    return [*artifact["parts"], artifact["plugin"], *(part for addon_of in artifact.get("targets", {}).values() for part in addon_of["parts"])]


def is_runtime_path(path: str) -> bool:
    """Tell whether a path can name a file inside the runtime: relative, '/'-separated, without empty, '.', or '..' parts.

    @param path: candidate path.
    @returns: whether it can.
    """
    return not any(char in path for char in "\\\0:") and all(part not in ("", ".", "..") for part in path.split("/"))


def stage_entries(stage: str) -> List[Tuple[str, int, int]]:
    """List the files of a staged runtime.

    @param stage: the runtime's folder.
    @returns: each file's path, mode in archives, and size, sorted by path.
    @raises RuntimeToolError: when the stage holds a link or another entry that is neither a file nor a folder.
    """
    entries = []
    for directory, folders, names in os.walk(stage):
        for name in folders + names:
            full = os.path.join(directory, name)
            info = os.lstat(full)
            if stat.S_ISREG(info.st_mode):
                entries.append((os.path.relpath(full, stage).replace(os.sep, "/"), 0o755 if info.st_mode & 0o111 else 0o644, info.st_size))
            elif not stat.S_ISDIR(info.st_mode):
                raise RuntimeToolError(f"{full} is not a plain file or folder; a runtime holds no links")
    return sorted(entries)


def split_parts(entries: List[Tuple[str, int, int]], part_bytes: int) -> List[List[Tuple[str, int, int]]]:
    """Divide the runtime's files among archives, so that an interrupted download continues at the next one.

    @param entries: the files in the order of the archives.
    @param part_bytes: how many unpacked bytes one archive holds; a larger file gets one of its own.
    @returns: the files of each archive.
    """
    parts: List[List[Tuple[str, int, int]]] = [[]]
    held = 0
    for entry in entries:
        if parts[-1] and held + entry[2] > part_bytes:
            parts.append([])
            held = 0
        parts[-1].append(entry)
        held += entry[2]
    return parts


def write_part(path: str, directory: str, mtime: int, entries: List[Tuple[str, int, int]]) -> Record:
    """Write one archive of files at their relative paths. Windows uses gzip with the system tar and Mac uses xz.

    @param path: archive path.
    @param directory: the folder that holds the files.
    @param mtime: modification time of every entry.
    @param entries: the files.
    @returns: the archive's size and SHA-256.
    """
    with contextlib.ExitStack() as stack:
        if path.endswith(".tar.gz"):
            output = stack.enter_context(open(path, "wb"))
            compressed = stack.enter_context(gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=mtime, compresslevel=6))
            archive = stack.enter_context(tarfile.open(fileobj=compressed, mode="w", format=tarfile.GNU_FORMAT))
        else:
            archive = stack.enter_context(tarfile.open(path, mode="w:xz", format=tarfile.GNU_FORMAT, preset=6))
        for name, mode, size in entries:
            entry = tarfile.TarInfo(name)
            entry.size, entry.mode, entry.mtime = size, mode, mtime
            with open(os.path.join(directory, *name.split("/")), "rb") as stream:
                archive.addfile(entry, stream)
    return {"bytes": os.path.getsize(path), "sha256": sha256_file(path)}


def write_parts(jobs: List[Tuple[str, str, int, List[Tuple[str, int, int]]]]) -> List[Record]:
    """Write several archives at once, each in a process of its own.

    @param jobs: the arguments of write_part for each archive.
    @returns: what write_part returns, in the same order.
    """
    with concurrent.futures.ProcessPoolExecutor() as pool:
        return list(pool.map(write_part, *zip(*jobs)))


def manifest_name(source: str) -> str:
    """Name the manifest of the runtime with the plugin compiled from one source.

    Each version of WASD Engine pins the manifest with the plugin of its own source, so a release of the runtime holds
    one manifest per source, which all list the same archives of the runtime.

    @param source: the 16 digits that name the plugin's source.
    @returns: the file name.
    """
    return f"manifest-{source}.json"


def release_url(downloads: str, tag: str) -> str:
    """Name the address of a release's files.

    @param downloads: the address of the downloads of all releases of a GitHub repository.
    @param tag: the release's tag.
    @returns: the address, to which a slash and a file's name are added.
    @raises RuntimeToolError: on a tag that cannot be part of an address as it is.
    """
    if TAG_PATTERN.match(tag) is None:
        raise RuntimeToolError(f"invalid --release {tag!r}: use the tag of a release")
    return f"{downloads}/{tag}"


def release_notes(manifest: Record, release: str) -> str:
    """Write the notes of a release, with the disclosure that Epic's agreement asks of a fork's release notes.

    @param manifest: validated manifest, which may also list files of an earlier release.
    @param release: the address of the release's files, as release_url returns it.
    @returns: Markdown text, which describes only what this release holds.
    """
    def held(entry: Record) -> bool:
        return bool(entry["url"].rsplit("/", 1)[0] == release)

    unreal, version, artifacts = manifest["unreal"], manifest["version"], manifest["artifacts"]
    first = next(iter(artifacts.values()))
    fork = f"WASD Engine's own build of Unreal Engine {unreal} is a fork of Unreal Engine that WASD Engine maintains independently of Epic Games."
    downloads = "WASD Engine downloads these files itself once the user picked Unreal Engine and accepted Epic's license."
    if held(first["parts"][0]):
        archives = "the archives"
        builds = ", ".join(f"{key} {artifact['build']}" for key, artifact in artifacts.items())
        about = (
            f"# Unreal Engine {unreal} for WASD Engine ({version})\n\n"
            f"{fork} It holds the parts of Epic's Unreal Engine {unreal} (build {builds}) that WASD Engine uses to make, run, and "
            "package games made with Blueprints, MetaHuman Creator and its Core Data, a game program compiled from Epic's source, "
            f"and WASD Engine's plugin compiled for it. {downloads}\n\n"
        )
    else:
        archives = "the build's archives"
        address, _, tag, _ = first["parts"][0]["url"].rsplit("/", 3)
        plugin = " It holds WASD Engine's plugin, compiled for the build." if held(first["plugin"]) else ""
        about = (
            f"# More for WASD Engine's build of Unreal Engine {unreal} ({version})\n\n"
            f"{fork} The build is in the release [{tag}]({address}/tag/{tag}), and this release adds to it.{plugin} {downloads}\n\n"
        )
    addon_notes = "".join(
        f"An add-on for {COMPUTER_TITLES[key]} holds what packaging games for {title} takes there: {content}. WASD Engine downloads it "
        "together with the build.\n\n"
        for key in TARGETS for system, (title, content) in ADDON_NOTES.items()
        for target in [artifacts.get(key, {}).get("targets", {}).get(system)] if target is not None and held(target["parts"][0])
    )
    return (
        f"{about}{addon_notes}"
        f"Unreal Engine is licensed under the Unreal Engine End User License Agreement, {EPIC_LICENSE_URL}, of which LICENSE.md in "
        f"{archives} is a copy. Downloading or using these files means agreeing to it. Games packaged with this build contain Unreal "
        "Engine, and Epic's agreement, including its royalties, applies to them.\n\n"
        "WASD Engine uses Unreal® Engine. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere. "
        f"Unreal® Engine, Copyright 1998 - {time.gmtime().tm_year}, Epic Games, Inc. All rights reserved.\n"
    )


def command_package(args: argparse.Namespace) -> None:
    """Pack a staged runtime and WASD Engine's compiled plugin, and list both in manifest-<source>.json.

    With parts_from, the runtime's archives are those that an earlier manifest of the same runtime lists, in the same
    folder, and only the plugin is packed. The folder also receives RELEASE-NOTES.md for the release's description.

    @param args: parsed arguments with stage, plugin, source, out, repository, release, part_bytes, and parts_from.
    """
    if REPOSITORY_PATTERN.match(args.repository) is None:
        raise RuntimeToolError(f"invalid --repository {args.repository!r}: use owner/name")
    if SOURCE_PATTERN.match(args.source) is None:
        raise RuntimeToolError(f"invalid --source {args.source!r}: pass the 16 digits that name the plugin's source")
    record = parse_runtime(read_json(os.path.join(args.stage, RUNTIME_FILE)), RUNTIME_FILE)
    key = f"{record['platform']}-{record['arch']}"
    creator = creator_inventory(args.stage, key)
    if key == windows.KEY:
        windows.check_stage(args.stage)
        windows.check_plugin(args.plugin)
    else:
        for module in ("WasdEngine", "WasdEngineStart", "WasdMetaHumanSignIn"):
            binary = os.path.join(args.plugin, "Binaries", "Mac", f"libUnrealEditor-{module}.dylib")
            if not os.path.isfile(binary) or not os.path.getsize(binary):
                raise RuntimeToolError(f"missing editor module {binary}")
    extension = EXTENSIONS[key]
    release = release_url(f"https://github.com/{args.repository}/releases/download", args.release or f"unreal-{record['version']}")
    mtime = archive_mtime()
    plugin_name = f"unreal-{record['version']}-{key}-plugin-{args.source}.{extension}"
    plugin_job = (os.path.join(args.out, plugin_name), args.plugin, mtime, stage_entries(args.plugin))
    os.makedirs(args.out, exist_ok=True)
    if args.parts_from is None:
        entries = stage_entries(args.stage)
        parts = split_parts(entries, args.part_bytes)
        names = [f"unreal-{record['version']}-{key}.{index + 1}.{extension}" for index in range(len(parts))]
        log(f"packing {len(entries)} files into {len(parts)} archives")
        *written, plugin = write_parts([*((os.path.join(args.out, name), args.stage, mtime, part) for name, part in zip(names, parts)), plugin_job])
        runtime = {
            "build": record["build"], "files": len(entries), "bytes": sum(size for _, _, size in entries),
            "parts": [{"url": f"{release}/{name}", **part} for name, part in zip(names, written)],
        }
    else:
        earlier = parse_manifest(read_json(args.parts_from), args.parts_from)
        artifact = earlier["artifacts"].get(key)
        if (earlier["version"], earlier["unreal"]) != (record["version"], record["unreal"]) or artifact is None or artifact["build"] != record["build"]:
            raise RuntimeToolError(f"{args.parts_from} lists no archives of runtime {record['version']} for {key}")
        if artifact.get("creatorDataSha256") != creator:
            raise RuntimeToolError(f"{args.parts_from} lacks matching MetaHuman Creator Core Data. Pack again without --parts-from.")
        check_files(earlier, key, args.out)
        plugin, = write_parts([plugin_job])
        runtime = {field: artifact[field] for field in (*KEY_FIELDS, "targets") if field != "plugin" and field in artifact}
    manifest = {
        "format": FORMAT, "version": record["version"], "unreal": record["unreal"],
        "artifacts": {key: {**runtime, "creatorDataSha256": creator, "plugin": {"source": args.source, "url": f"{release}/{plugin_name}", **plugin}}},
    }
    path = os.path.join(args.out, manifest_name(args.source))
    if os.path.exists(path):
        other = parse_manifest(read_json(path), path)
        if (other["version"], other["unreal"]) == (manifest["version"], manifest["unreal"]):
            manifest["artifacts"] = {**other["artifacts"], **manifest["artifacts"]}
    write_text_atomic(path, json_text(parse_manifest(manifest, path)))
    write_text_atomic(os.path.join(args.out, "RELEASE-NOTES.md"), release_notes(manifest, release))
    total = sum(part["bytes"] for part in runtime["parts"]) + plugin["bytes"]
    log(f"{path}: {total / 1e9:.2f} GB to download, {runtime['bytes'] / 1e9:.2f} GB unpacked; its SHA-256 is {sha256_file(path)}")


def command_package_addon(args: argparse.Namespace) -> None:
    """Pack a staged add-on beside the archives of a release, and list it in a new manifest there, whose path it prints.

    The release's own manifest stays as it is, since versions of WASD Engine that are out pin it by its SHA-256. The new
    one is named after the ids of all add-ons that it lists. RELEASE-NOTES.md then describes the release that gets the
    add-on.

    @param args: parsed arguments with stage, manifest, target, release, and part_bytes.
    """
    manifest = parse_manifest(read_json(args.manifest), args.manifest)
    artifact = manifest["artifacts"].get(args.target)
    descriptions = read_descriptions(args.stage)
    if len(descriptions) != 1:
        raise RuntimeToolError(f"{args.stage} must hold one staged add-on, found {len(descriptions)}")
    (system, description), = descriptions.items()
    if artifact is None or artifact["build"] != description["build"]:
        raise RuntimeToolError(f"{args.manifest} lists no build for {args.target} that {args.stage} was made for")
    folder = os.path.dirname(os.path.abspath(args.manifest))
    entries = stage_entries(args.stage)
    parts = split_parts(entries, args.part_bytes)
    names = [f"unreal-{manifest['version']}-{args.target}-{system}-games-{description['id']}.{index + 1}.{EXTENSIONS[args.target]}" for index in range(len(parts))]
    mtime = archive_mtime()
    log(f"packing {len(entries)} files into {len(parts)} archives")
    written = write_parts([(os.path.join(folder, name), args.stage, mtime, part) for name, part in zip(names, parts)])
    downloads, tag, _ = artifact["plugin"]["url"].rsplit("/", 2)
    release = release_url(downloads, args.release or tag)
    record = {
        "id": description["id"], "files": len(entries), "bytes": sum(size for _, _, size in entries),
        "parts": [{"url": f"{release}/{name}", **part} for name, part in zip(names, written)],
    }
    artifact["targets"] = {**artifact.get("targets", {}), system: record}
    listed = [manifest["artifacts"].get(key, {}).get("targets", {}) for key in TARGETS]
    ids = "-".join(targets[name]["id"] for targets in listed for name in sorted(targets))
    path = os.path.join(folder, f"manifest-{artifact['plugin']['source']}-{ids}.json")
    write_text_atomic(path, json_text(parse_manifest(manifest, path)))
    write_text_atomic(os.path.join(folder, "RELEASE-NOTES.md"), release_notes(manifest, release))
    total = sum(part["bytes"] for part in record["parts"])
    log(f"{path}: the add-on takes {total / 1e6:.0f} MB to download, {record['bytes'] / 1e6:.0f} MB unpacked; the manifest's SHA-256 is {sha256_file(path)}")
    print(path)


def unpack_part(path: str, directory: str) -> int:
    """Unpack one archive, refusing anything but plain files inside the runtime that no other archive brought.

    @param path: archive path.
    @param directory: the folder that receives the files.
    @returns: the number of files.
    @raises RuntimeToolError: on another kind of entry, a path outside the runtime, or a repeated one.
    """
    count = 0
    with tarfile.open(path, mode="r:gz" if path.endswith(".tar.gz") else "r:xz") as archive:
        for entry in archive:
            target = os.path.join(directory, *entry.name.split("/"))
            if not entry.isfile() or not is_runtime_path(entry.name) or os.path.lexists(target):
                raise RuntimeToolError(f"{path}: entry {entry.name!r} is not a uniquely named plain file inside the runtime")
            os.makedirs(os.path.dirname(target), exist_ok=True)
            source = archive.extractfile(entry)
            assert source is not None
            with source, open(target, "xb") as sink:
                shutil.copyfileobj(source, sink, COPY_CHUNK_BYTES)
            os.chmod(target, 0o755 if entry.mode & 0o111 else 0o644)
            count += 1
    return count


def check_files(manifest: Record, key: str, folder: str) -> List[str]:
    """Require a folder to hold the archives that a manifest lists for one platform.

    @param manifest: validated manifest.
    @param key: the platform, such as darwin-arm64.
    @param folder: the folder of the archives.
    @returns: the paths of the archives, in the order of listed_files.
    @raises RuntimeToolError: when one is missing or differs.
    """
    if key not in manifest["artifacts"]:
        raise RuntimeToolError(f"the manifest lists no runtime for {key}")
    paths = []
    for entry in listed_files(manifest["artifacts"][key]):
        name = entry["url"].rsplit("/", 1)[1]
        if not is_runtime_path(name):
            raise RuntimeToolError(f"invalid archive name {name!r}")
        path = os.path.join(folder, name)
        if not os.path.isfile(path) or os.path.getsize(path) != entry["bytes"] or sha256_file(path) != entry["sha256"]:
            raise RuntimeToolError(f"{path} is missing or does not match the size and SHA-256 that the manifest lists")
        paths.append(path)
    return paths


def replace_directory(staging: str, target: str) -> None:
    """Move a complete directory into place, replacing an existing target, as runtime_archive.replace_directory does.

    The previous target is renamed aside first, then deleted after the move, or renamed back when the move fails: a
    deletion in place that stopped halfway would leave a runtime.json beside missing files.

    @param staging: complete directory on the same file system as target.
    @param target: destination path.
    @raises RuntimeToolError: when the previous target cannot be moved aside or the move fails.
    """
    previous = None
    try:
        if os.path.lexists(target):
            previous = tempfile.mkdtemp(prefix=f".{os.path.basename(target)}.previous-", dir=os.path.dirname(target))
            os.rmdir(previous)
            os.rename(target, previous)
        try:
            os.rename(staging, target)
        except OSError:
            if previous is not None:
                os.rename(previous, target)
                previous = None
            raise
    except OSError as error:
        raise RuntimeToolError(f"cannot replace {target}: {error.strerror}") from error
    if previous is not None:
        if os.path.isdir(previous) and not os.path.islink(previous):
            shutil.rmtree(previous)
        else:
            os.unlink(previous)


def command_install(args: argparse.Namespace) -> None:
    """Install the archives that a manifest lists as <root>/<platform>-<arch>/, checked, through one rename.

    The compiled plugin goes to WasdEngine-<source>/ inside it, beside Engine/, where WASD Engine looks for the plugin
    of its own source, and the files of the add-ons join those of the build. Prints the installed folder on stdout.

    @param args: parsed arguments with manifest, target, and root.
    """
    manifest = parse_manifest(read_json(args.manifest), args.manifest)
    archives = iter(check_files(manifest, args.target, os.path.dirname(os.path.abspath(args.manifest))))
    artifact = manifest["artifacts"][args.target]
    parts, plugin = [next(archives) for _ in artifact["parts"]], next(archives)
    # Below a source checkout, files of the build have longer paths than Windows opens without its prefix.
    root = windows.long_path(args.root)
    os.makedirs(root, exist_ok=True)
    staging = tempfile.mkdtemp(prefix=f".{args.target}.install-", dir=root)
    try:
        count = sum(unpack_part(path, staging) for path in parts)
        if count != artifact["files"]:
            raise RuntimeToolError(f"the archives hold {count} files, not the {artifact['files']} that the manifest lists")
        record = parse_runtime(read_json(os.path.join(staging, RUNTIME_FILE)), RUNTIME_FILE)
        if record["version"] != manifest["version"]:
            raise RuntimeToolError(f"the archives hold runtime {record['version']}, not {manifest['version']}")
        if f"{record['platform']}-{record['arch']}" != args.target or record["build"] != artifact["build"] or record["unreal"] != manifest["unreal"]:
            raise RuntimeToolError("the unpacked Unreal build differs from the target in the manifest")
        if creator_inventory(staging, args.target) != artifact.get("creatorDataSha256"):
            raise RuntimeToolError("the unpacked MetaHuman Creator Core Data differs from the manifest")
        plugin_root = os.path.join(staging, PLUGIN_FOLDER + artifact["plugin"]["source"])
        unpack_part(plugin, plugin_root)
        if args.target == windows.KEY:
            windows.check_stage(staging)
            windows.check_plugin(plugin_root)
        for system, addon_of in artifact.get("targets", {}).items():
            count = sum(unpack_part(next(archives), staging) for _ in addon_of["parts"])
            description = parse_description(read_json(description_path(staging, system)), system, description_file(system))
            if count != addon_of["files"] or (description["id"], description["build"]) != (addon_of["id"], artifact["build"]):
                raise RuntimeToolError(f"the unpacked add-on for {system} differs from the manifest")
        os.chmod(staging, 0o755)
        replace_directory(staging, os.path.join(root, args.target))
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    print(os.path.join(args.root, args.target))


def command_verify(args: argparse.Namespace) -> None:
    """Check that a folder holds exactly the archives that a manifest lists.

    @param args: parsed arguments with manifest.
    """
    manifest = parse_manifest(read_json(args.manifest), args.manifest)
    folder = os.path.dirname(os.path.abspath(args.manifest))
    listed = {os.path.basename(path) for key in manifest["artifacts"] for path in check_files(manifest, key, folder)}
    # The plugins of other sources and the add-ons, which their own manifests list, may lie beside the archives.
    unlisted = sorted(name for name in os.listdir(folder) if name.startswith("unreal-") and name.endswith((".tar.xz", ".tar.gz"))
                      and "-plugin-" not in name and "-games-" not in name and name not in listed)
    if unlisted:
        raise RuntimeToolError(f"{folder} holds archives that the manifest does not list: {', '.join(unlisted)}")
    log(f"{args.manifest}: {len(listed)} archives match")


def command_merge(args: argparse.Namespace) -> None:
    """Verify matching per-platform releases and copy them into one new folder for a shared manifest pin."""
    out = Path(args.out)
    if out.exists():
        raise RuntimeToolError(f"{out} exists. Use a new directory for the combined release.")
    artifacts: Dict[str, Record] = {}
    files: Dict[str, Path] = {}
    version = unreal = source = downloads = release = None
    for path in args.manifest:
        manifest = parse_manifest(read_json(path), path)
        for key, artifact in manifest["artifacts"].items():
            if key not in TARGETS or key in artifacts:
                raise RuntimeToolError(f"{path} repeats or does not support {key}")
            if "creatorDataSha256" not in artifact:
                raise RuntimeToolError(f"{path} lacks the Creator inventory for {key}")
            if not artifacts:
                version, unreal, source = manifest["version"], manifest["unreal"], artifact["plugin"]["source"]
                downloads, release, _ = artifact["plugin"]["url"].rsplit("/", 2)
            if (manifest["version"], manifest["unreal"], artifact["plugin"]["source"]) != (version, unreal, source):
                raise RuntimeToolError("merge requires the same version, Unreal release and plugin source for every platform")
            artifacts[key] = artifact
            for part in listed_files(artifact):
                address, _, name = part["url"].rsplit("/", 2)
                if address != downloads or name in files or not name.startswith(f"unreal-{version}-{key}") or not is_runtime_path(name):
                    raise RuntimeToolError(f"{path} has an invalid or duplicate archive name or a different release location")
                files[name] = Path(path).parent / name
    if set(artifacts) != set(TARGETS) or source is None or downloads is None or release is None:
        raise RuntimeToolError("merge requires both darwin-arm64 and win32-x64")
    combined = {"format": FORMAT, "version": version, "unreal": unreal, "artifacts": {key: artifacts[key] for key in TARGETS}}
    out.parent.mkdir(parents=True, exist_ok=True)
    name = manifest_name(source)
    with tempfile.TemporaryDirectory(prefix=".merge-", dir=out.parent) as work:
        staging = Path(work, "release")
        staging.mkdir()
        for filename, original in files.items():
            shutil.copyfile(original, staging / filename)
        write_text_atomic(str(staging / name), json_text(combined))
        write_text_atomic(str(staging / "RELEASE-NOTES.md"), release_notes(combined, release_url(downloads, release)))
        command_verify(argparse.Namespace(manifest=str(staging / name)))
        staging.rename(out)
    log(f"{out / name}: SHA-256 {sha256_file(str(out / name))}")


def build_parser() -> argparse.ArgumentParser:
    """Describe the command line.

    @returns: the parser, whose commands set ``run``.
    """
    parser = argparse.ArgumentParser(prog="runtime.py", description="WASD Engine's Unreal runtime")
    commands = parser.add_subparsers(dest="command", required=True)

    source = commands.add_parser("source", help="copy WASD Engine's plugin as its package ships it and print the digits of its source")
    source.add_argument("--plugin", required=True, help="packages/gamedev/unreal/plugin")
    source.add_argument("--copy", required=True, help="the folder to make")
    source.set_defaults(run=command_source)

    creator = commands.add_parser("check-creator", help="check for MetaHuman Creator and Core Data before compiling")
    creator.add_argument("--engine", required=True, help="the installed engine, the folder that holds Engine")
    creator.add_argument("--target", choices=TARGETS, default=MAC)
    creator.set_defaults(run=lambda args: creator_inventory(args.engine, args.target))

    stage = commands.add_parser("stage", help="copy the runtime's files out of an installed Unreal Engine")
    stage.add_argument("--engine", required=True, help="the installed engine, the folder that holds Engine")
    stage.add_argument("--game", required=True, help="the compiled project of the game program")
    stage.add_argument("--plugin", required=True, help="WASD Engine's WasdEngine.uplugin")
    stage.add_argument("--stage", required=True, help="the folder to make")
    stage.add_argument("--version", required=True, help="the runtime's version")
    stage.add_argument("--target", choices=TARGETS, default=MAC)
    stage.add_argument("--crt", default="", help="x64 Microsoft.VC14*.CRT folder for Windows, defaults to VCToolsRedistDir/x64/Microsoft.VC14*.CRT")
    stage.set_defaults(run=command_stage)

    package = commands.add_parser("package", help="pack a staged runtime and the compiled plugin")
    package.add_argument("--stage", required=True, help="the staged runtime")
    package.add_argument("--plugin", required=True, help="the folder of the compiled plugin")
    package.add_argument("--source", required=True, help="the 16 digits that name the plugin's source")
    package.add_argument("--out", required=True, help="the folder of the archives and the manifest")
    package.add_argument("--repository", required=True, help="the GitHub repository, as owner/name, whose release holds the archives")
    package.add_argument("--release", help="the tag of the release that gets what is packed now, unreal-<version> unless passed; a published release takes no more files")
    package.add_argument("--part-bytes", type=int, default=1 << 30, help="unpacked bytes per archive")
    package.add_argument("--parts-from", help="an earlier manifest in --out whose archives of the same runtime to list instead of packing the runtime again")
    package.set_defaults(run=command_package)

    stage_windows = commands.add_parser("stage-windows-addon", help="collect what the Mac build needs to package games for Windows")
    stage_windows.add_argument("--mac", required=True, help="the installed Mac build")
    stage_windows.add_argument("--windows", required=True, help="the installed Windows build of the same version")
    stage_windows.add_argument("--source", required=True, help="targets/windows")
    stage_windows.add_argument("--plugin", required=True, help="the folder of its compiled plugin")
    stage_windows.set_defaults(run=command_stage_windows_addon)

    stage_mac = commands.add_parser("stage-mac-addon", help="collect what the Windows build needs to package games for Macs")
    stage_mac.add_argument("--windows", required=True, help="the installed Windows build")
    stage_mac.add_argument("--mac", required=True, help="the installed Mac build of the same version")
    stage_mac.add_argument("--source", required=True, help="targets/macos")
    stage_mac.add_argument("--metal", required=True, help="the compiled program that answers for Apple's Metal Developer Tools")
    stage_mac.set_defaults(run=command_stage_mac_addon)

    stage_web = commands.add_parser("stage-web-addon", help="collect what a build needs to package games for browsers")
    stage_web.add_argument("--build", required=True, help="the installed build for macOS or Windows")
    stage_web.add_argument("--game", required=True, help="the compiled project of the game program for browsers")
    stage_web.add_argument("--sdk", required=True, help="Emscripten's SDK, with which it was compiled")
    stage_web.add_argument("--node", default="node", help="the program of Node.js, which compresses the game program")
    stage_web.set_defaults(run=command_stage_web_addon)

    for stage_addon in (stage_windows, stage_mac, stage_web):
        stage_addon.add_argument("--engine", required=True, help="the installed engine on this Mac, the folder that holds Engine")
        stage_addon.add_argument("--stage", required=True, help="the folder to make")

    package_addon = commands.add_parser("package-addon", help="pack a staged add-on beside the archives of a release")
    package_addon.add_argument("--stage", required=True, help="the staged add-on")
    package_addon.add_argument("--manifest", required=True, help="the release's manifest, beside its archives")
    package_addon.add_argument("--target", choices=TARGETS, default=MAC, help="the build that the add-on joins")
    package_addon.add_argument("--release", help="the tag of the release that gets the add-on, that of the plugin unless passed; a published release takes no more files")
    package_addon.add_argument("--part-bytes", type=int, default=1 << 28, help="unpacked bytes per archive")
    package_addon.set_defaults(run=command_package_addon)

    install = commands.add_parser("install", help="install packed archives for a source checkout")
    install.add_argument("--manifest", required=True, help="manifest-<source>.json beside the archives")
    install.add_argument("--target", required=True, choices=TARGETS)
    install.add_argument("--root", required=True, help="the folder that receives <platform>-<arch>/")
    install.set_defaults(run=command_install)

    merge = commands.add_parser("merge", help="combine the checked Windows and Mac releases under one manifest")
    merge.add_argument("--manifest", required=True, action="append", help="one manifest per platform, each beside its archives")
    merge.add_argument("--out", required=True, help="a new release directory")
    merge.set_defaults(run=command_merge)

    verify = commands.add_parser("verify", help="check archives against a manifest")
    verify.add_argument("--manifest", required=True, help="manifest-<source>.json beside the archives")
    verify.set_defaults(run=command_verify)
    return parser


main = functools.partial(run, build_parser())

if __name__ == "__main__":
    sys.exit(main())
