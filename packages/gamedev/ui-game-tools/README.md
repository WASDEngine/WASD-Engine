---
description: "Game tools tab on the Plugins page and AI models switches in Settings of the WASD Engine Web UI, for maintainers changing how ambientCG, Blender, the game add-ons, and Poly Haven appear with their logos and Loader state, adding an AI model that the user can turn on and off, or debugging a switch."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-game-tools

English | [中文](README.zh.md)

## Summary

See and switch the agent's game tools. The Plugins page, which Settings › Plugins opens, has a Game tools tab that lists ambientCG, Blender, the game add-ons, and Poly Haven with their logos, their state, and a switch that turns each off or on. Settings › General gets the switches of the AI models, which decide whether agents can make images, 3D models, music, sound effects, and voices. Neither shows whether a tool is set up; the tools' results report that. Settings › General also gets the tool usage reports switch, and Settings loses its **Open configuration file** button.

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

Open **Plugins** in the sidebar, or **Settings** › **Plugins**, and select **Game tools** to see the game tools and turn one off or on. The tab lists ambientCG, Blender, the game add-ons, and Poly Haven in that order and marks a tool that the profile does not mount. It leaves out the tools that Settings › General switches: Nano Banana, Kandinsky3D, and ElevenLabs with the [AI models](#ai-models), and Godot, whose row the Unreal Engine plugin needs as well, with the game engines ([`game-engines`](../game-engines/README.md)). Settings › General has nothing to switch for a tool whose row is off, as the tab of earlier releases could leave it, or whose plugin failed to start, so the tab then lists that tool last, with the switch that turns it on again.

### Default composition

The fork patch file [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) inserts this row after the three tool rows into every Web and Desktop profile:

```yaml
- id: ui-game-tools
  name: '@deepseek-ai/dsh-client-ui-game-tools'
```

The row takes no configuration, and its Host half does nothing: the row exists so that the Host serves the browser half. The browser half needs the `pluginInventory` Remote. Its tab registers once the `pluginManager` Remote exists and appears on the page of [`ui-plugin-manager`](../../client/ui-plugin-manager/README.md). A profile patch entry `- id: ui-game-tools` with `disabled: true` removes the tab, the AI models, and the usage reports switch, brings back the [**Open configuration file** button](#settings-header), and leaves the tools running.

### Reading a card

Each card shows the tool's logo, its title and description in the current language, and its state. The logo is the package's `icon.svg`, which the Host sends with the package metadata; a package without an icon, or an icon that fails to decode, shows the default plugin artwork. An enabled tool carries no tag. **Off** marks a tool whose row is disabled, **Failed** a tool whose start failed, and **Not in this profile** a tool that no row of the profile mounts; the Host's startup diagnostic shows below the description. A dot beside the title marks a tool that waits for its dependencies, loads, or unloads, and a note shows a package metadata error.

### The switch

On the Plugins page tab, each tool that the profile mounts has a switch while the Host manages the profile. The switch calls `pluginManager.setPluginEnabled` with the tool's Loader entry, and the [plugin manager](../../boot/plugin-manager/README.md#use-this-package) records the change in the profile patch and applies it: turning a tool off sets `disabled: true` on the row's entry there, adding `- id: <row>` when the patch has none, and turning it on removes an entry that holds nothing else, or sets `disabled: false`. While the change runs, the switch is disabled with a progress dot beside it, and screen readers hear which tool changes; a switch that had the focus gets it back when the change ends. A change that applies shows nothing more; a change that waits for a restart, one that a higher-priority patch overrides, and one that fails each show a toast that names the tool and the reason, and the toast stays until it fades, even after the person leaves the tab or the Plugins page. A row that the profile patch cannot address uniquely, or that plugin management needs, shows a disabled switch with the reason as its hover text. A Host that manages no profile shows the cards without switches and a line that says why.

<a id="ai-models"></a>
### AI models

Settings › General shows **AI models** right after the game engines, with one switch for each thing that agents can make with AI:

| Switch | Row and field that it sets | Default | Tools that it gives agents |
|---|---|---|---|
| Image | `enabled` of [`image-generation`](../image-generation/README.md) | On | `image_generate`, and `game_create_character` of the [game add-ons](../game-addons/README.md), which works from drawings |
| 3D Models | `enabled` of [`model-generation`](../model-generation/README.md) | Off | `model_generate` |
| Music | `music` of [`elevenlabs`](../elevenlabs/README.md) | On | `elevenlabs_music` |
| Sound Effects | `soundEffects` of `elevenlabs` | On | `elevenlabs_sound_effect` |
| Voice | `voice` of `elevenlabs` | On | `elevenlabs_voices`, `elevenlabs_speech`, `elevenlabs_clone_voice`, `elevenlabs_delete_voice` |

A switch applies while the app runs, to the WASD Agent and to the agents connected through WASD Engine's MCP server alike: while it is off, they do not have its tools, and a call that names one fails before any request. A call that was already running finishes. The defaults are those of the plugins' own configuration. The profile patch holds only the switches that the user pressed, so a release that changes a default changes it for everyone who never pressed that switch, and nobody else's choice. Like every settings change, a press also copies what the fork patch file configures for the row, such as `apiOrigin`, into the profile patch, so a later change to that row in the fork patch file does not reach that user.

A pick shows at once. When the Host refuses a write or does not answer, the switch goes back to what the Host accepted last, and a line under the switches asks the user to try again. For a client that may not change settings the switches are disabled. They are off and disabled, with a note that points to the Game tools tab, for a plugin that is off or failed to start. The row is there while the Host serves any of the three plugins.

### Usage reports

Settings › General shows **Send tool usage reports** while the Host serves the `agent-feedback` row of [`@deepseek-ai/dsh-agent-feedback`](../agent-feedback/README.md), right after the Session log upload row. Its switch shows the row's `usageReports` as the Host accepted it and writes the change through the shared settings form, which applies it while the app runs: off, agents' tool calls count nothing and no usage report is sent, while `feedback_send` stays. The switch is disabled while a write runs, before the form has read the setting, and for a client that may not change settings; a toast says whether the change was saved, and a refused or failed write leaves the switch at the accepted value.

<a id="settings-header"></a>
### Settings header

The header of Settings has no button besides Close. The package leaves out the **Open configuration file** button of [`ui-settings-general`](../../client/ui-settings-general/README.md), which opens the profile's `cordis.patch.yml` in a text editor on the computer that runs the app. The file stays in the profile's folder, and an edit made there by hand still applies.

### Reading again and failures

The tab reads each time it mounts, and again after each switch change, each change that the plugin manager announces, and each reconnection, so a change made elsewhere on the Plugins page or in another client shows there too; during a later read it keeps the cards of the last one. The tab shows placeholder cards until the first read answers. A failed first read shows a message with **Retry**, and a Peer without owner access, such as a LiveShare viewer, reads that only the owner can see the game tools. A failed later read keeps the cards and offers **Retry** below them.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package adds its tab through the extension point of the Plugins page, without changing the page. In a scope that waits for `remote.pluginManager`, its browser plugin registers the tab into `plugins.tab` with id `game-tools` and order −10, after Installed and before Discover, together with the `shell.overlay` entry `game-tools.toast`, which shows the switch toasts outside the tab. Every registration uses `ctx.slots.inject()`, so it follows late slot declaration and teardown; the package imports only types from other plugins.

In scopes that wait for `configForms`, the plugin also registers the AI models into `settings.general.item` with id `ai-models` and order 81 for as long as `configForms.whileServed` finds one of their three rows, and the usage reports switch with id `agent-feedback.usage-reports` and order 91 for as long as it finds `agent-feedback`, with its `shell.overlay` toast `agent-feedback.usage-reports.toast`. A form queues its writes and publishes what the Host accepted with the last of them, so the AI models keep the user's picks until the last write to their row is answered. `ui-settings-general` registers its Open configuration file button in `settings.action` with id `open-document` and has no setting that removes it, so the plugin registers a component that renders nothing there, with the same id and priority −1; of two entries with one id, the slot renders the one with the lower priority. No Remote call runs while the plugin activates. The tab's controller reads `pluginInventory.list()` for `managementAvailable` and then `pluginManager.listPlugins()`, whose rows carry either a `patchId` or a `readOnlyReason`. It keeps the tab state in a snapshot store, which the tab and the toast read, numbers its reads so that only the newest answer lands, and turns each `ChangeResult` of a switch into a notice; a write that applies leaves another tool's notice in place. The tab picks the tools by package name from `GAME_TOOL_MODULES`, which the web-app overlay drift spec compares with the overlay's tool rows; the same spec pins the default of each AI model.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Empty Host `apply` of the Loader row |
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries, the registrations of the tab, the toasts, the AI models, and the usage reports switch, and the entry in place of the Open configuration file button |
| [`src/client/tools.ts`](src/client/tools.ts) | `GAME_TOOL_MODULES`, the tools that the tab lists only while they are off or failed, the entry lookup, and the read failure classes |
| [`src/client/controller.ts`](src/client/controller.ts) | Plugins page tab reads, switch writes, and notices |
| [`src/client/presentation.ts`](src/client/presentation.ts) | Lock reasons and notice sentences |
| [`src/client/GameToolsNoticeToast.tsx`](src/client/GameToolsNoticeToast.tsx) | The `shell.overlay` toast of the notices |
| [`src/client/GameToolCard.tsx`](src/client/GameToolCard.tsx) | Cards, placeholders, and the read failure notice of the tab |
| [`src/client/PluginsGameToolsTab.tsx`](src/client/PluginsGameToolsTab.tsx) | The tab |
| [`src/client/ai-models.ts`](src/client/ai-models.ts), [`src/client/AiModelsRow.tsx`](src/client/AiModelsRow.tsx) | The AI models with the row and field of each, the writes of their switches, and their General row |
| [`src/client/usage-reports.ts`](src/client/usage-reports.ts), [`src/client/UsageReportsRow.tsx`](src/client/UsageReportsRow.tsx) | The usage reports switch's writes, its General row, and its toast |
| [`src/client/locales.ts`](src/client/locales.ts) | `gameTools` dictionaries in eight languages |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the tool rows, the page that holds the tab, and the Host services the tab and the switches use.

- [Game tools subsystem page](../../../docs/subsystems/gamedev.md#game-tools-tabs) — how the tabs relate to the tool rows and their logos.
- [ui-plugin-manager](../../client/ui-plugin-manager/README.md) — the Plugins page and its `plugins.tab` slot.
- [plugin-manager](../../boot/plugin-manager/README.md) — the Host operations behind the switch.
- [plugin-inventory](../../host/plugin-inventory/README.md) — the Host's read-only Loader projection that the tab reads.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side view and switch of the game tool rows that registers nothing model-facing; the README of each row's package says what its switch adds to a request and takes from it.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the tab and the switches show and when; they are current package constraints.

- **A fixed list of tools** — the tab lists the packages in `GAME_TOOL_MODULES`; a tool row added to the overlay appears in the tab only after its package joins that list, and the overlay drift spec fails until both agree.
- **Loader state only** — a card shows whether its row is enabled, loading, or failed, not whether the tool's application is set up, such as Blender's `bpy` environment; the tools' results report that.
- **No availability of the AI models** — a switch that is on does not show whether the app is signed in, whether the account has AI usage left, or whether a server makes 3D models now; the tools' results say so.
- **Unannounced profile edits** — the plugin manager announces no change for a hand edit of the profile patch, which HMR applies, so the Plugins page tab shows it only when the tab mounts again; the tab has no Refresh control, and the page hides its own while a contributed tab is open.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
