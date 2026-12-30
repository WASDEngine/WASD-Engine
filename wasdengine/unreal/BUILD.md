# Unreal Engine build

On Apple silicon Macs and Windows x64 PCs, the Unreal plugin (`@deepseek-ai/dsh-unreal`) runs WASD Engine's own build of Unreal Engine and no other. After the user chooses Unreal and accepts Epic's license in WASD Engine, the plugin installs that computer's archives in `<dataRoot>/engine/<version>/`. The Desktop app ships none of them.

WASD Engine maintains this fork of Unreal Engine independently of Epic Games. Each build includes the Unreal Engine 5.9.0 components for creating, running and packaging Blueprint games, MetaHuman Creator with Core Data, a precompiled game program and WASD Engine's compiled plugin. Users need no compiler, and the build runs no project with C++ code.

| Path | Role |
|---|---|
| [build.sh](build.sh) | Compiles the game program and the plugin with an installed Unreal Engine and Xcode, stages the build, packs it, and optionally installs it. |
| [build_windows.py](build_windows.py), [windows_runtime.py](windows_runtime.py) | Build on Windows, check x64 executables and libraries, and prepare the game targets for packaging. |
| [selection.py](selection.py) | Which files and plugins of the installed engine the build takes. |
| [runtime.py](runtime.py) | Stages, packages, installs, and verifies the build and its add-ons, and computes the digits that name the plugin's source. |
| [windows_addon.py](windows_addon.py), [targets/windows/](targets/windows) | What a Mac needs besides its build to package games for Windows: which files of Unreal Engine, two settings files, and the source of an editor plugin. |
| [mac_addon.py](mac_addon.py), [targets/macos/](targets/macos), [metal-stand-in/](metal-stand-in) | What a Windows PC needs besides its build to package games for Macs: which files of Unreal Engine, a settings file, and the program that answers for Apple's Metal Developer Tools. |
| [web_addon.py](web_addon.py), [emscripten-stand-in/](emscripten-stand-in) | What each build needs to package games for browsers: which files of Epic's component, the notices that every browser game carries, and the programs that answer for Emscripten's SDK. |
| [shaders.py](shaders.py) | Compares the shader files that an add-on's game program names with those that the computer's build declares. |
| [game/](game) | The project of the game program, `WasdGame`, whose plugin list decides what packaged games hold. |
| [xcode-stand-in/](xcode-stand-in) | The `xcrun`, `xcodebuild`, and `Info.plist` of the stand-ins for Xcode. |
| [LICENSE-UNREAL.md](LICENSE-UNREAL.md), [NOTICE.txt](NOTICE.txt) | Epic's agreement of December 10, 2026, and the notice of the fork, which the build carries as `LICENSE.md` and `NOTICE.txt`. |
| [test_build.py](test_build.py), [test_runtime.py](test_runtime.py), [test_windows.py](test_windows.py), [test_windows_addon.py](test_windows_addon.py), [test_mac_addon.py](test_mac_addon.py), [test_web_addon.py](test_web_addon.py) | Test the builders, inventories, archives, installation, updates and the add-ons with synthetic files. |
| [test_human.py](test_human.py) | Tests the plugin's Python scripts that import and assemble people, with stand-ins for Unreal's Python API. |

## The build

### Building on macOS

Use a Mac with Apple silicon, Xcode and Unreal Engine 5.9 from Epic Games Launcher. In the options for this engine, install **Templates and Feature Packs** and **MetaHuman Creator Core Data**. The full build runs `runtime.py check-creator` before cloning or compiling. To run this check alone, use `python3 -I -B wasdengine/unreal/runtime.py check-creator --engine "/Users/Shared/Epic Games/UE_5.9"`.

`build.sh` leaves the installed engine untouched. It makes an APFS clone in `<out>/engine` for logs and intermediate files and replaces it when `Engine/Build/Build.version` changes. In the clone, `RunUAT.sh BuildPlugin` compiles WASD Engine's plugin for arm64 from the files that the plugin package ships. UnrealBuildTool compiles the game program from `game/` in its Development and Shipping configurations. Both receipts must include `MetaHumanCharacter`, `MetaHumanSDK` and `RigLogic` so that assembled characters work in packaged games.

`runtime.py stage` copies these files from the installed engine.

- The arm64 code and libraries from the receipts of `UnrealEditor` (without its window application), `ShaderCompileWorker`, `InterchangeWorker` and `UnrealPak`.
- The plugins that `game/WasdGame.uproject`, WASD Engine's plugin and the five Blueprint templates use, with their dependencies. These include Creator, its Core Data under `Engine/Plugins/MetaHuman/MetaHumanCharacter/Content/Optional` and the EOS SDK library that Creator uses to authenticate with Epic.
- The templates `TP_BlankBP`, `TP_FirstPersonBP`, `TP_ThirdPersonBP`, `TP_TopDownBP` and `TP_VehicleAdvBP` with their shared resources, plus the engine's configuration, shaders, content, build scripts and .NET with UnrealBuildTool and AutomationTool.

It leaves out C++ headers and libraries for compiling, other platforms, the crash reporters that send reports to Epic Games, the editor's translations, Epic's shader cache of 2.4 GB, and every other plugin, such as OpenXR and Movie Render Queue. A project that turns one of them on does not start.

Among them are plugins that Epic's engine turns on in every project and `game/WasdGame.uproject` turns off. Most of these serve only the editor's window, a profiler, a source control system, or a store. `AnimatorKit`, `ControlRigModules`, and `DatasmithContent` hold content that projects use without naming the plugin, so nothing refuses such a project, and WASD Engine's plugin [leaves the assets unsaved](../../packages/gamedev/unreal/README.md#what-stays-unsaved) that would lose this content. The next build should hold the three: remove their entries from `game/WasdGame.uproject`. With the plugins that they need, they take about 530 MB unpacked.

The game program replaces `UnrealGame` and `UnrealGame-Mac-Shipping`, the programs that Unreal's packaging copies into every game, and the files that Xcode put around it become `GameApp/`, from which WASD Engine makes a game's app without Xcode: its `Info.plist` names the game by placeholders that the plugin fills in as text. Then the plugin compiled for the build goes into `WasdEngine-<source>/`.

Unreal checks for Xcode before it compiles a shader, and Xcode's license forbids passing Xcode on. `XcodeStandIn/Libraries.app` and `XcodeStandIn/Source.app` each hold an `xcrun` and an `xcodebuild` that answer those checks, and the plugin points `DEVELOPER_DIR` at one. With `Libraries.app`, which says that it is Xcode 16.0, Unreal compiles shaders into Metal libraries through Apple's Metal shader converter, which the engine brings along; that takes shader model 6, which needs a Mac with an M2 or later and macOS 15. A Mac with an M1 or macOS 14 runs its games and editors with `-sm5` and `Source.app`, which says that it is Xcode 9.0, so that Unreal keeps shaders as Metal source code, which macOS compiles as the game runs. Packaging always cooks Metal libraries, because Epic's templates target shader model 6 alone, so packaged games need an M2 and macOS 15.

### Building on Windows x64

Use a Windows x64 build machine with Python 3, Visual Studio's C++ game development tools, Windows SDK and .NET Framework 4.8 SDK, and Unreal Engine 5.9.0 with **Templates and Feature Packs** and **MetaHuman Creator Core Data** installed. Run the following from an x64 Visual Studio developer prompt. Choose a short working path with room for a copy of the engine, the staged files and the compressed archives. The build operates on a private copy and leaves the Launcher installation untouched. Pass Unreal's x64 app-local runtime directory with `--crt`. Check its Microsoft signatures and the minimum version in `WindowsRedistributableValidation.h` (14.50.35719.0 for this Unreal build). The developer prompt can select an older runtime even when the compiler works.

```bat
py -3 -I -B wasdengine/unreal/runtime.py check-creator --target win32-x64 --engine "C:\Program Files\Epic Games\UE_5.9"
py -3 -I -B wasdengine/unreal/build_windows.py --out C:\w --engine "C:\Program Files\Epic Games\UE_5.9" --crt "C:\Program Files\Epic Games\UE_5.9\Engine\Binaries\ThirdParty\AppLocalDependencies\Win64\x64\Microsoft.VC.CRT"
```

Use `--install packages/gamedev/unreal/runtime` to install into the source checkout's `win32-x64` folder as well. Core Data holds a path of 205 characters, so some files there have paths of more than 259. The installer and Unreal open them through Windows' `\\?\` prefix. Other programs, such as File Explorer, may not open or delete them unless Windows has long paths turned on. Add `--plugin-only` to refresh just the plugin of a matching local build. For a plugin release, `--parts-from` can reuse the earlier engine archives in the same output directory.

The builder runs AutomationTool and UnrealBuildTool with the engine's .NET host. It prepares Development and Shipping game targets, rebases their receipts to the packaged engine and checks the x64 binaries, both Creator libraries and the compiled plugin. It places the Microsoft runtime DLLs beside the editor and .NET host. The managed cook uses the prebuilt game through a directory junction and checks the staged launcher, game executable and redistributables before replacing an export.

### The add-on for Windows games on a Mac

The Mac build packages games for macOS. An add-on, which the plugin installs with the build, lets it package Windows games too. After [merging the release directories](#check-both-builds), make the add-on on a Mac from the archives of both systems.

```sh
wasdengine/unreal/build.sh --out ~/unreal-build --windows-addon "combined/manifest-${source}.json"
```

The script compiles the editor plugin of `targets/windows`, unpacks both builds into `<out>/builds`, and collects what the Mac build lacks:

- The Shipping game program of the Windows build with the files that its receipt names, the launcher, and the installers of Microsoft's runtime libraries and of GameInput, which packaging adds for a project whose settings ask for it. The builds hold the rest of those files with the same content except for line endings.
- The shaders of plugins that only the Windows build has.
- Unreal's packaging scripts for Windows, from the installed engine, with their libraries for a Mac.
- `Engine/Config/Mac/MacEngine.ini`, by which Unreal's build tools find the game program for Windows, and `Engine/Config/Windows/WindowsEngine.ini`, which selects DirectX 12 and Shader Model 6. The Mac build has neither file.
- The compiled editor plugin in `targets/windows/`. Packaging names it to Unreal with `-PLUGIN=`, so no other run of Unreal loads it.

The plugin compiles Epic's Windows target platform and DirectX 12 shader compiler, which Epic builds for Windows only, for the Mac. It uses the DirectX compiler library that Unreal ships for Macs and compiles shaders on every processor core. `WasdWindowsShaders` declares the shaders that only Windows declares, for video, EXR images and the NFOR denoiser, since a game without one of them ends at its start. The script compares the shader files that the Windows game program names with those that the Mac build and the plugin name, and stops when a new version of Unreal brings another.

The source in this repository includes Epic's files from the installed engine by name and holds none of Epic's code. The compiled plugin contains Epic's code, so distribute it only in this download, which follows the acceptance of Epic's license.

Windows games made on a Mac run only on graphics cards with DirectX 12 and Shader Model 6.6. Epic's shader compiler for DirectX 11 needs Windows, so these games have no fallback for older cards.

### The add-on for Mac games on Windows

The Windows build packages games for Windows. An add-on, which the plugin installs with the build, lets it package Mac games too. Make it on a Mac from the archives of both systems. It compiles nothing of Unreal. The script makes one small Windows program with Xcode's compiler and the linker of [Emscripten's SDK](https://github.com/emscripten-core/emsdk). Pass the newest manifest, which may list the other add-ons already.

```sh
wasdengine/unreal/build.sh --out ~/unreal-build --emsdk ~/emsdk --mac-addon "combined/manifest-${source}.json"
```

The script unpacks both builds into `<out>/builds`, and collects what the Windows build lacks:

- The Shipping game program of the Mac build with the libraries that its receipt names, and `GameApp/`, the files around the program in a game's app.
- Unreal's packaging scripts for Macs, from the installed engine, with their libraries for Windows.
- `Engine/Config/Windows/WindowsEngine.ini`, by which Unreal's build tools find the game program for Macs. The Windows build has no such file.
- `MetalStandIn/`, which answers for Apple's Metal Developer Tools. Unreal looks for them before it compiles a shader for Macs, also when nothing needs them, and the plugin names it this folder.

The script stops when the Mac game program names a shader file that the Windows build does not declare. Like the build, the add-on contains parts of Epic's engine, so distribute it only in this download.

Apple's Metal Shader Converter, which Epic's engine brings for both systems, turns the shaders into Metal libraries on Windows as on a Mac. Unreal Engine 5.9 has version 3.0.6 of it for Windows and 3.1.1 for Macs. As it runs, a Mac game makes the function that reads a mesh's vertices with the converter that it brings, and links it to the shaders that were packaged. The converter stamps its version into every function, and Metal links no two whose stamps differ, so a game made on Windows would end as it starts. The plugin therefore turns on Unreal's setting `StripIndividualMetalLibs`, with which Unreal runs `metal-strip` on each shader, and the stand-in for that tool renames the minor version and the patch in the stamp, so that Metal compares only the major version.

This holds while both versions describe the vertices alike, so the script stops when the engine brings other versions than `CONVERTERS` in `mac_addon.py`. Then make the add-on with the new versions in `CONVERTERS`, export a game with it on a Windows PC, and check that the game starts on a Mac before you commit the change. After a change of what the stand-in writes, raise the first number of the version that it reports, since Unreal keeps finished shaders under names that contain it.

### The add-ons for browser games

Epic calls its support of browsers a preview in Unreal Engine 5.9. Epic Games Launcher installs it as a component of the engine, whose game program Emscripten's SDK compiles. An add-on for each of the two builds brings the compiled program, so users need neither. The program is the same in both, and a Mac makes both.

To make it, add the component in the Launcher: **Develop**, then **Tools**, then the "…" button beside **Launch**, then **Manage modules and plugins**, then `platform_Wasm` under **Modules**, then **Modify**. Install the version of [Emscripten's SDK](https://github.com/emscripten-core/emsdk) that `Engine/Platforms/Wasm/Build/EmscriptenVersion.txt` then names. The script needs Node.js too. Pass the manifest that lists the builds, which may list the add-on for Windows games already. The script makes an add-on for each build that the manifest lists.

```sh
wasdengine/unreal/build.sh --out ~/unreal-build --emsdk ~/emsdk --web-addon "combined/manifest-${source}.json"
```

The script compiles the Shipping game program of `game/` for browsers, unpacks each build into `<out>/builds`, and collects for it:

- The game program, its script, and its receipt, which names only files that the build and the add-on hold.
- The program's copy in Brotli's best compression. Unreal compresses the program of every browser game anew, which takes minutes. The plugin has Unreal compress with quality 9 and puts this copy into the game.
- What packaging reads of Epic's component: its settings, content, shaders, page, packaging script, that script's libraries for the build's system, and the descriptors that let the build's plugins run in browsers. The Windows build holds Epic's editor libraries for browsers already.
- `EmscriptenStandIn/`. Unreal's packaging looks for the SDK also when a game has no code to compile. The folder answers with the SDK's version file and a compiler that only fails, `em++` on a Mac and `em++.bat` on Windows, and the plugin points `WASM_EMSDK_ROOT` at it.
- `targets/web/NOTICES.txt`, the notices of the software of others in the game program, which the plugin adds to every browser game. The script reads what the linker took and stops at a library that `web_addon.py` does not name.

The script also stops when the program names a shader file that the build does not declare. Like the build, the add-ons contain parts of Epic's engine, so distribute them only in this download.

## Shared files

Core Data travels in the engine archives. It accounts for about 6.18 GB unpacked in Epic's Mac build 61469031. The installer uses the manifest for the actual download and disk requirements. Core Data alone does not guarantee a ready character. Unreal prefers a preset that already has a facial rig and high-resolution textures. The optional **Enable with Epic** action in Settings runs the compiled editor module `WasdMetaHumanSignIn` in a separate empty project. Verify that the plugin archive contains this module and test Epic’s account portal on each target platform before distribution. Only opted-in users can request rigging and source textures for stock presets. Automatic creation can fall back to MakeHuman locally. The engine license step still applies.

### runtime.json

| Field | Meaning |
|---|---|
| `format` | `1` |
| `version` | The build's version, such as `5.9.0-wasd.2`, which the plugin's `ownBuildVersion` names |
| `unreal`, `build` | Epic's version and build of the engine it was made from |
| `platform`, `arch` | `darwin`, `arm64` or `win32`, `x64` |
| `plugins` | Every plugin of the build. A project that turns on one which neither this list nor its own folders hold is refused before Unreal starts, since Unreal ends at a missing plugin, on a Mac at times only at the deadline of its start |
| `runtimePlugins` | Those with code that games load |
| `gamePlugins` | Those that the game program holds; packaging refuses a project that turns on another one of `runtimePlugins` |
| `shaderPlugins` | Those of `gamePlugins` whose shaders the game program needs at its start, which packaging turns on while it cooks |

### targets/windows.json, targets/macos.json, and targets/web.json

Each file describes an add-on in the build's folder. The plugin installs a build with every add-on that its manifest lists at once. When a build is there already, it moves an add-on's files into place one after the other and this file last, so a build without it has no complete add-on. No two add-ons may bring the same file, because replacing one would delete it.

| Field | Meaning |
|---|---|
| `format` | `1` |
| `id` | The first 16 hexadecimal digits of the SHA-256 over the other fields and the files. The plugin replaces an add-on when the manifest that it pins lists another ID. |
| `build` | Epic's build of the engine, the same as in `runtime.json` |
| `gamePlugins` | The plugins that the add-on's game program holds; packaging refuses a project that turns on another one of `runtimePlugins` |
| `shaderPlugins` | Those of them that the build has and whose shaders the game program needs at its start |
| `plugin` | Windows only: the `.uplugin` file of the editor plugin |
| `metal` | Macs only: the folder that answers for Apple's Metal Developer Tools |
| `web` | Browsers only: `sdk`, the folder that answers for Emscripten's SDK; `notices`, the file of notices; and `program`, the game program's SHA-1 with its compressed copy, `packed` |
| `files` | The add-on's other files, which a replacement deletes first |

## Manifest and archives

`build.sh` writes into `<out>/release/` the archives `unreal-<version>-darwin-arm64.<n>.tar.xz`, the plugin's archive `unreal-<version>-darwin-arm64-plugin-<source>.tar.xz`, `manifest-<source>.json`, and `RELEASE-NOTES.md`. `<source>` is the first 16 hexadecimal digits of the SHA-256 over the plugin files that the package ships, the `.uplugin` file and `Source`, without the names that packaging leaves out, such as `.DS_Store`; the plugin computes the same digits from its copy of the files, so a `.DS_Store` file that Finder left in a checkout changes neither.

Windows produces `unreal-<version>-win32-x64.<n>.tar.gz` and `unreal-<version>-win32-x64-plugin-<source>.tar.gz`. Windows' system `tar.exe` extracts the gzip archives. Keep the same checkout, line endings, build version and plugin source on both build hosts.

Each platform entry in `artifacts` names Epic's build, the unpacked file count and byte count, `creatorDataSha256`, the engine archives in `parts` and the compiled `plugin` archive with its source ID. Every archive has a URL, byte count and SHA-256.

`creatorDataSha256` identifies the inventory under `Optional/`. For each file in path order, SHA-256 receives the UTF-8 bytes of its relative path with forward slashes, a NUL, the decimal byte count and a newline. Staging compares this inventory with the installed engine. Archive hashes protect file contents. For a plugin update, `build.sh --parts-from <earlier manifest>` reuses engine archives only for the same version, platform, Epic build and Core Data inventory. If Core Data changes, use a new build version and pack all archives.

The plugin downloads the manifest from `ownBuildManifestUrl`, checks it against `ownBuildManifestSha256`, and rejects a plugin compiled from different source. It downloads missing archives under `<dataRoot>/engine/` as `.part-<sha256>`, keeps completed downloads after a failure, and checks each archive. It unpacks into a hidden folder, verifies `runtime.json` and the Core Data inventory, and moves the build into place under a file lock. Installation needs room for the missing archives, the unpacked build with its add-ons, and 2 GB more. Once the build is in place the installer deletes the archives.

`--windows-addon`, `--mac-addon`, and `--web-addon` pack an add-on as `unreal-<version>-darwin-arm64-windows-games-<id>.<n>.tar.xz`, `unreal-<version>-win32-x64-macos-games-<id>.<n>.tar.gz`, `unreal-<version>-darwin-arm64-web-games-<id>.<n>.tar.xz`, or `unreal-<version>-win32-x64-web-games-<id>.<n>.tar.gz` beside the archives of the manifest they are given. They leave that manifest as it is, because released versions of WASD Engine pin it, and write one named after the IDs of all its add-ons, such as `manifest-<source>-<id>.json`. There, `targets.windows`, `targets.macos`, or `targets.web` of the platform entry lists the add-on's ID, unpacked file count and byte count, and archives. `--parts-from` keeps the add-ons for a plugin update.

The archives that a run packs get addresses in the release `unreal-<version>`. GitHub adds no files to a published release of WASDEngine/WASD-Engine, whose releases are immutable, so a new plugin or add-on for a build that is published goes into a release of its own. Pass its tag with `--release`, such as `unreal-<version>-add-ons.1`. The archives that the new manifest takes over from an earlier one keep their addresses, and `RELEASE-NOTES.md` describes only the release that gets the new ones.

## Local installation on macOS

```sh
# Clone the engine, compile, stage, and pack: <out>/release holds the archives and the manifest.
wasdengine/unreal/build.sh --out ~/unreal-build

# Also install the build where the Unreal plugin of a source checkout finds it.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime"

# After a change of the plugin's source: compile the plugin alone into the installed build.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime" --plugin-only

# Make the add-on for Windows games, and install the Mac build together with it.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime" --windows-addon "combined/manifest-${source}.json"

# Then the add-ons for browser games, from the manifest that the command above printed last, and install the Mac's.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime" --emsdk ~/emsdk --web-addon "combined/manifest-${source}-${id}.json"

# Make the add-on for Mac games, which only Windows PCs install, from the manifest that was printed last.
wasdengine/unreal/build.sh --out ~/unreal-build --emsdk ~/emsdk --mac-addon "combined/manifest-${source}-${ids}.json"
```

`build.sh --help` lists every option. The plugin package's `runtime/` folder is ignored by Git, and Desktop packaging stops when it is in the app. A source checkout uses a build there instead of a download, once the user accepted Epic's license.

## Check both builds

Bring the two release directories together locally, keeping the original archives beside each manifest. Use a fresh output directory. The merge checks both targets, their plugin source and release location, and the archive sizes and hashes. It writes a single manifest and reports the SHA-256 for the app to pin.

```sh
python3 -I -B wasdengine/unreal/runtime.py merge --manifest "mac/manifest-${source}.json" --manifest "win/manifest-${source}.json" --out combined
python3 -I -B wasdengine/unreal/runtime.py verify --manifest "combined/manifest-${source}.json"
```

Use the plugin source ID from the filenames for `source`. Run checks on the development Mac and the Windows x64 build host. The checkout's `packages/gamedev/unreal/runtime/` must be absent so it cannot take precedence over the download.

Point `WASD_UNREAL_RELEASE_DIR` at the release directory and run the following from the repository root.

```sh
pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests/own-build.e2e.ts --reporter verbose
```

The default check confirms that an agent cannot authorize an installation. It serves the candidate over loopback, checks the native installer in a temporary folder, and verifies the plugin and Core Data. It leaves the user's preferences and installation alone. Check that the installer fetched only this computer's archives and that their total matches the manifest.

For the game test, set `WASD_UNREAL_TEST_GAME=1` and repeat the command. The tester opens the one-time link printed by the suite, reads the license and export notice, and chooses **Accept and install**. An agent must never do this for the tester. This test downloads into a temporary profile, creates and edits a Blueprint game, plays it, exports it, and checks that an asset which uses a missing plugin stays unsaved until it is saved on purpose, and that a project with C++ code is refused. For the character checks, set `WASD_UNREAL_HUMAN_GLB` to a MakeHuman GLB exported for Unreal and `WASD_UNREAL_TEST_CREATOR=stock` to exercise an incomplete stock preset with Epic services off. Use `WASD_UNREAL_TEST_CREATOR=1` when a prepared local preset is available. Verify jaw, gaze and blink controls after reopening the project. Record which tests ran and whether the host supported graphics. An archive verification alone does not establish rendering or export compatibility.

## Release

1. Confirm the publisher has [filed the Release Form with Epic](https://www.unrealengine.com/release) for this engine product before distribution or export. Keep the filing and rights review with the publisher. Check the [Unreal Engine agreement](https://www.unrealengine.com/eula/unrealengine) that ships with the licensed version, including sections 3, 4, 6, 7, 9 and 20. Confirm coverage of the compiled plugin and its linking permission, Creator and Core Data, EOS, third-party software, Metal shader converter, FBX and Windows redistributables. Review royalties and recordkeeping with the publisher for this distribution.
2. Build both targets from the same clean revision of the runtime and plugin. Record the source revision, Epic build and plugin ID. [Check both builds](#check-both-builds) and retain the verified combined manifest. Use a new runtime version if the runtime contents change. A plugin-only update can reuse existing runtime archives, with [a release of its own](#manifest-and-archives). Then make [the add-on for Windows games](#the-add-on-for-windows-games-on-a-mac), export a game with it on a Mac, and play that game on a Windows PC with DirectX 12 graphics. Make [the add-on for Mac games](#the-add-on-for-mac-games-on-windows), export a game with it on a Windows PC, and play that game on a Mac with an M2 or later and macOS 15. Make [the add-ons for browser games](#the-add-ons-for-browser-games) from the manifest that lists the other two, export a game with each on its system, and play those games in Chrome, Edge, and Safari from a server that sends the headers of Epic's guide. Open each game a second time too, since it then starts from the files that the browser kept. The last manifest takes the place of the combined one in the steps below. For a runtime that is already released, make the add-ons with `--release <tag>` and publish them as the release of that tag, at the source revision of the add-ons.
3. Keep the independent-fork disclosure in the app, primary README, user guide, download page, release notes and headless version output. Users must see the notice that exported games contain Unreal technology and agree to Epic's terms for those games, including royalties. The local `agreement.json` records the agreement version, export notice revision and acceptance time. Change the revision when the scope of that notice changes.
4. In WASDEngine/WASD-Engine, create a draft for `unreal-<version>` at the runtime source revision. Use the combined `RELEASE-NOTES.md` as the description. Attach the combined manifest and every archive that it lists in this release. Check their names, sizes and SHA-256 values before publishing, since a published release keeps its files as they are. Publish as a runtime prerelease with `--prerelease --latest=false` to keep the Desktop update feed on the app release.
5. Verify the public manifest and assets without credentials. Pin the exact URL and SHA-256 of the combined manifest in `packages/gamedev/unreal/src/index.ts` together with its `ownBuildVersion`. Keep every archive used by an existing release available. The Desktop installers must continue to contain no part of Unreal Engine.
