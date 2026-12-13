---
description: "Version history and account backup of game projects: versions saved around every agent turn and between turns, restore and undo in the History tab, and backup and sync through the signed-in WASD Engine account, so a game continues on another computer."
kind: "package-reference"
---

# @deepseek-ai/dsh-project-history

English | [中文](README.zh.md)

## Summary

Undo what an agent did to a game, and continue the game on another computer. The plugin saves a version of a game project's files when each agent turn starts and ends, and every few minutes between turns, in a Git store of its own outside the project. The History tab restores a version or some of its files and undoes one turn. With the signed-in account's backups on, versions upload to the account, and a newer version saved on another computer replaces the files here. Conversations stay on the computer that held them.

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

WASD Engine's game tools mount the plugin in the Desktop app and `dsh web`; the History tab, the History button, and the backup question then appear for game projects.

### Mount the plugin

The row in [game-tools.cordis.patch.yml](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) keeps the version stores in the harness home:

```yaml
- id: project-history
  name: '@deepseek-ai/dsh-project-history'
  config:
    dataRoot: !!js dshHomePath('project-history')
```

The service needs `typert`. It reads the optional `agents`, `workingDirectory`, `workspaceRegistry`, and `deepseekAccount` services when it uses them: without an account service, backups stay off, and without a Workspace registry, a download has no Workspace to open in. The browser half, `@deepseek-ai/dsh-project-history/client`, is a client module (`dsh.client`) that the Web app loads with the plugin.

### Configure the plugin

| Field | Default | Meaning |
|---|---|---|
| `dataRoot` | required | Absolute folder of the version stores, this computer's id, and temporary pack files |
| `excludes` | Godot's `.godot/`, `.import/`, and `android/`, `.wasdengine/` but its `project.json` and `game.json`, system files, `node_modules/`, Python caches, `.venv/`, `*.tmp` | Git exclude patterns of what stays out of versions, besides each project's own `.gitignore` files |
| `maxFileBytes` | `104,857,600` (100 MiB) | Bytes a file not yet in a version may hold; a larger file stays out until it shrinks |
| `maxProjectFiles` | `50,000` | Files a project may hold when its first version is saved; a larger project keeps no versions |
| `maxProjectBytes` | `4,294,967,296` (4 GiB) | Bytes a project may hold when its first version is saved |
| `snapshotIntervalMs` | `300,000` | Time between the versions that save changes made between turns |
| `activeMs` | `1,800,000` | Time after a project's last turn, version, or view in the app during which it counts as in use |
| `holdMs` | `300,000` | Time after a project's last turn or view during which this computer keeps holding it |
| `turnSyncWaitMs` | `15,000` | Time a turn's first tool waits for a newer version from another computer to replace the files |
| `keepAllDays` | `14` | Days during which every version is kept |
| `keepHourlyDays` | `60` | Days during which the newest version of each hour is kept; older versions keep the newest of each day |
| `gitPath` | unset | Absolute path of the Git the stores use, instead of the shipped Git or the computer's own |
| `gitTimeoutMs` | `300,000` | Time one Git command may run |
| `gitOutputMaxBytes` | `268,435,456` (256 MiB) | Bytes of output one Git command may return |
| `syncStartDelayMs` | `10,000` | Time after the plugin starts before the first sync of every project |
| `syncIntervalMs` | `120,000` | Time between syncs of every project |
| `syncAfterTurnMs` | `2,000` | Time after a new version before its project syncs |
| `requestTimeoutMs` | `30,000` | Time one request to the WASD Engine site may take |
| `downloadVersions` | `500` | Most of the account's newest versions that a download brings into History |
| `noteMaxFiles` | `30` | Most files one note to an agent names; the rest are counted |
| `handoffPrompts` | `10` | Most prompts that the first conversation in a downloaded project is told about |
| `pageSize` | `50` | Most versions one History page holds |

Times are milliseconds, and every number is a whole number. `snapshotIntervalMs`, `activeMs`, `holdMs`, `gitTimeoutMs`, `syncIntervalMs`, and `requestTimeoutMs` take at least `1,000`, `gitOutputMaxBytes` at least 1 MiB, and the other count and size fields at least 1.

### Which folders keep versions

A folder keeps versions when it is a Godot project (`project.godot`), holds the identity file `.wasdengine/project.json`, or is a new, empty project folder as the Create game project dialog leaves it, unless it is a [read-only copy](#read-only-copies) of a game. The home folder, a drive's root, the home folder's direct folders such as Documents, and folders inside a project's `.agents/worktrees` never count. Only top-level Sessions save versions: a subagent works inside its parent's turn. The Session's folder is its working folder, or else its Workspace's folder.

When the plugin first opens a game project, it writes the identity file: the project's id and a fingerprint of the account signed in then. The file is one of the project's files, so the id travels with versions, the user's own Git repository, and copies of the folder. A copy of a folder whose original is still here gets an id of its own; a folder whose original is gone takes over its store. A project that holds more than `maxProjectFiles` files or `maxProjectBytes` bytes when its first version would be saved keeps no versions, and the History tab says it is too large.

### Versions

The version store of a project is a Git folder at `<dataRoot>/stores/<project id>/`, never in the project, with its own index and configuration, so the user's own Git repository, hooks, filters, and line-ending settings never change a version, and versions never change the user's repository. A version holds every file of the project but those that `excludes` and the project's `.gitignore` files leave out:

| Kind | Saved |
|---|---|
| `turn-start` | When a top-level agent turn starts; the turn's first tool runs only once this version is saved |
| `turn` | When the turn ends, labeled with the first line of the prompt that started it |
| `timer` | Every `snapshotIntervalMs` while the project is in use and no turn runs, and before a restore, undo, or sync changes the files |
| `restore`, `undo`, `sync` | After a restore, an undo, or another computer's version changed the files |

A version is saved only when the files differ from the newest version. Once a day, a project keeps every version from the last `keepAllDays` days, the newest of each hour until `keepHourlyDays` days, and the newest of each day after that, besides the versions that sync with the account needs.

### Restore and undo

The History tab of the right Sidebar lists the versions of the project that the Session works in, newest first and grouped by day, with what saved each one, when, on which computer, how many files it changed, and whether the account holds it. A version opens to list the files it changed. Restore brings back the whole version, or one file of it, and Undo turn takes back the changes of one agent turn while keeping later changes that combine with it; each saves the current files as a version first and asks the user before it runs. Neither runs while a turn runs in the project (`projectHistory/busy`), and an undo that does not combine with later changes changes nothing (`projectHistory/conflict`). After files change, the project's agents get a note naming them ([Model Experience](#model-experience)).

### Backups and other computers

Backups are off until the user turns them on, which records the account's consent. The backup question appears once per app run, until the user answers it, while an account is signed in that has not answered and this computer holds games to back up; the History tab's backup card turns backups on or off for the account and leaves one game out. With backups on, each sync uploads, as one self-contained pack, the versions this computer saved that the account lacks, and compares the version this computer and the account last agreed on with the newest version on each side:

| Case | What happens |
|---|---|
| Only this computer changed | Its newest version becomes the account's latest, while this computer holds the project |
| Only the account changed | The account's latest version replaces the files once no turn runs, after the current files are saved as a version |
| Both changed | The user chooses: keep this computer's version, use the account's, or combine them when the two share an earlier version; a combination that conflicts changes nothing |

One computer holds a project at a time, so two computers never both make the latest version. A turn or a view in the app renews this computer's hold for `holdMs`, and the account lets another computer take the project some minutes after the hold lapses. The user's own prompt takes the project from a computer that holds it; other turns, such as scheduled ones, run but leave it there, and their versions upload as history without becoming the latest. Continue here in the History tab's backup card takes the project explicitly; the banner above the message box says the project is open on another computer. Before a turn's first tool, the plugin waits up to `turnSyncWaitMs` for a newer version from the account to replace the files.

The Create game project dialog offers Continue a game while the account backs up games: it lists the account's games, newest first, with each one's latest version and the computer that saved it. Download puts a game this computer lacks into a new folder of the games folder and opens it as a Workspace, and the first conversation there gets a hand-off note; Open shows a game this computer holds; Restore brings a deleted game back from the account's trash. Delete backup moves a game to the account's trash, from which the account deletes it for good after its trash period, and this computer keeps its copy and versions. A game that another account backs up stays out of this account's backups until the user backs it up as a game of this account, under a new id. Conversations do not sync: each computer keeps its own.

### Read-only copies

In the Desktop app, a link `wasdengine://playtest/<project id>` asks to open a read-only copy of a game project, also of one that another account backs up; the site decides which projects an account may copy and answers others as missing. A dialog asks first, then the copy downloads the project's current version into a new folder of the games folder and opens it as a Workspace. The copy's `.wasdengine/` folder holds only the mark `copy.json`, in place of the identity file and the link to a released game, so the copy keeps no versions, belongs to no account, is never backed up, and cannot replace the released game; the History tab says so. Its files are read-only, except Godot's import settings (`*.import`), and its folders stay writable, so Godot, builds, and the agent can add files. The temporary version store that fills the folder is deleted afterwards, and nothing of the project changes on the site.

### The `projectHistory` Remote

The browser half reads and changes everything through the `projectHistory` Remote, whose methods are all `owner-only` in LiveShare, whose shares leave the namespace out. Each method ends early on its `AbortSignal`, and each but `status` that takes a folder fails with `not-a-project` for a folder that keeps no versions and with `git-missing` when no Git runs:

| Method | Returns or does | Other failure codes |
|---|---|---|
| `status(directory)` | Whether the folder keeps versions and how it stands against the account | — |
| `versions(directory, before)` | One page of versions saved before `before`, newest first | — |
| `changes(directory, version)` | The files a version changed | `unknown-version` |
| `restore(directory, version, paths)` | Restores a version, or the files in `paths` | `unknown-version`, `busy` |
| `undoTurn(directory, version)` | Undoes the turn that a `turn` version ended | `unknown-version`, `busy`, `conflict` |
| `backupSettings()` | The account's backup choice and storage | `account` |
| `setBackup(enabled)` | Turns the account's backups on or off | `signed-out`, `account` |
| `setProjectBackup(directory, included)` | Leaves a game out of backups or backs it up again | — |
| `syncNow(directory)` | Syncs the game now | — |
| `takeOver(directory)` | Takes the game from the computer that holds it, then syncs it | `signed-out`, `account` |
| `resolve(directory, choice)` | Settles a game changed on two computers | `busy`, `no-base`, `conflict`, `signed-out`, `account` |
| `backUpAsMine(directory)` | Backs up another account's game under a new id | `busy`, `signed-out` |
| `deleteBackup(projectId)`, `restoreBackup(projectId)` | Moves a game to the account's trash or back | `not-found`, `signed-out`, `account` |
| `accountProjects()` | The account's games and where each is on this computer | `account` |
| `download(projectId, parent)` | Downloads a game into a new folder of `parent` and registers its Workspace | `not-found`, `exists`, `no-space`, `signed-out`, `account` |
| `downloadCopy(projectId, parent)` | Downloads a [read-only copy](#read-only-copies) of a game into a new folder of `parent` and registers its Workspace | `not-found`, `no-space`, `signed-out`, `account` |

Each code is `projectHistory/<code>`. A sync failure that a method does not throw shows in the game's status instead, and `account` carries the site's status and error code with its message.

### Git

The stores run the Git at `gitPath`, else the Git that the Desktop app ships, else a Git on `PATH` of release 2.26 or later, as [`@deepseek-ai/dsh-git-runtime`](../git-runtime/README.md) finds them; on a computer with none, folders report `git-missing` and keep no versions. Each command runs with the store's own Git folder and index, no system or global configuration (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL`), no prompts, and the C locale, at most `gitTimeoutMs`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each version is a commit with no parent that holds the whole project, so pruning a version frees exactly the files no other version holds. `refs/wasd/versions/<id>` lists the versions, `refs/wasd/latest` names the newest, and each commit's message carries its label and metadata as `WASD-*` trailers. A restore of another computer's version writes `applying.json` first, so a restore that a crash cut short finishes when the store opens again. Each store keeps its sync record in `sync.json`. A pack keeps its file, `upload.pack`, and its entry in the record until the account records its versions, so a sync that an error or a closed app cut short goes on with the same pack and sends only what the account lacks of it, part by part for a large pack; a version the account recorded already is not recorded again. A download reads the account's versions in pages of at most 200, the most the account returns at once. All work on one store, and all sync work on one project, runs in order. The plugin's disposal waits until none of that work, no download, and no change of the backup choice still runs, so nothing writes to the stores, the projects, or the sync records once it settles; turns, versions, and syncs that would start meanwhile do not.

| Source | Role |
|---|---|
| [src/index.ts](src/index.ts) | The service: turn observation, timers, notes, and the `projectHistory` Remote |
| [src/history.ts](src/history.ts) | Which folders are game projects, their ids and stores, versions around turns, restores, and undos |
| [src/store.ts](src/store.ts) | One project's version store |
| [src/git.ts](src/git.ts) | Runs a store's Git in its fixed environment |
| [src/project-file.ts](src/project-file.ts) | The identity file and the game project test |
| [src/sync.ts](src/sync.ts) | Backup and sync through the account |
| [src/account-api.ts](src/account-api.ts) | The site's game projects API and the pack transfers through signed links |
| [src/notes.ts](src/notes.ts) | The notes to agents |
| [src/types.ts](src/types.ts) | Views and failure codes shared with the browser half |
| [src/client/](src/client/) | The History tab and button, the backup banner and question, and Continue a game |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@deepseek-ai/dsh-git-runtime`](../git-runtime/README.md) finds the Git that the stores run.
- [The Git runtime's build guide](../../../wasdengine/git/BUILD.md) describes the Git that the Desktop app ships.

-----

<a id="model-experience"></a>
## Model Experience

### Changed-files note

#### What the model sees

After the user restores a version or files of one, undoes a turn, or a version from another computer replaces or combines with the files, every live top-level agent whose folder is in the project receives this note as a `project-history` notice in its next request; a Session that resumes later in the same app run receives the notes it missed, at most the newest 20 of the project. `<opening>` is `The user restored this project to the version saved at <time> UTC<label>.`, `The user restored files of this project from the version saved at <time> UTC<label>.`, `The user undid the changes of the turn<label> in this project.`, or `This project was updated to the newer version that the computer "<computer>" saved at <time> UTC<label>.`, where `<time>` is `YYYY-MM-DD HH:MM` and `<label>` is ` ("<first line of the prompt>")`, or empty for a version without one. Each changed file takes one line, `<change>` being `added`, `changed`, or `deleted`; after `noteMaxFiles` files, a last line counts the rest.

##### Note

```markdown
<opening> These files changed outside this conversation, so read a file again before you change it:
- <path> (<change>)
- and <count> more files
```

#### Token effect

Zero tokens until files change outside the conversation. Each note is retained history of one opening sentence, one line per named file, and at most one count line, so `noteMaxFiles` caps its length.

#### KV Cache effect

Append-only; the note follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Hand-off note

#### What the model sees

The first agent created in a project that was downloaded from the account receives this note as a `project-history` notice once. Each line of the list is one of the newest `handoffPrompts` turns with a label, newest first, `<time>` being `YYYY-MM-DD HH:MM`; without such a turn, the note ends after its first line.

##### Hand-off

```markdown
This game project was downloaded to this computer from the user's account. Earlier work on it happened on other computers, in conversations that are not on this computer.
The latest requests that changed it, newest first:
- <time> UTC on "<computer>": <first line of the prompt>
```

#### Token effect

Zero tokens in projects that were not downloaded. The note is retained history of two lines and at most `handoffPrompts` prompt lines, each as long as its prompt's first line.

#### KV Cache effect

Append-only; the note follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Conversations stay on each computer** — only game files sync; on another computer, the agent learns of earlier work only from the files and the hand-off note.
- **Turns are never blocked** — a turn that is not the user's own prompt runs in a project that another computer holds, and its versions upload as history only; a turn whose catch-up takes longer than `turnSyncWaitMs` starts on the older files, and once it changes them, the newer version leaves the project changed on two computers for the user to settle.
- **The account never compacts packs** — every upload is a self-contained pack, so files that several packs hold count against the account's storage once per pack, and the account deletes packs only with their project; a project whose uploads fill the storage reports `storage-full` and stops uploading.
- **Large files stay out** — a file over `maxFileBytes` is in no version until it shrinks, so a restore or another computer's copy lacks it.
- **The site's messages are English** — `projectHistory/account` failures carry the site's own message, which the History UI shows untranslated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
