/**
 * One Godot command that runs to its end with its output collected: the import step, the script check, and the Web
 * export.
 * @module @deepseek-ai/dsh-godot/src/command
 */
import type { SubprocessOutcome, SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { formatSeconds } from './output.ts'

/** Parameters of one Godot command. */
export interface GodotCommandOptions {
  /** Host subprocess service. */
  readonly subprocess: SubprocessRuntime
  /** Complete command line, launcher included. */
  readonly argv: readonly string[]
  /** Working directory: the project folder. */
  readonly cwd: string
  /** Deadline of the command. */
  readonly timeoutMs: number
  /**
   * Longest time in which the command may print nothing before it is stopped, counted in looks at its output at most
   * {@link OUTPUT_CHECK_MS} apart, so that the time in which the computer sleeps does not count. Absent for a command
   * that may work silently until its deadline.
   */
  readonly silenceMs?: number
  /** Subprocess termination grace. */
  readonly graceMs: number
  /** Collected bytes kept per output stream. */
  readonly outputBytes: number
  /** Cancellation; it stops the command. */
  readonly signal: AbortSignal
  /** Environment entries the process gets on top of the Host's environment. */
  readonly env?: Readonly<Record<string, string>>
}

/** How a Godot command ended. */
export interface GodotCommandOutcome {
  /** Exit code and signal of the process. */
  readonly exit: SubprocessOutcome
  /** The command reached its deadline, or printed nothing for `silenceMs`, and was stopped; false after cancellation. */
  readonly timedOut: boolean
  /** It was stopped for its silence, before its deadline. */
  readonly stalled: boolean
  /** Collected stdout. */
  readonly stdout: string
  /** Collected stderr. */
  readonly stderr: string
  /**
   * Milliseconds in which the process printed nothing before it ended, or before its deadline or cancellation stopped
   * it: since its last output, or since it started when it printed nothing, measured to {@link OUTPUT_CHECK_MS}.
   */
  readonly silentMs: number
}

/** Milliseconds between two looks at a command's output, which time its last output. */
const OUTPUT_CHECK_MS = 1000

/**
 * Say which limit stopped a command.
 * @param outcome - how the command ended, with `timedOut`.
 * @param timeoutMs - the command's deadline.
 * @returns `did not finish within <seconds>` or `printed nothing for <seconds> and was stopped`, to follow the command's name.
 */
export function describeTimeout(outcome: GodotCommandOutcome, timeoutMs: number): string {
  return outcome.stalled
    ? `printed nothing for ${formatSeconds(outcome.silentMs)} and was stopped`
    : `did not finish within ${formatSeconds(timeoutMs)}`
}

/**
 * Run a Godot command until it ends, its deadline passes, it printed nothing for `silenceMs`, or the signal aborts. The
 * process does not inherit `ELECTRON_RUN_AS_NODE`, which the Desktop Host runs with.
 * @param options - command line and limits.
 * @returns how the command ended, its collected output, and how long it printed nothing before it ended.
 * @throws the subprocess service's error when the process cannot start.
 */
export async function runGodotCommand(options: GodotCommandOptions): Promise<GodotCommandOutcome> {
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const silence = new AbortController()
  const stop = AbortSignal.any([options.signal, timeout, silence.signal])
  const handle = options.subprocess.spawn({
    argv: [...options.argv],
    cwd: options.cwd,
    stdio: { stdin: 'ignore', stdout: { maxBytes: options.outputBytes }, stderr: { maxBytes: options.outputBytes } },
    graceMs: options.graceMs,
    signal: stop,
    env: { ...options.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const readers = [handle.collected.stdout, handle.collected.stderr] as SubprocessOutputReader[]
  const offsets = readers.map(() => 0)
  let outputAt = Date.now()
  let quietMs = 0
  const look = (): void => {
    readers.forEach((reader, index) => {
      const next = reader.readFrom(offsets[index] as number).nextOffset
      if (next === offsets[index]) return
      offsets[index] = next
      outputAt = Date.now()
      quietMs = 0
    })
  }
  // The silence ends where the command ends or is stopped; output while a stopped process exits does not count.
  let end: number | undefined
  const close = (): void => {
    if (end !== undefined) return
    look()
    end = Date.now()
  }
  stop.addEventListener('abort', close, { once: true })
  const checkMs = Math.min(OUTPUT_CHECK_MS, options.silenceMs ?? OUTPUT_CHECK_MS)
  const timer = setInterval(() => {
    quietMs += checkMs
    look()
    if (options.silenceMs !== undefined && quietMs >= options.silenceMs) silence.abort()
  }, checkMs)
  let exit: SubprocessOutcome
  try {
    exit = await handle.done
  } finally {
    clearInterval(timer)
    stop.removeEventListener('abort', close)
  }
  close()
  return {
    exit,
    timedOut: !options.signal.aborted && (timeout.aborted || silence.signal.aborted),
    stalled: !options.signal.aborted && silence.signal.aborted,
    stdout: (readers[0] as SubprocessOutputReader).readFrom(0).text,
    stderr: (readers[1] as SubprocessOutputReader).readFrom(0).text,
    silentMs: Math.max(0, (end as number) - outputAt),
  }
}
