// @vitest-environment jsdom
/**
 * The shipped Web client composition: the choice of game engines fills the Desktop introduction's step, adds a row to
 * Settings › General, and offers a new game's engine in the Create a game project and Start developing dialogs, and
 * unloading the plugin removes all of them. An introduction that stopped at the step comes back to it, saves a pick
 * through the Host, shows how its installation goes, and leads on to the next step. Godot becomes the choice of an
 * installation that finished the introduction before it asked. A pick in either dialog installs the engine, and the
 * project is created with it or keeps it.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { Config as OnboardingConfig } from '../../../client/ui-settings-account/src/config.ts'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { ok, type RemoteMock } from '@deepseek-ai/dsh-remote-mock'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import z from '@deepseek-ai/schemastery'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { NewGameEngine, StartEngine } from '../src/client/EngineCards.tsx'
import { EnginesRow } from '../src/client/EnginesRow.tsx'
import { EnginesStep } from '../src/client/EnginesStep.tsx'
import { en } from '../src/client/locales.ts'
import type { GameEnginesView } from '../src/types.ts'

const SELF = '@deepseek-ai/dsh-game-engines'
/** The settings schemas that the Host describes; a Client program cannot import the game engines' own `Config`. */
const SCHEMAS = {
  'ui-settings-account': OnboardingConfig,
  'game-engines': z.object({ engines: z.union(['godot', 'unreal', 'both', z.const(null)]).volatile() }),
}
const it = createClientTest({ roster: webApp })
const mounted = createClientTest({ roster: webApp.closure([SELF]) }, { mount: true })

beforeEach(() => {
  // The account plugin declares the introduction, and with it the step's slot, in the Desktop app only.
  vi.stubGlobal('dshDesktop', {})
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

/**
 * Answer the settings Remote from memory.
 * @param mock - the test's Remote.
 * @param progress - the introduction's saved progress.
 * @returns the saved settings of both plugins, and every write with the revision it named.
 */
function settings(mock: RemoteMock, progress: Readonly<Record<string, unknown>>) {
  const saved: Record<keyof typeof SCHEMAS, Record<string, unknown>> = {
    'ui-settings-account': { version: 1, step: 'welcome', purpose: null, process: null, workflow: null, completion: null, usage: 'compact', developerTools: false, ...progress },
    'game-engines': {},
  }
  const writes: { ns: string; field: string; value: unknown; revision: number | undefined }[] = []
  const namespace = (ns: keyof typeof SCHEMAS) => ({
    ns, autoGenerate: false, schema: JSON.parse(JSON.stringify(SCHEMAS[ns].toJSON())) as JsonValue,
    value: { ...saved[ns] } as JsonValue, applies: 'live' as const, secrets: [], revision: writes.filter(write => write.ns === ns).length + 7,
  })
  mock.remote.settings.describe.mockImplementation(async () => ok({
    writable: true, hasDocument: true, namespaces: (Object.keys(SCHEMAS) as (keyof typeof SCHEMAS)[]).map(namespace),
  }))
  mock.remote.settings.mutate.mockImplementation(async (ns, ops, revision) => {
    const key = ns as keyof typeof SCHEMAS
    for (const op of ops) {
      if (op.op !== 'set') continue
      saved[key][String(op.path[0])] = op.value
      writes.push({ ns: key, field: String(op.path[0]), value: op.value, revision })
    }
    return ok(namespace(key))
  })
  return { saved, writes }
}

it('fills the introduction\'s step, adds a row to Settings › General, and offers a new game\'s engine in both dialogs, until it unloads', async ({ mock, start }) => {
  settings(mock, { step: 'done', completion: 'completed', workflow: 'agent' })
  const c = await start()
  const step = () => c.ctx.slots.entries('settings.account.onboarding.engines').map(entry => entry.component)
  const row = () => c.ctx.slots.entries('settings.general.item').filter(entry => entry.component === EnginesRow)
  const create = () => c.ctx.slots.entries('workspace.game-project.engine').map(entry => entry.component)
  const develop = () => c.ctx.slots.entries('game-mcp.start.engine').map(entry => entry.component)
  await vi.waitFor(() => {
    expect([step(), create(), develop()]).toEqual([[EnginesStep], [NewGameEngine], [StartEngine]])
  })
  expect(row().map(entry => entry.options.id)).toEqual(['game-engines'])
  // The window reads the engines once as it starts, and follows them no further before one of them shows.
  await vi.waitFor(() => { expect(mock.log.streams('gameEngines/follow').map(stream => stream.state)).toEqual(['cancelled']) })

  await c.unload(SELF)
  expect([step(), row(), create(), develop()]).toEqual([[], [], [], []])
}, 60_000)

mounted('comes back to the step, saves a pick, shows its installation, and leads on', async ({ mock, start }) => {
  const { saved, writes } = settings(mock, { step: 'engines' })
  const views: Record<string, GameEnginesView> = {
    none: { chosen: null, engines: [{ id: 'godot', state: 'missing' }, { id: 'unreal', state: 'ready', version: '5.9', metaHumanCoreData: 'missing' }] },
    godot: { chosen: ['godot'], engines: [{ id: 'godot', state: 'installing', progress: { phase: 'downloading', receivedBytes: 10, totalBytes: 40 } }, { id: 'unreal', state: 'missing', version: '5.9', needs: 'agreement' }] },
  }
  mock.stream('gameEngines/follow', (_args, stream) => { stream.push(views['none']) })
  mock.unary('gameEngines/choose', ok(undefined))
  await start()
  mock.streams.push('account/watch', { type: 'snapshot', state: {
    status: 'credential-stored', attempt: null,
    links: { usageUrl: 'https://site.test/usage', topUpUrl: 'https://site.test/top_up' },
  } })
  const heading = await screen.findByRole('heading', { level: 1, name: en['step.title'] })
  expect(document.activeElement).toBe(heading)
  expect(await screen.findByText(en['status.coreDataMissing'])).toBeTruthy()
  expect(screen.queryByText(/Launcher/u)).toBeNull()
  expect(screen.queryByRole('button', { name: en['step.continue'] })).toBeNull()
  // The introduction stays at the saved step: it writes none by itself.
  expect(writes).toEqual([])

  await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: 'Godot' })) })
  expect(mock.log.calls('gameEngines/choose').map(call => call.args)).toEqual([[{ engines: ['godot'] }]])
  await act(async () => { mock.streams.push('gameEngines/follow', views['godot']) })
  const card = document.querySelector<HTMLElement>('[data-engine="godot"]')!
  await waitFor(() => { expect(within(card).getByRole('status').textContent).toBe('Downloading… 25%') })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['step.continue'] })) })
  // This roster has the plugin that sets another agent up, so the introduction asks how the user builds games.
  await waitFor(() => { expect(saved['ui-settings-account']['step']).toBe('workflow') })
  expect(screen.queryByRole('heading', { level: 1, name: en['step.title'] })).toBeNull()
  // The Host saves the pick; the window writes no choice of its own while the introduction runs.
  expect(writes.filter(write => write.ns === 'game-engines')).toEqual([])
}, 60_000)

/** The engines of a computer that has Godot alone, which the user builds games with. */
const GODOT_ONLY: GameEnginesView = { chosen: ['godot'], engines: [{ id: 'godot', state: 'ready', version: '4.8' }, { id: 'unreal', state: 'missing' }] }
/** The same while Unreal Engine installs. */
const UNREAL_INSTALLING: GameEnginesView = {
  chosen: ['godot'],
  engines: [
    { id: 'godot', state: 'ready', version: '4.8' },
    { id: 'unreal', state: 'installing', progress: { phase: 'downloading', receivedBytes: 10, totalBytes: 40 } },
  ],
}

/** The engine cards of a dialog: each one's name, what it says under it, and whether it is picked. */
const cards = (dialog: HTMLElement) => within(dialog).getAllByRole<HTMLInputElement>('radio').flatMap((radio) => {
  const text = (attribute: string): string | null | undefined => document.getElementById(radio.getAttribute(attribute) ?? '')?.textContent
  return radio.closest('[data-engine]') === null ? [] : [[text('aria-labelledby'), text('aria-describedby'), radio.checked]]
})

mounted('installs the engine that the user picks in the Create a game project dialog, and creates the project with it', async ({ mock, start }) => {
  settings(mock, { step: 'done', completion: 'completed', workflow: 'standalone' })
  mock.unary('gameProject/defaults', ok({ directory: '/games', required: false }))
  mock.unary('gameProject/create', { ok: false, error: { code: 'gameProject/create-failed', message: 'disk full', details: { path: '/games' } } })
  mock.unary('pluginManager/listBundles', ok([]))
  mock.unary('gameEngines/installEngine', ok({ id: 'unreal', state: 'installing' }))
  mock.stream('gameEngines/follow', (_args, stream) => { stream.push(GODOT_ONLY) })
  const c = await start()
  act(() => { c.ctx.emit('workspace/game-project-request') })
  const dialog = await screen.findByRole('dialog', { name: 'Create a game project' })
  await waitFor(() => { expect(cards(dialog)).toEqual([['Godot', 'Version 4.8 installed', true], ['Unreal Engine', en['status.notInstalled'], false]]) })
  const create = async (): Promise<void> => { await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Create game project' })) }) }
  const requests = () => mock.log.calls('gameProject/create').map(call => call.args)

  // Without a pick the project gets the engine that the dialog shows.
  fireEvent.change(within(dialog).getByPlaceholderText('My game'), { target: { value: 'Racer' } })
  await create()
  expect(requests()).toEqual([[{ name: 'Racer', directory: '/games', engine: 'godot' }]])
  expect(mock.log.calls('gameEngines/installEngine')).toEqual([])

  await act(async () => { fireEvent.click(within(dialog).getByRole('radio', { name: 'Unreal Engine' })) })
  expect(mock.log.calls('gameEngines/installEngine').map(call => call.args)).toEqual([[{ id: 'unreal' }]])
  await act(async () => { mock.streams.push('gameEngines/follow', UNREAL_INSTALLING) })
  expect(cards(dialog)).toEqual([['Godot', 'Version 4.8 installed', false], ['Unreal Engine', 'Downloading… 25%', true]])
  // The project is created while the engine downloads.
  await create()
  expect(requests()[1]).toEqual([{ name: 'Racer', directory: '/games', engine: 'unreal' }])
}, 60_000)

mounted('keeps the engine that the user picks in Start developing with the project, and names it in the prompt', async ({ mock, start }) => {
  const { saved } = settings(mock, { step: 'done', completion: 'completed', workflow: 'standalone' })
  const racer = '/games/Racer'
  const saving = Promise.withResolvers<undefined>()
  mock.stream('gameEngines/follow', (_args, stream) => { stream.push(GODOT_ONLY) })
  mock.unary('gameEngines/pickForProject', async () => {
    await saving.promise
    mock.unary('gameMcp/projectState', ok({ state: 'empty', engine: 'unreal' }))
    return ok(undefined)
  })
  await start()
  // The mock takes answers for the game MCP server's Remote only once its plugin mounted it.
  mock.stream('gameMcp/watch', (_args, stream) => {
    stream.push({ state: 'listening', url: 'http://127.0.0.1:9273/mcp', prompt: 'Set up the WASD Engine MCP server…', clients: [], outdated: [] })
  })
  mock.unary('gameMcp/projectState', ok({ state: 'empty' }))
  // The user has a new game project and goes on with another agent.
  mock.streams.push('workspace/follow', { type: 'upsert', workspace: {
    workspaceId: brandString<WorkspaceId>('workspace-racer'), path: racer, title: 'Racer', sessionIds: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  } })
  saved['ui-settings-account']['workflow'] = 'agent'
  mock.streams.push('$events', { type: 'emit', event: 'settings/document-updated', args: ['ui-settings-account', 8] })
  fireEvent.click(await screen.findByRole('button', { name: 'Start developing Racer' }))
  const dialog = screen.getByRole('dialog', { name: 'Start developing Racer' })
  await waitFor(() => { expect(cards(dialog)).toEqual([['Godot', 'Version 4.8 installed', false], ['Unreal Engine', en['status.notInstalled'], false]]) })
  expect(dialog.textContent).toContain('Create my Racer as a game')

  await act(async () => { fireEvent.click(within(dialog).getByRole('radio', { name: 'Unreal Engine' })) })
  expect(mock.log.calls('gameEngines/pickForProject').map(call => call.args)).toEqual([[{ projectDir: racer, engine: 'unreal' }]])
  // The card and the prompt show the pick while the Host saves it, and keep it once the project is read again.
  expect(cards(dialog)[1]).toEqual(['Unreal Engine', en['status.installing'], true])
  expect(dialog.textContent).toContain('Create my Racer in Unreal Engine as a game')
  const reads = mock.log.calls('gameMcp/projectState').length
  await act(async () => { saving.resolve(undefined) })
  await waitFor(() => { expect(mock.log.calls('gameMcp/projectState').length).toBeGreaterThan(reads) })
  expect(dialog.textContent).toContain('Create my Racer in Unreal Engine as a game')
  await act(async () => { mock.streams.push('gameEngines/follow', UNREAL_INSTALLING) })
  expect(cards(dialog)[1]).toEqual(['Unreal Engine', 'Downloading… 25%', true])
}, 60_000)

it('makes Godot the choice of an installation that finished the introduction before it asked', async ({ mock, start }) => {
  const { writes } = settings(mock, { step: 'done', completion: 'completed' })
  await start()
  await vi.waitFor(() => { expect(writes).toEqual([{ ns: 'game-engines', field: 'engines', value: 'godot', revision: 7 }]) })
}, 60_000)
