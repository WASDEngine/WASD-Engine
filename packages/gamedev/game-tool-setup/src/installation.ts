/**
 * One tool that WASD Engine downloads and installs by itself, such as the Blender runtime: whether it is there, one
 * installation at a time that every caller shares, and its progress for those who show it. This module imports nothing,
 * so a plugin without a Client that keeps this package among its dev dependencies bundles it alone.
 * @module @deepseek-ai/dsh-game-tool-setup/installation
 */

/** How far something that WASD Engine installs is. */
export type InstallationView =
  /** Nothing installs it: this computer cannot run it, or the configuration chose another way. */
  | { readonly state: 'unsupported' }
  /** It is not there, and no installation runs or failed; with the size of its download when that is known. */
  | { readonly state: 'missing'; readonly totalBytes?: number }
  /** It downloads: the bytes that arrived, those of earlier attempts included, and its size once that is known. */
  | { readonly state: 'downloading'; readonly receivedBytes: number; readonly totalBytes?: number }
  /** Its download arrived, and the installation goes on without the network, such as by unpacking it. */
  | { readonly state: 'installing'; readonly totalBytes?: number }
  /** It is there; with the size of its download when this app's installation brought it. */
  | { readonly state: 'ready'; readonly totalBytes?: number }
  /** It is not there, because the last installation stopped; with the bytes that had arrived, and its size once that was known. */
  | { readonly state: 'failed'; readonly message: string; readonly receivedBytes: number; readonly totalBytes?: number }

/** What arrived of a download, and its size once that is known. */
interface ArrivedBytes {
  readonly receivedBytes: number
  readonly totalBytes?: number
}

/** What a running installation tells of itself. */
export interface InstallationProgress {
  /**
   * The download goes on.
   * @param receivedBytes - the bytes that arrived, those of earlier attempts included.
   * @param totalBytes - the size of the download.
   */
  downloading(receivedBytes: number, totalBytes: number): void
  /** The download arrived, and the installation goes on without the network. */
  installing(): void
}

/** How one thing is found and installed. */
export interface InstallationSteps {
  /**
   * Look whether it is there.
   * @param signal - cancellation.
   * @returns whether it is ready, missing, or nothing to install.
   */
  look(signal: AbortSignal): Promise<'unsupported' | 'missing' | 'ready'>
  /**
   * The size of its download, as far as it is known before the download.
   * @returns the bytes, or undefined.
   */
  bytes?(): number | undefined
  /**
   * Download and install it. It runs once at a time, and only after `look` found it missing.
   * @param progress - told how it goes.
   * @param signal - aborts when the plugin stops.
   */
  install(progress: InstallationProgress, signal: AbortSignal): Promise<void>
}

/** A size as an optional field: left out while it is unknown. */
function sized(totalBytes: number | undefined): { readonly totalBytes?: number } {
  return totalBytes === undefined ? {} : { totalBytes }
}

/** The steps in which a download's progress is told: whole megabytes. */
const PROGRESS_STEP_BYTES = 1_000_000

/**
 * Wait for an operation that goes on without the caller, such as a download that several callers share.
 * @param operation - the shared operation, which is not meant to reject; a rejection ends the wait with its reason.
 * @param signal - ends this wait, which then rejects with its reason.
 * @returns the operation's value.
 */
function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the caller's cancellation reason.
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    void operation.then((value) => {
      signal.removeEventListener('abort', abort)
      resolve(value)
    }, (error: unknown) => {
      signal.removeEventListener('abort', abort)
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the operation's own reason.
      reject(error)
    })
  })
}

/** The state of one thing that WASD Engine installs, and its installation. */
export class Installation {
  /** The running installation; undefined while none runs. */
  private running: Promise<InstallationView> | undefined
  /** What the running installation does. */
  private step: 'downloading' | 'installing' = 'downloading'
  /** The download of the installation that runs or ran last. */
  private arrived: ArrivedBytes = { receivedBytes: 0 }
  /** Why the last installation stopped; undefined after one that succeeded. */
  private failure: string | undefined
  private readonly watchers = new Set<() => void>()
  private readonly lifetime = new AbortController()

  /** @param steps - how the thing is found and installed. */
  constructor(private readonly steps: InstallationSteps) {}

  /**
   * Tell how far it is.
   * @param signal - cancellation.
   * @returns what the running installation does, or whether the thing is there.
   */
  async view(signal: AbortSignal): Promise<InstallationView> {
    const before = this.runningView()
    if (before !== undefined) return before
    const state = await this.steps.look(signal)
    // An installation that began meanwhile knows more.
    const meanwhile = this.runningView()
    if (meanwhile !== undefined) return meanwhile
    if (state === 'unsupported') return { state }
    if (state === 'ready') return { state, ...sized(this.arrived.totalBytes) }
    if (this.failure !== undefined) return { state: 'failed', message: this.failure, ...this.arrived }
    return { state, ...sized(this.steps.bytes?.()) }
  }

  /**
   * Install it unless it is there, or join the installation that runs.
   * @param signal - ends this wait; the installation goes on.
   * @returns the view once the installation settled; a failed one, or one after which `look` failed, is `failed`, with
   *   the reason, not a rejection.
   */
  async install(signal: AbortSignal): Promise<InstallationView> {
    this.lifetime.signal.throwIfAborted()
    const view = await this.view(signal)
    if (view.state === 'ready' || view.state === 'unsupported') return view
    return await untilAborted(this.running ?? this.begin(), signal)
  }

  /**
   * Observe changes of the view.
   * @param listener - called after each change; a download tells of every megabyte.
   * @returns the unsubscriber.
   */
  watch(listener: () => void): () => void {
    this.watchers.add(listener)
    return () => { this.watchers.delete(listener) }
  }

  /** Tell the observers that something else than the installation changed what `look` finds, such as a setting. */
  refresh(): void {
    this.changed()
  }

  /**
   * End the running installation, as when the plugin stops.
   * @returns once it ended.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort(new Error('WASD Engine stopped.'))
    await this.running
  }

  /** What the running installation does, or undefined while none runs. */
  private runningView(): InstallationView | undefined {
    if (this.running === undefined) return undefined
    return this.step === 'downloading' ? { state: this.step, ...this.arrived } : { state: this.step, ...sized(this.arrived.totalBytes) }
  }

  private begin(): Promise<InstallationView> {
    this.step = 'downloading'
    this.arrived = { receivedBytes: 0, ...sized(this.steps.bytes?.()) }
    // The installation starts once it is the running one, which it clears when it settles, also when its steps throw at once.
    const running = Promise.resolve().then(async () => await this.run())
    this.running = running
    this.changed()
    return running
  }

  private async run(): Promise<InstallationView> {
    const { signal } = this.lifetime
    try {
      await this.steps.install({
        downloading: (receivedBytes, totalBytes) => { this.downloading(receivedBytes, totalBytes) },
        installing: () => {
          this.step = 'installing'
          this.changed()
        },
      }, signal)
      // Otherwise whoever installs what is missing would install it again and again.
      this.failure = await this.steps.look(signal) === 'missing' ? 'The installation ended, but did not put everything in its place.' : undefined
    } catch (error) {
      this.failure = (error as Error).message
    }
    this.running = undefined
    let view: InstallationView
    try {
      view = signal.aborted ? { state: 'failed', message: 'WASD Engine stopped.', ...this.arrived } : await this.view(signal)
    } catch (error) {
      // A look that fails right after the installation, such as one whose file another program holds (EBUSY).
      view = { state: 'failed', message: (error as Error).message, ...this.arrived }
    }
    this.changed()
    return view
  }

  private downloading(receivedBytes: number, totalBytes: number): void {
    const before = this.arrived
    this.arrived = { receivedBytes, totalBytes }
    const told = before.totalBytes === totalBytes
      && Math.floor(before.receivedBytes / PROGRESS_STEP_BYTES) === Math.floor(receivedBytes / PROGRESS_STEP_BYTES)
    if (!told) this.changed()
  }

  private changed(): void {
    for (const watcher of [...this.watchers]) watcher()
  }
}
