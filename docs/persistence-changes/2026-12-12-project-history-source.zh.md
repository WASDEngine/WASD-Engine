---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-project-history-source

[English](2026-12-12-project-history-source.md) | 中文

## 概述

在记录的模型上下文中加入 project-history 来源；记录位于分支对同一批根的记录之后。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-project-history-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-01-wasdengine-sources"
    after: "8455c6a52bb1e1304b5a706c69d42ab94c4d6659cafd3cb69f720abe13ad737f"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-01-wasdengine-sources"
    after: "2903646f84ec14583cf22909252e508c8e4b042da05ba66c1d0f1145c29a6271"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-01-wasdengine-sources"
    after: "4cd6019f89baf7b9cfccf2d789ff018b5f1582e6e71e3ce967c42fc54c96f073"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-01-wasdengine-sources"
    after: "f3a2f550c5fe14ba401f0707388650b680abec21e495f28fee6507975c9347d9"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有消息与记录保持不变。当用户恢复游戏项目的某个版本或其中部分文件、撤销一个回合，或另一台电脑的版本替换或合并了这些文件之后，project-history 插件会在项目内每个运行中的顶层智能体的下一次请求中注入一条说明，作为一条普通用户消息，其来源是 notice 形式的新 project-history 类型，并带有单行摘要；从账户下载的游戏中的第一个会话以同样方式获得一条交接说明。没有该插件的读取方会保留该来源类型及其 JSON 元数据，将消息显示为 notice 行或不透明的上下文，并把记录的文本作为普通模型上下文推导。只有生产者写入该来源；它不授予任何权限，也不改变回放的解释方式。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/gamedev/project-history：11 个文件、83 个测试通过，其中 tests/loader-composition.spec.ts 通过 Loader 和真实的 Agent loop 启动该插件，检查记录的撤销说明和交接说明（均带 project-history 的 notice 来源）进入下一次请求，tests/notes.spec.ts 检查两种说明的文本与来源。

<a id="dev-note"></a>
## 开发备注

无。
