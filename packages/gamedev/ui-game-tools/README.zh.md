---
description: "WASD Engine Web 界面中「插件」页面上的「游戏工具」标签页与「设置」中的 AI 模型开关：供维护者修改 ambientCG、Blender、游戏扩展与 Poly Haven 如何随标志与 Loader 状态显示、添加用户可以开启和关闭的 AI 模型，或排查某个开关。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-game-tools

[English](README.md) | 中文

## 概述

查看并开关 agent（智能体）的游戏工具。「插件」页面（「设置 › 插件」也会打开它）有一个「游戏工具」标签页，列出 ambientCG、Blender、游戏扩展与 Poly Haven 及其标志和状态，并为每个工具提供一个关闭或开启它的开关。「设置 › 通用」显示 AI 模型的开关，它们决定 agent 能否制作图像、3D 模型、音乐、音效与语音。两处都不显示工具是否已就绪；这由工具自身的结果报告。「设置 › 通用」还会显示工具使用报告的开关，设置顶部则没有**打开配置文件**按钮。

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

打开侧栏中的**插件**或**设置** › **插件**，并选择**游戏工具**，即可查看游戏工具并关闭或开启某个工具。该标签页按 ambientCG、Blender、游戏扩展、Poly Haven 的顺序列出工具，并标出 profile 没有挂载的工具。其中没有在「设置 › 通用」中开关的工具：Nano Banana、Kandinsky3D 与 ElevenLabs 属于 [AI 模型](#ai-models)，而 Godot 的行也为 Unreal Engine 插件所需，因此属于游戏引擎（[`game-engines`](../game-engines/README.zh.md)）。如果这样的工具所在行已关闭（旧版本的标签页可以关闭它），或其插件启动失败，「设置 › 通用」中就没有可以开关的内容，因此标签页此时会在最后列出该工具，并提供重新开启它的开关。

### 默认组合

fork 的 patch 文件 [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) 在每个 Web 与 Desktop profile 中、三个工具行之后插入下面这一行：

```yaml
- id: ui-game-tools
  name: '@deepseek-ai/dsh-client-ui-game-tools'
```

该行不接受配置，其 Host 半区什么也不做：这一行的存在只是为了让 Host 提供浏览器半区。浏览器半区需要 `pluginInventory` Remote。它的标签页在 `pluginManager` Remote 存在后才注册，并出现在 [`ui-plugin-manager`](../../client/ui-plugin-manager/README.zh.md) 的页面上。带 `disabled: true` 的 profile patch 条目 `- id: ui-game-tools` 会移除该标签页、AI 模型和使用报告开关，并恢复[**打开配置文件**按钮](#settings-header)，工具本身照常运行。

### 阅读卡片

每张卡片显示工具的标志、当前语言下的标题与描述，以及工具的状态。标志是包的 `icon.svg`，由 Host 随包元信息一起发送；包没有图标或图标无法解码时，显示默认插件图稿。已启用的工具不带标签。**已关闭**标记所在行已停用的工具，**启动失败**标记启动失败的工具，**不在当前 profile 中**标记 profile 中没有任何行挂载的工具；Host 的启动诊断显示在描述下方。标题旁的圆点标记正在等待依赖、加载或卸载的工具，包元信息出错时卡片显示一条说明。

### 开关

在插件页面的标签页中，只要 Host 管理着 profile，profile 挂载的每个工具都有一个开关。开关以工具的 Loader 条目调用 `pluginManager.setPluginEnabled`，[插件管理器](../../boot/plugin-manager/README.zh.md#use-this-package)把更改记录到 profile patch 中并应用：关闭工具时在该行的条目上设置 `disabled: true`，patch 中没有该条目时追加 `- id: <row>`；开启工具时删除不含其他内容的条目，否则设置 `disabled: false`。更改进行期间，开关保持禁用，旁边显示进度圆点，屏幕阅读器会播报正在更改的工具；更改结束后，原先持有焦点的开关重新获得焦点。应用成功的更改不再另行提示；需要重启才能生效的更改、被更高优先级的 patch 覆盖的更改以及失败的更改，都会显示一条写明工具与原因的 toast，即使用户离开该标签页或插件页面，toast 也会保留到淡出为止。profile patch 无法唯一定位的行，或插件管理需要的行，显示禁用的开关，悬停提示给出原因。Host 不管理 profile 时，卡片不带开关，并有一行文字说明原因。

<a id="ai-models"></a>
### AI 模型

「设置 › 通用」在游戏引擎之后显示**AI 模型**，agent 能用 AI 制作的每类内容各有一个开关：

| 开关 | 它设置的行与字段 | 默认值 | 它给 agent 的工具 |
|---|---|---|---|
| 图像 | [`image-generation`](../image-generation/README.zh.md) 的 `enabled` | 开 | `image_generate`，以及[游戏扩展](../game-addons/README.zh.md)中根据图稿制作角色的 `game_create_character` |
| 3D 模型 | [`model-generation`](../model-generation/README.zh.md) 的 `enabled` | 关 | `model_generate` |
| 音乐 | [`elevenlabs`](../elevenlabs/README.zh.md) 的 `music` | 开 | `elevenlabs_music` |
| 音效 | `elevenlabs` 的 `soundEffects` | 开 | `elevenlabs_sound_effect` |
| 语音 | `elevenlabs` 的 `voice` | 开 | `elevenlabs_voices`、`elevenlabs_speech`、`elevenlabs_clone_voice`、`elevenlabs_delete_voice` |

开关在应用运行时生效，对 WASD Agent 和通过 WASD Engine 的 MCP 服务器连接的 agent 一视同仁：关闭时，它们没有对应的工具，调用其中任何一个都会在发出请求之前失败；已经在运行的调用会完成。默认值是各插件自身配置的默认值。profile patch 只包含用户按过的开关，因此更改默认值的版本会为所有从未按过该开关的人更改它，而不会改变其他人的选择。与每次设置更改一样，按下开关还会把 fork 的 patch 文件为该行配置的内容（例如 `apiOrigin`）复制到 profile patch 中，因此 fork 的 patch 文件之后对该行的更改不会到达该用户。

选择会立即显示。Host 拒绝写入或没有应答时，开关回到 Host 上次接受的值，开关下方会有一行文字请用户重试。客户端无权更改设置时，开关处于禁用状态。插件已关闭或启动失败时，它的开关显示为关闭并被禁用，并有一条说明指向「游戏工具」标签页。只要 Host 提供三个插件中的任何一个，这一行就会显示。

### 使用报告

当 Host 提供 [`@deepseek-ai/dsh-agent-feedback`](../agent-feedback/README.zh.md) 的 `agent-feedback` 行时，设置 › 通用会紧接在 Session 日志上传行之后显示**发送工具使用报告**。它的开关显示该行由 Host 接受的 `usageReports`，并通过共享的设置表单写入更改，更改在应用运行时生效：关闭时，agent 的工具调用不再计数，也不发送用量报告，`feedback_send` 保留。写入进行中、表单尚未读取该设置，以及客户端无权更改设置时，开关处于禁用状态；toast 会说明更改是否已保存，被拒绝或失败的写入会让开关保持已接受的值。

<a id="settings-header"></a>
### 设置顶部

设置顶部除关闭按钮外没有其他按钮。本包去掉了 [`ui-settings-general`](../../client/ui-settings-general/README.zh.md) 的**打开配置文件**按钮；该按钮会在运行应用的计算机上用文本编辑器打开 profile 的 `cordis.patch.yml`。该文件仍在 profile 的文件夹中，在那里手工编辑仍然生效。

### 重新读取与失败

该标签页在每次挂载时读取，并在每次开关更改、插件管理器每次宣布更改以及每次重连后再次读取，因此在插件页面别处或其他客户端中所做的更改也会显示在这里；之后的读取进行期间，它保留上一次读取的卡片。该标签页在首次读取返回前显示占位卡片。首次读取失败时显示一条带**重试**的消息；没有 owner 权限的 Peer（例如 LiveShare 观看者）会看到只有 owner 才能查看游戏工具。之后的读取失败时，卡片保留，其下方提供**重试**。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包通过「插件」页面的扩展点添加它的标签页，不修改该页面。它的浏览器插件在一个等待 `remote.pluginManager` 的 scope 中，以 id `game-tools` 和顺序 −10 把标签页注册到 `plugins.tab`，排在「已安装」之后、「发现」之前，同时注册 `shell.overlay` 条目 `game-tools.toast`，在标签页之外显示开关的 toast。每次注册都使用 `ctx.slots.inject()`，因此能跟随 slot 的延迟声明与 teardown；本包从其他插件只导入类型。

插件还在等待 `configForms` 的 scope 中向 `settings.general.item` 注册两个条目：只要 `configForms.whileServed` 找到 AI 模型的三行之一，就以 id `ai-models` 和顺序 81 注册 AI 模型；只要它找到 `agent-feedback`，就以 id `agent-feedback.usage-reports` 和顺序 91 注册使用报告开关，并注册它的 `shell.overlay` toast `agent-feedback.usage-reports.toast`。表单把写入排队，并在最后一次写入时才发布 Host 接受的内容，因此 AI 模型会保留用户的选择，直到对其所在行的最后一次写入得到应答。`ui-settings-general` 以 id `open-document` 在 `settings.action` 中注册它的「打开配置文件」按钮，且没有移除该按钮的设置，因此插件在那里以相同的 id 和优先级 −1 注册一个不渲染任何内容的组件；id 相同的两个条目中，slot 渲染优先级数值较低的一个。插件激活期间不执行任何 Remote 调用。标签页的控制器先读取 `pluginInventory.list()` 以获得 `managementAvailable`，再读取 `pluginManager.listPlugins()`，后者的每一行要么带 `patchId`，要么带 `readOnlyReason`。控制器把标签页状态保存在快照存储中，标签页与 toast 都读取它；控制器为读取编号，只采用最新一次读取的结果，并把开关的每个 `ChangeResult` 转换为一条提示；应用成功的写入会保留另一个工具的提示。该标签页按包名从 `GAME_TOOL_MODULES` 中挑选工具，web-app overlay 的漂移测试会把该列表与 overlay 中的工具行比对；同一测试还固定每个 AI 模型的默认值。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Loader 行的空 Host `apply` |
| [`src/client/index.ts`](src/client/index.ts) | 字典，标签页、toast、AI 模型与使用报告开关的注册，以及代替「打开配置文件」按钮的条目 |
| [`src/client/tools.ts`](src/client/tools.ts) | `GAME_TOOL_MODULES`、标签页只在关闭或启动失败时列出的工具、条目查找与读取失败分类 |
| [`src/client/controller.ts`](src/client/controller.ts) | 插件页面标签页的读取、开关写入与提示 |
| [`src/client/presentation.ts`](src/client/presentation.ts) | 锁定原因与提示语句 |
| [`src/client/GameToolsNoticeToast.tsx`](src/client/GameToolsNoticeToast.tsx) | 显示提示的 `shell.overlay` toast |
| [`src/client/GameToolCard.tsx`](src/client/GameToolCard.tsx) | 标签页的卡片、占位卡片与读取失败提示 |
| [`src/client/PluginsGameToolsTab.tsx`](src/client/PluginsGameToolsTab.tsx) | 标签页 |
| [`src/client/ai-models.ts`](src/client/ai-models.ts)、[`src/client/AiModelsRow.tsx`](src/client/AiModelsRow.tsx) | AI 模型及各自的行与字段、其开关的写入，以及它们在通用页中的行 |
| [`src/client/usage-reports.ts`](src/client/usage-reports.ts)、[`src/client/UsageReportsRow.tsx`](src/client/UsageReportsRow.tsx) | 使用报告开关的写入、它在通用页中的行和 toast |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的 `gameTools` 字典 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖工具行、承载该标签页的页面，以及标签页与开关使用的 Host 服务。

- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md#game-tools-tabs)——标签页与工具行及其标志的关系。
- [ui-plugin-manager](../../client/ui-plugin-manager/README.zh.md)——「插件」页面及其 `plugins.tab` slot。
- [plugin-manager](../../boot/plugin-manager/README.zh.md)——开关背后的 Host 操作。
- [plugin-inventory](../../host/plugin-inventory/README.zh.md)——标签页读取的 Host 只读 Loader 投影。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是游戏工具行在浏览器端的视图与开关，不注册任何面向模型的内容；各行所属包的 README 说明其开关为请求增加和去掉什么。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制定义标签页与开关显示什么以及何时更新；它们是当前包约束。

- **工具列表固定**：标签页列出 `GAME_TOOL_MODULES` 中的包；overlay 新增的工具行只有在其包加入该列表后才会出现在标签页中，两者一致之前 overlay 漂移测试会失败。
- **只显示 Loader 状态**：卡片显示所在行是否启用、正在加载或启动失败，而不显示工具的应用程序是否就绪，例如 Blender 的 `bpy` 环境；这由工具的结果报告。
- **不显示 AI 模型是否可用**：已开启的开关不显示应用是否已登录、账号是否还有 AI 用量，或现在是否有服务器制作 3D 模型；这些由工具的结果说明。
- **未宣布的 profile 编辑**：对 profile patch 的手工编辑由 HMR 应用，插件管理器不会为它宣布更改，因此插件页面标签页要到再次挂载时才显示它；该标签页没有刷新控件，而贡献的标签页打开期间，页面会隐藏自己的刷新按钮。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
