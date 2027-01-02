---
description: "ElevenLabs for the agent: the elevenlabs_voices, elevenlabs_speech, elevenlabs_sound_effect, elevenlabs_music, elevenlabs_clone_voice, and elevenlabs_delete_voice tools of every Session and of WASD Engine's MCP server, which find or clone voices for characters and save speech, sound effects, and music into the game project, made by the WASD Engine API and charged to the signed-in account's plan."
kind: "package-reference"
---

# @deepseek-ai/dsh-elevenlabs

English | [中文](README.zh.md)

## Summary

The ElevenLabs plugin lets the agent voice a game's characters and make its sound effects and music with [ElevenLabs](https://elevenlabs.io). It finds voices in the Voice Library or clones one from recordings, speaks lines with Eleven v4 Turbo, makes a game's sound effects with [Stable Audio 3 Medium](https://stability.ai) or SFX v3 in one call, cut and set to one loudness, and composes music with [ACE Music](https://acemusic.ai) v1 Flash, Stable Audio, or Music v2.5, saving each in the project. The WASD Engine API makes the audio and charges the account's plan. Agents connected through WASD Engine's MCP server get the same tools.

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

The WASDEngine overlay [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) inserts the row `elevenlabs` into every Web and Desktop profile, with the WASDEngine API origin, the same expression as the account sign-in's `inferenceOrigin` in [`gateway.cordis.patch.yml`](../../bundle/base/wasdengine/gateway.cordis.patch.yml):

```yaml
- id: elevenlabs
  name: '@deepseek-ai/dsh-elevenlabs'
  config:
    apiOrigin: !!js >-
      ctx.get('launchEnvironment')?.getFrom('WASDENGINE_ORIGIN', ['process', 'user-env'])?.value || 'https://api.wasdengine.com'
```

Settings › General has a switch for each kind of audio, **Voice**, **Sound Effects**, and **Music** ([`ui-game-tools`](../ui-game-tools/README.md#ai-models)), which set `voice`, `soundEffects`, and `music`. The plugin follows them while it runs: while a kind is off, neither Sessions nor connected agents have its tools, a call that names one fails before any request, and a call that was already making audio finishes it. With all three off, the plugin offers nothing. Activation makes no request. The plugin needs the `tools` and `workingDirectory` services; each call reads the account token of the `deepseekAccount` service, and with the `gameMcp` service of [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.md) it offers its tools to connected agents.

| Field | Default | Meaning |
|---|---|---|
| `voice` | `true` | Whether agents have `elevenlabs_voices`, `elevenlabs_speech`, `elevenlabs_clone_voice`, and `elevenlabs_delete_voice`; a change applies while the plugin runs |
| `soundEffects` | `true` | Whether agents have `elevenlabs_sound_effect`; a change applies while the plugin runs |
| `music` | `true` | Whether agents have `elevenlabs_music`; a change applies while the plugin runs |
| `apiOrigin` | `https://api.wasdengine.com` | Origin of the WASD Engine API; the account sign-in releases its token only to its `inferenceOrigin`, so the two must match |
| `searchTimeoutMs` | `30000` | Time limit of one `elevenlabs_voices` call |
| `generationTimeoutMs` | `210000` | Time limit of the audio of one `elevenlabs_speech` call, which has 30 seconds more to save it, of one `elevenlabs_clone_voice` call, and of each sound of an `elevenlabs_sound_effect` call |
| `musicTimeoutMs` | `660000` | Time limit of the music of one `elevenlabs_music` call, which has 30 seconds more to save it |
| `batchTimeoutMs` | `600000` | Time limit of one `elevenlabs_sound_effect` call; no sound starts later than this less `generationTimeoutMs` and 30 seconds, so it must be longer than both together |
| `maxItems` | `64` | Most sounds one `elevenlabs_sound_effect` call makes |
| `maxConcurrent` | `4` | Most sounds made at once, shared by every call of the plugin |
| `busyRetries` | `5` | Most times one sound is tried again after busy answers |
| `busyWaitMs` | `120000` | Most time one `elevenlabs_sound_effect` call waits on busy answers |
| `defaultLoudness` | `-20` | Loudness in LUFS, from -40 to -10, that each `.wav` sound effect is set to when the call names none |

### The tools

| Tool | What it does |
|---|---|
| `elevenlabs_voices` | Lists voices for `query`, a description such as "old British wizard", in ElevenLabs' Voice Library, with `source` `default` its default voices, or with `source` `mine` the voices the account cloned, with each voice's id, name, gender, age, accent, language, use case, and description. `gender`, `age`, `accent`, `language`, and `use_case` filter the list; `page` and `limit` (1 to 30, default 10) page it. Free |
| `elevenlabs_speech` | Speaks `text` (at most 5,000 characters) in the voice `voice_id` with Eleven v4 Turbo and saves it at `path`. Audio tags in square brackets, such as `[whispers]`, direct the delivery; `language`, `speed` (0.7 to 1.2), `stability`, `similarity`, `style` (0 to 1), `seed`, `previous_text`, and `next_text` shape it |
| `elevenlabs_sound_effect` | Makes every sound effect of a set with Stable Audio 3 Medium or SFX v3 in one call, each item of `items` with its `path`, `prompt`, and length, `duration_seconds` (0.5 to 30), or one sound from `prompt` and `path`, with the same length; `folder` is where relative paths start from, `style` goes before every prompt, `loop` makes a sound repeat without a seam, and `prompt_influence` (0 to 1) sets how closely a sound that ElevenLabs makes follows the prompt. Each `.wav` is cut, set to `loudness` (-40 to -10 LUFS), and measured, and the result is one table with one picture of the waveforms. The tool's description asks for a full phrase per sound (source, material, what happens, character), since a bare name comes out thin |
| `elevenlabs_music` | Composes music from `prompt` with ACE Music v1 Flash, Stable Audio 3 Medium, or Music v2.5 and saves it at `path`; `duration_seconds` (3 to 300) fixes its length and `instrumental` leaves out vocals |
| `elevenlabs_clone_voice` | Clones a voice named `name` from the `samples`, 1 to 5 `.wav` or `.mp3` recordings of one speaker, after the user confirms consent; `description` and `remove_background_noise` are optional. The new voice speaks only for the account |
| `elevenlabs_delete_voice` | Deletes the account's clone `voice_id`, which frees its place |

`path` is relative to the Session's working directory or absolute, or starts with `~/`, the user's home folder, or with `res://` when the working directory holds `project.godot`, and its extension picks the file type: `.mp3` or `.wav` for speech and sound effects, `.mp3` for music. A call checks the path and every argument before the paid request: a path that names a folder or an existing file, unless `replace` is true, costs nothing. The file is written through a temporary file beside it and appears complete or not at all. A result names the file, its size, the audio's length, and, for a looping sound effect and for music, how Godot loops it: a `.wav` loop that the tool finished repeats with Godot's default import settings, and any other loop names the import option to set.

### Music and ACE Music's credit

The WASD Engine API chooses the model that composes each piece, whatever the version of this plugin. WASD Engine can pick one for songs and one for instrumental music, each with a second one that composes only while the first is unavailable. Where it picked none, ACE Music v1 Flash composes on WASD Engine's own servers, with vocals or without, and ElevenLabs Music v2.5 does while those servers are off, fail, or could not finish the piece in time. A song that ACE Music composes lasts at least 10 seconds. For ACE Music, the API writes the lyrics that a description asks for without giving them. A call without `duration_seconds` gets the length that its description gives, or one that suits the piece. The result names the model that composed the piece, or gives the id of one that this version does not know, and keeps the id as its metadata; a piece of ACE Music's adds the line `Credit: ACE Music, https://acemusic.ai`. A call that ends in an error after it saved its piece, such as one stopped while the piece was saved, keeps the piece's text, with that line, after the error. Each piece saved in a Godot or Unreal Engine project goes, before the call ends, into the project's music record, `.wasdengine/music.json` in the folder of the nearest `project.godot` or `.uproject` file above the piece: a JSON object whose `format` is 1 and whose `pieces` list each piece's `path` in the project, `/`-separated, with the id of the `model` that composed it, earliest first. A piece saved again at the same path replaces its entry, the record keeps the latest 1,000 pieces, a piece outside every project is not recorded, and a record that cannot be read or written stays as it was while the plugin logs a warning. Changes to one record run one at a time for the Session's agent and connected agents alike. ACE Music's license asks an app to show its name, linked to https://acemusic.ai, where users create or play the music that it made, so the Audio tab's browser plugin [`@deepseek-ai/dsh-client-ui-game-audio`](../ui-game-audio/README.md) shows the link "ACE Music" in three places: beside the summary of the collapsed row in which the Web shows such a call, a row like the generic tool row; below the answer of a finished Turn that made such a piece, as "Music by ACE Music", which stays when the Chat folds the Turn's tool rows; and below the Audio tab's list while it lists a piece that the record credits to ACE Music, or music that the record does not name, as "Music may be composed with ACE Music". A plain click opens it where the Chat opens links. [`@deepseek-ai/dsh-wasd-plugins`](../wasd-plugins/README.md) reads the record for a released game's credits and for the credit below a video in its video preview, and [`@deepseek-ai/dsh-godot`](../godot/README.md) reads it for the credit below the game in the Game tab. ACE Music's terms forbid imitating the voice, name, or likeness of a real singer or artist without their consent, so the tool's description asks the agent to describe the sound and name no artists or songs.

### Sound effect sets

`elevenlabs_sound_effect` makes every sound of a set in one call. Unless WASD Engine picked ElevenLabs SFX v3 or [Pika SFX](https://pika.art) for sound effects, its own servers make the sounds with Stable Audio 3 Medium, each of which waits its turn there, and SFX v3 makes them only while those servers are off, fail, or could not finish a sound in time; the result names the models, and Stable Audio 3 Medium is Powered by Stability AI. Those servers send each sound, `.wav` or `.mp3`, at about -20 LUFS, with a limiter on its peaks where a few of them would hold it lower, and the tool then sets a `.wav` to its own loudness by gain alone. An empty text or list counts as an argument that the call does not pass, and a call that names both a set and a single sound is refused. The tool also takes [other names](../game-mcp/README.md#relative-paths-of-a-call) that agents give its arguments, such as `sounds` for `items`, `description` for `prompt`, `output_path` for `path`, and `duration` for `duration_seconds`, and so do `elevenlabs_speech`, with `voice` for `voice_id` and `line` for `text`, and `elevenlabs_music`. Each item of `items`, at most `maxItems`, names its `path`, relative to `folder` when the call gives one, its `prompt`, and its `duration_seconds`, and may set its own `loop`, `prompt_influence`, `loudness`, and `replace`, which take the place of the call's. The tool asks for every length, since Stable Audio 3 Medium fills the length it gets: a short sound with a long length comes out several times over. A sound without one gets the length that the WASD Engine API picks from its description. A length, loudness, or `prompt_influence` outside its range becomes the nearest value in it, and the result names each value used and for how many sounds. Before the first request the call checks every item and holds every file, so a wrong path or argument costs nothing and no two calls write one file; a call refused there fails with a `ToolArgsError` (`INVALID_ARGS`) that lists every problem found. The sounds are made `maxConcurrent` at a time, a number that every call of the plugin shares, by the set runner of the [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.md) kit: a busy answer is tried again up to `busyRetries` times within `busyWaitMs`, a request that was never sent (a refused connection, a host name that does not resolve, or no connection in time) is tried once more, a sound whose request may have reached the API without audio coming back is not, since that could pay for it twice, a used-up plan stops the set and keeps the sounds already being made, and no sound starts once the call's time limit leaves too little time to make it.

Each `.wav` take is finished as it arrives: unless it loops or `trim` is false, its silence is cut to 2 ms before and 20 ms after the sound, with a 2 ms fade in and a 10 ms fade out; it is set by gain alone to the loudness asked for, `defaultLoudness` unless the call or item names one, held so that its peaks stay at or under -1 dBFS; and it is saved as 16-bit PCM at the take's rate and channels, a loop with a sampler (`smpl`) chunk that marks the whole sound as a forward loop, which Godot's WAV import follows at its default `edit/loop_mode` of 0 (Detect From WAV). The loudness is measured on the finished sound as a table of `audio_review` measures a file: integrated after ITU-R BS.1770, or for a sound shorter than 0.4 s, over the 400 ms that hold it. An `.mp3` take, a silent take, and a WAV file the decoder does not read are saved as they came. The result is one table, a row per saved sound with its length, loudness, peak, and hits and the gain and cut, or for a loop whether its seam clicks, then what was made but not saved, such as a sound whose download broke off after the API answered with it, and what was not made and why, with the sounds that may have been charged under their own heading; for a model that accepts images, which the tool asks before the first request, one picture of the waveforms follows, numbered as the rows, unless it cannot be drawn or kept, when the table stands alone. A single sound, from `prompt`, `path`, and `duration_seconds`, gets one sentence of the same figures.

Agents connected through WASD Engine's MCP server reach the tools under the provider `elevenlabs`, without a Session: `elevenlabs_voices` is marked read-only, `path`, `folder`, an item's path without `folder`, and `samples` are absolute paths, or [start from the agent's game project](../game-mcp/README.md#relative-paths-of-a-call), and `elevenlabs_clone_voice` requires `consent: true`. Their audio is charged to the account WASD Engine is signed in to, and the server refuses every call while it is signed out. The provider's guide, the music tool's description, and its results credit ACE Music with its address, https://acemusic.ai. The provider spends the account's AI usage (`spendsUsage`), so once that usage is used up, a call that makes audio fails with a text that says why and how the user gets more, while finding, cloning, and deleting voices, which costs nothing, goes on ([Accounts whose usage is used up](../game-mcp/README.md#accounts-whose-usage-is-used-up)).

### Prices and the account

The WASD Engine API charges each generation to the AI usage of the account's plan at the price WASD Engine sets for the model that made it: speech by the characters of its text, sound effects and music by the length of the audio returned. Voice searches, refused generations, and requests that were never sent cost nothing; a generation whose download breaks off after the API answered with it is charged, and a set names it among the sounds made but not saved. A generation may have been charged when its connection failed after the request was sent, a server on the way answered a 502 or 504 in the API's place, its answer held no audio, or no answer came within its time limit. Its error says so, as does a set's list of sounds not made. The requests go through the process's HTTP dispatcher, which follows the proxy settings, and wait for the answer and for each part of the audio up to the longest of `searchTimeoutMs`, `generationTimeoutMs`, and `musicTimeoutMs` and 60 s more, so that the tools' time limits, and not undici's own limits of 300 s, end a request. Once the plan's AI usage is used up, a call fails with the API's "Usage limit reached" message, which says how the user gets more, a usage reset that the account holds first, and which the agent is asked to pass on. While WASD Engine is signed out, every call asks the agent to have the user sign in; a token the API refuses (HTTP 401) is reported to the account service, which signs the account out when it is still the stored one.

### Failure codes

A failed call names a code that usage reports count. A call refused before its request for an argument or a path, such as a file that exists without `replace`, a sample that cannot be read, or a file that another call is making, fails with `ElevenLabsError` and `ELEVENLABS_ARGUMENT`; an argument that breaks a tool's schema, and a sound effect set refused while it checks its items, fail with the harness's `ToolArgsError` (`INVALID_ARGS`). A failed request fails with `AudioRequestError` and a code for what the WASD Engine API answered: `ELEVENLABS_ACCOUNT` while WASD Engine is signed out and for HTTP 401 and 403, `ELEVENLABS_USAGE_LIMIT` for 402, `ELEVENLABS_BUSY` for 429, `ELEVENLABS_DECLINED` for 422, `ELEVENLABS_UNAVAILABLE` for a server error (5xx), also a 502 or 504 from a server on the way, `ELEVENLABS_GENERATION_TIMEOUT` when no answer came within the generation's time limit, and `ELEVENLABS_REQUEST` for any other failed request, such as a connection that failed. A single sound effect that stayed busy fails with `ElevenLabsError` and `ELEVENLABS_BUSY`, and a set that saved no sound with `ElevenLabsError` and the code that the failures of all of its sounds share, or without a code when they differ or one has none. A clone whose consent the user did not confirm, and a single sound that was made but not saved, fail without a code.

### Voice clones

`elevenlabs_clone_voice` clones a voice with ElevenLabs Instant Voice Cloning for the signed-in account alone: the WASD Engine API refuses the clone to every other account as an unknown voice, and `elevenlabs_voices` lists it only with `source` `mine`. Cloning needs a Pro or Max plan; it costs nothing, each account keeps up to three clones, and `elevenlabs_delete_voice` frees one. The recordings must be one speaker, 10 seconds to 5 minutes in all, best 1 to 2 minutes of clear speech, each at most 10 MB; they go to the API and on to ElevenLabs, and the plugin keeps no copy.

ElevenLabs makes its account holder confirm, for every clone, the right and consent to clone the voice. Before anything is sent, the user confirms this statement, version `2026-11-11` ([`src/consent.ts`](src/consent.ts)): "These recordings are of my own voice, or of a person who gave me express permission to clone their voice for this purpose, and I will not use the cloned voice to impersonate, deceive, or harm anyone." In a Session, the tool asks through WASD Engine's approval prompt (`ctx.approval`), in the user's language, and a clone that is not approved sends nothing; the Session's audit log records the question and the answer. An agent connected through the MCP server must show its user the statement and pass `consent: true`, because WASD Engine's prompt does not reach it. The API records with each clone the statement's version, where it was confirmed (`app` or `mcp`), and the token that asked.

<a id="plugin-icon"></a>
### Plugin icon

The Plugins page's Game tools tab ([`ui-game-tools`](../ui-game-tools/README.md)) lists the package while its row is off or failed to start, with the [`icon.svg`](icon.svg) that `package.json` names as `icon`. The file embeds ElevenLabs' app icon unaltered in a 36 × 36 canvas: the 11 symbol on a white rounded square, as `https://elevenlabs.io/icon.svg` serves it. ElevenLabs' [brand page](https://elevenlabs.io/brand) offers the symbol for app ecosystems in a square or circular holding shape, in black and white only. ElevenLabs and the ElevenLabs logo are trademarks of ElevenLabs; this repository's license does not cover the logo, which identifies the ElevenLabs integration only. WASD Engine is not affiliated with, made by, or endorsed by ElevenLabs.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each call, and each sound of a sound effect set, posts one JSON object to the API: `POST /v1/audio/voices`, `/v1/audio/speech`, `/v1/audio/sound-effects`, or `/v1/audio/music` on `apiOrigin`; a clone posts multipart form data to `POST /v1/audio/voices/clone`, and a deletion calls `DELETE /v1/audio/voices/<voice id>`; each goes the token that `deepseekAccount.resolveRequestCredential` releases for that URL in its `x-dsh-auth-token` header, and never follows redirects. A generation's answer is the audio file with its length in milliseconds in `x-audio-duration-ms` and the id of the model that made it in `x-audio-model`, which the client takes as the route's ElevenLabs model (`eleven_v4_turbo`, `eleven_text_to_sound_v3`, or `music_v2_5`) when the header is missing or holds no model id; the client reads at most 64 MiB of audio and 4 MiB of JSON. An error answer that the API makes itself is JSON with `type` `error` and an `error` object of `type` and `message`, with an `x-request-id` header, and the client words its message for the agent by status; one whose body cannot be read is worded by its status alone. A 502 or 504 without that JSON, or one whose body broke off without that header, came from a server on the way, such as a proxy, which may have passed the request on: the client does not try it again.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config, the account token, the limiter that every call shares, the Session's picture attachments, and the tools for Sessions and for connected agents that are on |
| [`src/api.ts`](src/api.ts) | The API client: voice search, generations, and error wording |
| [`src/errors.ts`](src/errors.ts) | The failure codes and `ElevenLabsError` |
| [`src/switches.ts`](src/switches.ts) | The switches of the three kinds of audio |
| [`src/tools.ts`](src/tools.ts) | The tool definitions of the kinds that are on, argument checks, file writing, and result text |
| [`src/music-record.ts`](src/music-record.ts) | The music record of a Godot or Unreal Engine project and the order of its changes |
| [`src/sound-effect.ts`](src/sound-effect.ts) | `elevenlabs_sound_effect`: the run of a set's sounds and the result with its picture |
| [`src/sound-set.ts`](src/sound-set.ts) | A set's sounds and their checks, the holds on their files, the finishing of a take, and the result's fields |
| [`src/sound-text.ts`](src/sound-text.ts) | The text of a set's table and of a single sound |
| [`src/consent.ts`](src/consent.ts) | The consent statement, its version, and the approval prompt in eight languages |
| [`src/mcp.ts`](src/mcp.ts) | The tools for connected agents and their `consent` parameter |
| [`src/guide.ts`](src/guide.ts) | The provider's line and guide, which speak only of the tools that are on |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the MCP server that offers the tools to other agents and how the game tools connect.

- [game-mcp](../game-mcp/README.md) — the MCP server for agents on this computer.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md) — the game tools, their rows, and the MCP server.
- [ElevenLabs models](https://elevenlabs.io/docs/overview/models) — Eleven v4 Turbo, SFX v3, and Music v2.5.
- [ACE Music](https://acemusic.ai) — ACE Music v1 Flash, which composes music on WASD Engine's own servers.
- [Stable Audio 3](https://github.com/Stability-AI/stable-audio-3) — Stable Audio 3 Medium, which makes sound effects and instrumental music on WASD Engine's own servers.

-----

<a id="model-experience"></a>
## Model Experience

### Tool declarations

#### What the model sees

With every kind of audio on, the Session's agent sees `elevenlabs_voices`, with the optional `query`, `source`, `gender`, `age`, `accent`, `language`, `use_case`, `page`, and `limit`; `elevenlabs_speech`, with `text`, `voice_id`, `path`, and the optional `language`, `speed`, `stability`, `similarity`, `style`, `seed`, `previous_text`, `next_text`, and `replace`; `elevenlabs_sound_effect`, with the optional `items`, `folder`, `style`, `prompt`, `path`, `duration_seconds`, `loop`, `prompt_influence`, `loudness`, `trim`, and `replace`, of which a call passes `items`, each with its `path`, `prompt`, and `duration_seconds`, or `prompt` and `path`, with `duration_seconds`; `elevenlabs_music`, with `prompt`, `path`, and the optional `duration_seconds`, `instrumental`, and `replace`; `elevenlabs_clone_voice`, with `name`, `samples`, and the optional `description` and `remove_background_noise`; and `elevenlabs_delete_voice`, with `voice_id`. The descriptions name the models, with ACE Music's credit and address beside ACE Music v1 Flash, give example descriptions, ask the agent to name no artists or songs in music, mention audio tags, ask for every sound effect of a set in one call, each about as long as the sound lasts, and say that a clone needs the speaker's permission, which the user confirms in WASD Engine, and a Pro or Max plan. A connected agent sees the same tools, with `path`, `folder`, and `samples` described as absolute paths and each item's `path` as relative to `folder` or else absolute, a required `consent` on the clone tool, the provider's line in the server instructions, and, when it searches the plugin, its guide, which asks it to make all of a game's sound effects in one call and judge them from its table and picture instead of calling `audio_review` for each file, to make a sound again only when it is the wrong sound, to give each sound the loudness it plays at beside the others so that the game's code plays every `.wav` at full volume, to name in its reply the files that loop and the loudness of each piece of music when another agent writes the code, and to measure the music in one `audio_review` call with `paths`, and quotes the consent statement. No text the model sees says what a generation costs, so the agent makes what the game needs; only the failure once the account's AI usage is used up asks it to tell the user how to get more.

#### Token effect

The six declarations come to about 9,800 characters of JSON; the provider's line adds about 110 characters to the MCP server's instructions, and its guide, about 2,200, comes in the result of `search_game_tools` with `plugin` `elevenlabs`.

#### KV Cache effect

The declarations are static, so they stay in the cached tool prefix. Turning a kind of audio on or off changes the tools of running Sessions too, so the next request of each misses the cache once.

### Tool results

#### What the model sees

A voice search names the search and its filters, then one line per voice with its id, name, labels, and description cut to 160 characters, whether a next page exists, and that the id goes to `elevenlabs_speech`. A generation names the file, its size, whether it replaced a file, the audio's length, the model, and for speech the voice and character count, and music that ACE Music v1 Flash composed ends with the line `Credit: ACE Music, https://acemusic.ai`, which also follows the error of a call that ends in one after it saved its piece, after that piece's text; a looping sound effect and music add how Godot loops them: with its default import settings for a finished `.wav` loop, or with the import option they name. A sound effect set names how many sounds were made and how they were finished, and the settings that were brought into their range, then has one row per saved sound with its length, loudness, peak, and hits and the gain and cut, then what was not made and why, followed by the picture of the waveforms when the model accepts images; a single sound effect is one sentence of the same figures. A failure says what to change: an argument out of range, a path that exists, a voice the API refused, a used-up plan, whose message from the WASD Engine API names the account page where the user uses a usage reset, buys more AI usage, or upgrades and which the agent is asked to pass on to the user, or a signed-out app. A clone names the voice, its id, the recordings, and how many of its clones the account keeps; a deletion names the voice and the clones left.

#### Token effect

A voice search is about 250 characters per voice, for 10 voices by default and at most 30. A generation is one or two sentences. A sound effect set is about 60 characters per sound and 300 more, plus for a model that accepts images one PNG picture of 192 to 1,480 pixels by 72 to 520 pixels.

#### KV Cache effect

Append-only in the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the tools offer; they are current package constraints.

- **No listening** — the agent cannot hear the audio; it judges a sound effect by its figures and the picture of its waveform, other audio by its length, and the user listens to the file.
- **No player in the conversation** — the Web UI shows the tool calls in the generic tool row, and `elevenlabs_music` in a row like it that credits ACE Music, all without a player; the user plays the files in the Audio tab of [`@deepseek-ai/dsh-client-ui-game-audio`](../ui-game-audio/README.md).
- **No voice design** — the tools use existing voices and clones from recordings; they do not design a voice from a description.
- **One line or piece per call** — a dialogue of several speakers is one call per line, and music is one piece per call without a composition plan or sections; only sound effects come in sets.
- **Loudness by gain alone** — nothing compresses or limits a sound effect, so one whose peaks are high for its loudness stays under the target, and its row says so.
- **MP3 sound effects are not finished** — an `.mp3` sound effect is saved as it comes, without the cut, the loudness, or the figures.
- **Music is MP3** — the API offers music only as MP3, which loops in Godot with the gap of MP3 encoder padding.
- **Library voices can be withdrawn** — when a voice's owner removes it from the Voice Library, it keeps working for the notice period the owner set, 30 days to 2 years, then stops; files already made keep playing, and new lines need another voice.
- **Consent is the user's word** — the tools cannot tell whose voice a recording holds; they record the user's confirmation, and the speaker's permission is the user's responsibility.
- **Clones share the service's voice slots** — every clone takes a custom voice slot in the service's one ElevenLabs workspace, so while the service keeps as many clones as its limit allows, new clones fail until some are deleted.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The API's audio routes pin the models and output formats, refuse voices whose owners set a custom price, and measure the audio they bill. Speech and sound effects come back as 44.1 kHz 128 kbps MP3 or 48 kHz 16-bit WAV, 44.1 kHz from Stable Audio 3 Medium, and music as MP3, ElevenLabs' at 48 kHz 192 kbps. The request fields are the tools' arguments under the same names, plus `format`, `mp3` or `wav`, from the file's extension; the voice search sends `limit` as `page_size`. A clone sends `name`, `description`, `remove_background_noise`, `consent` (`true`), `consent_statement` (the version), `consent_channel` (`app` or `mcp`), and each recording as `files`; the API refuses a statement version it does not know.

</details>
