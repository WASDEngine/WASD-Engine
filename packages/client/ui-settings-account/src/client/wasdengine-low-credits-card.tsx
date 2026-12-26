/**
 * WASD Engine's card at the sidebar foot that offers Pro once a Free account's AI usage runs low (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes): from a quarter of the free AI usage down to the last of it, a card among
 * the entries about the usage says how much is left, that Pro gives more every month, and the offer's terms, and its
 * button opens the offer's checkout, which the user would otherwise see only once the usage is used up and the chat has
 * stopped. It takes the small Pro offer's place while it shows. Closing it leaves that offer, and it stays closed for the
 * account on this computer, in every window. It waits while the card shows that asks what stopped the account at the
 * checkout, and an account that answered that card while its usage was low has been offered Pro there, so it sees no
 * second card. It keeps away while the account holds a usage reset, which gives usage back for nothing, while the service
 * wants the offer to keep quiet, and in the collapsed rail, where the small offer stays. In a short window its button's
 * tooltip has the sentences.
 */
import { useCallback, useId, type ReactNode } from 'react'
import { Button, IconCloseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountAllowance, AccountProOffer } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import gauge from './assets/wasdengine-low-credits.svg'
import { percentFormat, signedInAllowance } from './wasdengine-allowance.tsx'
import type { CheckoutCard } from './wasdengine-checkout-question.tsx'
import { proOfferLabel, proOfferTerms } from './wasdengine-pro-offer-copy.ts'
import { SHORT_WINDOW, TOOLTIP_WIDTH, type ClosedCardId } from './wasdengine-promotion-card.tsx'
import css from './wasdengine-promotion-card.module.css'

/** The card's id among the cards that an account closed. */
export const LOW_CREDITS_CARD = 'low-credits' satisfies ClosedCardId

/** The share of the free AI usage from which the card shows; above it, an account that was just looking is left alone. */
export const LOW_CREDITS_SHARE = 0.25

/**
 * The offer that the card makes an account whose free AI usage runs low.
 * @param allowance - what the account service reported, if anything.
 * @param closed - the ids of the cards that the account closed.
 * @returns the offer, or undefined while the card does not show.
 */
export function lowCreditsOffer(
  allowance: AccountAllowance | undefined, closed: readonly ClosedCardId[],
): AccountProOffer | undefined {
  if (allowance === undefined || closed.includes(LOW_CREDITS_CARD)) return undefined
  const { plan, proOffer, remainingShare, usageResets, usedUp } = allowance
  const low = plan === 'free' && usedUp !== true && remainingShare > 0 && remainingShare <= LOW_CREDITS_SHARE
  return low && proOffer?.quiet !== true && usageResets?.usable !== true ? proOffer : undefined
}

/** The account stream, the card before it, and the closed cards that the card reads, and what its cross does. */
export interface WasdengineLowCreditsCardInjected {
  readonly hooks: {
    readonly account: HostObservable<AccountSnapshot>
    readonly checkoutCard: HostObservable<CheckoutCard | null>
    readonly closedPromotions: HostObservable<readonly ClosedCardId[]>
  }
  /**
   * Keep a card closed.
   * @param id - the card's id.
   */
  readonly closePromotion: (id: ClosedCardId) => void
}

/** Props of {@link WasdengineLowCreditsCard}: the sidebar foot's column state, the injected face, and the account copy. */
export type WasdengineLowCreditsCardProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineLowCreditsCardInjected>

/**
 * Render the card in the wide sidebar while the free AI usage is low.
 * @param props - composed slot props.
 * @returns the card, or null.
 */
export function WasdengineLowCreditsCard({
  wide, useMediaQuery, useAccount, useCheckoutCard, useClosedPromotions, closePromotion: close, t,
}: WasdengineLowCreditsCardProps): ReactNode {
  const titleId = useId()
  const textId = useId()
  const short = useMediaQuery(SHORT_WINDOW)
  const allowance = useAccount(signedInAllowance)
  const asked = useCheckoutCard(card => card !== null)
  const closed = useClosedPromotions(ids => ids)
  const offer = lowCreditsOffer(allowance, closed)
  const url = offer?.url
  const openPage = useCallback((): void => { window.open(url, '_blank', 'noopener,noreferrer') }, [url])
  if (!wide || asked || allowance === undefined || offer === undefined) return null
  const { remainingPercent } = allowance
  // The service rounds the percent down, so 0 is less than 1%.
  const percent = percentFormat().format(Math.max(remainingPercent, 1) / 100)
  const title = t(remainingPercent === 0 ? 'lowCreditsTitleUnderOnePercent' : 'lowCreditsTitle', { percent })
  const text = t('lowCreditsText', { terms: proOfferTerms(offer, t) })
  return (
    <div className={css.card} role="group" aria-labelledby={titleId} data-wasdengine-low-credits="">
      <div className={css.header}>
        <img className={css.drawing} src={gauge} alt="" draggable={false} />
        <div className={css.heading}><span id={titleId} className={css.title}>{title}</span></div>
        <button type="button" className={css.close} aria-label={t('close')} onClick={() => { close(LOW_CREDITS_CARD) }}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <p id={textId} className={short ? css.visuallyHidden : css.text}>{text}</p>
      <Tooltip label={text} delayMs={500} maxWidth={TOOLTIP_WIDTH} disabled={!short}>
        <Button variant="primary" size="sm" className={css.use} aria-describedby={textId} onClick={openPage}>
          {proOfferLabel(offer, t)}
        </Button>
      </Tooltip>
    </div>
  )
}
