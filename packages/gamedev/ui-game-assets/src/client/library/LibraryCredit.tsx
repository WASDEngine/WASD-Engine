/** The credit that has to stand beside a piece of music wherever it shows or plays, such as ACE Music's. */
import clsx from 'clsx'
import type { ReactNode } from 'react'
import type { LibraryCredit as Credit } from '@deepseek-ai/dsh-asset-library/types'
import type { Translate } from './names.ts'
import css from './LibraryCredit.module.css'

/** Props of {@link LibraryCredit}. */
export interface LibraryCreditProps {
  readonly credit: Credit
  /** A class for the line's placement. */
  readonly className?: string | undefined
  readonly t: Translate
}

/**
 * A line such as "Music by ACE Music", whose name links the licensor's page.
 * @param props - the credit, a class, and copy.
 * @returns the line.
 */
export function LibraryCredit({ credit, className, t }: LibraryCreditProps): ReactNode {
  // The name keeps its place in each language's sentence.
  const [before, after] = t('library.credit', { name: '\n' }).split('\n')
  return (
    <p className={clsx(css.line, className)}>
      {before}<a className={css.link} href={credit.url} target="_blank" rel="noopener noreferrer">{credit.name}</a>{after}
    </p>
  )
}
