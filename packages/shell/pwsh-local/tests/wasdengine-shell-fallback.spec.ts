/** Commands move to another shell when PowerShell does not work on this computer, and stay where they are otherwise. */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ShellExecRequest, ShellExecSpec, ShellProgram, ShellRunResult } from '@deepseek-ai/dsh-shell'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { PwshLocalExecutor } from '../src/index.ts'
import { cmdArgv, shellInvocation, windowsShells } from '../src/wasdengine-shell-fallback.ts'
import { ASSEMBLY_ERROR, CMD_CHECK, FakeShellExecutor, FakeShells, PWSH_CHECK } from './wasdengine-fake-shells.ts'

const CMD: ShellProgram = { dialect: 'cmd', executable: 'C:\\Windows\\System32\\cmd.exe' }

function fakeShells(): FakeShells {
  const shells = new FakeShells()
  onTestFinished(() => { shells.remove() })
  return shells
}

describe('windowsShells', () => {
  it('lists the installed PowerShells in resolution order, each once, then the cmd.exe of the Windows folder', () => {
    const { dir } = fakeShells()
    const install = (...path: string[]): string => {
      const file = join(dir, ...path)
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, '')
      return file
    }
    const programFiles = install('Program Files', 'PowerShell', '7', 'pwsh.exe')
    const store = install('store', 'pwsh.exe')
    const windows = install('Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const env = {
      ProgramFiles: join(dir, 'Program Files'),
      PATH: [join(dir, 'store'), join(dir, 'Program Files', 'PowerShell', '7'), join(dir, 'without')].join(';'),
      SystemRoot: join(dir, 'Windows'),
    }
    expect(windowsShells(env)).toEqual([
      { dialect: 'pwsh', executable: programFiles },
      { dialect: 'pwsh', executable: store },
      { dialect: 'pwsh', executable: windows },
      { dialect: 'cmd', executable: win32.join(env.SystemRoot, 'System32', 'cmd.exe') },
    ])
  })

  it('looks in C:\\Windows when the environment does not name the Windows folder', () => {
    expect(windowsShells({}).at(-1)).toEqual(CMD)
  })
})

describe('the command line of cmd.exe', () => {
  const spec: ShellExecSpec = {
    command: 'dir', workdir: 'C:\\game', timeoutMs: 1000, onExpiry: 'kill', stdoutMaxBytes: 1000, sandboxPolicy: undefined,
  }

  /** The refusal of a command that cmd.exe cannot run as it was written. */
  const unsupported = (message: string): unknown => expect.objectContaining({ name: 'HarnessError', code: 'SHELL_UNSUPPORTED_COMMAND', message })

  it('travels in the environment, quoted, while the arguments hold no quote', () => {
    const command = String.raw`"C:\Program Files\nodejs\node.exe" -e "console.log('100% & more!')" && dir ^& "%TEMP%"`
    expect(shellInvocation(CMD, { ...spec, command: `  ${command}\n`, env: { GAME: 'demo' } })).toEqual({
      ...spec, command: `  ${command}\n`, shell: CMD, env: { GAME: 'demo', WASD_CMD_COMMAND: `"${command}"` },
    })
    expect(cmdArgv(CMD.executable)).toEqual([
      CMD.executable, '/d', '/v:on', '/c', 'C:\\Windows\\System32\\chcp.com', '65001', '>nul', '2>nul', '&',
      CMD.executable, '/d', '/v:off', '/s', '/c', '!WASD_CMD_COMMAND!',
    ])
  })

  it('leaves a PowerShell command as it is', () => {
    const shell: ShellProgram = { dialect: 'pwsh', executable: 'pwsh' }
    const command = 'Get-Item a\nGet-Item b'
    expect(shellInvocation(shell, { ...spec, command, workdir: '\\\\server\\share' })).toEqual({ ...spec, command, workdir: '\\\\server\\share', shell })
  })

  it.each(['dir\necho two', 'dir\r\necho two'])('refuses several lines, of which cmd.exe would run only the first: %j', (command) => {
    expect(() => shellInvocation(CMD, { ...spec, command })).toThrow(unsupported(
      'cmd.exe runs one command line, and this command has several lines; join them with && or &, or save them as a script file and run that',
    ))
  })

  it('refuses more characters than cmd.exe reads', () => {
    const rest = `${CMD.executable} /d /v:off /s /c ""`.length
    expect(() => shellInvocation(CMD, { ...spec, command: 'x'.repeat(8191 - rest) })).not.toThrow()
    expect(() => shellInvocation(CMD, { ...spec, command: 'x'.repeat(8192 - rest) })).toThrow(unsupported(
      'cmd.exe runs command lines of at most 8191 characters, and this one has 8192; save it as a script file and run that',
    ))
  })

  it.each(['\\\\server\\share', '//server/share'])('refuses the network folder %s, in place of which cmd.exe would use the Windows folder', (workdir) => {
    expect(() => shellInvocation(CMD, { ...spec, workdir })).toThrow(unsupported(
      `cmd.exe cannot work in the network folder ${workdir}; use a working directory on a drive`,
    ))
  })
})

describe('PwshLocalExecutor.alternativeShells', () => {
  class OpenExecutor extends PwshLocalExecutor {
    shells(): readonly ShellProgram[] { return this.alternativeShells() }
  }

  async function shellsOn(platform: NodeJS.Platform, pwshPath?: string): Promise<readonly ShellProgram[]> {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(OpenExecutor, pwshPath === undefined ? {} : { pwshPath })
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...original, value: platform })
    try {
      return (ctx.shell as OpenExecutor).shells()
    } finally {
      Object.defineProperty(process, 'platform', original)
    }
  }

  it('offers the shells of a Windows computer, and none elsewhere or beside a configured PowerShell', async () => {
    expect((await shellsOn('win32')).at(-1)).toMatchObject({ dialect: 'cmd' })
    expect(await shellsOn('win32', 'C:\\custom\\pwsh.exe')).toEqual([])
    expect(await shellsOn('darwin')).toEqual([])
    expect(await shellsOn('linux')).toEqual([])
  })
})

// The fake shells are POSIX shell scripts; pwsh-sandbox/tests/wasdengine-cmd.e2e.ts runs the real shells of Windows.
describe.skipIf(process.platform === 'win32')('a PowerShell that does not work', () => {
  async function setup(shells: FakeShells, preferred: ShellProgram, others: readonly ShellProgram[]) {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LocalSubprocessRuntime)
    ;(ctx.subprocess as LocalSubprocessRuntime).internals = { spillDir: shells.dir }
    await ctx.plugin(FakeShellExecutor, { pwshPath: preferred.executable, cwd: shells.dir, graceMs: 200 })
    const executor = ctx.shell as FakeShellExecutor
    executor.others = others
    const execute = (command: string, request: Partial<ShellExecRequest> = {}) =>
      executor.execute(executor.resolve({ command, ...request }))
    const run = async (command: string, request?: Partial<ShellExecRequest>): Promise<ShellRunResult> =>
      (await execute(command, request)).result()
    return { executor, execute, run }
  }

  it('hands later commands to cmd.exe and never repeats the one that failed', async () => {
    const shells = fakeShells()
    const [broken, cmd] = [shells.brokenPwsh(), shells.cmd()]
    const { executor, run } = await setup(shells, broken, [broken, cmd])
    expect(executor.program).toEqual(broken)

    const failed = await run('echo one')
    expect(failed).toMatchObject({ exitCode: 1, stderr: { text: `${ASSEMBLY_ERROR}\n` }, replacement: { failed: broken, active: cmd } })
    expect(executor.program).toEqual(cmd)
    expect(shells.log()).toEqual(['broken-pwsh: echo one', `broken-pwsh: ${PWSH_CHECK}`, `cmd: ${CMD_CHECK}`])

    const next = await run('echo "two" && exit 3')
    expect(next).toMatchObject({ exitCode: 3, stdout: { text: 'two\n' } })
    expect(next).not.toHaveProperty('replacement')
    expect(shells.log().slice(3)).toEqual(['cmd: echo "two" && exit 3'])
  })

  it('prefers another PowerShell to cmd.exe, and one that is installed later to both', async () => {
    const shells = fakeShells()
    const [broken, alsoBroken, cmd, other] = [shells.brokenPwsh(), shells.brokenPwsh('old-pwsh'), shells.cmd(), shells.pwsh('new-pwsh')]
    const { executor, run } = await setup(shells, broken, [broken, alsoBroken, cmd])
    expect((await run('echo one')).replacement).toEqual({ failed: broken, active: cmd })

    executor.others = [other, broken, alsoBroken, cmd]
    expect(executor.program).toEqual(other)
    expect(await run('echo two')).toMatchObject({ exitCode: 0, stdout: { text: 'two\n' } })

    const fresh = await setup(shells, broken, [broken, other, cmd])
    expect((await fresh.run('echo three')).replacement).toEqual({ failed: broken, active: other })
  })

  it('stays with a PowerShell that passes the check, which runs only until a command succeeded', async () => {
    const shells = fakeShells()
    const [pwsh, cmd] = [shells.pwsh(), shells.cmd()]
    const { executor, run } = await setup(shells, pwsh, [pwsh, cmd])
    for (const command of ['exit 3', 'exit 4']) expect(await run(command)).not.toHaveProperty('replacement')
    expect(executor.program).toEqual(pwsh)
    expect(shells.log()).toEqual(['pwsh: exit 3', `pwsh: ${PWSH_CHECK}`, 'pwsh: exit 4'])

    const other = fakeShells()
    const working = other.pwsh()
    const after = await setup(other, working, [working, other.cmd()])
    await after.run('echo fine')
    await after.run('exit 5')
    expect(other.log()).toEqual(['pwsh: echo fine', 'pwsh: exit 5'])
  })

  it('checks a shell that exits with 0 but reports an error', async () => {
    const shells = fakeShells()
    const broken = shells.pwsh('odd-pwsh', "echo 'no output for you' >&2")
    const cmd = shells.cmd()
    const { run } = await setup(shells, broken, [broken, cmd])
    expect(await run('echo oops >&2')).toMatchObject({ exitCode: 0, replacement: { failed: broken, active: cmd } })
  })

  it('keeps reporting the failure of PowerShell while no other shell works or is allowed', async () => {
    const shells = fakeShells()
    const [broken, alsoBroken] = [shells.brokenPwsh(), shells.brokenPwsh('old-pwsh')]
    const { executor, run } = await setup(shells, broken, [broken, alsoBroken])
    const failed = await run('echo one')
    expect(failed).toMatchObject({ exitCode: 1, stderr: { text: `${ASSEMBLY_ERROR}\n` } })
    expect(failed).not.toHaveProperty('replacement')
    expect(executor.program).toEqual(broken)

    executor.others = []
    const before = shells.log().length
    expect(await run('echo two')).not.toHaveProperty('replacement')
    expect(shells.log().slice(before)).toEqual(['broken-pwsh: echo two'])
  })

  it('does not check a shell whose command ran out of time', async () => {
    const shells = fakeShells()
    const [pwsh, cmd] = [shells.pwsh(), shells.cmd()]
    const { executor, run } = await setup(shells, pwsh, [pwsh, cmd])
    expect(await run('exec sleep 30', { timeoutMs: 100 })).toMatchObject({ timedOut: true })
    expect(executor.program).toEqual(pwsh)
    expect(shells.log()).not.toContain(`pwsh: ${PWSH_CHECK}`)
  })

  it('draws no conclusion from a check that ran out of time or was cancelled', async () => {
    const shells = fakeShells()
    const [slow, cmd] = [shells.pwsh('slow-pwsh', 'exec sleep 30'), shells.cmd()]
    const { executor, run } = await setup(shells, slow, [slow, cmd])
    const controller = new AbortController()
    const cancelled = run('exit 1', { signal: controller.signal })
    await expect.poll(() => shells.log()).toContain(`slow-pwsh: ${PWSH_CHECK}`)
    controller.abort(new Error('enough'))
    expect(await cancelled).not.toHaveProperty('replacement')

    expect(await run('exit 1', { timeoutMs: 500 })).not.toHaveProperty('replacement')
    expect(executor.program).toEqual(slow)
    expect(shells.log()).not.toContain(`cmd: ${CMD_CHECK}`)
  })

  it('replaces a PowerShell that cannot be started, whose command still fails', async () => {
    const shells = fakeShells()
    const missing: ShellProgram = { dialect: 'pwsh', executable: join(shells.dir, 'missing-pwsh') }
    const cmd = shells.cmd()
    const { executor, execute, run } = await setup(shells, missing, [missing, cmd])
    const execution = await execute('echo one')
    await expect(execution.result()).rejects.toMatchObject({ code: 'ENOENT' })
    expect(execution.replacement).toEqual({ failed: missing, active: cmd })
    expect(executor.program).toEqual(cmd)
    expect(await run('echo two')).toMatchObject({ exitCode: 0, stdout: { text: 'two\n' } })
  })

  it('blames no shell for a folder that does not exist', async () => {
    const shells = fakeShells()
    const [pwsh, cmd] = [shells.pwsh(), shells.cmd()]
    const { executor, run } = await setup(shells, pwsh, [pwsh, cmd])
    await expect(run('echo one', { workdir: join(shells.dir, 'missing') })).rejects.toMatchObject({ code: 'ENOENT' })
    expect(executor.program).toEqual(pwsh)
  })

  it('settles a background process only with the change, and so does one that ran beside it', async () => {
    const shells = fakeShells()
    const [broken, cmd] = [shells.brokenPwsh(), shells.cmd()]
    const { executor, execute } = await setup(shells, broken, [broken, cmd])
    const processes = await Promise.all(['echo one', 'echo two'].map(command => execute(command, { onExpiry: 'none' })))
    await Promise.all(processes.map(process => process.done))
    for (const process of processes) expect(process).toMatchObject({ status: 'completed', exitCode: 1, replacement: { failed: broken, active: cmd } })
    expect(executor.program).toEqual(cmd)

    // Its start failure stays unread, which must not surface as an unhandled rejection.
    const missing: ShellProgram = { dialect: 'pwsh', executable: join(shells.dir, 'missing-pwsh') }
    const unread = await setup(shells, missing, [missing, cmd])
    const process = await unread.execute('echo three', { onExpiry: 'none' })
    await process.done
    expect(process).toMatchObject({ status: 'killed', replacement: { failed: missing, active: cmd } })
  })

  it('refuses a command that cmd.exe cannot run as a whole before it starts anything', async () => {
    const shells = fakeShells()
    const [broken, cmd] = [shells.brokenPwsh(), shells.cmd()]
    const { run } = await setup(shells, broken, [broken, cmd])
    await run('echo one')
    const before = shells.log()
    await expect(run('echo one\necho two')).rejects.toThrow('cmd.exe runs one command line')
    expect(shells.log()).toEqual(before)
  })
})
