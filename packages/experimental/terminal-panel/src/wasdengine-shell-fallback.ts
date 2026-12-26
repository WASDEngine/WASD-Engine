/**
 * Opening a terminal on a computer where a preferred shell does not work, such as a Windows PowerShell that exits
 * before its first prompt: which shells are left, and what a shell that exited reports.
 * @module @deepseek-ai/dsh-terminal-panel/wasdengine-shell-fallback
 */

import type { WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'
import { TerminalError } from '@deepseek-ai/dsh-terminal'
import type { PanelTerminal } from './session.ts'

/** Lines of the screen that a failed startup quotes, which hold the shell's own error. */
const QUOTED_LINES = 12

/**
 * Describe a shell that exited by itself before it reached its prompt.
 * @param terminal - the terminal whose shell exited, still open.
 * @param maxBytes - bound of the quoted screen text.
 * @returns the error, with code `STARTUP_EXITED` and what the shell printed last.
 * @throws AgentTerminalError when the terminal was closed, which ends its shell too.
 */
export async function shellExited(terminal: PanelTerminal, maxBytes: number): Promise<TerminalError> {
  await terminal.drain()
  const screen = terminal.read({ offset: 0, count: QUOTED_LINES, maxBytes }).text.trim()
  return new TerminalError(`The terminal shell exited during startup${screen === '' ? '' : `: ${screen}`}`, 'STARTUP_EXITED')
}

/**
 * The shells for a new terminal, given the shell that runs the Agent's commands. The executor of those commands moves
 * to cmd.exe only after it found that PowerShell does not work, which a terminal cannot always tell: Windows reports
 * no prompt, so a PowerShell that dies shortly after it printed its error looks ready.
 * @param preferred - names of the preferred shells.
 * @param program - the shell that runs the Agent's commands, when known.
 * @returns cmd.exe once the commands run in it, otherwise the preferred shells.
 */
export function terminalShells(preferred: readonly string[], program: ShellProgram | undefined): readonly string[] {
  return program?.dialect === 'cmd' ? ['cmd'] : preferred
}

/**
 * Leave out a preferred shell that does not start.
 * @param preferred - names of the preferred shells.
 * @param shell - the shell that did not start.
 * @returns the other preferred shells, or undefined when it was none of them but the environment's default shell.
 */
export function withoutShell(preferred: readonly string[], shell: WebTerminalInfo['shell']): readonly string[] | undefined {
  const others = preferred.filter(name => shellName(name) !== shellName(shell.path))
  return others.length === preferred.length ? undefined : others
}

/** An executable's name as the terminal controller compares it with a preferred shell: without folder, case, and `.exe`. */
function shellName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase().replace(/\.exe$/u, '')
}
