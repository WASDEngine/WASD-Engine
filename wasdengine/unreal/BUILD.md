# Unreal Engine build

The Unreal plugin (`@deepseek-ai/dsh-unreal`) prefers WASD Engine's own build on Apple silicon Macs and Windows x64 PCs, including machines with Unreal Engine already installed. After the user chooses Unreal and accepts Epic's license in WASD Engine, the plugin installs that computer's archives in `<dataRoot>/engine/<version>/`. The Desktop app ships none of them. A developer can set `engineRoot` to select an external engine. The plugin also looks for an external installation when there is no local managed build or published manifest.

WASD Engine maintains this fork of Unreal Engine independently of Epic Games. Each build includes the Unreal Engine 5.9.0 components for creating, running and packaging Blueprint games, MetaHuman Creator with Core Data, a precompiled game program and WASD Engine's compiled plugin. Users need no compiler. Projects with C++ code of their own require an external engine and toolchain.

| Path | Role |
|---|---|
| [build.sh](build.sh) | Compiles the game program and the plugin with an installed Unreal Engine and Xcode, stages the build, packs it, and optionally installs it. |
| [build_windows.py](build_windows.py), [windows_runtime.py](windows_runtime.py) | Build on Windows, check x64 executables and libraries, and prepare the game targets for packaging. |
| [selection.py](selection.py) | Which files and plugins of the installed engine the build takes. |
| [runtime.py](runtime.py) | Stages, packages, installs, and verifies the build, and computes the digits that name the plugin's source. |
| [game/](game) | The project of the game program, `WasdGame`, whose plugin list decides what packaged games hold. |
| [xcode-stand-in/](xcode-stand-in) | The `xcrun`, `xcodebuild`, and `Info.plist` of the stand-ins for Xcode. |
| [LICENSE-UNREAL.md](LICENSE-UNREAL.md), [NOTICE.txt](NOTICE.txt) | Epic's agreement of December 10, 2026, and the notice of the fork, which the build carries as `LICENSE.md` and `NOTICE.txt`. |
| [test_build.py](test_build.py), [test_runtime.py](test_runtime.py), [test_windows.py](test_windows.py) | Test the builders, inventories, archives, installation and updates with synthetic files. |
| [test_human.py](test_human.py) | Tests the plugin's Python scripts that import and assemble people, with stand-ins for Unreal's Python API. |

## The build

### Building on macOS

Use a Mac with Apple silicon, Xcode and Unreal Engine 5.9 from Epic Games Launcher. In the options for this engine, install **Templates and Feature Packs** and **MetaHuman Creator Core Data**. The full build runs `runtime.py check-creator` before cloning or compiling. To run this check alone, use `python3 -I -B wasdengine/unreal/runtime.py check-creator --engine "/Users/Shared/Epic Games/UE_5.9"`.

`build.sh` leaves the installed engine untouched. It makes an APFS clone in `<out>/engine` for logs and intermediate files and replaces it when `Engine/Build/Build.version` changes. In the clone, `RunUAT.sh BuildPlugin` compiles WASD Engine's plugin for arm64 from the files that the plugin package ships. UnrealBuildTool compiles the game program from `game/` in its Development and Shipping configurations. Both receipts must include `MetaHumanCharacter`, `MetaHumanSDK` and `RigLogic` so that assembled characters work in packaged games.

`runtime.py stage` copies these files from the installed engine.

- The arm64 code and libraries from the receipts of `UnrealEditor` (without its window application), `ShaderCompileWorker`, `InterchangeWorker` and `UnrealPak`.
- The plugins that `game/WasdGame.uproject`, WASD Engine's plugin and the five Blueprint templates use, with their dependencies. These include Creator, its Core Data under `Engine/Plugins/MetaHuman/MetaHumanCharacter/Content/Optional` and the EOS SDK library that Creator uses to authenticate with Epic.
- The templates `TP_BlankBP`, `TP_FirstPersonBP`, `TP_ThirdPersonBP`, `TP_TopDownBP` and `TP_VehicleAdvBP` with their shared resources, plus the engine's configuration, shaders, content, build scripts and .NET with UnrealBuildTool and AutomationTool.

It leaves out C++ headers and libraries for compiling, other platforms, the crash reporters that send reports to Epic Games, the editor's translations, Epic's shader cache of 2.4 GB, and the plugins that only the editor's window, a source control system, or a store use. The game program replaces `UnrealGame` and `UnrealGame-Mac-Shipping`, the programs that Unreal's packaging copies into every game, and the files that Xcode put around it become `GameApp/`, from which WASD Engine makes a game's app without Xcode: its `Info.plist` names the game by placeholders that the plugin fills in as text. Then the plugin compiled for the build goes into `WasdEngine-<source>/`.

Unreal checks for Xcode before it compiles a shader, and Xcode's license forbids passing Xcode on. `XcodeStandIn/Libraries.app` and `XcodeStandIn/Source.app` each hold an `xcrun` and an `xcodebuild` that answer those checks, and the plugin points `DEVELOPER_DIR` at one. With `Libraries.app`, which says that it is Xcode 16.0, Unreal compiles shaders into Metal libraries through Apple's Metal shader converter, which the engine brings along; that takes shader model 6, which needs a Mac with an M2 or later and macOS 15. A Mac with an M1 or macOS 14 runs its games and editors with `-sm5` and `Source.app`, which says that it is Xcode 9.0, so that Unreal keeps shaders as Metal source code, which macOS compiles as the game runs. Packaging always cooks Metal libraries, because Epic's templates target shader model 6 alone, so packaged games need an M2 and macOS 15.

### Building on Windows x64

Use a Windows x64 build machine with Python 3, Visual Studio's C++ game development tools and Windows SDK, and Unreal Engine 5.9.0 with **Templates and Feature Packs** and **MetaHuman Creator Core Data** installed. Run the following from an x64 Visual Studio developer prompt. Choose a short working path with room for a copy of the engine, the staged files and the compressed archives. The build operates on a private copy and leaves the Launcher installation untouched. Pass Unreal's x64 app-local runtime directory with `--crt`. Check its Microsoft signatures and the minimum version in `WindowsRedistributableValidation.h` (14.50.35719.0 for this Unreal build). The developer prompt can select an older runtime even when the compiler works.

```bat
py -3 -I -B wasdengine/unreal/runtime.py check-creator --target win32-x64 --engine "C:\Program Files\Epic Games\UE_5.9"
py -3 -I -B wasdengine/unreal/build_windows.py --out C:\w --engine "C:\Program Files\Epic Games\UE_5.9" --crt "C:\Program Files\Epic Games\UE_5.9\Engine\Binaries\ThirdParty\AppLocalDependencies\Win64\x64\Microsoft.VC.CRT"
```

Use `--install packages/gamedev/unreal/runtime` to install into the source checkout's `win32-x64` folder as well. Core Data holds a path of 205 characters, so some files there have paths of more than 259. The installer and Unreal open them through Windows' `\\?\` prefix. Other programs, such as File Explorer, may not open or delete them unless Windows has long paths turned on. Add `--plugin-only` to refresh just the plugin of a matching local build. For a plugin release, `--parts-from` can reuse the earlier engine archives in the same output directory.

The builder runs AutomationTool and UnrealBuildTool with the engine's .NET host. It prepares Development and Shipping game targets, rebases their receipts to the packaged engine and checks the x64 binaries, both Creator libraries and the compiled plugin. It places the Microsoft runtime DLLs beside the editor and .NET host. The managed cook uses the prebuilt game through a directory junction and checks the staged launcher, game executable and redistributables before replacing an export.

## Shared files

Core Data travels in the engine archives. It accounts for about 6.18 GB unpacked in Epic's Mac build 61469031. The installer uses the manifest for the actual download and disk requirements. Core Data alone does not guarantee a ready character. Unreal prefers a preset that already has a facial rig and high-resolution textures. The optional **Enable with Epic** action in Settings runs the compiled editor module `WasdMetaHumanSignIn` in a separate empty project. Verify that the plugin archive contains this module and test Epic’s account portal on each target platform before distribution. Only opted-in users can request rigging and source textures for stock presets. Automatic creation can fall back to MakeHuman locally. The engine license step still applies.

### runtime.json

| Field | Meaning |
|---|---|
| `format` | `1` |
| `version` | The build's version, such as `5.9.0-wasd.2`, which the plugin's `ownBuildVersion` names |
| `unreal`, `build` | Epic's version and build of the engine it was made from |
| `platform`, `arch` | `darwin`, `arm64` or `win32`, `x64` |
| `plugins` | Every plugin of the build; a project that turns on another one is refused before Unreal starts, since Unreal waits forever for a missing plugin |
| `runtimePlugins` | Those with code that games load |
| `gamePlugins` | Those that the game program holds; packaging refuses a project that turns on another one of `runtimePlugins` |
| `shaderPlugins` | Those of `gamePlugins` whose shaders the game program needs at its start, which packaging turns on while it cooks |

## Manifest and archives

`build.sh` writes into `<out>/release/` the archives `unreal-<version>-darwin-arm64.<n>.tar.xz`, the plugin's archive `unreal-<version>-darwin-arm64-plugin-<source>.tar.xz`, `manifest-<source>.json`, and `RELEASE-NOTES.md`. `<source>` is the first 16 hexadecimal digits of the SHA-256 over the plugin files that the package ships, the `.uplugin` file and `Source`, without the names that packaging leaves out, such as `.DS_Store`; the plugin computes the same digits from its copy of the files, so a `.DS_Store` file that Finder left in a checkout changes neither.

Windows produces `unreal-<version>-win32-x64.<n>.tar.gz` and `unreal-<version>-win32-x64-plugin-<source>.tar.gz`. Windows' system `tar.exe` extracts the gzip archives. Keep the same checkout, line endings, build version and plugin source on both build hosts.

Each platform entry in `artifacts` names Epic's build, the unpacked file count and byte count, `creatorDataSha256`, the engine archives in `parts` and the compiled `plugin` archive with its source ID. Every archive has a URL, byte count and SHA-256.

`creatorDataSha256` identifies the inventory under `Optional/`. For each file in path order, SHA-256 receives the UTF-8 bytes of its relative path with forward slashes, a NUL, the decimal byte count and a newline. Staging compares this inventory with the installed engine. Archive hashes protect file contents. For a plugin update, `build.sh --parts-from <earlier manifest>` reuses engine archives only for the same version, platform, Epic build and Core Data inventory. If Core Data changes, use a new build version and pack all archives.

The plugin downloads the manifest from `ownBuildManifestUrl`, checks it against `ownBuildManifestSha256`, and rejects a plugin compiled from different source. It downloads missing archives under `<dataRoot>/engine/` as `.part-<sha256>`, keeps completed downloads after a failure, and checks each archive. It unpacks into a hidden folder, verifies `runtime.json` and the Core Data inventory, and moves the build into place under a file lock. Installation needs room for the missing archives, the unpacked build and 2 GB more. Once the build is in place the installer deletes the archives.

## Local installation on macOS

```sh
# Clone the engine, compile, stage, and pack: <out>/release holds the archives and the manifest.
wasdengine/unreal/build.sh --out ~/unreal-build

# Also install the build where the Unreal plugin of a source checkout finds it.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime"

# After a change of the plugin's source: compile the plugin alone into the installed build.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime" --plugin-only
```

`build.sh --help` lists every option. The plugin package's `runtime/` folder is ignored by Git, and Desktop packaging stops when it is in the app. A source checkout with an empty `engineRoot` uses a build there before checking for a download or an external installation. The user still accepts Epic's license first.

## Check both builds

Bring the two release directories together locally, keeping the original archives beside each manifest. Use a fresh output directory. The merge checks both targets, their plugin source and release location, and the archive sizes and hashes. It writes a single manifest and reports the SHA-256 for the app to pin.

```sh
python3 -I -B wasdengine/unreal/runtime.py merge --manifest "mac/manifest-${source}.json" --manifest "win/manifest-${source}.json" --out combined
python3 -I -B wasdengine/unreal/runtime.py verify --manifest "combined/manifest-${source}.json"
```

Use the plugin source ID from the filenames for `source`. Run checks on the development Mac and the Windows x64 build host. Leave the installed Unreal Engine and compilers in place. The checkout's `packages/gamedev/unreal/runtime/` must be absent so it cannot take precedence over the download.

Point `WASD_UNREAL_RELEASE_DIR` at the release directory and run the following from the repository root.

```sh
pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests/own-build.e2e.ts --reporter verbose
```

The default check confirms that an agent cannot authorize an installation. It serves the candidate over loopback, checks the native installer in a temporary folder, and verifies the plugin and Core Data. It leaves the user's preferences and installation alone. Check that the installer fetched only this computer's archives and that their total matches the manifest.

For the game test, set `WASD_UNREAL_TEST_GAME=1` and repeat the command. The tester opens the one-time link printed by the suite, reads the license and export notice, and chooses **Accept and install**. An agent must never do this for the tester. This test downloads into a temporary profile, creates and edits a Blueprint game, plays it, exports it, and checks that a request for C++ fails. For the character checks, set `WASD_UNREAL_HUMAN_GLB` to a MakeHuman GLB exported for Unreal and `WASD_UNREAL_TEST_CREATOR=stock` to exercise an incomplete stock preset with Epic services off. Use `WASD_UNREAL_TEST_CREATOR=1` when a prepared local preset is available. Verify jaw, gaze and blink controls after reopening the project. Record which tests ran and whether the host supported graphics. An archive verification alone does not establish rendering or export compatibility.

## Release

1. Confirm the publisher has [filed the Release Form with Epic](https://www.unrealengine.com/release) for this engine product before distribution or export. Keep the filing and rights review with the publisher. Check the [Unreal Engine agreement](https://www.unrealengine.com/eula/unrealengine) that ships with the licensed version, including sections 3, 4, 6, 7, 9 and 20. Confirm coverage of the compiled plugin and its linking permission, Creator and Core Data, EOS, third-party software, Metal shader converter, FBX and Windows redistributables. Review royalties and recordkeeping with the publisher for this distribution.
2. Build both targets from the same clean revision of the runtime and plugin. Record the source revision, Epic build and plugin ID. [Check both builds](#check-both-builds) and retain the verified combined manifest. Use a new runtime version if the runtime contents change. A plugin-only update can reuse existing runtime archives.
3. Keep the independent-fork disclosure in the app, primary README, user guide, download page, release notes and headless version output. Users must see the notice that exported games contain Unreal technology and agree to Epic's terms for those games, including royalties. The local `agreement.json` records the agreement version, export notice revision and acceptance time. Change the revision when the scope of that notice changes.
4. In WASDEngine/WASD-Engine, create a draft for `unreal-<version>` at the runtime source revision. Use the combined `RELEASE-NOTES.md` as the description. Attach the combined manifest and every archive it lists. Check their names, sizes and SHA-256 values. Publish as a runtime prerelease with `--prerelease --latest=false` to keep the Desktop update feed on the app release.
5. Verify the public manifest and assets without credentials. Pin the exact URL and SHA-256 of the combined manifest in `packages/gamedev/unreal/src/index.ts` together with its `ownBuildVersion`. Keep every archive used by an existing release available. The Desktop installers must continue to contain no part of Unreal Engine.
