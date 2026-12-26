"""What the Mac build lacks for packaging games for Windows, which its add-on brings (BUILD.md).

The add-on holds the Windows build's game program with the files that its receipt names, the launcher and the installers
that packaging puts beside the program, the shaders of plugins that only the Windows build has, and Unreal's packaging
scripts for Windows. targets/windows in this folder brings the rest: two settings files, and the source of the editor
plugin that cooks for Windows.
"""

from __future__ import annotations

import os
from typing import Dict, Iterable

import selection
from runtime_archive import RuntimeToolError
from shaders import undeclared_shaders

# What the add-on's files, its description, and its archives call the system.
SYSTEM = "windows"
# The editor plugin inside the build. It is not below Engine/Plugins, where every editor would load it.
PLUGIN_FOLDER = f"targets/{SYSTEM}"
PLUGIN = f"{PLUGIN_FOLDER}/WasdWindowsTarget.uplugin"
RECEIPT = f"{selection.WIN_BINARIES}/UnrealGame-Win64-Shipping.target"
PROGRAM = f"{selection.WIN_BINARIES}/UnrealGame-Win64-Shipping.exe"
# What packaging puts beside the game program and its receipt does not name. A game brings the installer of GameInput
# only when its project's settings ask for it.
BESIDE = (
    f"{selection.WIN_BINARIES}/BootstrapPackagedGame-Win64-Shipping.exe",
    *(f"{selection.WIN_REDIST}/{name}" for name in ("vc_redist.x64.exe", "vc_redist.arm64.exe", "GameInputRedist.msi")),
)


def engine_files(engine: str, windows: str, only_windows: Iterable[str]) -> Dict[str, str]:
    """List the files of Unreal Engine that packaging games for Windows takes on a Mac.

    @param engine: Epic's engine on this Mac, whose packaging scripts come with the libraries of a Mac.
    @param windows: the Windows build.
    @param only_windows: the names of the plugins that the Windows game program holds and the Mac build lacks.
    @returns: where each file is, by its path in the build.
    """
    files = {RECEIPT, *BESIDE, *selection.receipt_files(selection.read_unreal_json(os.path.join(windows, RECEIPT)))}
    plugins = selection.find_plugins(windows)
    for name in only_windows:
        shaders = f"{plugins[name].folder}/Shaders"
        if os.path.isdir(os.path.join(windows, shaders)):
            files.update(selection.files_below(windows, shaders))
    return {
        **{path: os.path.join(windows, path) for path in files},
        **{path: os.path.join(engine, path) for path in selection.packaging_scripts(engine, "Win64", "Mac")},
    }


def check_shaders(mac: str, windows: str, plugin: str) -> None:
    """Check that games cooked on a Mac get every shader of the Windows game program.

    @param mac: the Mac build.
    @param windows: the Windows build.
    @param plugin: the folder of the add-on's compiled plugin.
    @raises RuntimeToolError: when the game program has one that neither the Mac build's editor nor the plugin declares.
    """
    missing = undeclared_shaders(os.path.join(windows, PROGRAM), (os.path.join(mac, selection.ENGINE), plugin))
    if missing:
        raise RuntimeToolError(f"only Windows declares the shaders of {', '.join(missing)}; declare them in targets/windows/Source/WasdWindowsShaders")
