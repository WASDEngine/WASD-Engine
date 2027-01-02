/**
 * The report of this computer's hardware: sent once for each sign-in of a run, and again after a time, since the free
 * storage changes.
 * @module @deepseek-ai/dsh-agent-feedback/src/hardware-report
 */
import type { UsageOutcome } from './api.ts'
import type { Hardware } from './hardware.ts'
import { TimedReport } from './timed-report.ts'

/** What the report needs from its plugin. */
export interface HardwareReportOptions {
  /** @returns the fingerprint of the sign-in now, or undefined while WASD Engine is signed out. */
  signIn(): Promise<string | undefined>
  /** @returns the id that names this computer to the site, or undefined while it has none. */
  computer(): Promise<string | undefined>
  /**
   * Read the hardware.
   * @param signal - cancellation.
   * @returns the hardware as it is now.
   */
  read(signal: AbortSignal): Promise<Hardware>
  /**
   * Send it for a sign-in.
   * @returns what became of the report.
   */
  send(signIn: string, computer: string, hardware: Hardware, signal: AbortSignal): Promise<UsageOutcome>
  /** Milliseconds after which a sign-in's report is due again. */
  readonly intervalMs: number
}

/** Tells the site what this computer is made of, unless it took or refused that for the sign-in within `intervalMs`. */
export class HardwareReport extends TimedReport {
  /** The last report that the site took or refused: its sign-in and when. */
  private told: { readonly signIn: string; readonly at: number } | undefined

  constructor(private readonly options: HardwareReportOptions) { super() }

  protected override async tell(signal: AbortSignal): Promise<void> {
    const signIn = await this.options.signIn()
    if (signIn === undefined || (this.told?.signIn === signIn && Date.now() - this.told.at < this.options.intervalMs)) return
    const computer = await this.options.computer()
    if (computer === undefined) return
    const hardware = await this.options.read(signal)
    // What the signal left out of the reading would be missing from the report.
    signal.throwIfAborted()
    if (await this.options.send(signIn, computer, hardware, signal) !== 'kept') this.told = { signIn, at: Date.now() }
  }
}
