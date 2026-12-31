---
description: "Tasks that agents connected through WASD Engine's MCP server give WASD Engine's own agent: agent_send hands over a task or a message about one and returns what the agent says first, agent_wait waits for its report or its question, and agent_stop ends its work; each task has a Session of its own in the game project, where the user reads along, answers, or takes over, and where only the user approves."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-tasks

English | [中文](README.zh.md)

## Summary

The agent tasks plugin lets an agent that is connected through WASD Engine's MCP server, such as Muse or Claude Code, give WASD Engine's own agent a task. `agent_send` hands it over and returns what the agent says first, `agent_wait` waits for its report or its question, and `agent_stop` ends its work. Each task has a Session of its own in the game project, where the user reads along, answers, or takes over. The texts keep the game tools as the connected agent's own way to work, and tell it when to hand over.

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

The WASDEngine overlay [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) inserts the `agent-tasks` row into every Web and Desktop profile:

```yaml
- id: agent-tasks
  name: '@deepseek-ai/dsh-agent-tasks'
```

The Plugins page lists the row as Agent tasks, and its switch turns it off with `- id: agent-tasks` and `disabled: true` in the profile patch, which takes the tools from connected agents and leaves the Sessions of their tasks. The plugin needs the `agents` and `sessionProjections` services. It offers its tools while the `gameMcp` service of [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.md) runs, which also opens the Sessions of the tasks. The list of game projects comes from the `workspaceRegistry` service, `subagents` tells whether helpers of a task's agent still work, and `jobs` which commands it left running.

| Field | Default | Meaning |
|---|---|---|
| `firstWordsMs` | `45000` | Longest wait of `agent_send` for what WASD Engine's agent says first; it stays under the 60 seconds after which some agents end a tool call |
| `waitMs` | `300000` | Longest wait of `agent_wait` when the call sets no `seconds`; it may not be longer than `maxWaitMs` |
| `maxWaitMs` | `1800000` | Longest wait that a call of `agent_wait` may set |
| `stopMs` | `10000` | Longest wait of `agent_stop` until the work ended |
| `settleMs` | `1000` | How long the end of a turn, a question, or a decision has to last before a call reports it, since an agent may start its next turn right after one, and a plugin may answer at once |
| `maxProjects` | `20` | Most game projects that `agent_send` lists for a call without `project` |

### The tools

| Tool | Parameters | What it does |
|---|---|---|
| `agent_send` | `project`, `task`, `message` | Gives WASD Engine's agent a new task, answers its question, or writes to it about a task |
| `agent_wait` | `project`, `task`, `seconds` | Waits until the agent ended its work or needs an answer, and returns its report or its question |
| `agent_stop` | `project`, `task` | Stops the agent, its helpers, and the commands that the agent left running |

`project` is the absolute path of the folder that the task's agent works in: the game project's, or a Git worktree of it that the connected agent made for its own work ([Sessions of tasks](../game-mcp/README.md#sessions-of-tasks)). An `agent_send` without it sends nothing and lists the user's game projects, the latest first, for an agent that does not know the folder. `task` is a title of 1 to 40 characters, such as `Frame drops`, which titles that differ only in case share.

A title that the connected agent has not used in the folder starts a new task, in a new Session with the agent's name and the title, such as "Muse: Frame drops". Naming a folder registers it as a game project, as a game run there does ([Sessions of tasks](../game-mcp/README.md#sessions-of-tasks)). The same title and folder go on with the task in its Session, also after the task ended and after a restart of either agent or of WASD Engine, so WASD Engine's agent still knows what it did. Once the user archived or deleted that Session, the same title starts a new one, and the result says that its agent knows nothing of the earlier work. A message to an agent that works enters its current turn at the next step. Tasks run at the same time, each with an agent of its own.

`agent_send` returns once the agent said something about the message, asks something, or ended its work, and after `firstWordsMs` at the latest; it then says that the agent works, or that it has not read the message yet. `agent_wait` with `seconds` set to 0 only looks. A task that ended keeps its report, so each later `agent_wait` returns it again, also once the user has written to the agent since: the result then holds the report first and what came of the user's message behind it. A call that the connected agent cancels, or that breaks off, ends only the wait: WASD Engine's agent goes on.

An agent that ends its turn while a command it started still runs in the background goes on by itself once the command ends. `agent_wait` then returns the commands with what the agent said last, and the next `agent_wait` waits for what comes of them. A command that runs on, such as a server, never ends the wait by itself, so what the agent said last is its report.

`agent_stop` stops the agent with its helpers, ends the commands that the agent left running, and withdraws the connected agent's messages that the agent has not read. Messages that the user queued stay queued, as after the user's own stop, and the changes that the agent made stay in the project.

### Questions and decisions

A question that WASD Engine's agent asks with `ask_user_question` goes to the connected agent, as the result of its call, and to the user in WASD Engine at the same time; the first answer counts. The connected agent answers with `agent_send` and the same task, whose message is the answer to all questions asked together. Only a question that a result has shown the connected agent takes its message as the answer: a message sent before that reaches WASD Engine's agent as a message, and the result shows the question. The connected agent can answer while no window of WASD Engine is open. The texts tell it to ask the user first when the answer is theirs to give.

Approvals and the reviews of plans stay with the user. The connected agent's result names what the user has to decide, and no tool can decide it. Everything else that the user's messages can do, a connected agent's messages can do too: they count as the user's request for a goal, for a skill called by name, and for Auto review's judgment of what the agent does.

### Failures

The MCP server answers a tool call only while the user is signed in to WASD Engine. A task spends the account's AI usage. Once it is used up, a call about a task that stopped for it fails with `AGENT_TASK_USAGE_LIMIT`, and the result says what WASD Engine said as the task stopped, how the user gets more ([game-mcp](../game-mcp/README.md#accounts-whose-usage-is-used-up)), and that `agent_send` has the task go on, since the account may have AI usage again by then.

| Code | When |
|---|---|
| `AGENT_TASK_NOT_FOUND` | `agent_wait` or `agent_stop` names a task that the agent never gave in this project, or whose Session the user archived or deleted; the result then lists the agent's tasks there, at most ten |
| `AGENT_TASK_USAGE_LIMIT` | The account's AI usage was used up before WASD Engine's agent ended its work on the task |
| `TOOL_CONTEXT_UNAVAILABLE` | Something other than the MCP server ran `agent_send` |

An error message never holds a task's title or anything either agent wrote, because the messages of failed calls go to WASD Engine's team with the usage report ([agent-feedback](../agent-feedback/README.md#the-usage-report)). The list of the agent's tasks follows the message in the result alone.

### In the app

[`ui-game-mcp`](../ui-game-mcp/README.md#tasks-for-wasd-engines-agent) shows the tasks. In the Chat of a task, a line above each message of a connected agent says which one sent it. While the user builds games with another agent, the project's tile lists its tasks that are worked on, wait for an answer, or ended since the user last looked, and a click opens the task's Chat.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`call.tasks` of the MCP server opens and finds the Sessions; this package never creates one. A connected agent's message is a `user/message` whose source is `{ kind: 'user', rpcId, principal }`, with the principal `{ kind: 'connected-agent', id, title }`, so the Session treats it as the user's prompt and its log names the sender. It starts a turn when the agent is idle, and steers the current one otherwise.

A prepended `agent/pre-step` listener puts a note directly ahead of each such message in the step that reads it, as a message of its own with the source `{ kind: 'agent-task-note' }`, so the log holds everything the model reads.

What a call tells comes from the Session's log. The `agentTask` projection folds who sent the latest message, which messages the agent read, when it began the work, its last words since then, how its last turn ended, and its report, the last words of the turn that ended the work on the connected agent's latest message, which stays while the user has the agent go on. A task begins as its first message enters the inbox, so a call sees the work before the agent's first request to the model. The words are bounded to 20,000 characters, and a failure's message to 500. The client view of the projection is the connected agent's id and name, or null for every other Session, by which the app finds the tasks. `AgentTasks` adds what the log cannot say: whether the agent or one of its helpers runs, which commands it left running, and what it asks at the moment. It remembers which question, and which end with commands left running, a call has told, so that a message answers only a question that was told and the next wait goes past that end. A message that arrives while the agent compacts its context counts as work until the compaction and the turn after it end. Prepended listeners of `user-questions/request` and `approval/request` hold each open request of a task's agent and pass it on, so the user's window shows it too. A question that carries an intent, as the review of a plan does, counts as a decision of the user. When no window can show a question, the listener keeps it open for the connected agent.

A wait wakes with each event of the Session and each change of its agents, and reports a state other than work once it lasted `settleMs`.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Configuration, the projection's registration, the note's listener, and the provider's registration with the MCP server |
| [`src/tools.ts`](src/tools.ts) | The provider `agent` with its three tools, its guide, and the errors |
| [`src/tasks.ts`](src/tasks.ts) | Sending a message, waiting, and stopping |
| [`src/requests.ts`](src/requests.ts) | The open questions and decisions of the tasks' agents |
| [`src/projection.ts`](src/projection.ts) | What the Session's log says about its task |
| [`src/text.ts`](src/text.ts) | The texts of the results |
| [`src/note.ts`](src/note.ts) | The note ahead of a connected agent's message |
| [`src/types.ts`](src/types.ts) | The connected agent as a message's sender, the note's source, and the projection's client view |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the server that offers the tools and opens the Sessions, the app's view of the tasks, and how both meet the game tools.

- [game-mcp](../game-mcp/README.md) — the MCP server for other agents, its Sessions, and how a plugin provides tools.
- [ui-game-mcp](../ui-game-mcp/README.md#tasks-for-wasd-engines-agent) — the tasks in the projects view and the sender's line in the Chat.
- [Game tools subsystem page](../../../docs/subsystems/gamedev.md#mcp-server-for-other-agents) — how the server connects the game tools, the Sessions, and the window.
- [Subagents](../../../docs/subsystems/subagent.md) — the helpers that a task's agent starts itself.

-----

<a id="model-experience"></a>
## Model Experience

### The tools of a connected agent

#### What the model sees

A connected agent's harness gets the declarations of `agent_send`, `agent_wait`, and `agent_stop` with the server's other tools, and the server's instructions hold one line on them: "Give WASD Engine's own AI agent a task when the user asks for it or you cannot do it. Do the rest yourself." The guide, which `search_game_tools` returns for the plugin `agent`, says what WASD Engine's agent can do, that the connected agent does the work itself by default, when to hand over (the user asks for WASD Engine's agent, the connected agent lacks something that the work needs, or it is separate work beside its own that touches other files), that a task spends the user's AI usage, and the steps of a hand-over: tell the user, write down everything the agent needs, tell the user what it said, leave its files alone, wait for the report, and tell the user what it did. WASD Engine's own agent gets none of these tools.

#### Token effect

The three declarations are about 2,850 characters of JSON, the line in the instructions 107, and the guide about 1,450.

#### KV Cache effect

The declarations and the texts are static, so a harness that keeps its tool list keeps them cached.

### The results of a connected agent's calls

#### What the model sees

`agent_send` says what came of the message, such as `WASD Engine's agent has started on "Frame drops". It says:` with the agent's words, and that the agent does not tell when it is done. `agent_wait` says that the agent still works, for how long, and what it said last; what it asks, with the options and how to answer; what the user has to decide in WASD Engine; or that it ended its turn with commands left running, which it lists; or that it finished, in what time, with its report. A stopped, interrupted, or failed task says so, with the agent's last words and how to have it go on. A failure's own words that name the service behind the model are replaced by what went wrong, such as `Its AI model is busy.` The model never sees the tool calls or thoughts of WASD Engine's agent.

#### Token effect

A report is as long as WASD Engine's agent wrote it, up to 20,000 characters; the last words of an agent that still works are cut after 2,000. The texts around them are at most a few hundred characters.

#### KV Cache effect

The results are appended to the connected agent's conversation.

### The Session of a task

#### What the model sees

WASD Engine's agent reads a note directly ahead of each message of a connected agent. The first one in the Session names the agent, says that it works for the user and that its message counts as the user's request, and asks for one sentence on what the agent will do before it starts, for a report at the end that stands on its own, since the connected agent sees neither tool calls nor results, and for `ask_user_question` when it needs a decision; it also says that files can change while it works, because the connected agent may work on the project too. The notes ahead of later messages name the sender and ask for the same way of working. An answer of a connected agent that is the label of an option picks that option, as the user's click does; any other reads as an answer in the user's own words, with the agent's name ahead of it.

#### Token effect

The first note is about 630 characters, and each later one about 140.

#### KV Cache effect

Both the note and the message are appended to the Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what a connected agent can do with WASD Engine's agent; they are current package constraints.

- **Agents told apart by name** — the server knows an agent by the name that its harness sends, so two windows of one agent, or two agents of one harness, share their tasks: the same title in the same folder is one task.
- **No message when a task is done** — nothing reaches a connected agent between its calls, so it learns of a report or a question only when it calls `agent_wait`; the user sees both in WASD Engine at once.
- **Text only** — a message holds no images; the connected agent can name files in the project, which WASD Engine's agent opens itself.
- **No limit on tasks** — a connected agent may start any number of tasks, each of which spends the account's AI usage.
- **Shared files** — nothing keeps two agents from changing one file; the texts ask each to leave the other's work alone.
- **The window does not follow** — a new task opens no Chat by itself, so the user goes on with what the window shows.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
