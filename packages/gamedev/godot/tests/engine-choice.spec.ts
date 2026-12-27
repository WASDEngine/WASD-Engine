/**
 * Godot as one of the engines that the user chooses: agents get its tools while the user builds games with it, it
 * downloads once it is chosen, a game start and an import wait for that download, and the Game tab shows the chosen
 * engine for a folder without a project.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readdir, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import GameEngines, { type GameEngineId, type GameEngineProvider, type GameEngineView } from '@deepseek-ai/dsh-game-engines'
import type { GameMcpProvider } from '@deepseek-ai/dsh-game-mcp'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../src/index.ts'
import { GodotRuntimeManager, RUNTIME_MISSING_MESSAGE } from '../src/runtime.ts'
import type { GodotFollowItem, GodotRuntimeView } from '../src/types.ts'
import { compose, type Composition, type CompositionOptions } from './composition.ts'
import { scratch, until } from './helpers.ts'
import { ENGINE_READY, FakeEngine, writeEngineProject } from './other-engine.ts'

const posix = process.platform === 'win32' ? describe.skip : describe
const signal = new AbortController().signal
/** The composition's live Session. */
const OWNER = SessionId('owner')
/** This computer, as the runtime release names its build. */
const COMPUTER = `${process.platform}-${process.arch}`

const cleanups: (() => unknown)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** The service that holds the user's choice, which a spec changes as the window does. */
class Choice {
  /** How Godot installs, once its plugin provided it. */
  godot: GameEngineProvider | undefined

  constructor(private readonly ctx: Context, private engines: readonly GameEngineId[] | undefined) {}

  chosen(): readonly GameEngineId[] | undefined { return this.engines }
  offers(id: GameEngineId): boolean { return this.engines?.includes(id) ?? id === 'godot' }
  /** The engine that the user picked for the Session's project. */
  picked: GameEngineId | undefined
  async projectEngine(): Promise<GameEngineId | undefined> { return this.picked }
  provide(provider: GameEngineProvider): () => void {
    this.godot = provider
    return () => { this.godot = undefined }
  }

  /** Change the choice. */
  choose(...engines: GameEngineId[]): void {
    this.engines = engines
    this.ctx.emit('game-engines/changed')
  }
}

interface Chosen extends Composition {
  readonly choice: Choice
}

async function composed(options: CompositionOptions = {}): Promise<Composition> {
  const composition = await compose(options)
  cleanups.push(() => composition.cleanup())
  return composition
}

/** Compose the plugin beside a choice of engines. */
async function chosen(engines: readonly GameEngineId[] | undefined, config: Partial<Config> = {}): Promise<Chosen> {
  let choice: Choice | undefined
  const composition = await composed({
    config,
    services: (ctx) => {
      choice = new Choice(ctx, engines)
      ctx.provide('gameEngines', choice as never)
    },
  })
  return { ...composition, choice: choice as Choice }
}

/** What agents get of the plugin: whether its tools and its section of the system prompt are there. */
async function offered({ ctx }: Composition): Promise<{ readonly tools: boolean[]; readonly guide: boolean }> {
  const { sections } = await ctx.systemPrompt.assemble()
  return {
    tools: ['godot_run', 'godot_play', 'godot_check'].map(name => ctx.tools.get(name) !== undefined),
    guide: sections.some(section => section.name === 'godot'),
  }
}
const OFFERED = { tools: [true, true, true], guide: true }
const WITHDRAWN = { tools: [false, false, false], guide: false }

describe('the tools of a Godot that the user chooses', () => {
  it('reach agents while the user builds games with Godot, and before a choice', async () => {
    const c = await chosen(undefined)
    expect(await offered(c)).toEqual(OFFERED)
    c.choice.choose('unreal')
    expect(await offered(c)).toEqual(WITHDRAWN)
    c.choice.choose('godot', 'unreal')
    expect(await offered(c)).toEqual(OFFERED)
    c.choice.choose('godot')
    expect(await offered(c)).toEqual(OFFERED)
    c.choice.choose('unreal')
    c.choice.choose('unreal')
    expect(await offered(c)).toEqual(WITHDRAWN)
    await c.unload()
    expect(c.choice.godot).toBeUndefined()
    c.choice.choose('godot')
    expect(await offered(c)).toEqual(WITHDRAWN)
  })

  it('reach agents again once the plugin that holds the choice is gone', async () => {
    const c = await composed()
    expect(await offered(c)).toEqual(OFFERED)
    const holder = c.ctx.plugin((ctx: Context) => { ctx.provide('gameEngines', new Choice(ctx, ['unreal']) as never) })
    await holder
    await vi.waitFor(async () => { expect(await offered(c)).toEqual(WITHDRAWN) })
    await holder.dispose()
    expect(await offered(c)).toEqual(OFFERED)
  })

  it('reach agents of other apps through WASD Engine\'s MCP server under the same choice', async () => {
    const providers = new Set<GameMcpProvider>()
    const c = await chosen(['unreal'])
    c.ctx.provide('gameMcp', {
      provide: (provider: GameMcpProvider) => {
        providers.add(provider)
        return () => { providers.delete(provider) }
      },
    } as never)
    c.choice.choose('godot')
    await vi.waitFor(() => { expect([...providers].map(provider => provider.id)).toEqual(['godot']) })
    c.choice.choose('unreal')
    await vi.waitFor(() => { expect(providers.size).toBe(0) })
  })
})

/** What a served release does instead of answering at once. */
interface ReleaseOptions {
  /** Answers the archive only once this settled. */
  readonly until?: Promise<unknown>
  /** Refuses the archive. */
  readonly refused?: boolean
  /** Serves another archive than the manifest lists. */
  readonly changed?: boolean
  /** The path whose answer does not go on: the archive arrives in part, and the export templates not at all. */
  readonly stalls?: '/runtime.tar.gz' | '/templates.tpz'
}

/** Serve a release of Godot's runtime for this computer, whose runner is the fake one, and nothing else. */
async function release({ until: held, refused = false, changed = false, stalls }: ReleaseOptions = {}) {
  const files = await scratch('release')
  cleanups.push(() => files.cleanup())
  const path = join(files.root, 'runtime.tar.gz')
  execFileSync('tar', ['-czf', path, '-C', files.root, 'fake-godot', 'fake-libgodot'])
  const archive = await readFile(path)
  const artifact = {
    url: 'runtime.tar.gz', bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), runner: 'fake-godot', library: 'fake-libgodot',
  }
  const manifest = { format: 1, version: '4.8-wasd.3', godot: '4.8-stable', artifacts: { [COMPUTER]: artifact } }
  const requests: string[] = []
  const abandoned: string[] = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    response.on('close', () => { if (!response.writableEnded) abandoned.push(request.url ?? '') })
    if (request.url === '/manifest.json') response.end(JSON.stringify(manifest))
    else if (request.url === stalls) {
      if (stalls === '/runtime.tar.gz') response.write(archive.subarray(0, 100))
    } else if (request.url === '/runtime.tar.gz' && !refused) void Promise.resolve(held).then(() => { response.end(changed ? Buffer.concat([archive, archive]) : archive) })
    else response.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a TCP listener')
  const origin = `http://127.0.0.1:${String(address.port)}`
  return {
    requests,
    /** The requests that the plugin gave up before their answer ended. */
    abandoned,
    config: {
      runnerPath: '', libgodotPath: '', runtimeManifestUrl: `${origin}/manifest.json`, runtimeManifestSha256: '', runtimePlatforms: [COMPUTER],
      webTemplateArchiveUrl: `${origin}/templates.tpz`,
    } satisfies Partial<Config>,
  }
}

const DOWNLOADED = { id: 'godot', state: 'ready', version: '4.8' }

/** The warnings that the plugin logged. */
function warnings({ ctx }: Composition): string[] {
  return ctx.logger.buffer.filter(message => message.type === 'warn').map(message => String(message.args[0])).filter(message => message.startsWith('Godot plugin: '))
}

posix('the installation of a Godot that the user chooses', () => {
  it('starts with the choice and gets the Web template afterwards, whose failure only a share of a game has to mend', async () => {
    const { requests, config } = await release()
    const c = await composed({ config, services: ctx => ctx.plugin(GameEngines, { engines: 'godot' }) })
    await vi.waitFor(async () => {
      expect((await c.ctx.gameEngines.follow(signal)[Symbol.asyncIterator]().next()).value).toEqual({ chosen: ['godot'], engines: [DOWNLOADED] })
    }, { timeout: 10_000 })
    await until(() => warnings(c).length > 0)
    expect(requests).toEqual(['/manifest.json', '/runtime.tar.gz', '/templates.tpz'])
    expect(warnings(c)).toEqual([expect.stringMatching(/^Godot plugin: the Web export template is not downloaded yet: .*404/u)])
  })

  it('is reported to the choice of engines as it goes on', async () => {
    const held = Promise.withResolvers<undefined>()
    const { requests, config } = await release({ until: held.promise })
    const c = await chosen(undefined, config)
    const godot = c.choice.godot as GameEngineProvider
    expect(godot.id).toBe('godot')
    expect(await godot.view(signal)).toEqual({ id: 'godot', state: 'missing', message: RUNTIME_MISSING_MESSAGE })
    expect(requests).toEqual([])
    const seen: GameEngineView[] = []
    const unwatch = godot.watch(() => { void godot.view(signal).then((view) => { seen.push(view) }) })
    const installed = godot.install(signal)
    await until(() => requests.includes('/runtime.tar.gz'))
    expect(await godot.view(signal)).toEqual({ id: 'godot', state: 'installing' })
    held.resolve(undefined)
    expect(await installed).toEqual(DOWNLOADED)
    await until(() => seen.some(view => view.state === 'ready'))
    expect(seen).toContainEqual({
      id: 'godot', state: 'installing',
      progress: { phase: 'extracting', receivedBytes: expect.any(Number) as number, totalBytes: expect.any(Number) as number },
    })
    unwatch()
    const count = seen.length
    expect(await godot.install(signal)).toEqual(DOWNLOADED)
    expect(seen).toHaveLength(count)
    expect(requests.filter(request => request !== '/templates.tpz')).toEqual(['/manifest.json', '/runtime.tar.gz'])
  })

  it('tells agents of other apps when Godot is there', async () => {
    const held = Promise.withResolvers<undefined>()
    const { requests, config } = await release({ until: held.promise })
    const c = await chosen(['godot'], config)
    const providers: GameMcpProvider[] = []
    c.ctx.provide('gameMcp', { provide: (provider: GameMcpProvider) => { providers.push(provider); return () => {} } } as never)
    await until(() => providers.length === 1)
    const status = async (): Promise<unknown> => await providers[0]?.status(signal)
    expect(await status()).toEqual({ state: 'unavailable', message: RUNTIME_MISSING_MESSAGE })
    const installed = c.choice.godot?.install(signal)
    await until(() => requests.includes('/runtime.tar.gz'))
    expect(await status()).toEqual({ state: 'starting', message: 'WASD Engine is installing the Godot runtime.' })
    held.resolve(undefined)
    expect(await installed).toEqual(DOWNLOADED)
    expect(await status()).toEqual({ state: 'ready' })
  })

  it('reports why it failed, and that this computer has no build', async () => {
    const { config } = await release({ refused: true })
    const failing = await chosen(undefined, config)
    expect(await failing.choice.godot?.install(signal)).toMatchObject({ id: 'godot', state: 'failed', message: expect.stringContaining('404') as string })
    expect(warnings(failing)).toEqual([])
    const none = await release()
    const unsupported = await chosen(['godot'], { ...none.config, runtimePlatforms: ['plan9-mips'] })
    const view = await unsupported.choice.godot?.view(signal)
    expect(view).toEqual({ id: 'godot', state: 'unsupported', message: expect.stringContaining(`no build for this computer (${COMPUTER}), only for plan9-mips.`) as string })
    expect(await unsupported.choice.godot?.install(signal)).toEqual(view)
    await expect(unsupported.godot.run(OWNER, {}, signal)).rejects.toMatchObject({ code: 'godot/runtime-unavailable', message: view?.message })
    expect(none.requests).toEqual([])
  })
})

posix('the downloads of the plugin', () => {
  it('end with it, which waits until their partial files are removed', async () => {
    const { abandoned, config } = await release({ stalls: '/runtime.tar.gz' })
    const c = await chosen(['godot'], config)
    const folder = join(c.dir.root, 'data', 'runtime')
    const installing = c.choice.godot?.install(signal)
    // The lock of the runtime's folder is there first, before the plugin asks for anything.
    await until(async () => (await readdir(folder).catch(() => [])).some(name => name.startsWith('.download-')))
    await c.unload()
    expect(await readdir(folder)).toEqual([])
    expect(await installing).toMatchObject({ id: 'godot', state: 'failed' })
    await until(() => abandoned.includes('/runtime.tar.gz'))
  })

  it('end with it also after the installation, and the plugin warns about nothing that it ended', async () => {
    const { requests, abandoned, config } = await release({ stalls: '/templates.tpz' })
    const c = await chosen(['godot'], config)
    expect(await c.choice.godot?.install(signal)).toEqual(DOWNLOADED)
    await until(() => requests.includes('/templates.tpz'))
    await c.unload()
    await until(() => abandoned.includes('/templates.tpz'))
    expect(warnings(c)).toEqual([])
  })

  it('that were cut off leave files, which its next start a day later removes', async () => {
    const dir = await scratch('downloads')
    cleanups.push(() => dir.cleanup())
    const folders = ['runtime', 'templates'].map(folder => join(dir.root, folder))
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000)
    for (const folder of folders) {
      await mkdir(join(folder, '.staging-old', 'files'), { recursive: true })
      for (const name of ['.download-new', '.download-old', 'finished']) await writeFile(join(folder, name), '')
      for (const name of ['.download-old', '.staging-old', 'finished']) await utimes(join(folder, name), yesterday, yesterday)
      // It stands for a file that another Host deletes meanwhile, which cannot be read.
      await symlink('nowhere', join(folder, '.download-gone'))
    }
    await composed({ config: { dataRoot: dir.root } })
    // A recent one may belong to another Host that downloads right now.
    await vi.waitFor(async () => {
      for (const folder of folders) expect((await readdir(folder)).sort()).toEqual(['.download-gone', '.download-new', 'finished'])
    })
  })
})

posix('a game while Godot is not there', () => {
  it('waits for the download of a Godot that the user chose, as does an import', async () => {
    const held = Promise.withResolvers<undefined>()
    const { requests, config } = await release({ until: held.promise })
    const c = await chosen(['godot'], config)
    const install = vi.spyOn(GodotRuntimeManager.prototype, 'install')
    cleanups.push(() => { install.mockRestore() })
    const playing = c.godot.run(OWNER, {}, signal)
    const importing = c.godot.importProject(c.project, signal)
    const controller = new AbortController()
    const cancelled = c.godot.importProject(c.project, controller.signal)
    await until(() => install.mock.calls.length === 3 && requests.includes('/runtime.tar.gz'))
    // A cancelled call leaves the download running.
    controller.abort(new Error('the call was cancelled'))
    await expect(cancelled).rejects.toThrow('the call was cancelled')
    held.resolve(undefined)
    expect(await playing).toMatchObject({ runtime: 'libgodot', projectDir: c.project })
    expect(await importing).toMatchObject({ issues: [] })
    expect(requests.filter(request => request === '/runtime.tar.gz')).toHaveLength(1)
  })

  it('downloads Godot for a call before the user chose the engines, whose agents get the Godot tools', async () => {
    const { requests, config } = await release()
    const c = await chosen(undefined, config)
    expect(requests).toEqual([])
    expect(await c.godot.run(OWNER, {}, signal)).toMatchObject({ runtime: 'libgodot', projectDir: c.project })
    expect(requests.filter(request => request === '/runtime.tar.gz')).toHaveLength(1)
  })

  it('downloads nothing for a call once the user chose another engine', async () => {
    const { requests, config } = await release()
    const c = await chosen(['unreal'], config)
    expect(await c.godot.importProject(c.project, signal)).toBeUndefined()
    expect(requests).toEqual([])
  })

  it('waits for a download that the user started in the Game tab, and else says how to get Godot', async () => {
    const held = Promise.withResolvers<undefined>()
    const { requests, config } = await release({ until: held.promise })
    const c = await composed({ config })
    await expect(c.godot.run(OWNER, {}, signal)).rejects.toMatchObject({ code: 'godot/runtime-unavailable', message: RUNTIME_MISSING_MESSAGE })
    expect(await c.godot.importProject(c.project, signal)).toBeUndefined()
    expect(requests).toEqual([])
    const installing = c.godot.installRuntime('libgodot', signal)
    await until(() => requests.includes('/runtime.tar.gz'))
    const playing = c.godot.run(OWNER, {}, signal)
    held.resolve(undefined)
    expect(await installing).toMatchObject({ state: 'ready', kind: 'libgodot', version: '4.8-stable' })
    expect(await playing).toMatchObject({ runtime: 'libgodot' })
  })

  it('says why Godot could not be installed, and tries again with the next start', async () => {
    const { requests, config } = await release({ refused: true })
    const c = await chosen(['godot', 'unreal'], config)
    await expect(c.godot.run(OWNER, {}, signal)).rejects.toMatchObject({
      code: 'godot/runtime-unavailable', message: expect.stringMatching(/^Godot could not be installed: .*404/u) as string,
    })
    expect(await c.godot.importProject(c.project, signal)).toBeUndefined()
    expect(requests.filter(request => request === '/manifest.json')).toHaveLength(2)
  })

  it('downloads a file that is not the expected one again only when the user asks, and says so to agents', async () => {
    const { requests, config } = await release({ changed: true })
    const c = await chosen(['godot'], config)
    const reason = /^Godot could not be installed: .* The file on its server is not the one that this version of WASD Engine expects;/u
    for (const _call of [1, 2]) {
      await expect(c.godot.run(OWNER, {}, signal)).rejects.toMatchObject({
        code: 'godot/runtime-unavailable', message: expect.stringMatching(reason) as string,
      })
    }
    expect(await c.choice.godot?.install(signal)).toMatchObject({ id: 'godot', state: 'failed', wrongFile: true })
    const downloads = (): number => requests.filter(request => request === '/runtime.tar.gz').length
    expect(downloads()).toBe(1)
    expect(await c.godot.installRuntime('libgodot', signal)).toMatchObject({ state: 'failed', wrongFile: true })
    expect(downloads()).toBe(2)
    expect(await c.choice.godot?.install(signal, true)).toMatchObject({ id: 'godot', state: 'failed', wrongFile: true })
    expect(downloads()).toBe(3)
  })

  it('says that Godot is missing when its files are gone again right after the installation', async () => {
    const { config } = await release()
    const c = await chosen(['godot'], config)
    const install = vi.spyOn(GodotRuntimeManager.prototype, 'install').mockResolvedValue({ state: 'ready' })
    cleanups.push(() => { install.mockRestore() })
    await expect(c.godot.run(OWNER, {}, signal)).rejects.toMatchObject({ code: 'godot/runtime-unavailable', message: RUNTIME_MISSING_MESSAGE })
  })
})

/** The snapshot that a follow stream of a Session starts with. */
async function snapshot(c: Composition, sessionId: SessionId, followed: AbortSignal = signal): Promise<Extract<GodotFollowItem, { type: 'snapshot' }>> {
  const stream = c.godot.follow(sessionId, followed)[Symbol.asyncIterator]()
  const first = await stream.next()
  await stream.return?.()
  if (first.done === true || first.value.type !== 'snapshot') throw new Error('expected a snapshot')
  return first.value
}

/** The runtime view that a follow stream of a Session starts with. */
async function shown(c: Composition, sessionId: SessionId, followed: AbortSignal = signal): Promise<GodotRuntimeView> {
  return (await snapshot(c, sessionId, followed)).runtime
}

/** Configuration of a Host that has no Godot, whose streams look at the folder before their snapshot. */
const WITHOUT_GODOT = { runnerPath: '', libgodotPath: '', runtimePlatforms: [COMPUTER] }
const UNREAL_MISSING: GodotRuntimeView = { kind: 'unreal', state: 'missing' }

posix('the engine that the Game tab shows', () => {
  it('is the one that the user builds games with where the Session\'s folder holds no project, also after another choice', async () => {
    const c = await chosen(['godot'])
    await rm(c.project, { recursive: true })
    const engine = new FakeEngine(c.dir.fakeGodot, join(c.dir.root, 'work'))
    engine.wanted = false
    c.godot.registerEngine(engine)
    const controller = new AbortController()
    const items: GodotFollowItem[] = []
    const followed = (async () => { for await (const item of c.godot.follow(OWNER, controller.signal)) items.push(item) })()
    await until(() => items.length > 0)
    expect(items[0]).toMatchObject({ type: 'snapshot', runtime: { kind: 'libgodot', state: 'ready' } })
    engine.wanted = true
    c.choice.choose('unreal')
    await vi.waitFor(() => { expect(items.at(-1)).toEqual({ type: 'runtime', runtime: ENGINE_READY }) })
    const installing: GodotRuntimeView = { kind: 'unreal', state: 'installing' }
    engine.publish(installing)
    await vi.waitFor(() => { expect(items.at(-1)).toEqual({ type: 'runtime', runtime: installing }) })
    controller.abort()
    await followed
  })

  it('is the one that the user picked for the project, before its folder holds one', async () => {
    const c = await chosen(['godot', 'unreal'], WITHOUT_GODOT)
    await rm(c.project, { recursive: true })
    const engine = new FakeEngine(c.dir.fakeGodot, join(c.dir.root, 'work'))
    engine.current = UNREAL_MISSING
    c.godot.registerEngine(engine)
    // Both engines are chosen, so the folder is Godot's without a pick.
    expect(await shown(c, OWNER)).toMatchObject({ state: 'missing', message: RUNTIME_MISSING_MESSAGE })
    c.choice.picked = 'unreal'
    expect(await shown(c, OWNER)).toEqual(UNREAL_MISSING)
  })

  it('is the one that the user builds games with for a Session whose folder is gone, which stays where it is', async () => {
    const c = await chosen(['unreal'])
    const engine = new FakeEngine(c.dir.fakeGodot, join(c.dir.root, 'work'))
    engine.current = UNREAL_MISSING
    c.godot.registerEngine(engine)
    await rm(join(c.dir.root, 'work'), { recursive: true })
    const ensure = vi.spyOn(c.ctx.workingDirectory, 'ensure').mockRejectedValue(new Error('working-directory: directory does not exist'))
    expect(await shown(c, OWNER)).toEqual(UNREAL_MISSING)
    expect(ensure.mock.calls.length).toBe(0)
  })

  it('is the one of the game that runs while the Session\'s folder goes away', async () => {
    const c = await composed()
    c.godot.registerEngine(new FakeEngine(c.dir.fakeGodot, join(c.dir.root, 'work')))
    const { runId } = await c.godot.run(OWNER, {}, signal)
    await rename(join(c.dir.root, 'work'), join(c.dir.root, 'renamed'))
    vi.spyOn(c.ctx.workingDirectory, 'ensure').mockRejectedValue(new Error('working-directory: directory does not exist'))
    expect(await snapshot(c, OWNER)).toMatchObject({ run: { runId, runtime: 'libgodot' }, runtime: { kind: 'libgodot', state: 'ready' } })
  })

  it('comes from the folder of a Session without a live Agent, which is not resumed', async () => {
    const c = await composed({ config: WITHOUT_GODOT })
    const elsewhere = await writeEngineProject(join(c.dir.root, 'elsewhere'))
    c.godot.registerEngine(new FakeEngine(c.dir.fakeGodot, elsewhere))
    const cold = SessionId('cold')
    // This Host reads no Sessions, so the tab shows Godot, which the user builds games with.
    expect(await shown(c, cold)).toMatchObject({ state: 'missing' })
    const observation = {
      header: {} as { cwd?: string }, projections: undefined as { values: { workingDirectory: string | null } } | undefined,
    }
    const released = vi.fn()
    const observeSession = vi.fn(async () => ({ ...observation, [Symbol.dispose]: released }))
    c.ctx.provide('sessionQuery', { observeSession } as never)
    // The default folder holds a Godot project, and the folder that a Session was created in another engine's.
    expect(await shown(c, cold)).toMatchObject({ state: 'missing' })
    observation.header = { cwd: elsewhere }
    expect(await shown(c, cold)).toEqual(ENGINE_READY)
    observation.projections = { values: { workingDirectory: null } }
    expect(await shown(c, cold)).toEqual(ENGINE_READY)
    // A folder that the Session moved to comes before the one that it was created in.
    observation.projections = { values: { workingDirectory: c.project } }
    expect(await shown(c, cold)).toMatchObject({ state: 'missing' })
    expect(observeSession.mock.calls).toEqual(Array.from({ length: 4 }, () => [cold, { signal: expect.any(AbortSignal) as AbortSignal }]))
    expect(released).toHaveBeenCalledTimes(4)
    expect(c.sessionController.resumed).toEqual([])
  })

  it('is the one that the user builds games with for a Session that cannot be read, unless the stream ended', async () => {
    const c = await chosen(['unreal'])
    const engine = new FakeEngine(c.dir.fakeGodot, join(c.dir.root, 'work'))
    engine.current = UNREAL_MISSING
    c.godot.registerEngine(engine)
    const reads: AbortSignal[] = []
    const held = SessionId('held')
    c.ctx.provide('sessionQuery', {
      observeSession: async (sessionId: SessionId, options: { readonly signal: AbortSignal }) => {
        reads.push(options.signal)
        if (sessionId === held) await once(options.signal, 'abort')
        throw new Error('the Session has no log yet')
      },
    } as never)
    expect(await shown(c, SessionId('new'))).toEqual(UNREAL_MISSING)
    const controller = new AbortController()
    const left = shown(c, held, controller.signal)
    await until(() => reads.length === 2)
    controller.abort(new Error('the tab closed'))
    await expect(left).rejects.toThrow('the tab closed')
    expect(reads[1]?.aborted).toBe(true)
  })
})
