---
description: "The game engines that users of WASD Engine build games with, for maintainers changing how Godot, Unreal Engine, or both are chosen in the Desktop introduction, in Settings › General, and for each new game, when a chosen engine installs, which engine's tools agents get, or how an engine's plugin registers its installation."
kind: "package-reference"
---

# @deepseek-ai/dsh-game-engines

English | [中文](README.zh.md)

## Summary

WASD Engine ships without a game engine. The user picks Godot, Unreal Engine, or both in the Desktop introduction, changes the choice in Settings › General, and picks one for each new game, which installs it when missing. This plugin saves the choice, has each chosen engine installed, and shows the installation's progress and what only the user can do, such as installing Unreal Engine or accepting Epic's license for WASD Engine's own build of it. The plugin of each engine registers how its engine installs, and gives agents its tools only while the user builds games with it.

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
- id: game-engines
  name: '@deepseek-ai/dsh-game-engines'
```

The window reads the settings of the entry `game-engines`, so the row keeps this id. The Host half needs `typert`, and the Settings service to save a choice.

| Option | Default | Meaning |
|---|---|---|
| `engines` | absent | The engines the user builds games with: `godot`, `unreal`, or `both`; absent or `null` before the user chose. The plugin writes the user's choice into the profile patch, and a running Host applies a change of it. |
| `metaHumanCloud` | `false` | Allow Epic to prepare stock MetaHumans on demand. Settings saves this preference in the profile after sign-in succeeds. It never stores Epic credentials. |

Only the Desktop app shows the introduction. With another Host the user chooses in Settings › General or with the first game project; `engines: godot` in the profile patch installs Godot without that, when the Host starts.

### What a choice does

| Choice | Engines that install | Engines whose tools agents get |
|---|---|---|
| None yet | None by itself | Godot |
| `godot` | Godot | Godot |
| `unreal` | Unreal Engine | Unreal Engine |
| `both` | Both | Both |

A chosen engine that is missing, or whose last installation failed, installs when its plugin registers it, which happens at each start of the Host, and whenever the choice changes. The user goes on meanwhile. An engine that the user picks [for a new game](#the-engine-of-a-new-game) joins the choice. Turning an engine off withdraws its tools; it neither stops a running installation nor removes the engine's files, so turning the engine on again needs no second download.

The [set-up of the app's tools](../game-tool-setup/README.md) shows the installation of each engine whose tools agents get beside those of the other tools, in the introduction and at the foot of the left Sidebar, and tries a failed one again, except after a wrong file (`wrongFile` in the view), which only the user's **Try again** and the next start of the Host download once more. It leaves an engine out while the engine waits for something that only the user can do, and before a choice until an agent's call installs it. The installation of WASD Engine's own build beside an engine that already runs shows only on that engine's [card and row](#what-a-state-shows).

The [Godot plugin](../godot/README.md) downloads the Godot runtime. On Apple silicon Macs and Windows x64, the [Unreal plugin](../unreal/README.md#what-the-user-installs) installs WASD Engine's own build, which includes MetaHuman Creator, in the background once the user accepted Epic's license in WASD Engine. Until that build is installed, Unreal games run with the engine that the user has from Epic Games, if any.

<a id="the-introductions-step"></a>
### The introduction's step

The package fills the slot `settings.account.onboarding.engines`, which the [Desktop introduction](../../client/ui-settings-account/README.md#desktop-onboarding) shows as its `engines` step. The page has a card for each engine, Godot first, with what the engine is good for, its state, and a checkbox. Picking an engine saves the choice and starts the installation at once; picking it again takes it out of the choice. Continue shows once an engine is picked and does not wait for an installation. While no engine is picked, the Host keeps the last saved choice.

The Unreal Engine card shows Epic's Unreal Engine icon in black, the file of Epic's [Brand Hub](https://brand.epicgames.com) only scaled down, on the light tile of the Godot logo. Epic licenses its logo to licensees who enter its Unreal Engine Trademark License Agreement and allows it only with its trademark notice, word for word, so while that card shows, the page prints the notice under the row of Back and Continue, in Epic's English in every language.

An engine that cannot run on this computer has no checkbox and says so. On a computer that can run none of the engines, Continue shows without a pick. So it does while the window cannot read the engines from the Host; the page then says so, and shows them once it can.

### The row in Settings

Settings › General shows **Game engines** with the state of each engine and a switch. The last engine that is on stays on: its switch is disabled and says why as hover text. An engine that cannot run on this computer can be turned off but not on. Only the owner sees the row, so a LiveShare viewer does not, and it shows nothing while no plugin provides an engine.

<a id="what-a-state-shows"></a>
### What a state shows

| State | The card and the row say | The user can |
|---|---|---|
| `missing` | That the engine installs once it is picked | — |
| `missing`, needs `engine` | Which version of Unreal Engine to install | Open Epic Games' [download page](https://www.unrealengine.com/download) |
| `missing`, needs `xcode` | To install Xcode and open it once; how to select one that is not at `/Applications/Xcode.app` is in the error of the engine's tools | Open Xcode's page in the App Store |
| `missing`, needs `visualStudio` | To install or update Visual Studio, and with which of its parts | Open Visual Studio's [download page](https://visualstudio.microsoft.com/downloads/) |
| `missing`, needs `agreement` | That WASD Engine installs its own build of the engine, a fork maintained independently of Epic Games, how much it downloads once known, and that the license applies to the user's games too | Read the license that `terms` links, and **Accept and install**, which calls `gameEngines/acceptTerms` with the license's version and the name of the notice about exported games that the window shows; when the Host refuses it, the engine's status says why until the user accepts again |
| `installing` | What the installation is doing, with a percentage and a bar while a download of known size runs | — |
| `ready` | The installed version, and for an engine with `terms` that it is WASD Engine's own build, a fork maintained independently of Epic Games | Read the license |
| `failed` | Why the installation stopped; with `wrongFile`, that the file on the engine's server is not the expected one and an update brings the right one | Try again |
| `unsupported` | That the engine is not available on this computer yet | — |

The links and the buttons show only for a chosen engine, except the license's link.

An engine that the user has from its maker stays usable while WASD Engine offers its own build of it, as the [Unreal plugin](../unreal/README.md#what-the-user-installs) does. The view's `ownBuild` then says how far that build is, and the card and the row show it under the engine's own state, as the table above shows a state:

| `ownBuild` | The card and the row say | The user can |
|---|---|---|
| `missing`, only for a chosen engine | What the build adds, that it runs all of the user's games in place of the engine from Epic Games, that it opens no C++ project, for which the user has to set WASD Engine back to that engine, and what the row for `agreement` says | Read the license, and **Accept and install** |
| `installing` | What the installation is doing, with its percentage and bar | Read the license |
| `failed` | Why the installation stopped | Read the license, and try again, which calls `gameEngines/installOwnBuild` |

While the build is offered, the engine's own state does not say that MetaHuman Creator is unavailable, since the offer says that the build includes it.

When the Unreal plugin reports `metaHumanCoreData`, the engine card and Settings show whether MetaHuman Creator Core Data is included in the download or already installed. This status covers the files only. Once Unreal and Core Data are ready, **Settings › General › Game engines** offers **High-fidelity MetaHumans**. The introduction mentions this option without starting sign-in. See [Unreal](../unreal/README.md) for the data that Epic receives and the local fallback.

<a id="the-engine-of-a-new-game"></a>
### The engine of a new game

Two dialogs show the engines as cards under **Game engine**, of which the user picks one: the Create game project dialog, through its slot `workspace.game-project.engine`, and, for a user who builds games with another agent, [Start developing](../ui-game-mcp/README.md#start-developing), through `game-mcp.start.engine`. A card shows its engine's logo and says how far the engine is installed, in a few words: the installed version, that it is not installed, what a running installation is doing, or that it could not be installed. Under the cards stands what only the user can do for the picked engine, as [the states](#what-a-state-shows) list it, but no offer of WASD Engine's own build while the picked engine itself needs nothing. Then follows Epic's trademark notice, which its logo needs here as in [the introduction](#the-introductions-step). The cards show once the window has read the engines from the Host, and only where at least two engines run on this computer.

| Dialog | The card that shows as picked at first | What a pick does |
|---|---|---|
| Create game project | The first engine that the user builds games with, which is Godot for both, or Godot before a choice | Installs a missing engine, or one whose last installation failed, at once. The choice changes only with the project |
| Start developing | The project's engine, or none when the project has none | Shows on the cards and in the dialog's prompt, and saves the engine with the project, adds it to the choice, and so installs it, at once. A pick that could not be saved shows the project's engine again |

Create game project sends the engine whose card shows as picked, also when the user did not touch the cards, so the game is made with the engine that they saw. Neither creating the project nor copying a prompt waits for an installation, and neither accepts a license for the user.

A project keeps its engine in `<project>/.wasdengine/engine.json`, such as `{"format":1,"engine":"unreal"}`, which the plugin also reads for the Git worktrees of its Sessions. An engine that the user did not build games with joins the choice, and no engine leaves it this way. The record tells the engine of a game that has no files of its own yet:

- the `gamedev` preset's [new game guidance](../new-game-guidance/README.md) names it to the agent after the user's first prompt;
- the Start developing prompt names it to another agent;
- the [Game tab](../godot/README.md#other-engines) says how far it is installed.

A project whose engine the user stopped building games with counts as one without an engine, because agents have no tools for it.

### An introduction that never asked

An installation has no choice when its introduction ended before the introduction had this step, or never showed because the user had configured an API key. Its games are Godot games, so the window saves Godot as its choice once it has read the settings of both entries, and Godot installs without a question. A pick that the user makes at the same moment stays: the window's write names the revision of the settings it read, and the Host refuses it once the pick is saved. After a refusal the window reads the settings again and, while they still hold no choice, tries again, three times in all, logging each refusal; a write that the connection lost it logs and tries again when the settings change, as when the window reads them again.

### Register an engine

The plugin of an engine calls `ctx.gameEngines.provide()` with these members and disposes the registration through the returned function; a second provider of the same engine throws.

| Member | Meaning |
|---|---|
| `id` | `godot` or `unreal` |
| `view(signal)` | How far the engine is usable now, as a `GameEngineView`; a rejection shows the engine as `failed` with the error's message |
| `install(signal, again)` | Installs what WASD Engine can install by itself, or joins the running installation, and resolves with the view once that settled; a failure is a `failed` view, not a rejection, and `signal` ends the wait, not the installation. After a view with `wrongFile`, it downloads again only when `again` tells that the user asks. What `ownBuild` shows is not part of it, unless no other engine can run games |
| `installOwnBuild(signal)` | Optional: installs WASD Engine's own build that `ownBuild` shows, as the user asks, such as again after its download failed, and resolves as `install` does |
| `accept(version, notice, signal)` | Optional: records that the user accepted the license whose version the view's `terms` or `ownBuild` named, with the notice that the window showed, installs what the license is for, and rejects another version or notice |
| `connectMetaHuman(signal)` | Optional for Unreal. Run a cancellable sign-in for Settings and return whether Epic confirmed the session. |
| `watch(listener)` | Calls `listener` after each change of the view until the returned function is called |

The plugin asks `ctx.gameEngines.offers(id)` whether agents get the engine's tools, when it starts and on each `game-engines/changed` event. `ctx.gameEngines.chosen()` returns the engines the user chose, or `undefined` before a choice. `ctx.gameEngines.projectEngine(folder)` resolves with the engine that the user picked for a project, or `undefined` without one.

<a id="ask-which-engines-are-in-use"></a>
### Ask which engines are in use

Two methods answer the plugins that tell the signed-in account about its games:

| Method | Returns |
|---|---|
| `usable(signal)` | The engines that agents can use now: those whose tools they get that are `ready`. It looks at no other engine, so it never tells that the user has one for something else. The [usage report](../agent-feedback/README.md#the-usage-report) names them |
| `madeWith(folder, signal)` | The engine of the project file that lies nearest in a project's folder, at most three folders down: Godot for `project.godot`, also where both lie equally near, and Unreal Engine for a `.uproject` file. For a game without one, the user's pick, and `undefined` without either. [Project history](../project-history/README.md#backups-and-other-computers) names it to the account that backs the project up |

### Remotes

| Remote | Behavior |
|---|---|
| `gameEngines/follow` | Streams the choice and the view of each engine, now and after each change |
| `gameEngines/choose` | Saves one or both engines as the choice. It refuses an empty choice with `gateway/bad-request`, and fails with `game-engines/settings-unavailable` when the Host runs no Settings service or the plugin has no profile entry |
| `gameEngines/pickForProject` | Saves the engine of a project's game, and adds it to the choice. It refuses a path that is not absolute with `gateway/bad-request`, and fails as `gameEngines/choose` does when it has to change the choice, after which the project keeps its earlier pick; LiveShare viewers cannot call it |
| `gameEngines/installEngine` | Installs an engine, or joins its running installation, and returns its view once that settled. It refuses an engine that no plugin provides with `gateway/bad-request` |
| `gameEngines/installOwnBuild` | Installs WASD Engine's own build beside the user's engine, or joins its running installation, and returns the engine's view once that settled. It refuses an engine of which WASD Engine makes no build with `gateway/bad-request` |
| `gameEngines/acceptTerms` | Records the user's acceptance of the license of an engine that WASD Engine installs itself, or of its own build beside the user's engine, then installs that and returns the engine's view once the installation settled. It refuses an engine without a license to accept, and another version or notice than the current one, with `gateway/bad-request`; LiveShare viewers cannot call it |
| `gameEngines/setMetaHumanCloud` | The owner can start Epic sign-in or cancel it and turn off future requests. The engine stream reports `off`, `connecting`, `failed` or `on`. The setting persists across restarts even if the Epic session later expires. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The choice lives in `engines`, a volatile field of the row's configuration. `choose` writes it through the Settings service, and the Loader then updates it in the running plugin, which tells its followers, emits `game-engines/changed`, and installs the chosen engines that are missing. A change made by hand in the profile patch takes the same path. When the plugin stops, its follow streams and its waits for installations end; an installation itself belongs to the engine's plugin.

For a new project, the plugin listens to `workspace/game-project-created`, which the Workspace controller dispatches with the engine of the request, and saves it as `gameEngines/pickForProject` does; an engine that it does not know, or a pick that it cannot save, makes the listener fail: the Host keeps the project, and Create game project tells the user that the project lacks part of its setup, and why. It answers `game-mcp/project-engine`, through which the game MCP server tells the window a project's engine.

The browser half mounts the `gameEngines` Remote and registers the step, the row, and the cards of both dialogs for as long as the Peer may call `gameEngines/follow`. All of them read one model, which reads the engines once as the window starts, so that the dialogs open with their cards, and then follows the Host only while one of them shows. A pick shows at once, and picks are saved in their order, those for a project included; the model shows the pick until the Host's view has it, and goes back to the Host's choice with a message when the Host refused it. It also holds why the Host refused the user's acceptance of a license, which the Host's view does not say, until the user accepts again or the engine, or WASD Engine's own build of it, installs. The browser half answers the Create game project dialog's `workspace/game-project-engine` event with the engine whose card shows as picked before the user picks one.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The choice, the registered engines, the installation of chosen ones, and the Remotes |
| [`src/project-engine.ts`](src/project-engine.ts) | The record of a project's engine in its `.wasdengine` folder |
| [`src/project-files.ts`](src/project-files.ts) | The engine that a project's files are made for |
| [`src/setup.ts`](src/setup.ts) | An engine as a tool of the app's set-up |
| [`src/types.ts`](src/types.ts) | Wire types of the choice, an engine's state, its progress, and its license |
| [`src/client/mount.ts`](src/client/mount.ts) | The Remote's mount, the registrations of the step, the row, and the dialogs' cards, and Godot for an introduction that never asked |
| [`src/client/model.ts`](src/client/model.ts) | The follow stream, the user's picks, and their saves |
| [`src/client/EnginesStep.tsx`](src/client/EnginesStep.tsx) | The introduction's page |
| [`src/client/EnginesRow.tsx`](src/client/EnginesRow.tsx) | The row in Settings › General |
| [`src/client/EngineCards.tsx`](src/client/EngineCards.tsx) | The cards of the Create game project and Start developing dialogs |
| [`src/client/EngineStatus.tsx`](src/client/EngineStatus.tsx) | An engine's state, its links, its retry, and the acceptance of its license |
| [`src/client/EngineIcon.tsx`](src/client/EngineIcon.tsx) | The engines' logos, and Epic's trademark notice |
| [`src/client/locales.ts`](src/client/locales.ts) | `gameEngines` dictionaries in eight languages |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the introduction around the step, the dialogs for a new game, and what each engine installs and offers.

- [ui-settings-account](../../client/ui-settings-account/README.md#desktop-onboarding) — the Desktop introduction, its other steps, and its slots.
- [FORK.md](../../../wasdengine/FORK.md) — the Create game project dialog and its slots.
- [ui-game-mcp](../ui-game-mcp/README.md#start-developing) — the Start developing dialog and its prompt.
- [godot](../godot/README.md) — the Godot runtime, its download, and the Godot tools.
- [unreal](../unreal/README.md) — the Unreal Engine installation and the Unreal tools.
- [game-tool-setup](../game-tool-setup/README.md) — the set-up of the app's tools, which shows how far the engines are.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md) — how the game tools fit together.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the plugins of the engines, [`godot`](../godot/README.md#model-experience) and [`unreal`](../unreal/README.md#model-experience), which give agents their tools and system prompt sections only while the user builds games with their engine, and through [`new-game-guidance`](../new-game-guidance/README.md#model-experience), which names the engine that the user picked for a new game.

#### KV Cache effect

A changed choice adds or removes the tool declarations and system prompt sections of an engine, so a running conversation loses its cached prefix at its next step, also when the choice changes because a new game's engine joins it; saving the same choice again and the progress of an installation change nothing in a request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define which engines the user can choose and what the choice leaves to the user; they are current package constraints.

- **Two engines** — the package knows Godot and Unreal Engine; another engine needs its id in `GameEngineId`, its place in the order of `src/index.ts` and `src/client/model.ts`, an icon in `EnginesStep.tsx`, and its copy in every dictionary.
- **A project's engine is a default** — it neither limits which engine's tools an agent gets nor changes once the game has files, so a user who asks for another engine in the prompt gets that one, and the record may then name an engine that the game does not use.
- **Unreal Engine needs the `godot` row** — its plugin runs its games through the service of that row, so a profile that disables the row has neither engine.
- **No check of free space before a pick** — the card names the space that Unreal Engine needs, and WASD Engine's own build compares it with the disk only when it installs.
- **Files stay** — turning an engine off removes none of its files: the Godot runtime stays in WASD Engine's data folder, and so does WASD Engine's own build of Unreal Engine, while the user removes their own Unreal Engine as they installed it, with Epic Games' launcher.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The window gives each Remote namespace a service object with members of its own, `install` among them, and refuses to mount a method of the same name, which stops the whole plugin in the window. The method is therefore `installEngine`.

</details>
