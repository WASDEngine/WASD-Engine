/**
 * A report that the plugin tries to send at each of its report times.
 * @module @deepseek-ai/dsh-agent-feedback/src/timed-report
 */

/** Sends a report while the site lacks it, one try at a time. */
export abstract class TimedReport {
  /** The try on its way. */
  private running: Promise<void> | undefined

  /**
   * Send the report, if the site lacks it. A call while one runs joins it.
   * @param signal - cancellation; the next call then sends the report.
   * @returns once the report was sent, failed, or needs none; it never rejects.
   */
  flush(signal: AbortSignal): Promise<void> {
    this.running ??= this.tell(signal)
      // The signal ended the try, or a part of it failed: nothing was noted as told, so the next call tries again.
      .catch((_failed: unknown) => {})
      .finally(() => { this.running = undefined })
    return this.running
  }

  /**
   * Send the report, if the site lacks it, and note it as told unless the site may take it later.
   * @param signal - cancellation, which rejects.
   */
  protected abstract tell(signal: AbortSignal): Promise<void>
}
