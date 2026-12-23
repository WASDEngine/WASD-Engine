// @vitest-environment jsdom
/**
 * Downloads in the shipped Web client composition, whose services give a plugin only the Remotes that it injects: the
 * dialog of a Desktop link to a read-only copy, and Continue a game, which the Create a game project dialog offers, each
 * download a game into the folder that the Host names for games and then show a Session of the game's Workspace, which
 * the Client's Workspace list does not hold yet when the download ends. The mock takes answers for project history's own
 * Remote only once the plugin mounted it, so each test sets them after the start.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { SessionCreateRequest, SessionCreateValue } from '@deepseek-ai/dsh-api-session-controller/types'
import type { GameProjectDefaults, WorkspaceCreateRequest, WorkspaceCreateValue, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createClientTest, webApp, type ClientTestFixtures } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { ok, type RemoteMock } from '@deepseek-ai/dsh-remote-mock'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import type { AccountProjectsView, DownloadedProjectView } from '../src/types.ts'
import { PROJECT, SIGNED_IN } from './support.client.ts'

const it = createClientTest({ roster: webApp.closure(['@deepseek-ai/dsh-project-history']) }, { mount: true })

const GAMES = '/games'
const RACER = '/games/Racer'
const WORKSPACE = brandString<WorkspaceId>('workspace-racer')
const OPENED = brandString<SessionId>('session-racer')

afterEach(() => { vi.unstubAllGlobals() })

/**
 * Answer as a Host that keeps games in {@link GAMES}, has registered the downloaded {@link RACER} itself, and creates
 * {@link OPENED} in it.
 * @param mock - the window's Remotes.
 */
function host(mock: RemoteMock): void {
  mock.unary('gameProject/defaults', ok<GameProjectDefaults>({ directory: GAMES, required: false }))
  mock.unary('workspace/create', ({ path }: WorkspaceCreateRequest) => {
    const time = '2026-12-01T00:00:00.000Z'
    return ok<WorkspaceCreateValue>({ created: false, workspace: { workspaceId: WORKSPACE, path, title: 'Racer', sessionIds: [], createdAt: time, updatedAt: time } })
  })
  mock.unary('session/create', (_request: SessionCreateRequest) => ok<SessionCreateValue>({ sessionId: OPENED }))
  mock.stream('session/follow', (_args, stream) => {
    stream.push({
      type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id: OPENED, createdAt: 0, isSeeded: false },
      cursor: 0, records: [], hasMore: false, projections: { asOfSeq: 0, values: {} },
    })
  })
}

/** The Sessions that the window shows. */
function shown({ ctx }: Awaited<ReturnType<ClientTestFixtures['start']>>): readonly SessionId[] {
  const { ids, byId } = ctx.sessions.list.getSnapshot()
  return ids.filter(id => byId[id]?.retainedBy.mainView !== undefined)
}

/** What the window asked the Host for from the download on, in order. */
function requests(mock: RemoteMock): readonly (readonly [string, unknown])[] {
  const endpoints = ['projectHistory/download', 'projectHistory/downloadCopy', 'workspace/create', 'session/create']
  return mock.log.calls().filter(call => endpoints.includes(call.endpoint)).map(call => [call.endpoint, call.args[0]])
}

it('opens a read-only copy that a Desktop link names in the games folder', async ({ mock, start }) => {
  vi.stubGlobal('dshDesktop', { wasdLinks: { takePlaytests: async () => [`wasdengine://playtest/${PROJECT}`], subscribe: () => () => {} } })
  host(mock)
  const c = await start()
  mock.unary('projectHistory/downloadCopy', ok<DownloadedProjectView>({ directory: RACER, workspaceId: WORKSPACE }))
  const dialog = await screen.findByRole('dialog', { name: en['copy.title'] })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: en['copy.open'] })) })
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['copy.title'] })).toBeNull() })
  expect(requests(mock)).toEqual([
    ['projectHistory/downloadCopy', { projectId: PROJECT, parent: GAMES }],
    ['workspace/create', { path: RACER }],
    ['session/create', { workspaceId: WORKSPACE }],
  ])
  expect(shown(c)).toEqual([OPENED])
}, 60_000)

it('downloads a game of the account into the games folder from the Create a game project dialog, and opens it', async ({ mock, start }) => {
  host(mock)
  const c = await start()
  mock.unary('projectHistory/backupSettings', ok({ ...SIGNED_IN, usedBytes: 2048 }))
  mock.unary('projectHistory/accountProjects', ok<AccountProjectsView>({
    signedIn: true,
    projects: [{ id: PROJECT, name: 'Racer', bytes: 2048, latest: null, directory: null, deletedAt: null, purgeAt: null, waiting: [] }],
  }))
  mock.unary('projectHistory/download', ok<DownloadedProjectView>({ directory: RACER, workspaceId: WORKSPACE }))
  act(() => { c.ctx.emit('workspace/game-project-request') })
  const offer = await screen.findByRole('button', { name: en['continue.button'] })
  await act(async () => { fireEvent.click(offer) })
  const dialog = await screen.findByRole('dialog', { name: en['continue.title'] })
  const download = await within(dialog).findByRole('button', { name: en['continue.download'] })
  await act(async () => { fireEvent.click(download) })
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['continue.title'] })).toBeNull() })
  expect(requests(mock)).toEqual([
    ['projectHistory/download', { projectId: PROJECT, parent: GAMES }],
    ['workspace/create', { path: RACER }],
    ['session/create', { workspaceId: WORKSPACE }],
  ])
  expect(shown(c)).toEqual([OPENED])
}, 60_000)
