/**
 * The browser half's registrations: the Remote mounts before the introduction's step, the row in Settings › General, and
 * the choice of a new game's engine in the two dialogs for a new game, and unmounts after them; the window reads the
 * engines once as it starts, then follows the Host only while something reads them, picks are saved through the Remote,
 * the Create a game project dialog learns the engine that it shows before a pick, and an introduction that finished
 * without asking for an engine gets Godot as its choice, once.
 */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { StaticRemoteAccess, stubConfigForm, TestRemote, usePinnedBrowserLanguages, type StubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { NewGameEngine, StartEngine, type StartEngineInjected } from '../src/client/EngineCards.tsx'
import { EnginesRow, type EnginesRowInjected } from '../src/client/EnginesRow.tsx'
import { EnginesStep, type EnginesInjected } from '../src/client/EnginesStep.tsx'
import { NS } from '../src/client/locales.ts'
import { FOLLOW_RETRY_INITIAL_MS } from '../src/client/model.ts'
import { inject, mountGameEngines } from '../src/client/mount.ts'
import type { GameEngineId, GameEnginesView } from '../src/types.ts'

usePinnedBrowserLanguages('en-US')

const CONTRIBUTION: TypertRemoteContribution = { package: '@deepseek-ai/dsh-game-engines', descriptors: [] }
const VIEW: GameEnginesView = { chosen: ['godot'], engines: [{ id: 'godot', state: 'ready', version: '4.8' }, { id: 'unreal', state: 'missing', needs: 'engine' }] }
type Answer = { ok: true; value: undefined } | { ok: false; error: { message: string } }

async function bench(allows: (action: string) => boolean = () => true) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  new StaticRemoteAccess(ctx, allows)
  const forms = new Map<string, StubConfigForm<never>>(['ui-settings-account', 'game-engines'].map(entry => [entry, stubConfigForm<never>()]))
  ctx.provide('configForms', { get: (entry: string) => forms.get(entry)!.scope } as never)
  const signals: AbortSignal[] = []
  const gameEngines = {
    follow: vi.fn(async function* (signal: AbortSignal): AsyncGenerator<GameEnginesView> {
      signals.push(signal)
      yield VIEW
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }) })
    }),
    choose: vi.fn<(engines: GameEngineId[]) => Promise<Answer>>(async () => ({ ok: true, value: undefined })),
    pickForProject: vi.fn<(projectDir: string, engine: GameEngineId) => Promise<Answer>>(async () => ({ ok: true, value: undefined })),
    installEngine: vi.fn<(engine: GameEngineId) => Promise<Answer>>(async () => ({ ok: true, value: undefined })),
    installOwnBuild: vi.fn<(engine: GameEngineId) => Promise<Answer>>(async () => ({ ok: true, value: undefined })),
    acceptTerms: vi.fn<(engine: GameEngineId, version: string, notice: string | undefined) => Promise<Answer>>(
      async () => ({ ok: true, value: undefined }),
    ),
    setMetaHumanCloud: vi.fn<(enabled: boolean) => Promise<Answer>>(async () => ({ ok: true, value: undefined })),
  }
  const remote = new TestRemote(ctx)
  const step = () => ctx.slots.entries('settings.account.onboarding.engines')
  const row = () => ctx.slots.entries('settings.general.item')
  const create = () => ctx.slots.entries('workspace.game-project.engine')
  const start = () => ctx.slots.entries('game-mcp.start.engine')
  const entries = () => [...step(), ...row(), ...create(), ...start()]
  /** What was registered when the Remote mounted and unmounted. */
  const order: string[] = []
  const record = (event: string): void => { order.push(`${event} with ${String(entries().length)} entries`) }
  Object.assign(remote, {
    $mount: async (contribution: TypertRemoteContribution) => {
      expect(contribution).toBe(CONTRIBUTION)
      record('mounted')
      remote.provideNamespaces({ gameEngines })
      return async () => { record('unmounted') }
    },
  })
  ctx.slots.register({
    name: 'root',
    children: {
      'settings.account.onboarding.engines': { kind: 'single', scope: 'root' },
      'settings.general.item': { kind: 'list', scope: 'root' },
      'workspace.game-project.engine': { kind: 'single', scope: 'root' },
      'game-mcp.start.engine': { kind: 'single', scope: 'root' },
    },
  } as never, () => null)
  return {
    ctx, gameEngines, signals, order, step, row, create, start, entries,
    mount: () => mountGameEngines(ctx, CONTRIBUTION),
    onboarding: forms.get('ui-settings-account')!,
    engines: forms.get('game-engines')!,
    warnings: () => ctx.logger.buffer.filter(message => message.type === 'warn').map(message => message.args.map(String).join(' ')),
  }
}

type Bench = Awaited<ReturnType<typeof bench>>
const injected = (entry: ReturnType<Bench['entries']>[number]): EnginesInjected & StartEngineInjected =>
  (entry.inject!() as object) as EnginesInjected & StartEngineInjected

describe('the registrations', () => {
  it('mount the Remote first and unmount it last', async () => {
    const b = await bench()
    expect(inject).toEqual(['remote', 'slots', 'locale', 'remoteAccess', 'configForms'])
    const unmount = await b.mount()
    expect(b.step().map(entry => [entry.component, entry.locale])).toEqual([[EnginesStep, NS]])
    expect(b.row().map(entry => [entry.component, entry.locale, entry.options.id, entry.options.order])).toEqual([[EnginesRow, NS, 'game-engines', 80]])
    expect([...b.create(), ...b.start()].map(entry => [entry.component, entry.locale])).toEqual([[NewGameEngine, NS], [StartEngine, NS]])
    // All of them show the same choice.
    expect(new Set(b.entries().map(entry => injected(entry).hooks.engines)).size).toBe(1)
    expect(b.ctx.locale.bind(NS)('step.title')).toBe('Choose your game engine')
    expect(b.onboarding.listenerCount() + b.engines.listenerCount()).toBe(2)
    await unmount()
    expect(b.entries()).toEqual([])
    expect(b.order).toEqual(['mounted with 0 entries', 'unmounted with 0 entries'])
    expect(b.onboarding.listenerCount() + b.engines.listenerCount()).toBe(0)
  })

  it('show nothing to a Peer that may not follow the engines', async () => {
    const b = await bench(action => action !== 'gameEngines/follow')
    await b.mount()
    expect(b.entries()).toEqual([])
    expect(b.ctx.bail('workspace/game-project-engine')).toBeUndefined()
  })

  it('unmount the Remote when they fail', async () => {
    const b = await bench()
    vi.spyOn(b.ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('registration failed') })
    await expect(b.mount()).rejects.toThrow('registration failed')
    expect(b.order).toEqual(['mounted with 0 entries', 'unmounted with 0 entries'])
  })
})

describe('the step and the row', () => {
  it('offer Epic sign-in only from Settings and report when the Host refuses the change', async () => {
    const b = await bench()
    await b.mount()
    expect(injected(b.step()[0]!)).not.toHaveProperty('setMetaHumanCloud')
    const { setMetaHumanCloud } = (b.row()[0]!.inject!() as object) as EnginesRowInjected
    expect(b.gameEngines.setMetaHumanCloud).not.toHaveBeenCalled()
    expect(await setMetaHumanCloud(true)).toBe(true)
    b.gameEngines.setMetaHumanCloud.mockResolvedValueOnce({ ok: false, error: { message: 'The profile is read-only.' } })
    expect(await setMetaHumanCloud(false)).toBe(false)
    expect(b.gameEngines.setMetaHumanCloud.mock.calls).toEqual([[true], [false]])
  })

  it('have the engines before anything shows them, follow the Host while something does, and stop with the plugin', async () => {
    const b = await bench()
    const unmount = await b.mount()
    const { engines } = injected(b.step()[0]!).hooks
    const followed = () => b.signals.map(signal => signal.aborted)
    await vi.waitFor(() => { expect(followed()).toEqual([true]) })
    expect(engines.getSnapshot().view).toEqual(VIEW)
    const leave = engines.subscribe(() => {})
    await vi.waitFor(() => { expect(followed()).toEqual([true, false]) })
    leave()
    await vi.waitFor(() => { expect(followed()).toEqual([true, true]) })
    engines.subscribe(() => {})
    await vi.waitFor(() => { expect(followed()).toEqual([true, true, false]) })
    await unmount()
    await vi.waitFor(() => { expect(followed()).toEqual([true, true, true]) })
  })

  it('read the engines ahead again after the Host told none', async () => {
    const b = await bench()
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    b.gameEngines.follow.mockImplementationOnce(async function* () { yield* [] })
    await b.mount()
    const { engines } = injected(b.step()[0]!).hooks
    await vi.waitFor(() => { expect(engines.getSnapshot()).toMatchObject({ view: null, unavailable: true }) })
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_INITIAL_MS)
    expect(engines.getSnapshot()).toMatchObject({ view: VIEW, unavailable: false })
    expect(b.signals.map(signal => signal.aborted)).toEqual([true])
  })

  it('follow the Host again after it ended the stream', async () => {
    const b = await bench()
    await b.mount()
    const { engines } = injected(b.step()[0]!).hooks
    await vi.waitFor(() => { expect(b.signals[0]?.aborted).toBe(true) })
    b.gameEngines.follow.mockImplementationOnce(async function* () { yield VIEW })
    engines.subscribe(() => {})
    await vi.waitFor(() => { expect(b.gameEngines.follow).toHaveBeenCalledTimes(3) })
    expect(engines.getSnapshot().view).toEqual(VIEW)
  })

  it('save picks, and say that a refused or lost one was not saved', async () => {
    const b = await bench()
    await b.mount()
    const { hooks: { engines }, toggle } = injected(b.row()[0]!)
    await vi.waitFor(() => { expect(engines.getSnapshot().view).toEqual(VIEW) })
    toggle('unreal')
    await vi.waitFor(() => { expect(b.gameEngines.choose).toHaveBeenCalledExactlyOnceWith(['godot', 'unreal']) })
    expect(engines.getSnapshot()).toMatchObject({ picked: ['godot', 'unreal'], saveFailed: false })
    b.gameEngines.choose.mockResolvedValueOnce({ ok: false, error: { message: 'The profile is read-only.' } })
    toggle('godot')
    await vi.waitFor(() => { expect(engines.getSnapshot().saveFailed).toBe(true) })
    b.gameEngines.choose.mockRejectedValueOnce(new Error('connection lost'))
    toggle('unreal')
    expect(engines.getSnapshot().saveFailed).toBe(false)
    await vi.waitFor(() => { expect(engines.getSnapshot().saveFailed).toBe(true) })
    expect(b.warnings()).toEqual([
      'game-engines: saving the choice failed The profile is read-only.',
      'game-engines: saving the choice failed Error: connection lost',
    ])
  })

  it('save the engine of a project, and log a save that was refused or lost', async () => {
    const b = await bench()
    await b.mount()
    const { pickForProject } = injected(b.start()[0]!)
    expect(await pickForProject('/games/Racer', 'unreal')).toBe(true)
    expect(b.gameEngines.pickForProject).toHaveBeenCalledExactlyOnceWith('/games/Racer', 'unreal')
    b.gameEngines.pickForProject.mockResolvedValueOnce({ ok: false, error: { message: 'The project is gone.' } })
    expect(await pickForProject('/games/Racer', 'godot')).toBe(false)
    b.gameEngines.pickForProject.mockRejectedValueOnce(new Error('connection lost'))
    expect(await pickForProject('/games/Racer', 'godot')).toBe(false)
    expect(b.warnings()).toEqual([
      'game-engines: saving the engine of a project failed The project is gone.',
      'game-engines: saving the engine of a project failed Error: connection lost',
    ])
  })

  it('tell the Create a game project dialog which engine it shows before a pick, until the plugin unloads', async () => {
    const b = await bench()
    const answer = Promise.withResolvers<undefined>()
    b.gameEngines.follow.mockImplementationOnce(async function* () {
      await answer.promise
      yield VIEW
    })
    const unmount = await b.mount()
    const shown = (): string | undefined => b.ctx.bail('workspace/game-project-engine')
    expect(shown()).toBeUndefined()
    answer.resolve(undefined)
    await vi.waitFor(() => { expect(shown()).toBe('godot') })
    const { toggle } = injected(b.create()[0]!)
    toggle('godot')
    toggle('unreal')
    expect(shown()).toBe('unreal')
    await unmount()
    expect(shown()).toBeUndefined()
  })

  it('install an engine or WASD Engine\'s own build of it again, and log a call that was refused or lost', async () => {
    const b = await bench()
    await b.mount()
    const { install } = injected(b.step()[0]!)
    install('godot')
    expect(b.gameEngines.installEngine).toHaveBeenCalledExactlyOnceWith('godot')
    expect(b.gameEngines.installOwnBuild).not.toHaveBeenCalled()
    install('unreal', true)
    expect(b.gameEngines.installOwnBuild).toHaveBeenCalledExactlyOnceWith('unreal')
    expect(b.gameEngines.installEngine).toHaveBeenCalledTimes(1)
    b.gameEngines.installEngine.mockResolvedValueOnce({ ok: false, error: { message: 'No plugin provides it.' } })
    install('unreal')
    await vi.waitFor(() => { expect(b.warnings()).toHaveLength(1) })
    b.gameEngines.installEngine.mockRejectedValueOnce(new Error('connection lost'))
    install('unreal')
    await vi.waitFor(() => {
      expect(b.warnings()).toEqual(['game-engines: installing an engine failed No plugin provides it.', 'game-engines: installing an engine failed Error: connection lost'])
    })
  })

  it('accept an engine\'s license with the notice that they show, and say why when the Host refused it or the call was lost', async () => {
    const b = await bench()
    await b.mount()
    const { hooks: { engines }, accept } = injected(b.row()[0]!)
    engines.subscribe(() => {})
    await vi.waitFor(() => { expect(engines.getSnapshot().view).toEqual(VIEW) })
    accept('unreal', '2026-12-10')
    expect(b.gameEngines.acceptTerms).toHaveBeenCalledExactlyOnceWith('unreal', '2026-12-10', 'unreal-exports-v1')
    b.gameEngines.acceptTerms.mockResolvedValueOnce({ ok: false, error: { message: 'The data folder is read-only.' } })
    accept('unreal', '2026-12-10')
    await vi.waitFor(() => { expect(engines.getSnapshot().refused).toEqual({ engine: 'unreal', message: 'The data folder is read-only.' }) })
    b.gameEngines.acceptTerms.mockRejectedValueOnce(new Error('connection lost'))
    accept('unreal', '2026-12-10')
    await vi.waitFor(() => { expect(engines.getSnapshot().refused).toEqual({ engine: 'unreal', message: 'connection lost' }) })
    expect(b.warnings()).toEqual([
      'game-engines: accepting the license of an engine failed The data folder is read-only.',
      'game-engines: accepting the license of an engine failed Error: connection lost',
    ])
  })
})

describe('an introduction that finished without asking for an engine', () => {
  const finished = (completion: string | null) => ({ status: 'ready', value: { completion } as never }) as const
  const choice = (value: object) => ({ status: 'ready', value: value as never }) as const

  it.each(['completed', 'skipped', 'api-key'])('gets Godot as its choice, once (%s)', async (completion) => {
    const b = await bench()
    b.onboarding.publish(finished(completion))
    await b.mount()
    expect(b.engines.set).not.toHaveBeenCalled()
    // The Host leaves out a choice that was never made.
    b.engines.publish(choice({}))
    expect(b.engines.set).toHaveBeenCalledExactlyOnceWith('engines', 'godot')
    b.engines.publish(choice({ engines: null }))
    b.onboarding.publish(finished(completion))
    expect(b.engines.set).toHaveBeenCalledOnce()
  })

  it('gets it when the introduction is skipped later, and not while it runs', async () => {
    const b = await bench()
    b.engines.publish(choice({ engines: null }))
    b.onboarding.publish(finished(null))
    await b.mount()
    expect(b.engines.set).not.toHaveBeenCalled()
    b.onboarding.publish(finished('skipped'))
    expect(b.engines.set).toHaveBeenCalledExactlyOnceWith('engines', 'godot')
  })

  it('keeps a choice that was made', async () => {
    const b = await bench()
    b.engines.publish(choice({ engines: 'unreal' }))
    b.onboarding.publish(finished('completed'))
    await b.mount()
    expect(b.engines.set).not.toHaveBeenCalled()
  })

  it('logs a save that failed, and tries again when the settings change', async () => {
    const b = await bench()
    b.engines.set.mockRejectedValueOnce(new Error('connection lost'))
    b.engines.publish(choice({}))
    b.onboarding.publish(finished('completed'))
    await b.mount()
    await vi.waitFor(() => { expect(b.warnings()).toEqual(['game-engines: saving Godot as the choice failed Error: connection lost']) })
    expect(b.engines.set).toHaveBeenCalledOnce()
    // The settings that the form reads again once the connection is back.
    b.engines.publish(choice({}))
    expect(b.engines.set).toHaveBeenCalledTimes(2)
  })

  it('tries again after the Host refused the save, three times in all, and logs each refusal', async () => {
    const b = await bench()
    b.engines.set.mockResolvedValue(false)
    b.engines.publish(choice({}))
    b.onboarding.publish(finished('completed'))
    await b.mount()
    await vi.waitFor(() => { expect(b.engines.set).toHaveBeenCalledTimes(3) })
    await vi.waitFor(() => { expect(b.warnings()).toHaveLength(3) })
    expect(b.warnings()[2]).toBe('game-engines: the Host refused saving Godot as the choice, attempt 3 of 3')
    b.engines.publish(choice({}))
    expect(b.engines.set).toHaveBeenCalledTimes(3)
  })

  it('keeps the pick that made the Host refuse the save', async () => {
    const b = await bench()
    const refusal = Promise.withResolvers<boolean>()
    b.engines.set.mockReturnValueOnce(refusal.promise)
    b.engines.publish(choice({}))
    b.onboarding.publish(finished('completed'))
    await b.mount()
    await vi.waitFor(() => { expect(b.engines.set).toHaveBeenCalledOnce() })
    // The form reads the settings again after the refusal, and finds the pick that was saved meanwhile.
    b.engines.publish(choice({ engines: 'unreal' }))
    refusal.resolve(false)
    await vi.waitFor(() => { expect(b.warnings()).toHaveLength(1) })
    expect(b.engines.set).toHaveBeenCalledOnce()
  })
})
