/**
 * Agents' playtests in this Host, across Sessions, which the Desktop tray counts, names, and stops apart from the user's
 * own games and builds. A start counts through preparation and admission, then as its game until the process exits.
 * @module @deepseek-ai/dsh-godot/src/playtests
 */
import { realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { GODOT_ERROR, GodotError } from './errors.ts'
import type { GodotRunStarter } from './types.ts'

/** One process that may keep the files of a game open after a start returns. */
interface LiveGame {
  /** @returns after the process exits. */
  whenEnded(): Promise<void>
  /** @returns after shutdown and exit. */
  stop(): Promise<void>
}

/** One pending start or live game of an agent. */
interface Playtest {
  readonly directory: string
  readonly project: string | undefined
  readonly abort: AbortController
  readonly done: Promise<void>
  game?: LiveGame
}

/** One start of a game, by an agent or the user, until scope exit. An agent's game then counts until its process exits. */
export interface GameStart extends Disposable {
  /** Cancellation by the caller, and of an agent's start also from the tray. */
  readonly signal: AbortSignal
  /**
   * Launch the game unless its start was cancelled.
   * @param start - starts the game.
   * @returns the live game.
   */
  launch<T extends LiveGame>(start: () => T): T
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

/** One Host's pending starts and live games of agents, in every Session. */
export class AgentPlaytests {
  private readonly active = new Set<Playtest>()
  private readonly observers = new Set<(count: number, project?: string) => void>()

  /**
   * Begin a start once its project is known. The user's own starts are not counted, and only their caller cancels them.
   * @param folder - project directory.
   * @param caller - request cancellation.
   * @param startedBy - who starts the game.
   * @param title - engine project name, if set.
   * @returns the start to hold with `using` until its game launched or the start failed.
   */
  async begin(folder: string, caller: AbortSignal, startedBy: GodotRunStarter, title?: string): Promise<GameStart> {
    caller.throwIfAborted()
    if (startedBy === 'user') {
      return {
        signal: caller,
        launch: (start) => {
          caller.throwIfAborted()
          return start()
        },
        [Symbol.dispose]: () => {},
      }
    }
    let directory: string
    try {
      directory = await realpath(folder)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      directory = resolve(folder)
    }
    caller.throwIfAborted()
    const abort = new AbortController()
    const ended = Promise.withResolvers<void>()
    const playtest: Playtest = { directory, project: trayTitle(directory, title), abort, done: ended.promise }
    this.active.add(playtest)
    this.publish()
    const finish = (): void => {
      if (!this.active.delete(playtest)) return
      ended.resolve()
      this.publish()
    }
    const signal = AbortSignal.any([caller, abort.signal])
    return {
      signal,
      launch: (start) => {
        signal.throwIfAborted()
        const game = start()
        playtest.game = game
        void game.whenEnded().then(finish)
        return game
      },
      [Symbol.dispose]: () => { if (playtest.game === undefined) finish() },
    }
  }

  /**
   * Follow the number of playtests, including pending starts and games still shutting down.
   * @param observer - reads the initial count and subsequent changes, with the project name while all are of one project.
   * @returns the unsubscriber.
   */
  watch(observer: (count: number, project?: string) => void): () => void {
    const { count, project } = this.status()
    observer(count, project)
    this.observers.add(observer)
    return () => { this.observers.delete(observer) }
  }

  private status(): { count: number; project: string | undefined } {
    const playtests = [...this.active]
    const first = playtests[0]
    const project = playtests.every(playtest => playtest.directory === first?.directory) ? first?.project : undefined
    return { count: playtests.length, project }
  }

  private publish(): void {
    const { count, project } = this.status()
    for (const observer of [...this.observers]) {
      try { observer(count, project) }
      catch (error) { console.warn('Game tray update failed', error) }
    }
  }

  /**
   * Stop the playtests that are active now, including starts still waiting for admission.
   * @returns once those starts have settled and every game has exited.
   */
  async stop(): Promise<void> {
    await Promise.all([...this.active].map(async (playtest) => {
      if (playtest.game === undefined) playtest.abort.abort(new GodotError('The user stopped this playtest.', GODOT_ERROR.gameEnded))
      else await playtest.game.stop()
      await playtest.done
    }))
  }
}
