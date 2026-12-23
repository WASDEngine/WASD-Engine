/**
 * A lane of the set-up: tools that install one after another, so that the first one has the whole connection. While
 * the lane runs, it installs what is missing, waits for a change, and tries what failed again after a while, unless a
 * server has a wrong file, which another attempt would only download again.
 * @module @deepseek-ai/dsh-game-tool-setup/src/lane
 */
import type { SetupTool } from './tool.ts'

/** How long a lane waits before it tries failed tools again. */
export interface LaneRetries {
  /** The first wait in milliseconds, which doubles after each further failure. */
  readonly initialMs: number
  /** The longest wait in milliseconds. */
  readonly maxMs: number
}

/** Tools that install one after another. */
export class SetupLane {
  /** Changes of the tools so far, which tells whether one came while the lane looked at them. */
  private changes = 0
  /** {@link changes} when the lane last began to look at its tools. */
  private seen = 0
  /** Ends the running wait for a change. */
  private wake: (() => void) | undefined

  /**
   * @param tools - the lane's tools in their order, read anew for each installation.
   * @param retries - the waits after a failure.
   * @param signal - ends the lane, which then rejects with its reason.
   */
  constructor(
    private readonly tools: () => readonly SetupTool[],
    private readonly retries: LaneRetries,
    private readonly signal: AbortSignal,
  ) {}

  /** Note that a tool changed, came, or went: a waiting lane goes on at once. */
  changed(): void {
    this.changes += 1
    this.wake?.()
  }

  /**
   * Install each tool that is missing, in order, once; a running installation is joined.
   * @param retry - whether to try failed tools again as well, except those with a wrong file.
   * @returns whether a tool is failed at the end that a later pass may install.
   */
  async pass(retry: boolean): Promise<boolean> {
    const tried = new Set<SetupTool>()
    for (;;) {
      this.seen = this.changes
      let failed = false
      let next: SetupTool | undefined
      for (const tool of this.tools()) {
        const view = await tool.view(this.signal)
        const { state } = view
        if (state === 'ready' || state === 'unsupported') continue
        if (state === 'failed' && view.wrongFile === true) continue
        if (!tried.has(tool) && (state !== 'failed' || retry)) {
          next = tool
          break
        }
        failed ||= state === 'failed'
      }
      if (next === undefined) return failed
      tried.add(next)
      await next.install(this.signal)
    }
  }

  /**
   * Keep the lane's tools installed until the signal ends it. A change never shortens the wait after a failure, since
   * a tool may tell of its own failure more than once.
   * @returns never; it rejects with the signal's reason.
   */
  async run(): Promise<never> {
    let wait = this.retries.initialMs
    /** When failed tools are tried again; undefined while none is failed. */
    let due: number | undefined
    for (;;) {
      const retry = due === undefined || performance.now() >= due
      if (!await this.pass(retry)) {
        wait = this.retries.initialMs
        due = undefined
      } else if (retry) {
        due = performance.now() + wait
        wait = Math.min(wait * 2, this.retries.maxMs)
      }
      await this.change(due === undefined ? undefined : Math.max(0, due - performance.now()))
    }
  }

  /** Wait for a change, or at most the given time. */
  private async change(milliseconds: number | undefined): Promise<void> {
    this.signal.throwIfAborted()
    if (this.changes !== this.seen) return
    const changed = Promise.withResolvers<void>()
    const timer = milliseconds === undefined ? undefined : setTimeout(changed.resolve, milliseconds)
    const abort = (): void => { changed.reject(this.signal.reason as Error) }
    this.signal.addEventListener('abort', abort, { once: true })
    this.wake = changed.resolve
    try {
      await changed.promise
    } finally {
      this.wake = undefined
      clearTimeout(timer)
      this.signal.removeEventListener('abort', abort)
    }
  }
}
