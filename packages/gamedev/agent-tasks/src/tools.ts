/**
 * The provider `agent` of WASD Engine's MCP server: `agent_send` gives WASD Engine's own agent a task or a message about
 * one, `agent_wait` waits for its report or question, and `agent_stop` ends its work. Each task is named by a title and
 * has a Session of its own in the game project. The texts keep the other game tools as the connected agent's own way to
 * work. Errors name neither the task nor anything the agents wrote, because the messages of failed calls are reported to
 * WASD Engine's team; what the connected agent needs beyond them follows the message in the result alone.
 * @module @deepseek-ai/dsh-agent-tasks/src/tools
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { GameMcpCall, GameMcpPreparedCall, GameMcpProvider, GameMcpTool, JsonObject } from '@deepseek-ai/dsh-game-mcp'
import { checkedInteger, textBlocks } from '@deepseek-ai/dsh-game-mcp/kit'
import { ACCOUNT_QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { AgentTasks, TaskSnapshot } from './tasks.ts'
import { progressText, projectsText, sentText, startedOverText, type GameProject } from './text.ts'
import type { ConnectedAgent } from './types.ts'

/** Code of a call about a task that the connected agent never gave, or whose Session is gone. */
const NOT_FOUND = 'AGENT_TASK_NOT_FOUND'

/** Code of a call whose task stopped because the account's AI usage is used up. */
const USAGE_LIMIT = 'AGENT_TASK_USAGE_LIMIT'

/** A call about a task that cannot be answered. */
export class AgentTaskError extends HarnessError {}

/** What the provider's tools work with. */
export interface TaskToolHost {
  readonly tasks: AgentTasks
  /** @returns the user's game projects, the latest first. */
  projects(): readonly GameProject[]
  /** Longest wait of `agent_wait` without `seconds`, in milliseconds. */
  readonly waitMs: number
  /** Longest wait that `agent_wait` takes, in milliseconds. */
  readonly maxWaitMs: number
}

/** What the server knows about a call besides its arguments. */
interface TaskCall {
  readonly client: ConnectedAgent
  /** Whether the call's message starts the task over, because the user closed the chat of the earlier one. */
  readonly startedOver?: boolean
  /** Titles of the agent's tasks in the project, when the call names one that is not among them. */
  readonly titles?: readonly string[]
}

const DESCRIPTION = 'Give WASD Engine\'s own AI agent a task when the user asks for it or you cannot do it. Do the rest yourself.'

const INSTRUCTIONS = [
  'WASD Engine\'s own AI agent makes and fixes games in WASD Engine. It works by itself in the game project, with its files, a command line, and the same game tools that you have, in a chat that the user sees in WASD Engine.',
  'Do the work yourself by default, with the other tools. Hand it over when the user asks for WASD Engine\'s agent, when you lack something that the work needs, such as access to the project\'s files or commands on that computer, or for separate work beside your own that touches other files. It spends the user\'s WASD Engine AI usage.',
  [
    'To hand over a task:',
    '1. Tell the user that you give it to WASD Engine\'s agent.',
    '2. Call agent_send with the project\'s folder, or your Git worktree of it, a short title, and a message. The agent sees nothing of your conversation, so write down what the user wants or sees, what you found and tried, the files involved, and what to leave as it is.',
    '3. Tell the user that the agent has started and what it said.',
    '4. Leave the files it works on alone, and call agent_wait for its report. When it asks something, answer with agent_send if you know the answer, else ask the user first.',
    '5. Tell the user what it did. Look at the result yourself when it matters, such as by running the game.',
  ].join('\n'),
  'The same title and folder go on with a task, also after its end: the agent still knows all of it. A new title starts a new task with an agent that knows nothing of the others. agent_stop ends the work on a task.',
].join('\n\n')

const TASK = {
  project: { type: 'string', required: true, description: 'Absolute path of the folder, as in agent_send.' },
  task: { type: 'string', required: true, description: 'Title of the task, as in agent_send.' },
} as const

const OUTPUT = { schema: { type: 'string' }, render: (_args: unknown, text: string) => textBlocks(text).map(block => ({ ...block })) } as const

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** The agent of a call's task, or the failure of a call that names no task of its agent. */
function taskAgent(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) {
    throw new AgentTaskError('You gave WASD Engine\'s agent no such task in this project, or the user closed its chat. Start it with agent_send.', NOT_FOUND)
  }
  return exec.agent
}

/**
 * The text of a task, or the failure of one that the account's used-up AI usage stopped, with the words with which the
 * account service refused it on a line of their own. While that usage is used up, the server replaces the line with why
 * and how the user gets more; once it is not, the line stays, and the text around it says that it is from then.
 */
function told({ progress, state }: TaskSnapshot, text: (now: number) => string): string {
  const failure = progress.kind === 'ended' ? progress.end.failure : undefined
  // A report that the user's own messages came after is still the answer.
  if (failure?.code === ACCOUNT_QUOTA_EXCEEDED_CODE && !state.followed) {
    throw new AgentTaskError(`WASD Engine's agent stopped its work on the task because the account's AI usage was used up. WASD Engine said then:\n${failure.message}`, USAGE_LIMIT)
  }
  return text(Date.now())
}

/** What becomes of a task that used-up AI usage stopped, which follows the failure of a call about it. */
function stoppedTask(error: unknown): ReturnType<typeof textBlocks> {
  if (!(error instanceof AgentTaskError) || error.code !== USAGE_LIMIT) return []
  return textBlocks('What it changed so far stays. The account may have AI usage again since: agent_send with the same task has the agent go on then.')
}

/**
 * The provider of WASD Engine's MCP server.
 * @param host - the tasks, the game projects, and the longest waits.
 * @returns the provider with its three tools.
 */
export function taskProvider(host: TaskToolHost): GameMcpProvider {
  const { tasks } = host
  // By the arguments of the call, which the server hands on from `prepare` as they are.
  const calls = new WeakMap<object, TaskCall>()
  const maxSeconds = Math.floor(host.maxWaitMs / 1000)

  function callOf(args: unknown): TaskCall | undefined {
    return typeof args === 'object' && args !== null ? calls.get(args) : undefined
  }

  const send = defineTool({
    name: 'agent_send',
    description: 'Give WASD Engine\'s own AI agent a task in a game project, or write to it again about a task you gave it. '
      + 'It works by itself, with the project\'s files, a command line, and WASD Engine\'s game tools, in a chat that the user sees in WASD Engine. '
      + 'Do the work yourself with the other tools, unless the user asks for WASD Engine\'s agent, you lack something that the work needs, such as access to the project\'s files, or it is separate work that touches other files than yours. '
      + 'It spends the user\'s WASD Engine AI usage. Returns what the agent says first, such as what it will do, or what it asks.',
    parameters: {
      project: { type: 'string', description: 'Absolute path of the folder that the agent works in: the game project\'s, or your own Git worktree of it. Leave it out when you don\'t know it: nothing is sent then, and the result lists the user\'s game projects.' },
      task: { type: 'string', required: true, description: 'Short title of the task, 1 to 40 characters, such as Frame drops. The same title and folder write to the agent again about that task; a new title starts a new task in a new chat.' },
      message: { type: 'string', required: true, description: 'What the agent should do, or your answer to its question. It sees nothing of your conversation, so write down all it needs: what the user said, what you found and tried, the files involved, and what to leave as it is.' },
    },
    output: OUTPUT,
    async execute({ project, task, message }, exec) {
      if (!isFilled(project)) return projectsText(host.projects())
      if (!isFilled(message)) throw new ToolArgsError(['message must say what WASD Engine\'s agent should do'])
      const caller = callOf(exec.arguments)
      if (caller === undefined) throw new ToolContextUnavailableError('agent_send runs only for an agent connected through WASD Engine\'s MCP server.')
      const sent = await tasks.send(taskAgent(exec), caller.client, message, exec.signal)
      return told(sent.task, (now) => {
        const text = sentText(task.trim(), sent, now)
        return caller.startedOver === true ? `${text}\n\n${startedOverText(task.trim())}` : text
      })
    },
  })

  const wait = defineTool({
    name: 'agent_wait',
    description: 'Wait until WASD Engine\'s agent is done with a task you gave it, or needs an answer, and get its report or its question. '
      + 'A task can take from a minute to an hour: do other work in the meantime, and call this again while the agent still works. Once it is done, every call returns its report.',
    parameters: {
      ...TASK,
      seconds: { type: 'integer', description: `Longest wait in seconds, from 0, which only looks, to ${maxSeconds}. Default: ${Math.floor(host.waitMs / 1000)}. Pass 50 or less if your tool calls are cut off after a minute.` },
    },
    output: OUTPUT,
    isConcurrencySafe: () => true,
    async execute({ task, seconds }, exec) {
      const longestMs = seconds === undefined
        ? host.waitMs
        : checkedInteger(seconds, 0, 'seconds', 0, maxSeconds, (message) => { throw new ToolArgsError([message]) }) * 1000
      const snapshot = await tasks.wait(taskAgent(exec), longestMs, exec.signal)
      return told(snapshot, now => progressText(task.trim(), snapshot, now))
    },
  })

  const stop = defineTool({
    name: 'agent_stop',
    description: 'Stop the work of WASD Engine\'s agent on a task you gave it, with the commands it left running, when the user no longer wants it or it goes wrong. '
      + 'What it changed so far stays, and agent_send with the same task has it go on.',
    parameters: TASK,
    output: OUTPUT,
    async execute({ task }, exec) {
      const { worked, task: snapshot } = await tasks.stop(taskAgent(exec), exec.signal)
      return told(snapshot, (now) => {
        const text = progressText(task.trim(), snapshot, now)
        const isOver = snapshot.progress.kind !== 'working' && snapshot.progress.kind !== 'waiting'
        if (!isOver) return `WASD Engine's agent was told to stop, and ends what it is doing first.\n\n${text}`
        return worked ? text : `WASD Engine's agent was not working on it.\n\n${text}`
      })
    },
  })

  /** Find the Session of a call's task without creating one. */
  async function prepareKnown(args: JsonObject, call: GameMcpCall): Promise<GameMcpPreparedCall> {
    // Arguments of the wrong type go to the definition, which says what is wrong with them.
    if (!isFilled(args.project) || typeof args.task !== 'string') return { args }
    const { agent, titles } = await call.tasks.find(args.project, args.task)
    calls.set(args, { client: call.client, titles })
    return agent === undefined ? { args } : { args, agent }
  }

  function knownTaskTool(definition: ToolDefinition, readOnly: boolean): GameMcpTool {
    return {
      name: definition.name,
      definition,
      readOnly,
      prepare: prepareKnown,
      failureContent(error, args) {
        const titles = error instanceof AgentTaskError && error.code === NOT_FOUND ? callOf(args)?.titles ?? [] : []
        return titles.length === 0 ? stoppedTask(error) : textBlocks(`Your tasks in this project, the latest first: ${titles.map(title => JSON.stringify(title)).join(', ')}.`)
      },
    }
  }

  const tools: readonly GameMcpTool[] = [
    {
      name: send.name,
      definition: send,
      readOnly: false,
      async prepare(args, call) {
        const { client } = call
        calls.set(args, { client })
        // Nothing is created for a call that sends nothing.
        if (!isFilled(args.project) || typeof args.task !== 'string' || !isFilled(args.message)) return { args }
        const { agent, startedOver } = await call.tasks.open(args.project, args.task)
        calls.set(args, { client, startedOver })
        return { args, agent }
      },
      failureContent: stoppedTask,
    },
    knownTaskTool(wait, true),
    knownTaskTool(stop, false),
  ]
  return {
    id: 'agent',
    title: 'AI agent',
    description: DESCRIPTION,
    instructions: INSTRUCTIONS,
    spendsUsage: true,
    tools: () => tools,
    status: () => Promise.resolve({ state: 'ready' }),
  }
}
