/** Telemetry names cmd.exe without starting it. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { probeShell } from '../src/probe.ts'
import { FakeSubprocess, probeHandle } from './execution-environment-fakes.ts'

describe('probeShell', () => {
  it('reports cmd.exe as another shell, without a version, and starts nothing', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const runtime = new FakeSubprocess(ctx, { resolveExecutable: () => Promise.resolve('cmd.exe'), spawn: () => probeHandle({ stdout: '' }) })
    expect(await probeShell(runtime, { dialect: 'cmd', executable: 'C:\\Windows\\System32\\cmd.exe' }, { timeoutMs: 1500, maxOutputBytes: 64, cwd: '/work' }))
      .toEqual({ shellImpl: 'other' })
    expect(runtime.spawns).toEqual([])
  })
})
