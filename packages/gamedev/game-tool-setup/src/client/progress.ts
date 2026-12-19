/**
 * How far the set-up is as a whole, worked out from the Host's views. The tools that install from when the first one
 * begins until none is left make one round, with one percentage that never goes down: when another download joins, such
 * as that of an engine the user just chose, or one drops out because it failed, the percentage goes on from where it is,
 * and the rest of the bar stands for all that is still to come. While the size of a download that runs or is next is not
 * known yet, the percentage stays where it is, or is none before the first one: one worked out from the others alone,
 * such as from an engine that began before the window opened, would be far too high.
 */
import type { ToolSetupId, ToolSetupItem } from '../types.ts'

/**
 * What the set-up does: `idle`, nothing, as when every tool was there before; `running`, tools install or wait for
 * their turn; `failed`, none does and at least one could not be installed; and `ready`, every tool just became ready.
 */
export type SetupPhase = 'idle' | 'running' | 'failed' | 'ready'

/** The set-up as the window shows it. */
export interface SetupSnapshot {
  /** What it does. */
  readonly phase: SetupPhase
  /** The tools, in display order. */
  readonly items: readonly ToolSetupItem[]
  /** How far all running installations are together, below 100; undefined outside them and before their sizes are known. */
  readonly percent: number | undefined
  /** Seconds until their downloads arrived, at the speed of the last moments; undefined until that can be told. */
  readonly secondsLeft: number | undefined
}

/** Highest percentage of a round, whose last tool is still unpacked once every download arrived. */
const MAX_PERCENT = 99

/** Time in milliseconds over which the speed of the downloads is measured; a longer one only when no view came within it. */
const SPEED_WINDOW_MS = 30_000

/** Shortest one: the speed of less time changes too much to tell the time left from. */
const SPEED_MIN_MS = 5_000

/**
 * Whether a tool is on its way: it installs or waits for its turn.
 * @param item - the tool.
 * @returns whether it is.
 */
export function isPending(item: ToolSetupItem): boolean {
  const { state } = item
  return state === 'waiting' || state === 'downloading' || state === 'installing'
}

/**
 * How much of one tool's download arrived.
 * @param item - the tool.
 * @returns the percentage, at most 99, or undefined before the size of the download is known.
 */
export function itemPercent(item: ToolSetupItem): number | undefined {
  const { receivedBytes, totalBytes } = item
  return totalBytes === undefined || totalBytes === 0 ? undefined : wholePercent(receivedBytes / totalBytes)
}

function wholePercent(share: number): number {
  return Math.min(MAX_PERCENT, Math.floor(share * 100))
}

/** Tools that install one after another or side by side under one percentage. */
class Round {
  private readonly tools = new Set<ToolSetupId>()
  /** Size of their downloads in the last view that told all sizes, and how much of it had arrived. */
  private total = 0
  private received = 0
  /** How much of the bar that view filled, from 0 to 1; undefined before the first one. */
  private share: number | undefined
  /** Where the bar goes on from: above this share, it fills with the bytes that arrive after these. */
  private from = { share: 0, received: 0 }
  /** What had arrived when, since then: the views within {@link SPEED_WINDOW_MS}, after the last one before it. */
  private samples: readonly { readonly time: number; readonly received: number }[] = []

  next(items: readonly ToolSetupItem[], now: number): Pick<SetupSnapshot, 'percent' | 'secondsLeft'> {
    const { share } = this
    let total = 0
    let received = 0
    let unsized = false
    for (const item of items) {
      if (isPending(item)) this.tools.add(item.id)
      if (item.state === 'failed' || !this.tools.has(item.id)) continue
      unsized ||= item.totalBytes === undefined && (item.state === 'waiting' || item.state === 'downloading')
      total += item.totalBytes ?? 0
      received += item.receivedBytes
    }
    // How much is still to come cannot be told.
    if (unsized || total === 0) return { percent: share === undefined ? undefined : wholePercent(share), secondsLeft: undefined }
    // The downloads changed, or one began anew because its file was damaged.
    if (total !== this.total || received < this.received) {
      this.from = share !== undefined && share > received / total ? { share, received } : { share: 0, received: 0 }
      this.samples = []
    }
    this.total = total
    this.received = received
    const { from } = this
    this.share = from.share + (1 - from.share) * ((received - from.received) / (total - from.received))
    const before = this.samples.findLastIndex(({ time }) => now - time > SPEED_WINDOW_MS)
    this.samples = [...this.samples.slice(Math.max(0, before)), { time: now, received }]
    return { percent: wholePercent(this.share), secondsLeft: this.secondsLeft(now) }
  }

  private secondsLeft(now: number): number | undefined {
    const left = this.total - this.received
    if (left === 0) return 0
    const first = this.samples.find(({ time }) => now - time >= SPEED_MIN_MS)
    if (first === undefined || first.received === this.received) return undefined
    return left * (now - first.time) / (this.received - first.received) / 1000
  }
}

/** Works out what the window shows from one view of the Host after another. */
export class SetupProgress {
  private round: Round | undefined
  private current: SetupSnapshot = { phase: 'idle', items: [], percent: undefined, secondsLeft: undefined }

  /** What the last view came to. */
  get snapshot(): SetupSnapshot {
    return this.current
  }

  /**
   * Take the Host's next view.
   * @param items - its tools.
   * @param now - when it came, in milliseconds.
   */
  next(items: readonly ToolSetupItem[], now: number): void {
    if (items.some(isPending)) {
      this.round ??= new Round()
      this.current = { phase: 'running', items, ...this.round.next(items, now) }
      return
    }
    this.round = undefined
    this.current = { phase: this.ended(items), items, percent: undefined, secondsLeft: undefined }
  }

  /** The phase after a view in which nothing installs or waits to. */
  private ended(items: readonly ToolSetupItem[]): SetupPhase {
    if (items.some(({ state }) => state === 'failed')) return 'failed'
    // Tools that were there from the start are no news.
    return items.length === 0 || this.current.phase === 'idle' ? 'idle' : 'ready'
  }

  /** Stop telling that the tools are ready. */
  rest(): void {
    this.current = { ...this.current, phase: 'idle' }
  }
}
