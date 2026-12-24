---
kind: upgrade-guide
description: "在 Unreal 中，game_create_human 无需登录 Epic 就能返回本机已准备好的 MetaHuman 蓝图或 MakeHuman 网格。"
---

# 在 Unreal 和 Godot 中使用本机绑定的角色

[English](guide.md) | 中文

## 变更

以前，MetaHuman Creator 可以请求云端绑定和纹理。现在，Unreal 中的 `game_create_human` 只会组装本机已有面部绑定和高分辨率纹理的预设。如果没有匹配的预设，只传名称或将 `creator` 设为 `auto` 时会使用 MakeHuman。Godot 始终使用 MakeHuman。在两个引擎中创建角色都无需 Epic 账号。

## 迁移

1. 自动选择时仍可只传名称。外部智能体仍需用 `project` 传入项目文件夹的绝对路径。在扩展中启用 MakeHuman 即可自动回退。
2. 检查返回的 `creator`。若为 `metahuman`，请使用 `blueprint`。若为 `makehuman`，从 `path` 读取 GLB 路径，从 `mesh` 读取导入 Unreal 的骨骼网格路径。导入失败时查看 `note`。移除检查 `fallback` 回退原因的逻辑。
3. 如果需要 MakeHuman 绑定，请传入 `{"name":"Ari","creator":"makehuman"}`。`hero` 和 `game` 两档在原有 15 个面部控件之外新增了 52 个按 ARKit 风格命名的控件。用 `expressions` 查看实际导出的数量。`crowd` 只绑定身体。
4. 如果需要 MetaHuman 蓝图，请传入 `{"name":"Ari","creator":"metahuman"}` 或用 `metahuman_preset` 指定名称。若没有准备就绪的匹配预设，调用会失败。
