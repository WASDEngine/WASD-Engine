"""The shader source files that a game program names, which the editor that cooks the game must know (BUILD.md).

A shader's declaration names its source file. The editor cooks only the shaders that it declares, and a game ends at its
start without one that its program declares.
"""

from __future__ import annotations

import mmap
import os
from typing import Iterable, List, Set

SHADER_ENDING = ".usf".encode("utf-16-le")
# The names of the editor's libraries on a Mac and on Windows.
LIBRARY_STARTS = ("libUnrealEditor-", "UnrealEditor-")
LIBRARY_ENDINGS = (".dylib", ".dll")


def shader_files(program: str) -> Set[str]:
    """List the shader source files that a program or library names, such as /Engine/Private/Bloom.usf.

    @param program: file path.
    @returns: the names, which the engine keeps as UTF-16 text and which start with a slash.
    """
    names = set()
    with open(program, "rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        end = data.find(SHADER_ENDING)
        while end >= 0:
            start = end
            while start >= 2 and data[start - 1] == 0 and 0x20 <= data[start - 2] < 0x7F:
                start -= 2
            # The bytes before the name can look like a letter of it.
            _, slash, name = data[start:end + len(SHADER_ENDING)].decode("utf-16-le").partition("/")
            if slash:
                names.add(slash + name)
            end = data.find(SHADER_ENDING, end + len(SHADER_ENDING))
    return names


def undeclared_shaders(program: str, folders: Iterable[str]) -> List[str]:
    """List the shader source files that a game program names and no library of the editor does.

    @param program: the game program.
    @param folders: the folders of the editor's libraries.
    @returns: the names, sorted.
    """
    missing = shader_files(program)
    for folder in folders:
        for directory, _, names in os.walk(folder):
            for name in names:
                if name.startswith(LIBRARY_STARTS) and name.endswith(LIBRARY_ENDINGS):
                    missing -= shader_files(os.path.join(directory, name))
    return sorted(missing)
