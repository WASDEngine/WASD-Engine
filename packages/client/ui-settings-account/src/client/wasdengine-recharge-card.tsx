/**
 * WASD Engine's auto recharge card at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork changes): while
 * a signed-in account's AI usage is used up and its auto recharge is off, a small card above the Pro offer and the AI
 * usage row says so and offers a switch that turns auto recharge on. What each recharge charges, and how little AI usage
 * is left when it does, show under the switch, so both are known before it is pressed; an account whose service does not
 * report the price sees no card. The switch works as Settings' does: with a card on file auto recharge turns on at once,
 * and without one the account service's page that saves a card opens in the browser, and the card links that page and
 * reads the account again each time the app regains focus. After the switch turned auto recharge on, the card stays until
 * the account has usage again and says that the next message buys the credits, so the user sees that it worked and can
 * still turn it off. A balance read that fails meanwhile hides the card only until the next one that works. It shows to
 * no account whose auto recharge was on already or charged as often as it may this month, not in the collapsed rail,
 * which has no room for the price, and not beside a question that the account is asked.
 */
import { useCallback, useEffect, useId, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountAutoRecharge, AccountAutoRechargeChange, AccountRechargeTerms } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { dollars, reportedTerms, useAutoRechargeChange } from './wasdengine-allowance.tsx'
import type { QuestionStep } from './wasdengine-question-card.tsx'
import { accountKnown, rechargeStateOf, usedUpAllowance } from './wasdengine-usage-tile.tsx'
import css from './wasdengine-recharge-card.module.css'

/** The account stream and the question's card that the card reads, and the account operations its switch uses. */
export interface WasdengineRechargeCardInjected {
  readonly hooks: {
    readonly account: HostObservable<AccountSnapshot>
    readonly questionCard: HostObservable<QuestionStep | null>
  }
  /** Read the account again. */
  readonly refreshAccount: () => Promise<void>
  /**
   * Turn auto recharge on or off, then read the balance again.
   * @param enabled - whether auto recharge should be on.
   * @param terms - when it charges the card and how much; absent, it keeps the saved ones.
   * @returns the outcome, or null when the account is absent or changed.
   */
  readonly setAutoRecharge: (enabled: boolean, terms?: AccountRechargeTerms) => Promise<AccountAutoRechargeChange | null>
}

/** Props of {@link WasdengineRechargeCard}: the sidebar foot's column state, the account face, and the account copy. */
export type WasdengineRechargeCardProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineRechargeCardInjected>

/**
 * @param snapshot - the account stream's snapshot.
 * @returns the auto recharge of a signed-in account whose AI usage is used up; undefined otherwise, and while the
 * account cannot turn it on.
 */
function usedUpRecharge(snapshot: AccountSnapshot): AccountAutoRecharge | undefined {
  return usedUpAllowance(snapshot)?.autoRecharge
}

/**
 * Render the card in the wide sidebar while the account's AI usage is used up and auto recharge is off, and after its
 * switch turned auto recharge on, until the account has usage again.
 * @param props - composed slot props.
 * @returns the card, or null.
 */
export function WasdengineRechargeCard({
  wide, useAccount, useQuestionCard, refreshAccount, setAutoRecharge, t,
}: WasdengineRechargeCardProps) {
  const recharge = useAccount(usedUpRecharge)
  const asked = useQuestionCard(card => card !== null && card.step !== 'next')
  const known = useAccount(accountKnown)
  const state = rechargeStateOf(recharge)
  const titleId = useId()
  const textId = useId()
  // Whether the switch was pressed since the usage ran out, which keeps the card once auto recharge is on.
  const [pressed, setPressed] = useState(false)
  const { requested, failed, cardUrl, change } = useAutoRechargeChange(known ? state === 'offer' : undefined, setAutoRecharge, refreshAccount)
  const usedUp = recharge !== undefined
  useEffect(() => { if (known && !usedUp) setPressed(false) }, [known, usedUp])
  const press = useCallback((next: boolean): void => {
    setPressed(true)
    change(next, next ? reportedTerms(recharge) : undefined)
  }, [change, recharge])
  const shown = state === 'offer' || (state === 'on' && pressed)
  if (!wide || asked || !shown || recharge?.price === undefined) return null
  const title = t('rechargeCardTitle')
  const price = dollars(recharge.price.cents)
  const below = recharge.choice?.belowCents ?? 0
  const offer = below === 0 ? t('rechargeCardOfferOut', { price }) : t('rechargeCardOffer', { price, below: dollars(below) })
  const text = state === 'on' ? t('rechargeCardOn', { price }) : offer
  // The card keeps to one note: the last request's, or else why an earlier charge turned auto recharge off.
  const failure = failed || cardUrl !== undefined ? undefined : recharge.failure
  return (
    <div className={css.card} role="group" aria-labelledby={titleId} data-wasdengine-recharge-card={state}>
      <div className={css.header}>
        <span id={titleId}>{title}</span>
        <Switch checked={requested ?? recharge.enabled} disabled={requested !== undefined} label={title} onChange={press}
          describedBy={textId} />
      </div>
      <p id={textId} className={css.text}>{text}</p>
      {failed && <p className={css.warning} role="alert">{t('autoRechargeError')}</p>}
      {!failed && cardUrl !== undefined && <p className={css.text} role="status">
        {t('autoRechargeCard')} <a href={cardUrl} target="_blank" rel="noreferrer">{t('autoRechargeCardOpen')}</a>
      </p>}
      {failure !== undefined && <p className={css.warning}>{t('autoRechargeFailed', { reason: failure })}</p>}
    </div>
  )
}
