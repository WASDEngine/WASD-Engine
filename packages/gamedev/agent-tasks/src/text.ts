/**
 * What connected agents read about the tasks they gave WASD Engine's own agent: its answers, questions, and reports, how
 * long it has worked, and what to do next.
 * @module @deepseek-ai/dsh-agent-tasks/src/text
 */
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { bounded, type TaskEnd, type TaskState } from './projection.ts'
import type { SentMessage, TaskSnapshot } from './tasks.ts'

/** Most of the last words of an agent that still works, which its report repeats or replaces. */
const MAX_NEWS_CHARS = 2000

/** Most of a command that a text names. */
const MAX_COMMAND_CHARS = 200

/** One of the user's game projects. */
export interface GameProject {
  readonly title: string
  /** Absolute path of its folder. */
  readonly path: string
}

/** What a stopped or failed task needs to go on. */
const GO_ON = 'What it changed so far stays. To have it go on, call agent_send with the same task.'

/** Why an agent could not use its model, by the failure's code, where the failure's own words name the model's service. */
const MODEL_FAILURES: Readonly<Partial<Record<string, string>>> = {
  RATE_LIMIT: 'Its AI model is busy.',
  STREAM_CLOSED: 'The connection to its AI model broke off.',
  TIMEOUT: 'Its AI model took too long to answer.',
  TRANSPORT: 'It could not reach its AI model.',
}

/**
 * A length of time.
 * @param ms - the time in milliseconds.
 * @returns the text, such as `40 s`, `3 min 20 s`, or `2 h 5 min`.
 */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const [large, small, units] = seconds < 3600
    ? [Math.floor(seconds / 60), seconds % 60, ['min', 's']]
    : [Math.floor(seconds / 3600), Math.floor(seconds % 3600 / 60), ['h', 'min']]
  return `${large} ${units[0]}${small === 0 ? '' : ` ${small} ${units[1]}`}`
}

function questionText({ question, detail, options = [], multiSelect }: AskUserQuestionItem, number: number | undefined): string {
  return [
    `${number === undefined ? '' : `${number}. `}${question}`,
    ...detail === undefined ? [] : [detail],
    ...options.map(({ label, description }) => `- ${label}${description === undefined ? '' : `: ${description}`}`),
    ...multiSelect === true ? ['Several of these may be chosen.'] : [],
  ].join('\n')
}

/** What made a turn fail, in words that name no service that runs a model. */
function failureText({ message, code }: NonNullable<TaskEnd['failure']>): string {
  return /deepseek/iu.test(message) ? MODEL_FAILURES[code] ?? `Its AI model failed (${code}).` : message
}

/** The agent's last words behind a sentence that ended without a period, or that there are none. */
function lastWords(state: TaskState, lead: string, none: string): string {
  return state.latest === null ? none : `${lead}\n\n${state.latest.text}`
}

/**
 * How a task stands.
 * @param title - the task's title.
 * @param task - the task.
 * @param now - the time, in epoch milliseconds.
 * @returns the text: what the agent does, what it said, and what to do next. Once the user has had the agent go on after
 *   its report, the report comes first.
 */
export function progressText(title: string, task: TaskSnapshot, now: number): string {
  const { followed, report } = task.state
  const text = currentText(title, task, now)
  if (!followed || report === null) return text
  return [
    `WASD Engine's agent was done with ${JSON.stringify(title)}. Its report:\n\n${report.text}`,
    `Then the user wrote to it in WASD Engine. ${text}`,
  ].join('\n\n')
}

function currentText(title: string, { progress, state }: TaskSnapshot, now: number): string {
  const name = JSON.stringify(title)
  switch (progress.kind) {
    case 'working': {
      const subject = state.followed ? 'that' : 'your last message'
      const said = state.latest === null
        ? `It has not said anything about ${subject} yet.`
        : `It last said, ${duration(now - state.latest.at)} ago:\n\n${bounded(state.latest.text, MAX_NEWS_CHARS)}`
      return `WASD Engine's agent is still working on ${name}, for ${duration(now - state.startedAt)} so far. ${said}\n\nCall agent_wait again for its report.`
    }
    case 'waiting': return [
      `WASD Engine's agent ended its turn on ${name}, and goes on once a command that it left running ends:`,
      progress.commands.map(command => `- ${bounded(command.replace(/\s+/gu, ' ').trim(), MAX_COMMAND_CHARS)}`).join('\n'),
      ...state.latest === null ? [] : [`It said last:\n\n${state.latest.text}`],
      'Call agent_wait again to wait for what comes of it. A command that runs on, such as a server, does not end by itself: then what it said last is its report.',
    ].join('\n\n')
    case 'question': {
      const several = progress.questions.length > 1
      return [
        `WASD Engine's agent asks about ${name}, and waits for the answer:`,
        ...progress.questions.map((question, index) => questionText(question, several ? index + 1 : undefined)),
        `Answer with agent_send and the same task: your message is the answer${several ? ' to all of them' : ''}. Ask the user first when it is theirs to decide; they can also answer in WASD Engine.`,
      ].join('\n\n')
    }
    case 'decision': return [
      `WASD Engine's agent goes on with ${name} once the user decides this in WASD Engine:`,
      progress.decisions.map(decision => `- ${decision}`).join('\n'),
      'Only the user can decide it. Tell them, then call agent_wait again.',
    ].join('\n\n')
    case 'ended': return endedText(name, progress.end, state)
    case 'idle': return `WASD Engine's agent has not started on ${name}. Send it what to do with agent_send.`
    case 'closed': return lastWords(
      state,
      `The chat of ${name} was closed in WASD Engine, which ended the work on it. WASD Engine's agent said last:`,
      `The chat of ${name} was closed in WASD Engine, which ended the work on it.`,
    )
    /* v8 ignore next -- the union is closed. */
    default: return assertNever(progress)
  }
}

function endedText(task: string, end: TaskEnd, state: TaskState): string {
  const time = duration(end.at - state.startedAt)
  switch (end.kind) {
    case 'finished':
    case 'cut': return [
      lastWords(state, `WASD Engine's agent finished ${task} in ${time}. Its report:`, `WASD Engine's agent finished ${task} in ${time} and wrote no report. Ask it for one with agent_send if you need it.`),
      ...end.kind === 'cut' ? ['Its model reached the length limit of one answer, so something may be missing. Ask for the rest with agent_send.'] : [],
    ].join('\n\n')
    case 'stopped': return [
      lastWords(state, `WASD Engine's agent was stopped while it worked on ${task}. It said last:`, `WASD Engine's agent was stopped while it worked on ${task}.`),
      GO_ON,
    ].join('\n\n')
    case 'interrupted': return [
      lastWords(state, `WASD Engine was closed while its agent worked on ${task}. It said last:`, `WASD Engine was closed while its agent worked on ${task}.`),
      GO_ON,
    ].join('\n\n')
    case 'failed': return [
      `WASD Engine's agent could not go on with ${task}${end.failure === undefined ? '.' : `: ${failureText(end.failure)}`}`,
      ...state.latest === null ? [] : [`It said last:\n\n${state.latest.text}`],
      GO_ON,
    ].join('\n\n')
    /* v8 ignore next -- the union is closed. */
    default: return assertNever(end.kind)
  }
}

/**
 * What the sender of a message has to know when the task's chat is a new one.
 * @param title - the task's title.
 * @returns the text.
 */
export function startedOverText(title: string): string {
  return `The user closed the chat of your earlier task ${JSON.stringify(title)}, so this message started a new one, with an agent that knows nothing of the earlier work. If it needs to know something of it, write to it again.`
}

/**
 * The result of a message.
 * @param title - the task's title.
 * @param message - what came of the message.
 * @param now - the time, in epoch milliseconds.
 * @returns the text: what the agent said first, or how the task stands when it did more than that.
 */
export function sentText(title: string, message: SentMessage, now: number): string {
  const { sent, words, task } = message
  const name = JSON.stringify(title)
  const lead = {
    start: `WASD Engine's agent has started on ${name}.`,
    answer: `WASD Engine's agent has your answer and goes on with ${name}.`,
    message: `WASD Engine's agent has your message about ${name}.`,
    later: `WASD Engine's agent has not read your message about ${name} yet.`,
  }[sent]
  if (task.progress.kind !== 'working') return `${sent === 'start' ? `You gave WASD Engine's agent the task ${name}.` : lead}\n\n${progressText(title, task, now)}`
  const silent = sent === 'later' ? 'It reads it after the step that it is on.' : 'It has not said anything about it yet.'
  return [
    words === null ? `${lead} ${silent}` : `${lead} It says:\n\n${bounded(words.text, MAX_NEWS_CHARS)}`,
    'It works on its own, and does not tell you when it is done: call agent_wait with the same project and task for its report. Until then, leave the files that it works on alone.',
  ].join('\n\n')
}

/**
 * The result of a message that names no project.
 * @param projects - the user's game projects, the latest first.
 * @returns the text.
 */
export function projectsText(projects: readonly GameProject[]): string {
  if (projects.length === 0) {
    return 'Nothing was sent. The user has no game project in WASD Engine yet: ask them for the folder of their game and pass it as project, or make a new game with create_game_project.'
  }
  return [
    'Nothing was sent. Call agent_send again with the project that the task is about. The user\'s game projects, the latest first:',
    projects.map(({ title, path }) => `- ${title}: ${path}`).join('\n'),
  ].join('\n\n')
}
