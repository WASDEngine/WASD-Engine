"""What the builds for macOS and Windows lack for packaging games for browsers, which an add-on for each brings (BUILD.md).

The add-on holds the build's game program compiled for browsers, with its copy in Brotli's compression, and what
Unreal's packaging reads of Epic's component for browsers, which the Epic Games Launcher installs as platform_Wasm.
emscripten-stand-in in this folder answers for Emscripten's SDK.
"""

from __future__ import annotations

import os
import re
import subprocess
from typing import Collection, Dict, List

import selection
from runtime_archive import RuntimeToolError
from shaders import undeclared_shaders

# What the add-on's files, its description, and its archives call the system.
SYSTEM = "web"
PLATFORM = f"{selection.ENGINE}/Platforms/Wasm"
BINARIES = f"{selection.ENGINE}/Binaries/Wasm"
# The end of the game program's name.
SUFFIX = "-Wasm-Shipping"
# What packaging reads of the component: its settings, shaders, and page, and which version of Emscripten it takes.
EMSCRIPTEN_VERSION = f"{PLATFORM}/Build/EmscriptenVersion.txt"
READ = (*(f"{PLATFORM}/{name}" for name in ("Config", "Content", "Shaders", "Build/Template")), EMSCRIPTEN_VERSION)
SCRIPTS = f"{PLATFORM}/Binaries/DotNET/AutomationTool/AutomationScripts"
SCRIPT_RECORD = f"{selection.SCRIPT_RECORDS}/Wasm.Automation.json"
# The end of the names of the descriptors with which the component adds browsers to one of the engine's plugins.
EXTENSION = "_Wasm"
# The add-on's own files: what stands in for the SDK, and the notices that every game must carry.
SDK = "EmscriptenStandIn"
SDK_ROOT = "upstream/emscripten"
SDK_VERSION = f"{SDK_ROOT}/emscripten-version.txt"
# What stands in for the SDK's compiler, by Unreal's name of the computer that packages the game.
COMPILERS = {"Mac": "em++", "Win64": "em++.bat"}
NOTICES = f"targets/{SYSTEM}/NOTICES.txt"

LICENSES = f"{selection.ENGINE}/Source/ThirdParty/Licenses"
WEBGPU = f"{PLATFORM}/Build/ThirdParty/emdawnwebgpu"
# The software of others in every game program for browsers, as the component's Docs/THIRD-PARTY.md lists it, with the
# files that hold its notices, below the engine or the SDK.
ENGINE_NOTICES = {"emdawnwebgpu": (f"{WEBGPU}/webgpu_cpp/LICENSE", f"{WEBGPU}/webgpu/src/LICENSE")}
SDK_NOTICES = {
    "Emscripten": f"{SDK_ROOT}/LICENSE", "musl": f"{SDK_ROOT}/system/lib/libc/musl/COPYRIGHT",
    **{name: f"{SDK_ROOT}/system/lib/{folder}/LICENSE.TXT" for name, folder in (("libc++", "libcxx"), ("libc++abi", "libcxxabi"), ("compiler-rt", "compiler-rt"))},
}
# The libraries that the game program links: those of others with their name and notices, and Epic's own, which its
# agreement covers.
LIBRARIES = {
    "libBLAKE3.a": ("BLAKE3", f"{LICENSES}/Blake3_License.txt"),
    "libFreeType2.a": ("FreeType", f"{LICENSES}/Freetype2.14.1_License.TXT"),
    "liblibOpus.a": ("Opus", f"{LICENSES}/Opus_License.txt"),
    "liblibPNG.a": ("libpng", f"{LICENSES}/libPNG_v1.6.44_License.txt"),
    "libz.a": ("zlib", f"{LICENSES}/Zlib_License.txt"),
}
EPIC_LIBRARIES = {"libBinkAudio.a", "libBinkUnrealWasm64.a", "libOodleData.a", "libOodleNetStub.a", "libradaudio_decoder_wasm64.a"}
LIBRARY = re.compile(r"[^/\\\"\s]+\.a(?=[\"\s]|\Z)")
# Compresses a file as Unreal's packaging does, in Brotli's best quality.
COMPRESS = """
const { readFileSync, writeFileSync } = require('node:fs')
const { brotliCompressSync, constants } = require('node:zlib')
const data = readFileSync(process.argv[1])
const params = { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: data.length }
writeFileSync(process.argv[2], brotliCompressSync(data, { params }))
"""


def engine_files(engine: str, plugins: Collection[str], computer: str) -> Dict[str, str]:
    """List the files of Epic's component that packaging games for browsers takes.

    The component that the Launcher installs on a Mac holds its scripts' libraries for Windows too.

    @param engine: the installed engine, with the component.
    @param plugins: the names of the build's plugins.
    @param computer: Unreal's name of the computer that packages the games, Mac or Win64.
    @returns: where each file is, by its path in the build.
    """
    files = {path for name in READ for path in selection.files_below(engine, name)}
    for path in selection.files_below(engine, f"{PLATFORM}/Plugins"):
        name, ending = os.path.splitext(os.path.basename(path))
        # Unreal refuses the descriptor that extends a plugin where the plugin is missing.
        if ending == ".uplugin" and (not name.endswith(EXTENSION) or name[:-len(EXTENSION)] in plugins):
            files.add(path)
    files.update(path for path in selection.files_below(engine, SCRIPTS) if not selection.matches(path, selection.SCRIPTS_UNUSED[computer]))
    files.add(SCRIPT_RECORD)
    return {path: os.path.join(engine, path) for path in files}


def check_sdk(engine: str, sdk: str) -> None:
    """Check that an SDK of Emscripten has the version that Epic's component takes, for which the stand-in answers.

    @param engine: the installed engine, with the component.
    @param sdk: the SDK's folder.
    @raises RuntimeToolError: when the component is missing, or the SDK is of another version.
    """
    if not os.path.isfile(os.path.join(engine, EMSCRIPTEN_VERSION)):
        raise RuntimeToolError(f"{engine} lacks Epic's component for browsers; add platform_Wasm in the Epic Games Launcher")
    needed, found = (read_text(path).strip().strip('"') for path in (os.path.join(engine, EMSCRIPTEN_VERSION), os.path.join(sdk, SDK_VERSION)))
    if found != needed:
        raise RuntimeToolError(f"{sdk} holds Emscripten {found}; the engine takes {needed}")


def check_shaders(build: str, program: str) -> None:
    """Check that games cooked with a build get every shader of the game program for browsers.

    @param build: the build's folder.
    @param program: the game program.
    @raises RuntimeToolError: when the program has one that the build's editor does not declare.
    """
    missing = undeclared_shaders(program, (os.path.join(build, selection.ENGINE),))
    if missing:
        raise RuntimeToolError(f"the editor in {build} does not declare the browser game's shaders of {', '.join(missing)}")


def compress(node: str, file: str, packed: str) -> None:
    """Compress a file with Brotli, which takes minutes for the game program.

    @param node: the program of Node.js, which has Brotli.
    @param file: the file.
    @param packed: the copy's path.
    @raises RuntimeToolError: when the program fails.
    """
    result = subprocess.run([node, "-e", COMPRESS, file, packed], capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeToolError(f"{node} could not compress {file}: {result.stderr.strip()}")


def read_text(path: str) -> str:
    """Read a text file.

    @param path: file path.
    @returns: its text, in which U+FFFD stands for what is not UTF-8.
    """
    with open(path, encoding="utf-8", errors="replace") as stream:
        return stream.read()


def linked_libraries(game: str, name: str) -> List[str]:
    """List the libraries that Unreal's build tool handed to the linker for the game program.

    @param game: the folder of the game program's compiled project.
    @param name: the program's name without its ending.
    @returns: their file names, sorted.
    @raises RuntimeToolError: when the folder does not hold one list of the linker's inputs.
    """
    file = f"{name}.js.rsp"
    lists = [os.path.join(directory, file) for directory, _, names in os.walk(os.path.join(game, "Intermediate")) if file in names]
    if len(lists) != 1:
        raise RuntimeToolError(f"{game} must hold one {file}, which lists what the linker took; it holds {len(lists)}")
    return sorted(set(LIBRARY.findall(read_text(lists[0]))))


def notices(engine: str, sdk: str, libraries: List[str]) -> str:
    """Write the notices of the software of others in the game program, which every game must carry.

    @param engine: the installed engine, with the component.
    @param sdk: Emscripten's SDK, which compiled the program.
    @param libraries: the libraries that the program links.
    @returns: the text, which follows the notice that Unreal puts into every game.
    @raises RuntimeToolError: when the program links a library that this file does not name.
    """
    unknown = sorted(set(libraries).difference(LIBRARIES, EPIC_LIBRARIES))
    if unknown:
        raise RuntimeToolError(f"the game program for browsers links {', '.join(unknown)}; name whose software it is in web_addon.py, with its notices")
    texts = [
        *((name, os.path.join(engine, file)) for name, files in ENGINE_NOTICES.items() for file in files),
        *((name, os.path.join(sdk, file)) for name, file in SDK_NOTICES.items()),
        *((LIBRARIES[library][0], os.path.join(engine, LIBRARIES[library][1])) for library in libraries if library in LIBRARIES),
    ]
    line = "=" * 80
    return "\n\nThis game also holds this software, each under its own license:\n\n" + "\n".join(
        f"{line}\n{name}\n{line}\n\n{read_text(path).strip()}\n" for name, path in texts)
