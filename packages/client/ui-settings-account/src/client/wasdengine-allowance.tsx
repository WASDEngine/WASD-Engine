/**
 * WASD Engine's AI usage row (fork-owned; `wasdengine/FORK.md` lists the fork changes). The WASD Engine account service
 * reports how much of the plan's monthly AI usage is left instead of a dollar balance, and Settings › Account shows it
 * the way the website's account page does: the balance row's amount is the whole percent left, and under the row a bar
 * shows the exact share left, with the day the usage refreshes, or on which a cancelled plan ends, and the credits
 * left, as a share of a month's usage. On Free, which includes no monthly AI usage, the service reports the credits
 * left as a share of the free credits, which each computer gives once, without a refresh day, and the row says they do
 * not refresh, or, to an account that has none because of it, that another account got this computer's. While the
 * account holds usage resets, a row under the bar says how many, what one does, and until which day the next one works,
 * if it expires, and its button asks whether to use one. While the account can use auto recharge, a row has the plans
 * page's auto recharge switch, with the price of each recharge and the sliders that choose it and how little AI usage is
 * left when the card is charged, and while it has a referral link, a row shares it. Those are the only dollar amounts
 * shown: what is left of the usage and the credits never is. On the Unlimited tier the amount reads Unlimited,
 * with no bar, and the row says the account has no monthly limit. `AccountSection` renders the parts, and the sidebar's
 * AI usage row and promotion card, the usage reset's dialog, and the out-of-usage tile share their words.
 */
import { useCallback, useEffect, useId, useState, type ChangeEvent } from 'react'
import { Button, Switch, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  AccountAllowance, AccountAutoRecharge, AccountAutoRechargeChange, AccountRechargeChoice, AccountRechargePrice,
  AccountRechargeTerms, AccountReferral, AccountUsageResets, AccountUserId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { WasdengineUsageResetKey } from './locales/wasdengine-usage-reset.ts'
import css from './wasdengine-allowance.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/**
 * The language that formats the percent, the day, and prices: `<html lang>`, which the locale plugin keeps on the active
 * language; absent until it is set, which formats in the runtime's default.
 * @returns a BCP 47 language tag, or undefined.
 */
export function pageLanguage(): string | undefined {
  return document.documentElement.lang || undefined
}

/**
 * @param cents - an amount in US cents.
 * @returns the amount in US dollars in the page language, with cents only when it has them.
 */
export function dollars(cents: number): string {
  const whole = cents % 100 === 0
  return new Intl.NumberFormat(pageLanguage(), {
    style: 'currency', currency: 'USD', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  }).format(cents / 100)
}

/** @returns the formatter of whole percents in the page language. */
export function percentFormat(): Intl.NumberFormat {
  return new Intl.NumberFormat(pageLanguage(), { style: 'percent', maximumFractionDigits: 0 })
}

/**
 * @param snapshot - the account settings plugin's snapshot.
 * @returns the account's id, or undefined while its profile is not read.
 */
export function accountId({ details }: AccountSnapshot): AccountUserId | undefined {
  return details?.profile?.status === 'ready' ? details.profile.value.id ?? undefined : undefined
}

/**
 * The allowance of the signed-in account, as the last balance read reported it; absent while signed out, while the
 * balance loads, after a failed read, and when the service reports no allowance. The reference stays the same until
 * another read lands.
 * @param snapshot - the account stream's snapshot.
 * @returns the allowance, or undefined.
 */
export function signedInAllowance(snapshot: AccountSnapshot): AccountAllowance | undefined {
  const balance = snapshot.details?.balance
  return snapshot.view?.status === 'credential-stored' && balance?.status === 'ready' ? balance.allowance : undefined
}

/**
 * The balance row's amount: the whole percent left, rounded down by the service, and "Less than 1%" while less than
 * 1% is left, so it reads 0% only once nothing is; Unlimited on the Unlimited tier.
 * @param allowance - what the account service reported.
 * @param t - the account copy.
 * @returns the formatted percent left, or Unlimited.
 */
export function allowancePercent(allowance: AccountAllowance, t: Translate): string {
  if (allowance.unlimited === true) return t('allowanceUnlimited')
  const percent = percentFormat()
  return allowance.remainingPercent === 0 && allowance.remainingShare > 0
    ? t('allowanceUnderOnePercent', { percent: percent.format(0.01) })
    : percent.format(allowance.remainingPercent / 100)
}

/**
 * The credits left, as the share of a month's AI usage they come to, worded as the website words it.
 * @param creditsPercent - the whole percent of the monthly allowance the service reports; 0 while less than 1%.
 * @param t - the account copy.
 * @returns the credits line.
 */
function creditsLabel(creditsPercent: number, t: Translate): string {
  const percent = percentFormat()
  return creditsPercent === 0
    ? t('allowanceCreditsUnderOnePercent', { percent: percent.format(0.01) })
    : t('allowanceCredits', { percent: percent.format(creditsPercent / 100) })
}

/**
 * @param refreshesAt - the time the service reports the usage to refresh at.
 * @returns the month and day in UTC, as the service counts it, in the page language.
 */
export function refreshDay(refreshesAt: string): string {
  return new Intl.DateTimeFormat(pageLanguage(), { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(refreshesAt))
}

/**
 * When the usage ends instead of refreshing: with the plan, once the account cancelled that.
 * @param allowance - what the account service reported.
 * @returns the time, or undefined for usage that refreshes before the plan ends, and for usage of no running plan.
 */
export function usageEndsAt({ cancelledPlan, refreshesAt }: AccountAllowance): string | undefined {
  if (refreshesAt === undefined || cancelledPlan === undefined || cancelledPlan.ended) return undefined
  const { endsAt = refreshesAt } = cancelledPlan
  return Date.parse(endsAt) <= Date.parse(refreshesAt) ? endsAt : undefined
}

/**
 * When the usage refreshes, as {@link refreshDay}, or until when a cancelled plan's works, or, for a Free account's
 * credits, which the service reports without a refresh time, that they do not refresh, or why the account has none:
 * another account got the free credits of this computer. The sidebar's AI usage row shows the same line.
 * @param allowance - what the account service reported.
 * @param t - the account copy.
 * @returns the refresh line.
 */
export function refreshLabel(allowance: AccountAllowance, t: Translate): string {
  const { refreshesAt, freeCreditRefused } = allowance
  const endsAt = usageEndsAt(allowance)
  if (endsAt !== undefined) return t('allowanceEnds', { date: refreshDay(endsAt) })
  if (refreshesAt !== undefined) return t('allowanceRefreshes', { date: refreshDay(refreshesAt) })
  return freeCreditRefused === true ? t('allowanceCreditsTaken') : t('allowanceNoRefresh')
}

/**
 * The bar of the share left, amber once nothing is, the line of {@link refreshLabel}, and the credits left, while any
 * are; on the Unlimited tier, only that the account has no monthly limit.
 * @param props - what the account service reported, and the account copy.
 * @returns the part of the AI usage row under its amount.
 */
export function WasdengineAllowanceMeter({ allowance, t }: { allowance: AccountAllowance; t: Translate }) {
  if (allowance.unlimited === true) {
    return <div className={css.allowance}><div className={css.details}><span>{t('allowanceNoLimit')}</span></div></div>
  }
  return (
    <div className={css.allowance}>
      <div className={css.meter} data-empty={allowance.remainingShare === 0 ? '' : undefined} aria-hidden="true">
        <div className={css.fill} style={{ width: `${allowance.remainingShare * 100}%` }} />
      </div>
      <div className={css.details}>
        <span>{refreshLabel(allowance, t)}</span>
        {allowance.creditsPercent !== undefined && <span>{creditsLabel(allowance.creditsPercent, t)}</span>}
      </div>
    </div>
  )
}

/**
 * A message that counts the account's usage resets; the account copy has no plural forms, so one reset and more than
 * one have a message each.
 * @param held - how many resets the account holds.
 * @param one - the message for one reset.
 * @param many - the message for more, with `{count}` in it.
 * @param t - the account copy.
 * @param values - the other values that both messages name, formatted.
 * @returns the message with the count in the page language.
 */
export function countedResets(
  held: number, one: WasdengineUsageResetKey, many: WasdengineUsageResetKey, t: Translate,
  values: Readonly<Record<string, string>> = {},
): string {
  return held === 1 ? t(one, values) : t(many, { ...values, count: new Intl.NumberFormat(pageLanguage()).format(held) })
}

const DAY_MS = 86_400_000

/** A last day more than this many days ahead shows its year; a nearer month and day name only one day. */
const FAR_OFF_DAYS = 300

/**
 * @param day - the last day a usage reset works, as the service reports it, `YYYY-MM-DD`.
 * @returns the month and day in the page language, with the year when the day is far off.
 */
export function expiryDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  return new Intl.DateTimeFormat(pageLanguage(), {
    month: 'long', day: 'numeric', timeZone: 'UTC',
    ...(date.getTime() - Date.now() > FAR_OFF_DAYS * DAY_MS ? { year: 'numeric' } : {}),
  }).format(date)
}

/**
 * Until which day the account's usage resets work: the only one's last day, or the last day of the one used next.
 * @param resets - the usage resets the account holds.
 * @param one - the message for one reset, with `{date}` in it.
 * @param many - the message for more.
 * @param t - the account copy.
 * @returns the message, or undefined while no reset expires.
 */
export function resetsExpiry(
  { held, expiresOn }: AccountUsageResets, one: WasdengineUsageResetKey, many: WasdengineUsageResetKey, t: Translate,
): string | undefined {
  if (expiresOn === undefined) return undefined
  return t(held === 1 ? one : many, { date: expiryDay(expiresOn) })
}

/**
 * What a usage reset does for the account: it sets the month's AI usage, or a Free account's credits, back to 100%;
 * or, while all of it is left, that there is nothing to reset yet.
 * @param allowance - what the account service reported.
 * @param usable - whether a reset would change anything now.
 * @param t - the account copy.
 * @returns the sentence.
 */
export function usageResetNote(allowance: AccountAllowance, usable: boolean, t: Translate): string {
  const credits = allowance.refreshesAt === undefined
  const full = percentFormat().format(1)
  if (usable) return t(credits ? 'usageResetCredits' : 'usageResetMonth', { full })
  return t(credits ? 'usageResetCreditsFull' : 'usageResetMonthFull', { full })
}

/** Props of {@link WasdengineUsageResets}. */
export interface WasdengineUsageResetsProps {
  /** What the account service reported, with the usage and whether auto recharge is on. */
  readonly allowance: AccountAllowance
  /** The usage resets that the allowance carries. */
  readonly resets: AccountUsageResets
  /** The account copy. */
  readonly t: Translate
  /** Open the dialog that asks whether to use one. */
  readonly askUsageReset: () => void
}

/**
 * The usage resets the account holds: how many, what one does, until which day the next one works, if it expires, and
 * the button that asks whether to use one, which is off while all of the usage is left. Auto recharge charges the card
 * although a reset waits, so the row says that it uses none while auto recharge is on.
 * @param props - the reported allowance and its resets, the account copy, and the dialog's opener.
 * @returns the divider and the row of the usage resets.
 */
export function WasdengineUsageResets({ allowance, resets, t, askUsageReset }: WasdengineUsageResetsProps) {
  const expires = resetsExpiry(resets, 'usageResetExpires', 'usageResetNextExpires', t)
  return <>
    <div className={css.divider} />
    <div className={css.resets}>
      <div className={css.resetsCopy}>
        <span>{countedResets(resets.held, 'usageResetTitleOne', 'usageResetTitleMany', t)}</span>
        <span className={css.note}>{usageResetNote(allowance, resets.usable, t)}</span>
        {expires !== undefined && <span className={css.note}>{expires}</span>}
        {allowance.autoRecharge?.enabled === true && <span className={css.note}>{t('usageResetAutoRecharge')}</span>}
      </div>
      <Button variant="outline" size="sm" className={css.resetsAction} disabled={!resets.usable} onClick={askUsageReset}>
        {t('usageResetUse')}
      </Button>
    </div>
  </>
}

/** Props of {@link WasdengineAutoRecharge}. */
export interface WasdengineAutoRechargeProps {
  /** The account's auto recharge, as the last balance read reported it. */
  readonly recharge: AccountAutoRecharge
  /** The account copy. */
  readonly t: Translate
  /**
   * Turn auto recharge on or off, then re-read the balance.
   * @param enabled - whether auto recharge should be on.
   * @param terms - when it charges the card and how much; absent, it keeps the saved ones.
   * @returns the outcome, or null when the account is absent or changed.
   */
  readonly setAutoRecharge: (enabled: boolean, terms?: AccountRechargeTerms) => Promise<AccountAutoRechargeChange | null>
  /** Read the account again; the row calls it when the app regains focus while the card page is open. */
  readonly refreshAccount: () => Promise<void>
}

/** The requests that switch auto recharge, as {@link useAutoRechargeChange} follows them. */
export interface AutoRechargeChange {
  /** The state the running request asks for; undefined while none runs. */
  readonly requested: boolean | undefined
  /** Whether the last request failed, while no balance read since reports the account as that request asked. */
  readonly failed: boolean
  /** The card page the last request opened in the browser, while its caller still offers to turn auto recharge on. */
  readonly cardUrl: string | undefined
  /** Ask the account service to turn auto recharge on or off, on the terms that its caller shows, if it shows any. */
  readonly change: (next: boolean, terms?: AccountRechargeTerms) => void
}

/**
 * Switch auto recharge as the account service does: turning it on without a saved card opens the service's card page
 * in the browser and keeps a link to it while its caller still offers to turn auto recharge on, and the account is read
 * again each time the app regains focus meanwhile. The Settings switch offers it until a balance read reports auto
 * recharge on; the out-of-usage tile and the sidebar's auto recharge card, also until the account's usage is back or
 * auto recharge reached its cap. Once the caller stops offering it, the link is dropped, so it does not come back with a
 * later offer. A failed request counts as failed only until the account is reported as it asked, since the service may
 * have made the change and only its answer have been lost.
 * @param offering - whether the caller offers to turn auto recharge on, as the last balance read reported the account;
 * undefined while no read reports it, which ends neither the link nor a failure.
 * @param setAutoRecharge - the account operation that switches it and then reads the balance again.
 * @param refreshAccount - read the account again.
 * @returns the requests' state, and the operation that makes one.
 */
export function useAutoRechargeChange(
  offering: boolean | undefined,
  setAutoRecharge: WasdengineAutoRechargeProps['setAutoRecharge'],
  refreshAccount: () => Promise<void>,
): AutoRechargeChange {
  const [requested, setRequested] = useState<boolean | undefined>(undefined)
  // The state that the last request asked for and failed to answer for.
  const [unanswered, setUnanswered] = useState<boolean | undefined>(undefined)
  const [opened, setOpened] = useState<string | undefined>(undefined)
  // Drops the page once the offer ends, also when its request answers after that.
  useEffect(() => { if (offering === false && opened !== undefined) setOpened(undefined) }, [offering, opened])
  const cardUrl = offering === false ? undefined : opened
  // Drops the failure once the account is as the request asked, also when the request fails after that.
  const reached = unanswered !== undefined && offering === !unanswered
  useEffect(() => { if (reached) setUnanswered(undefined) }, [reached])
  useEffect(() => {
    if (cardUrl === undefined) return undefined
    const read = (): void => { void refreshAccount() }
    window.addEventListener('focus', read)
    return () => { window.removeEventListener('focus', read) }
  }, [cardUrl, refreshAccount])
  const change = useCallback((next: boolean, terms?: AccountRechargeTerms): void => {
    setUnanswered(undefined)
    setRequested(next)
    void (terms === undefined ? setAutoRecharge(next) : setAutoRecharge(next, terms)).then((outcome) => {
      if (outcome === null) return
      setOpened(outcome.cardUrl)
      if (outcome.cardUrl !== undefined) window.open(outcome.cardUrl, '_blank', 'noopener,noreferrer')
    }).catch(() => { setUnanswered(next) }).finally(() => { setRequested(undefined) })
  }, [setAutoRecharge])
  return { requested, failed: unanswered !== undefined && !reached, cardUrl, change }
}

/** The plans' names, the same in every language. */
export const PLAN_NAMES = {
  pro: 'Pro', max: 'Max', ultra: 'Ultra',
} as const satisfies Readonly<Record<NonNullable<AccountRechargePrice['samePricePlan']>, string>>

/**
 * @param recharge - the account's auto recharge, as the last balance read reported it.
 * @returns the terms it reports, which a switch that turns it on sends back, so that the card is charged on them;
 * undefined for a service that lets the account choose none.
 */
export function reportedTerms(recharge: AccountAutoRecharge | undefined): AccountRechargeTerms | undefined {
  if (recharge?.price === undefined || recharge.choice === undefined) return undefined
  return { belowCents: recharge.choice.belowCents, chargeCents: recharge.price.cents }
}

/**
 * What auto recharge costs, worded as the plans page words it: what each recharge charges the card, beside the plan
 * whose month costs as much, if one's does, when, and that the charges go on until the switch is off.
 * @param price - the price, as the service reports it or the slider shows it.
 * @param belowCents - how little AI usage is left when the card is charged; 0 once none is.
 * @param t - the account copy.
 * @returns the line under the switch's label.
 */
function rechargeCost({ cents, samePricePlan }: AccountRechargePrice, belowCents: number, t: Translate): string {
  const price = dollars(cents)
  if (belowCents > 0) {
    const below = dollars(belowCents)
    if (samePricePlan === undefined) return t('autoRechargePriceBelow', { price, below })
    return t('autoRechargePriceOfPlanBelow', { price, below, plan: PLAN_NAMES[samePricePlan] })
  }
  if (samePricePlan === undefined) return t('autoRechargePrice', { price })
  return t('autoRechargePriceOfPlan', { price, plan: PLAN_NAMES[samePricePlan] })
}

/** One slider of {@link RechargeSliders}: its name, where it stands, and its ends, in US cents. */
interface RechargeSliderProps {
  readonly name: string
  readonly cents: number
  readonly min: number
  readonly max: number
  readonly disabled: boolean
  readonly onMove: (cents: number) => void
}

/**
 * A slider of whole dollars under its name and where it stands, over the ends of its scale.
 * @param props - the name, the amounts, and what a move does.
 * @returns the slider.
 */
function RechargeSlider({ name, cents, min, max, disabled, onMove }: RechargeSliderProps) {
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onMove(Number(event.currentTarget.value))
  }, [onMove])
  return <label className={css.slider}>
    <span className={css.sliderEnds}><span>{name}</span><span className={css.sliderValue}>{dollars(cents)}</span></span>
    <input type="range" min={min} max={max} step={100} value={cents} disabled={disabled} aria-label={name}
      aria-valuetext={dollars(cents)} onChange={change} />
    <span className={css.sliderEnds} aria-hidden="true">
      <span className={css.note}>{dollars(min)}</span><span className={css.note}>{dollars(max)}</span>
    </span>
  </label>
}

/**
 * The sliders that choose how little AI usage is left when the card is charged and what each recharge charges. The
 * first ends at the second, so that one recharge is always enough, and comes along when that goes below it.
 * @param props - what the account may choose, where the sliders stand, and what a move does.
 * @returns the two sliders.
 */
function RechargeSliders({ choice, terms, disabled, t, onMove }: {
  choice: AccountRechargeChoice
  terms: AccountRechargeTerms
  disabled: boolean
  t: Translate
  onMove: (terms: AccountRechargeTerms) => void
}) {
  const moveBelow = useCallback((belowCents: number): void => { onMove({ ...terms, belowCents }) }, [onMove, terms])
  const moveAmount = useCallback((chargeCents: number): void => {
    onMove({ belowCents: Math.min(terms.belowCents, chargeCents), chargeCents })
  }, [onMove, terms])
  return <div className={css.sliders}>
    <RechargeSlider name={t('autoRechargeBelow')} cents={terms.belowCents} min={choice.belowMinCents}
      max={Math.min(choice.belowMaxCents, terms.chargeCents)} disabled={disabled}
      onMove={moveBelow} />
    <RechargeSlider name={t('autoRechargeAmount')} cents={terms.chargeCents} min={choice.chargeMinCents}
      max={choice.chargeMaxCents} disabled={disabled}
      onMove={moveAmount} />
  </div>
}

/**
 * The auto recharge switch, worded as the plans page words it, with what each recharge costs while the service reports
 * it, so the price is known before the switch is pressed. While the service lets the account choose, sliders under it
 * set when the card is charged and how much: the switch turns auto recharge on as they stand, and once it is on, Save
 * sets what they were moved to. Turning it on without a saved card opens the account
 * service's card page in the browser and keeps a link to it, until a balance read reports auto recharge on; returning
 * to the app reads the balance again. A failed charge's reason, which turned auto recharge off, shows under the switch.
 * @param props - the reported state, the account copy, and the account operations.
 * @returns the divider and the rows of the switch.
 */
export function WasdengineAutoRecharge({ recharge, t, setAutoRecharge, refreshAccount }: WasdengineAutoRechargeProps) {
  const { requested, failed, cardUrl, change } = useAutoRechargeChange(!recharge.enabled, setAutoRecharge, refreshAccount)
  const costId = useId()
  const label = t('autoRecharge')
  const saved = reportedTerms(recharge)
  const [moved, setMoved] = useState<AccountRechargeTerms | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const terms = saved === undefined ? undefined : moved ?? saved
  const unsaved = saved !== undefined && terms !== undefined
    && (terms.belowCents !== saved.belowCents || terms.chargeCents !== saved.chargeCents)
  // The service names the plan that costs as much only for the price that is saved.
  const price = terms === undefined || terms.chargeCents === recharge.price?.cents ? recharge.price : { cents: terms.chargeCents }
  const cost = price === undefined ? undefined : rechargeCost(price, terms?.belowCents ?? 0, t)
  const busy = requested !== undefined || saving
  const move = useCallback((next: AccountRechargeTerms | undefined): void => {
    setSaveFailed(false)
    setMoved(next)
  }, [])
  const undo = useCallback((): void => { move(undefined) }, [move])
  const toggle = useCallback((next: boolean): void => { change(next, next ? terms : undefined) }, [change, terms])
  const save = useCallback((): void => {
    setSaveFailed(false)
    setSaving(true)
    void setAutoRecharge(true, terms).then(() => { setMoved(undefined) }).catch(() => { setSaveFailed(true) })
      .finally(() => { setSaving(false) })
  }, [setAutoRecharge, terms])
  return <>
    <div className={css.divider} />
    <div className={css.recharge}>
      <div className={css.rechargeCopy}>
        <span>{label}</span>
        {cost !== undefined && <span id={costId} className={css.note}>{cost}</span>}
      </div>
      <Switch checked={requested ?? recharge.enabled} disabled={busy} label={label}
        onChange={toggle} describedBy={cost === undefined ? undefined : costId} />
    </div>
    {recharge.choice !== undefined && terms !== undefined
      && <RechargeSliders choice={recharge.choice} terms={terms} disabled={busy} t={t} onMove={move} />}
    {recharge.enabled && unsaved && <div className={css.sliderActions}>
      <Button variant="primary" size="sm" disabled={busy} onClick={save}>{t('autoRechargeSave')}</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={undo}>{t('autoRechargeUndo')}</Button>
    </div>}
    {recharge.failure !== undefined && !recharge.enabled
      && <span className={css.warning} role="status">{t('autoRechargeFailed', { reason: recharge.failure })}</span>}
    {cardUrl !== undefined && <span className={css.note} role="status">
      {t('autoRechargeCard')} <a href={cardUrl} target="_blank" rel="noreferrer">{t('autoRechargeCardOpen')}</a>
    </span>}
    {(failed || saveFailed) && <span className={css.warning} role="alert">{t('autoRechargeError')}</span>}
  </>
}

/**
 * The referral row: the account's referral link, which earns it free credits when people join through it, with a copy
 * button and how many joined; it names no amount, as the website does not. The link selects whole on a click, so it can
 * be copied by hand where the clipboard refuses the button.
 * @param props - the reported referral and the account copy.
 * @returns the divider and the rows of the referral.
 */
export function WasdengineReferral({ referral, t }: { referral: AccountReferral; t: Translate }) {
  const { copied, onCopy } = useClipboardCopy(referral.url)
  const count = new Intl.NumberFormat(pageLanguage()).format(referral.joined)
  return <>
    <div className={css.divider} />
    <div className={css.referral}>
      <div className={css.referralHeader}>
        <span>{t('referralTitle')}</span>
        <Button variant="outline" size="sm" onClick={onCopy}>{t(copied ? 'referralCopied' : 'referralCopy')}</Button>
      </div>
      <span className={css.note}>{t('referralDescription')}</span>
      <span className={css.referralLink}>{referral.url}</span>
      {referral.joined > 0 && <span className={css.note}>{t('referralJoined', { count })}</span>}
    </div>
  </>
}
