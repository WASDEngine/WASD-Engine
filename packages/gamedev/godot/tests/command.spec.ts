/** A Godot command goes on for as long as it prints, and ends once it printed nothing for its silence limit. */
import type { SubprocessHandle, SubprocessOutcome, SubprocessOutputReader, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeTimeout, runGodotCommand, type GodotCommandOptions, type GodotCommandOutcome } from '../src/command.ts'

/** Deadline that no spec here reaches; `AbortSignal.timeout` runs on real time, which the fake timers do not move. */
const DEADLINE_MS = 60_000

/** A process that prints and exits as the spec says, and ends when it is stopped. */
function standIn() {
  const printed = { stdout: '', stderr: '' }
  const done = Promise.withResolvers<SubprocessOutcome>()
  const reader = (stream: keyof typeof printed): SubprocessOutputReader => ({
    readFrom: from => ({ text: printed[stream].slice(from), nextOffset: printed[stream].length, lossy: false }),
  })
  const handle: SubprocessHandle = {
    stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
    collected: { stdout: reader('stdout'), stderr: reader('stderr') },
    done: done.promise,
    terminate: () => {},
    waitForExit: () => Promise.resolve(true),
  }
  const spawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    spec.signal?.addEventListener('abort', () => { done.resolve({ exitCode: null, signal: 'SIGTERM' }) }, { once: true })
    return handle
  }
  return {
    subprocess: Object.create(null, { spawn: { value: spawn } }) as SubprocessRuntime,
    print: (text: string, stream: keyof typeof printed = 'stdout') => { printed[stream] += text },
    exit: () => { done.resolve({ exitCode: 0, signal: null }) },
  }
}

/** Run a command of the stand-in, and say how it ended once it has. */
function run(subprocess: SubprocessRuntime, overrides: Partial<GodotCommandOptions> = {}): { ended?: GodotCommandOutcome } {
  const state: { ended?: GodotCommandOutcome } = {}
  void runGodotCommand({
    subprocess, argv: ['godot'], cwd: '/game', timeoutMs: DEADLINE_MS, graceMs: 1, outputBytes: 1024, signal: new AbortController().signal, ...overrides,
  }).then((outcome) => { state.ended = outcome })
  return state
}

describe('runGodotCommand', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('goes on past its silence limit while it prints', async () => {
    const godot = standIn()
    const command = run(godot.subprocess, { silenceMs: 3000 })
    for (let file = 1; file <= 20; file += 1) {
      await vi.advanceTimersByTimeAsync(2000)
      godot.print(`[  ${file}% ] reimport | ${file}.png\n`, file % 2 === 0 ? 'stderr' : 'stdout')
    }
    expect(command.ended).toBeUndefined()
    godot.exit()
    await vi.advanceTimersByTimeAsync(0)
    expect(command.ended).toMatchObject({ exit: { exitCode: 0 }, timedOut: false, stalled: false })
  })

  it('stops once it printed nothing for its silence limit', async () => {
    const godot = standIn()
    const command = run(godot.subprocess, { silenceMs: 3000 })
    await vi.advanceTimersByTimeAsync(1500)
    godot.print('[  10% ] reimport | hero.glb\n')
    await vi.advanceTimersByTimeAsync(3000)
    expect(command.ended).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1000)
    expect(command.ended).toMatchObject({ exit: { signal: 'SIGTERM' }, timedOut: true, stalled: true, silentMs: 3000 })
    expect(describeTimeout(command.ended as GodotCommandOutcome, DEADLINE_MS)).toBe('printed nothing for 3 s and was stopped')
  })

  it('looks as often as a short silence limit needs', async () => {
    const command = run(standIn().subprocess, { silenceMs: 200 })
    await vi.advanceTimersByTimeAsync(200)
    expect(command.ended).toMatchObject({ timedOut: true, stalled: true })
  })

  it('may print nothing without a silence limit, and reports a cancelled command as no timeout', async () => {
    const godot = standIn()
    const stop = new AbortController()
    const command = run(godot.subprocess, { signal: stop.signal })
    await vi.advanceTimersByTimeAsync(DEADLINE_MS * 60)
    expect(command.ended).toBeUndefined()
    stop.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(command.ended).toMatchObject({ timedOut: false, stalled: false })
  })
})
