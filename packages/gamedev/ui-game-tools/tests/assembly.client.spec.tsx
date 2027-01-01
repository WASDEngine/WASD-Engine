// @vitest-environment jsdom
/**
 * The Game tools tab in the assembled Web client: the web profile's bundle roster, the fork's overlay row included,
 * boots without a new boot-time Remote call, the Plugins page's Game tools tab lists the tools that Settings → General
 * does not switch with their logos, and a switch there writes through the plugin manager, with a toast that outlives the
 * tab. Settings › General has a switch for each AI model, which saves into the plugin that has its tools, and Settings has
 * no Open configuration file button, which the same roster without this package shows.
 */
import type { PluginInventorySnapshot } from '@deepseek-ai/dsh-api-remotes/client'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { fireEvent, screen, within } from '@testing-library/react'
import { afterAll, beforeAll, expect, vi } from 'vitest'
import {
  AMBIENTCG, BLENDER, BLENDER_ICON, ELEVENLABS, GAME_ADDONS, GODOT, IMAGE_GENERATION, MODEL_GENERATION, NANO_BANANA_ICON, OTHER, POLY_HAVEN,
} from './fixtures.client.ts'

usePinnedBrowserLanguages('en-US')

// jsdom has no scrolling implementation; Settings navigation uses the browser API.
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
afterAll(() => {
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

const PACKAGE = '@deepseek-ai/dsh-client-ui-game-tools'
const MODELS_PACKAGE = '@deepseek-ai/dsh-client-ui-settings-models'

const it = createClientTest({ roster: webApp.without([MODELS_PACKAGE]) }, { mount: true })
const itWithoutPackage = createClientTest({ roster: webApp.without([MODELS_PACKAGE, PACKAGE]) }, { mount: true })

/** Settings as a Host describes them whose profile has a configuration file that this computer can open. */
const WITH_DOCUMENT = { writable: true, hasDocument: true, namespaces: [] }

/**
 * Open Settings from the account menu.
 * @returns the dialog.
 */
function openSettings(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Account menu' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }))
  return screen.getByRole('dialog', { name: 'Settings' })
}

const SNAPSHOT: PluginInventorySnapshot = {
  managementAvailable: true,
  entries: [OTHER, AMBIENTCG, BLENDER, ELEVENLABS, GAME_ADDONS, GODOT, IMAGE_GENERATION, MODEL_GENERATION, POLY_HAVEN],
}

it('opens the Plugins page on the Game tools tab with each tool and its logo, without a boot-time Remote call', async ({ mock, remote, start }) => {
  expect(webApp.rows.map(row => row.name)).toContain(PACKAGE)
  remote.pluginInventory.list.mockResolvedValue(ok(SNAPSHOT))
  remote.pluginManager.listBundles.mockResolvedValue(ok([]))
  remote.pluginManager.listPlugins.mockResolvedValue(
    ok([OTHER, AMBIENTCG, BLENDER, ELEVENLABS, GAME_ADDONS, GODOT, IMAGE_GENERATION, MODEL_GENERATION, POLY_HAVEN]),
  )
  const client = await start()
  await vi.waitFor(() => {
    expect(client.ctx.slots.entries('plugins.tab').map(entry => entry.options.id)).toContain('game-tools')
  })
  expect(mock.log.calls('pluginInventory/list')).toHaveLength(0)

  fireEvent.click(screen.getByRole('button', { name: 'Plugins' }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Game tools' }))
  const list = await screen.findByRole('list', { name: 'Game tools' })
  const cards = within(list).getAllByRole('listitem')
  expect(cards.map(card => card.getAttribute('data-game-tool'))).toEqual([
    AMBIENTCG.moduleName, BLENDER.moduleName, GAME_ADDONS.moduleName, POLY_HAVEN.moduleName, IMAGE_GENERATION.moduleName,
  ])
  expect(cards.map(card => card.querySelector('img')?.getAttribute('src')))
    .toEqual([undefined, BLENDER_ICON, undefined, undefined, NANO_BANANA_ICON])
}, 60_000)

it('switches a tool from the Plugins page Game tools tab, and its toast stays when the tab closes', async ({ mock, remote, start }) => {
  remote.pluginInventory.list.mockResolvedValue(ok(SNAPSHOT))
  remote.pluginManager.listBundles.mockResolvedValue(ok([]))
  remote.pluginManager.listPlugins.mockResolvedValue(
    ok([OTHER, AMBIENTCG, BLENDER, ELEVENLABS, GAME_ADDONS, GODOT, IMAGE_GENERATION, MODEL_GENERATION, POLY_HAVEN]),
  )
  remote.pluginManager.setPluginEnabled.mockResolvedValue(ok({
    changed: true, application: 'restart-required', restartReason: 'no-hmr', stage: 'enable', target: IMAGE_GENERATION.entryId, enabled: true,
  }))
  await start()
  fireEvent.click(screen.getByRole('button', { name: 'Plugins' }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Game tools' }))
  const images = await screen.findByRole('switch', { name: 'Enable Nano Banana' })
  expect(images.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByRole('switch', { name: 'Enable Blender' }).getAttribute('aria-checked')).toBe('true')
  const before = mock.log.calls('pluginManager/listPlugins').length
  fireEvent.click(images)
  await vi.waitFor(() => { expect(remote.pluginManager.setPluginEnabled).toHaveBeenCalledWith(IMAGE_GENERATION.entryId, true) })
  await vi.waitFor(() => { expect(mock.log.calls('pluginManager/listPlugins').length).toBeGreaterThan(before) })
  const restart = 'Restart WASD Engine to apply the change to Nano Banana. This profile applies changes only at startup.'
  expect(await screen.findByText(restart)).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'My plugins' }))
  expect(screen.queryByRole('switch', { name: 'Enable Nano Banana' })).toBeNull()
  expect(screen.getByText(restart)).toBeTruthy()
}, 60_000)

it('switches the AI models in Settings › General, each in the plugin that has its tools', async ({ remote, start }) => {
  const saved: Record<string, Record<string, boolean>> = {
    'image-generation': { enabled: true }, 'model-generation': { enabled: false }, elevenlabs: { voice: true, soundEffects: true, music: true },
  }
  const namespace = (ns: string) => ({
    ns, autoGenerate: false, applies: 'live' as const, secrets: [], revision: 3, value: { ...saved[ns] },
    schema: { type: 'object', dict: Object.fromEntries(Object.keys(saved[ns] ?? {}).map(field => [field, { type: 'boolean', meta: {} }])) },
  })
  remote.settings.describe.mockImplementation(async () => ok({ ...WITH_DOCUMENT, namespaces: Object.keys(saved).map(namespace) }))
  remote.settings.mutate.mockImplementation(async (ns, operations) => {
    for (const operation of operations) if (operation.op === 'set') saved[ns] = { ...saved[ns], [String(operation.path[0])]: operation.value === true }
    return ok(namespace(ns))
  })
  await start()
  const settings = openSettings()
  fireEvent.click(within(settings).getByRole('button', { name: 'General' }))
  const row = await within(settings).findByRole('group', { name: 'AI models' })
  const shown = () => within(row).getAllByRole('switch').map(item => [item.getAttribute('aria-label'), item.getAttribute('aria-checked')])
  expect(shown()).toEqual([['Image', 'true'], ['3D Models', 'false'], ['Music', 'true'], ['Sound Effects', 'true'], ['Voice', 'true']])
  fireEvent.click(within(row).getByRole('switch', { name: '3D Models' }))
  fireEvent.click(within(row).getByRole('switch', { name: 'Voice' }))
  await vi.waitFor(() => {
    expect(saved).toEqual({
      'image-generation': { enabled: true }, 'model-generation': { enabled: true }, elevenlabs: { voice: false, soundEffects: true, music: true },
    })
  })
  expect(shown()).toEqual([['Image', 'true'], ['3D Models', 'true'], ['Music', 'true'], ['Sound Effects', 'true'], ['Voice', 'false']])
}, 60_000)

it('shows no Open configuration file button in the header of Settings', async ({ remote, start }) => {
  remote.settings.describe.mockResolvedValue(ok(WITH_DOCUMENT))
  const client = await start()
  const settings = openSettings()
  await client.ctx.configForms.describe().ensure()
  // The button is still registered, under the id whose place this package takes.
  expect(client.ctx.slots.entries('settings.action').map(entry => entry.options.id)).toEqual(['open-document', 'open-document'])
  expect(within(settings).queryByRole('button', { name: 'Open configuration file' })).toBeNull()
  expect(within(settings).getByRole('button', { name: 'Close' })).toBeTruthy()
}, 60_000)

itWithoutPackage('shows the Open configuration file button without this package', async ({ remote, start }) => {
  remote.settings.describe.mockResolvedValue(ok(WITH_DOCUMENT))
  await start()
  expect(await within(openSettings()).findByRole('button', { name: 'Open configuration file' })).toBeTruthy()
}, 60_000)
