/**
 * A playback position or a length on a clock.
 * @param seconds - the time.
 * @param tenths - whether to write tenths of a second, as for a sound of a few seconds.
 * @returns minutes and seconds, such as `0:12`, `2:31`, or `0:00.6`, with hours from one hour, such as `1:02:03`.
 */
export function clockText(seconds: number, tenths: boolean): string {
  const parts = Math.floor(Math.max(0, seconds) * 10 + 1e-6)
  const whole = Math.floor(parts / 10)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor(whole / 60) % 60
  const rest = `${String(whole % 60).padStart(2, '0')}${tenths ? `.${String(parts % 10)}` : ''}`
  return hours > 0 ? `${String(hours)}:${String(minutes).padStart(2, '0')}:${rest}` : `${String(minutes)}:${rest}`
}

/** Length in seconds below which a clock writes tenths. */
export const TENTHS_BELOW = 10
