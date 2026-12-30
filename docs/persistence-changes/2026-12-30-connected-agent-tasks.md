---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-30-connected-agent-tasks

English | [中文](2026-12-30-connected-agent-tasks.zh.md)

## Summary

Adds the agent-task-note source and the connected-agent principal to logged model context, on top of the fork's record of the same roots.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing messages and records are unchanged. An agent connected through WASD Engine's MCP server can give WASD Engine's own agent a task. The agent-tasks plugin sends the connected agent's message as an ordinary user message whose principal is the new connected-agent kind, with the sender's id and display name. Ahead of it, in the step that reads it, the plugin puts a note as a message of its own, whose source is the new agent-task-note kind with no form. The principal only names the sender: it grants no authority, and no policy reads it. The retry source shares the principal type, but a retry comes from a Peer's call and no Peer carries this kind, so none is written there. Readers without the plugin preserve both kinds and their JSON metadata, show the message as the user's and the note as opaque context, and derive the recorded texts as ordinary model context; LiveShare's admission check leaves every principal other than its own alone. A current reader of an older log finds neither kind, and the Session has no task. The agentTask projection derives a task from these messages and declares no event, so neither kind changes replay interpretation.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/gamedev/agent-tasks: 5 files, 71 tests passed, including tests/tasks.spec.ts, which checks the source, the text, and the order of the logged note and message with the real Agent loop, tests/projection.spec.ts, which reads the sender back from the log and finds none for any other message, and tests/loader-composition.spec.ts, which boots the plugin through the Loader and checks that a task sent through the MCP server reaches the next request behind its note. pnpm exec vitest run packages/experimental/liveshare: 1,535 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
