// @vitest-environment jsdom
/**
 * The projects view that replaces the conversation while the user builds games with another agent: the game projects,
 * most recently active first, each with the actions other plugins add for it; the setup prompt, behind a button that
 * starts open while no agent has connected; and, while no project exists, the prompt and what to ask the agent.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
  const renderSlot = vi.fn((_name: string, owner: AgentProjectOwner) => {
    owners.push(owner)
    return <button type="button">Playtest {owner.title}</button>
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

it('titles the main column and lists the projects most recently active first, each with its actions', () => {
  const { owners } = view([
    project('Racer', '2026-11-10T00:00:00.000Z', ['session-r']),
    project('Asteroids', '2026-11-20T00:00:00.000Z'),
  ], sessionList([['session-r', Date.parse('2026-11-11T00:00:00.000Z'), true]]))
  expect(screen.getByRole('heading', { level: 1, name: en['projects.title'] }).closest('[data-window-drag]')).not.toBeNull()
  expect(screen.getByText(en['projects.description'])).toBeTruthy()
  const items = within(screen.getByRole('list', { name: en['projects.list'] })).getAllByRole('listitem')
  expect(items.map(item => item.textContent)).toEqual([
    'Asteroids/Users/me/Games/AsteroidsPlaytest Asteroids',
    'Racer/Users/me/Games/RacerPlaytest Racer',
  ])
  expect(items.map(item => item.hasAttribute('data-current'))).toEqual([false, true])
  expect(owners.slice(-2)).toEqual([
    { workspaceId: 'workspace-Asteroids', projectDir: '/Users/me/Games/Asteroids', title: 'Asteroids' },
    { workspaceId: 'workspace-Racer', projectDir: '/Users/me/Games/Racer', title: 'Racer' },
  ])
})

it('keeps the setup prompt open until an agent connects, and behind its button afterwards', () => {
  const { serverStore } = view([project('Asteroids', '2026-11-20T00:00:00.000Z')], sessionList([]))
  const toggle = screen.getByRole('button', { name: en['projects.setup'] })
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['prompt.label'] }).value).toBe('Set up the WASD Engine MCP server…')
  act(() => { serverStore.set(server([{ id: 'claude-code', title: 'Claude Code', lastSeen: 1 }])) })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('Claude Code is connected.')
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('textbox', { name: en['prompt.label'] })).toBeTruthy()
  // The user's choice stays when the connection changes.
  act(() => { serverStore.set(server()) })
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
})

it('shows the prompt and what to ask the agent while no project exists', () => {
  const { serverStore, workspaceStore, renderSlot } = view([], sessionList([]))
  expect(screen.getByRole('heading', { level: 2, name: en['projects.empty'] })).toBeTruthy()
  expect(screen.getByText(en['projects.emptyHint'])).toBeTruthy()
  expect(screen.getByRole('list', { name: en['logos.label'] })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: en['prompt.label'] })).toBeTruthy()
  act(() => { serverStore.set(server([{ id: 'codex', title: 'Codex', lastSeen: 1 }])) })
  expect(screen.getByText(en['projects.emptyConnected'])).toBeTruthy()
  expect(renderSlot).not.toHaveBeenCalled()
  act(() => { workspaceStore.set(workspaces([project('Asteroids', '2026-11-20T00:00:00.000Z')])) })
  expect(screen.queryByRole('heading', { level: 2, name: en['projects.empty'] })).toBeNull()
  expect(screen.getByRole('button', { name: 'Playtest Asteroids' })).toBeTruthy()
})
