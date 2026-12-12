/**
 * When the backup question shows: once per app run, as soon as an account is signed in that has not answered it and
 * this computer holds game files to back up. While no account is signed in, the settings are read again every
 * `signedOutPollMs`, so the question follows a sign-in. Back up my games and Not now record the answer; closing the
 * dialog leaves the question for the next run.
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
  private settled = false
  private disposed = false

  /**
   * @param read - read the account's backup settings.
   * @param write - record the answer: backups on or off.
   * @param signedOutPollMs - milliseconds between reads while no account is signed in.
   * @param warn - report a read that rejected.
   */
  constructor(
    private readonly read: () => Promise<Outcome<BackupSettingsView>>,
    private readonly write: (enabled: boolean) => Promise<Outcome<BackupSettingsView>>,
    private readonly signedOutPollMs: number,
    private readonly warn: (message: string, error: unknown) => void,
  ) {}

  /** Read the settings and show the question if it is due. */
  start(): void {
    if (this.settled || this.disposed) return
    this.read().then((answer) => {
      if (this.settled || this.disposed) return
      if (!answer.ok) return
      const settings = answer.value
      if (!settings.signedIn) {
        this.timer = setTimeout(() => { this.start() }, this.signedOutPollMs)
        return
      }
      // A signed-in account's question shows at most once per run.
      this.settled = true
      if (!settings.decided && settings.localBytes > 0) this.state.set({ ...CLOSED, open: true, settings })
    }, (error: unknown) => { this.warn('project-history: reading the backup settings failed', error) })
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
