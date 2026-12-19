/**
 * The set-up in the Desktop app's introduction: one line at the foot of its pages and in its sign-in card, so that the
 * user sees that the tools arrive meanwhile. It never holds the user up. While a tool installs, it is a percentage
 * over a bar; once all did, it says so for a moment, or for as long as a place wants that keeps its height; and after a
 * failure it names the tool and offers to try again.
 */
import { useState } from 'react'
import { IconCheckOutlineRegular, IconWarningTriangleOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { OnboardingStatusOwner } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import { SetupBar, SetupRetry, type SetupFace } from './SetupParts.tsx'
import { setupText } from './texts.ts'
import css from './SetupLine.module.css'

/** Props of {@link SetupLine}: its place in the introduction, the followed set-up, and copy. */
export type SetupLineProps = OnboardingStatusOwner & PropsLocale<typeof NS> & SetupFace

/** Edge of the check mark and of the warning sign in pixels. */
const ICON_SIZE = 14

/**
 * Draw the line.
 * @param props - its place, the set-up, the retry, and copy.
 * @returns the line, or null while the set-up has nothing to tell.
 */
export function SetupLine({ className, lasting, useSetup, retry, t }: SetupLineProps) {
  const setup = useSetup(value => value)
  const { phase, percent } = setup
  // The phase that the line told last.
  const [told, tell] = useState(phase)
  if (phase !== 'idle' && phase !== told) tell(phase)
  if (phase === 'idle' && !(lasting && told === 'ready')) return null
  const text = setupText(setup, t)
  if (phase === 'running') {
    return (
      <div className={`${css.progress} ${className}`}>
        <span className={css.words}>
          <span>{text}</span>
          {percent !== undefined && <span className={css.percent}>{t('setup.percent', { percent })}</span>}
        </span>
        <SetupBar percent={percent} label={text} />
      </div>
    )
  }
  const failed = phase === 'failed'
  const Icon = failed ? IconWarningTriangleOutlineRegular : IconCheckOutlineRegular
  return (
    <div className={`${css.note} ${className}`} data-failed={failed ? '' : undefined}>
      <Icon className={css.icon} size={ICON_SIZE} />
      <span role={failed ? 'alert' : 'status'}>{text}</span>
      {failed && <SetupRetry retry={retry} t={t} />}
    </div>
  )
}
