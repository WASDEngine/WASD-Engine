/** The Asset Library's glyph: its guide entry, its chip, and the button in the Assets tab that opens it. */
import type { ReactNode } from 'react'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'

/**
 * Draw two books that stand and one that leans, in the surrounding text color.
 * @param props - square edge in pixels (default 16) and a layout class.
 * @returns a decorative SVG glyph.
 */
export function LibraryGlyph({ size = 16, className }: IconProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <rect x="1.75" y="2.5" width="3" height="11" rx=".75" stroke="currentColor" />
      <rect x="4.75" y="4.5" width="3" height="9" rx=".75" stroke="currentColor" />
      <path d="M9.02 4.36l1.93-.52a.75.75 0 0 1 .92.53l2.14 7.97a.75.75 0 0 1-.53.92l-1.93.52a.75.75 0 0 1-.92-.53L8.49 5.28a.75.75 0 0 1 .53-.92Z" stroke="currentColor" />
      <path d="M1.75 11h3M4.75 7h3M9.2 7.95l3.4-.91" stroke="currentColor" />
    </svg>
  )
}
