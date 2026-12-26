/**
 * The choice of game engines through a profile that the Loader boots with the real Settings service and configuration
 * editor: `choose` saves it in the profile patch without remounting the plugin, the chosen engines install at once,
 * a restart keeps the choice, the engine that the user picks for a project joins it, and a write that has not seen the
 * latest choice is refused.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import Settings from '@deepseek-ai/dsh-settings'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { expect, it, onTestFinished, vi } from 'vitest'
import GameEngines, { type GameEngineId, type GameEnginesView, type GameEngineView } from '../src/index.ts'

/** Boot a profile whose bundle holds the game engines plugin beside the services it saves with. */
function profile() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-game-engines-')))
  let running: Context | undefined
  onTestFinished(async () => { try { await running?.fiber.dispose() } finally { rmSync(home, { recursive: true, force: true }) } })
  const dir = join(home, 'profiles', 'test')
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), ['- insert:', ...['config-editor', 'settings', 'typert', 'game-engines']
    .flatMap(id => [`    - id: ${id}`, `      name: cordis:${id}`]), ''].join('\n'))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const context: ProfileContext = {
    name: 'test', startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths: [], telemetryDisabledEnv: undefined,
  }
  return {
    saved: () => readFileSync(context.patchPath, 'utf8'),
    async start(): Promise<Context> {
      await running?.fiber.dispose()
      running = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', context), (root) => {
        root.provide('profileContext', context)
        Object.assign(root.loader.builtins, {
          'config-editor': ConfigEditor, settings: Settings, typert: TypertRegistry, 'game-engines': GameEngines,
        })
      })
      return running
    },
  }
}

/** Provide an engine that is missing until it installs; its installations are recorded. */
function provide(ctx: Context, id: GameEngineId) {
  let state: GameEngineView['state'] = 'missing'
  const install = vi.fn(async () => {
    state = 'ready'
    return { id, state }
  })
  ctx.get('gameEngines')!.provide({ id, view: async () => ({ id, state }), install, watch: () => () => {} })
  return install
}

const form = (ctx: Context) => ctx.settings.describe().find(descriptor => (descriptor.ns as string) === 'game-engines')!
const chosenInForm = (ctx: Context): unknown => (form(ctx).value as { engines?: unknown }).engines ?? null

it('saves Epic preparation only after sign-in and remembers the choice without opening the portal on startup', async () => {
  const app = profile()
  const engines = (await app.start()).gameEngines
  const login = Promise.withResolvers<boolean>()
  const connect = vi.fn(() => login.promise)
  const view = async (): Promise<GameEngineView> => ({ id: 'unreal', state: 'ready', metaHumanCoreData: 'included' })
  const provider = { id: 'unreal', view, install: view, watch: () => () => {}, connectMetaHuman: connect } as const
  engines.provide(provider)
  await expect(engines.setMetaHumanCloud(true)).rejects.toThrow('Choose Unreal')
  await engines.choose(['unreal'])
  expect(connect).not.toHaveBeenCalled()
  const stop = new AbortController()
  const stream = engines.follow(stop.signal)[Symbol.asyncIterator]()
  const state = async () => ((await stream.next()).value as GameEnginesView).engines[0]?.metaHumanCloud
  expect(await state()).toBe('off')
  await engines.setMetaHumanCloud(true)
  await engines.setMetaHumanCloud(true)
  expect(connect).toHaveBeenCalledOnce()
  expect(await state()).toBe('connecting')
  expect(engines.usesMetaHumanCloud()).toBe(false)
  login.resolve(true)
  await vi.waitFor(() => { expect(engines.usesMetaHumanCloud()).toBe(true) })
  // Saving the choice is a change of its own, which the stream may tell before the sign-in is over.
  let signedIn = await state()
  while (signedIn === 'connecting') signedIn = await state()
  expect(signedIn).toBe('on')
  stop.abort()
  expect(app.saved()).toContain('metaHumanCloud: true')
  const restarted = (await app.start()).gameEngines
  restarted.provide(provider)
  expect(restarted.usesMetaHumanCloud()).toBe(true)
  expect(connect).toHaveBeenCalledOnce()
  await restarted.setMetaHumanCloud(false)
  expect(restarted.usesMetaHumanCloud()).toBe(false)
  expect((await app.start()).gameEngines.usesMetaHumanCloud()).toBe(false)
})

it('keeps failed and cancelled Epic sign-ins off, even if the helper reports a late success', async () => {
  const app = profile()
  const engines = (await app.start()).gameEngines
  const view = async (): Promise<GameEngineView> => ({ id: 'unreal', state: 'ready', metaHumanCoreData: 'included' })
  const login = Promise.withResolvers<boolean>()
  const connect = vi.fn((_signal: AbortSignal) => login.promise).mockRejectedValueOnce(new Error('private detail')).mockResolvedValueOnce(false)
  engines.provide({ id: 'unreal', view, install: view, watch: () => () => {}, connectMetaHuman: connect })
  await engines.choose(['unreal'])
  for (let i = 0; i < 2; i++) {
    await engines.setMetaHumanCloud(true)
    await vi.waitFor(async () => {
      for await (const snapshot of engines.follow(new AbortController().signal)) {
        expect(snapshot.engines[0]).toEqual({ ...await view(), metaHumanCloud: 'failed' })
        break
      }
    })
  }
  await engines.setMetaHumanCloud(true)
  const cancel = engines.setMetaHumanCloud(false)
  expect(connect.mock.calls.at(-1)?.[0].aborted).toBe(true)
  login.resolve(true)
  await cancel
  expect(engines.usesMetaHumanCloud()).toBe(false)
  expect(app.saved()).not.toContain('metaHumanCloud: true')
})

it('saves the choice without restarting the plugin, installs what it names, and keeps it after a restart', async () => {
  const app = profile()
  const ctx = await app.start()
  const engines = ctx.get('gameEngines')!
  const entry = ctx.configEditor.entries().find(row => row.options.id === 'game-engines')!
  const { fiber } = entry
  const changed = vi.fn()
  ctx.on('game-engines/changed', changed)
  const installs = { godot: provide(ctx, 'godot'), unreal: provide(ctx, 'unreal') }
  // A new installation chose nothing: agents get Godot's tools, and nothing installs by itself.
  expect(chosenInForm(ctx)).toBeNull()
  expect([engines.chosen(), engines.offers('godot'), engines.offers('unreal')]).toEqual([undefined, true, false])
  expect([installs.godot, installs.unreal].flatMap(install => install.mock.calls)).toEqual([])

  await engines.choose(['unreal'])
  expect(entry.fiber === fiber).toBe(true)
  expect(changed).toHaveBeenCalledOnce()
  expect(engines.chosen()).toEqual(['unreal'])
  expect([engines.offers('godot'), engines.offers('unreal')]).toEqual([false, true])
  await vi.waitFor(() => { expect(installs.unreal).toHaveBeenCalledOnce() })
  expect(installs.godot).not.toHaveBeenCalled()

  await engines.choose(['unreal', 'godot'])
  expect(engines.chosen()).toEqual(['godot', 'unreal'])
  await vi.waitFor(() => { expect(installs.godot).toHaveBeenCalledOnce() })
  expect(installs.unreal).toHaveBeenCalledOnce()
  expect(app.saved()).toMatch(/engines: both\n/u)
  expect(chosenInForm(ctx)).toBe('both')

  const restarted = await app.start()
  expect(restarted.get('gameEngines')!.chosen()).toEqual(['godot', 'unreal'])
  const again = provide(restarted, 'godot')
  await vi.waitFor(() => { expect(again).toHaveBeenCalledOnce() })
  await restarted.get('gameEngines')!.choose(['godot'])
  expect(restarted.get('gameEngines')!.offers('unreal')).toBe(false)
  expect(app.saved()).toMatch(/engines: godot\n/u)
})

it('adds the engine of a new project to the choice, which installs it, and keeps the others', async () => {
  const app = profile()
  const ctx = await app.start()
  const engines = ctx.get('gameEngines')!
  const installs = { godot: provide(ctx, 'godot'), unreal: provide(ctx, 'unreal') }
  const folder = join(ctx.get('profileContext')!.home, 'Space Frogs')
  mkdirSync(folder)

  // Before a choice agents have Godot's tools, which they keep.
  await ctx.parallel('workspace/game-project-created', folder, 'unreal')
  expect(engines.chosen()).toEqual(['godot', 'unreal'])
  expect(await engines.projectEngine(folder)).toBe('unreal')
  await vi.waitFor(() => { expect([installs.godot, installs.unreal].map(install => install.mock.calls.length)).toEqual([1, 1]) })
  expect(app.saved()).toMatch(/engines: both\n/u)

  await engines.choose(['unreal'])
  await engines.pickForProject(folder, 'unreal')
  expect(engines.chosen()).toEqual(['unreal'])
  await engines.pickForProject(folder, 'godot')
  expect(engines.chosen()).toEqual(['godot', 'unreal'])
  expect(await engines.projectEngine(folder)).toBe('godot')
})

it('saves the engine of the first project as the choice of a user who made none', async () => {
  const ctx = await profile().start()
  const engines = ctx.get('gameEngines')!
  const install = provide(ctx, 'godot')
  const folder = join(ctx.get('profileContext')!.home, 'Space Frogs')
  mkdirSync(folder)
  await engines.pickForProject(folder, 'godot')
  expect(engines.chosen()).toEqual(['godot'])
  await vi.waitFor(() => { expect(install).toHaveBeenCalledOnce() })
})

it('refuses a write that has not seen the latest choice, as the window\'s adoption of Godot sends one', async () => {
  const ctx = await profile().start()
  const engines = ctx.get('gameEngines')!
  const { revision } = form(ctx)
  await engines.choose(['unreal'])
  const set = (value: string, expected: number) =>
    ctx.settings.mutate('game-engines', [{ op: 'set', path: ['engines'], value }], expected)
  await expect(set('godot', revision)).rejects.toMatchObject({ code: 'SETTINGS_CONFLICT' })
  expect(engines.chosen()).toEqual(['unreal'])
  await set('godot', form(ctx).revision)
  expect(engines.chosen()).toEqual(['godot'])
})
