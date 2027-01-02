/**
 * The report of the game engines that agents can use on this computer: sent once for each sign-in of a run, and again
 * when they changed.
 * @module @deepseek-ai/dsh-agent-feedback/src/engines
 */
import type { UsageOutcome } from './api.ts'
import { TimedReport } from './timed-report.ts'

/** What the report needs from its plugin. */
export interface EngineReportOptions {
  /** @returns the fingerprint of the sign-in now, or undefined while WASD Engine is signed out. */
  signIn(): Promise<string | undefined>
  /**
   * Look at the game engines.
   * @param signal - cancellation, which rejects.
   * @returns the ids of the ones agents can use now, or undefined while no service tells them.
   */
  usable(signal: AbortSignal): Promise<readonly string[] | undefined>
  /**
   * Send them for a sign-in.
   * @returns what became of the report.
   */
  send(signIn: string, engines: readonly string[], signal: AbortSignal): Promise<UsageOutcome>
}

/**
 * Tells the site which game engines agents can use on this computer, unless it took or refused the same ones for the
 * sign-in.
 */
export class EngineReport extends TimedReport {
  /** The last report that needs no other one: its sign-in and its engines. */
  private told: { readonly signIn: string; readonly engines: string } | undefined

  constructor(private readonly options: EngineReportOptions) { super() }

  protected override async tell(signal: AbortSignal): Promise<void> {
    const signIn = await this.options.signIn()
    if (signIn === undefined) return
    const usable = await this.options.usable(signal)
    if (usable === undefined) return
    const engines = usable.join(' ')
    if (this.told?.signIn === signIn && this.told.engines === engines) return
    if (await this.options.send(signIn, usable, signal) !== 'kept') this.told = { signIn, engines }
  }
}
