---
description: "3D model generation for the agent: the model_generate tool of every Session and of WASD Engine's MCP server, which makes a textured 3D model of the object in an image and saves it as a .glb file into the game project, waiting for it or leaving it to a later call, made by the WASD Engine API with Kandinsky3D and charged to the signed-in account's plan."
kind: "package-reference"
---

# @deepseek-ai/dsh-model-generation

English | [中文](README.zh.md)

## Summary

The 3D model generation plugin lets the agent make the few models that are hard to build from shapes, such as creatures and ornate props. From an image of the object on a transparent background, the tool makes a textured 3D model in about ten minutes and saves it as a `.glb` file in the game project. WASD Engine's own servers make the models with Kandinsky3D, charged to the account's plan. Agents connected through WASD Engine's MCP server get the same tool. It is off until the user turns on 3D Models in Settings › General.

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

The WASDEngine overlay [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) inserts the row `model-generation` into every Web and Desktop profile, with the WASDEngine API origin, the same expression as the account sign-in's `inferenceOrigin` in [`gateway.cordis.patch.yml`](../../bundle/base/wasdengine/gateway.cordis.patch.yml):

```yaml
- id: model-generation
  name: '@deepseek-ai/dsh-model-generation'
  config:
    apiOrigin: !!js >-
      ctx.get('launchEnvironment')?.getFrom('WASDENGINE_ORIGIN', ['process', 'user-env'])?.value || 'https://api.wasdengine.com'
```

3D models are off until the user turns them on: `enabled` starts false, and its switch is **3D Models** in Settings › General ([`ui-game-tools`](../ui-game-tools/README.md#ai-models)). The plugin follows the switch while it runs. On, every Session has the tool, and with the `gameMcp` service of [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.md) every connected agent; off, neither has it, a call that names it fails before any request, and a call that was already making a model finishes it. The profile patch holds `enabled` only after the user pressed the switch, so a release that makes the default in [`src/index.ts`](src/index.ts) true turns 3D models on for everyone else. Activation makes no request. The plugin needs the `tools` and `workingDirectory` services; each call reads the account token of the `deepseekAccount` service.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Whether agents have the tool; a change applies while the plugin runs |
| `apiOrigin` | `https://api.wasdengine.com` | Origin of the WASD Engine API; the account sign-in releases its token only to its `inferenceOrigin`, so the two must match |
| `waitMs` | `3600000` | Longest time one call waits for its model, with the time that the model waits for its turn; the call then has 5 more minutes to save it |
| `pollIntervalMs` | `5000` | Time between two looks at a model that is being made, and before a failed download is tried again |
| `busyPauseMs` | `20000` | Time before a waiting call tries to start its model again while the account has as many in the making as the API allows; each try sends the image |

### The tool

`model_generate` takes either `image`, for a new model, or `task_id`, for one that an earlier call started.

| Argument | Meaning |
|---|---|
| `image` | The object on a transparent background. A PNG or WebP file that is upright, at most 2048 pixels on its longer side, and at most 7 MiB is sent as it is; any other image with an alpha channel is turned upright, scaled down to fit, and sent as PNG, or as WebP when that is still too large |
| `path` | The `.glb` file to write; only a call with `wait: false` may leave it out |
| `faces` | Most triangles of the model, from 1,000 to 100,000; 30,000 without it |
| `height` | Height of the model in meters, from 0.01 to 1,000; without it the longest side is 1 m |
| `wait` | Whether the call waits until the model is finished and saves it, which it does by default |
| `task_id` | The model of an earlier call, as its result named it |
| `replace` | Overwrite an existing file at `path` |

A call that waits takes the path before it starts the model, with an empty file at a new path, so no two calls pay for one path, and gives it up when the model is not saved. With `wait: false`, a call starts the model, or looks how far it is, and returns at once with its `task_id`; it saves a model that is already finished when it names a path. A later call with the `task_id` waits for the model and saves it, without making or charging it again. The API keeps a task for a week.

The file holds one mesh with color, roughness, and metallic textures and no skeleton. The model stands on the ground at its origin, with its front toward +Z, glTF's front.

### Prices and the account

The WASD Engine API charges a finished model once to the AI usage of the account's plan, at the price WASD Engine sets for the model that made it, whether or not a call saves it. A model that could not be made or was cancelled costs nothing, and neither does another look at a model or another download of it. While none of WASD Engine's servers makes 3D models, or none could begin within about half an hour, the API refuses the start at once, at no cost, and says to make the model another way.

<a id="plugin-icon"></a>
### Plugin icon

The Plugins page's Game tools tab ([`ui-game-tools`](../ui-game-tools/README.md)) lists the package as Kandinsky3D while its row is off or failed to start, with the [`icon.svg`](icon.svg) that `package.json` names as `icon`: a cube drawn for WASD Engine. Kandinsky3D's license, the Apache License 2.0, lends no trademark, so the icon shows none of its makers'. WASD Engine is not affiliated with, made by, or endorsed by the makers of [Kandinsky3D](https://github.com/ai-forever/Kandinsky3D).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

A start is one JSON object posted to `POST /v1/3d/generate` on `apiOrigin`: `image` as `{ mime_type, data }` with the file in base64, `faces`, and `height` when the call names one, with the token that `deepseekAccount.resolveRequestCredential` releases for that URL in its `x-dsh-auth-token` header, and never following redirects. `GET /v1/3d/tasks/<id>` says how far a task is, and `DELETE /v1/3d/tasks/<id>` cancels it. Each answers with the task: its `task_id`, the id of its `model`, its `status` (`queued`, `running`, `success`, or `failed`), its `progress` in percent, and, once it has ended, its `error` or its `file`: a link that works for an hour without the token, which the client therefore does not send there, the size, and the SHA-256, which the client checks. An answer that names no such task, or a link that is neither `https` nor loopback, is refused. The client waits 300 s for the answer to a start and 30 s for any other.

While a call waits, up to five looks in a row may fail in passing, because the connection failed or the API answered 429 or 5xx, and a download is tried three times, each with a new link. A start that meets a 429 is tried again after `busyPauseMs` in a call that waits, and passed on at once in one that does not; any other refusal of a start is passed on, in the API's own words. A failure that leaves the task as it is, such as the end of `waitMs`, a download that takes more than 5 minutes, or a file that cannot be written, ends with the `model_generate` call that saves the model later. A cancelled call cancels the task that it started, for which it waits up to 5 s when the start's answer is still on its way, and leaves a task that it only took up as it is.

A failed call ends with a `ModelGenerationError` whose code says what failed: `MODEL3D_REFUSED` before anything was sent, `MODEL3D_ACCOUNT`, `MODEL3D_USAGE_LIMIT`, `MODEL3D_BUSY`, `MODEL3D_UNAVAILABLE`, `MODEL3D_REQUEST`, `MODEL3D_FAILED`, `MODEL3D_UNFINISHED`, or `MODEL3D_NOT_SAVED`. No message names a file's link, which holds its own access. The result's presentation metadata names the id of the model that made a saved file, which a game's credits read.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config, the account token, and the tool for Sessions and for connected agents while it is on |
| [`src/api.ts`](src/api.ts) | The API client: starting, looking at, and cancelling a task, downloading its file, and the wording of each failure |
| [`src/call.ts`](src/call.ts) | The parameters and the step that turns a call's arguments into what it asks for, or refuses the call before anything is sent |
| [`src/image.ts`](src/image.ts) | Fitting the image to what the API takes |
| [`src/run.ts`](src/run.ts) | Starting, waiting, saving, and cancelling |
| [`src/glb.ts`](src/glb.ts) | The triangles and the size of a finished model, from its file |
| [`src/result.ts`](src/result.ts) | The value's schema and the result text |
| [`src/errors.ts`](src/errors.ts) | The tool's error class and the codes of its failures |
| [`src/tools.ts`](src/tools.ts) | The tool definition and its description |
| [`src/mcp.ts`](src/mcp.ts) | The tool for connected agents and the provider's guide |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the tools that this one works with and how the game tools connect.

- [image-generation](../image-generation/README.md) — the images that the models are made of.
- [blender](../blender/README.md) — models built from shapes, and skeletons and changes for the models made here.
- [game-mcp](../game-mcp/README.md) — the MCP server for agents on this computer.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md) — the game tools, their rows, and the MCP server.

-----

<a id="model-experience"></a>
## Model Experience

### Tool declarations

#### What the model sees

While 3D models are on, the Session's agent sees `model_generate` with `image`, `path`, `faces`, `height`, `wait`, `task_id`, and `replace`, none of them required. The description says what the tool is for and what is better made with the Blender tools, `game_create_human`, or `game_create_character`, that a model takes about ten minutes and far more AI usage than an image, so only the few that matter most are worth it, how to make an image that turns into a good model, how to do other work meanwhile, and what the file holds: one mesh with textures, standing on the ground at its origin and facing +Z, without a skeleton. A connected agent sees the same tool, with its files named by absolute path, the provider's line in the server instructions, and, when it searches the plugin, its guide, which gives the steps from the image to the look at the finished model and says to build the model in Blender when the service is not available. No text the model sees names Kandinsky3D before a result does, since the API chooses the model, or says what a model costs; only the failure once the account's AI usage is used up asks it to tell the user how to get more.

#### Token effect

The Session's declaration comes to about 2,800 characters of JSON: a 1,408-character description and about 1,300 characters of parameters. The provider's line adds about 60 characters to the MCP server's instructions, and its guide, about 1,200, comes in the result of `search_game_tools` with `plugin` `model`.

#### KV Cache effect

The declaration is static, so it stays in the cached tool prefix. Turning 3D models on or off changes the tools of running Sessions too, so the next request of each misses the cache once.

### Tool results

#### What the model sees

A saved model's result is one line of text: the file and its size, whether it replaced a file, the model that made it, its triangles, its width, height, and depth in meters, how it stands, and to look at it with `asset_view` before using it. A call that does not wait gets the model's `task_id`, how far the model is, and the call that saves it. A failure says what to change or whom to ask: an argument out of range, a path that exists, an image that is missing or has no transparent background, an object that the API finds too small, a service that is not available, a used-up plan, or a signed-out app; one that leaves the model in the making names the call that saves it later.

#### Token effect

Each result takes about 200 to 350 characters.

#### KV Cache effect

Append-only in the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the tool offers; they are current package constraints.

- **An image, not a text** — Kandinsky3D makes a model of an image alone, so the agent makes or finds the image first, on a transparent background; the tool does not cut an object out of its surroundings.
- **One view** — the model sees the object from one side and makes up the others; the API takes one image a model.
- **One mesh without parts or a skeleton** — a door that opens or a creature that walks needs its parts or bones made in Blender; `game_create_character` of the [game add-ons](../game-addons/README.md) makes characters that stand upright with their bones.
- **No level of detail** — the file holds one mesh of at most `faces` triangles; a game that shows it far away makes the smaller versions itself.
- **No picture in the result** — the agent looks at the model with `asset_view`.
- **Generic conversation rows** — the Web UI shows the tool call in the generic tool row.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The API takes one image, `faces`, and `height`, takes no model from the request, and names the one that made the file in its answer. It checks the image itself, charges a model once it is finished, and keeps the file for a week, so a call that lost its model gets it back by the task. Kandinsky3D's own output faces +X; the API's files face +Z, stand on the ground at the origin, and have their height already. The tool reads the triangles and the size that it reports from the file's accessors, not from the request.

</details>
