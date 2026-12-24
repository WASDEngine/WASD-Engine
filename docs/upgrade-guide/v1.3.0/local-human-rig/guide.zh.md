---
kind: upgrade-guide
description: "在 Unreal 和 Godot 中，game_create_human 现在默认用 MakeHuman 在本机绑定面部和身体。需要 MetaHuman 蓝图的 Unreal 调用方须明确指定。"
---

# 在 Unreal 和 Godot 中使用本机绑定的角色

[English](guide.md) | 中文

## 变更

以前，`game_create_human` 在 Unreal 中优先尝试 MetaHuman Creator。现在，传入 `{"name":"Ari"}` 或将 `creator` 设为 `auto` 时，两个引擎都使用 MakeHuman。工具在本机生成并导入穿好服装的角色，无需 Epic 账号。`hero` 和 `game` 两档在原有 15 个面部控件之外新增了 52 个按 ARKit 风格命名的控件。`crowd` 仍然只绑定身体。

## 迁移

1. 在本机绑定角色时，仍可只传名称。外部智能体仍需用 `project` 传入项目文件夹的绝对路径。请确认已在扩展中启用 MakeHuman。
2. 从 `path` 读取 GLB 路径，从 `mesh` 读取导入 Unreal 的骨骼网格路径。导入失败时查看 `note`。移除检查 `fallback` 回退原因的逻辑。`expressions` 给出实际导出的面部控件数量。
3. 如果 Unreal 项目需要 `blueprint`，可传入 `{"name":"Ari","creator":"metahuman"}` 或用 `metahuman_preset` 指定某个预设。本机须已有包含绑定和贴图的预设。若预设不可用，调用会失败，不会启动云端绑定或生成替代角色。
