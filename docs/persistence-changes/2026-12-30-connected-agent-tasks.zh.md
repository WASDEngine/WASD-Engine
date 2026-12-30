---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-30-connected-agent-tasks

[English](2026-12-30-connected-agent-tasks.md) | 中文

## 概述

在记录的模型上下文中加入 agent-task-note 来源与 connected-agent principal；记录位于分支对同一批根的记录之后。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-30-connected-agent-tasks
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-12-project-history-source"
    after: "5f1d8ecae290243389cbb39c4e0d443f7cca83257af4f7dce751ed7dc9f7df6f"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-12-project-history-source"
    after: "0fbbbdd0328207193ce2a3b6ca7920566f9b59bfced44128878cd727247d2f0f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-12-project-history-source"
    after: "6c65e99ba0848c93cf48770a7ffa04b70e887bdb4c14d2f0bfade944164e042b"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-12-project-history-source"
    after: "27c2516a53bfdf270fd868b5730c70c322537432851e72d14ca029f5290a1cad"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有消息与记录保持不变。通过 WASD Engine 的 MCP 服务器连接的 agent 可以把任务交给 WASD Engine 自己的 agent。agent-tasks 插件将该 agent 的消息作为一条普通用户消息发送，其 principal 是新的 connected-agent 类型，带有发送者的 id 与显示名称。在读取该消息的步骤中，插件会在它之前放入一条说明，它自成一条消息，来源是不带 form 的新 agent-task-note 类型。principal 只注明发送者：它不授予任何权限，也没有策略读取它。retry 来源使用同一 principal 类型，但重试来自 Peer 的调用，而没有 Peer 带有此类型，因此那里不会写入它。没有该插件的读取方会保留这两种类型及其 JSON 元数据，将该消息显示为用户的消息，将说明显示为不透明的上下文，并把记录的文本作为普通模型上下文推导；LiveShare 的准入检查不处理自身以外的任何 principal。当前读取方在旧日志中找不到这两种类型，该会话也就没有任务。agentTask 投影从这些消息推导任务，不声明任何事件，因此这两种类型都不改变回放的解释方式。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/gamedev/agent-tasks：5 个文件、71 个测试通过，其中 tests/tasks.spec.ts 使用真实的 Agent loop 检查所记录说明与消息的来源、文本和顺序，tests/projection.spec.ts 从日志读回发送者，并确认任何其他消息都没有发送者，tests/loader-composition.spec.ts 通过 Loader 启动该插件，检查经 MCP 服务器发送的任务会在其说明之后进入下一次请求。pnpm exec vitest run packages/experimental/liveshare：1,535 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
