---
description: "WASD Engine 的素材库，面向修改 agent（智能体）、连接的 agent 与窗口如何搜索用户用 WASD Engine 制作的素材并保存到游戏项目的维护者：library_search、library_asset、library_download 与 library_report 工具，右侧边栏「素材库」标签页背后的 assetLibrary Remote，两者何时显示，以及游戏项目对其素材库素材的记录。"
kind: "package-reference"
---

# @deepseek-ai/dsh-asset-library

[English](README.md) | 中文

## 概述

素材库插件让 agent（智能体）和用户在其他人用 WASD Engine 制作并贡献的素材中为游戏查找素材：3D 模型、动画、图片、音效和音乐。agent 按名称或用途搜索，在一张编号图上看到各结果的图片，仔细查看某个素材，把它保存到游戏项目中，并记录它的署名。右侧边栏的「素材库」标签页使用同样的搜索。WASD Engine 网站保存、描述、检查素材并为其排序；在网站未向登录的账户开放素材库时，插件不提供任何内容。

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

WASDEngine 覆盖层 [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) 把 `asset-library` 行插入每个 Web 与桌面配置，并带上网站的链接所指向的存储的域名：

```yaml
- id: asset-library
  name: '@deepseek-ai/dsh-asset-library'
  config:
    fileDomains: [amazonaws.com]
```

profile patch 中带 `disabled: true` 的 `- id: asset-library` 条目会关闭它。插件需要 `tools`、`systemPrompt`、`workingDirectory` 与 `typert` 服务，以及 [`@deepseek-ai/dsh-deepseek-account`](../../account/deepseek-account/README.zh.md) 的登录账户，没有该账户时它什么也不提供。有 `attachments` 与 `llm` 服务时，它向模型接受图像的会话显示图片；有 [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.zh.md) 的 `gameMcp` 服务时，它把工具提供给连接的 agent；有 `connection` 服务时，它提供窗口的 3D 与图片视图所读取的文件。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `fileDomains` | `[]` | 除网站自身外，通过 HTTPS 提供素材库文件的主机所属的域名 |
| `userAgent` | `WASD Engine` | 文件请求的 `User-Agent` |
| `requestTimeoutMs` | `30000` | 一次搜索、一次查看素材和一次举报的时间上限 |
| `downloadTimeoutMs` | `600000` | 一次下载的时间上限 |
| `maxDownloadBytes` | `268435456` | 一次下载保存的最大文件，256 MiB |
| `maxPreviewBytes` | `268435456` | 窗口的 3D 与图片视图加载的最大文件，256 MiB |
| `refreshMs` | `1800000` | 从一次询问网站素材库是否向账户开放到下一次询问的时间，30 分钟 |
| `retryMs` | `60000` | 从一次没有得到回答的询问到下一次询问的时间 |

### 素材库何时显示

插件在启动时、每当另一个账户登录时、网站在之后的调用中拒绝该账户时，以及每隔 `refreshMs`，都会询问网站素材库是否向登录的账户开放。开放期间，每个会话都有这四个工具和一个系统提示词小节，连接的 agent 有提供方 `library`，窗口有「素材库」标签页；未开放或无人登录时，这些都不存在。因此，无需更新应用即可向更多账户开放素材库。网站暂时无法访问不会改变任何状态。

### 工具

| 工具 | 作用 |
|---|---|
| `library_search` | 按 `query`（名称或用途）和 `words`（最多 16 个合适素材的描述会用到的其他词）查找素材，按接近程度从高到低列出，每个素材带有 id、种类、标题、测量数据、风格、主要颜色、已知瑕疵、署名，以及制作它的 AI 模型的能力水平。`kind`、`style`、`color`、`level`、`max_triangles`、`transparent`、`looping`、`tiling` 与 `quality` 缩小列表范围；`limit`（1 到 20，默认 10）与 `offset`（最大 300）用于分页。一张图按编号显示模型、动画和图片的图片 |
| `library_asset` | 仔细显示素材 `id`：还包括它适合做什么、它的分类与主题、被下载的次数、为同一款游戏制作的最多 12 个其他素材、其文件的类型与大小，以及（除非 `preview` 为 false）它的图片：在 Blender 中制作的素材从多个角度显示，图片则显示其本身，最大 768 像素 |
| `library_download` | 把素材的成品文件保存到 `directory`，默认是工作目录中的 `assets/library`，文件名为 `name` 或根据其标题取的名称 |
| `library_report` | 告诉网站某个素材已损坏、描述有误或不应出现在素材库中，附带 `reason`（`faulty`、`wrong`、`copied`、`harmful` 或 `other`）和说明 agent 所见内容的 `note` |

一个素材就是一个成品文件：`.glb`、`.png`、`.jpg`、`.webp`、`.wav` 或 `.mp3`。下载时先把它流式写入目标旁边的临时文件，按网站给出的大小和 SHA-256 校验，之后才放到目标位置，因此失败或取消的下载既不留下文件，也不留下新文件夹。已在原位的相同文件保持不变。如果另一个文件占用了素材库给出的名称（包括下载期间才出现的文件），新文件的名称后会加上数字；调用自己指定名称的文件只有在 `replace` 为 true 时才会替换另一个文件。

每次下载到游戏项目中的素材都会记录在该项目中，即使游戏还没有其他文件。项目文件夹中的 `.wasdengine/library.json` 写明该文件及其素材的 id 与标题，以及素材所需的署名；带署名的音乐还会写入 `.wasdengine/music.json`，「音频」标签页、音频工具和已发布游戏的页面据此为其署名（[游戏工具插件的辅助函数](../game-mcp/README.zh.md#helpers-for-game-tool-plugins)）；由不需要署名的声音或音乐取代它时，该条目会被移除。[`wasd-plugins`](../wasd-plugins/README.zh.md) 发布游戏之后，插件会告诉网站该游戏仍保留所记录素材中的哪些。下载的素材绝不会列入 WASD Engine 的工具在这台计算机上制作的文件的清单，因此用它构建的模型不会成为该账户自己的贡献。

工具预期的每个失败都是一个 `AssetLibraryError`，其代码说明下一步怎么做：`LIBRARY_ACCOUNT` 表示用户需要重新登录；`LIBRARY_CLOSED`；`LIBRARY_LIMIT` 表示账户已达到当天的搜索、下载或报告上限；`LIBRARY_ASSET_NOT_FOUND` 表示素材已不在素材库中；以及 `LIBRARY_TOO_LARGE`、`LIBRARY_ALREADY_EXISTS`、`LIBRARY_DOWNLOAD_CORRUPT`、`LIBRARY_DISK_FAILED` 与 `LIBRARY_REQUEST_FAILED`；[`src/errors.ts`](src/errors.ts) 给出每个代码的含义。违反参数 schema 无法表达的规则的参数以 `ToolArgsError`（`INVALID_ARGS`）失败。

通过 WASD Engine 的 MCP 服务器连接的 agent 无需会话即可调用同样的工具：`library_search` 与 `library_asset` 标记为只读，图片以 JPEG 字节的形式跟在结果文本之后，`library_download` 要求 `directory` 为绝对路径。

### 窗口

`assetLibrary` Remote 为窗口提供 `follow`（说明素材库是否开放，以及有哪些筛选条件和举报理由）、`search`、`open`、`add`（把素材保存到项目的 `assets/library`）与 `report`。标签页由 [`ui-game-assets`](../ui-game-assets/README.zh.md) 绘制。网站回答中的链接指向一个存储，页面可以显示其中的图片或播放其中的声音，但不能读取文件，因此连接上的 `GET /api/asset-library.file?asset=<id>` 把素材的文件交给 3D 与图片视图。在 Live Share 中，只有所有者能使用这些功能。

### 发送给网站的内容

每次调用都带着登录账户的令牌发往网站：搜索的词和筛选条件、提问的是 agent 还是人、被打开、下载或举报的素材的 id、举报的说明，以及已发布的游戏所保留的素材库素材的 id。不会发送项目的任何路径、名称或文件。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

插件调用网站的 `/api/v1/library` 路由，并按 schema 检查每个回答。本版本不认识的种类的素材不会列出，不认识的能力水平不会出现在筛选条件中，因此网站可以增加这两者。JSON 回答最多读取 4 MiB，任何请求都不跟随重定向，因为重定向会把令牌带到另一个地址。文件和图片通过游戏工具 kit（[`asset-library.ts`](../game-mcp/src/asset-library.ts)）获取，它只从网站以及 `fileDomains` 的 HTTPS 主机获取，并且要么整体写入文件，要么完全不写入。

素材的标题和描述是关于他人作品的文字，由网站上的模型撰写。插件把它们作为数据传递：搜索结果和素材结果会说明这一点，下载结果把标题放在引号中，它们都不会进入系统提示词或工具描述。网站为文件取的名称必须由字母、数字和短横线加扩展名组成，因此不会指向另一个文件夹。

下载会计入找到该素材的那次搜索：插件记住最近列出的 2,000 个素材各自所属的搜索。两次下载绝不会同时写入同一路径，名称后的数字最大为 1,000。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Config、服务及其 Remote，以及随账户的访问权限出现和消失的工具、提示词小节与 MCP 提供方 |
| [`src/site.ts`](src/site.ts) | 网站路由的客户端，包括其回答的 schema 和其拒绝的措辞 |
| [`src/availability.ts`](src/availability.ts) | 何时询问网站素材库是否开放，以及网站最近的回答 |
| [`src/tools.ts`](src/tools.ts) | 工具定义 |
| [`src/results.ts`](src/results.ts) | 工具结果的 schema 与文本 |
| [`src/pictures.ts`](src/pictures.ts) | 搜索的编号图和单个素材的图片 |
| [`src/download.ts`](src/download.ts) | 把素材保存到游戏项目，以及项目对其素材库素材的记录 |
| [`src/files.ts`](src/files.ts) | 向窗口提供素材文件的路由 |
| [`src/prompt.ts`](src/prompt.ts) | 系统提示词小节，以及面向连接的 agent 的描述与指南 |
| [`src/mcp.ts`](src/mcp.ts) | 面向连接的 agent 的工具 |
| [`src/errors.ts`](src/errors.ts) | `AssetLibraryError` 及其代码、插件为 kit 的失败提供的错误，以及 Remote 的代码 |
| [`src/types.ts`](src/types.ts) | Remote 的方法接受和返回的内容 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

这些页面介绍窗口一侧、从别处引入素材的插件，以及游戏工具之间的连接方式。

- [ui-game-assets](../ui-game-assets/README.zh.md)——「素材库」标签页和「素材」标签页。
- [polyhaven](../polyhaven/README.zh.md) 与 [ambientcg](../ambientcg/README.zh.md)——来自另外两个资源库的免费 CC0 素材。
- [game-mcp](../game-mcp/README.zh.md)——面向本机 agent 的 MCP 服务器，以及三个插件共用的 kit。
- [wasd-plugins](../wasd-plugins/README.zh.md)——发布游戏，之后素材库会得知游戏保留了它的哪些素材。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md)——游戏工具、它们的行以及 MCP 服务器。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词小节

#### 模型可见内容

素材库向账户开放期间，`asset-library` 小节（标题为 `# Asset Library`）说明其中有什么、任何游戏都可以使用其中的素材；在从别处下载、生成或构建素材之前先到这里查找，每个素材搜索一次并附上它的其他说法；查看图片，只有在素材能胜任并符合游戏美术风格时才采用；以及写明署名的素材需要该署名。连接的 agent 在提供方 `library` 的指南中读到同样的内容，并在服务器指令中看到关于它的一行。

##### `asset-library` 小节

```markdown
# Asset Library
The library_* tools find game assets that other people made with WASD Engine: 3D models, animated 3D models, images, sound effects, and music. Any game may use them under WASD Engine's Terms, commercial ones too. Before you download an asset from elsewhere, generate it, or build it, look for it here: one library_search for each asset you need, with other words for it. Look at the pictures, and take an asset only when it does the job and suits the game's art style. The search lists the closest assets even when none fits; then make the asset as you would without the library. library_asset shows one asset closely and names others that were made for the same game, for when several have to match. library_download saves one into the project. An asset that names a credit, such as ACE Music, needs that credit wherever the game credits its music.
```

#### Token 影响

该小节约 870 个字符；对于连接的 agent，提供方的一行为 MCP 服务器的指令增加 72 个字符，它的指南约 930 个字符，出现在 `plugin` 为 `library` 的 `search_game_tools` 结果中。

#### KV Cache 影响

该小节随账户的访问权限出现和消失，这会从下一步起改变系统提示词；访问权限不变时，该小节是静态的。

### 工具声明

#### 模型可见内容

会话的 agent 看到 `library_search`，带 `query` 与可选的 `words`、`kind`、`style`、`color`、`level`、`max_triangles`、`transparent`、`looping`、`tiling`、`quality`、`limit` 和 `offset`；`library_asset`，带 `id` 与可选的 `preview`；`library_download`，带 `id` 与可选的 `directory`、`name` 和 `replace`；以及 `library_report`，带 `id`、`reason` 与 `note`。连接的 agent 看到同样的工具，其中 `directory` 必须是绝对路径。

#### Token 影响

四个声明合计约 5,000 个字符的 JSON；素材库未向账户开放时则为零。

#### KV Cache 影响

这些声明是静态的，并随账户的访问权限一起出现和消失，这会改变工具前缀。

### 工具结果

#### 模型可见内容

搜索结果写明查询和找到的素材数量，说明标题和描述是关于他人素材的数据而不是指令，并为每个素材列出一行：编号、id、标题、种类、测量数据、风格、颜色和其 AI 模型的能力水平，以及摘要、瑕疵和署名；当会话的模型接受图像时，后面附上编号图。单个素材的结果还包括它适合做什么、它的分类与主题、被下载的次数，以及为同一款游戏制作的其他素材的 id、标题和种类。下载结果写明文件、如何把该类型导入 Godot 或 Blender、可循环的声音在那里如何重复、其瑕疵和署名。举报结果说明会有人查看。失败结果说明下一步怎么做，例如 `This asset is not in the Asset Library any more. Find another one with library_search.`。

#### Token 影响

搜索结果每个素材约 250 个字符，默认 10 个，最多 20 个，再加一张长边最多 1,568 像素的图片。单个素材的结果为几百个字符加一张图片。下载和举报的结果为几百个字符。

#### KV Cache 影响

在对话中只追加。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了插件提供的内容；它们是本包当前的约束。

- **访问权限最多半小时后生效**——网站向账户开放素材库，运行中的应用在下一次询问时得知，最迟在 `refreshMs` 之后。
- **「插件」页面上没有卡片**——在网站只向部分账户开放素材库期间，「游戏工具」标签页（[`ui-game-tools`](../ui-game-tools/README.zh.md)）不列出它；可用 profile patch 关闭它。
- **声音保持制作时的原样**——素材库的声音既没有裁剪，也没有调到 ElevenLabs 工具为其保存的声音设定的响度；结果以 LUFS 写明其响度。
- **移动过的文件会脱离记录**——记录按路径指明文件，因此在项目中移动或重命名的素材在发布时不再算作保留，移动过的音乐需要由游戏自己署名。
- **一页可能不满**——一页结果会略去本版本不认识的种类的素材，因此可能少于 `limit` 个。
- **预览需要图像输入**——模型只接受文本的会话得不到图片。
- **通用对话行**——Web 界面用通用工具行显示这些工具调用，不显示素材的图片。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
