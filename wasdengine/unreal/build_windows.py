#!/usr/bin/env python3
"""Build the managed Unreal Engine release for Windows x64, without publishing or signing it.

Run in an x64 Visual Studio developer prompt with the Windows 5.9.0 Launcher install, the Blueprint templates
and Creator Core Data present. The working folder needs space for a temporary engine copy, stage and archives.
The editor never starts. Only the build host needs Visual Studio. See BUILD.md for the release conditions.
"""

from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import List

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import runtime  # noqa: E402

from runtime_archive import RuntimeToolError, run  # noqa: E402

TARGET = runtime.windows.KEY
PLUGIN = HERE.parents[1] / "packages/gamedev/unreal/plugin"


def invoke(engine: Path, log: Path, tool: str, args: List[str]) -> None:
    """Call the engine's installed .NET, as the Unreal plugin does, without a shell, console or GUI."""
    host = engine / runtime.selection.dotnet_folder(str(engine), "Win64")
    command = [str(host / "dotnet.exe"), str(engine / "Engine/Binaries/DotNET" / tool / (tool + ".dll")), *args]
    # AutomationTool clears its entire log directory on startup. Keep it inside the disposable clone, away from
    # the build host's environment, stdout log and any earlier archives that --parts-from needs.
    saved = engine / "Engine/Saved/AutomationTool"
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("UEBP_")}
    env.pop("UE_AGENT_MODE_PARENT", None)
    env.update(DOTNET_ROOT=str(host), DOTNET_ROLL_FORWARD="Major", DOTNET_gcServer="0",
               PATH=str(host) + os.pathsep + env.get("PATH", ""), UE_AGENT_MODE="1",
               UBT_EXTRA_ARGS="-UBADisableRemote -NoHotReloadFromIDE", uebp_LOCAL_ROOT=str(engine),
               uebp_EngineSavedFolder=str(saved), uebp_LogFolder=str(saved / "Logs"), uebp_FinalLogFolder=str(saved / "Logs"))
    runtime.log(f"running {tool} for {log.stem}")
    with log.open("wb") as stream:
        result = subprocess.run(command, cwd=engine, env=env, stdin=subprocess.DEVNULL, stdout=stream,
                                stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW, check=False)
    if result.returncode:
        raise RuntimeToolError(f"{tool} failed with status {result.returncode}. See {log}")


def build(args: argparse.Namespace) -> None:
    """Compile the plugin and game in an isolated copy of the engine and stage the installed engine's files."""
    if sys.platform != "win32" or platform.machine().lower() not in ("amd64", "x86_64"):
        raise RuntimeToolError("the Windows build requires a Windows x64 computer")
    engine, out = args.engine.resolve(), args.out.resolve()
    if out == engine or engine in out.parents:
        raise RuntimeToolError("--out must be outside the installed engine")
    runtime.check_version(args.version)
    unreal, build_id = runtime.engine_version(str(engine))
    if unreal != "5.9.0":
        raise RuntimeToolError(f"expected Unreal Engine 5.9.0, found {unreal}")
    if args.plugin_only:
        if args.install is None or args.parts_from is not None:
            raise RuntimeToolError("--plugin-only requires --install and cannot be combined with --parts-from")
        target = args.install.resolve() / TARGET
        file = str(target / runtime.RUNTIME_FILE)
        record = runtime.parse_runtime(runtime.read_json(file), file)
        if record["platform"] != "win32" or record["version"] != args.version or record["build"] != build_id:
            raise RuntimeToolError(f"the build in {target} does not match the requested Windows version and Epic build")
    else:
        runtime.creator_inventory(str(engine), TARGET)
        runtime.selection.template_projects(str(engine))
        runtime.windows.crt_directory(args.crt)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ue-", dir=out) as temporary:
        work = Path(temporary)
        clone, source, plugin, game, stage = (work / name for name in ("ue", "src", "plugin", "game", "stage"))
        runtime.log("copying the installed engine for compilation")
        shutil.copytree(engine / "Engine", clone / "Engine", copy_function=shutil.copyfile, ignore=shutil.ignore_patterns("Saved"))
        for name in runtime.plugin_files(str(PLUGIN)):
            (source / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(PLUGIN / name, source / name)
        digits = runtime.plugin_source(str(source))
        invoke(clone, out / "plugin.log", "AutomationTool", [
            "BuildPlugin", f"-Plugin={source / 'WasdEngine.uplugin'}", f"-Package={plugin}", "-HostPlatforms=Win64", "-architecture_Win64=x64",
            "-NoTargetPlatforms", "-unattended", "-utf8output", "-nop4", "-WaitForUATMutex",
        ])
        runtime.windows.check_plugin(str(plugin))
        if (plugin / "Intermediate").exists():
            shutil.rmtree(plugin / "Intermediate")
        for symbols in plugin.rglob("*.pdb"):
            symbols.unlink()
        if args.plugin_only:
            # Build and installation can be on different volumes. Only the final rename must share the target's volume.
            with tempfile.TemporaryDirectory(prefix=".plugin-", dir=target) as staging:
                copy = Path(staging) / "compiled"
                shutil.copytree(plugin, copy)
                runtime.replace_directory(str(copy), str(target / (runtime.PLUGIN_FOLDER + digits)))
            return
        shutil.copytree(HERE / "game", game)
        for configuration in runtime.windows.SUFFIXES:
            invoke(clone, out / f"game-{configuration}.log", "UnrealBuildTool", [
                runtime.GAME, "Win64", configuration, f"-project={game / 'WasdGame.uproject'}",
                "-architecture=x64", "-WaitMutex", "-NoHotReload",
            ])
        runtime.command_stage(argparse.Namespace(
            engine=str(engine), game=str(game), plugin=str(source / "WasdEngine.uplugin"), stage=str(stage),
            target=TARGET, version=args.version, crt=args.crt,
        ))
        release = out / "release"
        runtime.command_package(argparse.Namespace(
            stage=str(stage), plugin=str(plugin), source=digits, out=str(release), repository=args.repository,
            release=args.release, part_bytes=1 << 30, parts_from=args.parts_from,
        ))
    if args.install is not None:
        runtime.command_install(argparse.Namespace(manifest=str(release / runtime.manifest_name(digits)), target=TARGET,
                                                   root=str(args.install.resolve())))


def parser() -> argparse.ArgumentParser:
    """Command line shared by maintainers and the offline build tests."""
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", required=True, type=Path, help="short working path outside Unreal Engine, e.g. C:\\w")
    cli.add_argument("--engine", type=Path, default=Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Epic Games/UE_5.9")
    cli.add_argument("--version", default="5.9.0-wasd.2")
    cli.add_argument("--repository", default="WASDEngine/WASD-Engine")
    cli.add_argument("--release", help="the tag of the release that gets the archives packed now, unreal-<version> unless passed; a published release takes no more files")
    cli.add_argument("--crt", default="", help="x64 Microsoft.VC14*.CRT folder, defaults to the VS developer prompt's VCToolsRedistDir")
    cli.add_argument("--parts-from", help="manifest of reusable engine archives in <out>/release")
    cli.add_argument("--install", type=Path, help="also install into <root>/win32-x64")
    cli.add_argument("--plugin-only", action="store_true", help="compile only the plugin and update the build in --install")
    cli.set_defaults(run=build)
    return cli


if __name__ == "__main__":
    sys.exit(run(parser()))
