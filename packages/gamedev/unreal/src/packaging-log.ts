/**
 * The logs of Unreal's packaging tool, AutomationTool: the exception that ended the tool, whose message alone it prints,
 * and the copies of the logs of failed packagings, since the folder in which a game comes together goes with them.
 * @module @deepseek-ai/dsh-unreal/src/packaging-log
 */
import { randomBytes } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { cp, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { text } from 'node:stream/consumers'
import { buildFailure, clipLines, printedErrors, type CommandResult } from './command.ts'
import { exists, listFolder, removeUnneeded } from './files.ts'

/** The tool's own log. The programs that it starts, such as the editor that cooks a game, log to files beside it. */
const LOG_FILE = 'Log.txt'

/** The same log for programs, several times as large. */
const LOG_FOR_PROGRAMS = 'Log.json'

/**
 * The exception that ended the tool, as its log holds it: after the message, which the tool also prints, the details up to
 * a line of `=`. A tool that this one started prints the first of these lines too, but no details.
 */
const EXCEPTION = /^\(see .+ for full exception trace\)\n\n([\s\S]+?)\n={78}$/gmu

/** A line of an exception's stack trace, at whose end the exception around it may follow without a line break. */
const STACK_LINE = /^(?: {3}at |--- End of stack trace ).*?(?<around>Wrapped by .*)?$/u

/**
 * Most lines of an exception that a failure quotes: the first ones, which say what is wrong, such as the files that Unreal
 * refuses, and the last ones, which may say what to do.
 */
const FIRST_LINES = 14
const LAST_LINES = 6

/** Most failed packagings whose logs stay. */
const KEPT = 5

/** The start of the name of a folder with such logs: when the packaging failed. */
const KEPT_NAME = /^\d{4}-\d\d-\d\dT/u

/** The messages of the exception that ended the tool and of those around it, the innermost first; undefined for none. */
function endingException(log: string): string[] | undefined {
  const details = [...log.replaceAll('\r\n', '\n').matchAll(EXCEPTION)].at(-1)?.[1]
  return details?.split('\n').flatMap((line) => {
    const stack = STACK_LINE.exec(line)
    return stack === null ? line : stack.groups?.around ?? []
  }).filter(line => line.trim() !== '')
}

/** The first and the last lines, with a note of how many are missing between them, which takes the place of at least two. */
function shorten(lines: readonly string[]): readonly string[] {
  const more = lines.length - FIRST_LINES - LAST_LINES
  return more <= 1 ? lines : [...lines.slice(0, FIRST_LINES), `… (${more} more lines)`, ...lines.slice(-LAST_LINES)]
}

/** The text at the end of a file, of at most so many bytes. */
async function readEnd(path: string, maxBytes: number): Promise<string> {
  const { size } = await stat(path)
  return await text(createReadStream(path, { start: Math.max(0, size - maxBytes) }))
}

/**
 * Say why the tool stopped: the exception that ended it, then the errors that it and the programs it started printed
 * before. A failed cook needs both, since the exception says only that the editor ended.
 * @param result - how the tool ended and what it printed.
 * @param logs - the absolute folder that it logged to.
 * @param maxBytes - most bytes to read of its log, from the end.
 * @returns the lines; those of {@link buildFailure} where the log holds no such exception.
 */
export async function packagingFailure(result: CommandResult, logs: string, maxBytes: number): Promise<string> {
  // The failure counts, also of a tool whose log is missing or cannot be read.
  const exception = endingException(await readEnd(join(logs, LOG_FILE), maxBytes).catch((_unread: unknown) => ''))
  if (exception === undefined) return buildFailure(result)
  const errors = printedErrors(result).filter(error => !exception.some(line => line.includes(error)))
  return clipLines([...shorten(exception), ...errors.length === 0 ? [] : ['Errors that Unreal printed before that:', ...errors]])
}

/**
 * Keep the logs of a packaging that failed, and delete those of older ones.
 * @param logs - the absolute folder that the tool logged to.
 * @param folder - the absolute folder that keeps the logs of each such packaging in a folder of its own.
 * @param project - the project's name.
 * @returns the tool's log in the copy; undefined when it wrote none, and when no copy could be made.
 */
export async function keepLogs(logs: string, folder: string, project: string): Promise<string | undefined> {
  if (!await exists(join(logs, LOG_FILE), 'file')) return undefined
  // The time comes first, so that the names are in the order of the failures.
  const kept = join(folder, `${new Date().toISOString().replaceAll(':', '-')}-${project}-${randomBytes(3).toString('hex')}`)
  try {
    // A copy, since Windows moves no folder while a program, such as a virus scanner, holds a file in it.
    await cp(logs, kept, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: path => basename(path) !== LOG_FOR_PROGRAMS })
  } catch (_uncopied) {
    // A full disk, which may be what ended the packaging too: its failure counts, with or without a log that stays.
    await removeUnneeded(kept)
    return undefined
  }
  const names = (await listFolder(folder)).map(({ name }) => name).filter(name => KEPT_NAME.test(name))
  for (const name of names.slice(0, -KEPT)) await removeUnneeded(join(folder, name))
  return join(kept, LOG_FILE)
}
