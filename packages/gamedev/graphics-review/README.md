---
description: "Graphics review for the agent: graphics_review sends an image of the game's graphics, which the agent captured or made, to a reviewer that critiques it as a game art director and technical artist would and names what to fix first, with the WASD Engine tools and add-ons to use; the reviewer is the WASD Engine account's model route, which the account pays for as for any model call, and the tool gives one piece of work two reviews at most: one for each batch of graphics the agent makes itself and for the running game, a second only to check fixes, and none of downloaded assets, for every Session and for connected agents."
kind: "package-reference"
---

# @deepseek-ai/dsh-graphics-review

English | [中文](README.zh.md)

## Summary

The graphics review plugin has a reviewer critique the game's graphics. Once a batch of graphics work exists, the agent captures it on one image, for example with a `godot_play` step that sets `save`, and passes it to `graphics_review` with the work's name, what the image shows, and the game's intended look. The reviewer answers as a game art director would: at most three changes to make first, with the tools and add-ons to use, and three optional ones, never a score. One piece of work gets two reviews at most; downloads get none. Connected agents get the same tool.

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

The WASDEngine overlay [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) inserts the row `graphics-review` into every Web and Desktop profile, with its defaults:

```yaml
- id: graphics-review
  name: '@deepseek-ai/dsh-graphics-review'
```

| Field | Default | Meaning |
|---|---|---|
| `provider` | `deepseek-account` | Provider route of the WASD Engine account, whose model reviews each image |
| `model` | Empty | Model of that route; empty picks the first listed model that takes images |
| `maxTokens` | `16384` | Most tokens of one review, reasoning included |
| `reasoningEffort` | `low` | Reasoning effort of each review when the model offers it; otherwise the model's least effort |
| `timeoutMs` | `240000` | Time limit of one `graphics_review` call |
| `reviewMemoryMs` | `21600000` | How long `graphics_review` remembers a piece of work after its last review; a call for that work after it counts as its first review again |
| `maxImageBytes` | `52428800` | Largest image file read |
| `maxImageEdge` | `1568` | Longest side in pixels of the image sent |
| `maxImagePixels` | `1150000` | Most pixels of the image sent |
| `minImagePixels` | `295936` | Fewest pixels of the image sent: a smaller image, such as pixel art, is enlarged by whole pixels toward them, since the route scales a smaller image up by a fraction; the default is the account route's 544×544 |

The plugin needs the `tools` and `workingDirectory` services, and the `llm` and `attachments` services to review. With the `systemPrompt` service it adds the `graphics-review` section, with the `gameAddons` service of [`@deepseek-ai/dsh-game-addons`](../game-addons/README.md) the reviewer may name the catalog add-ons that change what a game looks like and that the user has not turned off in the Add-ons dialog, leaving out game systems, starter kits, and test frameworks, while the calling agent has `game_addons`, and Blender's add-ons only while it also has the Blender tools, with the `deepseekAccount` service of [`@deepseek-ai/dsh-deepseek-account`](../../account/deepseek-account/README.md) a route that lists no model while no one is signed in asks for a sign-in, and with the `gameMcp` service of [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.md) it offers the tool to connected agents. The Plugins page's switch turns the row off.

### The tool

`graphics_review` takes `image`, the path of a PNG, JPEG, or WebP file, relative to the working directory or absolute; `work`, a short name for the work under review, the same in its second review; `subject`, what the image shows, which part of it is under review, and which is only context; and the optional `goal`, the look the game is going for, `focus`, what to look at most, and `previous`, for the second review of the same work: what the agent changed since the first, and which of its notes it left and why. The description of `image` ends with the size the reviewer sees it at, from `maxImageEdge` and `maxImagePixels`. A `godot_play` step that sets `save`, and `godot_screenshot` and `godot_view` with `save` set to true, of [`@deepseek-ai/dsh-godot`](../godot/README.md), save their image for it as a PNG in the project's hidden `.wasdengine/screenshots/` folder, which Godot skips, so no export carries it, while a capture saved at a `path` inside the project would ship in every export; the sheet of a batch of models from Blender's `build_models`, a numbered sheet of a set of images that `image_generate` or `asset_sheet` saved, a render, an image from `image_generate`, a texture, or a sprite sheet works too. The tool reads the file within `maxImageBytes`, turns it upright, and scales it down to `maxImageEdge` and `maxImagePixels`. It enlarges an image below `minImagePixels` by the smallest whole factor that reaches them, or the largest one the upper limits allow, so the route does not scale it up by a fraction and pixel art stays crisp. It saves the image as an attachment and sends one request to the account's route: the reviewer's instructions as the system prompt, and the image with the agent's words as the user message, at `reasoningEffort` within `maxTokens`. The reply's text, after any reasoning, is the review. A missing file, a folder, a device or pipe, an empty `subject` or `work`, and a file that is not a PNG, JPEG, or WebP image fail before any request, and a cancelled call stops reading the file.

One piece of work gets two reviews at most. The tool counts them by the work's name, ignoring letter case and runs of spaces, and by the calling Session, or, for a call without one, by the game project of the folder that the image is really in, however its path spells that folder with `.`, `..`, doubled separators, or symbolic links: the nearest folder at or above it that holds `project.godot`, else that folder. A third call for the same work fails before the image is read, and says to finish what the last review says is still wrong and move on. Each call takes its place before it asks for its review, so calls at the same time cannot pass the limit, and a call that fails, that its agent cancels, or that runs out of time gives its place back. The second review sends the reviewer the text of the first with what the agent says it changed. The tool forgets a work `reviewMemoryMs` after its last review, so a later request can review it again, and keeps at most its 1,000 latest works. Each result ends with a line that says which review of the work it was and what to do next: after a first review that lists something to fix first, to make those changes in one pass and move on, and to review the work a second time, its last, only when a new image leaves the agent unsure that a change worked; after a first review whose text holds `Nothing to fix first.`, that the work needs no second review; and after the second, that it was the last.

The account pays for each review as for any model call: the WASD Engine gateway prices the tokens and counts them against the account's monthly AI usage. Once that usage is used up, the review fails with the gateway's own message, which names the account page where the user upgrades or turns on auto recharge, and asks the agent to pass it on to the user. Other failures name no model or provider and ask for another call only when one can help. The account's own refusal of a signed-in account, such as an unconfirmed email address or the waitlist, passes on its words. A missing or rejected sign-in, and a route that lists no model while no one is signed in, ask the user to sign in. A route that lists no model that takes images, as when its listing holds the reviewer back for a newer WASD Engine, a configured `model` that takes none, or a route that cannot serve the request says the reviewer is not available, that updating WASD Engine may bring it back, and to go on without a review; a configured `model` that the route refuses until WASD Engine updates asks the user to update. A request that fails the same way on every try, such as an invalid request or unsupported content, asks for another image or to go on without a review. A reply that reaches `maxTokens` before any text asks for a closer view or a narrower `focus`, and one that ends without text for one more call. A busy route asks to wait a few seconds, and any other failure asks to try again in a minute, once.

### Connected agents

Agents connected through WASD Engine's MCP server reach the tool under the provider `graphics`, titled Graphics review, without a Session: `image` must be an absolute path, and the tool is marked read-only. Their calls count the reviews of a work under the game project of its image, which every connected agent working on that game shares, helper agents included, so their `work` description asks each agent to give its work a name of its own, such as its batch's name. The provider's description in the server instructions asks the agent to review the graphics it makes once for each batch and once for the running game, again only to check fixes, and never to review downloads such as Poly Haven's; its guide, which `search_game_tools` returns with `plugin` `graphics`, says how. The provider spends the account's AI usage (`spendsUsage`), so while a Free account whose usage is used up stays on Free, the server offers connected agents none of its tools ([Free accounts whose usage is used up](../game-mcp/README.md#free-accounts-whose-usage-is-used-up)).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The model-facing texts call the reviewer a specialized graphics expert reviewer model and never mention its cost; the reviewer is the account's model route with the reviewer's instructions in [`src/prompt.ts`](src/prompt.ts), which say that the image may show one piece or a whole batch on one sheet, to judge the set from its weakest pieces and name the piece each note is about, and that the agent acts on the review once; list what to look at; the WASD Engine tools that the calling agent has, those that the Session's step admits or, for a connected agent, those that WASD Engine registers, so that a tool whose plugin is switched off on the Plugins page is never suggested, in the order the agents prefer them, with a download that suits the game's art style first and generated 2D art before art drawn by hand or in code, and Blender's `build_models` only while the agent has it; that released games play in browsers, so the reviewer suggests no effect that draws nothing there; the catalog add-ons by id, each with its cue of a few words; to judge only what the agent says is under review, at its size in the game's camera, with no note on what the agent names as context, on the image's layout, or against what it says is fixed; how to judge a second review, whose request holds the reviewer's notes from the first: whether each Fix first note is fixed and how to finish it, with a new note only for a defect that the changes caused or that a player would notice at once, no reversed change, and no repeated note that the agent says it cannot act on, such as a stock character's face; and the form of the reply, within 300 words: under Fix first, at most three defects that a player would notice within seconds, each with the piece, the change, and the tool or add-on, lighting the place before the pieces when what the player must see stands in the dark, preferring a change to a light, a setting, a material, or a script over a remake, or only `Nothing to fix first.`, and under Could polish, at most three one-line notes, with no score or grade. The text beside the image names the work under review; in a second review it holds the first review's text under `Your notes from the first review of this work:` and the agent's `previous` as `What the agent says it changed since then:`, or says that the agent did not say what it changed, and a first review with `previous` holds it as `What the agent says it changed since an earlier review:`. The request is prepared with `ctx.llm.prepareCall`, which binds the model's reasoning efforts: it asks for `reasoningEffort` when the model offers it and otherwise for the model's least effort, because the output limit counts the reasoning and the route's default effort can spend all of `maxTokens` on it. It carries the purpose `graphics-review`, the calling Session's id when the call has one, and `maxTokens`, and no temperature, which the account route ignores while the model reasons. A reply that reaches `maxTokens` keeps its text with a note that the review stops there. Sharp loads at the first review. The tool's expected failures are `HarnessError`s, whose class and code the Session's tool result records: `GRAPHICS_REVIEW_ARGUMENT` for a blank `subject` or `work`, a relative path from a call without a Session, or a network path; `GRAPHICS_REVIEW_LIMIT` for a third review of one work; `GRAPHICS_REVIEW_IMAGE` for an image the tool cannot read; and `GRAPHICS_REVIEW_FAILED` for a review the route could not make.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config, tool registration, the system prompt section, and the game MCP provider |
| [`src/tools.ts`](src/tools.ts) | The tool definition, its arguments, the count of each work's reviews, and its result |
| [`src/works.ts`](src/works.ts) | What the tool remembers of each work: its reviews, the last review's text and time, and the calls reviewing it now |
| [`src/errors.ts`](src/errors.ts) | The codes of the tool's expected failures |
| [`src/image.ts`](src/image.ts) | Reading, checking, and fitting the image |
| [`src/review.ts`](src/review.ts) | The request to the account's route, the reply, and the failure messages |
| [`src/prompt.ts`](src/prompt.ts) | The system prompt section, the MCP provider's description and guide, and the reviewer's instructions |
| [`src/mcp.ts`](src/mcp.ts) | The tool for connected agents |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the captures the review takes, the tools it suggests, and the MCP server that offers it to other agents.

- [godot](../godot/README.md) — `godot_play`, `godot_screenshot`, and `godot_view`, which save their image for the review with `save`.
- [blender](../blender/README.md) — `build_models`, whose sheet of a batch of models the review takes.
- [game-addons](../game-addons/README.md) — the catalog the reviewer names add-ons from.
- [art-references](../art-references/README.md) — references gathered before the art that the review judges.
- [game-mcp](../game-mcp/README.md) — the MCP server for agents on this computer.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md) — the game tools, their rows, and the MCP server.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

While the Session has `graphics_review`, the `graphics-review` section, under `# Graphics review`, tells the agent that the tool sends an image to a specialized graphics expert reviewer model, which critiques it and names what to fix first with the WASD Engine tools and add-ons to use; to use it only for graphics the agent makes itself, such as models, sprites, UI, lighting, or levels it builds, draws, or generates, never for assets it downloads, such as from Poly Haven, ambientCG, or the web, or for work that only adds them to the game; to review related work together as one batch on one image, once the whole batch exists, and to make the changes under Fix first in one pass; to review the same work a second time only when a new image leaves it unsure that a Fix first change worked, with that image, the same work, and `previous`, and to move on after that second, last review; to review the running game once its level, characters, and lighting are together, in up to three views sent in one message, each as its own work; and to review only its own batch when another agent gave it one. While the Session has the Godot tools, it says to capture the image with a `godot_play` step whose `save` names the shot, when the agent has that tool, and to pass that file in the same message, after that call, or with `godot_screenshot` or `godot_view` with `save` set to true, which keeps the capture out of every export, and to pass the file their result names, giving their `path` only to save it elsewhere. It says what to pass, that changes under Could polish are optional, and that a failed call does not count, and it ends by saying never to review the same work a third time or downloaded assets. As the Web and Desktop profiles compose it, with the Godot tools:

##### The `graphics-review` section

```markdown
# Graphics review

graphics_review sends an image to a specialized graphics expert reviewer model, which critiques it as a game art director and technical artist would and names what to fix first, with the WASD Engine tools and add-ons to use. Use it only for graphics you make yourself, such as a model, texture, sprite, animation, UI, lighting, effect, or level that you build, draw, or generate, and never for assets you download, such as from Poly Haven, ambientCG, or the web, or for work that only adds them to the game. Review related work together as one batch on one image, such as the sheet of a batch of models, a sheet of icons, or a screenshot of the running game from the player's camera, once, when the whole batch exists. Make the changes under Fix first in one pass. Review the same work a second time only when a new image leaves you unsure that a Fix first change worked: pass that image, the same work, and previous with what you changed and which notes you left and why. The second review is the last for that work: finish what it says is still wrong and move on. When you build the game itself, review the running game once its level, characters, and lighting are together, since that shows what no sheet of assets can: up to three views that show different things, such as the world, a fight with the HUD, and a menu, each as its own work, sent in one message. When another agent gave you a batch of assets to make, review your batch and leave the game to that agent. Capture a game screenshot with a godot_play step whose save names the shot, when you have it, and pass that file in the same message, after that call; or with godot_screenshot, or a closer look with godot_view, with save set to true, which keeps the capture out of the game and its exports, and pass the file its result names; give path instead only to save the image somewhere else. Or pass a render, an image you generated, a texture, or a sprite sheet. Pass work, a short name for the work under review that stays the same in its second review, such as "dungeon props" or "title screen"; subject, what the image shows, which part of it is under review, and which is only context, such as a backdrop or stand-in lights; and goal, the look the game is going for, such as the user's request or the style of its references. Changes under Could polish are optional: make one only when it takes a few minutes, and name the notes you left in your reply or summary. A call that fails does not count as a review. Never review the same work a third time, and never review downloaded assets.
```

#### Token effect

The section comes to about 2,550 characters.

#### KV Cache effect

The section changes only when the Godot tools join or leave the Session's tools, so it stays in the cached system prompt.

### Tool declarations

#### What the model sees

`graphics_review` with `image`, `work`, and `subject`, and the optional `goal`, `focus`, and `previous`. The description says that a specialized graphics expert reviewer model critiques an image of the game's graphics the way a game art director and technical artist would and what it looks at; to call it only for graphics the agent builds, draws, or generates, never for downloaded assets; once for each batch of related work, with one image that shows the whole batch, and once for each view of the running game; a second time for the same work only when a new image leaves it unsure that its fixes of what the first review listed under Fix first worked, with that image, the same work, and `previous`, since a piece of work gets two reviews at most; and what the review holds. The description of `image` ends with the size the reviewer sees an image at. A connected agent sees the same tool with `image` as an absolute path and a `work` description that adds that agents on the same game share the review count of each name, so to give its work a name of its own, such as its batch's name; the provider's description in the server instructions; and, when it searches the plugin, its guide.

#### Token effect

The declaration comes to about 2,550 characters of JSON, and about 2,700 for connected agents; the provider's line adds about 140 characters to the MCP server's instructions, and its guide, about 2,650, comes in the result of `search_game_tools` with `plugin` `graphics`.

#### KV Cache effect

The declaration is static, so it stays in the cached tool prefix.

### Tool results

#### What the model sees

A result is `Graphics review of <path>:`, the review in Markdown, and a closing line. The review holds, under **Fix first:**, at most three defects that a player would notice within seconds, the most important first, each with the piece or the place in the image, what to change, and how, with the tool or add-on, or only `Nothing to fix first.`; and, under **Could polish:**, at most three one-line notes; it holds no score or grade. The closing line says which review of the work it was, as `Review 1 of 2 of "<work>".` or `Review 2 of 2 of "<work>", its last.`, and what to do next. A failure says what to change: a missing file, a folder, a device or pipe, a file that is not a PNG, JPEG, or WebP image, or an empty `subject` or `work`; or it refuses a third review of the same work and says to finish what the last review says is still wrong; or it passes on the account's used-up AI usage with the page where the user pays, or the account's own refusal; or it asks to sign in, to update WASD Engine, to send another image, a closer view, or a narrower focus, to wait, or to try again once, and says when to go on without a review instead.

#### Token effect

A review is up to about 300 words, and the closing line about 160 characters. The request itself, which never enters the conversation, carries the reviewer's instructions, up to about 6,000 characters, fewer when the agent lacks some of the tools they name, plus about 80 per catalog add-on that agents may use, the image, and, in a second review, the first review's text.

#### KV Cache effect

Append-only in the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the review offers; they are current package constraints.

- **One still image** — a review judges one frame, so motion, animation timing, and other angles need images of their own, such as frames from `godot_record` or views from `godot_view`.
- **Reviews by count** — the Session's section, the guide, and the tool's description ask for one review of each batch of graphics the agent makes and of each view of the running game, and a second of the same work only when a new image leaves the agent unsure that a fix of the first's Fix first list worked, and the provider's line in the MCP server's instructions asks connected agents for the same; none asks for reviews of downloaded assets. The tool refuses a third review of one piece of work before the review is asked for, so a loop of reviews spends no more of the account's usage, but it tells a piece of work only by the name the agent gives it, ignoring letter case and runs of spaces, so a renamed work counts as new work, and by the calling Session or, for a connected agent, the game project of the image. A connected agent's call has no Session, and Claude Code's helper agents reach the server through one connection under one client name, so the tool cannot tell connected agents apart: when two of them give works in one game the same name, the second agent's first review counts as that work's second and sends the reviewer the first agent's review as its earlier notes, and a third such call is refused. Their `work` description asks each agent for a name of its own, such as its batch's name, and the app's own helper agents, which run in Sessions of their own, keep their counts apart. The app's agents and the connected agents each have their own counts, of their 1,000 latest works, which last `reviewMemoryMs`, six hours by default, while WASD Engine runs. Calls for one work at the same time are each a first review to the reviewer, since none has another's text yet. It cannot tell a downloaded asset from one the agent made, and a second review sees the first review's text but not its image.
- **The account's route only** — the review runs on the WASD Engine account's model route whatever model the Session uses, and fails while WASD Engine is signed out.
- **Generic conversation row** — the Web UI shows the call in the generic tool row; the review is its text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The reviewer's instructions name WASD Engine's tools in words, not by tool name, except for tools whose names connected agents and the Session share, such as `image_generate` and `game_addons`, and Blender's `build_models`, which they name without a prefix, as Blender's own guide does, because the Session calls Blender and GIMP tools as `mcp__wasd_blender__<tool>` and connected agents as `blender_<tool>`.

The package takes `HarnessError` from `@deepseek-ai/dsh-llm`, which re-exports the class of `@deepseek-ai/dsh-error`, so it needs no dependency of its own on `@deepseek-ai/dsh-error`.

</details>
