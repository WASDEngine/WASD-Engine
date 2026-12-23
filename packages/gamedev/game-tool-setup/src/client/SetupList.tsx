/**
 * The list that the sidebar's row opens: every tool of the set-up, what it is for, and how far it is, with why one
 * could not be installed and a way to try it again, over how long the downloads still take.
 */
import { useEffect, type CSSProperties, type RefObject } from 'react'
import {
  focusWithoutRing, IconCheckOutlineRegular, IconWarningTriangleOutlineRegular, MenuSurface,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ToolSetupItem } from '../types.ts'
import { itemPercent, type SetupSnapshot } from './progress.ts'
import { SetupRetry, SetupRing } from './SetupParts.tsx'
import { itemText, leftText, setupText, type Translate } from './texts.ts'
import css from './SetupList.module.css'

/** Edge of a tool's mark in pixels. */
const MARK_SIZE = 16

function ItemMark({ item }: { readonly item: ToolSetupItem }) {
  switch (item.state) {
    case 'waiting': return <span className={css.waiting} />
    case 'downloading': return <SetupRing size={MARK_SIZE} percent={itemPercent(item)} />
    case 'installing': return <SetupRing size={MARK_SIZE} percent={undefined} />
    case 'ready': return <IconCheckOutlineRegular size={MARK_SIZE} />
    case 'failed': return <IconWarningTriangleOutlineRegular className={css.failed} size={MARK_SIZE} />
    /* v8 ignore next -- closed ToolSetupState union exhaustiveness guard */
    default: return assertNever(item.state, 'ToolSetupItem.state')
  }
}

/** What the tool is for, or why it could not be installed; the Host's own words, which may be cut, are the hover text. */
function ItemDetail({ item, t }: { readonly item: ToolSetupItem; readonly t: Translate }) {
  const { id, state, message, wrongFile } = item
  if (state !== 'failed') return <span className={css.purpose}>{t(`${id}.purpose`)}</span>
  if (wrongFile === true) return <span className={css.advice} title={message}>{t('failed.wrongFile')}</span>
  return <span className={css.reason} title={message}>{message}</span>
}

/** Props of {@link SetupList}. */
export interface SetupListProps {
  /** The list's element, which the row reads to tell whether a click or the focus left it. */
  readonly listRef: RefObject<HTMLDivElement | null>
  /** Its id. */
  readonly id: string
  /** The style that names the row's anchor, above which it stands. */
  readonly anchor: CSSProperties
  /** The set-up. */
  readonly setup: SetupSnapshot
  /** Try every tool again that could not be installed. */
  readonly retry: () => void
  readonly t: Translate
}

/**
 * Draw the list, which takes the focus when it opens.
 * @param props - the list's element and place, the set-up, the retry, and copy.
 * @returns the list as a dialog that leaves the rest of the window usable.
 */
export function SetupList({ listRef, id, anchor, setup, retry, t }: SetupListProps) {
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- The list's ref is attached before effects run.
    focusWithoutRing(listRef.current!)
  }, [listRef])
  const { phase, items, percent, secondsLeft } = setup
  const title = setupText(setup, t)
  return (
    <MenuSurface ref={listRef} id={id} role="dialog" aria-label={title} tabIndex={-1} className={css.list} style={anchor}>
      <div className={css.title}>
        <span>{title}</span>
        {percent !== undefined && <span className={css.amount}>{t('setup.percent', { percent })}</span>}
      </div>
      {phase === 'running' && <p className={css.hint}>{t('list.hint')}</p>}
      <ul className={css.items}>
        {items.map((item) => {
          const { id: tool, state } = item
          return (
            <li key={tool} className={css.item} data-tool={tool}>
              <span className={css.mark} aria-hidden="true"><ItemMark item={item} /></span>
              <span className={css.words}>
                <span className={css.name}>{t(`${tool}.name`)}</span>
                <ItemDetail item={item} t={t} />
              </span>
              {state === 'failed' ? <SetupRetry retry={retry} t={t} /> : <span className={css.amount}>{itemText(state, item, t)}</span>}
            </li>
          )
        })}
      </ul>
      {phase === 'running' && <p className={css.left}>{leftText(secondsLeft, t)}</p>}
    </MenuSurface>
  )
}
