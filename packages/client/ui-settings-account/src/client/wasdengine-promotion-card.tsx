/**
 * WASD Engine's promotion card at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork changes): while the
 * signed-in account holds a usage reset that was sent for a reason, such as a holiday, a card above the foot's other
 * rows shows the reason: a color drawing, the headline, until which day the reset works, if it expires, the sentences
 * under them, and the button that asks whether to use a reset. The words are the account service's own, as plain text
 * and the same in every language. The newest reason shows first; closing its card shows the next one, and a closed card
 * stays closed on this computer, while the AI usage row goes on offering the reset. In the collapsed rail the card is
 * its drawing alone, as that button, with the headline and the last day in its tooltip.
 */
import { useId } from 'react'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, IconCloseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountPromotion, AccountPromotionIcon, AccountUsageResets } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import christmas from './assets/wasdengine-promotion-christmas.svg'
import gift from './assets/wasdengine-promotion-gift.svg'
import heart from './assets/wasdengine-promotion-heart.svg'
import party from './assets/wasdengine-promotion-party.svg'
import { expiryDay, signedInAllowance, usageResetNote } from './wasdengine-allowance.tsx'
import css from './wasdengine-promotion-card.module.css'

/** The browser storage key of the promotions whose card the user closed. */
export const CLOSED_PROMOTIONS_STORAGE_KEY = 'wasd.promotions.closed'

/** How many closed promotions are remembered; an account holds resets of only a few at a time. */
export const CLOSED_PROMOTIONS_LIMIT = 50

/** The account stream and the closed promotions that the card reads, and what its two buttons do. */
export interface WasdenginePromotionCardInjected {
  readonly hooks: {
    readonly account: HostObservable<AccountSnapshot>
    readonly closedPromotions: HostObservable<readonly string[]>
  }
  /** Open the dialog that asks whether to use one of the account's usage resets. */
  readonly askUsageReset: () => void
  /**
   * Keep the card of a promotion closed.
   * @param id - the promotion's id.
   */
  readonly closePromotion: (id: string) => void
}

/** Props of {@link WasdenginePromotionCard}: the sidebar foot's column state, the injected face, and the account copy. */
export type WasdenginePromotionCardProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdenginePromotionCardInjected>

/**
 * The ids of the promotions whose card the user closed, kept in this browser's localStorage. A stored value that is not
 * a list of ids starts the list over.
 * @returns the store, last closed at the end.
 */
export function createClosedPromotions(): SnapshotStore<readonly string[]> {
  const store = createSnapshotStore<readonly string[]>([], { persist: { name: CLOSED_PROMOTIONS_STORAGE_KEY } })
  const stored: unknown = store.getSnapshot()
  if (!Array.isArray(stored) || !stored.every(id => typeof id === 'string')) store.set([])
  return store
}

/**
 * Remember that the user closed the card of a promotion.
 * @param store - the closed promotions.
 * @param id - the promotion's id.
 */
export function closePromotion(store: SnapshotStore<readonly string[]>, id: string): void {
  store.set([...store.getSnapshot().filter(closed => closed !== id), id].slice(-CLOSED_PROMOTIONS_LIMIT))
}

/**
 * The promotion whose card shows: the newest that the account's resets were sent for, without those the user closed.
 * @param resets - the usage resets the account holds, if any.
 * @param closed - the ids of the closed promotions.
 * @returns the promotion, or undefined.
 */
export function shownPromotion(resets: AccountUsageResets | undefined, closed: readonly string[]): AccountPromotion | undefined {
  return resets?.promotions?.find(promotion => !closed.includes(promotion.id))
}

/** The drawings, by icon. */
const DRAWINGS: Readonly<Record<AccountPromotionIcon, string>> = { christmas, gift, heart, party }

/**
 * Render the card of the promotion that shows, in the wide sidebar and in the rail. While all of the usage is left, its
 * button does nothing but say so, as the AI usage row's does.
 * @param props - composed slot props.
 * @returns the card, the rail's button, or null.
 */
export function WasdenginePromotionCard({
  wide, useAccount, useClosedPromotions, askUsageReset, closePromotion: close, t,
}: WasdenginePromotionCardProps) {
  const titleId = useId()
  const noteId = useId()
  const allowance = useAccount(signedInAllowance)
  const closed = useClosedPromotions(ids => ids)
  const resets = allowance?.usageResets
  const promotion = shownPromotion(resets, closed)
  if (allowance === undefined || resets === undefined || promotion === undefined) return null
  const { id, icon, title, message, expiresOn } = promotion
  const { usable } = resets
  const expires = expiresOn === undefined ? undefined : t('usageResetExpires', { date: expiryDay(expiresOn) })
  const note = usageResetNote(allowance, usable, t)
  const action = t('usageResetUse')
  // A native disabled button gets no hover or focus events, which the tooltip needs.
  const use = { 'aria-disabled': usable ? undefined : true, onClick: usable ? askUsageReset : undefined }
  if (!wide) {
    const summary = expires === undefined ? title : t('usageResetJoined', { first: title, second: expires })
    return (
      <div className={css.rail} data-wasdengine-promotion={icon}>
        <Tooltip label={usable ? summary : note} delayMs={500} openOnClick={!usable}>
          <button type="button" className={css.railUse} aria-label={action} aria-describedby={noteId} {...use}>
            <img className={css.railDrawing} src={DRAWINGS[icon]} alt="" draggable={false} />
          </button>
        </Tooltip>
        <span id={noteId} className={css.visuallyHidden}>{t('usageResetJoined', { first: summary, second: note })}</span>
      </div>
    )
  }
  return (
    <div className={css.card} role="group" aria-labelledby={titleId} data-wasdengine-promotion={icon}>
      <div className={css.header}>
        <img className={css.drawing} src={DRAWINGS[icon]} alt="" draggable={false} />
        <div className={css.heading}>
          <span id={titleId} className={css.title}>{title}</span>
          {expires !== undefined && <span className={css.expires}>{expires}</span>}
        </div>
        <button type="button" className={css.close} aria-label={t('close')} onClick={() => { close(id) }}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      {message !== undefined && <p className={css.text}>{message}</p>}
      <Tooltip label={note} delayMs={500} openOnClick={!usable}>
        <Button variant="primary" size="sm" className={css.use} aria-describedby={noteId} {...use}>{action}</Button>
      </Tooltip>
      <span id={noteId} className={css.visuallyHidden}>{note}</span>
    </div>
  )
}
