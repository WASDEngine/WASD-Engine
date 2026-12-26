/** Project-wide stop, the tray's narrower stop, and the Windows diagnostic. No game or system tool runs here. */
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { ProjectWork } from '../src/playtests.ts'
import { readLibraries } from '../src/project-libraries.ts'
import { callTool, compose, text } from './composition.ts'
import { FakeEngine, writeEngineProject } from './other-engine.ts'

vi.mock('../src/project-libraries.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/project-libraries.ts')>(),
  projectLibraries: async () => [],
}))

const signal = new AbortController().signal

function game() {
  const exit = Promise.withResolvers<undefined>()
  return { stop: vi.fn(() => exit.promise), whenEnded: () => exit.promise, exit: () => { exit.resolve(undefined) } }
}

it('keeps agent games counted through process exit and leaves user games and jobs alone', async () => {
  const projects = new ProjectWork()
  const counts: number[] = []
  const unwatch = projects.watch(count => counts.push(count))
  const run = game()
  {
    using start = await projects.begin('.', signal, 'agent')
    start.launch(() => run)
  }
  using user = await projects.begin('.', signal, 'user')
  const played = user.launch(game)
  using check = await projects.begin('.', signal)
  const stop = projects.stopAgents()
  expect(run.stop).toHaveBeenCalledOnce()
  expect(played.stop).not.toHaveBeenCalled()
  expect(check.signal.aborted).toBe(false)
  expect(counts).toEqual([0, 1])
  run.exit()
  await stop
  expect(counts).toEqual([0, 1, 0])
  unwatch()
  played.exit()
})

it('stops every game and job within the registration, drains them before reopening, and spares nested projects', async () => {
  const projects = new ProjectWork()
  const folder = await realpath('.')
  const nested = join(folder, 'registered-child')
  const sibling = folder + '-other'
  const registered = [folder, nested, sibling]
  using agent = await projects.begin(join(folder, 'game'), signal, 'agent')
  const a = agent.launch(game)
  using user = await projects.begin(folder, signal, 'user')
  const b = user.launch(game)
  using outside = await projects.begin(sibling, signal, 'agent')
  using inside = await projects.begin(join(nested, 'game'), signal)
  const job = await projects.begin(folder, signal)
  const result = projects.release(folder, registered, signal)
  expect(a.stop).toHaveBeenCalledOnce()
  expect(b.stop).toHaveBeenCalledOnce()
  expect(job.signal.aborted).toBe(true)
  expect(outside.signal.aborted).toBe(false)
  expect(inside.signal.aborted).toBe(false)
  a.exit()
  b.exit()
  await expect(projects.begin(folder, signal)).rejects.toThrow('being released')
  job[Symbol.dispose]()
  expect(await result).toEqual({ stopped: 3, libraries: [] })
  using again = await projects.begin(folder, signal)
  expect(again.signal.aborted).toBe(false)
})

it('refuses an unregistered project and stops a pending tool start before it can launch', async () => {
  const composition = await compose()
  try {
    const { ctx, godot } = composition
    const id = brandString<WorkspaceId>('game')
    const folder = await realpath(composition.project)
    const entry = { path: folder }
    ctx.provide('workspaceRegistry', { get: (key: WorkspaceId) => key === id ? entry : undefined, list: () => [entry] } as never)
    await expect(godot.releaseProject(brandString<WorkspaceId>('unknown'), signal)).rejects.toThrow('no longer registered')
    const entered = Promise.withResolvers<undefined>()
    ctx.on('godot/prepare-project', (_path, cancel) => new Promise<void>((_resolve, reject) => {
      entered.resolve(undefined)
      cancel.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
    }))
    const counts: number[] = []
    const unwatch = godot.watchAgentPlaytests(count => counts.push(count))
    const start = callTool(composition, 'godot_run', { project: 'game' })
    await entered.promise
    expect(await godot.releaseProject(id, signal)).toEqual({ stopped: 1, libraries: [] })
    expect(text(await start)).toContain('stopped')
    expect(counts).toEqual([0, 1, 0])
    unwatch()
  } finally {
    await composition.cleanup()
  }
})

it.each(['tray', 'release'])('stops another engine during setup from the %s', async (stop) => {
  const composition = await compose()
  const { ctx, dir, godot, owner } = composition
  const resume = Promise.withResolvers<undefined>()
  try {
    const work = join(dir.root, 'work')
    const project = await writeEngineProject(join(work, 'world'))
    const engine = new FakeEngine(dir.fakeGodot, work)
    const entered = Promise.withResolvers<AbortSignal>()
    const open = engine.open.bind(engine)
    engine.open = async (agent, request, cancel) => {
      entered.resolve(cancel)
      await resume.promise
      return await open(agent, request, cancel)
    }
    godot.registerEngine(engine)
    const id = brandString<WorkspaceId>('world')
    const entry = { path: await realpath(project) }
    ctx.provide('workspaceRegistry', { get: () => entry, list: () => [entry] } as never)
    const counts: number[] = []
    const unwatch = godot.watchAgentPlaytests(count => counts.push(count))
    const start = godot.startGame(owner.agent, 'unreal', { project: 'world' }, signal)
    const cancel = await entered.promise
    const stopped = stop === 'tray' ? godot.stopAgentPlaytests() : godot.releaseProject(id, signal)
    expect(cancel.aborted).toBe(true)
    expect(counts).toEqual([0, 1])
    resume.resolve(undefined)
    await expect(start).rejects.toThrow('stopped')
    const result = await stopped
    if (stop === 'release') expect(result).toEqual({ stopped: 1, libraries: [] })
    expect(counts).toEqual([0, 1, 0])
    expect(godot.session(owner.agent).run).toBeUndefined()
    unwatch()
  } finally {
    resume.resolve(undefined)
    await composition.cleanup()
  }
})

it('reports only matching DLL owners as relative Windows paths, including spaces and non-ASCII names', () => {
  const root = 'C:\\My games\\星'
  const paths = ['c:\\My games\\星\\lib\\game.DLL', root + '-other\\game.dll', root + '\\..\\game.dll', root + '\\notes.txt', 'D:\\other.dll']
  const rows = paths.map(file => JSON.stringify({ file, process: 'editor', pid: 123 }))
  expect(readLibraries(root, rows.join('\r\n'))).toEqual([{ file: 'lib\\game.DLL', process: 'editor', pid: 123 }])
  const owners = Array.from({ length: 30 }, (_, id) => JSON.stringify({ file: paths[0], process: 'editor', pid: id + 1 }))
  expect(readLibraries(root, owners.join('\n'))).toHaveLength(20)
  const duplicate = JSON.stringify({ file: paths[0]?.toLowerCase(), process: 'Editor (Restart Manager)', pid: 123 })
  expect(readLibraries(root, [...rows, duplicate, owners[0]].join('\n'))).toEqual([
    { file: 'lib\\game.DLL', process: 'editor', pid: 123 },
    { file: 'lib\\game.DLL', process: 'editor', pid: 1 },
  ])
  expect(() => readLibraries(root, '{"pid":0}')).toThrow()
})

it('shares a single project name across sessions, hides it for multiple projects and never shares a path', async () => {
  const projects = new ProjectWork()
  const read = vi.fn()
  const close = projects.watch(read)
  using first = await projects.begin('.', signal, 'agent', 'Shooting Stars')
  using second = await projects.begin('.', signal, 'agent', 'Shooting Stars')
  expect(read).toHaveBeenLastCalledWith(2, 'Shooting Stars')
  const nested = await projects.begin('game', signal, 'agent', '/private/games/Secret')
  expect(read).toHaveBeenLastCalledWith(3, undefined)
  first[Symbol.dispose]()
  second[Symbol.dispose]()
  expect(read).toHaveBeenLastCalledWith(1, 'game')
  nested[Symbol.dispose]()
  close()
})

it('cancels a start whose folder is still resolving when the project is released', async () => {
  const projects = new ProjectWork()
  const folder = await realpath('.')
  const start = projects.begin(folder, signal, 'agent')
  const result = projects.release(folder, [folder], signal)
  await expect(start).rejects.toThrow('being released')
  await result
})
