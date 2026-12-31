/**
 * What WASD Engine draws in a notice card around the service's words (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes): the drawing beside the title, a payment card with a warning on the card about an open payment for the
 * account's plan and a bell on every other, and the text, whose paragraphs a blank line parts.
 */
import type { AccountNotice } from './notification-controller.ts'
import bell from './assets/wasdengine-notice-bell.svg'
import payment from './assets/wasdengine-notice-payment.svg'
import css from './wasdengine-notice-card.module.css'

/** What a notice is about, as far as its card's look depends on it. */
export type NoticeKind = 'payment' | 'news'

/** The drawings, by what the notice is about. */
const DRAWINGS: Readonly<Record<NoticeKind, string>> = { news: bell, payment }

/**
 * Tell the card about an open payment for the account's plan, whose button opens the plans page, from any other notice.
 * @param notice - the notice as the account service wrote it.
 * @returns what the notice is about.
 */
export function noticeKind(notice: AccountNotice): NoticeKind {
  return notice.actions.some(({ target }) => target.type === 'app_route' && target.name === 'plans') ? 'payment' : 'news'
}

/**
 * Render the drawing beside a notice's title.
 * @param props - what the notice is about.
 * @returns the drawing, which the title and the text say in words.
 */
export function WasdengineNoticeDrawing({ kind }: { readonly kind: NoticeKind }) {
  return <img className={css.icon} src={DRAWINGS[kind]} alt="" draggable={false} />
}

/**
 * Render a notice's text.
 * @param props - the text, plain, as the account service wrote it.
 * @returns its paragraphs, or null for a notice that is only its title.
 */
export function WasdengineNoticeText({ text }: { readonly text: string }) {
  const paragraphs = text.split(/\n{2,}/).filter(paragraph => paragraph.trim() !== '')
  if (paragraphs.length === 0) return null
  return <div className={css.text}>{paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
}
