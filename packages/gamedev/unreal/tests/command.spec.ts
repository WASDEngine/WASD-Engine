import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCommand, untilAborted, type CommandHost } from '../src/command.ts'
import { going } from './scratch.ts'

const ctx = new Context()
let host: CommandHost

beforeAll(async () => {
  await ctx.plugin(LocalSubprocessRuntime)
  host = { subprocess: ctx.subprocess, graceMs: 1000, outputBytes: 1024 }
})
afterAll(() => ctx.fiber.dispose())

const node = (script: string): readonly string[] => [process.execPath, '-e', script]

describe('runCommand', () => {
  it('returns how the command ended, the end of what it printed, and passes its environment', async () => {
    const script = 'process.stdout.write("x".repeat(2000) + process.env.UNREAL_TEST + String(process.env.ELECTRON_RUN_AS_NODE)); process.stderr.write("oops"); process.exitCode = 3'
    const result = await runCommand(host, { argv: node(script), cwd: '/', env: { UNREAL_TEST: 'yes' }, timeoutMs: 30_000, signal: going })
    expect(result).toMatchObject({ exitCode: 3, timedOut: false, stderr: 'oops' })
    expect(result.stdout).toMatch(/^x+yesundefined$/u)
    expect(result.stdout).toHaveLength(1024)
  })

  it('ends a command at its deadline', async () => {
    const result = await runCommand(host, { argv: node('setInterval(() => {}, 1000)'), cwd: '/', timeoutMs: 200, signal: going })
    expect(result).toMatchObject({ exitCode: null, timedOut: true })
  })

  it('ends a command that the caller cancels', async () => {
    const controller = new AbortController()
    const running = runCommand(host, { argv: node('setInterval(() => {}, 1000)'), cwd: '/', timeoutMs: 30_000, signal: controller.signal })
    controller.abort(new Error('never mind'))
    await expect(running).rejects.toThrow('never mind')
  })
})

describe('untilAborted', () => {
  it('waits for the operation, and only as long as the caller does', async () => {
    expect(await untilAborted(Promise.resolve(7), going)).toBe(7)
    await expect(untilAborted(Promise.reject(new Error('failed')), going)).rejects.toThrow('failed')
    const controller = new AbortController()
    const { promise, resolve } = Promise.withResolvers<string>()
    const waiting = untilAborted(promise, controller.signal)
    controller.abort(new Error('enough'))
    await expect(waiting).rejects.toThrow('enough')
    await expect(untilAborted(promise, controller.signal)).rejects.toThrow('enough')
    resolve('done')
    expect(await promise).toBe('done')
  })
})
