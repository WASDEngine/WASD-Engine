---
description: "面向 agent 的游戏开发日志：devlog_add 为一项重要改动在游戏项目文件夹的 devlog/DEVLOG.md 中添加一条带日期的条目，并把展示改动的视频和图片按日期命名放入 devlog/videos/ 和 devlog/images/，方便用户以后制作开发日志；一个系统提示词段落要求为每项重要改动写一条简短的条目，并为画面上可见的改动用 godot_record 录制视频，适用于每个 Session 和连接的 agent。"
kind: "package-reference"
---

# @deepseek-ai/dsh-devlog

[English](README.md) | 中文

## 概述

开发日志插件持续记录游戏的改动，供用户以后制作开发日志（devlog）。每完成一项重要改动，例如新的玩法机制、关卡、角色、美术调整、特效或发布，agent 都会调用 `devlog_add`，给出简短的标题和几行细节，条目按当天的日期写进 `devlog/DEVLOG.md`。对画面上可见的改动，agent 会先用 `godot_record` 录一段短视频；工具把视频按日期命名移进 `devlog/videos/`，并在条目中链接它。连接的 agent 也能使用同一个工具。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 默认组合

WASDEngine 覆盖层 [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) 在每个 Web 和 Desktop profile 中插入 `devlog` 行，使用其默认配置：

```yaml
- id: devlog
  name: '@deepseek-ai/dsh-devlog'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxMedia` | `4` | 一条条目最多保留的视频和图片数 |
| `maxDetailsChars` | `2000` | 一条条目细节文字的最大字符数，用来让条目保持简短 |

插件需要 `tools` 和 `workingDirectory` 服务；有 `systemPrompt` 服务时，它会添加 `devlog` 段落；有 [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.zh.md) 的 `gameMcp` 服务时，它把这个工具提供给连接的 agent。Plugins 页面上的开关可以关闭这一行；用户或项目的说明（例如项目的 `AGENTS.md`）要求不记开发日志时，agent 也会跳过它。

### 开发日志

游戏的开发日志是 Session 工作目录（即游戏项目文件夹）中的 `devlog/` 文件夹：存放条目的 `DEVLOG.md`、存放条目文件的 `videos/` 和 `images/`，以及这个文件夹自己的 `.gdignore` 和 `.gitattributes`。新建的 `DEVLOG.md` 以 `# Devlog` 标题和一行说明文件内容的文字开头。每条条目写在调用时电脑本地日期的 `## YYYY-MM-DD` 标题下，同一天的条目共用一个标题，按时间先后排列；条目按文件在这个文件夹中的路径链接它们，因此把文件夹复制到任何地方，链接都仍然有效：

```markdown
## 2026-11-30

### Double jump and coyote time

The player can jump again in mid-air, and a jump pressed just after leaving a ledge still counts.
- Second jump: 70% of the first jump's height; coyote time 0.12 s

Video: [videos/2026-11-30-double-jump-and-coyote-time.mp4](videos/2026-11-30-double-jump-and-coyote-time.mp4)
```

添加条目只会在文件末尾追加内容，因此用户可以修改或补充前面的任何内容。除非文件中最后一个位于围栏代码块之外的二级标题就是当天的日期，否则会先追加新的日期标题；用 Windows 换行符写成的文件会保留它的换行符。

条目的文件名由日期和条目标题组成：标题取任意文字的小写字母和数字，用连字符连接；名称已被其他文件占用时依次加上 `-2`、`-3` 等后缀。视频会被移进 `videos/`，因为游戏项目中的视频都是录像，没有游戏文件使用它们；图片则会被复制进 `images/`，因为它可能是游戏自己的素材。已经在对应文件夹中的文件（例如 `godot_record` 用 `path` 直接保存在那里的视频）保持原位。

插件会写入这个文件夹的空 `.gdignore`，让 Godot 既不导入其中的文件，也不把任何一个放进导出；还会写入它的 `.gitattributes`（`DEVLOG.md merge=union`），让两个分支各自添加的条目（例如并行 worktree 中各个 Session 添加的条目）合并时不产生冲突；这两个文件已经存在时保持原样。视频和图片保留在版本控制中，因此也会随所在分支一起合并。

### 工具

`devlog_add` 接受 `title`：用几个词说明改动，单行、最多 100 个字符，开头不带 `#`；`details`：用 Markdown 写明改了什么以及为什么，最多 `maxDetailsChars` 个字符，围栏代码块之外不能有一到三级标题，因为它们会打乱开发日志自己的标题；以及可选的 `media`：最多 `maxMedia` 个位于项目文件夹内的视频（`.mp4`、`.webm`、`.mov`）和图片（`.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`）的路径，相对于项目文件夹或为绝对路径。写入任何内容之前会先检查所有参数：文件缺失、路径是文件夹、格式不对、文件在项目文件夹之外（包括经由符号链接指向外部的情况），以及 Windows 网络路径，都会失败，消息说明应该传入什么。`devlog/` 经由符号链接指向项目文件夹之外，或 `DEVLOG.md` 是文件夹或链接时，在移动任何文件之前就会失败。写入失败的条目会把移走的视频放回原处，并删除复制出来的图片。结果说明条目写到了哪里，以及每个文件从哪里来、到了哪里。

同一个 WASD Engine 进程中的所有 Session 和所有连接的 agent 共用一个写入器，因此同一个项目的条目会按调用顺序逐条写入，并行的调用也能让每条条目保持完整。

### 连接的 agent

通过 WASD Engine 的 MCP 服务器连接的 agent（例如 Claude Code 或 Codex）在 provider `devlog`（标题为 Devlog）下使用这个工具，不需要 Session：`project` 是游戏项目文件夹的绝对路径，`media` 路径为绝对路径或相对于它的路径。provider 在服务器指令概述中的那一行是 `Log each substantive change, with a video of each visible one.`，之所以简短，是因为概述必须容纳在 Claude Code 交给模型的 4,096 个字符之内；其余内容写在它的指南中，与 Session 的段落相同，只是视频改用绝对路径。它们的录像与 Session 一样来自 `godot_record`，保存在项目的 `recordings/` 文件夹中，再由工具移进开发日志。这个 provider 不消耗 AI 用量，并且始终就绪。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

移动视频时，先为新名称创建硬链接（该名称已被其他文件占用时失败），再删除旧名称；在不支持硬链接的文件系统上，则独占地复制文件并删除原文件。图片总是独占地复制。写入器在开发日志文件夹及其两个文件缺失时创建它们，为每条条目读取一次 `DEVLOG.md` 以找到最后一天，放好媒体文件后再追加条目；文件不存在时则独占地创建它；只含空白的文件会整体重写。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置、工具注册和系统提示词段落 |
| [`src/devlog.ts`](src/devlog.ts) | 开发日志的文件夹和格式、媒体文件的名称，以及逐条写入每个项目条目的写入器 |
| [`src/tools.ts`](src/tools.ts) | 工具定义、参数和结果 |
| [`src/prompt.ts`](src/prompt.ts) | 系统提示词段落，以及 MCP provider 的描述和指南 |
| [`src/mcp.ts`](src/mcp.ts) | 面向连接的 agent 的工具 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

这些页面介绍条目保存的录像，以及游戏项目中其他文件的去向。

- [godot](../godot/README.zh.md)——录制视频的 `godot_record`，以及录制失败时可用其保存的截图代替的 `godot_screenshot`。
- [art-references](../art-references/README.zh.md)——参考图片，项目把它们放在 `references/` 中，不进入游戏。
- [game-mcp](../game-mcp/README.zh.md)——面向这台电脑上其他 agent 的 MCP 服务器。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md)——游戏工具及其配置行。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词

#### 模型可见内容

当 Session 拥有 `devlog_add` 时，`devlog` 段落（标题为 `# Devlog`）说明开发日志的用途；要求每项重要改动完成后、在结束本轮之前添加一条条目，并把它作为待办列表的最后一项；说明哪些改动算数、哪些要省略；要求被派来完成任务的辅助 agent 把开发日志留给派任务的 agent；说明条目要多简短；并在用户或项目说明要求不记开发日志时跳过它。当 Session 同时拥有 `godot_record` 时，段落要求为画面上或玩法中可见的每项改动录一段 5 到 15 秒的视频，录制失败时改用截图；没有该工具时，则要求在能截取时附上视频或截图。Web 和 Desktop profile 在拥有 Godot 工具时组成的段落如下：

##### `devlog` 段落

```markdown
# Devlog

Keep the game's devlog, from which the user makes devlogs later: devlog/DEVLOG.md in the project folder, where devlog_add puts each entry under the date it was added and files its videos and images beside it.

- After each substantive change to the game, once it works, add an entry with devlog_add: a new or changed mechanic, control, level, character, enemy, item, menu, HUD, art, animation, lighting, effect, sound, or music; a fix that players would notice; a performance gain; or a release. The parts of one feature make one entry, and separate features one entry each. Add it before you end your turn; when you keep a todo list, make the devlog its last item.
- Leave out what a devlog would not tell: small tweaks, refactors, setup, fixes of problems you caused earlier in the same task, and attempts you undid. When another agent gave you your task, leave the devlog to that agent.
- Keep each entry short: a title of a few words that names the change, and two to six lines of details on what changed and why, with the specifics worth telling, such as how it plays, tuning values, the tools and assets used, and the problem it solved.
- Show each change that can be seen on screen or in play: once the game runs it, record 5 to 15 seconds with godot_record at max_width 1280, with events that show the change in action, such as the new jump or the boss's attack, and pass the video's path in media. When recording fails, pass a screenshot that godot_screenshot saved with save set to true instead. Recordings have no sound, so name the sound and music files in details.
- Skip the devlog when the user or the project's instructions say not to keep one.
```

#### Token 影响

该段落约 1,650 个字符；没有 `godot_record` 时约 1,350 个字符。

#### KV Cache 影响

该段落只在 `godot_record` 加入或离开 Session 的工具时变化，因此会留在缓存的系统提示词中。

### 工具声明

#### 模型可见内容

`devlog_add`，带 `title` 和 `details`，以及可选的 `media`。描述说明：改动完成后，工具在项目文件夹的 `devlog/DEVLOG.md` 中按当天日期为这项重要改动添加一条条目，并把展示改动的视频和图片按条目日期放进 `devlog/videos/` 和 `devlog/images/`，由条目链接。参数要求几个词的标题、两到六行不含标题的简短细节，以及位于项目文件夹内、相对于工作目录或为绝对路径的媒体路径，并说明视频会被移动、图片会被复制。连接的 agent 看到同一个工具，但 `project` 排在最前，媒体路径为绝对路径或相对于它的路径；它们还会在服务器指令概述中看到 provider 的那一行，并在 `## Devlog` 下看到它的指南，即带有项目文件夹和绝对路径的 Session 段落。

#### Token 影响

该声明约 1,250 个字符的 JSON，面向连接的 agent 时约 1,400 个；provider 的那一行为 MCP 服务器指令的概述增加 84 个字符，它的指南在概述之后增加约 1,650 个字符。

#### KV Cache 影响

该声明是静态的，因此会留在缓存的工具前缀中。

### 工具结果

#### 模型可见内容

结果是 `Added "<title>" to devlog/DEVLOG.md in <project folder> under <date>.`，之后每个文件一行：它在项目中的路径；被移动或复制的文件还带有 `moved from` 或 `copied from` 及其原来的路径。失败时说明要改什么：标题或细节为空或过长、细节中有标题、媒体文件过多、媒体文件缺失、在项目文件夹之外、不是文件、既不是视频也不是图片、项目文件夹不存在、开发日志文件夹指向项目之外，或 `DEVLOG.md` 不是文件。

#### Token 影响

结果为一行，每个文件再加一行。

#### KV Cache 影响

在对话中只追加。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了开发日志能提供什么；它们是本包当前的约束。

- **给连接的 agent 的只有一行**——MCP 服务器指令的概述是 Claude Code 唯一交给模型的部分，其中只有 provider 那一行请求；如何录制、哪些改动要省略，由 agent 在第一次调用之前通过 `search_game_tools` 读取指南得知。
- **按说明添加条目**——段落要求为每项重要改动添加条目，并为画面上可见的每项改动录制视频；插件无法判断改动是否重要、是否录了视频或是否记了日志，结束时没有添加条目的一轮就不会留下条目。
- **当天的日期**——条目使用调用当天的日期，因此午夜之后记录的改动会带上第二天的日期；较早的改动要直接编辑 `DEVLOG.md` 补进开发日志。
- **一次一个进程**——写入器只为同一个 WASD Engine 进程中的条目排序；其他程序同时写入 `DEVLOG.md` 时可能与条目交错。
- **媒体文件进入版本控制**——视频和图片保留在项目的 git 仓库中，以便随所在分支一起合并，因此每个视频会让仓库增大几 MB，除非用户忽略 `devlog/videos/` 或用 Git LFS 管理它。
- **无声视频**——`godot_record` 不录制声音，因此关于声音或音乐的条目改为写出相应的文件。
- **通用的对话行**——Web UI 用通用的工具行显示这次调用；条目本身在 `devlog/DEVLOG.md` 中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
