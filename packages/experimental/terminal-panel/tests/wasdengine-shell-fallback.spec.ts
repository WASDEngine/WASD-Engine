/** A terminal opens in another shell when a preferred one does not work, and says what a shell printed that exited. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { MemorySessionDataService, provideWorkingDirectoryFixture, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { TerminalController } from '@deepseek-ai/dsh-api-terminal-controller'
import type { Config as ControllerConfig, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TerminalSessionService, { type TerminalSessionId } from '@deepseek-ai/dsh-terminal'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { PanelTerminalBackend } from '../src/backend.ts'
import type { PanelBackendServices } from '../src/backend.ts'
import * as TerminalPanel from '../src/index.ts'
import { terminalShells, withoutShell } from '../src/wasdengine-shell-fallback.ts'
import { agentFor } from './agent.ts'
import { FakeTerminal } from './fake.ts'
import { ASSEMBLY_ERROR, FakeShells } from '../../../shell/pwsh-local/tests/wasdengine-fake-shells.ts'

const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.EXE'
const CMD = 'C:\\Windows\\System32\\cmd.exe'

const shellAt = (path: string): WebTerminalInfo['shell'] => ({ name: path.slice(path.lastIndexOf('\\') + 1), path, args: [] })

describe('the shells for a new terminal', () => {
  it('are the preferred ones until the commands of the Agent run in cmd.exe', () => {
    const preferred = ['pwsh', 'powershell']
    expect(terminalShells(preferred, undefined)).toBe(preferred)
    expect(terminalShells(preferred, { dialect: 'pwsh', executable: POWERSHELL })).toBe(preferred)
    expect(terminalShells(preferred, { dialect: 'cmd', executable: CMD })).toEqual(['cmd'])
  })

  it('leave out one that did not start, compared by name without folder, case, and .exe', () => {
    expect(withoutShell(['pwsh', 'powershell'], shellAt(PWSH))).toEqual(['powershell'])
    expect(withoutShell(['powershell'], shellAt(POWERSHELL))).toEqual([])
    expect(withoutShell(['pwsh', 'powershell'], shellAt(CMD))).toBeUndefined()
    expect(withoutShell(['zsh'], { name: 'zsh', path: '/bin/zsh', args: ['-i'] })).toEqual([])
  })
})

describe('opening a terminal', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
  afterEach(() => { vi.useRealTimers() })

  const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/workspace' }

  /** A backend whose terminals run the given shells in turn; each prints its lines, and those in `exits` then exit. */
  function backend(shells: readonly { path: string; prints: string[]; exits?: boolean }[]) {
    const terminals = shells.map(({ path, prints }) => {
      const terminal = new FakeTerminal()
      terminal.info = { ...terminal.info, shell: shellAt(path) }
      terminal.screen = prints
      return terminal
    })
    const opened: FakeTerminal[] = []
    const open = vi.fn<PanelBackendServices['open']>(async () => {
      const terminal = terminals[opened.length]!
      if (shells[opened.length]?.exits === true) setTimeout(() => { terminal.update({ state: 'exited', exitCode: 1 }) }, 50)
      opened.push(terminal)
      return terminal
    })
    const panel = new PanelTerminalBackend({ open, policy: () => policy }, TerminalPanel.Config({ preferredShells: ['pwsh', 'powershell'] }))
    const spawn = async (signal?: AbortSignal) => panel.spawn({
      sessionId: brandString<TerminalSessionId>('pty-1'), owner: await agentFor(new Context(), 'session'), type: 'shell', ...signal === undefined ? {} : { signal },
    })
    return { terminals, open, spawn, asked: () => open.mock.calls.map(([, request]) => request.preferredShells) }
  }

  it('tries the next preferred shell, then the default one, and closes each terminal whose shell exited', async () => {
    const { terminals, spawn, asked } = backend([
      { path: PWSH, prints: [ASSEMBLY_ERROR], exits: true },
      { path: POWERSHELL, prints: [ASSEMBLY_ERROR], exits: true },
      { path: CMD, prints: ['C:\\game>'] },
    ])
    const spawning = spawn()
    await vi.advanceTimersByTimeAsync(1000)
    expect((await spawning).motd).toBe('C:\\game>')
    expect(asked()).toEqual([['pwsh', 'powershell'], ['powershell'], []])
    expect(terminals.map(({ close }) => close.mock.calls.length)).toEqual([1, 1, 0])
  })

  it('waits for the text of a shell behind the escape sequences of the Windows console host', async () => {
    const { terminals: [powershell], spawn, asked } = backend([{ path: POWERSHELL, prints: [''] }, { path: CMD, prints: ['C:\\game>'] }])
    const spawning = spawn()
    await vi.advanceTimersByTimeAsync(0)
    powershell!.output('')
    await vi.advanceTimersByTimeAsync(5000)
    expect(asked()).toHaveLength(1)
    powershell!.output(ASSEMBLY_ERROR)
    await vi.advanceTimersByTimeAsync(100)
    powershell!.update({ state: 'exited', exitCode: 1 })
    await vi.advanceTimersByTimeAsync(1000)
    expect((await spawning).motd).toBe('C:\\game>')
    expect(asked()).toEqual([['pwsh', 'powershell'], ['pwsh']])
  })

  it('opens with a prompt that shows no text once the time for the startup is over', async () => {
    const { terminals: [cmd], spawn } = backend([{ path: CMD, prints: [''] }])
    const settled = vi.fn()
    const spawning = spawn()
    void spawning.then(settled)
    await vi.advanceTimersByTimeAsync(0)
    cmd!.output('')
    await vi.advanceTimersByTimeAsync(14_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect((await spawning).motd).toBe('')
  })

  it('reports the last lines of the default shell when that one exits too', async () => {
    const { spawn, asked } = backend([
      { path: POWERSHELL, prints: [ASSEMBLY_ERROR], exits: true },
      { path: CMD, prints: Array.from({ length: 30 }, (_, line) => `line ${line}`), exits: true },
    ])
    const spawning = spawn()
    const lastLines = Array.from({ length: 12 }, (_, line) => `line ${line + 18}`).join('\n')
    const rejected = expect(spawning).rejects.toMatchObject({
      name: 'TerminalError', code: 'STARTUP_EXITED', message: `The terminal shell exited during startup: ${lastLines}`,
    })
    await vi.advanceTimersByTimeAsync(1000)
    await rejected
    expect(asked()).toEqual([['pwsh', 'powershell'], ['pwsh']])
  })

  it('opens no second terminal after the first was closed or its start was cancelled', async () => {
    const closed = backend([{ path: POWERSHELL, prints: ['starting'] }])
    const spawning = closed.spawn()
    const rejected = expect(spawning).rejects.toThrow('The terminal was closed')
    await vi.advanceTimersByTimeAsync(50)
    await closed.terminals[0]!.close()
    await rejected
    expect(closed.open).toHaveBeenCalledOnce()

    const cancelled = backend([{ path: POWERSHELL, prints: ['starting'] }])
    const controller = new AbortController()
    const aborted = expect(cancelled.spawn(controller.signal)).rejects.toThrow('no longer needed')
    await vi.advanceTimersByTimeAsync(50)
    controller.abort(new Error('no longer needed'))
    await aborted
    expect(cancelled.open).toHaveBeenCalledOnce()
  })
})

describe('the plugin', () => {
  /** The shell service, of which a terminal only reads the program. */
  class Shell extends ShellExecutor {
    active: ShellProgram | undefined
    override get program(): ShellProgram | undefined { return this.active }
    override resolve(): never { throw new Error('no command runs in this test') }
    override execute(): never { throw new Error('no command runs in this test') }
  }

  async function composed(root: string, shells: Pick<ControllerConfig, 'shell' | 'shellCandidates'>, preferredShells: string[]) {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    provideWorkingDirectoryFixture(ctx, root)
    for (const service of [
      MemorySessionDataService, SessionProjectionRegistry, SystemPrompt, ToolRuntime, NativeToolRegistry, AgentRegistry,
      TerminalSessionService, LocalSubprocessRuntime, Shell,
    ]) {
      await ctx.plugin(service)
    }
    await ctx.plugin(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: root })
    // The Service registers itself on construction; the plugin's injection waits for it.
    const controller = new TerminalController(ctx, {
      ...shells, maxTerminals: 8, maxAgentTerminals: 4, maxCols: 500, maxRows: 200, scrollback: 1000,
      maxBufferedBytes: 2_097_152, maxInputBytes: 65_536, disposeGraceMs: 1000, unattendedTimeoutMs: 0,
      activityPollIntervalMs: 30_000, cleanupRetryMs: 60_000,
    })
    // A busy Windows computer can take longer than the default silence to report that a shell exited.
    await ctx.plugin(TerminalPanel, TerminalPanel.Config({ preferredShells, ...process.platform === 'win32' ? { startupSilenceMs: 2000 } : {} }))
    const owner = await agentFor(ctx, 'session', { cwd: root })
    await registerTestAgent(ctx, owner)
    return { ctx, controller, owner, shell: ctx.shell as Shell }
  }

  it('asks for the shell that runs the commands of the Agent at that moment', async () => {
    const { ctx, controller, owner, shell } = await composed('/', { shellCandidates: [] }, ['pwsh', 'powershell'])
    const open = vi.spyOn(controller, 'openForAgent').mockRejectedValue(new Error('no shell in this test'))
    for (const program of [undefined, { dialect: 'cmd', executable: CMD }] as const) {
      shell.active = program
      await expect(ctx.terminals.spawn(owner, { type: 'shell' })).rejects.toThrow('no shell in this test')
    }
    expect(open.mock.calls.map(([, request]) => request.preferredShells)).toEqual([['pwsh', 'powershell'], ['cmd']])
  })

  it('opens a usable terminal beside a real shell that prints an error and exits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-terminal-shell-'))
    const shells = new FakeShells()
    onTestFinished(async () => {
      shells.remove()
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })
    // On Windows, where the fake shells do not run, the default shell is the cmd.exe that the environment names.
    const real = process.platform === 'win32'
      ? { exits: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), shell: undefined, name: 'cmd.exe', command: 'set /a 40+2' }
      : { exits: shells.brokenPwsh().executable, shell: { path: '/bin/sh', name: 'sh', args: ['-i'] }, name: 'sh', command: 'echo $((40 + 2))' }
    const { ctx, controller, owner } = await composed(root, {
      shellCandidates: [real.exits], ...real.shell === undefined ? {} : { shell: real.shell },
    }, [real.exits])
    const open = vi.spyOn(controller, 'openForAgent')
    const { sessionId } = await ctx.terminals.spawn(owner, { type: 'shell', name: 'build', cwd: root })
    expect(open.mock.calls.map(([, request]) => request.preferredShells)).toEqual([[real.exits], []])
    expect(controller.list(owner.id)).toMatchObject([{ title: 'build', state: 'running', shell: { name: real.name } }])
    const sent = await ctx.terminals.startSend(owner, sessionId, { text: real.command, submit: true }).done
    expect(sent.viewport).toMatch(/^42/mu)
  }, 30_000)
})
