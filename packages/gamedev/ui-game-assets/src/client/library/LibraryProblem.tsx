/** What kept the library from doing something, as a sentence with a button to try again where that can help. */
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryLocaleKey } from './locales.ts'
import type { Translate } from './names.ts'
import type { LibraryProblem as Problem } from './source.ts'
import css from './LibraryProblem.module.css'

const TEXTS: Readonly<Record<Problem, LibraryLocaleKey>> = {
  signedOut: 'library.problem.signedOut',
  closed: 'library.problem.closed',
  limit: 'library.problem.limit',
  gone: 'library.problem.gone',
  notSaved: 'library.problem.notSaved',
  noProject: 'library.problem.noProject',
  tooLarge: 'library.problem.tooLarge',
  unreachable: 'library.problem.unreachable',
}

/** The problems that another try may get past at once. */
const PASSING: ReadonlySet<Problem> = new Set<Problem>(['signedOut', 'notSaved', 'unreachable'])

/**
 * A problem's sentence.
 * @param problem - the problem.
 * @param adding - whether it kept an asset from the project, whose daily limit is another one than the search's.
 * @param t - copy.
 * @returns the sentence.
 */
export function problemText(problem: Problem, adding: boolean, t: Translate): string {
  return t(adding && problem === 'limit' ? 'library.problem.addLimit' : TEXTS[problem])
}

/** Props of {@link LibraryProblem}. */
export interface LibraryProblemProps {
  readonly problem: Problem
  readonly onRetry: () => void
  readonly t: Translate
}

/**
 * Render a problem in the middle of the space that what it kept away would take.
 * @param props - the problem, what trying again does, and copy.
 * @returns the notice.
 */
export function LibraryProblem({ problem, onRetry, t }: LibraryProblemProps): ReactNode {
  return (
    <div className={css.notice} role="alert">
      <p className={css.text}>{problemText(problem, false, t)}</p>
      {PASSING.has(problem) && <Button size="sm" variant="outline" onClick={onRetry}>{t('action.retry')}</Button>}
    </div>
  )
}
