/**
 * The shells of a Windows computer, without a sandbox and inside the real one: each of them replaces a PowerShell that
 * does not work, and cmd.exe then runs every command line as it was written.
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LocalSandboxProvider } from '@deepseek-ai/dsh-sandbox-local'
import { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ShellExecRequest, ShellProgram, ShellRunResult } from '@deepseek-ai/dsh-shell'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { SandboxPwshExecutor } from '../src/index.ts'
import { windowsShells } from '../../pwsh-local/src/wasdengine-shell-fallback.ts'

const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const CMD: ShellProgram = { dialect: 'cmd', executable: join(system32, 'cmd.exe') }

/** A program that, given the arguments of a PowerShell, prints an error and exits, as a damaged PowerShell does. */
const BROKEN: ShellProgram = { dialect: 'pwsh', executable: join(system32, 'whoami.exe') }

class ReplacingExecutor extends SandboxPwshExecutor {
  others: readonly ShellProgram[] = []

  protected override alternativeShells(): readonly ShellProgram[] {
    return this.others
  }
}

describe.skipIf(process.platform !== 'win32').each([
  { mode: 'danger-full-access', writesInside: true, writesOutside: true },
  { mode: 'workspace-write', writesInside: true, writesOutside: false },
  { mode: 'read-only', writesInside: false, writesOutside: false },
] as const)('a PowerShell that does not work, in the sandbox mode $mode', ({ mode, writesInside, writesOutside }) => {
  let root!: string
  let workspace!: string

  beforeAll(() => {
    // Beside the workspace, a sandboxed command may write nowhere under the profile.
    root = mkdtempSync(join(homedir(), 'dsh-cmd-e2e-'))
    workspace = join(root, 'Spiel & 日本')
    mkdirSync(workspace)
  })

  afterAll(() => { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) })

  /** An executor whose PowerShell does not work, with the shells it may use instead. */
  async function setup(...others: ShellProgram[]) {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(LocalSandboxProvider, {})
    await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: workspace })
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(ReplacingExecutor, { pwshPath: BROKEN.executable, cwd: workspace })
    const executor = ctx.shell as ReplacingExecutor
    executor.others = [BROKEN, ...others]
    const run = async (command: string, request: Partial<ShellExecRequest> = {}): Promise<ShellRunResult> =>
      (await executor.execute(executor.resolve({ command, ...request }))).result()
    return { executor, run }
  }

  /** The same, after its first command changed it to cmd.exe. */
  async function setupCmd() {
    const { executor, run } = await setup(CMD)
    expect((await run('Get-Location')).replacement).toEqual({ failed: BROKEN, active: CMD })
    return { executor, run }
  }

  it.each(windowsShells())('is replaced by $executable, which passes the check', async (shell) => {
    const { executor, run } = await setup(shell)
    const failed = await run('echo one')
    expect(failed.exitCode).not.toBe(0)
    expect(failed).toMatchObject({ stdout: { text: '' }, sandbox: { mode, denied: false }, replacement: { failed: BROKEN, active: shell } })
    expect(executor.program).toEqual(shell)
    // PowerShell starts in ConstrainedLanguage in the read-only sandbox, where setting the output encoding prints errors.
    expect(await run('echo two')).toMatchObject({ exitCode: 0, stdout: { text: 'two\r\n' } })
  })

  it.each([
    { command: 'echo "a & b"&& echo 100%', stdout: '"a & b"\r\n100%\r\n' },
    { command: 'for %i in (1 2) do @echo [%i]', stdout: '[1]\r\n[2]\r\n' },
    { command: 'echo %WASD_E2E%', stdout: 'from the environment\r\n' },
    { command: 'echo !WASD_E2E! ^^ ^& "^"', stdout: '!WASD_E2E! ^ & "^"\r\n' },
    { command: 'echo grüße 日本 🎮', stdout: 'grüße 日本 🎮\r\n' },
    { command: 'echo one|findstr one&& echo found|| echo missing', stdout: 'one\r\nfound\r\n' },
    { command: 'echo out& echo err>&2& exit 3', stdout: 'out\r\n', stderr: 'err\r\n', exitCode: 3 },
    { command: `"${process.execPath}" -p "JSON.stringify(process.argv.slice(1))" "C:\\Program Files\\x" "a & b" c^&d`, stdout: '["C:\\\\Program Files\\\\x","a & b","c&d"]\n' },
  ])('leaves the command line as it is: $command', async ({ command, stdout, stderr = '', exitCode = 0 }) => {
    const { run } = await setupCmd()
    expect(await run(command, { env: { WASD_E2E: 'from the environment' } }))
      .toMatchObject({ exitCode, stdout: { text: stdout }, stderr: { text: stderr } })
  })

  it.each([
    { kind: 'a built-in command', command: 'echo ', stdout: (text: string) => `${text}\r\n` },
    { kind: 'a program', command: `"${process.execPath}" -p "process.argv[1].length" `, stdout: (text: string) => `${text.length}\n` },
  ])('runs the longest command line that it accepts, with $kind', async ({ command, stdout }) => {
    const { run } = await setupCmd()
    const text = 'x'.repeat(8000 - command.length)
    expect(await run(command + text)).toMatchObject({ exitCode: 0, stdout: { text: stdout(text) }, stderr: { text: '' } })
    await expect(run(`${command}${text}x`)).rejects.toThrow('at most 8000 characters')
  })

  it('gives a command its input', async () => {
    const { run } = await setupCmd()
    expect(await run('findstr two', { stdin: 'one\r\ntwo\r\n' })).toMatchObject({ exitCode: 0, stdout: { text: 'two\r\n' } })
  })

  it('stops a command that runs out of time together with the program it started', async () => {
    const { run } = await setupCmd()
    const result = await run(`"${process.execPath}" -e "console.log(process.pid); setInterval(() => {}, 1000)"`, { timeoutMs: 5_000 })
    expect(result).toMatchObject({ timedOut: true, stdout: { text: expect.stringMatching(/^\d+\n$/u) as string } })
    expect(() => process.kill(Number(result.stdout.text), 0)).toThrow('ESRCH')
  })

  it('writes only where the sandbox allows it', async () => {
    const { run } = await setupCmd()
    for (const [file, allowed] of [['my file.txt', writesInside], [join(root, `${mode}.txt`), writesOutside]] as const) {
      expect(await run(`echo saved>"${file}"&& type "${file}"`)).toMatchObject(allowed
        ? { exitCode: 0, stdout: { text: 'saved\r\n' }, sandbox: { mode, denied: false } }
        : { exitCode: 1, stdout: { text: '' }, sandbox: { mode, denied: true } })
    }
  })
})
