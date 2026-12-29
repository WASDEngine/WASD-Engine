/** The count, name, and stop of agents' playtests that the Desktop tray shows. No game or system tool runs here. */
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentPlaytests } from '../src/playtests.ts'
import { callTool, compose, text } from './composition.ts'
import { FakeEngine, writeEngineProject } from './other-engine.ts'

const signal = new AbortController().signal

function game() {
  const exit = Promise.withResolvers<undefined>()
  return { stop: vi.fn(() => exit.promise), whenEnded: () => exit.promise, exit: () => { exit.resolve(undefined) } }
}

it('keeps agent games counted through process exit and leaves user games and starts alone', async () => {
  const playtests = new AgentPlaytests()
  const counts: number[] = []
  const unwatch = playtests.watch(count => counts.push(count))
  const run = game()
  {
    using start = await playtests.begin('.', signal, 'agent')
    start.launch(() => run)
  }
  using user = await playtests.begin('.', signal, 'user')
  const played = user.launch(game)
  using pending = await playtests.begin('.', signal, 'user')
  const stop = playtests.stop()
  expect(run.stop).toHaveBeenCalledOnce()
  expect(played.stop).not.toHaveBeenCalled()
  expect(pending.signal.aborted).toBe(false)
  expect(counts).toEqual([0, 1])
  run.exit()
  await stop
  expect(counts).toEqual([0, 1, 0])
  unwatch()
  played.exit()
})

it.each(['agent', 'user'] as const)('launches no game for a start by the %s that its caller cancelled', async (startedBy) => {
  const playtests = new AgentPlaytests()
  const caller = new AbortController()
  using start = await playtests.begin('.', caller.signal, startedBy)
  caller.abort(new Error('cancelled'))
  const launch = vi.fn(game)
  expect(() => start.launch(launch)).toThrow('cancelled')
  expect(launch).not.toHaveBeenCalled()
  await expect(playtests.begin('.', caller.signal, startedBy)).rejects.toThrow('cancelled')
})

it('stops a pending tool start before it can launch', async () => {
  const composition = await compose()
  try {
    const { ctx, godot } = composition
    const entered = Promise.withResolvers<undefined>()
    ctx.on('godot/prepare-project', (_path, cancel) => new Promise<void>((_resolve, reject) => {
      entered.resolve(undefined)
      cancel.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
    }))
    const counts: number[] = []
    const unwatch = godot.watchAgentPlaytests(count => counts.push(count))
    const start = callTool(composition, 'godot_run', { project: 'game' })
    await entered.promise
    await godot.stopAgentPlaytests()
    expect(text(await start)).toContain('The user stopped this playtest.')
    expect(counts).toEqual([0, 1, 0])
    unwatch()
  } finally {
    await composition.cleanup()
  }
})

it('stops another engine during setup', async () => {
  const composition = await compose()
  const { dir, godot, owner } = composition
  const resume = Promise.withResolvers<undefined>()
  try {
    const work = join(dir.root, 'work')
    await writeEngineProject(join(work, 'world'))
    const engine = new FakeEngine(dir.fakeGodot, work)
    const entered = Promise.withResolvers<AbortSignal>()
    const open = engine.open.bind(engine)
    engine.open = async (agent, request, cancel) => {
      entered.resolve(cancel)
      await resume.promise
      return await open(agent, request, cancel)
    }
    godot.registerEngine(engine)
    const counts: number[] = []
    const unwatch = godot.watchAgentPlaytests(count => counts.push(count))
    const start = godot.startGame(owner.agent, 'unreal', { project: 'world' }, signal)
    const cancel = await entered.promise
    const stopped = godot.stopAgentPlaytests()
    expect(cancel.aborted).toBe(true)
    expect(counts).toEqual([0, 1])
    resume.resolve(undefined)
    await expect(start).rejects.toThrow('stopped')
    await stopped
    expect(counts).toEqual([0, 1, 0])
    expect(godot.session(owner.agent).run).toBeUndefined()
    unwatch()
  } finally {
    resume.resolve(undefined)
    await composition.cleanup()
  }
})

it('shares a single project name across sessions, hides it for multiple projects and never shares a path', async () => {
  const playtests = new AgentPlaytests()
  const read = vi.fn()
  const close = playtests.watch(read)
  using first = await playtests.begin('.', signal, 'agent', 'Shooting Stars')
  using second = await playtests.begin('.', signal, 'agent', 'Shooting Stars')
  expect(read).toHaveBeenLastCalledWith(2, 'Shooting Stars')
  const nested = await playtests.begin('game', signal, 'agent', '/private/games/Secret')
  expect(read).toHaveBeenLastCalledWith(3, undefined)
  first[Symbol.dispose]()
  second[Symbol.dispose]()
  expect(read).toHaveBeenLastCalledWith(1, 'game')
  nested[Symbol.dispose]()
  close()
})
