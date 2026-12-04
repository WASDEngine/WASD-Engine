// @vitest-environment jsdom
/**
 * The projects view that replaces the conversation while the user builds games with another agent: the Your Games
 * heading over the game projects, most recently active first, as tiles that other plugins fill with a picture, a Play
 * pill, and the actions under the title, over a placeholder with the title's first letter; while no project exists,
 * the prompt and what to ask the agent; and under either, the section that another plugin fills.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GameMcpView } from '@deepseek-ai/dsh-game-mcp/types'
import { AgentProjects, type AgentProjectsProps } from '../src/client/AgentProjects.tsx'
import { en } from '../src/client/locales.ts'
import type { AgentProjectOwner } from '../src/client/projects.ts'
import type { ServerSnapshot } from '../src/client/source.ts'
import { project, sessionList } from './projects-fixture.client.ts'

afterEach(cleanup)

// jsdom lays nothing out, so it has no scrolling; the view scrolls its current tile into view.
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView

const t = makeTranslate(en)

function server(clients: GameMcpView['clients'] = []): ServerSnapshot {
  return {
    view: { state: 'listening', url: 'http://127.0.0.1:9273/mcp', prompt: 'Set up the WASD Engine MCP server…', clients },
    disconnected: false,
  }
}

function workspaces(items: readonly WorkspaceView[]): WorkspaceSnapshot {
  return { items, archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null }
}

function view(items: readonly WorkspaceView[], sessions: SessionListState, snapshot: ServerSnapshot = server()) {
  const serverStore = createSnapshotStore<ServerSnapshot>(snapshot)
  const workspaceStore = createSnapshotStore<WorkspaceSnapshot>(workspaces(items))
  const sessionStore = createSnapshotStore<SessionListState>(sessions)
  const owners: AgentProjectOwner[] = []
  const renderSlot = vi.fn((name: string, owner: AgentProjectOwner) => {
    if (name === 'game-mcp.projects.areas') return <section aria-label="Parts of a game" />
    owners.push(owner)
    if (name === 'game-mcp.projects.cover') return null
    return <button type="button">{name === 'game-mcp.projects.play' ? 'Play' : 'Share'} {owner.title}</button>
  })
  const props = {
    ...({} as GlobalStandardProps),
    useServer: bindSnapshotSelector(serverStore),
    useWorkspaces: bindSnapshotSelector(workspaceStore),
    useSessions: bindSnapshotSelector(sessionStore),
    copyText: async () => true,
    renderSlot,
    t,
  } as AgentProjectsProps
  render(<AgentProjects {...props} />)
  return { serverStore, workspaceStore, sessionStore, owners, renderSlot }
}

it('titles the main column and lists the projects most recently active first, each as a tile', () => {
  const { owners, renderSlot } = view([
    project('Racer', '2026-11-10T00:00:00.000Z', ['session-r']),
    project('Asteroids', '2026-11-20T00:00:00.000Z'),
  ], sessionList([['session-r', Date.parse('2026-11-11T00:00:00.000Z'), true]]))
  expect(screen.getByRole('heading', { level: 1, name: 'Your Games' })).toBeTruthy()
  // The setup prompt lives at the sidebar foot once a project exists.
  expect(screen.queryByRole('textbox')).toBeNull()
  const items = within(screen.getByRole('list', { name: en['projects.list'] })).getAllByRole('listitem')
  // The placeholder's letter, the Play pill over the picture, then the title and folder over the actions.
  expect(items.map(item => item.textContent)).toEqual([
    'APlay AsteroidsAsteroids/Users/me/Games/AsteroidsShare Asteroids',
    'RPlay RacerRacer/Users/me/Games/RacerShare Racer',
  ])
  expect(items.map(item => item.hasAttribute('data-current'))).toEqual([false, true])
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(items[1])
  expect(renderSlot.mock.calls.slice(-7).map(([name]) => name)).toEqual([
    'game-mcp.projects.cover', 'game-mcp.projects.play', 'game-mcp.projects.actions',
    'game-mcp.projects.cover', 'game-mcp.projects.play', 'game-mcp.projects.actions',
    'game-mcp.projects.areas',
  ])
  // The section follows the projects, in the view's column.
  const section = screen.getByRole('region', { name: 'Parts of a game' })
  expect(section.previousElementSibling).toBe(screen.getByRole('list', { name: en['projects.list'] }))
  expect(renderSlot).toHaveBeenLastCalledWith('game-mcp.projects.areas', {})
  expect(owners.slice(-6).filter((_, index) => index % 3 === 0)).toEqual([
    { workspaceId: 'workspace-Asteroids', projectDir: '/Users/me/Games/Asteroids', title: 'Asteroids' },
    { workspaceId: 'workspace-Racer', projectDir: '/Users/me/Games/Racer', title: 'Racer' },
  ])
})

it('shows the prompt and what to ask the agent while no project exists', () => {
  const { serverStore, workspaceStore, renderSlot } = view([], sessionList([]))
  expect(screen.getByRole('heading', { level: 2, name: en['projects.empty'] })).toBeTruthy()
  expect(screen.getByText(en['projects.emptyHint'])).toBeTruthy()
  expect(screen.getByRole('list', { name: en['logos.label'] })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: en['prompt.label'] })).toBeTruthy()
  act(() => { serverStore.set(server([{ id: 'codex', title: 'Codex', lastSeen: 1 }])) })
  expect(screen.getByText(en['projects.emptyConnected'])).toBeTruthy()
  // No tile exists, so the only slot is the section under the prompt.
  expect(new Set(renderSlot.mock.calls.map(([name]) => name))).toEqual(new Set(['game-mcp.projects.areas']))
  expect(screen.getByRole('region', { name: 'Parts of a game' }).previousElementSibling?.tagName).toBe('SECTION')
  act(() => { workspaceStore.set(workspaces([project('Asteroids', '2026-11-20T00:00:00.000Z')])) })
  expect(screen.queryByRole('heading', { level: 2, name: en['projects.empty'] })).toBeNull()
  expect(screen.getByRole('button', { name: 'Play Asteroids' })).toBeTruthy()
})
