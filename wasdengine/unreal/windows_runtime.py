"""Windows files required by the Unreal runtime and its precompiled game targets."""

from __future__ import annotations

import ntpath
import os
import shutil
import struct
from pathlib import Path
from typing import Any, Dict, List

import selection
from runtime_archive import PE_MACHINE_X64, RuntimeToolError, pe_layout

KEY = "win32-x64"
BINARIES = selection.WIN_BINARIES
CREATOR_LIBRARIES = (
    "Engine/Plugins/MetaHuman/MetaHumanCharacter/Binaries/Win64/UnrealEditor-MetaHumanCharacterEditor.dll",
    f"{BINARIES}/EOSSDK-Win64-Shipping.dll",
)
SUFFIXES = {"Development": "", "Shipping": "-Win64-Shipping"}
# The redistributable CRT is installed beside the programs that use it. No installer runs on the user's computer.
CRT = ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll")
CRT_LIBRARIES = (*CRT, "msvcp140_1.dll", "msvcp140_2.dll", "msvcp140_atomic_wait.dll", "msvcp140_codecvt_ids.dll",
                 "vcruntime140_threads.dll", "concrt140.dll", "vccorlib140.dll")
EDITOR = "$(EngineDir)/Binaries/Win64/UnrealEditor-Cmd.exe"


def long_path(folder: str) -> str:
    """Name a folder so that Windows opens the files below it whose paths pass 259 characters, as Unreal Engine names them.

    One path of Core Data alone has 205 characters inside the build.

    @param folder: the folder's path.
    @returns: on Windows its absolute path behind the prefix for long paths, on other systems the path as it is.
    """
    if os.name != "nt" or folder.startswith("\\\\?\\"):
        return folder
    path = ntpath.abspath(folder)
    return "\\\\?\\UNC" + path[1:] if path.startswith("\\\\") else "\\\\?\\" + path


def require_x64(file: Path) -> None:
    """Reject a missing program, a placeholder and a binary of a different processor before packing."""
    try:
        with file.open("rb") as stream:
            layout = pe_layout(stream.read(65536))
    except (OSError, struct.error) as error:
        raise RuntimeToolError(f"could not read the Windows program {file}: {error}") from error
    if layout is None or layout[0] != PE_MACHINE_X64:
        raise RuntimeToolError(f"{file} is not a Windows x64 program or library")


def crt_directory(folder: str) -> Path:
    """Locate the x64 release CRT in a VS developer prompt, or take an explicit directory."""
    if folder:
        path = Path(folder)
    else:
        redist = os.environ.get("VCToolsRedistDir")
        locations = sorted((Path(redist) / "x64").glob("Microsoft.VC14*.CRT")) if redist else []
        if len(locations) != 1:
            raise RuntimeToolError("pass --crt with the x64 Microsoft.VC14*.CRT directory or use a Visual Studio developer prompt")
        path = locations[0]
    for name in CRT:
        require_x64(path / name)
    return path


def install_crt(folder: str, stage: str) -> None:
    """Keep the redistributable libraries with the editor, its workers and the .NET host."""
    targets = [Path(stage, BINARIES), Path(stage, selection.dotnet_folder(stage, "Win64"))]
    for library in crt_directory(folder).iterdir():
        # An operator-supplied directory must never copy arbitrary DLLs into a release.
        if library.name.lower() not in CRT_LIBRARIES:
            continue
        require_x64(library)
        for target in targets:
            shutil.copyfile(library, target / library.name)


def check_stage(root: str) -> None:
    """Check the Windows editor, packaging tools, runtime and both game configurations."""
    for file in selection.WIN_REQUIRED:
        path = Path(root, file)
        if not path.is_file() or not path.stat().st_size:
            raise RuntimeToolError(f"the staged Windows build lacks {path}")
        if file.endswith(".dll") or file.endswith(".exe") and file.startswith(BINARIES + "/"):
            require_x64(path)
    for name in CREATOR_LIBRARIES:
        require_x64(Path(root, name))
    editor = selection.read_unreal_json(str(Path(root, BINARIES, "UnrealEditor.target")))
    if editor.get("Launch") != EDITOR or editor.get("LaunchCmd") != EDITOR:
        raise RuntimeToolError("the Windows editor receipt must use UnrealEditor-Cmd.exe")
    dotnet = selection.dotnet_folder(root, "Win64")
    require_x64(Path(root, dotnet, "dotnet.exe"))
    for name in CRT:
        for target in (BINARIES, dotnet):
            require_x64(Path(root, target, name))
    for configuration, suffix in SUFFIXES.items():
        executable = f"UnrealGame{suffix}.exe"
        require_x64(Path(root, BINARIES, executable))
        target = Path(root, BINARIES, f"UnrealGame{suffix}.target")
        receipt = selection.read_unreal_json(str(target))
        if receipt["TargetName"] != "UnrealGame" or receipt["Configuration"] != configuration or receipt["Platform"] != "Win64":
            raise RuntimeToolError(f"{target} names the wrong game target")
        expected = f"$(EngineDir)/Binaries/Win64/{executable}"
        if receipt["Launch"] != expected or not any(p["Path"] == expected and p["Type"] == "Executable" for p in receipt["BuildProducts"]):
            raise RuntimeToolError(f"{target} does not launch {executable}")


def check_plugin(root: str) -> None:
    """Require all three editor modules compiled by AutomationTool."""
    if not Path(root, "WasdEngine.uplugin").is_file():
        raise RuntimeToolError(f"{root} lacks WasdEngine.uplugin")
    for name in ("WasdEngine", "WasdEngineStart", "WasdMetaHumanSignIn"):
        require_x64(Path(root, "Binaries", "Win64", f"UnrealEditor-{name}.dll"))


def install_game(game: str, root: str, stage: str, configuration: str) -> Dict[str, Any]:
    """Stage a precompiled game as UnrealGame and relocate its receipt's project-local DLLs.

    UAT packages a Blueprint project by looking for the engine's own executable under Binaries/Win64. Non-editor
    game dependencies can live in either the project output or the original engine and may be absent from the
    editor's receipt. Return the rewritten receipt for the common runtime writer.
    """
    suffix = SUFFIXES[configuration]
    name = f"WasdGame{suffix}"
    original = Path(game, "Binaries", "Win64", name + ".target")
    receipt = selection.read_unreal_json(str(original))
    if receipt["Platform"] != "Win64" or receipt["Configuration"] != configuration or receipt["TargetName"] != "WasdGame":
        raise RuntimeToolError(f"{original} is not the {configuration} Win64 WasdGame target")
    receipt.pop("Project", None)
    receipt.pop("LaunchCmd", None)
    receipt["TargetName"] = "UnrealGame"
    receipt["Launch"] = f"$(EngineDir)/Binaries/Win64/UnrealGame{suffix}.exe"
    for field in ("BuildProducts", "RuntimeDependencies"):
        kept: List[Dict[str, Any]] = []
        for entry in receipt[field]:
            if entry["Type"] in selection.DEBUG_TYPES or entry["Type"] in ("BuildResource", "MapFile"):
                continue
            source = entry["Path"].replace("\\", "/")
            # UBT adds the build host's project as a UFS dependency. Each export gets its own project instead.
            if source == "$(ProjectDir)/WasdGame.uproject":
                continue
            path = selection.receipt_path(source.replace("$(ProjectDir)/", "$(EngineDir)/", 1))
            if path is None or selection.matches(path, selection.WIN_UNUSED):
                continue
            if source.startswith("$(ProjectDir)/"):
                origin = Path(game, path[len("Engine/"):])
            else:
                origin = Path(root, path)
            program = path == f"{BINARIES}/{name}.exe"
            if program:
                require_x64(origin)
                path = f"{BINARIES}/UnrealGame{suffix}.exe"
            target = Path(stage, path)
            if program or not target.is_file():
                if not origin.is_file():
                    raise RuntimeToolError(f"{original} requires {source}")
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(origin, target)
            kept.append({**entry, "Path": "$(EngineDir)/" + path[len("Engine/"):]})
        receipt[field] = kept
    return receipt
