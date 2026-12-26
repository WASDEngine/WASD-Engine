/**
 * Keeps the `pwsh` tool true to the shell that runs its commands. On a computer where PowerShell does not work the
 * executor moves to cmd.exe, whose command language differs: the tool then describes cmd.exe, tells the model about the
 * change, and refuses a command that was written before it.
 * @see [When PowerShell does not work](../README.md#when-powershell-does-not-work)
 * @module @deepseek-ai/dsh-tool-pwsh/wasdengine-shell-change
 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ShellDialect, ShellProgram, ShellReplacement } from '@deepseek-ai/dsh-shell'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** Code of a call whose command was written for a shell that the tool no longer runs; the command has not run. */
export const SHELL_CHANGED = 'SHELL_CHANGED'

/** Code of a call whose shell could not be started and was replaced. */
export const SHELL_REPLACED = 'SHELL_REPLACED'

const SHELL_NAMES: Readonly<Record<ShellDialect, string>> = { bash: 'bash', pwsh: 'PowerShell', cmd: 'cmd.exe' }

/** Texts of the tool that depend on the command language. */
export interface CmdToolTexts {
  /** The tool's description. */
  readonly tool: string
  /** Description of the `command` parameter. */
  readonly command: string
  /** Description of the `description` parameter, whose examples are commands. */
  readonly summary: string
}

/**
 * The command language of an executor's shell.
 * @param program - the executor's shell; an executor of this tool that does not name one runs PowerShell.
 * @returns the dialect a command must be written in.
 */
export function commandDialect(program: ShellProgram | undefined): ShellDialect {
  return program?.dialect ?? 'pwsh'
}

/**
 * The tool's texts while cmd.exe runs its commands.
 * @param windowsSandbox - whether commands run in the Windows sandbox.
 * @returns the texts that replace the ones for PowerShell.
 */
export function cmdToolTexts(windowsSandbox: boolean): CmdToolTexts {
  const base = 'Execute a command line in cmd.exe and return its stdout/stderr. '
    + 'PowerShell does not work on this computer, so write cmd.exe syntax: PowerShell cmdlets and syntax fail here. '
    + 'Each call runs one command line in a fresh cmd.exe process: join commands with `&&` or `&`, write `%i` instead of `%%i` in `for` loops, '
    + 'and save longer work as a script file and run that. Pass `workdir` instead of using `cd`. '
    + 'Paths use native Windows form (`C:\\...`), in double quotes when they contain spaces; read environment variables with `%NAME%`. '
    + 'Managed `%DSH_*%` variables expose current harness environment facts. '
    + 'Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. '
    + 'A force-killed command settles as `[exit code: 1]` without a signal marker — treat it as an interruption, not a command failure. '
    + 'Provide `description` before `command` in the arguments. '
    + 'Before any delete or move, verify that the resolved absolute target path is the intended one; never run it against a computed path you have not checked. '
    + 'Commands may run under a file sandbox; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]`, a policy denial: do not retry another way.'
  const sandbox = ' Under the Windows sandbox, programs cannot open named pipes, so a command that captures another '
    + 'program\'s output through piped stdio (Node.js `child_process.spawn`/`exec` with the default '
    + '`stdio: \'pipe\'`) fails with EPERM, while `stdio: \'inherit\'` and `stdio: \'ignore\'` spawns '
    + 'work and cmd.exe\'s own pipes are unaffected. That EPERM is the documented boundary: '
    + 'do not retry the command another way — escalate the exact command once or restructure it to '
    + 'avoid capturing output.'
  return {
    tool: windowsSandbox ? base + sandbox : base,
    command: 'The cmd.exe command line to execute.',
    summary: 'Clear, concise description of what this command does in active voice, '
      + '5-10 words (shown in the UI). Examples: "dir" → "List files in current directory"; '
      + '"git status" → "Show working tree status"; "tasklist" → "List running processes".',
  }
}

/** How the model has to write a command for a shell. */
function writtenFor(dialect: ShellDialect): string {
  return dialect === 'cmd' ? 'a cmd.exe command line' : `a ${SHELL_NAMES[dialect]} command`
}

/**
 * Refuse a command that was written for another shell than the one that would run it, because the same words can do
 * something else there.
 * @param program - the executor's shell.
 * @param described - the dialect that the called definition describes.
 * @throws HarnessError with {@link SHELL_CHANGED} when they differ.
 */
export function assertDescribedShell(program: ShellProgram | undefined, described: ShellDialect): void {
  const current = commandDialect(program)
  if (current === described) return
  throw new HarnessError(
    `This tool changed from ${SHELL_NAMES[described]} to ${SHELL_NAMES[current]} after this call was made, so the command has not run. `
    + `Send it again as ${writtenFor(current)}.`,
    SHELL_CHANGED,
  )
}

/**
 * Tell the model that the shell which was given its command does not work and which shell runs the next one.
 * @param replacement - the change that the executor reported.
 * @returns the notice.
 */
export function replacementNotice(replacement: ShellReplacement): string {
  const { failed, active } = replacement
  const sameLanguage = failed.dialect === active.dialect
  const name = ({ dialect, executable }: ShellProgram): string => sameLanguage ? executable : SHELL_NAMES[dialect]
  return `${name(failed)} does not work on this computer: it failed a simple check that ${name(active)} passed. `
    + 'This command did not run, or only in part. '
    + `This tool now runs ${name(active)}; send the command again${sameLanguage ? '' : ` as ${writtenFor(active.dialect)}`}.`
    + (active.dialect === 'cmd' ? ' If the user installs PowerShell 7, this tool uses it.' : '')
}

/**
 * Register the tool for the shell that runs its commands, and again once the executor runs one with another command
 * language. That waits until a turn starts or a step ends: a model step only accepts the definition it declared, so a
 * change in between would make the step's remaining calls fail as calls of an unknown tool.
 * @param ctx - the tool plugin's context, which owns the registration.
 * @param define - builds the definition for a command language.
 * @returns the disposer that removes the registration.
 */
export function registerForShell(ctx: Context, define: (dialect: ShellDialect) => ToolDefinition): () => void {
  let dialect = commandDialect(ctx.shell.program)
  let unregister = ctx.tools.register(define(dialect))
  const stopFollowing = ctx.on('session/event', (_session, event) => {
    if (event.type !== 'turn/start' && event.type !== 'step/end') return
    const current = commandDialect(ctx.shell.program)
    if (current === dialect) return
    unregister()
    dialect = current
    unregister = ctx.tools.register(define(dialect))
  })
  return () => {
    stopFollowing()
    unregister()
  }
}
