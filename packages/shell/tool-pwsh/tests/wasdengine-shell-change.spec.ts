/** The `pwsh` tool stays true to the shell that runs its commands when the executor replaces a PowerShell. */

import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { createUserMessage, type StreamChunk, type ToolCallId, type ToolSchema } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellProgram, ShellReplacement, ShellRunResult } from '@deepseek-ai/dsh-shell'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as ToolPwsh from '@deepseek-ai/dsh-tool-pwsh'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { processOutcome } from '../src/background.ts'
import { cmdToolTexts, commandDialect, replacementNotice } from '../src/wasdengine-shell-change.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { ASSEMBLY_ERROR, FakeShellExecutor, FakeShells } from '../../pwsh-local/tests/wasdengine-fake-shells.ts'

const PWSH: ShellProgram = { dialect: 'pwsh', executable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' }
const CMD: ShellProgram = { dialect: 'cmd', executable: 'C:\\Windows\\System32\\cmd.exe' }

const CMD_NOTICE = 'PowerShell does not work on this computer: it failed a simple check that cmd.exe passed. '
  + 'This command did not run, or only in part. This tool now runs cmd.exe; send the command again as a cmd.exe command line. '
  + 'If the user installs PowerShell 7, this tool uses it.'

/** An executor that reports the shell and the outcome the test gives it. */
class ChangingShell extends ShellExecutor {
  active: ShellProgram | undefined = PWSH
  replacement: ShellReplacement | undefined
  startFailure: Error | undefined
  readonly commands: string[] = []

  override get program(): ShellProgram | undefined {
    return this.active
  }

  override resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command, workdir: request.workdir ?? '/game', timeoutMs: 1000, onExpiry: request.onExpiry ?? 'kill',
      stdoutMaxBytes: 1000, sandboxPolicy: request.sandboxPolicy,
    }
  }

  override async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    this.commands.push(spec.command)
    const { replacement, startFailure } = this
    const output = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
    const result: ShellRunResult = {
      exitCode: replacement === undefined ? 0 : 1, signal: null, timedOut: false, aborted: false, timeoutMs: spec.timeoutMs,
      stdout: { text: replacement === undefined ? 'done\n' : '', truncated: false },
      stderr: { text: replacement === undefined ? '' : 'broken\n', truncated: false },
      ...replacement === undefined ? {} : { replacement },
    }
    return {
      status: 'completed', exitCode: result.exitCode, signal: null, done: Promise.resolve(),
      ...replacement === undefined ? {} : { replacement },
      observed: { stdout: output(result.stdout.text), stderr: output(result.stderr.text) },
      readOutput: () => ({ delta: result.stdout.text, lossy: false }),
      kill: () => false,
      result: () => startFailure === undefined ? Promise.resolve(result) : Promise.reject(startFailure),
    }
  }
}

async function dependencies(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  provideWorkingDirectoryFixture(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ShellEnv, {})
  return ctx
}

async function setup(program: ShellProgram | undefined = PWSH) {
  const ctx = await dependencies()
  await ctx.plugin(ChangingShell)
  const shell = ctx.shell as ChangingShell
  shell.active = program
  const tool = await ctx.plugin(ToolPwsh)
  const schema = (): ToolSchema | undefined => ctx.tools.getAll().find(({ name }) => name === 'pwsh')
  let calls = 0
  const call = (command: string) => executeToolFixture(ctx, {
    signal: new AbortController().signal, callId: brandString<ToolCallId>(`call-${++calls}`), name: 'pwsh', arguments: { description: 'try it', command },
  })
  return { ctx, shell, tool, schema, call }
}

function textOf(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.map(({ text }) => text ?? '').join('')
}

describe('the texts for cmd.exe', () => {
  const tool = 'Execute a command line in cmd.exe and return its stdout/stderr. '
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

  it('describe cmd.exe in every text that names a command language, and leave the arguments as they are', async () => {
    const [cmd, pwsh] = [(await setup(CMD)).schema(), (await setup()).schema()]
    expect(cmd?.description).toBe(tool)
    expect(cmd?.parameters.properties).toEqual({
      ...pwsh?.parameters.properties as object,
      command: { type: 'string', description: 'The cmd.exe command line to execute.' },
      description: {
        type: 'string',
        description: 'Clear, concise description of what this command does in active voice, 5-10 words (shown in the UI). '
          + 'Examples: "dir" → "List files in current directory"; "git status" → "Show working tree status"; "tasklist" → "List running processes".',
      },
    })
    expect(JSON.stringify(pwsh)).not.toContain('cmd.exe')
  })

  it('add the limit of the Windows sandbox where commands are confined', () => {
    expect(cmdToolTexts(false).tool).toBe(tool)
    expect(cmdToolTexts(true).tool).toBe(`${tool} Under the Windows sandbox, programs cannot open named pipes, so a command that captures another `
      + 'program\'s output through piped stdio (Node.js `child_process.spawn`/`exec` with the default `stdio: \'pipe\'`) fails with EPERM, '
      + 'while `stdio: \'inherit\'` and `stdio: \'ignore\'` spawns work and cmd.exe\'s own pipes are unaffected. That EPERM is the documented boundary: '
      + 'do not retry the command another way — escalate the exact command once or restructure it to avoid capturing output.')
  })

  it('stay those of PowerShell for an executor that does not name its shell', async () => {
    expect(commandDialect(undefined)).toBe('pwsh')
    expect((await setup(undefined)).schema()?.description).toContain('PowerShell command')
  })
})

describe('a command whose shell was replaced', () => {
  it('ends with what the model has to do, before the exit code', async () => {
    const { ctx, shell, call } = await setup()
    shell.replacement = { failed: PWSH, active: CMD }
    const result = await call('Get-Location')
    expect(textOf(result)).toBe(`[stderr]\nbroken\n[${CMD_NOTICE}]\n[exit code: 1]`)
    expect(result.value).toMatchObject({ exitCode: 1, shellChange: CMD_NOTICE })
    expect(ctx.tools.get('pwsh')?.presentResult?.({ description: 'try it', command: 'Get-Location' }, result))
      .toEqual({ card: 'terminal', output: `[stderr]\nbroken\n[${CMD_NOTICE}]`, exitCode: 1 })
  })

  it('names the programs when another PowerShell takes over, which runs the same command', () => {
    const active: ShellProgram = { dialect: 'pwsh', executable: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' }
    expect(replacementNotice({ failed: PWSH, active })).toBe(
      `${PWSH.executable} does not work on this computer: it failed a simple check that ${active.executable} passed. `
      + `This command did not run, or only in part. This tool now runs ${active.executable}; send the command again.`,
    )
  })

  it('fails with the change first when its shell could not be started', async () => {
    const { shell, call } = await setup()
    shell.replacement = { failed: PWSH, active: CMD }
    shell.startFailure = Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT', syscall: 'spawn powershell.exe', path: 'powershell.exe' })
    const result = await call('Get-Location')
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'SHELL_REPLACED' } } })
    expect(textOf(result)).toContain(CMD_NOTICE)
    expect(textOf(result)).toContain('spawn powershell.exe ENOENT')
  })

  it('reports the change as the end of a background job, in place of sandbox facts', async () => {
    const { shell } = await setup()
    shell.replacement = { failed: PWSH, active: CMD }
    const process = await shell.execute(shell.resolve({ command: 'Get-Location' }))
    process.sandbox = { mode: 'read-only', denied: true }
    expect(processOutcome(process, ['danger-full-access'])).toEqual({ status: 'completed', detail: `exit code: 1; [${CMD_NOTICE}]`, exitCode: 1 })
  })
})

describe('a change of shell', () => {
  it('changes the tool when a turn starts or a step ends, not in between, and only until the plugin is disposed', async () => {
    const { ctx, shell, tool, schema } = await setup()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('session') })
    shell.active = CMD
    expect(schema()?.description).toContain('PowerShell command')
    session.append('turn/start', { turn: 1 })
    expect(schema()?.description).toBe(cmdToolTexts(false).tool)
    const registered = ctx.tools.get('pwsh')

    session.append('step/start', { turn: 1, step: 1 })
    shell.active = PWSH
    session.append('step/end', { turn: 1, step: 1 })
    expect(schema()?.description).toContain('PowerShell command')
    expect(ctx.tools.get('pwsh')).not.toBe(registered)

    const current = ctx.tools.get('pwsh')
    session.append('step/start', { turn: 1, step: 2 })
    session.append('step/end', { turn: 1, step: 2 })
    expect(ctx.tools.get('pwsh')).toBe(current)

    await tool.dispose()
    shell.active = CMD
    session.append('step/start', { turn: 1, step: 3 })
    session.append('step/end', { turn: 1, step: 3 })
    expect(schema()).toBeUndefined()
  })

  it('stops a command that was written for the former shell', async () => {
    const { shell, call } = await setup()
    shell.active = CMD
    const result = await call('Remove-Item build')
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'SHELL_CHANGED' } } })
    expect(textOf(result)).toContain('This tool changed from PowerShell to cmd.exe after this call was made, so the command has not run. Send it again as a cmd.exe command line.')

    const back = await setup(CMD)
    back.shell.active = PWSH
    expect(textOf(await back.call('rd /s /q build'))).toContain('This tool changed from cmd.exe to PowerShell after this call was made, so the command has not run. Send it again as a PowerShell command.')
    expect([...shell.commands, ...back.shell.commands]).toEqual([])
  })
})

// The fake shells are POSIX shell scripts.
describe.skipIf(process.platform === 'win32')('an Agent on a computer whose PowerShell does not work', () => {
  /** One model answer that calls the tool with each command. */
  function calls(step: number, ...commands: string[]): StreamChunk[] {
    return [
      ...commands.flatMap((command, index): StreamChunk[] => {
        const id = brandString<ToolCallId>(`step-${step}-call-${index}`)
        const json = JSON.stringify({ description: 'try it', command })
        return [
          { type: 'block-start', index, blockType: 'tool-call' },
          { type: 'tool-call-delta', index, id, name: 'pwsh', argumentsDelta: json },
          { type: 'block-end', index, block: { type: 'tool-call', id, name: 'pwsh', arguments: json } },
        ]
      }),
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ]
  }

  /** Each logged result as its text, or as the code of its failure and its text. */
  function results(agent: Agent): (string | readonly [code: string, text: string])[] {
    return agent.session.snapshotEvents().flatMap((event) => {
      if (event.type !== 'tool/result') return []
      const text = textOf(event.data.message)
      return [event.data.error === undefined ? text : [event.data.error.code, text] as const]
    })
  }

  it.each([
    ['without a job registry', false],
    ['with every command as a job', true],
  ])('is told about cmd.exe and uses it from its next step on, %s', async (_name, jobs) => {
    const shells = new FakeShells()
    onTestFinished(() => { shells.remove() })
    const [broken, cmd] = [shells.brokenPwsh(), shells.cmd()]
    const ctx = await dependencies()
    if (jobs) {
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(ToolJobs)
    }
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(FakeShellExecutor, { pwshPath: broken.executable, cwd: shells.dir, graceMs: 200 })
    ;(ctx.shell as FakeShellExecutor).others = [broken, cmd]
    await ctx.plugin(ToolPwsh)
    const adapter = new MockAdapter([calls(1, 'echo one', 'echo two'), calls(2, 'echo three', 'echo four\necho five'), textResponse('Done.')])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await (await mountAgentLoopTestHarness(ctx)).create(brandString<SessionId>('session'), { provider: 'mock', model: 'mock' }, { cwd: shells.dir })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Say it.' }], source: { kind: 'user' } }))
    await expect.poll(() => adapter.requests.length).toBe(3)
    await agent.whenIdle()

    expect(results(agent)).toEqual([
      `[stderr]\n${ASSEMBLY_ERROR}\n[${CMD_NOTICE}]\n[exit code: 1]`,
      ['SHELL_CHANGED', expect.stringContaining('This tool changed from PowerShell to cmd.exe after this call was made, so the command has not run.')],
      'three\n',
      ['SHELL_UNSUPPORTED_COMMAND', expect.stringContaining('cmd.exe runs one command line, and this command has several lines; join them')],
    ])
    expect(shells.log().filter(entry => !entry.includes('wasd-shell-works'))).toEqual(['broken-pwsh: echo one', 'cmd: echo three'])
    const described = adapter.requests.map(({ tools }) => tools?.find(({ name }) => name === 'pwsh')?.parameters.properties)
    expect(described[0]).toMatchObject({ command: { description: 'The PowerShell command to execute.' } })
    for (const properties of described.slice(1)) expect(properties).toMatchObject({ command: { description: 'The cmd.exe command line to execute.' } })
  })
})
