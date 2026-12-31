/**
 * A connected agent gets one Session per game project: the registration that contains the named folder, or a new
 * one for it, holds the Session, which is created once, remembered across restarts, and recreated when it is gone. A
 * folder in a temporary folder that no registration contains gets no registration: its Session works in the folder. Each
 * task that an agent gives WASD Engine's own agent has a Session of its own, which a search finds without creating one, and
 * which works in the Git worktree or the game inside the registration's folder that the agent names.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { GameMcpClient } from '../src/provider.ts'
import { ExternalSessions, GameMcpSessionError } from '../src/sessions.ts'

vi.mock('@deepseek-ai/dsh-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-atomic-write')>()
  return { ...actual, writeFileAtomic: vi.fn(actual.writeFileAtomic) }
})

const CLAUDE: GameMcpClient = { id: 'claude-code', title: 'Claude Code' }
const CODEX: GameMcpClient = { id: 'codex', title: 'Codex' }

interface FakeWorkspace {
  readonly id: string
  readonly path: string
  readonly sessionIds: SessionId[]
}

/** A Workspace registry and a Session controller over in-memory records. */
class Fakes {
  readonly workspaces: FakeWorkspace[] = []
  readonly archivedSessionIds: SessionId[] = []
  readonly agents = new Map<SessionId, Agent>()
  readonly created: SessionId[] = []
  resolveError: { code: string; message: string } | undefined

  readonly registry = {
    list: () => this.workspaces,
    create: vi.fn(async (path: string) => {
      const workspace: FakeWorkspace = { id: `w${this.workspaces.length + 1}`, path, sessionIds: [] }
      this.workspaces.push(workspace)
      return workspace
    }),
    archivedSessionIds: this.archivedSessionIds,
  }

  readonly controller = {
    create: vi.fn(async ({ workspaceId }: { workspaceId?: string; cwd?: string }) => {
      const sessionId = brandString<SessionId>(`session-${this.created.length + 1}`)
      this.created.push(sessionId)
      this.workspaces.find(workspace => workspace.id === workspaceId)?.sessionIds.push(sessionId)
      this.agents.set(sessionId, { id: sessionId } as Agent)
      return { sessionId }
    }),
    resolveAgent: vi.fn(async (sessionId: SessionId) => {
      if (this.resolveError !== undefined) return { error: this.resolveError }
      const agent = this.agents.get(sessionId)
      return agent === undefined ? { error: { code: 'session/not-found', message: 'not found' } } : { agent }
    }),
  }
}

let root: string
let fakes: Fakes
let ctx: Context
const signal = new AbortController().signal

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-game-mcp-sessions-')))
  await mkdir(join(root, 'game', 'nested'), { recursive: true })
  fakes = new Fakes()
  ctx = new Context()
  ctx.provide('workspaceRegistry', fakes.registry as never)
  ctx.provide('sessionController', fakes.controller as never)
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

/**
 * The connected agents' Sessions.
 * @param file - the bindings file.
 * @param temporaryFolders - the temporary folders; by default none, so the test's folder, which the system's temporary
 *   folder holds, gets registrations.
 * @returns the Sessions.
 */
function sessions(file = join(root, 'data', 'sessions.json'), temporaryFolders: readonly string[] = []): ExternalSessions {
  return new ExternalSessions(ctx, file, temporaryFolders)
}

/** The requests of the Sessions the controller created. */
function createRequests(): unknown[] {
  return fakes.controller.create.mock.calls.map(([request]) => request)
}

describe('ExternalSessions.agent', () => {
  it('registers the folder as a game project, creates the agent\'s Session in it, and remembers it', async () => {
    const agent = await sessions().agent(CLAUDE, join(root, 'game'), signal)
    expect(agent.id).toBe('session-1')
    expect(fakes.registry.create).toHaveBeenCalledWith(join(root, 'game'))
    expect(JSON.parse(await readFile(join(root, 'data', 'sessions.json'), 'utf8'))).toEqual({
      version: 1, sessions: [{ workspaceId: 'w1', client: 'claude-code', sessionId: 'session-1' }],
    })
    // A new instance, as after a Host restart, reads the remembered Session.
    expect((await sessions().agent(CLAUDE, join(root, 'game'), signal)).id).toBe('session-1')
    expect(fakes.controller.create).toHaveBeenCalledTimes(1)
  })

  it('refuses to keep a disk or the home folder as a game project', async () => {
    for (const folder of ['/', homedir()]) {
      await expect(sessions().agent(CLAUDE, folder, signal)).rejects.toThrow('which WASD Engine does not keep as a game project')
    }
    expect(fakes.registry.create).not.toHaveBeenCalled()
  })

  it('uses the nearest registered game project that contains the folder, and gives each agent its own Session', async () => {
    fakes.workspaces.push({ id: 'outer', path: root, sessionIds: [] }, { id: 'inner', path: join(root, 'game'), sessionIds: [] })
    const store = sessions()
    const claude = await store.agent(CLAUDE, join(root, 'game', 'nested'), signal)
    const codex = await store.agent(CODEX, join(root, 'game', 'nested'), signal)
    expect(fakes.registry.create).not.toHaveBeenCalled()
    expect(fakes.workspaces[1]?.sessionIds).toEqual([claude.id, codex.id])
    expect(claude.id).not.toBe(codex.id)
  })

  it('gives each Session name of an agent a Session of its own, titled with the agent and the name, and remembers it', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const titles: Array<{ sessionId: SessionId; title: string }> = []
    Object.assign(fakes.controller, { rename: vi.fn(async (request: { sessionId: SessionId; title: string }) => { titles.push(request) }) })
    const store = sessions()
    const shared = await store.agent(CLAUDE, join(root, 'game'), signal)
    const builder = await store.agent(CLAUDE, join(root, 'game'), signal, ' Builder ')
    const checker = await store.agent(CLAUDE, join(root, 'game'), signal, 'checker')
    expect(new Set([shared.id, builder.id, checker.id]).size).toBe(3)
    expect((await store.agent(CLAUDE, join(root, 'game'), signal, 'BUILDER')).id).toBe(builder.id)
    expect(titles).toEqual([{ sessionId: builder.id, title: 'Claude Code: Builder' }, { sessionId: checker.id, title: 'Claude Code: checker' }])
    const saved = JSON.parse(await readFile(join(root, 'data', 'sessions.json'), 'utf8')) as { sessions: unknown[] }
    expect(saved.sessions).toEqual([
      { workspaceId: 'game', client: 'claude-code', sessionId: shared.id },
      { workspaceId: 'game', client: 'claude-code', name: 'builder', sessionId: builder.id },
      { workspaceId: 'game', client: 'claude-code', name: 'checker', sessionId: checker.id },
    ])
    // After a Host restart, each name finds its Session again.
    expect((await sessions().agent(CLAUDE, join(root, 'game'), signal, 'Checker')).id).toBe(checker.id)
    expect((await sessions().agent(CLAUDE, join(root, 'game'), signal)).id).toBe(shared.id)
  })

  it('keeps a named Session that cannot be titled, and refuses empty, long, and multi-line names', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    Object.assign(fakes.controller, { rename: vi.fn(async () => { throw new Error('no title service') }) })
    const store = sessions()
    expect((await store.agent(CLAUDE, join(root, 'game'), signal, 'tester')).id).toBe('session-1')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no title service'))
    for (const name of ['', '   ', 'x'.repeat(41), 'two\nlines']) {
      await expect(store.agent(CLAUDE, join(root, 'game'), signal, name)).rejects.toThrow(GameMcpSessionError)
    }
    expect(fakes.controller.create).toHaveBeenCalledTimes(1)
  })

  it('creates one Session for concurrent first calls', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const store = sessions()
    const agents = await Promise.all([1, 2, 3].map(() => store.agent(CLAUDE, join(root, 'game'), signal)))
    expect(new Set(agents.map(agent => agent.id)).size).toBe(1)
    expect(fakes.controller.create).toHaveBeenCalledTimes(1)
  })

  it('remembers both Sessions when two agents\' first calls come together and the first write is slow', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const write = vi.mocked(writeFileAtomic)
    const actual = write.getMockImplementation()
    write.mockImplementationOnce(async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 50))
      await actual?.(...args)
    })
    const store = sessions()
    const [claude, codex] = await Promise.all([store.agent(CLAUDE, join(root, 'game'), signal), store.agent(CODEX, join(root, 'game'), signal)])
    const saved = JSON.parse(await readFile(join(root, 'data', 'sessions.json'), 'utf8')) as { sessions: { client: string; sessionId: string }[] }
    expect(saved.sessions.map(({ client, sessionId }) => [client, sessionId]).sort()).toEqual([['claude-code', claude.id], ['codex', codex.id]])
  })

  it('creates a new Session when the remembered one left the project, was archived, or no longer exists', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const store = sessions()
    const first = await store.agent(CLAUDE, join(root, 'game'), signal)
    fakes.archivedSessionIds.push(first.id)
    const second = await store.agent(CLAUDE, join(root, 'game'), signal)
    expect(second.id).not.toBe(first.id)
    fakes.agents.delete(second.id)
    const third = await store.agent(CLAUDE, join(root, 'game'), signal)
    expect(third.id).not.toBe(second.id)
    fakes.workspaces[0]?.sessionIds.splice(0)
    const fourth = await store.agent(CLAUDE, join(root, 'game'), signal)
    expect(fourth.id).not.toBe(third.id)
  })

  it('reports a remembered Session that cannot be resumed', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const store = sessions()
    await store.agent(CLAUDE, join(root, 'game'), signal)
    fakes.resolveError = { code: 'session/writer-held', message: 'another Host writes this Session' }
    await expect(store.agent(CLAUDE, join(root, 'game'), signal))
      .rejects.toThrow('WASD Engine cannot open the Session of Claude Code: another Host writes this Session')
  })

  it('refuses relative, missing, and file paths, and a Host without game projects', async () => {
    const store = sessions()
    await expect(store.agent(CLAUDE, 'game', signal)).rejects.toThrow(GameMcpSessionError)
    await expect(store.agent(CLAUDE, join(root, 'missing'), signal)).rejects.toThrow('does not exist')
    await writeFile(join(root, 'file.txt'), 'x')
    await expect(store.agent(CLAUDE, join(root, 'file.txt'), signal)).rejects.toThrow('is not a folder')
    const bare = new Context()
    await expect(new ExternalSessions(bare, join(root, 'sessions.json'), []).agent(CLAUDE, root, signal)).rejects.toThrow('keeps no game projects')
    await bare.fiber.dispose()
  })

  it('refuses a network path before it opens the path, which on Windows connects to that computer', async () => {
    const store = sessions()
    for (const path of ['//host/share/game', String.raw`\\host\share\game`, String.raw`\\?\UNC\host\share\game`]) {
      const refused = store.agent(CLAUDE, path, signal)
      await expect(refused).rejects.toThrow(GameMcpSessionError)
      await expect(refused).rejects.toThrow(`${path} is a network path; pass a folder on this computer.`)
    }
    expect(fakes.registry.create).not.toHaveBeenCalled()
    expect(fakes.controller.create).not.toHaveBeenCalled()
  })

  it('starts over when the bindings file is not JSON or has another format', async () => {
    const file = join(root, 'sessions.json')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await writeFile(file, 'not json')
    expect((await sessions(file).agent(CLAUDE, join(root, 'game'), signal)).id).toBe('session-1')
    await writeFile(file, JSON.stringify({ version: 99, sessions: [] }))
    expect((await sessions(file).agent(CLAUDE, join(root, 'game'), signal)).id).toBe('session-2')
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('starts over when the bindings file holds JSON without fields, such as null', async () => {
    const file = join(root, 'sessions.json')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    for (const [index, value] of ['null', '7', '"sessions"', '[]'].entries()) {
      await writeFile(file, value)
      expect((await sessions(file).agent(CLAUDE, join(root, 'game'), signal)).id, value).toBe(`session-${index + 1}`)
    }
    expect(warn.mock.calls).toEqual(Array.from({ length: 4 }, () => [`game-mcp: ${file} has an unknown format; connected agents get new Sessions`]))
  })

  it('skips remembered Sessions it cannot read, and keeps the ones it can', async () => {
    const file = join(root, 'sessions.json')
    const stale = brandString<SessionId>('stale')
    const kept = brandString<SessionId>('kept')
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [stale, kept] })
    fakes.agents.set(stale, { id: stale } as Agent).set(kept, { id: kept } as Agent)
    const unreadable = [
      null,
      'claude-code',
      { workspaceId: 'game', client: 7, sessionId: stale },
      { workspaceId: 'game', client: 'claude-code' },
      { workspaceId: 'game', client: 'claude-code', name: 7, sessionId: stale },
      { workspaceId: 'game', client: 'claude-code', name: 'frame drops', task: 7, sessionId: stale },
      // A task is found by its title, in lowercase, so one without a name could never be.
      { workspaceId: 'game', client: 'claude-code', task: 'Frame drops', sessionId: stale },
      { workspaceId: 'game', client: 'claude-code', name: 'frame drops', task: 'Frame drops', folder: 7, sessionId: stale },
      // A Session works in a game project or in a temporary folder, never both, and always in one of them.
      { workspaceId: 'game', directory: join(root, 'game'), client: 'claude-code', sessionId: stale },
      { client: 'claude-code', sessionId: stale },
    ]
    const readable = { workspaceId: 'game', client: 'codex', sessionId: kept }
    await writeFile(file, JSON.stringify({ version: 1, sessions: [...unreadable, readable] }))
    const store = sessions(file)
    expect((await store.agent(CLAUDE, join(root, 'game'), signal)).id).toBe('session-1')
    expect((await store.agent(CODEX, join(root, 'game'), signal)).id).toBe(kept)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      version: 1, sessions: [readable, { workspaceId: 'game', client: 'claude-code', sessionId: 'session-1' }],
    })
  })
})

describe('ExternalSessions.openTask and findTask', () => {
  it('gives each task a Session of its own, apart from the named Sessions, and finds it again after a Host restart', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const titles: unknown[] = []
    Object.assign(fakes.controller, { rename: vi.fn(async (request: unknown) => { titles.push(request) }) })
    const store = sessions()
    const named = await store.agent(CLAUDE, join(root, 'game'), signal, 'Frame drops')
    const { agent: task, startedOver } = await store.openTask(CLAUDE, join(root, 'game'), signal, ' Frame drops ')
    const { agent: other } = await store.openTask(CODEX, join(root, 'game'), signal, 'Frame drops')
    expect(new Set([named.id, task.id, other.id]).size).toBe(3)
    expect(startedOver).toBe(false)
    // Titles that differ only in case are one task, from any folder of the game that is no game or checkout of its own.
    expect(await store.openTask(CLAUDE, join(root, 'game', 'nested'), signal, 'FRAME DROPS')).toEqual({ agent: task, startedOver: false })
    expect(titles).toEqual([
      { sessionId: named.id, title: 'Claude Code: Frame drops' },
      { sessionId: task.id, title: 'Claude Code: Frame drops' },
      { sessionId: other.id, title: 'Codex: Frame drops' },
    ])
    expect(JSON.parse(await readFile(join(root, 'data', 'sessions.json'), 'utf8'))).toEqual({
      version: 1,
      sessions: [
        { workspaceId: 'game', client: 'claude-code', name: 'frame drops', sessionId: named.id },
        { workspaceId: 'game', client: 'claude-code', name: 'frame drops', task: 'Frame drops', sessionId: task.id },
        { workspaceId: 'game', client: 'codex', name: 'frame drops', task: 'Frame drops', sessionId: other.id },
      ],
    })
    const restarted = sessions()
    expect(await restarted.findTask(CLAUDE, join(root, 'game'), signal, 'frame drops')).toEqual({ agent: task, titles: ['Frame drops'] })
    expect((await restarted.agent(CLAUDE, join(root, 'game'), signal, 'frame drops')).id).toBe(named.id)
    expect(fakes.controller.create).toHaveBeenCalledTimes(3)
  })

  it('names the agent\'s other tasks there, the latest first and at most ten, and creates nothing', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    Object.assign(fakes.controller, { rename: vi.fn(async () => {}) })
    await mkdir(join(root, 'other'))
    const store = sessions()
    expect(await store.findTask(CLAUDE, join(root, 'game'), signal, 'Boss fight')).toEqual({ titles: [] })
    await store.openTask(CODEX, join(root, 'game'), signal, 'Not Claude\'s')
    for (let task = 1; task <= 12; task++) await store.openTask(CLAUDE, join(root, 'game'), signal, `Task ${String(task)}`)
    await store.agent(CLAUDE, join(root, 'game'), signal, 'A game, not a task')
    const latest = ['Task 12', 'Task 11', 'Task 10', 'Task 9', 'Task 8', 'Task 7', 'Task 6', 'Task 5', 'Task 4', 'Task 3']
    expect(await store.findTask(CLAUDE, join(root, 'game'), signal, 'Boss fight')).toEqual({ titles: latest })
    // A folder that is no game project is not made one by a search.
    expect(await store.findTask(CLAUDE, join(root, 'other'), signal, 'Task 1')).toEqual({ titles: [] })
    expect(fakes.registry.create).not.toHaveBeenCalled()
    expect(fakes.controller.create).toHaveBeenCalledTimes(14)
  })

  it('works in the Git worktree or the game that the folder is or lies in, and keeps the tasks of each apart', async () => {
    const game = join(root, 'game')
    const worktree = join(game, '.claude', 'worktrees', 'jump')
    const [godot, unreal, created] = [join(game, 'frogs'), join(game, 'rocket'), join(game, 'new')]
    await mkdir(join(worktree, 'levels'), { recursive: true })
    await writeFile(join(worktree, '.git'), 'gitdir: /repo/.git/worktrees/jump\n')
    await mkdir(join(godot, 'levels'), { recursive: true })
    await writeFile(join(godot, 'project.godot'), '')
    await mkdir(unreal)
    await writeFile(join(unreal, 'Rocket.uproject'), '{}')
    await mkdir(join(created, '.wasdengine'), { recursive: true })
    await writeFile(join(created, '.wasdengine', 'project.json'), '{}')
    // The registration's own folder is a repository too; the file that macOS leaves beside a project's is no project.
    await mkdir(join(game, '.git'))
    await writeFile(join(game, 'nested', '._Rocket.uproject'), '')
    await mkdir(join(game, 'nested', '.wasdengine'))
    fakes.workspaces.push({ id: 'game', path: game, sessionIds: [] })
    Object.assign(fakes.controller, { rename: vi.fn(async () => {}) })
    const moved: unknown[] = []
    ctx.provide('workingDirectory', { set: async (agent: Agent, folder: string) => { moved.push([agent.id, folder]) } } as never)
    const store = sessions()
    const at = async (folder: string): Promise<string> => (await store.openTask(CLAUDE, folder, signal, 'Jump')).agent.id
    const own = await at(game)
    expect(await at(join(game, 'nested'))).toBe(own)
    const inWorktree = await at(join(worktree, 'levels'))
    expect(await at(worktree)).toBe(inWorktree)
    const others = [await at(join(godot, 'levels')), await at(unreal), await at(created)]
    expect(new Set([own, inWorktree, ...others]).size).toBe(5)
    expect(moved).toEqual([[inWorktree, worktree], [others[0], godot], [others[1], unreal], [others[2], created]])
    // Every Session stays in the list of the game project.
    expect(createRequests()).toEqual(Array.from({ length: 5 }, () => ({ workspaceId: 'game' })))

    await store.openTask(CLAUDE, worktree, signal, 'Swim')
    const restarted = sessions()
    expect(await restarted.findTask(CLAUDE, join(worktree, 'levels'), signal, 'jump')).toMatchObject({ agent: { id: inWorktree }, titles: ['Swim', 'Jump'] })
    expect(await restarted.findTask(CLAUDE, game, signal, 'swim')).toEqual({ titles: ['Jump'] })
    expect(moved).toHaveLength(5)
  })

  it('starts no task where its Session cannot work', async () => {
    const worktree = join(root, 'game', '.worktrees', 'jump')
    await mkdir(worktree, { recursive: true })
    await writeFile(join(worktree, '.git'), 'gitdir: /repo/.git/worktrees/jump\n')
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    const store = sessions()
    const open = (): Promise<unknown> => store.openTask(CLAUDE, worktree, signal, 'Jump')
    await expect(open()).rejects.toThrow(`WASD Engine's agent cannot work in ${worktree}: this Host keeps each Session in the folder of its game project`)
    ctx.provide('workingDirectory', { set: async () => { throw new Error('directory does not exist') } } as never)
    await expect(open()).rejects.toThrow(new GameMcpSessionError(`WASD Engine's agent cannot work in ${worktree}: directory does not exist`))
    expect(await store.findTask(CLAUDE, worktree, signal, 'Jump')).toEqual({ titles: [] })
  })

  it('no longer finds a task whose Session the user archived or deleted, and starts it in a new Session', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    Object.assign(fakes.controller, { rename: vi.fn(async () => {}) })
    const store = sessions()
    const { agent: first } = await store.openTask(CLAUDE, join(root, 'game'), signal, 'First')
    const { agent: second } = await store.openTask(CLAUDE, join(root, 'game'), signal, 'Second')
    fakes.archivedSessionIds.push(first.id)
    expect(await store.findTask(CLAUDE, join(root, 'game'), signal, 'First')).toEqual({ titles: ['Second'] })
    fakes.agents.delete(second.id)
    expect((await store.findTask(CLAUDE, join(root, 'game'), signal, 'Second')).agent).toBeUndefined()
    const { agent: again, startedOver } = await store.openTask(CLAUDE, join(root, 'game'), signal, 'First')
    expect(again.id).not.toBe(first.id)
    expect(startedOver).toBe(true)
    // The task started last comes first.
    expect((await store.findTask(CLAUDE, join(root, 'game'), signal, 'First')).titles).toEqual(['First', 'Second'])
  })

  it('works in a temporary folder without registering it as a game project', async () => {
    const temporary = join(root, 'tmp')
    await mkdir(join(temporary, 'game'), { recursive: true })
    Object.assign(fakes.controller, { rename: vi.fn(async () => {}) })
    const store = sessions(undefined, [temporary])
    const { agent: task } = await store.openTask(CLAUDE, join(temporary, 'game'), signal, 'Frame drops')
    expect(await store.findTask(CLAUDE, join(temporary, 'game'), signal, 'Frame drops')).toEqual({ agent: task, titles: ['Frame drops'] })
    expect(fakes.registry.create).not.toHaveBeenCalled()
    expect(createRequests()).toEqual([{ cwd: join(temporary, 'game') }])
  })

  it('refuses an unusable title without repeating it, and an unusable folder', async () => {
    const store = sessions()
    for (const title of ['', '   ', 'x'.repeat(41), 'secret\nplan']) {
      const refusal = new GameMcpSessionError('task must be a title of 1 to 40 characters without line breaks; write the details in message.')
      await expect(store.openTask(CLAUDE, join(root, 'game'), signal, title)).rejects.toThrow(refusal)
      await expect(store.findTask(CLAUDE, join(root, 'game'), signal, title)).rejects.toThrow(refusal)
    }
    await expect(store.openTask(CLAUDE, homedir(), signal, 'Everything')).rejects.toThrow('holds the home folder')
    await expect(store.findTask(CLAUDE, join(root, 'missing'), signal, 'Frame drops')).rejects.toThrow('does not exist')
    expect(fakes.controller.create).not.toHaveBeenCalled()
    expect(fakes.registry.create).not.toHaveBeenCalled()
  })

  it('reports a task\'s Session that cannot be resumed instead of starting the task again', async () => {
    fakes.workspaces.push({ id: 'game', path: join(root, 'game'), sessionIds: [] })
    Object.assign(fakes.controller, { rename: vi.fn(async () => {}) })
    const store = sessions()
    await store.openTask(CLAUDE, join(root, 'game'), signal, 'Frame drops')
    fakes.resolveError = { code: 'session/writer-held', message: 'another Host writes this Session' }
    const failure = 'WASD Engine cannot open the Session of Claude Code: another Host writes this Session'
    await expect(store.findTask(CLAUDE, join(root, 'game'), signal, 'Frame drops')).rejects.toThrow(failure)
    await expect(store.openTask(CLAUDE, join(root, 'game'), signal, 'Frame drops')).rejects.toThrow(failure)
    expect(fakes.controller.create).toHaveBeenCalledTimes(1)
  })
})

describe('ExternalSessions.agent in a temporary folder', () => {
  it('registers no game project: each agent\'s Session, and each named one, works in the folder and is remembered', async () => {
    const temporary = join(root, 'tmp')
    const scratch = join(temporary, 'scratch', 'game')
    await mkdir(scratch, { recursive: true })
    Object.assign(fakes.controller, { rename: vi.fn(async () => {}) })
    const store = sessions(undefined, [temporary])
    const shared = await store.agent(CLAUDE, scratch, signal)
    const builder = await store.agent(CLAUDE, scratch, signal, 'Builder')
    const codex = await store.agent(CODEX, scratch, signal)
    expect(new Set([shared.id, builder.id, codex.id]).size).toBe(3)
    expect(fakes.registry.create).not.toHaveBeenCalled()
    expect(createRequests()).toEqual([{ cwd: scratch }, { cwd: scratch }, { cwd: scratch }])
    expect(JSON.parse(await readFile(join(root, 'data', 'sessions.json'), 'utf8'))).toEqual({
      version: 1,
      sessions: [
        { directory: scratch, client: 'claude-code', sessionId: shared.id },
        { directory: scratch, client: 'claude-code', name: 'builder', sessionId: builder.id },
        { directory: scratch, client: 'codex', sessionId: codex.id },
      ],
    })
    // After a Host restart, the agent and each name find their Sessions again.
    expect((await sessions(undefined, [temporary]).agent(CLAUDE, scratch, signal)).id).toBe(shared.id)
    expect((await sessions(undefined, [temporary]).agent(CLAUDE, scratch, signal, 'BUILDER')).id).toBe(builder.id)
    expect(fakes.controller.create).toHaveBeenCalledTimes(3)
  })

  it('uses a game project registered there, and registers a folder outside the temporary folders', async () => {
    const temporary = join(root, 'tmp')
    await mkdir(join(temporary, 'kept', 'game'), { recursive: true })
    fakes.workspaces.push({ id: 'kept', path: join(temporary, 'kept'), sessionIds: [] })
    const store = sessions(undefined, [temporary])
    const kept = await store.agent(CLAUDE, join(temporary, 'kept', 'game'), signal)
    expect(fakes.workspaces[0]?.sessionIds).toEqual([kept.id])
    await store.agent(CLAUDE, join(root, 'game'), signal)
    expect(fakes.registry.create).toHaveBeenCalledTimes(1)
    expect(fakes.registry.create).toHaveBeenCalledWith(join(root, 'game'))
    expect(createRequests()).toEqual([{ workspaceId: 'kept' }, { workspaceId: 'w2' }])
  })

  it('finds a temporary folder that a symbolic link names, as /tmp names /private/tmp on macOS', async () => {
    const real = join(root, 'private', 'tmp')
    await mkdir(join(real, 'game'), { recursive: true })
    // A junction on Windows, which needs no privilege; other systems ignore the type.
    await symlink(real, join(root, 'tmp'), 'junction')
    const store = sessions(undefined, [join(root, 'tmp')])
    await store.agent(CLAUDE, join(root, 'tmp', 'game'), signal)
    await store.agent(CODEX, join(real, 'game'), signal)
    expect(fakes.registry.create).not.toHaveBeenCalled()
    expect(createRequests()).toEqual([{ cwd: join(real, 'game') }, { cwd: join(real, 'game') }])
  })

  it('creates a new Session when the remembered one was archived or no longer exists', async () => {
    const temporary = join(root, 'tmp')
    await mkdir(join(temporary, 'game'), { recursive: true })
    const store = sessions(undefined, [temporary])
    const first = await store.agent(CLAUDE, join(temporary, 'game'), signal)
    fakes.archivedSessionIds.push(first.id)
    const second = await store.agent(CLAUDE, join(temporary, 'game'), signal)
    expect(second.id).not.toBe(first.id)
    fakes.agents.delete(second.id)
    const third = await store.agent(CLAUDE, join(temporary, 'game'), signal)
    expect(third.id).not.toBe(second.id)
    expect(fakes.registry.create).not.toHaveBeenCalled()
  })
})
