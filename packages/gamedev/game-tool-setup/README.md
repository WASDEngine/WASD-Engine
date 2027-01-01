---
description: "The set-up of WASD Engine's own tools, for maintainers changing how Blender, the chosen game engines, MakeHuman, and the animation libraries download and install after the first start, in which order, what the introduction, the Sidebar, and the Chat show meanwhile, or how a plugin hands its installation to the set-up."
kind: "package-reference"
---

# @deepseek-ai/dsh-game-tool-setup

English | [中文](README.zh.md)

## Summary

The Desktop app ships without the large tools that games are built with. This plugin installs them while the user goes through the introduction, plays, and builds: Blender first, then MakeHuman and the animation libraries, with Godot beside them once the user picked it. The introduction, the foot of the left Sidebar, and the Chat show how far they are. Nothing waits for the set-up except an agent's call that needs a tool which is not there yet.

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
- id: game-tool-setup
  name: '@deepseek-ai/dsh-game-tool-setup'
  config:
    background: !!js "ctx.get('profileContext')?.name === 'desktop'"
    removedToolData:
      - !!js dshHomePath('gimp')
      - !!js dshHomePath('supercollider')
```

| Option | Default | Meaning |
|---|---|---|
| `background` | `false` | Whether missing tools install by themselves once a window follows the set-up. Otherwise each one installs when an agent's call needs it, and the window shows only what installs. |
| `retryInitialMs` | `60000` | Milliseconds before a failed tool is tried again, unless its server has [a wrong file](#the-tools). The wait doubles after each further failure. |
| `retryMaxMs` | `3600000` | The longest of these waits, at least `retryInitialMs`. |
| `removedToolData` | `[]` | Data folders of tools that WASD Engine no longer has, which every start deletes in the background, as [Data of removed tools](#data-of-removed-tools) describes. A folder that is not absolute, or a root, stops the plugin's start. |

The plugin needs `typert`. Turning its row off leaves the tools as they are with `background` off: each installs when a call needs it, and the window says nothing about it. The data folders of removed tools then stay.

<a id="the-tools"></a>
### The tools

| Tool | Installed by | What it brings |
|---|---|---|
| `blender` | [`blender`](../blender/README.md) | WASD Engine's own build of the `bpy` module with its Python, on Macs with Apple silicon and Windows x64 |
| `godot`, `unreal` | [`game-engines`](../game-engines/README.md), for the engines that the user builds games with | What the engine's plugin installs |
| `makehuman` | [`game-addons`](../game-addons/README.md), for the catalog entries with `"toolSetup": "makehuman"` | The add-on MPFB and its pack of people, clothes, and skins |
| `animations` | [`game-addons`](../game-addons/README.md), for the entries with `"toolSetup": "animations"` | The archives of the animation libraries, which wait for the projects that install them |

With `background`, Blender, MakeHuman, and the animations install one after another, so that the first one has the connection to itself, and Godot installs beside them, since the user's first game needs it soon. The Game engines plugin installs a chosen engine by itself as well, and the set-up joins that installation. Unreal Engine's, whose download is large, it only shows, and tries again when the user asks.

A tool that fails does not hold up the next one. It is tried again after `retryInitialMs`, then after waits that double up to `retryMaxMs`, at each start, and as soon as the user clicks **Try again**. The downloads of Blender, MakeHuman, and the animations then go on from the bytes that arrived, and Godot's starts over. An agent's call that needs a tool installs it at once, also ahead of the order, and joins the installation that runs.

A tool is not tried again by itself when the server of Blender, Godot, MakeHuman, or the animations has another file than the one that this version of WASD Engine expects, by the size that the server states, the byte at which its file ended twice, or the SHA-256, since another attempt would download the same file again. The list then says that an update brings the right file, and an agent's call that needs the tool fails at once with that reason; only **Try again** and the next start ask the server again. A stated size that differs ends the request before any of the file is downloaded. A web page in place of the file, such as the sign-in page of a network, goes away by itself, so it counts as a broken connection.

The set-up starts when a window first follows it, so a Host that runs without one, such as the one that tests the packaged app, downloads nothing.

<a id="what-the-window-shows"></a>
### What the window shows

| Place | Slot | While tools install | Once they are ready | After a failure |
|---|---|---|---|---|
| Every page of the [Desktop introduction](../../client/ui-settings-account/README.md#desktop-onboarding), and its sign-in dialog | `settings.account.onboarding.status` | **Setting up your tools**, the percentage, and a bar | **Your tools are ready**, for 6 seconds; in the dialog until it closes, so that its button does not move | Which tool could not be installed, and **Try again** |
| The foot of the left Sidebar | `sidebar.footer.action` | The same as a row; in the narrow Sidebar an icon in a ring that fills | The same, for 6 seconds | The same |
| The Chat, under the steps that run | `conversation.chat.process.status` | While a call waits for a tool: which one, and how far it is | — | — |

Nothing shows when every tool was there from the start. The percentage covers the downloads of all tools that install, and it never goes down: when another download joins, such as that of an engine the user just picked, or one fails, the rest of the bar stands for what is still to come. A tool's size is known once its download has begun; until then the percentage stays where it is, or the bar shows a moving piece without one. It stays below 100 until the last tool is installed.

A click on the Sidebar's row opens the list of the tools with what each is for, how far it is, and why one could not be installed, over how long the downloads still take at the speed of the last 30 seconds. The list stays open until a click beside it, Escape, or the focus leaving it.

The line in the Chat appears once a call waited for a second. It stands outside the group of steps, so it shows whether or not the group is open. A call waits for a tool when its name starts with a `prefix` of the tool and, for the add-ons, its arguments name one of them; calls that another call makes count too. `game_create_human` counts as waiting for MakeHuman, for Blender, and, while the user builds games with one engine, for that engine; the line names the engine only once the others are there. It does so also while Unreal looks for a prepared MetaHuman or assembles one, which needs only the engine. `game_create_character` counts as waiting for the same tools but MakeHuman, which it does not use.

### Hand over an installation

A plugin that installs a tool calls `ctx.toolSetup.provide()` and disposes the registration through the returned function; a second provider of the same tool throws.

| Member | Meaning |
|---|---|
| `id` | `blender`, `godot`, `unreal`, `makehuman`, or `animations` |
| `installation` | `view(signal)`, `install(signal, again)`, and `watch(listener)`, as the class `Installation` of [`src/installation.ts`](src/installation.ts) has them. A failure is a `failed` view; a rejection counts as one. With `wrongFile`, the view says that the server has another file than the expected one, and the set-up installs the tool again only as the user asks, which `again` tells |
| `calls` | The calls that need it, as a list or as a function that gives the list for each view. Each entry has `prefix`, how the names of the agents' tools start, and optionally `naming`, the words one of which such a call's arguments hold |

An `unsupported` view leaves the tool out, as for an engine that the user did not choose and for a computer that cannot run Blender's build.

`ctx.toolSetup.installation(steps)` makes an `Installation`, which its plugin disposes, from the steps that find and install one thing: `look(signal)` says whether it is ready, missing, or nothing to install, `install(progress, signal, again)` downloads and installs it, the optional `bytes()` gives the size of its download beforehand, and the optional `isWrongFile(error)` tells whether `install` failed because a server has another file than the expected one. It installs once at a time for every caller, and after such a failure only for an `install` with `again`, or once `refresh()` told that something else is missing. `install` starts the installation or joins the one that runs, and a caller whose signal aborts leaves it running; `watch` tells of each change and each megabyte. A plugin without a Client half may also bundle the class from `@deepseek-ai/dsh-game-tool-setup/installation`, as Blender does, whose installation exists without this plugin.

### Remotes

| Remote | Behavior |
|---|---|
| `toolSetup/follow` | Streams the tools in display order, now and after each change, at most four times a second. With `background`, its first follower starts the set-up |
| `toolSetup/retry` | Tries every failed tool again at once, also one whose server had a wrong file, and returns when the attempts began |

Both are the owner's alone: LiveShare viewers cannot call them, so they see none of this.

<a id="data-of-removed-tools"></a>
### Data of removed tools

Releases up to 1.2.3 had tools for GIMP and SuperCollider, which kept their files in `gimp` and `supercollider` in WASD Engine's data folder, `~/.wasdengine` unless `DSH_HOME` moves it: worker scripts, their workers' folders, GIMP's profile, and on Windows the GIMP runtime that the app unpacked there, of hundreds of megabytes. At every start the plugin deletes the folders of `removedToolData` one after another in the background; the start does not wait for it, and nothing is shown or logged. Each folder first moves to `.<name>.removed` beside it, and goes from there. It stays until a later start while a server process of an earlier release may use it, which its folder `workers/<process id>` of a running process shows, and while the system refuses to move it, as Windows does while a program runs from it. What a deletion that was cut short left in `.<name>.removed` goes at the next start. The plugin's stop ends the clean-up before its next folder, and waits for a deletion that runs. A link in a folder goes without what it points to, and nothing outside the listed folders and their `.<name>.removed` changes: SuperCollider's own folder of the user, such as `%LOCALAPPDATA%\SuperCollider` on Windows, stays, and so does a data folder that the user's own configuration moved elsewhere.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

A lane installs its tools in order: it looks at each one, installs the first that is missing, and looks again. Once nothing is missing it waits until a tool changes, or until a failed one is due again, which one whose server has a wrong file never is. A lane asks for an installation the way an agent's call does, so both share one download, and a tool that somebody else installed meanwhile is simply there. When the plugin stops, its lanes, its attempts, and its streams end; the installation that runs belongs to the tool's plugin.

The browser half follows the Host while something reads the set-up, as the Sidebar's row always does. `SetupProgress` works out the phase, the percentage, and the time left from one view after another: the tools that install from when the first begins until none is left make one round.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The service `toolSetup`, its lanes' order, and the Remotes |
| [`src/lane.ts`](src/lane.ts) | Tools that install one after another, and the waits after a failure |
| [`src/tool.ts`](src/tool.ts) | One tool, and how the window shows its installation |
| [`src/installation.ts`](src/installation.ts) | The `Installation` that a tool's plugin hands over, also the entry `/installation` |
| [`src/removed-tools.ts`](src/removed-tools.ts) | The deletion of the data folders of removed tools |
| [`src/types.ts`](src/types.ts) | Wire types of the tools and how far they are |
| [`src/client/mount.ts`](src/client/mount.ts) | The Remote's mount and the three registrations |
| [`src/client/model.ts`](src/client/model.ts) | The follow stream, and how long the window says that the tools are ready |
| [`src/client/progress.ts`](src/client/progress.ts) | The percentage and the time left |
| [`src/client/SetupLine.tsx`](src/client/SetupLine.tsx) | The line in the introduction |
| [`src/client/SetupRow.tsx`](src/client/SetupRow.tsx), [`src/client/SetupList.tsx`](src/client/SetupList.tsx) | The row at the Sidebar's foot, and its list |
| [`src/client/SetupWait.tsx`](src/client/SetupWait.tsx) | The line in the Chat, and which call waits for which tool |
| [`src/client/locales.ts`](src/client/locales.ts) | `toolSetup` dictionaries in eight languages |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover what each tool installs and the places that show the set-up.

- [blender](../blender/README.md) — the build of Blender, its download, and the Blender tools.
- [game-addons](../game-addons/README.md) — the add-on catalog, its archives, and the add-on store.
- [game-engines](../game-engines/README.md) — the choice of game engines and their installation.
- [ui-settings-account](../../client/ui-settings-account/README.md#desktop-onboarding) — the Desktop introduction and its slots.
- [ui-chat](../../client/ui-chat/README.md) — the Chat's groups of steps and its slots.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md) — how the game tools fit together.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the plugins of the tools, [`blender`](../blender/README.md#model-experience), [`game-addons`](../game-addons/README.md#model-experience), and those of the [game engines](../game-engines/README.md#model-experience), whose calls wait until their tool is installed.

#### KV Cache effect

None: no installation and no change of its progress alters a request, and a call that waited has the same result as one that did not.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the set-up tells the user and what it leaves to them; they are current package constraints.

- **Five tools** — another one needs its id in `ToolSetupId`, its place in `TOOL_IDS` and, to install by itself, in `LANES` of `src/index.ts`, and its name and purpose in every dictionary.
- **No pause** — the user can neither pause the downloads nor pick the tools; switching the plugin off keeps a missing tool from installing until a call needs it, and turning an add-on off in the Add-ons dialog leaves it out.
- **Reasons in English** — why a tool could not be installed comes from its plugin, which says it in English. Only that its server has a wrong file is said in the user's language, with the plugin's words as the hover text.
- **Calls by name** — the Chat knows from a call's name and arguments that it waits. A command that uses a tool by itself, such as a shell command that runs Blender, shows no line.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`lib/installation.js`, the entry `/installation`, is a bundle of its own: a published compiled module would bring the compiled views along, which import style sheets that the package does not publish. The Blender plugin inlines the class so that it can install Blender without this plugin. Its `tsdown.config.ts` points the entry at the compiled module, because the Host pass builds the packages at the same time and the bundle may not be there yet; another plugin that inlines the class needs the same line.

</details>
