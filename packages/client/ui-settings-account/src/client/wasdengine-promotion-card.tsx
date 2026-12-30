/**
 * WASD Engine's promotion card at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork changes): while the
 * signed-in account holds a usage reset that was sent for a reason, such as a holiday, a card above the foot's other
 * rows shows the reason: a color drawing, the headline, until which day the reset works, if it expires, the sentences
 * under them, and the button that asks whether to use a reset. The words are the account service's own, as plain text
 * and the same in every language. The newest reason shows first; closing its card shows the next one, and a closed card
 * stays closed for the account on this computer, in every window, while the AI usage row goes on offering the reset. The
 * card waits while one shows that asks the account a question, and the AI usage row has the reset meanwhile. In a short
 * window the card leaves out the sentences, and the button's tooltip says them. In the collapsed
 * rail the card is its drawing alone, as that button, with the headline, the last day, and the sentences in its tooltip.
 */
import { useId } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, IconCloseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountPromotion, AccountPromotionIcon, AccountPromotionId, AccountUsageResets } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import christmas from './assets/wasdengine-promotion-christmas.svg'
import gift from './assets/wasdengine-promotion-gift.svg'
import heart from './assets/wasdengine-promotion-heart.svg'
import party from './assets/wasdengine-promotion-party.svg'
import { accountId, expiryDay, signedInAllowance, usageResetNote } from './wasdengine-allowance.tsx'
import type { QuestionStep } from './wasdengine-question-card.tsx'
import css from './wasdengine-promotion-card.module.css'

/** The browser storage key of the closed cards. */
export const CLOSED_PROMOTIONS_STORAGE_KEY = 'wasd.promotions.closed'

/** How many closed cards are remembered; an account holds resets of only a few promotions at a time. */
export const CLOSED_PROMOTIONS_LIMIT = 50

/**
 * A card that an account can close for good: a promotion's, the one that offers Pro once the free AI usage runs low, or
 * the one that sells more AI usage once a plan's runs low, closed until the usage refreshes, at the time in its id.
 */
export type ClosedCardId = AccountPromotionId | 'low-credits' | `low-usage:${string}`

/** The account stream, the card before it, and the closed cards that the card reads, and what its two buttons do. */
export interface WasdenginePromotionCardInjected {
  readonly hooks: {
    readonly account: HostObservable<AccountSnapshot>
    readonly questionCard: HostObservable<QuestionStep | null>
    readonly closedPromotions: HostObservable<readonly ClosedCardId[]>
  }
  /** Open the dialog that asks whether to use one of the account's usage resets. */
  readonly askUsageReset: () => void
  /**
   * Keep the card of a promotion closed.
   * @param id - the promotion's id.
   */
  readonly closePromotion: (id: AccountPromotionId) => void
}

/** Props of {@link WasdenginePromotionCard}: the sidebar foot's column state, the injected face, and the account copy. */
export type WasdenginePromotionCardProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdenginePromotionCardInjected>

/** A closed card: the account that closed it, empty when its profile was not read, and the promotion or the other card. */
type ClosedCard = readonly [account: string, promotion: string]

/** The cards that the accounts of this computer closed. */
export interface ClosedPromotions {
  /**
   * The promotions whose card the account closed, and the other cards it closed, last closed at the end; those of every
   * account while its profile is not read.
   */
  readonly ids: HostObservable<readonly ClosedCardId[]>
  /**
   * Keep the card of a promotion, or another card, closed for the account.
   * @param id - the promotion's id, or the card's.
   */
  readonly close: (id: ClosedCardId) => void
  /**
   * Follow the account, and the cards that other windows close.
   * @returns the disposer.
   */
  readonly follow: () => () => void
}

/** The closed cards in this browser's localStorage, or undefined when it cannot be read or holds something else. */
function storedCards(): readonly ClosedCard[] | undefined {
  let stored: unknown
  try { stored = JSON.parse(localStorage.getItem(CLOSED_PROMOTIONS_STORAGE_KEY) ?? '[]') }
  catch (_unreadable) { return undefined }
  const isCard = (card: unknown): card is ClosedCard =>
    Array.isArray(card) && card.length === 2 && card.every(part => typeof part === 'string')
  return Array.isArray(stored) && stored.every(isCard) ? stored : undefined
}

/**
 * Remember which cards were closed, by account, in this browser's localStorage. A stored value of another kind starts the
 * list over.
 * @param account - the account settings plugin's account stream.
 * @returns the closed cards.
 */
export function createClosedPromotions(account: HostObservable<AccountSnapshot>): ClosedPromotions {
  const ids = createSnapshotStore<readonly ClosedCardId[]>([])
  let cards = storedCards() ?? []
  const publish = (): void => {
    const reader = accountId(account.getSnapshot())
    const closed = cards.filter(([owner]) => owner === '' || reader === undefined || owner === reader)
      .map(([, promotion]) => promotion as ClosedCardId)
    if (closed.join() !== ids.getSnapshot().join()) ids.set(closed)
  }
  publish()
  return {
    ids,
    close: (id) => {
      const owner = accountId(account.getSnapshot()) ?? ''
      // Another window may have closed a card since this one read the storage.
      const kept = (storedCards() ?? cards).filter(card => card[0] !== owner || card[1] !== id)
      cards = [...kept, [owner, id] as const].slice(-CLOSED_PROMOTIONS_LIMIT)
      try { localStorage.setItem(CLOSED_PROMOTIONS_STORAGE_KEY, JSON.stringify(cards)) }
      catch (_blocked) {
        // The card stays closed in this window alone.
      }
      publish()
    },
    follow: () => {
      const stored = ({ key }: StorageEvent): void => {
        if (key !== null && key !== CLOSED_PROMOTIONS_STORAGE_KEY) return
        cards = storedCards() ?? cards
        publish()
      }
      window.addEventListener('storage', stored)
      const unfollow = account.subscribe(publish)
      return () => {
        window.removeEventListener('storage', stored)
        unfollow()
      }
    },
  }
}

/**
 * The promotion whose card shows: the newest that the account's resets were sent for, without those the user closed.
 * @param resets - the usage resets the account holds, if any.
 * @param closed - the ids of the closed cards.
 * @returns the promotion, or undefined.
 */
export function shownPromotion(
  resets: AccountUsageResets | undefined, closed: readonly ClosedCardId[],
): AccountPromotion | undefined {
  return resets?.promotions?.find(promotion => !closed.includes(promotion.id))
}

/** The drawings, by icon. */
const DRAWINGS: Readonly<Record<AccountPromotionIcon, string>> = { christmas, gift, heart, party }

/** The windows whose height the cards leave to the chats above the foot, without their sentences. */
export const SHORT_WINDOW = '(max-height: 800px)'

/** The widest the cards' tooltips get, in pixels, since the sentences can be 200 characters long. */
export const TOOLTIP_WIDTH = 280

/** @param text - words of a reason. @returns them for a tooltip's plain text, in their own direction, as `dir` writes them in the card. */
const isolated = (text: string): string => `\u2068${text}\u2069`

/**
 * Render the card of the promotion that shows, in the wide sidebar and in the rail. While all of the usage is left, its
 * button does nothing but say so, as the AI usage row's does.
 * @param props - composed slot props.
 * @returns the card, the rail's button, or null.
 */
export function WasdenginePromotionCard({
  wide, useMediaQuery, useAccount, useQuestionCard, useClosedPromotions, askUsageReset, closePromotion: close, t,
}: WasdenginePromotionCardProps) {
  const titleId = useId()
  const noteId = useId()
  const short = useMediaQuery(SHORT_WINDOW)
  const allowance = useAccount(signedInAllowance)
  const asked = useQuestionCard(card => card !== null)
  const closed = useClosedPromotions(ids => ids)
  const resets = allowance?.usageResets
  const promotion = shownPromotion(resets, closed)
  if (asked || allowance === undefined || resets === undefined || promotion === undefined) return null
  const { id, icon, title, message, expiresOn } = promotion
  const { usable } = resets
  const expires = expiresOn === undefined ? undefined : t('usageResetExpires', { date: expiryDay(expiresOn) })
  const note = usageResetNote(allowance, usable, t)
  const action = t('usageResetUse')
  // A native disabled button gets no hover or focus events, which the tooltip needs.
  const use = { 'aria-disabled': usable ? undefined : true, onClick: usable ? askUsageReset : undefined }
  if (!wide) {
    const withDay = (headline: string): string => expires === undefined ? headline : t('usageResetJoined', { first: headline, second: expires })
    const reason = message === undefined ? withDay(isolated(title)) : `${withDay(isolated(title))}\n${isolated(message)}`
    const spoken = message === undefined ? withDay(title) : t('usageResetJoined', { first: withDay(title), second: message })
    return (
      <div data-wasdengine-promotion={icon}>
        <Tooltip label={usable ? reason : note} delayMs={500} maxWidth={TOOLTIP_WIDTH} openOnClick={!usable}>
          <button type="button" className={css.railUse} aria-label={action} aria-describedby={noteId} {...use}>
            <img className={css.railDrawing} src={DRAWINGS[icon]} alt="" draggable={false} />
          </button>
        </Tooltip>
        <span id={noteId} className={css.visuallyHidden}>{t('usageResetJoined', { first: spoken, second: note })}</span>
      </div>
    )
  }
  return (
    <div className={css.card} role="group" aria-labelledby={titleId} data-wasdengine-promotion={icon} data-short={short}>
      <div className={css.header}>
        <img className={css.drawing} src={DRAWINGS[icon]} alt="" draggable={false} />
        <div className={css.heading}>
          <span id={titleId} className={css.title} dir="auto">{title}</span>
          {expires !== undefined && <span className={css.expires}>{expires}</span>}
        </div>
        <button type="button" className={css.close} aria-label={t('close')} onClick={() => { close(id) }}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      {message !== undefined && <p className={short ? css.visuallyHidden : css.text} dir="auto">{message}</p>}
      <Tooltip label={short && message !== undefined ? `${isolated(message)}\n${note}` : note} delayMs={500}
        maxWidth={TOOLTIP_WIDTH} openOnClick={!usable}>
        <Button variant="primary" size="sm" className={css.use} aria-describedby={noteId} {...use}>{action}</Button>
      </Tooltip>
      <span id={noteId} className={css.visuallyHidden}>{note}</span>
    </div>
  )
}
