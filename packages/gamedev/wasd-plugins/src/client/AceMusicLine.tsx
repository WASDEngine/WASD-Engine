/**
 * ACE Music's credit on a screen of this plugin that plays music ACE Music may have composed, which its license asks of
 * every such screen: the line "Music may be composed with ACE Music", whose name links to ACE Music.
 */
import type { ReactNode } from 'react'
import type { Translate } from './launch-view.ts'

/** ACE Music's address, which its credit links to. */
const ACE_MUSIC_URL = 'https://acemusic.ai'

/**
 * Render the credit.
 * @param props.screen - the screen that shows it, which the line's `data-ace-music-credit` names.
 * @param props.className - the line's class, in the screen's own look.
 * @param props.linkClassName - the link's class.
 * @param props.t - copy.
 * @returns the line, with the link where the language places the name.
 */
export function AceMusicLine({ screen, className, linkClassName, t }: {
  readonly screen: 'video' | 'launch'
  readonly className: string | undefined
  readonly linkClassName: string | undefined
  readonly t: Translate
}): ReactNode {
  const [before, after] = t('credit.aceMusic').split('{name}')
  return (
    <p className={className} data-ace-music-credit={screen}>
      {before}
      <a className={linkClassName} href={ACE_MUSIC_URL} target="_blank" rel="noopener noreferrer">{t('credit.aceMusicName')}</a>
      {after}
    </p>
  )
}
