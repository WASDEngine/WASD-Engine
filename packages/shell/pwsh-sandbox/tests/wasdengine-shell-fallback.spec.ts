/** A shell that does not work is checked and replaced inside the sandbox, under the policy of the command that failed. */

import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SandboxProvider } from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxExecutionPolicy, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ShellExecRequest, ShellProgram } from '@deepseek-ai/dsh-shell'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { SandboxPwshExecutor } from '../src/index.ts'
import { ASSEMBLY_ERROR, CMD_CHECK, FakeShells, PWSH_CHECK } from '../../pwsh-local/tests/wasdengine-fake-shells.ts'

class FakeShellSandboxExecutor extends SandboxPwshExecutor {
  others: readonly ShellProgram[] = []

  protected override alternativeShells(): readonly ShellProgram[] {
    return this.others
  }
}

const readOnly: SandboxExecutionPolicy = { mode: 'read-only', workspaceRoot: '/game' }

// The fake shells are POSIX shell scripts; wasdengine-cmd.e2e.ts runs the real shells of Windows in the real sandbox.
describe.skipIf(process.platform === 'win32')('a PowerShell that does not work in the sandbox', () => {
  function fakeShells(): FakeShells {
    const shells = new FakeShells()
    onTestFinished(() => { shells.remove() })
    return shells
  }

  /** The sandbox changes nothing about a command, apart from what `confine` does with its argv. */
  async function setup(
    shells: FakeShells, preferred: ShellProgram, others: readonly ShellProgram[], confine = (argv: readonly string[]) => [...argv],
  ) {
    const policies: SandboxPolicy[] = []
    class FakeSandbox extends SandboxProvider {
      override async confine(argv: readonly string[], policy: SandboxPolicy): Promise<ConfinedArgv> {
        policies.push(policy)
        return {
          argv: confine(argv), enforcement: 'partial', denialSignatures: ['could not load file'],
          runnerFailureRules: [{ allowedExitCodes: [127], fatalSignatures: ['fake-runner: '] }],
        }
      }
    }
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(FakeSandbox)
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: shells.dir })
    await ctx.plugin(LocalSubprocessRuntime)
    ;(ctx.subprocess as LocalSubprocessRuntime).internals = { spillDir: shells.dir }
    await ctx.plugin(FakeShellSandboxExecutor, { pwshPath: preferred.executable, cwd: shells.dir, graceMs: 200 })
    const executor = ctx.shell as FakeShellSandboxExecutor
    executor.others = others
    const execute = (command: string, request: Partial<ShellExecRequest> = {}) =>
      executor.execute(executor.resolve({ command, sandboxPolicy: readOnly, ...request }))
    return { executor, execute, policies }
  }

  it('confines the checks like the command and does not take the failure for a denial', async () => {
    const shells = fakeShells()
    const [broken, cmd] = [shells.brokenPwsh(), shells.cmd()]
    const { executor, execute, policies } = await setup(shells, broken, [broken, cmd])
    const execution = await execute('echo one')
    expect(await execution.result()).toMatchObject({
      exitCode: 1, stderr: { text: `${ASSEMBLY_ERROR}\n` },
      sandbox: { mode: 'read-only', denied: false, enforcement: 'partial' }, replacement: { failed: broken, active: cmd },
    })
    expect(execution.sandbox).toEqual({ mode: 'read-only', denied: false, enforcement: 'partial' })
    expect(shells.log()).toEqual(['broken-pwsh: echo one', `broken-pwsh: ${PWSH_CHECK}`, `cmd: ${CMD_CHECK}`])
    expect(policies).toEqual([readOnly, readOnly, readOnly])

    expect(executor.program).toEqual(cmd)
    expect(await (await execute('echo two')).result()).toMatchObject({ exitCode: 0, stdout: { text: 'two\n' } })
    expect(policies).toHaveLength(4)
  })

  it('still reports a denial by a shell that works', async () => {
    const shells = fakeShells()
    const [pwsh, cmd] = [shells.pwsh(), shells.cmd()]
    const { executor, execute } = await setup(shells, pwsh, [pwsh, cmd])
    const denied = await (await execute("echo 'Could not load file: access denied' >&2; exit 1")).result()
    expect(denied.sandbox).toEqual({ mode: 'read-only', denied: true, enforcement: 'partial' })
    expect(denied).not.toHaveProperty('replacement')
    expect(executor.program).toEqual(pwsh)
  })

  it('checks a shell again in a mode in which it has not run a command yet', async () => {
    const shells = fakeShells()
    const [pwsh, brokenThere, cmd] = [shells.pwsh(), shells.brokenPwsh('confined-pwsh'), shells.cmd()]
    const { execute } = await setup(shells, pwsh, [pwsh, cmd],
      ([executable = '', ...args]) => [executable === pwsh.executable ? brokenThere.executable : executable, ...args])
    const full = await execute('echo one', { sandboxPolicy: { mode: 'danger-full-access', workspaceRoot: shells.dir } })
    expect(await full.result()).toMatchObject({ exitCode: 0, stdout: { text: 'one\n' } })
    expect((await (await execute('echo two')).result()).replacement).toEqual({ failed: pwsh, active: cmd })
  })

  it('replaces a shell that the sandbox cannot start, and reports that failure', async () => {
    const shells = fakeShells()
    const [refused, cmd] = [shells.pwsh('refused-pwsh'), shells.cmd()]
    const { execute } = await setup(shells, refused, [refused, cmd],
      argv => argv[0] === refused.executable ? ['/bin/sh', '-c', 'echo "fake-runner: cannot start the program" >&2; exit 127'] : [...argv])
    const execution = await execute('echo one')
    await expect(execution.result()).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
    expect(execution).toMatchObject({ replacement: { failed: refused, active: cmd }, sandbox: { mode: 'read-only', denied: false, enforcement: 'partial' } })
    expect(execution.sandbox).not.toHaveProperty('runnerFailed')
    expect(await (await execute('echo two')).result()).toMatchObject({ exitCode: 0, stdout: { text: 'two\n' } })
  })

  it('blames no shell when the sandbox itself fails', async () => {
    const shells = fakeShells()
    const [pwsh, cmd] = [shells.pwsh(), shells.cmd()]
    const { executor, execute } = await setup(shells, pwsh, [pwsh, cmd], () => ['/bin/sh', '-c', 'echo "fake-runner: no sandbox" >&2; exit 127'])
    const execution = await execute('echo one')
    await expect(execution.result()).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
    expect(execution).not.toHaveProperty('replacement')
    expect(execution.sandbox).toMatchObject({ runnerFailed: true })
    expect(executor.program).toEqual(pwsh)
  })
})
