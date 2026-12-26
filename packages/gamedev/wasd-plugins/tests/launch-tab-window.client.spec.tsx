// @vitest-environment jsdom
/**
 * The Launch page tab in a whole window that shows a Session, whose Host the spec scripts: a press on a button that asks
 * for a release makes one request until the Session's agent is done with it, also when the tab closes and opens again,
 * another release of the project passes, the Session works in another folder, the window reconnects, and no turn runs
 * while the message waits; and a game that plays in the tab ends when its Session is archived.
 */
import { act, fireEvent, screen, within } from '@testing-library/react'
import { createClientTest, webApp, type ClientTestFixtures } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { beforeEach, expect, vi } from 'vitest'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session/types'
import { LAUNCH_TAB_KIND } from '../src/client/launch-view.ts'
import { en } from '../src/client/locales.ts'
import type { WasdLaunchPageView } from '../src/types.ts'
import { FOLDER, LIVE, SESSION } from './launch-tab-fixture.client.tsx'

const it = createClientTest({ roster: webApp.closure(['@deepseek-ai/dsh-wasd-plugins']) }, { mount: true })

type Client = Awaited<ReturnType<ClientTestFixtures['start']>>

const DRAFT = { state: 'unpublished', title: 'Neon Drift', releasing: false } as const

const ok = <T, >(value: T) => ({ ok: true, value }) as const

/** The Host of a window that shows {@link SESSION}, which works in {@link FOLDER} at first. */
class Host {
  /** Whether it answers the question what the Session's agent does. */
  tells = true
  private page: WasdLaunchPageView = DRAFT
  private folder = FOLDER
  private running = false
  private waiting: readonly SessionRequestId[] = []
  private seq = 1
  private changes = 0

  /**
   * @param mock - the window's Remotes, which answer for this Host.
   */
  constructor(private readonly mock: ClientTestFixtures['mock']) {
    mock.unary('agentTeams/setEnabled', undefined)
    mock.unary('session/list', () => ok({
      items: [{ sessionId: SESSION, updatedAt: 1, running: this.running, blank: false, agentAvailable: true, cwd: FOLDER }],
    }))
    mock.unary('session/state', () => this.tells
      ? ok({
        cursor: this.seq, active: true, running: this.running, pendingInput: [],
        queue: this.waiting.map(rpcId => ({ id: `message-${rpcId}`, placement: 'queued', rpcId, content: [] })),
      })
      : { ok: false, error: { code: 'connection-lost', message: 'The Host is not reachable.' } })
    mock.unary('session/prompt', ({ requestId }: { readonly requestId: SessionRequestId }) => {
      this.agent(this.running, [requestId])
      return ok({ accepted: true })
    })
    mock.unary('wasdPlugins/launchPage', () => ok(this.page))
    mock.unary('wasdPlugins/project', ok({ engine: 'godot', platforms: ['windows', 'macos', 'web', 'android', 'ios'] }))
    mock.stream('session/control', (_args, stream) => {
      stream.push({ type: 'baseline', value: { projections: { [SESSION]: { asOfSeq: this.seq, values: this.values() } } } })
    })
    mock.stream('session/follow', ([request], stream) => {
      stream.push({
        type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id: SESSION, createdAt: 0, isSeeded: false },
        cursor: this.seq, records: [], hasMore: false, projections: { asOfSeq: this.seq, values: this.values() },
        ...(request as { readonly assistantStream?: boolean }).assistantStream === true ? { assistantStream: { revision: 0 } } : {},
      })
    })
    mock.stream('workspace/follow', (_args, stream) => {
      const time = '2026-12-01T00:00:00Z'
      const workspace = { workspaceId: 'w1', path: FOLDER, title: 'Neon', sessionIds: [SESSION], createdAt: time, updatedAt: time }
      stream.push({ type: 'baseline', value: { items: [workspace], archivedSessionIds: [], pinnedSessionIds: [] } })
    })
  }

  private values() {
    const messages = this.waiting.map(rpcId => ({ id: `message-${rpcId}`, role: 'user', content: [], source: { kind: 'user', rpcId } }))
    return { inbox: { 'next-turn': messages, 'next-step': [] }, workingDirectory: this.folder }
  }

  private project(): void {
    this.seq += 1
    const changes = Object.entries(this.values()).map(([key, val]) => ({ key, val }))
    this.mock.streams.push('session/control', { type: 'projection', sessionId: SESSION, seq: this.seq, changes })
  }

  /** Have the agent run a turn or none, while the messages of these requests wait for it. */
  agent(running: boolean, waiting: readonly SessionRequestId[] = this.waiting): void {
    this.running = running
    this.waiting = waiting
    this.project()
    this.mock.streams.push('$events', { type: 'emit', event: 'api-session/status', args: [SESSION, running] })
  }

  /** Have the Session work in another folder. */
  worksIn(folder: string): void {
    this.folder = folder
    this.project()
  }

  /** Change the game's launch page, as when a release begins or ends; name the Session whose own agent finished one. */
  changesPage(page: WasdLaunchPageView, releasedBy?: SessionId): void {
    this.page = page
    this.changes += 1
    const released = releasedBy === undefined ? {} : { released: { revision: this.changes, sessionId: releasedBy } }
    this.mock.streams.push('wasdPlugins/launchPageChanges', { revision: this.changes, ...released })
  }

  /** Put these Sessions in the archive, and take every other one out of it. */
  async archives(archivedSessionIds: readonly SessionId[]): Promise<void> {
    this.mock.streams.push('workspace/follow', { type: 'archived', archivedSessionIds })
    await this.mock.streams.drained('workspace/follow')
  }
}

/** Open the Launch page tab of the Session that the window shows. */
async function openTab({ ctx }: Client): Promise<void> {
  await act(async () => {
    await vi.waitFor(() => { expect(ctx.sessions.binding(SESSION)).toBeDefined() })
    ctx.sidebarRight.openTab(LAUNCH_TAB_KIND)
  })
}

/** Close the window, whose composer reads the Sessions once more as it goes, so it goes before them. */
async function close(client: Client): Promise<void> {
  await act(async () => { await client.unload('@deepseek-ai/dsh-client-ui-conversation') })
}

beforeEach(() => {
  // The window opens on the Session that it showed last.
  localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: SESSION }))
})

it('asks for one release until the agent is done with the request', async ({ mock, start }) => {
  const host = new Host(mock)
  const client = await start()
  await openTab(client)
  const controls = () => screen.queryByRole('region', { name: en['launch.controls'] })
  const sent = () => mock.log.calls('session/prompt').length
  const press = async () => {
    await act(async () => { fireEvent.click(within(controls()!).getByRole('button', { name: en['share.confirmExplore'] })) })
  }
  /** Have something happen, and wait until the tab read its page again. */
  const reread = async (happens: () => void) => {
    const reads = mock.log.calls('wasdPlugins/launchPage').length
    await act(async () => {
      happens()
      await vi.waitFor(() => { expect(mock.log.calls('wasdPlugins/launchPage').length).toBeGreaterThan(reads) })
    })
  }
  // The message waits behind a turn that works on something else.
  await act(async () => { host.agent(true) })
  await press()
  const news: Readonly<Record<string, () => Promise<void>>> = {
    'nothing happened yet': async () => {},
    'the tab was closed and opened again': async () => {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) })
      expect(controls()).toBeNull()
      await openTab(client)
    },
    'another release of the project passed': async () => {
      await reread(() => { host.changesPage({ ...DRAFT, releasing: true }) })
      expect(screen.getByText(en['launch.releasing'])).toBeTruthy()
      await reread(() => { host.changesPage(DRAFT) })
    },
    'the Session works in another folder': () => reread(() => { host.worksIn(`${FOLDER}/.worktrees/faster-cars`) }),
    'the window reconnected': () => reread(() => { client.connection.reconnect() }),
    // As while the agent shortens the conversation.
    'no turn runs while the message waits': async () => { await act(async () => { host.agent(false) }) },
    'the agent took the message': async () => { await act(async () => { host.agent(true, []) }) },
  }
  for (const [what, happens] of Object.entries(news)) {
    await happens()
    const before = sent()
    await press()
    expect([sent() - before, screen.queryByText(en['launch.asked']) !== null], what).toEqual([0, true])
  }
  // The turn ends without a release, so the agent can be asked again, also once it works on something else; a Host that
  // does not tell so leaves the request open until the Session's next news.
  const asks = mock.log.calls('session/state').length
  host.tells = false
  await act(async () => {
    host.agent(false)
    await vi.waitFor(() => { expect(mock.log.calls('session/state').length).toBeGreaterThan(asks) })
  })
  expect(screen.getByText(en['launch.asked'])).toBeTruthy()
  host.tells = true
  await act(async () => {
    host.agent(false)
    await vi.waitFor(() => { expect(screen.queryByText(en['launch.asked'])).toBeNull() })
  })
  await act(async () => { host.agent(true) })
  expect(sent()).toBe(1)
  await press()
  expect(sent()).toBe(2)
  // The release that the agent makes for a request ends it too, while the turn goes on.
  await act(async () => { host.agent(true, []) })
  await reread(() => { host.changesPage(LIVE, SESSION) })
  const releaseNew = within(controls()!).getByRole<HTMLButtonElement>('button', { name: en['launch.releaseNew'] })
  await act(async () => { await vi.waitFor(() => { expect(releaseNew.disabled).toBe(false) }) })
  expect(screen.queryByText(en['launch.askedUpdate'])).toBeNull()
  await close(client)
}, 60_000)

it('closes its buttons at the first press, also while the Host still looks for what its computer can build', async ({ mock, start }) => {
  new Host(mock)
  const looked = Promise.withResolvers<undefined>()
  mock.unary('wasdPlugins/project', async () => {
    await looked.promise
    return ok({ engine: 'unreal', platforms: ['windows', 'macos'] })
  })
  const client = await start()
  await openTab(client)
  const press = async (label: string) => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name: label })) }) }
  await press(en['share.confirmPrivate'])
  expect(screen.getByText(en['launch.asked'])).toBeTruthy()
  await press(en['share.confirmExplore'])
  expect(mock.log.calls('session/prompt')).toHaveLength(0)
  await act(async () => {
    looked.resolve(undefined)
    await vi.waitFor(() => { expect(mock.log.calls('session/prompt')).toHaveLength(1) })
  })
  expect(mock.log.calls('session/prompt')[0]?.args[0]).toMatchObject({
    content: [{ text: expect.stringContaining('{"visibility":"private","web":false}') as string }],
  })
  await close(client)
}, 60_000)

it('ends a game that plays in the tab once its Session is archived', async ({ mock, start }) => {
  const host = new Host(mock)
  host.changesPage(LIVE)
  const client = await start()
  await openTab(client)
  const play = () => screen.findByRole('button', { name: 'Play Neon Drift' })
  const game = () => document.querySelector('iframe')
  fireEvent.click(await play())
  expect(game()).not.toBeNull()
  await act(() => host.archives([SESSION]))
  expect(game()).toBeNull()
  // Out of the archive again, the Session shows the page without a game that plays.
  await act(() => host.archives([]))
  await act(async () => { client.ctx.uiWorkspace.openSession(SESSION) })
  expect(await play()).toBeTruthy()
  expect(game()).toBeNull()
  await close(client)
}, 60_000)
