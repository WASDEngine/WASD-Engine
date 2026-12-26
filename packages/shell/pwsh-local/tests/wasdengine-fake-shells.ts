/**
 * Shell scripts that stand in for PowerShell and cmd.exe, so that tests of the change of shell run real processes on
 * macOS and Linux. Each one takes its command the way the real shell does, logs it, and runs it as POSIX shell text.
 */

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENCODING_PREAMBLE, PwshLocalExecutor } from '@deepseek-ai/dsh-pwsh-local'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'

/** What a Windows PowerShell prints when its own assemblies do not load. */
export const ASSEMBLY_ERROR = "Could not load file or assembly 'Microsoft.PowerShell.Security, Version=3.0.0.0'"

/** The commands that check a shell, as the scripts log them. */
export const PWSH_CHECK = "$ErrorActionPreference = 'Stop'; $null = Get-Location; Write-Output 'wasd-shell-works'"
export const CMD_CHECK = 'echo wasd-shell-works'

/** Creates the scripts in a folder of their own and reads what they logged. */
export class FakeShells {
  readonly dir = mkdtempSync(join(tmpdir(), 'dsh-fake-shells-'))
  private readonly logFile = join(this.dir, 'log')

  /**
   * A PowerShell that works.
   * @param name - file name and log name.
   * @param onCheck - what it does with the check command.
   */
  pwsh(name = 'pwsh', onCheck = 'echo wasd-shell-works'): ShellProgram {
    return this.pwshScript(name, `case "$command" in *wasd-shell-works*) ${onCheck} ;; *) eval "$command" ;; esac`)
  }

  /**
   * A PowerShell that prints an error and exits instead of running anything.
   * @param name - file name and log name.
   * @param error - the error on stderr.
   */
  brokenPwsh(name = 'broken-pwsh', error = ASSEMBLY_ERROR): ShellProgram {
    return this.pwshScript(name, `printf '%s\\n' "${error}" >&2\nexit 1`)
  }

  /**
   * A cmd.exe, which finds its quoted command line in the environment.
   * @param name - file name and log name.
   */
  cmd(name = 'cmd'): ShellProgram {
    return this.script('cmd', name, [
      '[ "$last" = "!WASD_CMD_COMMAND!" ] || exit 64',
      'command=${WASD_CMD_COMMAND#\\"}',
      'command=${command%\\"}',
      'log',
      'eval "$command"',
    ])
  }

  /** The commands that ran so far, each as `<name>: <command>`. */
  log(): string[] {
    return existsSync(this.logFile) ? readFileSync(this.logFile, 'utf8').trimEnd().split('\n') : []
  }

  /** Delete the scripts and the log. */
  remove(): void {
    rmSync(this.dir, { recursive: true, force: true })
  }

  private pwshScript(name: string, body: string): ShellProgram {
    return this.script('pwsh', name, [`command=$(printf %s "$last" | cut -c${ENCODING_PREAMBLE.length + 1}-)`, 'log', body])
  }

  private script(dialect: ShellProgram['dialect'], name: string, lines: readonly string[]): ShellProgram {
    const executable = join(this.dir, name)
    writeFileSync(executable, [
      '#!/bin/sh',
      `log() { printf '%s: %s\\n' '${name}' "$command" >> '${this.logFile}'; }`,
      'for last; do :; done',
      ...lines,
      '',
    ].join('\n'))
    chmodSync(executable, 0o755)
    return { dialect, executable }
  }
}

/** The local executor with other shells to change to than the ones of this computer. */
export class FakeShellExecutor extends PwshLocalExecutor {
  /** The shells that may replace the configured `pwshPath`. */
  others: readonly ShellProgram[] = []

  protected override alternativeShells(): readonly ShellProgram[] {
    return this.others
  }
}
