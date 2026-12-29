"""What the Windows build lacks for packaging games for Macs, which its add-on brings (BUILD.md).

The add-on holds the Mac build's game program with the files that its receipt names, the files of a game's app beside that
program, and Unreal's packaging scripts for Macs. targets/macos in this folder brings the settings by which Unreal finds
the program, and metal-stand-in what answers for Apple's Metal Developer Tools.
"""

from __future__ import annotations

import os
import re
import struct
from typing import Dict

import selection
from runtime_archive import RuntimeToolError
from shaders import undeclared_shaders

# What the add-on's files, its description, and its archives call the system.
SYSTEM = "macos"
PROGRAM = f"{selection.BINARIES}/UnrealGame-Mac-Shipping"
RECEIPT = f"{PROGRAM}.target"
# The folder that stands in for Apple's Metal Developer Tools, and the programs that Unreal looks for in it.
METAL = "MetalStandIn"
METAL_TOOLS = tuple(f"{METAL}/bin/{name}.exe" for name in ("metal", "metal-ar", "metal-pack", "metal-strip", "metallib"))
# Apple's Metal Shader Converter in Epic's engine for Windows, which makes the shaders, and in the one for Macs, which a
# game brings and makes a function for its meshes with. metal-stand-in/metal.c has these two link (BUILD.md).
WINDOWS_CONVERTER = f"{selection.ENGINE}/Binaries/Win64/metalirconverter.dll"
MAC_CONVERTER = f"{selection.ENGINE}/Source/ThirdParty/Apple/MetalShaderConverter/include/metal_irconverter/ir_version.h"
CONVERTERS = ("3.0.6", "3.1.1")


def engine_files(engine: str, mac: str) -> Dict[str, str]:
    """List the files of Unreal Engine that packaging games for Macs takes on Windows.

    @param engine: Epic's engine on this Mac, whose packaging scripts come with the libraries of Windows too.
    @param mac: the Mac build.
    @returns: where each file is, by its path in the build.
    """
    receipt = selection.read_unreal_json(os.path.join(mac, RECEIPT))
    files = {RECEIPT, *selection.receipt_files(receipt), *selection.files_below(mac, selection.GAME_APP)}
    return {
        **{path: os.path.join(mac, path) for path in files},
        **{path: os.path.join(engine, path) for path in selection.packaging_scripts(engine, "Mac", "Win64")},
    }


def check_shaders(windows: str, mac: str) -> None:
    """Check that games cooked on Windows get every shader of the Mac game program.

    @param windows: the Windows build.
    @param mac: the Mac build.
    @raises RuntimeToolError: when the game program has one that the Windows build's editor does not declare.
    """
    missing = undeclared_shaders(os.path.join(mac, PROGRAM), (os.path.join(windows, selection.ENGINE),))
    if missing:
        raise RuntimeToolError(f"only Macs declare the shaders of {', '.join(missing)}; an editor plugin for Windows must declare them, as targets/windows does for Macs")


def check_converters(engine: str, windows: str) -> None:
    """Check that a game can link what Apple's converter for Windows makes to what the one for Macs makes.

    @param engine: Epic's engine on this Mac.
    @param windows: the Windows build.
    @raises RuntimeToolError: when one of the two has another version than those that games were tried with.
    """
    with open(os.path.join(windows, WINDOWS_CONVERTER), "rb") as file:
        # What a library of Windows says about its version starts with these bytes.
        stated = file.read().partition(bytes.fromhex("bd04effe00000100"))[2]
    minor, major, _, patch = struct.unpack("<4H", stated[:8].ljust(8, b"\0"))
    with open(os.path.join(engine, MAC_CONVERTER), encoding="utf-8") as file:
        on_mac = re.findall(r"^#define IR_VERSION_(?:MAJOR|MINOR|PATCH) (\d+)$", file.read(), re.MULTILINE)
    found = (f"{major}.{minor}.{patch}", ".".join(on_mac))
    if found != CONVERTERS:
        raise RuntimeToolError(
            f"Apple's Metal Shader Converter has version {found[0]} for Windows and {found[1]} for Macs, and games were tried with {' and '.join(CONVERTERS)}; "
            "check that a game made on Windows starts on a Mac, then change CONVERTERS in mac_addon.py (BUILD.md)")
