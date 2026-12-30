/**
 * WASD Engine's card at the sidebar foot that sells more AI usage, once (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes). An account on a paid plan sees it while its AI usage is used up, unless auto recharge buys more with its next
 * message, and already while it runs low, as the account service tells, so that it can decide before its work stops. The
 * purchase is the out-of-usage tile's: what it makes, that it charges the saved card once, and the box that also turns
 * auto recharge on, whose terms show once it is ticked. The card says too why auto recharge, which was on, buys nothing
 * now. While the usage only runs low, its cross closes the card for the rest of the month, on this computer and in every
 * window. It keeps away while the account holds a usage reset, which gives usage back for nothing, beside a question that
 * the account is asked, and in the collapsed rail, which has no room for the price. An account that runs low after it
 * cancelled its plan has the card that takes the plan up again instead.
 */
import { useCallback, useId, useState, type ReactNode } from 'react'
import { IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountAllowance, AccountCreditsOffer } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { signedInAllowance } from './wasdengine-allowance.tsx'
import {
  BuyMoreBox, BuyMoreButton, BuyMoreNote, buyMoreText, limitReachedText, type BuyMoreInjected, type BuyMoreRequest,
} from './wasdengine-buy-more.tsx'
import type { ClosedCardId } from './wasdengine-promotion-card.tsx'
import type { QuestionStep } from './wasdengine-question-card.tsx'
import { rechargeStateOf } from './wasdengine-usage-tile.tsx'
import css from './wasdengine-buy-more.module.css'
import cardCss from './wasdengine-promotion-card.module.css'

/** The purchase, and why the card offers it now. */
export interface ShownPurchase {
  readonly offer: AccountCreditsOffer
  /** The card's id among the cards that an account closed, while the usage only runs low; absent once it is used up. */
  readonly closeId?: ClosedCardId
}

/**
 * @param allowance - what the account service reported, if anything.
 * @param closed - the ids of the cards that the account closed.
 * @returns the purchase that the card offers, or undefined while it does not show.
 */
export function shownPurchase(allowance: AccountAllowance | undefined, closed: readonly ClosedCardId[]): ShownPurchase | undefined {
  const offer = allowance?.buyCredits
  if (allowance === undefined || offer === undefined || allowance.usageResets?.usable === true) return undefined
  if (allowance.usedUp === true) return rechargeStateOf(allowance.autoRecharge) === 'on' ? undefined : { offer }
  const closeId: ClosedCardId = `low-usage:${allowance.refreshesAt ?? ''}`
  return offer.low === true && allowance.cancelledPlan === undefined && !closed.includes(closeId) ? { offer, closeId } : undefined
}

/** The account stream, the question's card, and the closed cards that the card reads, the purchase, and what the cross does. */
export interface WasdengineBuyMoreCardInjected extends BuyMoreInjected {
  readonly hooks: BuyMoreInjected['hooks'] & {
    readonly account: HostObservable<AccountSnapshot>
    readonly questionCard: HostObservable<QuestionStep | null>
    readonly closedPromotions: HostObservable<readonly ClosedCardId[]>
  }
  /**
   * Keep a card closed.
   * @param id - the card's id.
   */
  readonly closePromotion: (id: ClosedCardId) => void
}

/** Props of {@link WasdengineBuyMoreCard}: the sidebar foot's column state, the injected face, and the account copy. */
export type WasdengineBuyMoreCardProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineBuyMoreCardInjected>

/**
 * Render the card in the wide sidebar while an account on a paid plan runs out of AI usage.
 * @param props - composed slot props.
 * @returns the card, or null.
 */
export function WasdengineBuyMoreCard({
  wide, useAccount, useQuestionCard, useClosedPromotions, useBuyMore, buyMore, closePromotion, t,
}: WasdengineBuyMoreCardProps): ReactNode {
  const allowance = useAccount(signedInAllowance)
  const asked = useQuestionCard(card => card !== null && card.step !== 'next')
  const closed = useClosedPromotions(ids => ids)
  const request = useBuyMore(state => state.request)
  const shown = shownPurchase(allowance, closed)
  if (!wide || asked || shown === undefined) return null
  return <PurchaseCard shown={shown} recharge={allowance?.autoRecharge} request={request} buyMore={buyMore} close={closePromotion} t={t} />
}

/**
 * The card's content, whose box starts unticked each time the card shows.
 * @param props - the purchase, the account's auto recharge, the last press, and what the buttons do.
 * @returns the card.
 */
function PurchaseCard({ shown: { offer, closeId }, recharge, request, buyMore, close, t }: {
  readonly shown: ShownPurchase
  readonly recharge: AccountAllowance['autoRecharge']
  readonly request: BuyMoreRequest
  readonly buyMore: BuyMoreInjected['buyMore']
  readonly close: WasdengineBuyMoreCardInjected['closePromotion']
  readonly t: PropsLocale<'settings.account'>['t']
}): ReactNode {
  const titleId = useId()
  const textId = useId()
  const termsId = useId()
  const [ticked, setTicked] = useState(false)
  const closeCard = useCallback((): void => { if (closeId !== undefined) close(closeId) }, [close, closeId])
  const terms = offer.eachTime
  const eachTime = ticked && terms !== undefined
  const limitReached = limitReachedText(recharge, t)
  return (
    <div className={css.card} role="group" aria-labelledby={titleId} data-wasdengine-buy-more={closeId === undefined ? 'out' : 'low'}>
      <div className={css.header}>
        <span id={titleId} className={css.title}>{t(closeId === undefined ? 'buyMoreOutTitle' : 'buyMoreLowTitle')}</span>
        {closeId !== undefined && <button type="button" className={cardCss.close} aria-label={t('close')} onClick={closeCard}>
          <IconCloseOutlineRegular size={14} />
        </button>}
      </div>
      {limitReached !== undefined && <p className={css.text}>{limitReached}</p>}
      <p id={textId} className={css.text}>{buyMoreText(offer, recharge, t)}</p>
      {terms !== undefined && <BuyMoreBox terms={terms} checked={ticked} onChange={setTicked} disabled={request.step === 'running'}
        folded className={css.text} termsId={termsId} t={t} />}
      <BuyMoreNote recharge={recharge} request={request} className={css.text} warningClassName={css.warning} t={t} />
      <BuyMoreButton offer={offer} eachTime={eachTime} request={request} main className={css.use}
        describedBy={eachTime ? `${textId} ${termsId}` : textId} buyMore={buyMore} t={t} />
    </div>
  )
}
