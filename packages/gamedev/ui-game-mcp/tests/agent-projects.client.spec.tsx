// @vitest-environment jsdom
/**
 * The projects view that replaces the conversation while the user builds games with another agent: the Your games
 * heading over the game projects, most recently active first, as tiles that other plugins fill with a picture, a Play
 * pill, and the actions under the title, over a placeholder with the title's first letter, with Start developing alone
 * in the tile's middle while a project's folder holds no game, and the Play pill and Keep developing once it holds one;
 * while no project exists, the New game tile that asks for the Create game project dialog, with the untitled box of the
 * prompt and what to ask the agent beside it; under either, the section that another plugin fills; and in the top strip,
 * the switch back to the built-in agent. A click on a tile's square outside its pills opens the project. While the
 * account has a referral link, the refer friends banner shows over the heading, and the view opens at its top. Under a
 * tile's title are the tasks that a connected agent gave WASD Engine's agent there, as they start, ask, and end.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AccountReferral, OnboardingSettings } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GameMcpView, GameProjectState, GameProjectView } from '@deepseek-ai/dsh-game-mcp/types'
import { AgentProjects, type AgentProjectsProps } from '../src/client/AgentProjects.tsx'
import { en } from '../src/client/locales.ts'
import type { AgentProjectOwner, StartEngineOwner } from '../src/client/projects.ts'
import type { ServerSnapshot } from '../src/client/source.ts'
import { asks, project, sessionList, sessionStatuses, withTasks } from './projects-fixture.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  scrollIntoView.mockClear()
})

// jsdom lays nothing out, so it has no scrolling; the view scrolls its current tile into view.
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView

const t = makeTranslate(en)

function server(clients: GameMcpView['clients'] = []): ServerSnapshot {
  return {
    view: { state: 'listening', url: 'http://127.0.0.1:9273/mcp', prompt: 'Set up the WASD Engine MCP server…', clients, outdated: [] },
    disconnected: false,
  }
}

function workspaces(items: readonly WorkspaceView[]): WorkspaceSnapshot {
  return { items, archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null }
}

function view(
  items: readonly WorkspaceView[], sessions: SessionListState, snapshot: ServerSnapshot = server(),
  states: Readonly<Record<string, GameProjectState>> = {},
) {
  const serverStore = createSnapshotStore<ServerSnapshot>(snapshot)
  const workspaceStore = createSnapshotStore<WorkspaceSnapshot>(workspaces(items))
  const sessionStore = createSnapshotStore<SessionListState>(sessions)
  const statusStore = createSnapshotStore<SessionStatusSnapshot>(new Map())
  const onboardingStore = createSnapshotStore<ConfigFormSnapshot<OnboardingSettings>>({
    status: 'ready', writable: true, base: {}, user: {}, revision: 1,
    value: { version: 1, step: 'done', usage: 'compact', developerTools: false, workflow: 'agent' },
  })
  const referralStore = createSnapshotStore<AccountReferral | null>(null)
  const setWorkflow = vi.fn(async () => true)
  const owners: AgentProjectOwner[] = []
  const newGame = vi.fn()
  const open = vi.fn()
  const openTask = vi.fn(async () => true)
  const renderSlot = vi.fn((name: string, owner: AgentProjectOwner & StartEngineOwner) => {
    if (name === 'game-mcp.projects.areas') return <section aria-label="Parts of a game" />
    if (name === 'game-mcp.start.engine') return <p>Engine of {owner.projectDir}: {owner.engine ?? 'not picked'}</p>
    owners.push(owner)
    if (name === 'game-mcp.projects.cover') return null
    return <button type="button">{name === 'game-mcp.projects.play' ? 'Play' : 'Share'} {owner.title}</button>
  })
  const props = {
    ...({} as GlobalStandardProps),
    useServer: bindSnapshotSelector(serverStore),
    useWorkspaces: bindSnapshotSelector(workspaceStore),
    useSessions: bindSnapshotSelector(sessionStore),
    useSessionStatus: bindSnapshotSelector(statusStore),
    useOnboarding: bindSnapshotSelector(onboardingStore),
    useReferral: bindSnapshotSelector(referralStore),
    copyText: async () => true,
    // A folder whose state a spec does not set is never read to the end, so its tile's middle stays empty.
    projectState: (projectDir: string) => {
      const state = states[projectDir]
      return state === undefined ? new Promise<GameProjectView>(() => {}) : Promise.resolve({ state })
    },
    newGame,
    open,
    openTask,
    setWorkflow,
    focusHandoff: { request: () => {}, take: () => false },
    renderSlot,
    t,
  } as AgentProjectsProps
  render(<AgentProjects {...props} />)
  return { serverStore, workspaceStore, sessionStore, statusStore, referralStore, owners, renderSlot, newGame, open, openTask, setWorkflow }
}

it('titles the main column and lists the projects most recently active first, each as a tile', async () => {
  const { owners, renderSlot } = view([
    project('Racer', '2026-11-10T00:00:00.000Z', ['session-r']),
    project('Asteroids', '2026-11-20T00:00:00.000Z'),
  ], sessionList([['session-r', Date.parse('2026-11-11T00:00:00.000Z'), true]]), server(), {
    '/Users/me/Games/Racer': 'started',
    '/Users/me/Games/Asteroids': 'started',
  })
  expect(screen.getByRole('heading', { level: 1, name: 'Your games' })).toBeTruthy()
  // The setup prompt lives at the sidebar foot once a project exists.
  expect(screen.queryByRole('textbox')).toBeNull()
  await screen.findAllByRole('button', { name: /^Keep developing / })
  const items = within(screen.getByRole('list', { name: en['projects.list'] })).getAllByRole('listitem')
  // The placeholder's letter, the Play pill and Keep developing over the picture, then the title and folder over the
  // actions.
  expect(items.map(item => item.textContent)).toEqual([
    'APlay AsteroidsKeep developingAsteroids/Users/me/Games/AsteroidsShare Asteroids',
    'RPlay RacerKeep developingRacer/Users/me/Games/RacerShare Racer',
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

it('shows the prompt and what to ask the agent while no project exists', async () => {
  const { serverStore, workspaceStore, renderSlot } = view([], sessionList([]), server(), { '/Users/me/Games/Asteroids': 'started' })
  // The box has no heading: what to ask the agent comes first, then the agents' logos and the prompt, whose box fills
  // the height that the New game tile's square sets.
  const setup = screen.getByRole('region', { name: en.title })
  expect(within(setup).queryByRole('heading')).toBeNull()
  expect(setup.firstElementChild?.textContent).toBe(en['projects.emptyHint'])
  expect(within(setup).getByRole('list', { name: en['logos.label'] })).toBeTruthy()
  expect(within(setup).getByRole('textbox', { name: en['prompt.label'] }).parentElement?.hasAttribute('data-fill')).toBe(true)
  act(() => { serverStore.set(server([{ id: 'codex', title: 'Codex', lastSeen: 1 }])) })
  expect(setup.firstElementChild?.textContent).toBe(en['projects.emptyConnected'])
  // No tile exists, so the only slot is the section under the prompt.
  expect(new Set(renderSlot.mock.calls.map(([name]) => name))).toEqual(new Set(['game-mcp.projects.areas']))
  // The section follows the row of the New game tile and the prompt.
  const row = screen.getByRole('region', { name: 'Parts of a game' }).previousElementSibling
  expect(row?.contains(setup)).toBe(true)
  expect(row?.contains(screen.getByRole('button', { name: en['projects.newTitle'] }))).toBe(true)
  act(() => { workspaceStore.set(workspaces([project('Asteroids', '2026-11-20T00:00:00.000Z')])) })
  expect(screen.queryByRole('region', { name: en.title })).toBeNull()
  expect(await screen.findByRole('button', { name: 'Play Asteroids' })).toBeTruthy()
})

it('offers the New game tile before the prompt while no project exists, which asks for the Create game project dialog', () => {
  const { workspaceStore, newGame } = view([], sessionList([]))
  const tile = screen.getByRole('button', { name: en['projects.newTitle'], description: en['projects.newHint'] })
  // The tile shows the pill that a project's tile shows for its next step, and comes before the setup prompt.
  expect(within(tile).getByText(en['projects.new'])).toBeTruthy()
  const prompt = screen.getByRole('region', { name: en.title })
  expect(tile.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByRole('list', { name: en['projects.list'] })).toBeNull()
  fireEvent.click(tile)
  expect(newGame).toHaveBeenCalledTimes(1)
  act(() => { workspaceStore.set(workspaces([project('Asteroids', '2026-11-20T00:00:00.000Z')])) })
  expect(screen.queryByRole('button', { name: en['projects.newTitle'] })).toBeNull()
})

it('offers Start developing alone while a folder holds no game, and Play with Keep developing once it holds one', async () => {
  view([
    project('Racer', '2026-11-10T00:00:00.000Z'),
    project('Asteroids', '2026-11-20T00:00:00.000Z'),
  ], sessionList([]), server([{ id: 'claude-code', title: 'Claude Code', lastSeen: 1 }]), {
    '/Users/me/Games/Racer': 'empty',
    '/Users/me/Games/Asteroids': 'started',
  })
  const start = await screen.findByRole('button', { name: 'Start developing Racer' })
  const keep = await screen.findByRole('button', { name: 'Keep developing Asteroids' })
  expect(screen.queryByRole('button', { name: 'Play Racer' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Keep developing Racer' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Start developing Asteroids' })).toBeNull()
  // In the tile's middle, after the Play slot.
  expect(keep.previousElementSibling?.textContent).toBe('Play Asteroids')
  fireEvent.click(start)
  const startDialog = screen.getByRole('dialog', { name: 'Start developing Racer' })
  expect(startDialog.textContent).toContain('paste it into Claude Code')
  // Another plugin adds the choice of the game's engine.
  expect(within(startDialog).getByText('Engine of /Users/me/Games/Racer: not picked')).toBeTruthy()
  fireEvent.click(within(startDialog).getAllByRole('button', { name: en['develop.close'] })[0]!)
  fireEvent.click(keep)
  expect(screen.getByRole('dialog', { name: 'Keep developing Asteroids' }).textContent).toContain('paste it into Claude Code')
})

it('opens a project when its square is clicked outside its pills, and marks the current project\'s square', async () => {
  const { open } = view([
    project('Racer', '2026-11-10T00:00:00.000Z', ['session-r']),
    project('Asteroids', '2026-11-20T00:00:00.000Z'),
  ], sessionList([['session-r', Date.parse('2026-11-11T00:00:00.000Z'), true]]), server(), {
    '/Users/me/Games/Asteroids': 'started',
  })
  const keep = await screen.findByRole('button', { name: 'Keep developing Asteroids' })
  fireEvent.click(keep)
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Keep developing Asteroids' })).getAllByRole('button', { name: en['develop.close'] })[0]!)
  expect(open).not.toHaveBeenCalled()
  const squares = ['Asteroids', 'Racer'].map(title => screen.getByRole('button', { name: `Open ${title}` }))
  expect(squares.map(square => square.getAttribute('aria-current'))).toEqual([null, 'true'])
  // The square's button holds no text, so the title and folder under it keep their own tooltips and selection.
  expect(squares.map(square => square.textContent)).toEqual(['', ''])
  fireEvent.click(squares[0]!)
  expect(open).toHaveBeenCalledExactlyOnceWith('workspace-Asteroids')
})

it('lists a project\'s tasks of WASD Engine\'s agent under its title while they run, ask, or ended unread, and opens their chats', () => {
  const sessions = withTasks(sessionList([['session-r', 1]]), [{ id: 'frames', title: 'Muse: Frame drops' }, { id: 'sounds', title: 'Muse: Sounds' }])
  const { statusStore, workspaceStore, openTask } = view([
    project('Racer', '2026-11-10T00:00:00.000Z', ['session-r', 'frames', 'sounds']),
    project('Asteroids', '2026-11-20T00:00:00.000Z'),
  ], sessions)
  const rows = () => screen.queryAllByRole('list', { name: /^Tasks in / })
    .map(list => [list.getAttribute('aria-label'), within(list).getAllByRole('button').map(row => row.textContent)])
  expect(rows()).toEqual([])
  act(() => { statusStore.set(sessionStatuses({ 'frames': { running: true }, 'sounds': { running: true }, 'session-r': { running: true } })) })
  expect(rows()).toEqual([['Tasks in Racer', ['Muse: Frame dropsWASD Engine is working on it', 'Muse: SoundsWASD Engine is working on it']]])
  act(() => { statusStore.set(sessionStatuses({ frames: { completionUnread: true }, sounds: asks('sounds', 'question') })) })
  expect(rows()).toEqual([['Tasks in Racer', ['Muse: SoundsNeeds an answer', 'Muse: Frame dropsEnded: see what it did']]])
  // They follow the project's title and folder, ahead of its actions.
  const list = screen.getByRole('list', { name: 'Tasks in Racer' })
  expect(list.previousElementSibling?.textContent).toBe('Racer/Users/me/Games/Racer')
  expect(list.nextElementSibling?.textContent).toBe('Share Racer')
  fireEvent.click(within(list).getByRole('button', { name: /^Muse: Sounds/ }))
  expect(openTask).toHaveBeenCalledExactlyOnceWith('sounds')
  act(() => { workspaceStore.set({ ...workspaceStore.getSnapshot(), archivedSessionIds: sessions.ids.filter(id => id === 'frames') }) })
  expect(rows()).toEqual([['Tasks in Racer', ['Muse: SoundsNeeds an answer']]])
})

it('names an agent that the Host does not recognize with the copy\'s stand-in', async () => {
  view([project('Racer', '2026-11-10T00:00:00.000Z')], sessionList([]), server([{ id: 'agent', title: 'Connected agent', lastSeen: 1 }]),
    { '/Users/me/Games/Racer': 'empty' })
  fireEvent.click(await screen.findByRole('button', { name: 'Start developing Racer' }))
  expect(screen.getByRole('dialog', { name: 'Start developing Racer' }).textContent).toContain('paste it into your agent')
})

it('shows the switch back to the built-in agent in its top strip, which saves the choice', () => {
  const { setWorkflow } = view([project('Racer', '2026-11-10T00:00:00.000Z')], sessionList([]))
  const toggle = screen.getByRole('radiogroup', { name: en['workflow.label'] })
  // The switch sits in the draggable strip above the heading.
  expect(toggle.closest('[data-window-drag]')?.nextElementSibling?.contains(screen.getByRole('heading', { level: 1 }))).toBe(true)
  expect(within(toggle).getByRole('radio', { name: en['workflow.switch.agent'] }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(toggle).getByRole('radio', { name: en['workflow.switch.builtIn'] }))
  expect(setWorkflow).toHaveBeenCalledExactlyOnceWith('standalone')
})

it('shows the refer friends banner over the heading while the account has a referral link', () => {
  const { referralStore } = view([project('Racer', '2026-11-10T00:00:00.000Z')], sessionList([]))
  const heading = screen.getByRole('heading', { level: 1, name: 'Your games' })
  const banner = () => screen.queryByRole('region', { name: en['refer.title'] })
  expect(banner()).toBeNull()
  expect(heading.previousElementSibling).toBeNull()
  act(() => { referralStore.set({ url: 'https://wasdengine.com/?ref=ab12cd34', joined: 2, onTheWay: 3 }) })
  expect(within(banner()!).getByText('2 friends joined, 3 on the way')).toBeTruthy()
  expect(heading.previousElementSibling?.contains(banner())).toBe(true)
  expect(heading.previousElementSibling?.previousElementSibling).toBeNull()
  // A sign-out takes the link, and with it the banner.
  act(() => { referralStore.set(null) })
  expect(banner()).toBeNull()
})

it.each([
  ['stays at its top while the current project shows', 700, 0],
  ['scrolls to the current project while it is out of sight', 900, 1],
])('opens and %s, then scrolls to each project that opens', (_name, tileTop, scrolled) => {
  // The view's body ends at 800px, and jsdom measures nothing.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return (this.tagName === 'LI' ? { top: tileTop, bottom: tileTop + 400 } : { top: 48, bottom: 800 }) as DOMRect
  })
  const shown = (current: string) => sessionList([
    ['session-r', Date.parse('2026-11-11T00:00:00.000Z'), current === 'Racer'],
    ['session-a', Date.parse('2026-11-12T00:00:00.000Z'), current === 'Asteroids'],
  ])
  const { sessionStore } = view([
    project('Racer', '2026-11-10T00:00:00.000Z', ['session-r']),
    project('Asteroids', '2026-11-20T00:00:00.000Z', ['session-a']),
  ], shown('Racer'))
  expect(scrollIntoView).toHaveBeenCalledTimes(scrolled)
  act(() => { sessionStore.set(shown('Asteroids')) })
  expect(scrollIntoView).toHaveBeenCalledTimes(scrolled + 1)
  expect((scrollIntoView.mock.contexts.at(-1) as Element).textContent).toContain('Asteroids')
})
