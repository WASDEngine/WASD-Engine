/**
 * Reading Unreal's printed log, which holds every message of a run: the errors and crashes in it, and the lines that
 * say why a run ended.
 * @module @deepseek-ai/dsh-unreal/src/log
 */
import type { EngineOutputLine } from '@deepseek-ai/dsh-godot'

/** Most functions of a crash's or a failed check's call stack that a report keeps. */
const STACK_FUNCTIONS = 12

/** What Unreal logs before a crash, and before a check that failed while the program goes on. */
const CRASH = '=== Critical error: ==='
const ENSURE = '=== Handled ensure: ==='

/** What Unreal logs before an error with which it ends itself. */
const ENDED = 'appError called: '

/** What Unreal logs after that error on Windows: the last error of the system, which need not have to do with it. */
const SYSTEM_ERROR = 'Windows GetLastError: '

/** The start of a message: the time and frame, which the first messages of a run lack, the category, and the severity. */
const MESSAGE = /^(?:\[[\d.:-]+\]\[\s*\d+\](\w+)|(Log[A-Z]\w*)): (?:(Fatal|Error|Warning|Display|Verbose|VeryVerbose): )?(.*)$/u

/**
 * The function in a line of a call stack: `0x196f5cd8 libUnrealEditor-Engine.dylib!UWorld::InitWorld()   [UnknownFile])`,
 * or `0x196f5cd8 UnknownFunction []` outside every library. Where each line is a message of its own, as for every crash
 * on Windows, `[Callstack] ` stands before it.
 */
const STACK_LINE = /^(?:\[Callstack\] )?0x[0-9a-f]+ (?:[^!]+!)?(.+?)(?:\s+\[[^\]]*\]?\)?)?$/u

/** One message of the log, of one or more lines. */
interface LogMessage {
  readonly category: string
  readonly severity: string | undefined
  readonly lines: string[]
}

/** A crash or a failed check, whose reason and call stack follow its heading, in the same message or in later ones. */
interface Failure {
  readonly category: string
  readonly reason: string[]
  readonly functions: string[]
}

/** The messages of a log; lines before the first one belong to none. */
function messagesOf(text: string): LogMessage[] {
  const messages: LogMessage[] = []
  for (const line of text.split(/\r?\n/u)) {
    const start = MESSAGE.exec(line)
    if (start === null) messages.at(-1)?.lines.push(line.trimEnd())
    else messages.push({ category: (start[1] ?? start[2]) as string, severity: start[3], lines: [(start[4] as string).trimEnd()] })
  }
  return messages
}

/** Say a crash or a failed check: its reason in one line, and the functions that were running. */
function describeFailure({ reason, functions }: Omit<Failure, 'category'>): string {
  return [reason.filter(line => line !== 'Stack:').join(' '), ...functions.slice(0, STACK_FUNCTIONS).map(name => `  in ${name}`)].join('\n')
}

/**
 * The errors in Unreal's printed log, with a crash and each failed check as one error of its reason and the functions
 * that were running. Of a crash with which Unreal ended itself, the error it logged before is the reason: a Mac ends by
 * an invalid access to memory, and the crash names that. Of a process that was ended while it crashed, that error can be
 * all that it logged.
 * @param text - the log as the process printed it.
 * @returns the errors, oldest first, and the one that ended the process last.
 */
export function parseErrors(text: string): EngineOutputLine[] {
  const errors: (string | Failure)[] = []
  let ended: string[] | undefined
  let crash: Failure | undefined
  let failure: Failure | undefined
  for (const { category, severity, lines } of messagesOf(text)) {
    const body = lines.filter(line => line.trim() !== '')
    const error = severity === 'Error' || severity === 'Fatal'
    if (body[0] === CRASH || body[0] === ENSURE) {
      failure = { category, reason: body.slice(1), functions: [] }
      if (body[0] === CRASH) crash = failure
      else if (error) errors.push(failure)
      continue
    }
    const own = failure?.category === category ? failure : undefined
    const functions = body.flatMap(line => STACK_LINE.exec(line)?.[1] ?? [])
    if (own !== undefined && functions.length > 0) own.functions.push(...functions)
    else if (error && own?.functions.length === 0) own.reason.push(...body)
    else if (error && body[0]?.startsWith(ENDED) === true) ended ??= [body[0].slice(ENDED.length), ...body.slice(1)]
    else if (error && body[0]?.startsWith(SYSTEM_ERROR) === false) errors.push(body.join('\n'))
  }
  const messages = errors.map(told => typeof told === 'string' ? told : describeFailure(told))
  const reason = ended ?? crash?.reason
  if (reason !== undefined) messages.push(`The process crashed: ${describeFailure({ functions: [], ...crash, reason })}`)
  return messages.map(message => ({ level: 'error', message }))
}

/**
 * Quote what a run's printed log says about its end: the last errors that fit, or the last lines when it has no error.
 * Of a last error that is longer than the quote, its start says what happened.
 * @param text - the log as the process printed it.
 * @param count - most lines.
 * @returns the lines.
 */
export function failureLines(text: string, count: number): string {
  const errors = parseErrors(text).map(error => error.message.split('\n')).reverse()
  const [last, ...earlier] = errors
  if (last === undefined) return text.split(/\r?\n/u).map(line => line.trimEnd()).filter(line => line !== '').slice(-count).join('\n')
  const lines = last.slice(0, count)
  for (const error of earlier) {
    if (lines.length + error.length > count) break
    lines.unshift(...error)
  }
  return lines.join('\n')
}
