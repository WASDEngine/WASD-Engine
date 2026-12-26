/**
 * Moves commands to another shell when the one in use does not work on this computer, such as a Windows PowerShell
 * whose own assemblies no longer load. A shell is checked only after a failure that may be its own, and it counts as
 * broken only when another shell passes the same check under the same settings.
 * @see [A PowerShell that does not work](../README.md#a-powershell-that-does-not-work)
 * @module @deepseek-ai/dsh-pwsh-local/wasdengine-shell-fallback
 */

import { win32 } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {
  ShellExecSpec, ShellExecution, ShellProgram, ShellReplacement, ShellRunResult, ShellSandboxInfo,
} from '@deepseek-ai/dsh-shell'
import { installedPwshPaths } from './resolve.ts'

/** A resolved command together with the shell that runs it. */
export interface ShellInvocation extends ShellExecSpec {
  readonly shell: ShellProgram
}

/** What the fallback needs from the executor that owns it. */
export interface ShellSource {
  /** The shell the executor uses while it works. */
  preferred(): ShellProgram
  /** The shells it may use instead, in order of preference; every call looks them up again. */
  alternatives(): readonly ShellProgram[]
  /** Run one command in its shell. */
  run(spec: ShellInvocation): Promise<ShellExecution>
  /** Whether the shell of a settled command could not be started. */
  failedToStart(execution: ShellExecution): boolean
}

/** Code of a command that cmd.exe cannot run as it was written; the command has not run. */
export const SHELL_UNSUPPORTED_COMMAND = 'SHELL_UNSUPPORTED_COMMAND'

/** What a working shell prints for its check command. */
const CHECK_OUTPUT = 'wasd-shell-works'

/** Environment variable that hands cmd.exe its command line. */
const CMD_COMMAND_ENV = 'WASD_CMD_COMMAND'

/** Characters in the longest command line that cmd.exe runs. */
const CMD_LINE_LIMIT = 8191

/**
 * List the shells that can run commands on a Windows computer.
 * @param env - the environment to probe; defaults to the process environment.
 * @returns the installed PowerShells in resolution order, then the cmd.exe of the Windows folder.
 */
export function windowsShells(env: NodeJS.ProcessEnv = process.env): ShellProgram[] {
  return [
    ...installedPwshPaths(env).map((executable): ShellProgram => ({ dialect: 'pwsh', executable })),
    { dialect: 'cmd', executable: win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe') },
  ]
}

/** The arguments that make cmd.exe run the quoted command line after them, and nothing the user configured. */
function cmdLinePrefix(executable: string): string[] {
  return [executable, '/d', '/v:off', '/s', '/c']
}

/**
 * Build the arguments that make cmd.exe run the command line which {@link shellInvocation} put in the environment.
 *
 * The command line cannot be an argument itself: whatever starts the process, the sandbox runner included, writes a
 * quote inside an argument as `\"`, which cmd.exe does not understand. So an outer cmd.exe inserts it by delayed
 * expansion, which comes after cmd.exe has looked for quotes and operators and therefore changes nothing in it, and an
 * inner one runs it as `cmd /s /c "<command line>"`. The outer one also switches the console to UTF-8, the encoding
 * the output is read in, with the chcp beside it: cmd.exe would look for a mere `chcp` in the working directory first.
 * @param executable - the cmd.exe to run.
 * @returns the argv.
 */
export function cmdArgv(executable: string): string[] {
  const chcp = win32.join(win32.dirname(executable), 'chcp.com')
  return [
    executable, '/d', '/v:on', '/c', chcp, '65001', '>nul', '2>nul', '&',
    ...cmdLinePrefix(executable), `!${CMD_COMMAND_ENV}!`,
  ]
}

/**
 * Bind a command to a shell.
 * @param shell - the shell that is to run the command.
 * @param spec - the resolved command.
 * @returns the invocation, for cmd.exe with the command line in the environment.
 * @throws HarnessError with {@link SHELL_UNSUPPORTED_COMMAND} when cmd.exe would run only a part of the command, or run
 *   it in another directory.
 */
export function shellInvocation(shell: ShellProgram, spec: ShellExecSpec): ShellInvocation {
  if (shell.dialect !== 'cmd') return { ...spec, shell }
  const command = spec.command.trim()
  if (/[\r\n]/u.test(command)) {
    throw new HarnessError(
      'cmd.exe runs one command line, and this command has several lines; join them with && or &, or save them as a script file and run that',
      SHELL_UNSUPPORTED_COMMAND,
    )
  }
  const quoted = `"${command}"`
  const { length } = [...cmdLinePrefix(shell.executable), quoted].join(' ')
  if (length > CMD_LINE_LIMIT) {
    throw new HarnessError(
      `cmd.exe runs command lines of at most ${CMD_LINE_LIMIT} characters, and this one has ${length}; save it as a script file and run that`,
      SHELL_UNSUPPORTED_COMMAND,
    )
  }
  if (/^[\\/]{2}/u.test(spec.workdir)) {
    throw new HarnessError(
      `cmd.exe cannot work in the network folder ${spec.workdir}; use a working directory on a drive`, SHELL_UNSUPPORTED_COMMAND,
    )
  }
  return { ...spec, shell, env: { ...spec.env, [CMD_COMMAND_ENV]: quoted } }
}

/** A command that needs nothing but the shell and the commands that come with it. */
function checkCommand({ dialect }: ShellProgram): string {
  if (dialect === 'cmd') return `echo ${CHECK_OUTPUT}`
  return `$ErrorActionPreference = 'Stop'; $null = Get-Location; Write-Output '${CHECK_OUTPUT}'`
}

/** A shell under one sandbox mode; a shell that works in one mode may still fail in a stricter one. */
function underPolicy({ executable }: ShellProgram, { sandboxPolicy }: ShellExecSpec): string {
  return `${sandboxPolicy?.mode ?? 'unconfined'} ${executable}`
}

/** Sandbox facts of a command that its shell failed, so neither the sandbox nor the sandbox runner did. */
function shellFailureFacts({ mode, enforcement }: ShellSandboxInfo): ShellSandboxInfo {
  return { mode, denied: false, ...enforcement === undefined ? {} : { enforcement } }
}

/** Add the change of shell that a command revealed to its result. */
function withReplacement(result: ShellRunResult, replacement: ShellReplacement | undefined): ShellRunResult {
  if (replacement === undefined) return result
  return { ...result, replacement, ...result.sandbox === undefined ? {} : { sandbox: shellFailureFacts(result.sandbox) } }
}

/** Runs commands in the first of several shells that works. */
export class ShellFallback {
  /** Executables that failed the check which another shell passed. */
  private readonly broken = new Set<string>()
  /** Shells that ran a command without errors, by sandbox mode; a later failure there is the command's own. */
  private readonly proven = new Set<string>()

  /** @param source - the shells of the executor and its way to run one. */
  constructor(private readonly source: ShellSource) {}

  /** The shell that runs the next command. */
  get current(): ShellProgram {
    const preferred = this.source.preferred()
    if (!this.broken.has(preferred.executable)) return preferred
    return this.source.alternatives().find(({ executable }) => !this.broken.has(executable)) ?? preferred
  }

  /**
   * Run one command in the current shell. After a failure that may be the shell's own, the execution settles only once
   * the shell was checked, and it reports the replacement of a shell that does not work. The command never runs again.
   * @param spec - the resolved command.
   * @returns the execution, whose `result()` and `done` carry the replacement.
   */
  async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    const shell = this.current
    const execution = await this.source.run(shellInvocation(shell, spec))
    const read = execution.result.bind(execution)
    const done = execution.done.then(async () => {
      const replacement = this.isSuspect(shell, spec, execution) ? await this.replace(shell, spec) : undefined
      if (replacement === undefined) return
      execution.replacement = replacement
      if (execution.sandbox !== undefined) execution.sandbox = shellFailureFacts(execution.sandbox)
    })
    let reported: Promise<ShellRunResult> | undefined
    const result = (): Promise<ShellRunResult> => {
      reported ??= done.then(read).then(settled => withReplacement(settled, execution.replacement))
      return reported
    }
    return Object.assign(execution, { done, result })
  }

  /** Whether a command may have failed because of its shell. A shell that ran one without errors works from then on. */
  private isSuspect(shell: ShellProgram, spec: ShellExecSpec, execution: ShellExecution): boolean {
    if (this.source.failedToStart(execution) || execution.sandbox?.runnerFailed === true) return true
    const candidate = underPolicy(shell, spec)
    if (execution.exitCode === 0 && execution.observed.stderr.readFrom(0).text === '') this.proven.add(candidate)
    return execution.status === 'completed' && !this.proven.has(candidate)
  }

  /** The change of shell that a failed command has to report, or undefined when its shell is not to blame. */
  private async replace(failed: ShellProgram, spec: ShellExecSpec): Promise<ShellReplacement | undefined> {
    if (spec.signal?.aborted === true) return undefined
    if (!this.broken.has(failed.executable) && !await this.findsBetterShell(failed, spec)) return undefined
    return { failed, active: this.current }
  }

  /** Check a shell and, when it fails, the others in turn; the ones that failed are broken once another one passes. */
  private async findsBetterShell(suspect: ShellProgram, spec: ShellExecSpec): Promise<boolean> {
    const others = this.source.alternatives()
      .filter(({ executable }) => executable !== suspect.executable && !this.broken.has(executable))
    if (others.length === 0) return false
    const failed: string[] = []
    for (const shell of [suspect, ...others]) {
      const verdict = await this.check(shell, spec)
      if (verdict === 'unknown') return false
      if (verdict === 'works') {
        this.proven.add(underPolicy(shell, spec))
        for (const executable of failed) this.broken.add(executable)
        return failed.length > 0
      }
      failed.push(shell.executable)
    }
    return false
  }

  /** Run the check command in a shell under the settings of the command that failed. */
  private async check(shell: ShellProgram, spec: ShellExecSpec): Promise<'works' | 'fails' | 'unknown'> {
    try {
      const execution = await this.source.run(
        shellInvocation(shell, { ...spec, command: checkCommand(shell), stdin: undefined, onExpiry: 'kill' }),
      )
      const { exitCode, stdout } = await execution.result()
      // A check that ran out of time or was cancelled says nothing about the shell.
      if (execution.status !== 'completed') return 'unknown'
      return exitCode === 0 && stdout.text.includes(CHECK_OUTPUT) ? 'works' : 'fails'
    } catch (_startFailure: unknown) {
      // A shell that cannot be started fails its check, unless the caller gave up in the meantime.
      return spec.signal?.aborted === true ? 'unknown' : 'fails'
    }
  }
}
