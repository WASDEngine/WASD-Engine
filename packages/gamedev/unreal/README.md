---
description: "Unreal Engine for the agent, for deployments and maintainers configuring how the unreal_project, unreal_run, unreal_play, unreal_logs, unreal_stop, unreal_tools, unreal_edit, unreal_python, and unreal_package tools find the user's own Unreal Engine 5.9 or install WASD Engine's own build of it, compile WASD Engine's plugin for the user's engine, start games and windowless editors on a Mac or a Windows PC, package a game, and export one for Windows, macOS, and browsers, or changing that plugin or that build."
kind: "package-reference"
---

# @deepseek-ai/dsh-unreal

English | [中文](README.zh.md)

## Summary

The Unreal plugin lets the agent make, edit, run, test, package, and export Unreal Engine 5.9 games while the user's [choice of engines](../game-engines/README.md) includes Unreal. Unreal runs without a window, in the user's engine from Epic Games or, once installed, in WASD Engine's own build. This fork of Unreal Engine is maintained independently of Epic Games and downloads after the user accepts Epic's license. The game plays in the Game tab, and a windowless editor changes levels, Blueprints, and assets. The Desktop app ships no part of Unreal Engine. Agents connected to WASD Engine's MCP server get these tools.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Default composition

The fork patch file [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) inserts this row into every Web and Desktop profile:

```yaml
- id: unreal
  name: '@deepseek-ai/dsh-unreal'
  config:
    dataRoot: !!js dshHomePath('unreal')
```

The plugin needs the `godot` row, whose service runs its games and shows them in the Game tab, and the `game-engines` row, which holds the user's choice. Without the `gameMcp` service, connected agents get no tools; without an `attachments` service, or with a model that takes no images, results have no pictures.

| Option | Default | Meaning |
|---|---|---|
| `dataRoot` | required | Absolute folder for WASD Engine's compiled plugin, its downloaded build of Unreal Engine, the user's acceptance of Epic's license, the [exports](#exports) in the making, and records of [unfinished games and projects](#packaging) |
| `engineVersion` | `5.9` | The Unreal Engine release to use, `major.minor` |
| `engineRoot` | empty | An absolute folder containing `Engine` selects that engine alone, and the user is offered no other. Empty selects WASD Engine's own build once it is installed and the user accepted its license, and until then the engine in Epic's launcher records or default folder. See [Which Unreal Engine runs](#what-the-user-installs) |
| `ownBuildVersion` | `5.9.0-wasd.2` | The version of [WASD Engine's own build](#own-build) |
| `ownBuildManifestUrl` | [Release manifest](https://github.com/WASDEngine/WASD-Engine/releases/download/unreal-5.9.0-wasd.2-add-ons.1/manifest-0fedcf60765eab9e-3a5bfa2ce27fe2ba-077d4cc91edab863-2bbbf8e6f5f06f35.json) | URL of the build's manifest, which [`BUILD.md`](../../../wasdengine/unreal/BUILD.md#manifest-and-archives) describes: an `https` URL, or an `http` URL of this computer; empty disables new downloads but still allows an installed build |
| `ownBuildManifestSha256` | `35a392d46922404a7a020c964365f381f43f83233bc0f2e22996a56c94ba0c36` | SHA-256 of that manifest, in lowercase hexadecimal; empty takes the manifest unchecked |
| `engineArgs` | `[]` | More command-line options for every game and editor that starts. Nothing checks them, so leave out those that open a window, which [`unreal_run` refuses](#the-game) |
| `width`, `height` | `1280`, `720` | Size of the game's picture in pixels when a start names none; a start may name 1 to 16384 for each, with at most the pixels of 7680x4320 |
| `maxFps` | `60` | Most frames per second of a game; a project's own lower limit stays, also one that the game sets while it runs |
| `streamFps` | `60` | Frames per second, 1 to 60, that a window gets which cannot show [the game's own picture](#the-game), as every window on Windows |
| `streamMaxWidth` | `1920` | Largest width of those frames in pixels, 64 to 4096 |
| `startTimeoutMs` | `1200000` | Deadline of a game's or an editor's start, 20 minutes, since the first start of a project compiles its shaders |
| `stopGraceMs` | `3000` | Grace between asking a process to end and ending it; one that ignores the request takes it twice, which must fit into the few seconds that a closing app waits |
| `callTimeoutMs` | `600000` | Deadline of one call of the editor's tools; the editor ends when it passes |
| `humanTimeoutMs` | `2700000` | Deadline for a local human import or preset assembly. The longest of this, `startTimeoutMs`, and `callTimeoutMs` is also the time after which Unreal itself ends an editor that stands still, which would otherwise be 15 minutes |
| `editorIdleMs` | `600000` | How long an unused windowless editor stays |
| `maxEditors` | `2` | Most windowless editors at once; each takes several GB of memory |
| `buildTimeoutMs` | `3600000` | Deadline of compiling WASD Engine's plugin or a project's C++ code, and of unpacking one archive of WASD Engine's build or reading the free space for it |
| `packageTimeoutMs` | `7200000` | Deadline of packaging a game |
| `checkIntervalMs` | `5000` | Time between two looks for an Unreal Engine, an Xcode, or a Visual Studio that the user installs, and from a failed read of the own build's manifest to the next read |
| `outputBytes` | `8388608` | Bytes of output kept per stream of a process |

Each option that ends in `Ms` takes at most `2147483647`, the longest time that Node waits for.

The limits of game runs, such as how many run at once and the memory that a start needs, are those of the [`godot` row](../godot/README.md#use-this-package).

<a id="what-the-user-installs"></a>
### Which Unreal Engine runs

Unreal runs on Apple silicon Macs with macOS 14 or later and on Windows x64, with WASD Engine's [own build](#own-build) or with an Unreal Engine that the user installed from Epic Games. While `engineRoot` is empty, the plugin selects one of them by itself:

| WASD Engine's own build | The engine that runs |
|---|---|
| Installed, and the user accepted its license | The own build. After an update of WASD Engine, a start waits for the small download of the plugin's new version. The plugin looks for no other engine |
| Not installed, downloading, failed to install, or not accepted yet | The engine from Epic Games, once it and its compiler are there. Until then, the own build's state shows, such as the request to accept the license, which stands under the engine's state while the Epic Games Launcher installs or updates the engine |

The card and the Settings row of a working engine from Epic Games offer the own build under it and show how its download goes, for which no tool and no game waits. Once the build is in place, the next start uses it: a running editor starts again with it at its next call, unless the editor holds unsaved changes, and a running game keeps its engine until it starts again. The plugin leaves the files of the engine from Epic Games as they are.

WASD Engine's own build runs no project with C++ code. To run one after installing that build, set `engineRoot` to the folder of the engine from Epic Games in `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (in the Desktop app, `~/.wasdengine/profiles/desktop/cordis.patch.yml`) and restart WASD Engine. The patch replaces the row's whole `config`, so it has to keep `dataRoot`, without which the plugin does not load:

```yaml
- id: unreal
  config:
    dataRoot: !!js dshHomePath('unreal')
    engineRoot: '/Users/Shared/Epic Games/UE_5.9'
```

Write a Windows path in single quotes too, such as `'C:\Program Files\Epic Games\UE_5.9'`: in double quotes, YAML takes its backslashes for escapes. Every Unreal project of that profile then uses that engine, and WASD Engine no longer offers its own build. An engine from Epic Games needs a compiler, and the user installs both:

- **Unreal Engine 5.9** with the [Epic Games Launcher](https://www.unrealengine.com/download), under Epic Games' license. The installation's option "Templates and Feature Packs" holds the templates that new projects start from.
- **Xcode** on a Mac, from the App Store, opened once so that its license is accepted. Unreal compiles code and shaders with it; Apple's command line tools alone are not enough. The plugin uses the Xcode that the user selected, in Xcode's settings or with `xcode-select`, or that their own `DEVELOPER_DIR` names. Where the system names none, as while the command line tools are selected, it uses `/Applications/Xcode.app`; an Xcode with another name or in another place works once the user selects it. Unreal Engine 5.9 accepts Xcode 15.2 to 27.9.
- **[Visual Studio](https://visualstudio.microsoft.com/downloads/) 2026, or 2022 from version 17.14**, on Windows, with the workloads "Desktop development with C++", "Game development with C++", and ".NET desktop development". Visual Studio 2026 also needs "MSVC Build Tools v14.50 for x64/x86" from its individual components: its workloads bring along the newest compiler, while Unreal Engine 5.9 is made for 14.50 and refuses 14.51. The free Community edition is enough. The plugin looks for a Visual Studio with a C++ compiler; a build that misses another part fails and says what to add.

While the user builds games with Unreal and the own build is not in place, the plugin looks every `checkIntervalMs` for an engine from Epic Games and its compiler that are not there yet, also while the own build downloads or after that failed. Once both are there, it compiles its own plugin for the engine's build into `<dataRoot>/plugin/<build>-<hash>/`, about 20 seconds on an Apple M5 Max, after downloading Apple's Metal compiler when Xcode lacks it. An update of Unreal Engine or of the plugin's C++ code compiles it again; an update of its Python scripts does not. Each compilation first deletes what no Host used for a day beside that folder, such as plugins for earlier engines; each run marks the plugin that it uses, so a plugin that another Host runs stays, as does a folder that it still compiles in. Nothing changes in the engine's folder besides the files that Unreal's own tools write there, and nothing in a project refers to WASD Engine.

Epic services for character creation are off by default. `game_create_human` first looks for a locally rigged and textured MetaHuman in Creator's installed presets and the project's Presets Directories. It skips unsaved edits. Both managed builds include Creator and Core Data, and the engine card reports whether those files are present. A stock preview can still lack a facial rig or full-resolution sources: the 29 presets that come with Core Data lack these textures, so without Epic only a preset that the user prepared is ready. Automatic creation falls back to MakeHuman locally when no preset is ready and the project is safe to retry. It also falls back when the editor would have to restart, to load Creator, to move to the installed engine from one that lacks Creator, or to delete what an earlier assembly left, but holds unsaved changes, which that would lose. A MakeHuman import needs no restart, and the result's `note` says to save the project and then ask for `creator: "metahuman"`. In a project that enables Creator itself, the running editor has it loaded already and goes on. The tool stops and says why while the editor still finishes the work of a stopped call, or cannot start because `maxEditors` others are at work.

Under **Settings › General › Game engines › High-fidelity MetaHumans**, choose **Enable with Epic**. A separate headless Unreal process opens an empty project and asks Epic to reuse its session or open its account portal. Epic's SDK manages sign-in. WASD Engine saves only the preference in the profile. Cancelling or failing sign-in keeps the option off. To reconnect an expired session, turn the option off and enable it again.

When enabled, the same tool can request face and body texture sources from Epic for a selected stock preset and send the preset's face geometry to Epic for rigging. Project presets stay local. Requests run per character, including calls by connected agents. The default becomes `cinematic` for MetaHuman. Both `cinematic` and `hero` request sources up to 8K, while `game` and `crowd` request 2K. Assembly can reduce individual texture sizes. **Turn off** keeps future character requests local. It leaves in-progress work, saved project assets and Epic's own session intact. While Epic is enabled, neither the reason why an assembly failed nor a `note` quotes anything of Unreal's log, which can name the user's Epic account.

Use `creator: "makehuman"` to go straight to MakeHuman, which needs no Epic account. Unreal imports its GLB under `/Game/People/<name>` and combines its meshes, which share a skeleton, into one skeletal mesh. The brows, the lashes, and the masked hair get the parent material `MI_Default_Mask_DS` that Unreal has for a glTF mask: with Substrate, its importer makes them translucent, which draws strands in the wrong order and with a pale edge. Every material of a human with morph targets is marked for use with them. Without the mark, only an editor adds it by itself, and a game draws a part in Unreal's gray default material as soon as a morph target moves it. The tool checks that Unreal saved that mesh with a body rig and with each morph target that moves a point by at least half a millimeter. Except at `crowd` quality, the human also needs its eye bones and the morph targets `blink_l`, `mouth_open` and `smile`. Use `set_morph_target` on a skeletal mesh component to animate these with weights from 0 to 1, or ARKit names such as `jawOpen`, `eyeBlinkLeft` and `mouthSmileRight`.

Use `creator: "metahuman"` to require a MetaHuman or `metahuman_preset` to require one by name. Both options stop with an error if no matching preset is ready.

The preset keeps its age and skin textures. Outfit styles adjust supported garment colors. `hero` uses Optimized High, `game` Medium, `crowd` Low and `cinematic` the Cinematic pipeline. The tool verifies the assembled Blueprint before enabling Creator in the project and returns the editable character and Blueprint under `/Game/MetaHumans/<name>`. An error that Unreal logged during an assembly that is complete goes into the result's `note`. If assembly may have left partial assets or its outcome is unknown, the tool stops even in automatic mode. Check the project assets before retrying.

Before a MakeHuman model is built, the plugin refuses a project that cannot take it: one of a newer Unreal Engine, one of an older one until a call passes `convert: true` as for [the tools that save assets](#the-tools), and one that has a human of that name.

<a id="own-build"></a>

The [managed builds](../../../wasdengine/unreal/BUILD.md) contain Unreal Engine 5.9.0 and support Blueprint games without Epic Games Launcher, Xcode or Visual Studio. In the introduction or Settings › General the user reads Epic's license and presses **Accept and install**. Only that press authorizes a build download in the current run of the app. The notice explains that exported games include Unreal Engine technology and that Epic's license and royalty obligations cover them. The press names the version of the license and the notice that the window showed, and the plugin refuses it when either is not the current one, as from a page that stayed open while WASD Engine updated. The record in `<dataRoot>/agreement.json` allows reuse of an installed build after a restart and plugin-only updates. A new license, a revised export notice, a new build download or an unreadable record requires fresh consent.

When a release is configured, the same background installation downloads the build, its compiled plugin, Creator Core Data and the build's [add-ons](#exports) into `<dataRoot>/engine/`. The manifest at `ownBuildManifestUrl` supplies download and unpacked sizes. While the plugin cannot read it, the card offers the build without a size, and once the manifest lists no build for this computer, the card offers none. The installer reserves an extra 2 GB, verifies the archives and checks the extracted Creator files against `creatorDataSha256` before moving the build into place. A plugin-only update reuses the existing engine and Core Data, including a build installed by another Host. A source checkout checks `runtime/win32-x64/` on Windows or `runtime/darwin-arm64/` on Mac before downloading.

The states below are those of the engine that runs games. While an engine from Epic Games and its compiler are there, that engine's state counts, and the card shows under it whether the own build is `missing`, `installing`, or `failed`. The same goes for an engine that the Epic Games Launcher installs or updates, as long as the own build is `missing`. Otherwise the own build's state counts, as it also does while the build downloads and the plugin did not compile for the engine from Epic Games.

| State | Meaning | [The card of the engine](../game-engines/README.md#what-a-state-shows) |
|---|---|---|
| `unsupported` | Neither a Mac with Apple silicon and macOS 14 or later nor a Windows PC with an Intel or AMD processor | `unsupported` |
| `missing`, needs `engine`, `xcode`, or `visualStudio` | There is no own build to offer, as with `engineRoot`, and the user has yet to install it, or to select an Xcode that is not at `/Applications/Xcode.app` | `missing` with what it needs |
| `installing`, phase `external` | The Epic Games Launcher installs or updates the engine, and there is no own build to offer, or the user has yet to accept its license | `installing` |
| `uncompiled` | Both are there; the plugin is not compiled for this build yet | `missing` |
| `installing`, phase `preparing` | The plugin compiles | `installing` |
| `missing`, needs `agreement` | WASD Engine's own build waits for the user to accept Epic's license, with the download's size once the manifest is read | `missing` with the license's link and **Accept and install** |
| `downloadable` | The user accepted the license in this run of the app, or earlier for a build that lacks only WASD Engine's plugin; the download is about to start | `missing` |
| `installing`, phase `downloading` or `extracting` | The build downloads, with the bytes received, or unpacks | `installing` with its progress |
| `ready` | Games and the editor can start | `ready` with the engine's version, and with WASD Engine's own build the license's link and the words that it is a fork |
| `failed` | Compiling failed, and the message quotes the compiler's errors, WASD Engine's build did not download or unpack, or something kept the plugin from looking, such as a full disk. When the build's server has another file than the pinned one, the message says that an update of WASD Engine brings the right one, and only **Try again** and **Accept and install** download it again, no agent's call | `failed` with **Try again** |

A tool call that finds the plugin uncompiled compiles it first; with a missing engine or missing compilers it fails and says what the user must install. In the state that needs `agreement` it fails and says that only the user can accept Epic's license, in Settings › General, or install Unreal Engine from Epic Games with a compiler instead. While the own build downloads and no other engine can run, it says to try again in a few minutes. After a failed download, a call starts another one only where no other engine can run, and never after a wrong file; beside a working engine from Epic Games only the own build's **Try again** and **Accept and install** start one. When only the plugin of a newer WASD Engine failed to download for a build that is there, the message also names `engineRoot`, since no other engine runs until that download succeeds.

<a id="the-tools"></a>
### The tools

| Tool | What it does |
|---|---|
| `unreal_project` | Creates a project from one of Epic's templates, `first_person`, `third_person`, `top_down`, `vehicle`, or `blank`, with one of the template's variants, such as `Combat`, or in C++ with the user's own engine, as the editor's project browser does. The game opens the variant's map. It refuses a folder that holds a project, or anything under a name that a new one takes, such as `Content`, in any letter case, and a project that it cannot finish leaves none of its files there |
| `unreal_run` | Starts or restarts the game in the Game tab, after compiling the project's C++ code, optionally with another map, size, sound, or command-line options, and returns a picture on request |
| `unreal_play` | Tests the game in one call: starts it, or restarts it when project files changed, then runs up to 32 steps of input events, Python, or a console command, each with a wait and a shot, and returns the steps' values, the new errors and warnings, and one picture with every shot as a numbered tile |
| `unreal_logs` | Reads what Blueprints and the project's own C++ code printed, errors, and warnings |
| `unreal_stop` | Stops the game, and on request the project's windowless editor |
| `unreal_tools` | Lists, searches, and describes the editor's own tools, 2,354 in 119 groups in Unreal Engine 5.9.0 |
| `unreal_edit` | Runs up to 40 calls of those tools in order, stops at the first that fails, saves what changed, and shows at most 4 pictures that they returned |
| `unreal_python` | Runs Python with the `unreal` module in the editor, saving what changed, or in the running game |
| `unreal_package` | Packages the game for the computer's own system, as an app on a Mac or as a folder with an `.exe` on Windows, for players or with the console and the log |

A call names its project by the folder of the `.uproject` file, or of one above it, relative to the Session's working directory; without `project` the nearest one counts, up to three folders down. A path on another computer, such as `\\host\share`, fails as `project` and as `unreal_package`'s `folder`, since opening it on Windows would sign in there with the user's name.

WASD Engine's own build compiles nothing. Before Unreal starts, the plugin refuses a project with C++ code, or one that turns on a plugin that the build lacks, and says what to change; `unreal_package` also refuses a plugin whose code the build's game program lacks. A new project from the `vehicle` template therefore leaves out Epic's plugin `GameInputWindows`, so its games on Windows do not read racing wheels through Microsoft's GameInput.

Unreal misreads some characters of a project's path on its command line: an en dash (–) on every system; on a Mac also `$`, `"`, and, in a path with a space, `=`; and on Windows, in a path without an ordinary space, any other white space, such as the wide space of Japanese text. An en dash ends Unreal as it starts; with the others it reads another path, finds no project there, and its editor opens the project that the user opened last. So the tools neither create, open, nor package a project at such a path, nor package a game into one, and the failure names the character, so that the user can rename the folder. The dialog for a new game refuses such a path too when the user picks Unreal Engine there.

The map that `unreal_run` opens is on that command line too. Its name can be in any language, such as `/Game/マップ/レベル1`. It has none of the characters that Unreal refuses in every package name, and none that Unreal takes in the name of a folder but misreads on its command line: other white space, `=`, `$`, and an en dash. Nor does it end in `Commandlet`, or Unreal would run a program of that name in place of the game. The path of WASD Engine's own plugin, below `dataRoot`, is there as well: with an en dash in it, or on a Mac with `$` or `"`, no game and no editor starts, and the failure asks the user to move WASD Engine's data folder, `~/.wasdengine` unless `DSH_HOME` moves it.

Unreal saves an asset in the version of the engine that runs, and an older engine cannot open it any more. When the `EngineAssociation` of a `.uproject` file names an older release than the one that WASD Engine runs, `unreal_edit`, `unreal_python`, and `game_create_human` therefore refuse before the editor starts, and tell the agent to ask the user whether to convert the project or to work on a copy of it. Once the user agreed, a call with `convert: true` writes the running release into the project file, as **Convert in-place** in Epic's project browser does, and later calls need no `convert`. Running, playing, and packaging an older project, and listing the editor's tools for it, need no conversion, because none of them saves an asset of it. No tool starts a project of a newer release, whose assets the running engine cannot open. A project that names no release, such as one of an engine built from source, is taken as it is.

<a id="the-game"></a>
### The game

A game is a run of the [Godot plugin](../godot/README.md#other-engines), one per Session, so the Game tab shows, plays, pauses, steps, and stops it, and **Play** there starts the project that the Session's folder holds. It is the project's game in the uncooked engine, `UnrealEditor-Cmd -game`, with the editor-only Python module. A game that an agent starts is muted unless the call passes `muted: false`; one that the user starts has sound. Unreal opens no window, so a start with an argument that would open one, such as `-log`, `-NoAgentMode`, or `-run=`, fails before anything runs, and so does a call with such a console command, such as `ShowLog`, `help`, or `DumpGPU`. The same goes for what runs commands or options that no check sees: the `EXEC=` and `-CmdLineFile=` arguments, the console commands `exec` and `CheatScript`, and a project whose `Config/CommandLineAliases.ini` names aliases of options, which Unreal puts in their place as it starts; an argument with a path on another computer fails too.

The Mac's Desktop app shows the game's own picture, without copying it. On Windows, and in a browser on any system, the Game tab draws the frames that the game sends instead, `streamFps` a second and at most `streamMaxWidth` wide, lossless while that keeps up, as the [`streamLossless`](../godot/README.md#use-this-package) of the `godot` row decides. A game of 1280x720 on an Apple M5 Max sent about 40 a second.

The first start of a project compiles every shader it draws with, while the game stands still: 3 minutes 36 seconds for the First Person template on an Apple M5 Max with an empty shader cache, and 9 seconds for the next start. The game counts as running once 20 frames in a row lacked nothing, or after 60 frames.

A `wait` is game time, or real time while the game is paused, also by its own code, since paused game time does not pass. Waits, input, and pictures have a limit of real time, to which the game adds what a frame takes beyond a second, such as one that loads a map. A step whose input reaches its limit fails, and the result says how many of its events arrived.

<a id="the-editor"></a>
### The windowless editor

`unreal_tools`, `unreal_edit`, and `unreal_python` use one windowless editor per project, which starts in 13 to 20 seconds and stays for the next call. Calls for the same project wait for each other, also until the editor finished what it was doing for a cancelled one. A cancelled import or assembly of a human, which could go on for up to `humanTimeoutMs`, ends the editor instead and deletes what it saved of that human by then. While the editor holds unsaved changes of other calls, it stays and finishes the human, which then stays in the project; calls that would wait for that fail at once and say so, and that `unreal_stop` with `editor: true` ends it. An import that fails is cleaned up the same way, and the reason quotes the last errors that Unreal logged. An assembly that fails by itself leaves its assets, and the reason says to check them, since other assets can refer to them by the time of a later call. The rest, such as what a cancelled assembly left that then failed beside unsaved changes, or an import whose app ended, goes away before the next call for that human, which asks for the project to be saved first while the editor holds unsaved changes. The file `.wasd-unfinished` in the human's folder marks it, and no folder without that file is deleted. So the same call can always import the finished GLB again, or assemble the MetaHuman. The editor ends after `editorIdleMs` without a call, with `unreal_stop`, and when another project needs one while `maxEditors` run, of which one that is ending counts until it is gone; a call fails when all of those are at work. `unreal_stop` answers only once the editor's process is gone, also when it was ending already, so that Unreal Editor or a build can take the project then. The editor keeps the assets that it read in memory and saves them over those on disk, so the next call starts it again, after compiling C++ code, when the project changed behind its back: when the project file, a file under `Config/`, an asset, or a level changed, came, or went since the last call, such as because the user undid a turn or saved in Unreal Editor, or when a file under `Source/` did since its code was compiled. The same files of the project's plugins count too, and a link, such as that of a plugin kept elsewhere, counts as what it leads to. For that each call looks at the size and time of each of these files before and after its work, which takes about a third of a second each for 38,000 assets on an Apple M5 Max. Each call saves every changed asset and level unless it passes `save: false`, and names what it saved and what is not on disk.

Windows locks the libraries of a running program, so a build of the project's C++ code or of a packaged game first ends a windowless editor behind whose back the project changed.

The user can have the project open in Unreal Editor at the same time; that editor does not notice changes of levels it has open, and both write the same files. On Windows, the C++ code of such a project does not compile until the user closes it there, as the failed build says.

<a id="packaging"></a>
### Packaging

`unreal_package` builds, cooks, and stages the project with Unreal's own tool and leaves the game in a folder named `<project folder> builds` beside the project's, or in the folder that the call names. On a Mac it is the app `<Project>.app`. On Windows it is the folder `<Project>`, which players need as a whole: the `.exe` that starts the game, the game's files, and Microsoft's installer of the libraries that it needs, which the game starts where they are missing. A failed build leaves an earlier game as it was, and so does a packaged game that still runs on Windows, which the call says. A new game replaces only an earlier packaged game: the call refuses a folder where it would take the place of the project itself or of anything else. The packaged game holds nothing of WASD Engine.

A game comes together in a hidden folder beside its place, such as `.package-1f3a9c`, and a new project in one such as `.new-project-1f3a9c`. The plugin deletes that folder when the work ends, fails, or is cancelled, and when WASD Engine closes, which waits for that at most twice `stopGraceMs`. A crash leaves the folder there, with up to several GB. Before it makes the next game or project, wherever that goes, the plugin clears up: it puts back an earlier game that the crash kept from its place, unless something else is there now, and deletes the rest. It finds the folders by the records in `<dataRoot>/work/`, each locked while its work goes on, so work in another Host stays untouched, as does all work with another data folder or on another computer. A `.gitignore` in each such folder keeps it out of a project's versions and of the user's Git repository.

Managed builds cook and stage Blueprint games using a precompiled game program. On Windows, the plugin checks the `<Project>.exe` launcher, the precompiled game executable and the Microsoft redistributables. Keep them together with the cooked game data. WASD Engine does not sign the Windows game.

On Mac, the plugin assembles the app with `Info.plist` with the game's name and the identifier that `BundleIdentifier` under `[/Script/MacTargetPlatform.XcodeProjectSettings]` of the project's `Config/DefaultEngine.ini` names, the program as `Contents/MacOS/<Project>`, the staged files under `Contents/UE`, and a signature without an identity, with Epic's sandbox entitlements. Such a game needs a Mac with an M2 or later and macOS 15, because Epic's templates target shader model 6.

The game carries no developer's signature. macOS refuses it on Macs that download it until the user signs it with an Apple developer account and has Apple notarize it, and Windows warns players who download it of an unknown publisher. The game holds Unreal Engine, so Epic Games' license decides what the user owes for a game they sell.

<a id="exports"></a>
### Exports

[WASD Engine Plugins](../wasd-plugins/README.md#unreal-releases) shares and releases Unreal games through `ctx.godot.exportDesktop()` and `ctx.godot.exportWeb()`, which hand the project to this plugin. An export for Windows or macOS makes one file, `<Project>.zip`, which holds the app, or a Windows game with its `.exe` at the top, and an export for browsers makes a folder with `index.html` at its top. Both are builds for players, without the console and the log. A game comes together in `<dataRoot>/exports`, not beside the project, whose place a cloud may keep in step, and an earlier export stays until the new one is complete.

| Engine | On a Mac | On Windows |
|---|---|---|
| WASD Engine's own build | macOS, Windows, and browsers | Windows and browsers |
| Unreal Engine from Epic Games | macOS; browsers with Epic's part for them | Windows; browsers with Epic's part for them |

The own build exports for another system than its own with an add-on, which holds that system's game program, what stages its games, and what compiles its shaders. The build's manifest lists the add-ons under `targets`, and the plugin installs them together with the build. When a build is there without an add-on that the manifest lists, the plugin tries once in each run of the Host to download it in the background, for a user who chose Unreal, and the build stays usable meanwhile. An export downloads an add-on that is still missing, or that another release made, joins a download that runs, and says what went wrong. [BUILD.md](../../../wasdengine/unreal/BUILD.md) says how to make them. An export that the computer cannot make fails before it builds anything, with the code `GAME_EXPORT_UNAVAILABLE` and a message that says why and what would change it, and a release leaves such a platform out. The same goes for a project with a plugin whose code only the add-on's game program lacks.

An engine from Epic Games takes two downloads for browser games. The user adds Epic's part in the Epic Games Launcher: **Develop**, then **Tools**, then the "…" button beside **Launch**, then **Manage modules and plugins**, then `platform_Wasm` under **Modules**, then **Modify**. The user also installs version 6.0.10 of Emscripten's SDK as [Epic's guide](https://dev.epicgames.com/documentation/unreal-engine/packaging-your-project-for-webassembly) says, sets the environment variable `WASM_EMSDK_ROOT` to its folder, on a Mac in `~/.zprofile`, and restarts WASD Engine. Unreal asks for the SDK also when a game has no code to compile. The own build's add-on needs neither.

A Windows game made on a Mac needs a graphics card with DirectX 12 and Shader Model 6.6, because a Mac compiles no shaders for DirectX 11. Unreal writes into the launcher at its top which program it starts, and the icon, only on Windows; elsewhere the plugin does. A browser game needs WebGPU and a server that isolates its page with the headers that Epic's guide lists, as WASD Engine's site does, and it has no Nanite geometry, virtual shadow maps, or hardware ray tracing. Its page keeps the game in the player's browser for the next visit, and Safari reads at most about 100 MB of a stored file at once, less than the game program has. The plugin therefore adds lines to the page's `sw.js` with which Safari reads large files in slices.

### Connected agents

The provider `unreal` offers the nine tools through [WASD Engine's MCP server](../game-mcp/README.md). Each takes `project`, an absolute path that later calls default to, and `session`, a name that gives agents sharing a connection games of their own; `unreal_package`'s `folder` may be relative to the project's folder. The provider reports `ready` also while the plugin is uncompiled or compiles, because a call waits for that. While the Epic Games Launcher installs the engine, or WASD Engine downloads its build, it is `starting`, and with a missing engine or missing compilers, or before the user accepted Epic's license, `unavailable`, with what the user must do.

### Failure codes

Expected failures are `UnrealError`s, whose message says what to do:

| Code | When |
|---|---|
| `UNREAL_ARGUMENT` | An argument cannot be used, such as C++ with WASD Engine's own build, or another version of Epic's license or of the notice about exported games than the current one |
| `UNREAL_UNAVAILABLE` | Unreal Engine, Xcode, or Visual Studio is missing, an Xcode that is not at `/Applications/Xcode.app` is not selected, the user has not accepted Epic's license for WASD Engine's own build, the engine is installing, downloading, or incomplete, WASD Engine's plugin did not compile or is at a path that Unreal misreads, the computer cannot run Unreal, or the plugin stopped |
| `UNREAL_PROJECT` | No project in the folder, a folder that cannot take a new one, a path that Unreal misreads, a project of a newer Unreal Engine, a change to one of an older Unreal Engine before the user agreed to convert it, or a project that WASD Engine's own build cannot run or package |
| `UNREAL_BUILD` | The project's C++ code did not compile, with the compiler's errors, the game was not packaged, or its app was not signed |
| `UNREAL_EDITOR` | The windowless editor did not start, opened another project, ended, refused a request, or still finishes a human of a stopped call |
| `UNREAL_NOT_RUNNING` | The Session runs no Unreal game, or the game ended while it started, with the end of its log |
| `GAME_EXPORT_UNAVAILABLE` | The computer cannot [export](#exports) a game for the platform |

### What a process may reach

Every game and editor connects to the plugin over a loopback port with a random token of its own, and ends when that connection ends. A connection that has not presented the token ends once the game or the editor presents it, or once its start failed. No time limit ends one earlier: an editor presents the token only when it takes calls, minutes after it connected for a large project. At most 8 connections wait for an editor that way, so another program cannot pile them up, and a start that fails after more came says so. The editor's own MCP server, which would answer any program on the computer without a password, stays off, and so do the usage statistics that the editor sends Epic Games and its search for other Unreal programs on the network. The build tools compile on this computer alone, without asking others to help. Unreal reports crashes, and checks that fail in C++ code (`ensure`), to Epic Games. A game or an editor that WASD Engine started reports neither once it has loaded WASD Engine's plugin, which happens before the project's own code runs. What else reports follows the user's choice in Unreal Editor, in the preferences under **Privacy > Bug Reports**, where reports are on until the user turns them off: the editor that cooks a packaged game, the cache server, which reports its own crashes, and the detection of hangs that a project can turn on (`HangDuration`). Unreal's build tools report nothing, and WASD Engine's own build of Unreal Engine holds no program that sends such a report. The editor contacts Epic Games' online services by itself, for its Fab plugin, whose tools find assets of Epic's marketplace and add them to a project; a game does not. Every game and editor listens on all of the computer's network interfaces for the commands of Unreal's own profiler, Unreal Trace, on port 1985, or on a random one while that is taken. No option turns this off, and a game packaged with the console and the log does the same. Unreal's output and its tools' results go to the model that the Session uses; see [Epic Games' license](#epics-license) about that.

<a id="epics-license"></a>
### Epic Games' license

The user accepts Epic Games' license when they install Unreal Engine, and it applies to what they do with it through WASD Engine. WASD Engine's own build asks the user to accept it before the download, on the engine's card, which links the agreement of December 10, 2026; only the user can, and its section 2 counts downloading or using the engine through an AI agent as agreement. The build calls itself a fork of Unreal Engine maintained independently of Epic Games on that card and in `unreal_run`'s result, as section 7 asks, and carries the agreement and a notice. Publishing it has conditions that [`BUILD.md`](../../../wasdengine/unreal/BUILD.md#release) lists. At each start, the engine's tools for agents print that what they send to a language model is Epic's "Licensed Technology", and that the user must ensure that the model's provider does not train on it. They cite section 6(e) of the Unreal Engine End User License Agreement, which the agreement of December 10, 2026 does not have. The Desktop app adds no part of the engine to its own distribution: only `plugin/`, the source code of this package's own plugin.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package has two halves. The TypeScript half finds the engine, compiles, starts processes, and defines the tools. The C++ half, in `plugin/`, is an Unreal plugin that every game and editor loads with `-PLUGIN=`, so no project lists it. It connects to the port that its command line names and speaks the harness protocol of the [Godot runner](../godot/README.md#understand-the-implementation), version 3: frames of one JSON message each, after a hello with the token. An editor's hello also names the project that it opened, by the path of its file where the C++ half sends it and otherwise by its name, and the TypeScript half ends an editor that opened another project than the one it was started for.

In a game the plugin answers `input`, `wait`, `step`, `pause`, `resume`, `screenshot`, `stream`, `pace`, `cancel`, `eval`, and `quit`, and counts frames, game time, and limits as the Godot runner does. On a Mac it draws the game into surfaces that the Desktop app's window shows without copying them, through the same macOS layer as Godot games; on Windows it draws into textures of its own. To every window that shows no layer it sends encoded frames, which it reads back from the graphics card. It presses keys and moves a pointer of the game's own through Slate, Unreal's UI framework, so it never reads or moves the computer's pointer. On a Mac, Unreal's own platform application would still reach the computer's pointer. Once Epic's CommonInput hands the game that pointer, as it does each time the player turns from a gamepad to the mouse, Unreal moves it with the game's pointer and confines it to the game; and once CommonUI or the game hides it, Unreal puts it back where it last saw it each time the game lets go of a captured mouse, even while another program is in front. The plugin therefore gives Slate a platform application of its own, which keeps the pointer and the high-precision mouse mode of a capture inside the game and passes every other call to Unreal's. On Windows it asks the system for full speed and exact timers, which Windows promises only to programs that the user sees or hears. `eval` runs Python, or a console command as the player would enter it, which also reaches the cheats and the functions that the player's objects mark `Exec`. A value's whole numbers beyond 2^53 come back as strings of their digits, and numbers that are not finite as `null`. In an editor it answers `tools`, `tool`, `eval`, and `quit`: the first two go to Unreal's toolset registry, the list of tools that Epic's own agent support uses. An editor's `eval`, and a tool of Unreal's that runs its caller's code, such as `execute_python`, look at every actor of the open levels before and after the code and mark the file of each actor that the code changed as changed, since the functions of Unreal that code calls directly do not tell the editor. What the code saves, loads, or compiles meanwhile counts from there on, and an actor that it only read, loaded, or unloaded stays as it is. A change that no save can keep is a warning in the log that names the actor. The save of a call skips all of this. After `quit` the process ends within 20 seconds, also when its exit stalls. Neither a game nor an editor opens a page or a file in another program, such as the table of `DumpShaderStats` or the folder of `DumpGPU`.

On Mac with WASD Engine's own build, every process gets `DEVELOPER_DIR` pointing at one of the build's stand-ins for Xcode, as [`BUILD.md`](../../../wasdengine/unreal/BUILD.md#building-on-macos) describes. With the user's Mac installation, every process gets it only where the system names no Xcode, and then with the `Developer` folder of the one at `/Applications/Xcode.app`: Unreal's build tools, games, and editors, and the shader compiler that these start, all ask the system for Xcode's folder and take that variable over its answer. Each start asks the system again, since the user may select another Xcode while WASD Engine runs.

On both platforms, every game and editor starts with `-AgentMode`, which keeps Unreal from opening a window, a dialog, a splash screen, a Dock icon, or a taskbar entry, and with `-stdout`, which prints its log on stdout. From there the plugin takes errors that the C++ half could not send, such as a crash with its reason and call stack, and what a failure quotes. A small module of the C++ half loads before the project's code and picks the error device that Unreal has for programs without windows: after a crash, the usual one shows the mouse cursor until it is visible, which on a Mac never ends while another program hides it, and on Windows copies the error to the clipboard. The same module keeps a crash from Unreal's crash reporter, and does so only once the process crashes: a process that decided it by an option at its start would restart the cache server that it shares with the user's editor. The programs that Unreal's build tools start, such as the editor that cooks a packaged game, inherit that mode through their environment and so show no dialog either. The log that the tools and the Game tab show holds Blueprint output, `LogTemp`, the categories that the project's own C++ code declares, and the engine's errors and warnings, Python's included, without those about the editor's own features, how long loading took, or the sample rate of the sound device, which every start on a Mac reports as unreadable while the sound plays. A check that failed in C++ code is one entry with its call stack.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Configuration, the engine's registrations with the Game tab and the choice of engines, and the tools while the user chose Unreal |
| [`src/platform.ts`](src/platform.ts), [`src/developer-tools.ts`](src/developer-tools.ts) | Everything in which Unreal differs between a Mac and a Windows PC, and finding Xcode or Visual Studio |
| [`src/installation.ts`](src/installation.ts) | Which engine runs games and how far it is, how far the own build is beside it, the watch for an engine and the compilers, the compiled plugin, and the acceptance of Epic's license |
| [`src/creator.ts`](src/creator.ts) | Checking the Creator plugin and local Core Data for setup and character generation |
| [`src/own-build.ts`](src/own-build.ts), [`src/own-project.ts`](src/own-project.ts) | Finding, downloading, and installing WASD Engine's own build, and the projects that it runs and packages |
| [`src/views.ts`](src/views.ts) | The installation as the engine's card and the Game tab show it |
| [`src/engine.ts`](src/engine.ts) | Finding the installed engine in the Epic Games Launcher's records |
| [`src/launch.ts`](src/launch.ts) | The command lines of games and editors |
| [`src/project.ts`](src/project.ts), [`src/project-release.ts`](src/project-release.ts), [`src/templates.ts`](src/templates.ts) | Finding and reading projects, changed files, the release of Unreal Engine that a project belongs to, and new projects from templates |
| [`src/build.ts`](src/build.ts), [`src/build-tools.ts`](src/build-tools.ts), [`src/command.ts`](src/command.ts) | Compiling a project's C++ code, packaging, and running Unreal's build tools |
| [`src/export.ts`](src/export.ts), [`src/targets.ts`](src/targets.ts), [`src/launcher.ts`](src/launcher.ts), [`src/page.ts`](src/page.ts) | The exports for players, the systems that a game can be packaged for with the own build's add-ons, the launcher of a Windows game that a Mac packages, and what the page of a browser game gets |
| [`src/work-folders.ts`](src/work-folders.ts) | The hidden folders in which games and new projects come together, and what a crash left in them |
| [`src/editor.ts`](src/editor.ts), [`src/connection.ts`](src/connection.ts), [`src/toolsets.ts`](src/toolsets.ts) | The windowless editors, their loopback connection, and the search of the editor's tools |
| [`src/game-tools.ts`](src/game-tools.ts), [`src/play.ts`](src/play.ts), [`src/input.ts`](src/input.ts), [`src/game.ts`](src/game.ts) | The tools that make, run, and test a game |
| [`src/editor-tools.ts`](src/editor-tools.ts) | The tools that use the editor, and `unreal_package` |
| [`src/report.ts`](src/report.ts), [`src/log.ts`](src/log.ts), [`src/pictures.ts`](src/pictures.ts) | Errors and warnings in results, errors in Unreal's printed log, and images |
| [`src/mcp.ts`](src/mcp.ts), [`src/prompt.ts`](src/prompt.ts) | The provider for connected agents, and the guide of both kinds of agents |
| [`plugin/Source/WasdEngine/Private/`](plugin/Source/WasdEngine/Private) | The C++ half: the connection, the game's and the editor's requests, picture, input, log, and Python |
| [`plugin/Source/WasdEngineStart/Private/`](plugin/Source/WasdEngineStart/Private) | The C++ half's module that loads before the project's code |
| [`wasdengine/unreal/`](../../../wasdengine/unreal) | How WASD Engine's own build is made, packed, and published |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the services that the plugin builds on.

- [game-engines](../game-engines/README.md) — the choice of engines, its step in the Desktop introduction, and its row in Settings.
- [godot](../godot/README.md#other-engines) — the runs, the Game tab, and the harness protocol that Unreal games share with Godot games.
- [game-mcp](../game-mcp/README.md) — the MCP server for connected agents.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md) — how the game tools fit together.
- [`tests/unreal-engine.e2e.ts`](tests/unreal-engine.e2e.ts) — the tools on a real Unreal Engine.
- [`wasdengine/unreal/BUILD.md`](../../../wasdengine/unreal/BUILD.md) and [`tests/own-build.e2e.ts`](tests/own-build.e2e.ts) — WASD Engine's own build, and the tools on it.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

While the user's choice of engines includes Unreal, the `unreal` section, under `# Unreal Engine`, says what the tools are for, the order of the work, which tool brings in assets, that binary assets are never written by hand, Unreal's units, how long a first start takes, which tools share the game, the notices that Epic's license wants in a game's credits, and what Unreal games cannot do in WASD Engine.

##### The `unreal` section

```markdown
# Unreal Engine
The unreal_* tools make, edit, run, and test Unreal Engine 5.9 games: a folder with a .uproject file. Everything runs on the user's computer without a window, and the game plays in the Game tab, where the user watches and plays it.
1. Start a new game with unreal_project: pick the template closest to it. Its level, character, camera, and input work at once, so change them instead of making your own.
2. Change levels, actors, Blueprints, materials, and UI with the editor: unreal_edit runs its own tools, which unreal_tools finds, and unreal_python runs Python with the unreal module, for loops and for what the tools lack. Both save what they changed. They change a project of an older Unreal Engine only with convert true, once the user agreed to convert it. Never write .uasset or .umap files yourself: they are binary. Edit Config/*.ini and C++ files as text; the editor starts again with them by itself.
3. Make people with game_create_human, when you have it: it builds, rigs, and imports one in a call. Use the MetaHuman Blueprint or MakeHuman mesh that it returns, and animate the facial morphs of a MakeHuman mesh, such as jawOpen, eyeBlinkLeft, and mouthSmileRight. Bring in other models, textures, and sounds you made or downloaded as .glb, .png, and .wav files, with unreal_python, whose code parameter shows how.
4. Write the game's logic in Blueprints through unreal_edit. Use cpp true only with an external Unreal Engine and Xcode or Visual Studio. The managed build supports Blueprints only. In a C++ project put classes under Source. The next run or edit compiles them and reports the compiler's errors.
5. Test with unreal_play: it restarts the game when files changed, then plays your steps with keys, mouse, and code, and shows the shots. Test a whole feature per call and fix every error it reports. unreal_run only starts the game.
Unreal measures in centimeters, with Z up and X forward; rotations are roll, pitch, yaw in degrees. The first start of a project takes minutes while shaders compile; later ones take seconds.
To share the game, use wasd_release_game, which gives it a link, or wasd_export_desktop and wasd_export_web, which make the files that players get, when you have them. unreal_package builds the game for this computer's own system alone, for example to try it with the console and the log. When the game has credits, Epic's license wants both of these in them, with the game's name and the current year: "<name> uses Unreal® Engine. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere." and "Unreal® Engine, Copyright 1998 - <year>, Epic Games, Inc. All rights reserved." Unreal games cannot use WASD Engine's Godot add-ons or multiplayer servers, or be exported for phones.
```

#### Token effect

The section comes to about 2,800 characters.

#### KV Cache effect

The section is static, so it stays in the cached system prompt; a change of the user's choice of engines adds or removes it, and the next request then starts a new prefix.

### Tool declarations

#### What the model sees

The nine `unreal_*` tools above, each with the optional `project`. `unreal_play` describes the events of a step, which press keys by their Unreal names, move the mouse, use a gamepad's sticks, or type text, and its Python and console steps. `unreal_python` shows the code that imports a file, with the meshes of one skeleton as one, and both say how Python changes a running game. `unreal_edit` and `unreal_python` take `convert`, only for after the user agreed to convert a project of an older Unreal Engine. A connected agent sees the same tools with `project` as an absolute path, required for `unreal_project`, and `session`.

#### Token effect

The declarations come to about 12,500 characters of JSON, and 15,000 for connected agents; the provider's line and the mention of `unreal_project` in the first step add about 100 characters to the MCP server's instructions, and its guide, about 3,200, comes in the result of `search_game_tools` with `plugin` `unreal`.

#### KV Cache effect

The declarations are static, so they stay in the cached tool prefix until the user's choice of engines adds or removes them.

### Tool results

#### What the model sees

A result says in one line what happened, such as `HillRun runs in Unreal Engine 5.9.0, map /Game/ThirdPerson/Lvl_ThirdPerson, at 1280x720, muted.`, followed by the new errors and warnings of the game or the editor, at most 12 different ones with how often each was logged. `unreal_play` lists its steps with their values and printed lines, `unreal_edit` its calls with their results, and both how many did not run after a failure. A line under a step, or in `unreal_run`'s result, says when its wait took real time because the game was paused, or ended at its limit. Results that changed the project name the saved assets and those that are not on disk. Pictures of the game come as one JPEG of at most 1,568 pixels a side, several shots as numbered tiles of it, and images that the editor's tools return as PNG files, at most 4 of them for one `unreal_edit`, numbered across its calls. A failed compilation quotes the compiler's errors, and a game or an editor that ended quotes the last errors in its log, or its last lines. A call that would change a project of an older Unreal Engine fails with what to ask the user.

#### Token effect

A step's value is at most 1,500 characters, the result of an editor tool or of a script 4,000, a listed error 600, and a log read at most 500 entries of 1,000 characters each, 50 unless the call asks for more. `unreal_tools` lists at most 60 tools, 12 unless the call asks for more.

#### KV Cache effect

Append-only in the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what Unreal games can do in WASD Engine; they are current package constraints.

- **No game was tried on a Windows PC with a graphics card** — the own build, whose plugin is compiled for Windows, was installed and exported games on a Windows computer without one, which cannot run them. The specs play both systems with a stand-in engine, and the e2e test ran on a Mac, where it covers the build tools' start and the streamed picture that Windows uses.
- **Two kinds of computers** — on Linux, on Intel Macs, on Macs with macOS 13, and on Windows PCs with an ARM processor the engine is `unsupported`.
- **Managed builds support Blueprint games only.** Use an external engine for C++ projects or plugins outside the managed build. See the [release checklist](../../../wasdengine/unreal/BUILD.md#release) before publishing a build.
- **The build is untested on an M1 and on macOS 14** — such a Mac runs games with shader model 5 and Metal source code, which the tests played only on an Apple M5 Max with macOS 27; its packaged games need an M2 and macOS 15.
- **The acceptance of Epic's license stays on the computer** — WASD Engine keeps no record of it elsewhere.
- **The Windows firewall can ask about Unreal** — Unreal starts `zenserver`, the cache that all its programs on the computer share, and Windows may ask the user whether others on the network may reach it. It may ask the same about `UnrealEditor-Cmd.exe`, which runs the games and editors and listens for Unreal Trace. Games and editors work with either answer, because they reach the cache on the same computer.
- **One release** — the plugin uses Unreal Engine 5.9. Another release needs `engineVersion` and a C++ half that compiles with it; the toolset registry and `-AgentMode` are new in 5.9.
- **Converting a project has no way back** — `convert: true` changes only the release in the project file. The assets follow one by one, as calls change and save them: Unreal Engine 5.9 opens the others as they are, and an older engine opens none that was saved. Only a copy of the project from before, or an earlier version in its history, still works there. Of a project that names no release, WASD Engine cannot tell whether a call converts its assets, and asks nobody.
- **No phones, add-ons, or multiplayer servers** — Unreal games cannot be exported for phones, use WASD Engine's Godot add-ons or multiplayer servers, or be recorded with `godot_record` for a devlog. Nothing watches their browser builds in a browser before a release, as WASD Engine Plugins does with Godot's.
- **Browser games have run only on a Mac, in Chrome and in Safari's engine** — games from the templates `third_person`, `first_person`, and `vehicle` played in Chrome, the first also inside another page, with both of Unreal's renderers for browsers, and exported on a Windows PC. The first also started again and again in the engine of Safari 27.3. Edge, Firefox, and phones are untested. Epic calls its support of browsers a preview in Unreal Engine 5.9.
- **An engine from Epic Games leaves notices out of browser games** — Unreal adds one of them. `Engine/Platforms/Wasm/Docs/THIRD-PARTY.md` in the engine lists the software whose notices a game must carry; a game made with the own build's add-on has them all.
- **No performance or sound measurements** — `unreal_play` runs `stat` console commands, but nothing profiles a game or captures its sound as `godot_performance` and `godot_audio` do.
- **A crash on a Mac does not name the project's function** — in a crash's call stack, Unreal for Mac prints an empty line for each function of the project's own C++ code, so the agent sees the reason and the engine's functions alone. The call stack of a failed check (`ensure`) names both.
- **Only a Mac makes games for Macs** — and only WASD Engine's own build makes games for Windows there, with an add-on, from projects without C++ code.
- **Games are unsigned** — signing with a developer's certificate, and for Macs notarization, are left to the user.
- **The first start of a project takes minutes** — the Game tab says that the game is starting and why that can take minutes, but shows no progress, and nothing compiles shaders ahead.
- **Very large worlds open slowly in the editor** — the windowless editor loads every object of a World Partition level, because objects that it has not loaded are missing from what the tools and scripts see. A world too large for that needs `engineArgs` with `-ini:EditorSettings:[/Script/WorldPartitionEditor.WorldPartitionEditorSettings]:bEnableLoadingInEditor=True`, and then the agent loads regions itself.
- **History and backups only in a game project's folder** — WASD Engine keeps both for an Unreal project that begins in the folder of one of its game projects, not for one opened from elsewhere.
- **Two editors can overwrite each other** — nothing stops the user's own Unreal Editor and the windowless one from saving the same asset, and what changes while a call runs passes for the windowless editor's own change.
- **Undoing a turn can leave unsaved changes in the editor** — what a cancelled call, or one with `save: false`, changed without saving stays in the windowless editor, and the next call saves it, unless the undo changed a file on disk, after which the editor starts again without it.
- **No check of free space or memory for the editor** — a windowless editor starts whatever memory is free, and the engine's and a project's caches grow in Unreal's own folders. On an Apple M5 Max the editor took up to about 17 GB of memory while it imported a `hero` or `cinematic` human, and about 24 GB while it assembled a MetaHuman.
- **Python files in the engine's folder** — Unreal's own build tools write logs and compiled Python files there, as they do when the user runs them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Set `WASD_UNREAL_HUMAN_GLB` to a game or hero GLB from MakeHuman exported for Unreal. The test restarts the editor, compares the saved mesh's morph names with the GLB and applies a facial pose. Set `WASD_UNREAL_TEST_CREATOR=stock` with the original Grace preset installed to check that the tool declines an incomplete preset. Set it to `1` to test assembly with a fully rigged and textured preset. Both Creator tests require Core Data.

No runner of CI has Unreal Engine, so the specs use a program that plays its part, `tests/fixtures/fake-unreal.mjs`, and neither CI nor the packaging of the Desktop app compiles the C++ half. After changing `plugin/`, run the tools on a real engine; the second folder keeps the compiled plugin and the shaders for the next run, and the user's own shader cache stays as it is:

```bash
WASD_UNREAL_DIR='/Users/Shared/Epic Games/UE_5.9' WASD_UNREAL_CACHE_DIR="$HOME/Library/Caches/wasd-unreal-e2e" pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests
```

On Windows, in PowerShell:

```powershell
$env:WASD_UNREAL_DIR = 'C:\Program Files\Epic Games\UE_5.9'; $env:WASD_UNREAL_CACHE_DIR = "$env:LOCALAPPDATA\wasd-unreal-e2e"
pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests
```

To build a managed runtime on Windows, use an x64 Visual Studio developer prompt on the build machine. Follow [the build prerequisites](../../../wasdengine/unreal/BUILD.md#building-on-windows-x64), including the templates and Core Data. From the repository root run the following command.

```powershell
py -3 -I -B wasdengine/unreal/build_windows.py --out C:\w --engine "C:\Program Files\Epic Games\UE_5.9" --install packages\gamedev\unreal\runtime
```

Run the managed suite on the Windows build host and development Mac. It serves the local release over loopback. Leave the installed engine and compilers in place, which the suite hides from the plugin so that games run with the own build, but keep the checkout’s `runtime/` absent so the suite exercises the downloader. On Windows use the release directory created by the command above.

```powershell
$env:WASD_UNREAL_RELEASE_DIR = 'C:\w\release'
pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests/own-build.e2e.ts
```

On Mac, use the release from `wasdengine/unreal/build.sh`. The default check verifies download, extraction and Creator Core Data without accepting a license or running Unreal. For game and character tests, set `WASD_UNREAL_TEST_GAME=1` and follow the [interactive test instructions](../../../wasdengine/unreal/BUILD.md#check-both-builds).

```bash
WASD_UNREAL_RELEASE_DIR="$HOME/unreal-build/release" pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests/own-build.e2e.ts
```

The pictures of the tools and of the Web client come from copied frames, so a layer in the wrong place or of the wrong size shows only in the Desktop app: after changing `WasdGameViewMac.cpp`, look at the Game tab there. A game that starts with the argument `-WasdNoLayer` uses no layer on a Mac either, so its Game tab shows the frames that a Windows PC gets.

These points cost time to find:

- The plugin starts AutomationTool and UnrealBuildTool with the engine's own .NET. Epic's scripts `RunUAT` and `Build` only set the environment that `build-tools.ts` sets, and Windows runs scripts through `cmd.exe`, which changes arguments that hold a `%`, `^`, or `&`.
- On Windows, Unreal refuses a parameter or local variable that hides a member of its class, which Apple's compiler accepts. `#pragma clang diagnostic warning "-Wshadow-all"` after a file's includes shows them on a Mac.
- UnrealBuildTool refuses to compile while Live Coding is on in an editor that the user has open, unless it gets `-NoHotReloadFromIDE`.
- AutomationTool's `BuildCookRun -archive` finds no app of a project without C++ code and still exits with code 0, so `build.ts` takes the app from the staging folder.
- A window that never comes to the front makes Unreal mute the game and lower its frame rate; the C++ half reports the focus itself.
- Unreal ends a game whose main thread stands still for five minutes, which a first start exceeds; `-HangTimeout` raises that to `startTimeoutMs`.
- The editor answers `tools` with about 4 MB, which is why the connection takes frames of up to 64 MiB after the hello.
- Unreal adds up the values that it gets for one gamepad axis within a frame, so the C++ half sends each axis once a frame, after the frame's events.
- Unreal writes a `.uproject` or `.uplugin` file as UTF-16 once it holds a character beyond ASCII, such as in its description, so `files.ts` reads text files by their byte order mark, and what changes one keeps its encoding and line ends.
- Unreal waits forever at its start for a plugin that a project turns on and the engine lacks, so the plugin reads a project's plugin list before it starts WASD Engine's own build.
- AutomationTool counts a project whose file names `"Modules"`, even an empty list, as one with C++ code, and then stops at staging with exit code 103 without a compiler; new projects get no empty list.
- Unreal may generate a temporary C++ target for Blueprint projects that enable extra plugins. It skips this step for projects under `Templates`. To package managed games without a compiler, `build.ts` links `<work>/Templates/<Project>` to the project with a directory junction on Windows or a symbolic link on Mac.
- `FAssetCompilingManager` learns frame by frame which shaders, textures, and meshes a game needs, so the C++ half waits for frames that lacked nothing rather than for an empty queue. The temporal upscaler keeps stray bright pixels of the very first frame for about 20 frames.

</details>
