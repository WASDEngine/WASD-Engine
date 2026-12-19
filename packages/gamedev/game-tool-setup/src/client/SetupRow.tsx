/**
 * The set-up at the sidebar's foot: a row, while tools install, with the percentage over a bar; for a moment, that they
 * are ready; and after a failure, which tool could not be installed, with Try again. A click opens the list of the
 * tools ({@link SetupList}), which stays until the user closes it. In the rail the row is its icon alone, in a ring that
 * fills, and its words are the tooltip.
 */
import { useCallback, useId, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  IconCheckOutlineRegular, IconDownloadOutlineRegular, IconWarningTriangleOutlineRegular, Tooltip, useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SidebarFooterActionOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import type { SetupSnapshot } from './progress.ts'
import { SetupList } from './SetupList.tsx'
import { SetupBar, SetupRetry, SetupRing, type SetupFace } from './SetupParts.tsx'
import { setupText, summaryText } from './texts.ts'
import css from './SetupRow.module.css'

/** Props of {@link SetupRow}: the sidebar foot's column state, the followed set-up, and copy. */
export type SetupRowProps = SidebarFooterActionOwnerProps & PropsLocale<typeof NS> & SetupFace

/** Edge of the row's visual in pixels: the account row's avatar's, whose axis it shares. */
const VISUAL_SIZE = 24

/** Edge of the icon in pixels, in its disc and inside the rail's ring. */
const ICON_SIZE = 14
const RING_ICON_SIZE = 12

function SetupVisual({ setup: { phase, percent }, wide }: { readonly setup: SetupSnapshot; readonly wide: boolean }) {
  if (phase === 'running' && !wide) {
    return (
      <span className={css.gauge}>
        <SetupRing size={VISUAL_SIZE} percent={percent} />
        <IconDownloadOutlineRegular size={RING_ICON_SIZE} />
      </span>
    )
  }
  if (phase === 'failed') return <span className={css.disc} data-failed=""><IconWarningTriangleOutlineRegular size={ICON_SIZE} /></span>
  const Icon = phase === 'running' ? IconDownloadOutlineRegular : IconCheckOutlineRegular
  return <span className={css.disc}><Icon size={ICON_SIZE} /></span>
}

/**
 * Draw the row and, while the user keeps it open, its list.
 * @param props - the column state, the set-up, the retry, and copy.
 * @returns the row, or null while the set-up has nothing to tell and the list is closed.
 */
export function SetupRow({ wide, useSetup, retry, t }: SetupRowProps) {
  const setup = useSetup(value => value)
  const [open, setOpen] = useState(false)
  const id = useId().replace(/[^\w-]/g, '')
  const rowRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useDismissOnOutsidePointer(rowRef, open, setOpen, listRef)
  // The button that asked goes away once the tools install again, so the focus moves to what stays.
  const retryFromRow = useCallback((): void => {
    openerRef.current?.focus()
    retry()
  }, [retry])
  const retryFromList = useCallback((): void => {
    listRef.current?.focus()
    retry()
  }, [retry])
  const { phase, percent } = setup
  if (phase === 'idle' && !open) return null

  const toggle = (): void => { setOpen(!open) }
  const closeOnEscape = (event: KeyboardEvent): void => {
    if (!open || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
    openerRef.current?.focus()
  }
  const closeOnLeave = ({ relatedTarget }: FocusEvent): void => {
    if (!(relatedTarget instanceof Node)) return
    if (!rowRef.current?.contains(relatedTarget) && !listRef.current?.contains(relatedTarget)) setOpen(false)
  }

  const anchor = { '--dsh-tool-setup-anchor': `--dsh-tool-setup-${id}` } as CSSProperties
  const summary = summaryText(setup, t)
  return (
    <div ref={rowRef} className={css.row} style={anchor} data-collapsed={!wide} data-open={open ? '' : undefined}
      onKeyDown={closeOnEscape} onBlur={closeOnLeave}>
      <SetupVisual setup={setup} wide={wide} />
      <div className={css.text}>
        <Tooltip label={summary} delayMs={500} disabled={wide || open}>
          <button ref={openerRef} type="button" className={css.opener} aria-label={summary} aria-haspopup="dialog"
            aria-expanded={open} aria-controls={open ? `${id}-list` : undefined} onClick={toggle}>
            {wide && <span>{setupText(setup, t)}</span>}
            {wide && percent !== undefined && <span className={css.percent}>{t('setup.percent', { percent })}</span>}
          </button>
        </Tooltip>
        {wide && phase === 'running' && <SetupBar percent={percent} />}
        {wide && phase === 'failed' && <span className={css.action}><SetupRetry retry={retryFromRow} t={t} /></span>}
      </div>
      {open && createPortal(
        <SetupList listRef={listRef} id={`${id}-list`} anchor={anchor} setup={setup} retry={retryFromList} t={t} />,
        document.body,
      )}
    </div>
  )
}
