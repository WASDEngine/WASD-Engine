/**
 * What the choice of game engines shows: the Host's view, followed from its `gameEngines.follow` stream while something
 * reads it, the user's own picks, which show at once and are saved in order, and why the Host refused the user's
 * acceptance of an engine's license, which its view does not say. The first subscriber opens the stream
 * and the last one closes it; the view stays readable for the next subscriber. A stream that ends after it delivered
 * reopens at once; one that stops before its first view reopens after {@link FOLLOW_RETRY_INITIAL_MS}, doubling up to
 * {@link FOLLOW_RETRY_MAX_MS}, for as long as anything subscribes.
 */
import { notifySubscribers } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GameEngineId, GameEnginesView, GameEngineView } from '../types.ts'

/** Delay before a stream reopens after an attempt that delivered nothing. */
export const FOLLOW_RETRY_INITIAL_MS = 1000

/** Ceiling of the reopen delay. */
export const FOLLOW_RETRY_MAX_MS = 30_000

/** The engines in display order. */
const ENGINE_ORDER: readonly GameEngineId[] = ['godot', 'unreal']

/** An acceptance of an engine's license that the Host did not record. */
export interface RefusedAcceptance {
  /** The engine. */
  readonly engine: GameEngineId
  /** Why, in the Host's words. */
  readonly message: string
}

/** What the introduction's step and the Settings row read. */
export interface EnginesSnapshot {
  /** The latest view, or null before the first one. */
  readonly view: GameEnginesView | null
  /** The user's picks until they are saved and the Host's view shows them; null shows the Host's choice. */
  readonly picked: readonly GameEngineId[] | null
  /** Whether the last picks could not be saved. */
  readonly saveFailed: boolean
  /** The user's last acceptance of a license when the Host refused it, until the user accepts again or the engine installs. */
  readonly refused: RefusedAcceptance | null
  /** Whether an attempt to read the engines ended and none has delivered a view yet. */
  readonly unavailable: boolean
}

/** One item of a {@link ViewStream}. */
export interface ViewDelivery {
  /** The view. */
  readonly value: GameEnginesView
  /** Mark the item as applied. */
  accept(): void
}

/** One logical follow stream that reopens itself across carrier losses (the Gateway's `RemoteStream`). */
export interface ViewStream extends AsyncIterable<ViewDelivery> {
  /** Stop the stream for good. @returns once nothing can still deliver. */
  dispose(): Promise<void>
}

/** Host operations of the model. */
export interface EnginesModelOptions {
  /** Open the follow stream. @returns a stream nobody iterates yet. */
  readonly open: () => ViewStream
  /** Save at least one engine as the user's choice. @param engines - the choice. @returns whether the Host saved it. */
  readonly choose: (engines: readonly GameEngineId[]) => Promise<boolean>
  /**
   * Save the engine of a project's game.
   * @param projectDir - absolute folder of the project.
   * @param engine - the engine.
   * @returns whether the Host saved it.
   */
  readonly pickForProject: (projectDir: string, engine: GameEngineId) => Promise<boolean>
  /**
   * Record that the user accepted an engine's license, and install the engine.
   * @param engine - the engine.
   * @param version - the license's version.
   * @returns why the Host refused, or undefined after the installation, whose own failure the view shows.
   */
  readonly accept: (engine: GameEngineId, version: string) => Promise<string | undefined>
}

/** The choice of game engines. */
export interface EnginesModel {
  /** Snapshot observable; the renderer binds it as `useEngines`. */
  readonly observable: HostObservable<EnginesSnapshot>
  /** Turn one engine on or off. A choice without any engine shows but is not saved, so the Host keeps the last one. */
  readonly toggle: (engine: GameEngineId) => void
  /**
   * Save the engine of a project's game, after the picks before it.
   * @param projectDir - absolute folder of the project.
   * @param engine - the engine.
   * @returns whether the Host saved it.
   */
  readonly pickForProject: (projectDir: string, engine: GameEngineId) => Promise<boolean>
  /** Accept an engine's license and install it. @param engine - the engine. @param version - the license's version. */
  readonly accept: (engine: GameEngineId, version: string) => void
  /** Stop following and drop every subscriber. */
  readonly close: () => void
}

/**
 * The engines that a snapshot shows as chosen.
 * @param snapshot - the model's snapshot.
 * @returns the user's picks, else the Host's choice, in display order.
 */
export function chosenEngines(snapshot: EnginesSnapshot): readonly GameEngineId[] {
  return snapshot.picked ?? snapshot.view?.chosen ?? []
}

/**
 * Why the user's acceptance of an engine's license was refused.
 * @param snapshot - the model's snapshot.
 * @param engine - the engine.
 * @returns the Host's words, or undefined when nothing was refused.
 */
export function refusalOf(snapshot: EnginesSnapshot, engine: GameEngineId): string | undefined {
  const { refused } = snapshot
  return refused?.engine === engine ? refused.message : undefined
}

/**
 * The engines that the dialogs for a new game offer: those that this computer runs, while that leaves a choice.
 * @param snapshot - the model's snapshot.
 * @returns at least two engines in display order, or none before the first view and where fewer run.
 */
export function offeredEngines(snapshot: EnginesSnapshot): readonly GameEngineView[] {
  const engines = snapshot.view?.engines.filter(({ state }) => state !== 'unsupported') ?? []
  return engines.length < 2 ? [] : engines
}

/**
 * The engine that the Create a game project dialog shows for the new game until the user picks one there.
 * @param snapshot - the model's snapshot.
 * @returns the first offered engine that the user builds games with, which is Godot for both, or the first offered one
 *   before they chose; undefined while the dialog offers none.
 */
export function suggestedEngine(snapshot: EnginesSnapshot): GameEngineId | undefined {
  const offered = offeredEngines(snapshot).map(({ id }) => id)
  const chosen = chosenEngines(snapshot)
  return offered.find(id => chosen.includes(id)) ?? offered[0]
}

/** Whether an engine is not installed and nothing installs it, which is when its license can be accepted. */
function isMissing(view: GameEnginesView | null, engine: GameEngineId): boolean {
  return view?.engines.some(({ id, state }) => id === engine && state === 'missing') === true
}

function same(left: readonly GameEngineId[], right: readonly GameEngineId[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/**
 * Create the model of the choice of game engines.
 * @param options - the Host operations.
 * @returns the model, which follows the Host while it has subscribers.
 */
export function createEnginesModel(options: EnginesModelOptions): EnginesModel {
  const { open, choose, pickForProject, accept } = options
  let current: EnginesSnapshot = { view: null, picked: null, saveFailed: false, refused: null, unavailable: false }
  const subscribers = new Set<() => void>()
  let stream: ViewStream | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  /** Saves run in the order of the picks. */
  let saves: Promise<void> = Promise.resolve()
  /** How many picks of `toggle` are still to save. Until then a view may show the same engines only by chance. */
  let unsaved = 0
  const publish = (next: EnginesSnapshot): void => {
    current = next
    notifySubscribers(subscribers, '[game-engines] choice')
  }
  /** The user's picks until they are saved and a view shows them, then null. */
  const pendingPicks = (view: GameEnginesView | null): EnginesSnapshot['picked'] => {
    const { picked } = current
    return unsaved === 0 && picked !== null && same(picked, view?.chosen ?? []) ? null : picked
  }
  const receive = (view: GameEnginesView): void => {
    const { refused } = current
    publish({
      ...current,
      view,
      picked: pendingPicks(view),
      refused: refused !== null && isMissing(view, refused.engine) ? refused : null,
      unavailable: false,
    })
  }
  const stop = (): void => {
    clearTimeout(retry)
    retry = undefined
    const stopped = stream
    stream = undefined
    void stopped?.dispose()
  }
  const follow = (): void => {
    retry = undefined
    const opened = open()
    stream = opened
    void (async () => {
      let delivered = false
      try {
        for await (const delivery of opened) {
          if (stream !== opened) return
          delivery.accept()
          delivered = true
          failures = 0
          receive(delivery.value)
        }
      } catch (_streamFailed) {
        // A terminal stream failure stops the stream as an end does; both reopen it below.
      }
      if (stream !== opened) return
      stream = undefined
      if (delivered) {
        follow()
        return
      }
      if (current.view === null) publish({ ...current, unavailable: true })
      failures += 1
      retry = setTimeout(follow, Math.min(FOLLOW_RETRY_MAX_MS, FOLLOW_RETRY_INITIAL_MS * 2 ** (failures - 1)))
    })()
  }
  return {
    observable: {
      getSnapshot: () => current,
      subscribe: (listener) => {
        subscribers.add(listener)
        if (subscribers.size === 1) {
          failures = 0
          follow()
        }
        return () => {
          subscribers.delete(listener)
          if (subscribers.size === 0) stop()
        }
      },
    },
    toggle: (engine) => {
      const before = chosenEngines(current)
      const picked = ENGINE_ORDER.filter(id => (id === engine) !== before.includes(id))
      publish({ ...current, picked, saveFailed: false })
      if (picked.length === 0) return
      unsaved += 1
      saves = saves.then(async () => {
        const accepted = await choose(picked)
        unsaved -= 1
        // A refused pick shows the Host's choice again, unless the user picked anew meanwhile.
        if (!accepted && current.picked === picked) publish({ ...current, picked: null, saveFailed: true })
        else if (pendingPicks(current.view) !== current.picked) publish({ ...current, picked: null })
      })
    },
    pickForProject: async (projectDir, engine) => {
      const saved = saves.then(async () => await pickForProject(projectDir, engine))
      saves = saved.then(() => undefined)
      return await saved
    },
    accept: (engine, version) => {
      publish({ ...current, refused: null })
      void accept(engine, version).then((message) => {
        // A call that was lost after the Host recorded the acceptance refused nothing: the engine installs.
        if (message !== undefined && isMissing(current.view, engine)) publish({ ...current, refused: { engine, message } })
      })
    },
    close: () => {
      subscribers.clear()
      stop()
    },
  }
}
