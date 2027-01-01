/** The sign on a sound's button: that its file is on the way, that it pauses what plays, or that it plays. */
import type { ReactNode } from 'react'
import { IconPauseOutlineRegular, IconPlayOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PlayerState } from './player.ts'

/**
 * Render the sign.
 * @param props - where the sound stands, undefined for one that was not played, and the sign's width and height in pixels.
 * @returns the sign.
 */
export function PlayGlyph({ status, size }: { readonly status: PlayerState['status'] | undefined; readonly size: number }): ReactNode {
  if (status === 'loading') return <StateDot state="ongoing" />
  return status === 'playing' ? <IconPauseOutlineRegular size={size} /> : <IconPlayOutlineRegular size={size} />
}
