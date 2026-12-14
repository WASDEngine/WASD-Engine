/**
 * When the backup question shows: once per app run, as soon as an account is signed in that has not answered it and
 * this computer holds game files to back up. While no account is signed in, and after a read that failed or rejected,
 * the settings are read again every `pollMs`, so the question follows a sign-in and a failed read is tried again. Back up
 * my games and Not now record the answer; closing the dialog leaves the question for the next run.
 */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { BackupSettingsView } from '../types.ts'
import type { Outcome } from './model.ts'

/** What the backup question shows. */
export interface QuestionState {
  /** Whether the dialog shows. */
  readonly open: boolean
  /** The account's settings the question was asked with. */
  readonly settings: BackupSettingsView | undefined
  /** Whether an answer is being saved. */
  readonly working: boolean
  /** The message of an answer that failed to save. */
  readonly failed: string | undefined
}

const CLOSED: QuestionState = { open: false, settings: undefined, working: false, failed: undefined }

/** The backup question of this app run. */
export class BackupQuestion {
  /** What the dialog shows. */
  readonly state: SnapshotStore<QuestionState> = createSnapshotStore(CLOSED)
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Whether a read of the settings runs, so that one read runs at a time. */
  private reading = false
  private settled = false
  private disposed = false

  /**
   * @param read - read the account's backup settings.
   * @param write - record the answer: backups on or off.
   * @param pollMs - milliseconds before the settings are read again while no account is signed in or after a failed read.
   * @param warn - report a read that rejected.
   */
  constructor(
    private readonly read: () => Promise<Outcome<BackupSettingsView>>,
    private readonly write: (enabled: boolean) => Promise<Outcome<BackupSettingsView>>,
    private readonly pollMs: number,
    private readonly warn: (message: string, error: unknown) => void,
  ) {}

  /** Read the settings and show the question if it is due; a read that waits for its time runs now instead. */
  start(): void {
    if (this.settled || this.disposed || this.reading) return
    clearTimeout(this.timer)
    this.reading = true
    const rejected = (error: unknown): undefined => {
      this.warn('project-history: reading the backup settings failed', error)
      return undefined
    }
    void this.read().catch(rejected).then((answer) => {
      this.reading = false
      if (this.disposed) return
      if (answer?.ok !== true || !answer.value.signedIn) {
        this.timer = setTimeout(() => { this.start() }, this.pollMs)
        return
      }
      const settings = answer.value
      // A signed-in account's question shows at most once per run.
      this.settled = true
      if (!settings.decided && settings.localBytes > 0) this.state.set({ ...CLOSED, open: true, settings })
    })
  }

  /**
   * Record the answer.
   * @param enabled - Back up my games, or Not now.
   */
  answer(enabled: boolean): void {
    const shown = this.state.getSnapshot()
    if (!shown.open || shown.working) return
    this.state.set({ ...shown, working: true, failed: undefined })
    void this.write(enabled).then((answer) => {
      this.state.set(answer.ok ? CLOSED : { ...this.state.getSnapshot(), working: false, failed: answer.message })
    })
  }

  /** Close the dialog without an answer, which the next run asks for again. */
  later(): void {
    if (this.state.getSnapshot().working) return
    this.state.set(CLOSED)
  }

  /** Stop reading. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
  }
}
