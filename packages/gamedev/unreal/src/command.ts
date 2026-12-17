/**
 * One command of Unreal's or Apple's developer tools that runs to its end with its output collected, such as a build.
 * @module @deepseek-ai/dsh-unreal/src/command
 */
import type { SubprocessOutcome, SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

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
 * @returns how it ended and what it printed.
 * @throws the signal's reason once the signal aborted, and the subprocess service's error when the program cannot start.
 */
export async function runCommand(host: CommandHost, command: Command): Promise<CommandResult> {
  const deadline = AbortSignal.timeout(command.timeoutMs)
  const output = { maxBytes: host.outputBytes }
  const handle = host.subprocess.spawn({
    argv: command.argv,
    cwd: command.cwd,
    stdio: { stdin: 'ignore', stdout: output, stderr: output },
    graceMs: host.graceMs,
    signal: AbortSignal.any([command.signal, deadline]),
    // The Desktop Host runs as Node inside Electron, which no program of Unreal's may take over.
    env: { ...command.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const outcome = await handle.done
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
