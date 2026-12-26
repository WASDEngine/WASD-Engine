/**
 * Project-wide ownership of engine work across Sessions. A start owns its place through preparation and admission,
 * then hands it to the run until the process exits. Releasing a project bars new work through the last exit and the
 * Windows DLL check. The tray can stop agent playtests independently of the user's games and builds.
 * @module @deepseek-ai/dsh-godot/src/playtests
 */
import { realpath } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { pathWithin } from '@deepseek-ai/dsh-game-mcp/kit'
import { GODOT_ERROR, GodotError } from './errors.ts'
import type { GodotRunStarter, ProjectRelease } from './types.ts'
import { projectLibraries } from './project-libraries.ts'

/** One process that may keep the files of a game open after a start returns. */
interface LiveGame {
  /** @returns after the process exits. */
  whenEnded(): Promise<void>
  /** @returns after shutdown and exit. */
  stop(): Promise<void>
}

/** One pending start, live game, or headless job. */
interface Work {
  readonly directory: string
  readonly kind: GodotRunStarter | 'job'
  readonly project: string | undefined
  readonly abort: AbortController
  readonly done: Promise<void>
  game?: LiveGame
}

/** Lifetime of an operation until scope exit, or through process exit once a game takes it over. */
export interface ProjectOperation extends Disposable {
  /** Cancellation by the caller or by a project release. */
  readonly signal: AbortSignal
  /**
   * Launch unless a release cancelled admission, and keep the game until its process exits.
   * @param start - starts the game.
   * @returns the live game.
   */
  launch<T extends LiveGame>(start: () => T): T
}

type ProjectScope = (directory: string) => boolean

/**
 * The selected registration owns its subdirectories up to the next registered project.
 * @param folder - canonical project root.
 * @param folders - registered project roots.
 * @returns a predicate on canonical engine project directories.
 */
function projectScope(folder: string, folders: readonly string[]): ProjectScope {
  const nested = folders.filter(other => Boolean(pathWithin(folder, other)))
  return directory => pathWithin(folder, directory) !== undefined && !nested.some(other => pathWithin(other, directory) !== undefined)
}

// The desktop shell needs one short display name, never a directory path or a menu command.
function trayTitle(directory: string, title: string | undefined): string | undefined {
  const value = title?.trim()
  const name = value && !/[\\/]/u.test(value) ? value : basename(directory)
  const text = name.replace(/\s+/gu, ' ').replaceAll('\0', '').trim()
  if (text.length <= 60) return text || undefined
  let short = ''
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (short.length + segment.length > 59) break
    short += segment
  }
  return short + '…'
}

/** One Host's pending starts, games and headless operations, including work in other agents' Sessions. */
export class ProjectWork {
  private readonly active = new Set<Work>()
  private readonly observers = new Set<(count: number, project?: string) => void>()
  private readonly releasing = new Set<ProjectScope>()
  private readonly resolving = new Set<Set<ProjectScope>>()

  /**
   * Track work once the project is known.
   * @param folder - project directory.
   * @param caller - request cancellation.
   * @param kind - who starts the game, or `job` for headless work.
   * @param title - engine project name, if set.
   * @returns the operation to hold with `using` until its work settles.
   */
  async begin(folder: string, caller: AbortSignal, kind: Work['kind'] = 'job', title?: string): Promise<ProjectOperation> {
    caller.throwIfAborted()
    // A release can start and finish during realpath. Remember it until this start's owner is known.
    const barriers = new Set(this.releasing)
    this.resolving.add(barriers)
    let directory: string
    try {
      directory = await realpath(folder)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      directory = resolve(folder)
    } finally {
      this.resolving.delete(barriers)
    }
    caller.throwIfAborted()
    if ([...barriers].some(matches => matches(directory))) {
      throw new GodotError('This game project is being released. Try again after it closes.', GODOT_ERROR.gameEnded)
    }
    const abort = new AbortController()
    const ended = Promise.withResolvers<void>()
    const project = kind === 'agent' ? trayTitle(directory, title) : undefined
    const work: Work = { directory, kind, project, abort, done: ended.promise }
    this.active.add(work)
    if (kind === 'agent') this.publish()
    const finish = (): void => {
      if (!this.active.delete(work)) return
      ended.resolve()
      if (kind === 'agent') this.publish()
    }
    const signal = AbortSignal.any([caller, abort.signal])
    return {
      signal,
      launch: (start) => {
        signal.throwIfAborted()
        const game = start()
        work.game = game
        void game.whenEnded().then(finish)
        return game
      },
      [Symbol.dispose]: () => { if (work.game === undefined) finish() },
    }
  }

  /**
   * Follow the number of agent games, including pending starts and games still shutting down.
   * @param observer - reads the initial count and subsequent changes.
   * @returns the unsubscriber.
   */
  watch(observer: (count: number, project?: string) => void): () => void {
    const { count, project } = this.status()
    observer(count, project)
    this.observers.add(observer)
    return () => { this.observers.delete(observer) }
  }

  private status(): { count: number; project: string | undefined } {
    const agents = [...this.active].filter(work => work.kind === 'agent')
    const first = agents[0]
    const project = agents.every(work => work.directory === first?.directory) ? first?.project : undefined
    return { count: agents.length, project }
  }

  private publish(): void {
    const { count, project } = this.status()
    for (const observer of [...this.observers]) {
      try { observer(count, project) }
      catch (error) { console.warn('Game tray update failed', error) }
    }
  }

  /**
   * Stop current agent games, including starts still waiting for admission.
   * @returns once those starts have settled and every game has exited.
   */
  async stopAgents(): Promise<void> {
    await this.stop([...this.active].filter(work => work.kind === 'agent'))
  }

  /**
   * Stop the project's work, then report DLLs still in use on Windows.
   * @param folder - registered project folder.
   * @param registered - roots of all the registered projects.
   * @param signal - cancellation of the diagnostic after the project stops.
   * @returns the shutdown count and any remaining DLL owners.
   */
  async release(folder: string, registered: readonly string[], signal: AbortSignal): Promise<ProjectRelease> {
    const matches = projectScope(folder, registered)
    this.releasing.add(matches)
    for (const barriers of this.resolving) barriers.add(matches)
    try {
      const work = [...this.active].filter(entry => matches(entry.directory))
      await this.stop(work)
      const libraries = await projectLibraries(folder, signal)
      return { stopped: work.length, libraries: libraries?.filter(item => matches(join(folder, item.file))) ?? null }
    } finally {
      this.releasing.delete(matches)
    }
  }

  private async stop(entries: readonly Work[]): Promise<void> {
    await Promise.all(entries.map(async (work) => {
      if (work.game === undefined) work.abort.abort(new GodotError('The user stopped the game project work.', GODOT_ERROR.gameEnded))
      else await work.game.stop()
      await work.done
    }))
  }
}
