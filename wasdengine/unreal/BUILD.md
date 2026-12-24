# Unreal Engine build

The Unreal plugin (`@deepseek-ai/dsh-unreal`) prefers WASD Engine's own build on Apple silicon Macs, including those with Epic's Unreal Engine and Xcode. Setting `engineRoot` explicitly selects an external engine. Without a local build or published manifest, the plugin looks for Epic's installation. The build is a fork of Unreal Engine that WASD Engine maintains independently of Epic Games: the parts of Epic's Unreal Engine 5.9.0 for Macs that make, run, and package games made with Blueprints, a game program compiled from Epic's source, WASD Engine's plugin compiled for it, and two stand-ins that answer Unreal's questions about Xcode. It holds no compiler, so its games have no C++ code of their own. The Desktop app ships none of it: once the user picks Unreal Engine and accepts Epic's license in the app, the plugin downloads the archives that a manifest lists into `<dataRoot>/engine/<version>/`. Windows PCs get no such build; they need Unreal Engine and Visual Studio.

| Path | Role |
|---|---|
| [build.sh](build.sh) | Compiles the game program and the plugin with an installed Unreal Engine and Xcode, stages the build, packs it, and optionally installs it. |
| [selection.py](selection.py) | Which files and plugins of the installed engine the build takes. |
| [runtime.py](runtime.py) | Stages, packages, installs, and verifies the build, and computes the digits that name the plugin's source. |
| [game/](game) | The project of the game program, `WasdGame`, whose plugin list decides what packaged games hold. |
| [xcode-stand-in/](xcode-stand-in) | The `xcrun`, `xcodebuild`, and `Info.plist` of the stand-ins for Xcode. |
| [LICENSE-UNREAL.md](LICENSE-UNREAL.md), [NOTICE.txt](NOTICE.txt) | Epic's agreement of December 10, 2026, and the notice of the fork, which the build carries as `LICENSE.md` and `NOTICE.txt`. |
| [test_build.py](test_build.py), [test_runtime.py](test_runtime.py) | Tests of `build.sh`'s clone of the engine and of `runtime.py`. |

## The build

Use a Mac with Apple silicon, Xcode and Unreal Engine 5.9 from Epic Games Launcher. In the options for this engine, install **Templates and Feature Packs** and **MetaHuman Creator Core Data**. The full build runs `runtime.py check-creator` before cloning or compiling. To run this check alone, use `python3 -I -B wasdengine/unreal/runtime.py check-creator --engine "/Users/Shared/Epic Games/UE_5.9"`.

`build.sh` leaves the installed engine untouched. It makes an APFS clone in `<out>/engine` for logs and intermediate files and replaces it when `Engine/Build/Build.version` changes. In the clone, `RunUAT.sh BuildPlugin` compiles WASD Engine's plugin for arm64 from the files that the plugin package ships. UnrealBuildTool compiles the game program from `game/` in its Development and Shipping configurations. Both receipts must include `MetaHumanCharacter`, `MetaHumanSDK` and `RigLogic` so that assembled characters work in packaged games.

`runtime.py stage` copies these files from the installed engine.

- The arm64 code and libraries from the receipts of `UnrealEditor` (without its window application), `ShaderCompileWorker`, `InterchangeWorker` and `UnrealPak`.
- The plugins that `game/WasdGame.uproject`, WASD Engine's plugin and the five Blueprint templates use, with their dependencies. These include Creator, its Core Data under `Engine/Plugins/MetaHuman/MetaHumanCharacter/Content/Optional` and the EOS SDK library that Creator uses to authenticate with Epic.
- The templates `TP_BlankBP`, `TP_FirstPersonBP`, `TP_ThirdPersonBP`, `TP_TopDownBP` and `TP_VehicleAdvBP` with their shared resources, plus the engine's configuration, shaders, content, build scripts and .NET with UnrealBuildTool and AutomationTool.

It leaves out C++ headers and libraries for compiling, other platforms, the crash reporters that send reports to Epic Games, the editor's translations, Epic's shader cache of 2.4 GB, and the plugins that only the editor's window, a source control system, or a store use. The game program replaces `UnrealGame` and `UnrealGame-Mac-Shipping`, the programs that Unreal's packaging copies into every game, and the files that Xcode put around it become `GameApp/`, from which WASD Engine makes a game's app without Xcode: its `Info.plist` names the game by placeholders that the plugin fills in as text. Then the plugin compiled for the build goes into `WasdEngine-<source>/`.

Unreal checks for Xcode before it compiles a shader, and Xcode's license forbids passing Xcode on. `XcodeStandIn/Libraries.app` and `XcodeStandIn/Source.app` each hold an `xcrun` and an `xcodebuild` that answer those checks, and the plugin points `DEVELOPER_DIR` at one. With `Libraries.app`, which says that it is Xcode 16.0, Unreal compiles shaders into Metal libraries through Apple's Metal shader converter, which the engine brings along; that takes shader model 6, which needs a Mac with an M2 or later and macOS 15. A Mac with an M1 or macOS 14 runs its games and editors with `-sm5` and `Source.app`, which says that it is Xcode 9.0, so that Unreal keeps shaders as Metal source code, which macOS compiles as the game runs. Packaging always cooks Metal libraries, because Epic's templates target shader model 6 alone, so packaged games need an M2 and macOS 15.

Core Data travels in the engine archives. It accounts for about 6.18 GB unpacked in Epic's Mac build 61469031. The installer uses the manifest for the actual download and disk requirements. Generating a character also needs an Epic account with access to the texture and rigging services.

### runtime.json

| Field | Meaning |
|---|---|
| `format` | `1` |
| `version` | The build's version, such as `5.9.0-wasd.2`, which the plugin's `ownBuildVersion` names |
| `unreal`, `build` | Epic's version and build of the engine it was made from |
| `platform`, `arch` | `darwin`, `arm64` |
| `plugins` | Every plugin of the build; a project that turns on another one is refused before Unreal starts, since Unreal waits forever for a missing plugin |
| `runtimePlugins` | Those with code that games load |
| `gamePlugins` | Those that the game program holds; packaging refuses a project that turns on another one of `runtimePlugins` |
| `shaderPlugins` | Those of `gamePlugins` whose shaders the game program needs at its start, which packaging turns on while it cooks |

## Manifest and archives

`build.sh` writes into `<out>/release/` the archives `unreal-<version>-darwin-arm64.<n>.tar.xz`, the plugin's archive `unreal-<version>-darwin-arm64-plugin-<source>.tar.xz`, `manifest-<source>.json`, and `RELEASE-NOTES.md`. `<source>` is the first 16 hexadecimal digits of the SHA-256 over the plugin files that the package ships, the `.uplugin` file and `Source`, without the names that packaging leaves out, such as `.DS_Store`; the plugin computes the same digits from its copy of the files, so a `.DS_Store` file that Finder left in a checkout changes neither.

Each platform entry in `artifacts` names Epic's build, the unpacked file count and byte count, `creatorDataSha256`, the engine archives in `parts` and the compiled `plugin` archive with its source ID. Every archive has a URL, byte count and SHA-256.

`creatorDataSha256` identifies the inventory under `Optional/`. For each file in path order, SHA-256 receives the UTF-8 bytes of its relative path with forward slashes, a NUL, the decimal byte count and a newline. Staging compares this inventory with the installed engine. Archive hashes protect file contents. For a plugin update, `build.sh --parts-from <earlier manifest>` reuses engine archives only for the same version, platform, Epic build and Core Data inventory. If Core Data changes, use a new build version and pack all archives.

The plugin downloads the manifest from `ownBuildManifestUrl`, checks it against `ownBuildManifestSha256`, and rejects a plugin compiled from different source. It downloads missing archives under `<dataRoot>/engine/` as `.part-<sha256>`, keeps completed downloads after a failure, and checks each archive. It unpacks into a hidden folder, verifies `runtime.json` and the Core Data inventory, and moves the build into place under a file lock. Installation needs room for the missing archives, the unpacked build and 2 GB more. Once the build is in place the installer deletes the archives.

## Build locally

```sh
# Clone the engine, compile, stage, and pack: <out>/release holds the archives and the manifest.
wasdengine/unreal/build.sh --out ~/unreal-build

# Also install the build where the Unreal plugin of a source checkout finds it.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime"

# After a change of the plugin's source: compile the plugin alone into the installed build.
wasdengine/unreal/build.sh --out ~/unreal-build --install "$PWD/packages/gamedev/unreal/runtime" --plugin-only
```

`build.sh --help` lists every option. The plugin package's `runtime/` folder is ignored by Git, and Desktop packaging stops when it is in the app. A source checkout with an empty `engineRoot` uses a build there before checking for a download or an external installation. The user still accepts Epic's license first.

## Release

The default `ownBuildManifestUrl` is empty, so the plugin offers no download. Publishing this build distributes Unreal Engine, MetaHuman Creator, Core Data and the EOS SDK library. Confirm distribution rights for these components with Epic or counsel before publishing.

1. Submit Epic's Release Form at https://www.unrealengine.com/release before distributing the build (section 20), and settle with Epic or counsel the questions below.
2. Build from a clean checkout of the commit that the release of WASD Engine names, with `build.sh --out <dir>`.
3. Create the release `unreal-<version>` of WASDEngine/WASD-Engine with the archives and `manifest-<source>.json`, and `RELEASE-NOTES.md` as its notes, which say that the build is a fork maintained independently of Epic Games, link Epic's agreement, and carry Epic's trademark and copyright lines.
4. Pin the manifest's URL and the SHA-256 that `build.sh` prints as the defaults of `ownBuildManifestUrl` and `ownBuildManifestSha256` in `packages/gamedev/unreal/src/index.ts`, and `ownBuildVersion` when it changed.

What Epic's agreement of December 10, 2026 asks of a distributed fork, and how WASD Engine meets it:

| Section | Condition | In WASD Engine |
|---|---|---|
| 2 | Downloading or using the engine, also through an AI agent, is agreement to it | The engine's card in the introduction and Settings › General links the agreement and installs the build only after **Accept and install**, which `<dataRoot>/agreement.json` records with the agreement's version and time; no agent can accept it, and the build downloads only after that press in the same run of the app, never for the record alone, which an agent could write |
| 3 | Source code passed on carries a copy of the agreement and a notice | `LICENSE.md` and `NOTICE.txt` in the build |
| 4 | Object code passed on carries terms that disclaim warranties and liability for Epic | `LICENSE.md` |
| 7 | An Engine Product says prominently in its interface, readme, release notes, download pages, and user documentation that it is a fork maintained independently of Epic Games, and a headless one in its start-up banner, version output, or API metadata | The engine's card, `unreal_run`'s result, which names the build when it names the version, `RELEASE-NOTES.md`, and this file; the download page and the user guide are still to do |
| 7 | Games made with it come with a notice that binds their users to the agreement, including its royalties | Packaged games carry nothing yet: open question |
| 9(a) | Epic's trademark and copyright lines | `RELEASE-NOTES.md`, `NOTICE.txt` |
| 9(b) | The third parties' licenses of `Engine/Source/ThirdParty/Licenses` | Kept in the build; not reviewed one by one |
| 20 | The Release Form before distributing an Engine Product | Not submitted |
| 21, 22 | A royalty of 5% on gross revenue above the first US$1 million, quarters under US$10,000 exempt, and whether "solely a development tool" applies to WASD Engine (22(b)(iv)(a)) and which of its revenue counts (22(a)) | Open questions for Epic or counsel |
| 25 | Records of the notices that users got | Acceptance is recorded only on the user's computer |

Two more questions need an answer before a release: WASD Engine's plugin is GPL-3.0-only, which a build linked with Unreal Engine can carry only with an additional permission or another license from its owners (agreement section 6), and the terms of Apple's Metal shader converter library, `libmetalirconverter.dylib`, and of Autodesk's FBX SDK, which the build carries, are unreviewed.
