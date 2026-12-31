/**
 * One command of Unreal's or the system's own tools that runs to its end with its output collected, such as the packaging
 * of a game, and what its output says about a failure.
 * @module @deepseek-ai/dsh-unreal/src/command
 */
import type { SubprocessOutcome, SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { clip } from './report.ts'

/** What every command of this plugin shares. */
export interface CommandHost {
  /** Host subprocess service. */
  readonly subprocess: SubprocessRuntime
  /** Grace between asking a command to end and ending it, in milliseconds. */
  readonly graceMs: number
  /** Collected bytes kept per output stream; the end of a longer output stays. */
  readonly outputBytes: number
}

/** One command. */
export interface Command {
  /** The program and its arguments. */
  readonly argv: readonly string[]
  /** Working directory. */
  readonly cwd: string
  /** Environment entries over the Host's; undefined removes one. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Deadline, in milliseconds. */
  readonly timeoutMs: number
  /** Cancellation; it ends the command. */
  readonly signal: AbortSignal
}

/** How a command ended. */
export interface CommandResult extends SubprocessOutcome {
  /** Whether the deadline ended it. */
  readonly timedOut: boolean
  /** What it printed to stdout, the end of a long output. */
  readonly stdout: string
  /** What it printed to stderr, the end of a long output. */
  readonly stderr: string
}

/**
 * Run a command until it ends, its deadline passes, or the signal aborts.
 * @param host - the subprocess service and the limits.
 * @param command - the command.
 * @returns how it ended and what it printed; the programs that it started have ended too when it was made to end.
 * @throws the signal's reason once the signal aborted, and the subprocess service's error when the program cannot start.
 */
export async function runCommand(host: CommandHost, command: Command): Promise<CommandResult> {
  // The subprocess service names an abort before the start its own way.
  command.signal.throwIfAborted()
  const deadline = AbortSignal.timeout(command.timeoutMs)
  const ending = AbortSignal.any([command.signal, deadline])
  const output = { maxBytes: host.outputBytes }
  const handle = host.subprocess.spawn({
    argv: command.argv,
    cwd: command.cwd,
    stdio: { stdin: 'ignore', stdout: output, stderr: output },
    graceMs: host.graceMs,
    signal: ending,
    // The Desktop Host runs as Node inside Electron, which no program of Unreal's may take over.
    env: { ...command.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const outcome = await handle.done
  // The programs that a tool started, such as the editor that cooks a game, may outlive it for a moment and go on
  // writing into a folder that the caller deletes next. A service that lost sight of them cannot tell when they ended.
  if (ending.aborted) await handle.waitForExit().catch(() => {})
  command.signal.throwIfAborted()
  // Both streams are collected, so both readers exist.
  const read = (stream: 'stdout' | 'stderr'): string => (handle.collected[stream] as SubprocessOutputReader).readFrom(0).text
  return { ...outcome, timedOut: deadline.aborted, stdout: read('stdout'), stderr: read('stderr') }
}

/**
 * Wait for an operation that others wait for too; aborting ends only this wait.
 * @param operation - the shared operation.
 * @param signal - the caller's cancellation.
 * @returns the operation's value.
 * @throws the signal's reason once it aborts.
 */
export async function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  // A caller that is gone hears no failure, and nobody else may wait for this operation.
  operation.catch(() => {})
  signal.throwIfAborted()
  const { promise: aborted, reject } = Promise.withResolvers<never>()
  const abort = (): void => { reject(signal.reason) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([operation, aborted])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/** Most lines of a failed command that its message quotes, and most characters of each. */
const FAILURE_LINES = 6
const FAILURE_CHARS = 500

/**
 * Unreal's tools print `ERROR: …`, `Material.usf(12): error: …`, and `Rules.cs(12): error CS1002: …`; one that an
 * exception ended prints `Unhandled exception: …`, then `Wrapped by …` for each exception around it.
 */
const ERROR_LINE = /(?:^|[\s:)])error(?: [A-Z]+\d+)?:|^Unhandled exception: |^Wrapped by /iu

/** The lines that a command printed, without empty ones. */
function printedLines({ stdout, stderr }: CommandResult): string[] {
  return `${stdout}\n${stderr}`.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '')
}

/**
 * Find the first errors that a tool printed.
 * @param result - the command's result.
 * @returns at most {@link FAILURE_LINES} lines, each once.
 */
export function printedErrors(result: CommandResult): string[] {
  return [...new Set(printedLines(result).filter(line => ERROR_LINE.test(line)))].slice(0, FAILURE_LINES)
}

/**
 * Put the lines of a failure into its message.
 * @param lines - the lines.
 * @returns them, each with at most {@link FAILURE_CHARS} characters.
 */
export function clipLines(lines: readonly string[]): string {
  return lines.map(line => clip(line, FAILURE_CHARS)).join('\n')
}

/**
 * Say why a tool stopped, from its output: the first errors that it printed, or its last lines when it named none.
 * @param result - the command's result.
 * @returns the lines.
 */
export function buildFailure(result: CommandResult): string {
  const errors = printedErrors(result)
  return clipLines(errors.length > 0 ? errors : printedLines(result).slice(-FAILURE_LINES))
}
