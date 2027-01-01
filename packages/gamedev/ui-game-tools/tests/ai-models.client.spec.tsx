// @vitest-environment jsdom
/**
 * The AI models row of Settings › General: its five switches by name and order with what the Host accepted, each pick
 * written into the setting of the plugin that has the tools and shown at once, what is left to see after a refused or a
 * failed write, in a read-only profile, and for a plugin that is off, and the registration, which lasts while the Host
 * serves any of the plugins.
 */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { bindSnapshotSelector, RemoteError, TestRemote, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AiModelsRow, type AiModelsInjected } from '../src/client/AiModelsRow.tsx'
import { apply, inject } from '../src/client/index.ts'
import { en, NS, zh } from '../src/client/locales.ts'

usePinnedBrowserLanguages('en-US')
afterEach(cleanup)

/** The settings of each plugin, by its entry. */
type Settings = Record<string, Record<string, boolean>>

/** What the Host serves for a profile whose user changed nothing. */
const SHIPPED: Settings = {
  'image-generation': { enabled: true },
  'model-generation': { enabled: false },
  elevenlabs: { voice: true, soundEffects: true, music: true },
}

/** One write, as the Remote gets it. */
type Operation = { op: 'set'; path: [string]; value: boolean }

/**
 * Load the browser plugin beside the real settings service, over a Host that holds these settings.
 * @param settings - the settings of each plugin that the Host serves.
 * @param writable - whether the Host accepts writes.
 * @returns the Host, and what the plugin registered.
 */
async function bench(settings: Settings = SHIPPED, writable = true) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const host = { settings: structuredClone(settings), revision: 1 }
  const view = (ns: string) => ({
    ns, autoGenerate: false, applies: 'live' as const, secrets: [], revision: host.revision, value: { ...host.settings[ns] },
    schema: { type: 'object', dict: Object.fromEntries(Object.keys(host.settings[ns] ?? {}).map(field => [field, { type: 'boolean', meta: {} }])) },
  })
  const answer = async () => ({
    ok: true as const, value: { writable, hasDocument: true, namespaces: Object.keys(host.settings).map(view) },
  })
  const mutate = vi.fn<(ns: string, operations: Operation[], revision: number) => Promise<{ ok: boolean }>>(async (ns, [operation]) => {
    if (operation !== undefined) (host.settings[ns] ??= {})[operation.path[0]] = operation.value
    host.revision += 1
    return { ok: true, value: view(ns) }
  })
  const list = vi.fn(async () => ({ ok: true as const, value: { entries: [] } }))
  const remote = new TestRemote(ctx, { settings: { describe: vi.fn(answer), mutate }, pluginInventory: { list } })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  ctx.slots.register({ name: 'root', children: { 'settings.general.item': { kind: 'list', scope: 'root' } } } as never, () => null)
  const fiber = ctx.plugin({ inject, apply })
  await fiber.await()
  await ctx.configForms.describe().ensure()
  const rows = () => ctx.slots.entries('settings.general.item')
  return {
    ctx, locale, host, mutate, fiber, rows,
    /** Tell the client that the Host's settings changed, as a write from another window does. */
    changed(ns: string): void {
      host.revision += 1
      remote.emit('settings/document-updated', [ns, host.revision])
    },
    /** Show the registered row, as the Settings page does. */
    show(): void {
      const { hooks, setOn } = (rows()[0]!.inject!() as object) as AiModelsInjected
      render(<AiModelsRow {...{
        useImageGeneration: bindSnapshotSelector(hooks.imageGeneration), useModelGeneration: bindSnapshotSelector(hooks.modelGeneration),
        useElevenLabs: bindSnapshotSelector(hooks.elevenLabs), usePicks: bindSnapshotSelector(hooks.picks),
        setOn, t: locale.bind(NS),
      } as ComponentProps<typeof AiModelsRow>} />)
    },
  }
}

/** Every switch of the row by its name, with whether it is on. */
function shown(): Record<string, boolean> {
  return Object.fromEntries(within(screen.getByRole('group')).getAllByRole('switch')
    .map(item => [item.getAttribute('aria-label') ?? '', item.getAttribute('aria-checked') === 'true']))
}

const pick = (name: string): void => { fireEvent.click(screen.getByRole('switch', { name })) }

describe('the switches', () => {
  it('name what agents can make, in order, with 3D models alone off in a profile whose user changed nothing', async () => {
    const b = await bench()
    b.show()
    const row = screen.getByRole('group', { name: 'AI models', description: en.aiModelsDescription })
    expect([...row.querySelectorAll('[data-ai-model]')].map(model => model.textContent)).toEqual(['Image', '3D Models', 'Music', 'Sound Effects', 'Voice'])
    expect(Object.entries(shown())).toEqual([['Image', true], ['3D Models', false], ['Music', true], ['Sound Effects', true], ['Voice', true]])
    expect(within(row).getAllByRole('switch').every(item => !(item as HTMLButtonElement).disabled)).toBe(true)
    expect(screen.queryByText(en.aiModelMissing)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(b.mutate).not.toHaveBeenCalled()
  })

  it.each([
    ['Image', 'image-generation', 'enabled'],
    ['3D Models', 'model-generation', 'enabled'],
    ['Music', 'elevenlabs', 'music'],
    ['Sound Effects', 'elevenlabs', 'soundEffects'],
    ['Voice', 'elevenlabs', 'voice'],
  ])('save %s alone, in the %s plugin\'s %s, and back', async (name, entry, field) => {
    const b = await bench()
    b.show()
    const before = shown()
    const on = before[name] !== true
    pick(name)
    await vi.waitFor(() => { expect(b.host.settings[entry]?.[field]).toBe(on) })
    expect(shown()).toEqual({ ...before, [name]: on })
    pick(name)
    await vi.waitFor(() => { expect(b.host.settings).toEqual(SHIPPED) })
    expect(shown()).toEqual(before)
    expect(b.mutate.mock.calls.map(([ns, operations]) => [ns, operations]))
      .toEqual([on, !on].map(value => [entry, [{ op: 'set', path: [field], value }]]))
  })

  it('show each pick at once and until the last of a plugin\'s writes is answered', async () => {
    const b = await bench()
    b.show()
    const answers = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
    const save = b.mutate.getMockImplementation()!
    b.mutate.mockImplementation(async (...call) => {
      await answers[b.mutate.mock.calls.length - 1]!.promise
      return save(...call)
    })
    pick('Music')
    pick('Voice')
    const picked = { Image: true, '3D Models': false, Music: false, 'Sound Effects': true, Voice: false }
    expect(shown()).toEqual(picked)
    await vi.waitFor(() => { expect(b.mutate).toHaveBeenCalledOnce() })
    answers[0]!.resolve(undefined)
    await vi.waitFor(() => { expect(b.mutate).toHaveBeenCalledTimes(2) })
    expect(shown()).toEqual(picked)
    answers[1]!.resolve(undefined)
    await vi.waitFor(() => { expect(b.host.settings.elevenlabs).toEqual({ voice: false, soundEffects: true, music: false }) })
    expect(shown()).toEqual(picked)
  })

  it.each([
    ['refuses', async () => ({ ok: false, error: new RemoteError('gateway/internal', 'the profile changed', {}) })],
    ['never answers', async () => { throw new Error('Disconnected') }],
  ] as const)('go back and say so when the Host %s a pick, until the next one', async (_case, fail) => {
    const b = await bench()
    b.show()
    b.mutate.mockImplementationOnce(fail)
    pick('3D Models')
    expect(shown()['3D Models']).toBe(true)
    expect((await screen.findByRole('alert')).textContent).toBe(en.aiModelsFailed)
    expect(shown()['3D Models']).toBe(false)
    pick('3D Models')
    expect(screen.queryByRole('alert')).toBeNull()
    await vi.waitFor(() => { expect(b.host.settings['model-generation']).toEqual({ enabled: true }) })
    expect(shown()['3D Models']).toBe(true)
  })

  it('follow a change that another window saved', async () => {
    const b = await bench()
    b.show()
    b.host.settings['model-generation'] = { enabled: true }
    b.changed('model-generation')
    await vi.waitFor(() => { expect(shown()['3D Models']).toBe(true) })
  })

  it('cannot change a read-only profile', async () => {
    const b = await bench(SHIPPED, false)
    b.show()
    expect(Object.values(shown())).toEqual([true, false, true, true, true])
    for (const name of Object.keys(shown())) pick(name)
    expect(b.mutate).not.toHaveBeenCalled()
  })

  it('are off and say why for a plugin that is off or failed to start, which the Host does not serve', async () => {
    const b = await bench({ 'image-generation': { enabled: true }, 'model-generation': { enabled: false } })
    b.show()
    expect(shown()).toEqual({ Image: true, '3D Models': false, Music: false, 'Sound Effects': false, Voice: false })
    for (const name of ['Music', 'Sound Effects', 'Voice']) {
      expect(screen.getByRole<HTMLButtonElement>('switch', { name, description: en.aiModelMissing }).disabled, name).toBe(true)
    }
    expect(screen.getAllByText(en.aiModelMissing)).toHaveLength(3)
    pick('3D Models')
    await vi.waitFor(() => { expect(b.host.settings['model-generation']).toEqual({ enabled: true }) })
  })
})

describe('the registration', () => {
  it('lasts while the Host serves any of the plugins, after the game engines, and ends with the plugin', async () => {
    const b = await bench({})
    expect(b.rows()).toEqual([])
    b.host.settings['model-generation'] = { enabled: false }
    b.changed('model-generation')
    await vi.waitFor(() => { expect(b.rows()).toHaveLength(1) })
    expect(b.rows()[0]).toMatchObject({ component: AiModelsRow, locale: NS, options: { id: 'ai-models', order: 81 } })
    delete b.host.settings['model-generation']
    b.changed('model-generation')
    await vi.waitFor(() => { expect(b.rows()).toEqual([]) })
    b.host.settings.elevenlabs = { voice: true, soundEffects: true, music: true }
    b.changed('elevenlabs')
    await vi.waitFor(() => { expect(b.rows()).toHaveLength(1) })
    await b.fiber.dispose()
    expect(b.rows()).toEqual([])
  })

  it('shows the row in the window\'s language', async () => {
    const b = await bench()
    b.locale.setLocale('zh')
    b.show()
    expect(Object.keys(shown())).toEqual([zh.aiModelImage, zh.aiModel3d, zh.aiModelMusic, zh.aiModelSoundEffects, zh.aiModelVoice])
  })
})
