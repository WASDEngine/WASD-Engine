/** Reporting a problem with an asset: a quiet button that opens a short form, and thanks once the report is sent. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryChoice } from '@deepseek-ai/dsh-asset-library/types'
import { reasonText, type Translate } from './names.ts'
import type { LibraryReporting } from './source.ts'
import css from './LibraryReport.module.css'

/** Most characters of a report's note, which the site takes. */
const MAX_NOTE = 500

/** Props of {@link LibraryReport}. */
export interface LibraryReportProps {
  /** The reasons that the site knows. */
  readonly reasons: readonly LibraryChoice[]
  /** Where the asset's report stands; undefined while none was sent. */
  readonly reporting: LibraryReporting | undefined
  /**
   * Send the report.
   * @param reason - the chosen reason's id.
   * @param note - more about it; may be empty.
   */
  readonly onReport: (reason: string, note: string) => void
  readonly t: Translate
}

/**
 * Render the button, the form, or the thanks.
 * @param props - the reasons, the report's state, what sending does, and copy.
 * @returns what stands at the end of an asset's facts.
 */
export function LibraryReport({ reasons, reporting, onReport, t }: LibraryReportProps): ReactNode {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<string>()
  const [note, setNote] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  // The form takes the button's place and gives it back, and the focus goes along each time. The form is longer than the
  // button, so its end with the button that sends it comes into view too.
  const shown = useRef(open)
  useEffect(() => {
    if (shown.current === open) return
    shown.current = open
    if (open) {
      form.current?.querySelector('input')?.focus()
      form.current?.scrollIntoView({ block: 'nearest' })
    } else {
      opener.current?.focus()
    }
  }, [open])
  // What kept the report from being sent stands above the buttons, and pushes them down.
  useEffect(() => {
    if (reporting === 'failed' || reporting === 'limit') form.current?.scrollIntoView({ block: 'nearest' })
  }, [reporting])
  const show = useCallback((): void => { setOpen(true) }, [])
  const cancel = useCallback((): void => { setOpen(false) }, [])
  if (reporting === 'sent') return <p className={css.sent} role="status">{t('library.report.sent')}</p>
  if (!open) return <Button ref={opener} size="sm" className={css.open} onClick={show}>{t('library.report')}</Button>
  const sending = reporting === 'sending'
  const send = (event: SubmitEvent): void => {
    event.preventDefault()
    if (reason !== undefined && !sending) onReport(reason, note.trim())
  }
  return (
    <form ref={form} className={css.form} onSubmit={send}>
      <fieldset className={css.reasons} disabled={sending}>
        <legend className={css.legend}>{t('library.report.reason')}</legend>
        {reasons.map(choice => (
          <label key={choice.id} className={css.reason}>
            <input type="radio" name={id} value={choice.id} checked={reason === choice.id} onChange={() => { setReason(choice.id) }} />
            <span>{reasonText(choice, t)}</span>
          </label>
        ))}
      </fieldset>
      <label className={css.noteField}>
        <span className={css.legend}>{t('library.report.note')}</span>
        <textarea
          className={css.note}
          rows={3}
          maxLength={MAX_NOTE}
          value={note}
          disabled={sending}
          onChange={(event) => { setNote(event.target.value) }}
        />
      </label>
      {reporting === 'failed' && <p className={css.failed} role="alert">{t('library.report.failed')}</p>}
      {reporting === 'limit' && <p className={css.failed} role="alert">{t('library.report.limit')}</p>}
      <div className={css.actions}>
        <Button type="submit" size="sm" variant="outline" disabled={reason === undefined || sending} aria-busy={sending}>
          {t(sending ? 'library.report.sending' : 'library.report.send')}
        </Button>
        <Button size="sm" disabled={sending} onClick={cancel}>{t('library.report.cancel')}</Button>
      </div>
    </form>
  )
}
