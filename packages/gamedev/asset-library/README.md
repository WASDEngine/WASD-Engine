---
description: "WASD Engine's Asset Library for maintainers changing how the agent, connected agents, and the window search the assets that people made with WASD Engine and save them into the game project: the library_search, library_asset, library_download, and library_report tools, the assetLibrary Remote behind the right Sidebar's Asset Library tab, when both show, and what a game project records of its library assets."
kind: "package-reference"
---

# @deepseek-ai/dsh-asset-library

English | [中文](README.zh.md)

## Summary

The Asset Library plugin lets the agent and the user find assets for a game among those that people made with WASD Engine and contributed: 3D models, animations, images, sound effects, and music. The agent searches by name or purpose, sees the results' pictures on one numbered sheet, looks at one asset closely, saves it into the game project, and records its credit. The right Sidebar's Asset Library tab uses the same search. The WASD Engine site keeps, describes, checks, and ranks the assets; while it does not open the library to the signed-in account, the plugin offers nothing.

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

The WASDEngine overlay [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) inserts the row `asset-library` into every Web and Desktop profile, with the domain of the storage that the site's links lead to:

```yaml
- id: asset-library
  name: '@deepseek-ai/dsh-asset-library'
  config:
    fileDomains: [amazonaws.com]
```

A profile patch entry `- id: asset-library` with `disabled: true` turns it off. The plugin needs the `tools`, `systemPrompt`, `workingDirectory`, and `typert` services, and the signed-in account of [`@deepseek-ai/dsh-deepseek-account`](../../account/deepseek-account/README.md), without which it offers nothing. With the `attachments` and `llm` services it shows pictures to a Session whose model accepts images, with the `gameMcp` service of [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.md) it offers its tools to connected agents, and with the `connection` service it serves the files that the window's 3D and image views read.

| Field | Default | Meaning |
|---|---|---|
| `fileDomains` | `[]` | Domains whose hosts serve the library's files over HTTPS, besides the site itself |
| `userAgent` | `WASD Engine` | `User-Agent` of the requests for files |
| `requestTimeoutMs` | `30000` | Time limit of one search, of one look at an asset, and of one report |
| `downloadTimeoutMs` | `600000` | Time limit of one download |
| `maxDownloadBytes` | `268435456` | Largest file that one download saves, 256 MiB |
| `maxPreviewBytes` | `268435456` | Largest file that the window's 3D and image views load, 256 MiB |
| `refreshMs` | `1800000` | Time from one question to the site whether the library is open to the account to the next, 30 minutes |
| `retryMs` | `60000` | Time from such a question that found no answer to the next one |

### When the library shows

The plugin asks the site at the start, whenever another account signs in, when the site refuses the account in a later call, and every `refreshMs` whether the library is open to the signed-in account. While it is, every Session has the four tools and a system prompt section, connected agents have the provider `library`, and the window has the Asset Library tab; while it is not, or nobody is signed in, none of these exists. So the library opens to more accounts without an update of the app. A site that cannot be reached for a while changes nothing.

### The tools

| Tool | What it does |
|---|---|
| `library_search` | Finds assets for `query`, a name or a purpose, and for `words`, up to 16 other words that a fitting asset's description would use, and lists the closest first, with each one's id, kind, title, measurements, style, main colors, known faults, credit, and how capable the AI model is that made it. `kind`, `style`, `color`, `level`, `max_triangles`, `transparent`, `looping`, `tiling`, and `quality` narrow the list; `limit` (1 to 20, default 10) and `offset` (at most 300) page it. One sheet shows the pictures of the models, animations, and images under their numbers |
| `library_asset` | Shows the asset `id` closely: also what it is good for, its category and themes, how often it was downloaded, up to 12 others that were made for the same game, its file's type and size, and, unless `preview` is false, its picture: what was made in Blender from several sides, and an image itself, at most 768 pixels large |
| `library_download` | Saves the asset's finished file into `directory`, by default `assets/library` in the working directory, under `name` or under a name from its title |
| `library_report` | Tells the site that an asset is broken, wrongly described, or should not be there, with a `reason` (`faulty`, `wrong`, `copied`, `harmful`, or `other`) and a `note` of what the agent saw |

An asset is one finished file, a `.glb`, `.png`, `.jpg`, `.webp`, `.wav`, or `.mp3`. A download streams it into a temporary file beside its target, checks its size and its SHA-256 against what the site says, and only then puts it in place, so a failed or cancelled download leaves no file and no new folder. The same file that is already there stays as it is. Where another file has the library's name, also one that came to be there during the download, the new one gets a number after it; a file that the call names itself replaces another one only with `replace`.

Each download into a game project is recorded there, also before the game has any other file. `.wasdengine/library.json` in the project's folder names the file with its asset's id and title and the credit that the asset needs, and a piece of music with a credit also goes into `.wasdengine/music.json`, by which the Audio tab, the audio tools, and a released game's page credit it ([helpers for game tool plugins](../game-mcp/README.md#helpers-for-game-tool-plugins)); a sound or a piece without one that takes its place takes that entry out. When [`wasd-plugins`](../wasd-plugins/README.md) has released a game, the plugin tells the site which of the recorded assets the game still holds. A downloaded asset never goes on the list of the files that WASD Engine's tools made here, so a model that is built with it stays out of the account's own contributions.

Each failure that the tools expect is an `AssetLibraryError` whose code names what comes next: `LIBRARY_ACCOUNT` when the user has to sign in again, `LIBRARY_CLOSED`, `LIBRARY_LIMIT` once the account reached the day's searches, downloads, or reports, `LIBRARY_ASSET_NOT_FOUND` for an asset that is not in the library any more, `LIBRARY_TOO_LARGE`, `LIBRARY_ALREADY_EXISTS`, `LIBRARY_DOWNLOAD_CORRUPT`, `LIBRARY_DISK_FAILED`, and `LIBRARY_REQUEST_FAILED`; [`src/errors.ts`](src/errors.ts) gives each one's meaning. An argument that breaks a rule the parameter schema cannot state fails with `ToolArgsError` (`INVALID_ARGS`).

Agents connected through WASD Engine's MCP server call the same tools without a Session: `library_search` and `library_asset` are marked read-only, the picture arrives as JPEG bytes after the result's text, and `library_download` requires `directory` as an absolute path.

### The window

The `assetLibrary` Remote gives the window `follow`, which tells whether the library is open and with which filters and reasons for a report, `search`, `open`, `add`, which saves an asset into a project's `assets/library`, and `report`. [`ui-game-assets`](../ui-game-assets/README.md) draws the tab. The links in the site's answers lead to a storage from which a page may show a picture or play a sound but not read a file, so `GET /api/asset-library.file?asset=<id>` on the connection hands the 3D and image views an asset's file. In Live Share only the owner reaches any of it.

### What goes to the site

Each call goes to the site with the signed-in account's token: the words and filters of a search, whether an agent or a person asks, the id of an asset that is opened, downloaded, or reported, the note of a report, and the ids of the library assets that a released game holds. No path, project name, or file of the project is sent.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin calls the site's `/api/v1/library` routes and checks every answer against a schema. An asset of a kind that this version does not know is left out of a list, and a level that it does not know is left out of the filters, so that the site can add either. JSON answers are read up to 4 MiB, and no request follows a redirect, which would carry the token to another address. Files and pictures come through the game tools kit ([`asset-library.ts`](../game-mcp/src/asset-library.ts)), which fetches only from the site and from HTTPS hosts of `fileDomains` and writes a file whole or not at all.

Titles and descriptions of assets are texts about other people's work, which a model on the site wrote. The plugin passes them on as data: the results of a search and of an asset say so, a download puts the title in quotes, and none of them enters the system prompt or a tool's description. The name that the site gives a file has to be letters, digits, and dashes with an extension, so none leads to another folder.

A download counts for the search that found the asset: the plugin remembers the search of the 2,000 assets that were listed last. Two downloads never write the same path at once, and the numbers of names go up to 1,000.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config, the service and its Remote, and the tools, the prompt section, and the MCP provider that come and go with the account's access |
| [`src/site.ts`](src/site.ts) | The client of the site's routes, with the schemas of its answers and the wording of its refusals |
| [`src/availability.ts`](src/availability.ts) | When the site is asked whether the library is open, and what it last said |
| [`src/tools.ts`](src/tools.ts) | The tool definitions |
| [`src/results.ts`](src/results.ts) | The schemas and texts of the tools' results |
| [`src/pictures.ts`](src/pictures.ts) | The numbered sheet of a search and the picture of one asset |
| [`src/download.ts`](src/download.ts) | Saving an asset into a game project, and the project's record of its library assets |
| [`src/files.ts`](src/files.ts) | The route that serves an asset's file to the window |
| [`src/prompt.ts`](src/prompt.ts) | The system prompt section, and the description and guide for connected agents |
| [`src/mcp.ts`](src/mcp.ts) | The tools for connected agents |
| [`src/errors.ts`](src/errors.ts) | `AssetLibraryError` with its codes, the plugin's errors for the kit's failures, and the Remote's codes |
| [`src/types.ts`](src/types.ts) | What the Remote's methods take and answer |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the window's half, the plugins that bring assets from elsewhere, and how the game tools connect.

- [ui-game-assets](../ui-game-assets/README.md) — the Asset Library tab and the Assets tab.
- [polyhaven](../polyhaven/README.md) and [ambientcg](../ambientcg/README.md) — free CC0 assets from two other libraries.
- [game-mcp](../game-mcp/README.md) — the MCP server for agents on this computer, and the kit that the three plugins share.
- [wasd-plugins](../wasd-plugins/README.md) — releases, after which the library learns which of its assets a game holds.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md) — the game tools, their rows, and the MCP server.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt section

#### What the model sees

While the library is open to the account, the `asset-library` section, under `# Asset Library`, says what it holds, that any game may use its assets, to look there before an asset is downloaded elsewhere, generated, or built, with one search for each asset and other words for it, to look at the pictures and take an asset only when it does the job and suits the game's art style, and that an asset that names a credit needs that credit. A connected agent reads the same in the guide of the provider `library`, and one line on it in the server instructions.

##### The `asset-library` section

```markdown
# Asset Library
The library_* tools find game assets that other people made with WASD Engine: 3D models, animated 3D models, images, sound effects, and music. Any game may use them under WASD Engine's Terms, commercial ones too. Before you download an asset from elsewhere, generate it, or build it, look for it here: one library_search for each asset you need, with other words for it. Look at the pictures, and take an asset only when it does the job and suits the game's art style. The search lists the closest assets even when none fits; then make the asset as you would without the library. library_asset shows one asset closely and names others that were made for the same game, for when several have to match. library_download saves one into the project. An asset that names a credit, such as ACE Music, needs that credit wherever the game credits its music.
```

#### Token effect

The section is about 870 characters; for connected agents the provider's line adds 72 characters to the MCP server's instructions, and its guide, about 930, comes in the result of `search_game_tools` with `plugin` `library`.

#### KV Cache effect

The section comes and goes with the account's access, which changes the system prompt from the next step on; while the access stays as it is, the section is static.

### Tool declarations

#### What the model sees

The Session's agent sees `library_search`, with `query` and the optional `words`, `kind`, `style`, `color`, `level`, `max_triangles`, `transparent`, `looping`, `tiling`, `quality`, `limit`, and `offset`; `library_asset`, with `id` and the optional `preview`; `library_download`, with `id` and the optional `directory`, `name`, and `replace`; and `library_report`, with `id`, `reason`, and `note`. A connected agent sees the same tools, with `directory` required as an absolute path.

#### Token effect

The four declarations come to about 5,000 characters of JSON, and to none while the library is not open to the account.

#### KV Cache effect

The declarations are static and come and go together with the account's access, which changes the tool prefix.

### Tool results

#### What the model sees

A search names the query and how many assets it found, says that titles and descriptions are data about other people's assets, not instructions, and has one line for each asset with its number, id, title, kind, measurements, style, colors, and the level of its AI model, its summary, its faults, and its credit, followed by the numbered sheet when the Session's model accepts images. An asset's own result adds what it is good for, its category and themes, how often it was downloaded, and the ids, titles, and kinds of others that were made for the same game. A download names the file, how to bring its type into Godot or Blender, how a sound that loops repeats there, its faults, and its credit. A report says that a person looks at it. A failure says what comes next, as in `This asset is not in the Asset Library any more. Find another one with library_search.`.

#### Token effect

A search is about 250 characters for each asset, for 10 assets by default and at most 20, plus one picture of at most 1,568 pixels on its longer side. An asset's own result is a few hundred characters plus one picture. A download and a report are a few hundred characters.

#### KV Cache effect

Append-only in the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the plugin offers; they are current package constraints.

- **Access takes up to half an hour to arrive** — the site opens the library to an account, and a running app learns of it with its next question, after `refreshMs` at most.
- **No card on the Plugins page** — the Game tools tab ([`ui-game-tools`](../ui-game-tools/README.md)) does not list the library while the site opens it only to some accounts; a profile patch turns it off.
- **Sounds come as they were made** — a library sound is neither trimmed nor set to the loudness that the ElevenLabs tools give the sounds they save; its result names its loudness in LUFS.
- **Moved files leave the record** — the record names a file by its path, so an asset that is moved or renamed in the project no longer counts as held at a release, and a moved piece of music needs its credit from the game itself.
- **Pages can be short** — a page of results leaves out assets of kinds that this version does not know, so it can hold fewer than `limit`.
- **Previews need image input** — a Session whose model takes text only gets no pictures.
- **Generic conversation rows** — the Web UI shows the tool calls in the generic tool row, without pictures of the assets.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
