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
 * page's auto recharge switch, over the rule that it follows, in three sentences whose amounts sliders set: how little AI
 * usage is left when the card is charged, how much it is charged, and the most in a month, each with what that comes to.
 * The row also says when less than that is left already, so that the next use of AI charges the card, and when that limit
 * is reached, until when. While the account has a referral link, a row shares it. The amounts of the recharge are the
 * only dollar amounts shown: what is left of the usage and the credits never is. On the Unlimited tier the amount reads
 * Unlimited, with no bar, and the row says the account has no monthly limit. `AccountSection` renders the parts, and the
 * sidebar's AI usage row and cards, the usage reset's dialog, and the out-of-usage tile share their words.
 */
import {
  useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode, type RefObject,
} from 'react'
import { Button, SHIELD_OUTLINE_PATH, Switch, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  AccountAllowance, AccountAutoRecharge, AccountAutoRechargeChange, AccountPlanPayment, AccountRechargeChoice,
  AccountRechargePrice, AccountRechargeTerms, AccountReferral, AccountUsageResets, AccountUserId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { WasdengineAccountKey } from './locales/wasdengine.ts'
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
 * @param payment - the open payment for the account's plan, as the service reports it.
 * @returns whether its owner has something to do for it: to pay it, or to confirm it to their bank.
 */
export function paymentDue(payment: AccountPlanPayment | undefined): boolean {
  return payment?.state === 'failed' || payment?.state === 'confirm'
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
export function creditsLabel(creditsPercent: number, t: Translate): string {
  const percent = percentFormat()
  return creditsPercent === 0
    ? t('allowanceCreditsUnderOnePercent', { percent: percent.format(0.01) })
    : t('allowanceCredits', { percent: percent.format(creditsPercent / 100) })
}

/**
 * Whether the account has no AI usage left at all: none of its plan's, and no credits, which it spends next.
 * @param allowance - what the account service reported.
 * @returns whether the bar and the sidebar's gauge turn amber.
 */
export function nothingLeft({ remainingShare, creditsPercent }: AccountAllowance): boolean {
  return remainingShare === 0 && creditsPercent === undefined
}

/**
 * @param refreshesAt - the time the service reports the usage to refresh at.
 * @returns the month and day in UTC, as the service counts it, in the page language.
 */
export function refreshDay(refreshesAt: string): string {
  return new Intl.DateTimeFormat(pageLanguage(), { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(refreshesAt))
}

/**
 * When the usage ends instead of refreshing: with the plan, while that is set to end.
 * @param allowance - what the account service reported.
 * @returns the time, or undefined for usage that refreshes before the plan ends, and for usage of no plan that ends.
 */
export function usageEndsAt({ planEndsAt, refreshesAt }: AccountAllowance): string | undefined {
  if (refreshesAt === undefined || planEndsAt === undefined) return undefined
  return Date.parse(planEndsAt) <= Date.parse(refreshesAt) ? planEndsAt : undefined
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
 * The bar of the share left, amber once {@link nothingLeft}, the line of {@link refreshLabel}, and the credits left,
 * while any are; on the Unlimited tier, only that the account has no monthly limit.
 * @param props - what the account service reported, and the account copy.
 * @returns the part of the AI usage row under its amount.
 */
export function WasdengineAllowanceMeter({ allowance, t }: { allowance: AccountAllowance; t: Translate }) {
  if (allowance.unlimited === true) {
    return <div className={css.allowance}><div className={css.details}><span>{t('allowanceNoLimit')}</span></div></div>
  }
  return (
    <div className={css.allowance}>
      <div className={css.meter} data-empty={nothingLeft(allowance) ? '' : undefined} aria-hidden="true">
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
  /** When the usage refreshes; absent while the service names no time, as on Free. */
  readonly refreshesAt: string | undefined
  /** The account copy. */
  readonly t: Translate
  /**
   * Turn auto recharge on or off, then re-read the balance.
   * @param enabled - whether auto recharge should be on.
   * @param terms - when it charges the card, how much, and the most in a month; absent, it keeps the saved ones.
   * @returns the outcome, or null when the account is absent or changed.
   */
  readonly setAutoRecharge: (enabled: boolean, terms?: AccountRechargeTerms) => Promise<AccountAutoRechargeChange | null>
  /**
   * Save when auto recharge charges the card, how much, and the most in a month, while it is on, then re-read the balance.
   * @param terms - when it charges the card, how much, and the most in a month.
   * @returns the outcome, whose `enabled` is false when auto recharge was turned off elsewhere, so that nothing was
   * saved; or null when the account is absent or changed.
   */
  readonly saveRechargeTerms: (terms: AccountRechargeTerms) => Promise<AccountAutoRechargeChange | null>
  /** Read the account again; the row calls it when the app regains focus while the card page is open. */
  readonly refreshAccount: () => Promise<void>
}

/** The requests that switch auto recharge, as {@link useAutoRechargeChange} follows them. */
interface AutoRechargeChange {
  /** The state the running request asks for; undefined while none runs. */
  readonly requested: boolean | undefined
  /** Whether the last request failed, while no balance read since reports the account as that request asked. */
  readonly failed: boolean
  /** The card page the last request opened in the browser, while auto recharge still reads as off. */
  readonly cardUrl: string | undefined
  /** Ask the account service to turn auto recharge on or off, on the terms that its caller shows, if it shows any. */
  readonly change: (next: boolean, terms?: AccountRechargeTerms) => void
}

/**
 * Switch auto recharge as the account service does: turning it on without a saved card opens the service's card page
 * in the browser and keeps a link to it until a balance read reports auto recharge on, and the account is read again each
 * time the app regains focus meanwhile. Then the link is dropped, so it does not come back once auto recharge is turned
 * off. A failed request counts as failed only until the account is reported as it asked, since the service may have made
 * the change and only its answer have been lost.
 * @param off - whether auto recharge is off, as the last balance read reported the account.
 * @param setAutoRecharge - the account operation that switches it and then reads the balance again.
 * @param refreshAccount - read the account again.
 * @returns the requests' state, and the operation that makes one.
 */
function useAutoRechargeChange(
  off: boolean,
  setAutoRecharge: WasdengineAutoRechargeProps['setAutoRecharge'],
  refreshAccount: () => Promise<void>,
): AutoRechargeChange {
  const [requested, setRequested] = useState<boolean | undefined>(undefined)
  // The state that the last request asked for and failed to answer for.
  const [unanswered, setUnanswered] = useState<boolean | undefined>(undefined)
  const [opened, setOpened] = useState<string | undefined>(undefined)
  // Drops the page once auto recharge is on, also when its request answers after that.
  useEffect(() => { if (!off && opened !== undefined) setOpened(undefined) }, [off, opened])
  const cardUrl = off ? opened : undefined
  // Drops the failure once the account is as the request asked, also when the request fails after that.
  const reached = unanswered !== undefined && off === !unanswered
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
 * @param sentences - whole sentences in the page language.
 * @returns them one after the other, with a space between two except in Chinese and Japanese, which write none.
 */
export function inARow(sentences: readonly string[]): string {
  return sentences.join(/^(?:zh|ja)\b/u.test(pageLanguage() ?? '') ? '' : ' ')
}

/**
 * @param recharge - the account's auto recharge, as the last balance read reported it.
 * @returns the terms it reports, which a switch that turns it on sends back, so that the card is charged on them;
 * undefined for a service that lets the account choose none.
 */
function reportedTerms({ price, choice }: AccountAutoRecharge): AccountRechargeTerms | undefined {
  if (price === undefined || choice === undefined) return undefined
  return { belowCents: choice.belowCents, chargeCents: price.cents, limitCents: choice.limitCents }
}

/**
 * What each recharge costs, for a service that lets the account choose nothing: the sentences of {@link RechargeRule} say
 * it otherwise.
 * @param price - what each recharge charges the card.
 * @param t - the account copy.
 * @returns the price, beside the plan whose month costs as much, if one's does.
 */
function rechargeCost({ cents, samePricePlan }: AccountRechargePrice, t: Translate): string {
  const price = dollars(cents)
  return samePricePlan === undefined
    ? t('autoRechargePrice', { price }) : t('autoRechargePriceOfPlan', { price, plan: PLAN_NAMES[samePricePlan] })
}

/**
 * A figure for a sentence that says "about", rounded down as the service rounds those that it reports, so that it never
 * promises too much: as it is below 20, to a multiple of 5 below 100, and to two significant digits from there on.
 * @param figure - what an amount makes.
 * @returns the round number.
 */
function roundDown(figure: number): number {
  // The service rounds its rates, so what makes a whole number may come out a little below it.
  const whole = Math.floor(figure + 1e-4)
  if (whole < 20) return whole
  return whole - whole % (whole < 100 ? 5 : 10 ** (String(whole).length - 2))
}

/**
 * What the amounts of the terms come to, for the lines under their sliders: how much media the AI usage that is left when
 * the card is charged makes, and a recharge, by the service's rates, since a dollar buys a dollar of AI usage; and how
 * many recharges the most in a month is.
 * @param terms - when the card is charged, how much, and the most in a month, as they are saved or as the sliders stand.
 * @param choice - what the account may choose, with the rates.
 * @param t - the account copy.
 * @returns the lines; the first two are undefined where there is nothing to say, as without the rates.
 */
function rechargeNotes(
  { belowCents, chargeCents, limitCents }: AccountRechargeTerms, { imagesPerUsd, musicMinutesPerUsd }: AccountRechargeChoice, t: Translate,
): { readonly left: string | undefined; readonly makes: string | undefined; readonly times: string } {
  const count = new Intl.NumberFormat(pageLanguage())
  const images = roundDown((imagesPerUsd ?? 0) * belowCents / 100)
  const times = Math.floor(limitCents / chargeCents)
  return {
    // One image has no wording of its own, and is as good as nothing left.
    left: images > 1 ? t('autoRechargeLeft', { images: count.format(images) }) : undefined,
    makes: imagesPerUsd === undefined || musicMinutesPerUsd === undefined ? undefined : t('autoRechargeMakes', {
      images: count.format(roundDown(imagesPerUsd * chargeCents / 100)),
      minutes: count.format(roundDown(musicMinutesPerUsd * chargeCents / 100)),
    }),
    times: times === 1 ? t('autoRechargeOnce') : t('autoRechargeTimes', { count: count.format(times) }),
  }
}

/** What says that the next use of AI charges the card, by what it takes until then. */
const NEXT_CHARGE = {
  now: 'autoRechargeNext', switchedOn: 'autoRechargeNextOnceOn', saved: 'autoRechargeNextOnceSaved',
} as const satisfies Readonly<Record<string, WasdengineAccountKey>>

/**
 * @param enabled - whether auto recharge is on.
 * @param unsaved - whether the sliders stand at terms that Save has not saved.
 * @returns what has to happen before the terms that the sliders show count.
 */
function untilTermsCount(enabled: boolean, unsaved: boolean): keyof typeof NEXT_CHARGE {
  if (!enabled) return 'switchedOn'
  return unsaved ? 'saved' : 'now'
}

/**
 * What the row says of the next charge, where the terms alone do not: while auto recharge is on, that the limit of the
 * month leaves no room for one, until when, which the service names for the saved terms alone, and whether a higher limit
 * would; or else, while less AI usage is left already than the terms allow, which the page shows as a percent alone, that
 * the next use of AI charges the card.
 * @param terms - when the card is charged, how much, and the most in a month, as they are saved or as the sliders stand.
 * @param choice - what the account may choose, and what auto recharge charged this month.
 * @param once - what has to happen before the terms count: nothing, the switch turned on, or the sliders saved.
 * @param refreshesAt - when the usage refreshes, which is when the card is charged again unless the service names another
 * day (`choice.chargesAgainAt`); absent while the service names no time.
 * @param t - the account copy.
 * @returns the line under the rule, or undefined while there is nothing to say.
 */
function nextCharge(
  { belowCents, chargeCents, limitCents }: AccountRechargeTerms, choice: AccountRechargeChoice, once: keyof typeof NEXT_CHARGE,
  refreshesAt: string | undefined, t: Translate,
): string | undefined {
  const { chargedCents, chargesFromCents, chargesAgainAt = refreshesAt, noMoreCharges } = choice
  if (noMoreCharges === true || chargedCents + chargeCents > limitCents) {
    if (once === 'switchedOn') return undefined
    const charged = dollars(chargedCents)
    if (once === 'saved') return t('autoRechargeReachedOnceSaved', { charged })
    if (chargesAgainAt === undefined) return undefined
    const values = { charged, date: refreshDay(chargesAgainAt) }
    return higherLimitHelps(choice, chargeCents) ? t('autoRechargeReachedRaise', values) : t('autoRechargeReached', values)
  }
  if (chargesFromCents === undefined || belowCents < chargesFromCents) return undefined
  const charge = t(NEXT_CHARGE[once], { price: dollars(chargeCents) })
  return belowCents === 0 ? charge : inARow([t('autoRechargeLow', { below: dollars(belowCents) }), charge])
}

/**
 * The most AI usage that may be left when a recharge charges the card: half of the charge, in whole dollars, as the
 * service keeps it, so that one recharge is always enough.
 * @param chargeCents - what each recharge charges.
 * @returns the amount in US cents.
 */
function highestBelow(chargeCents: number): number {
  return Math.floor(chargeCents / 200) * 100
}

/** @param cents - an amount. @param step - what the limits are multiples of. @returns the amount rounded up to a limit. */
function limitFrom(cents: number, step: number): number {
  return Math.ceil(cents / step) * step
}

/**
 * The highest limit that an account may choose for what auto recharge charges in a month: as many recharges as the
 * service allows.
 * @param choice - what the account may choose.
 * @param chargeCents - what each recharge charges.
 * @returns the amount in US cents.
 */
function highestLimit({ limitStepCents, maxCharges }: AccountRechargeChoice, chargeCents: number): number {
  return limitFrom(chargeCents * maxCharges, limitStepCents)
}

/**
 * @param choice - what the account may choose, and what auto recharge charged this month.
 * @param chargeCents - what each recharge charges.
 * @returns whether a limit that the account may choose leaves room for another recharge this month.
 */
export function higherLimitHelps(choice: AccountRechargeChoice, chargeCents: number): boolean {
  return choice.noMoreCharges !== true && choice.chargedCents + chargeCents <= highestLimit(choice, chargeCents)
}

/** Where the sliders were moved to and not saved yet. */
interface MovedSliders {
  /** What the user chose. A level or a limit that the charge does not allow waits until the charge allows it again. */
  readonly to: AccountRechargeTerms
  /** The saved terms that they were moved from; once the service reports others, saved here or elsewhere, the move is over. */
  readonly from: AccountRechargeTerms
  /** Why the last Save saved nothing: it failed, or auto recharge had been turned off elsewhere; absent before one. */
  readonly unsaved?: 'failed' | 'off'
}

/** The sliders of auto recharge, as {@link useRechargeSliders} follows them. */
interface RechargeSlidersState {
  /** Where they stand; undefined for a service that lets the account choose nothing. */
  readonly terms: AccountRechargeTerms | undefined
  /** Whether they stand elsewhere than what is saved. */
  readonly moved: boolean
  /** Whether a Save is on its way. */
  readonly saving: boolean
  /** Why the last Save saved nothing, until the next one, a move, or a press of the switch. */
  readonly unsaved: MovedSliders['unsaved']
  /** Move one of them. */
  readonly move: (change: Partial<AccountRechargeTerms>) => void
  /** Move them back to what is saved. */
  readonly undo: () => void
  /** Save where they stand. */
  readonly save: () => void
  /** Forget what became of the last Save. */
  readonly forgetSave: () => void
}

function sameTerms(one: AccountRechargeTerms, other: AccountRechargeTerms): boolean {
  return one.belowCents === other.belowCents && one.chargeCents === other.chargeCents && one.limitCents === other.limitCents
}

/**
 * @param terms - what the user chose.
 * @param choice - what the account may choose.
 * @returns the terms as the service takes them: the level at most half of the charge, and the limit from one recharge to
 * as many as the service allows.
 */
function allowedTerms(
  { belowCents, chargeCents, limitCents }: AccountRechargeTerms, choice: AccountRechargeChoice,
): AccountRechargeTerms {
  return {
    belowCents: Math.min(belowCents, highestBelow(chargeCents)), chargeCents,
    limitCents: Math.min(Math.max(limitCents, limitFrom(chargeCents, choice.limitStepCents)), highestLimit(choice, chargeCents)),
  }
}

/**
 * Follow the sliders of auto recharge: they stand at what the service reports, or where the user moved them, until the
 * service reports other terms, since the user saved these or the account changed its terms elsewhere.
 * @param recharge - the account's auto recharge, as the last balance read reported it, with the saved terms unless the
 * service lets the account choose none.
 * @param saveRechargeTerms - the account operation that saves them and then reads the balance again.
 * @returns where the sliders stand, what became of saving that, and what the user does with them.
 */
function useRechargeSliders(
  recharge: AccountAutoRecharge, saveRechargeTerms: WasdengineAutoRechargeProps['saveRechargeTerms'],
): RechargeSlidersState {
  const { choice } = recharge
  const saved = reportedTerms(recharge)
  const [last, setLast] = useState<MovedSliders | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const over = last !== undefined && saved !== undefined && !sameTerms(last.from, saved)
  // Drops the move once it is over, also when its Save answers after that, so it does not come back with its old terms.
  useEffect(() => { if (over) setLast(undefined) }, [over])
  const current = over || saved === undefined ? undefined : last
  const terms = current === undefined || choice === undefined ? saved : allowedTerms(current.to, choice)
  const moved = saved !== undefined && terms !== undefined && !sameTerms(terms, saved)
  const move = useCallback((change: Partial<AccountRechargeTerms>): void => {
    if (saved !== undefined) setLast({ to: { ...(current?.to ?? saved), ...change }, from: saved })
  }, [current, saved])
  const undo = useCallback((): void => { setLast(undefined) }, [])
  const forgetSave = useCallback((): void => {
    setLast(held => held === undefined ? undefined : { to: held.to, from: held.from })
  }, [])
  const save = useCallback((): void => {
    if (saved === undefined || terms === undefined) return
    const asked = { to: terms, from: saved }
    setLast(asked)
    setSaving(true)
    void saveRechargeTerms(terms)
      .then((outcome) => { if (outcome?.enabled === false) setLast({ ...asked, unsaved: 'off' }) })
      .catch(() => { setLast({ ...asked, unsaved: 'failed' }) })
      .finally(() => { setSaving(false) })
  }, [saved, saveRechargeTerms, terms])
  return { terms, moved, saving, unsaved: current?.unsaved, move, undo, save, forgetSave }
}

/**
 * Stands for the amount in a translated sentence while that is split around it, so that the amount has a look of its own
 * where each language puts it.
 */
const AMOUNT_SLOT = '\u0000'

/** One part of the rule that auto recharge follows, in {@link RechargeRule}, with its amounts in US cents. */
interface RechargeStepProps {
  readonly icon: ReactNode
  /** Names the sentence, with which the switch is described. */
  readonly id: string
  /** The message of the sentence, and what takes the amount in it. */
  readonly message: Extract<WasdengineAccountKey, 'autoRechargeBelow' | 'autoRechargeBelowOut' | 'autoRechargeAmount' | 'autoRechargeLimit'>
  readonly place: 'below' | 'price' | 'limit'
  /** What the amount comes to; undefined while there is nothing to say of it. */
  readonly note: string | undefined
  readonly cents: number
  readonly min: number
  readonly max: number
  /** How far one step of the slider goes, in US cents. */
  readonly step: number
  readonly disabled: boolean
  readonly t: Translate
  readonly onMove: (cents: number) => void
}

/**
 * A sentence with its amount, over the slider of whole dollars that sets it and what it comes to. The sentence names the
 * slider, without the amount, which the slider says itself.
 * @param props - the sentence, the amounts, and what a move does.
 * @returns the part of the rule.
 */
function RechargeStep({ icon, id, message, place, note, cents, min, max, step, disabled, t, onMove }: RechargeStepProps) {
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onMove(Number(event.currentTarget.value))
  }, [onMove])
  const [before = '', after = ''] = t(message, { [place]: AMOUNT_SLOT }).split(AMOUNT_SLOT)
  const filled = max > min ? (cents - min) / (max - min) : 0
  return <div className={css.step}>
    <span className={css.stepIcon} aria-hidden="true">
      <svg width={16} height={16} viewBox="0 0 16 16">{icon}</svg>
    </span>
    <div className={css.stepBody}>
      <span id={id} className={css.stepWords}>{before}<strong>{dollars(cents)}</strong>{after}</span>
      <input type="range" className={css.slider} style={{ '--recharge-filled': filled } as CSSProperties} min={min} max={max}
        step={step} value={cents} disabled={disabled} aria-label={t(message, { [place]: '…' })} aria-valuetext={dollars(cents)}
        onChange={change} />
      {note !== undefined && <span className={css.note}>{note}</span>}
    </div>
  </div>
}

/** The sentences of the rule, by the slider that each has; {@link RechargeRule} names them by their ids. */
type RechargeSentenceIds = Readonly<Record<'below' | 'amount' | 'limit', string>>

/**
 * The rule that auto recharge follows, in three sentences that read as one, each with a slider for its amount: how little
 * AI usage is left when the card is charged, what each recharge charges, and the most in a month. The first slider ends at
 * half of the second, so that one recharge is always enough, and the third goes from one recharge to as many as the
 * service allows; both come along when the second takes an end of theirs past them.
 * @param props - what the account may choose, where the sliders stand, whether auto recharge is on, what a move does, and
 * what names the sentences and the group.
 * @returns the three parts.
 */
function RechargeRule({ choice, terms, on, disabled, ids, label, groupRef, t, onMove }: {
  choice: AccountRechargeChoice
  terms: AccountRechargeTerms
  on: boolean
  disabled: boolean
  ids: RechargeSentenceIds
  label: string
  groupRef: RefObject<HTMLDivElement | null>
  t: Translate
  onMove: RechargeSlidersState['move']
}) {
  const { belowCents, chargeCents, limitCents } = terms
  const moveBelow = useCallback((cents: number): void => { onMove({ belowCents: cents }) }, [onMove])
  const moveAmount = useCallback((cents: number): void => { onMove({ chargeCents: cents }) }, [onMove])
  const moveLimit = useCallback((cents: number): void => { onMove({ limitCents: cents }) }, [onMove])
  const { left, makes, times } = rechargeNotes(terms, choice, t)
  const shared = { disabled, t }
  return <div ref={groupRef} className={css.rule} role="group" aria-label={label} tabIndex={-1} data-on={on ? '' : undefined}>
    <RechargeStep {...shared} icon={<><rect x="1.5" y="4.5" width="11" height="7" rx="1.75" /><path d="M14.5 7v2M4 7v2" /></>}
      id={ids.below} message={belowCents === 0 ? 'autoRechargeBelowOut' : 'autoRechargeBelow'} place="below" note={left}
      cents={belowCents} min={choice.belowMinCents} max={Math.min(choice.belowMaxCents, highestBelow(chargeCents))} step={100}
      onMove={moveBelow} />
    <RechargeStep {...shared} icon={<><rect x="1.5" y="3.5" width="13" height="9" rx="1.75" /><path d="M1.5 6.5h13M4 10h2.5" /></>}
      id={ids.amount} message="autoRechargeAmount" place="price" note={makes}
      cents={chargeCents} min={choice.chargeMinCents} max={choice.chargeMaxCents} step={100} onMove={moveAmount} />
    <RechargeStep {...shared} icon={<><path d={SHIELD_OUTLINE_PATH} /><path d="m6 8 1.6 1.6 2.9-3.1" /></>}
      id={ids.limit} message="autoRechargeLimit" place="limit" note={times}
      cents={limitCents} min={limitFrom(chargeCents, choice.limitStepCents)} max={highestLimit(choice, chargeCents)}
      step={choice.limitStepCents} onMove={moveLimit} />
  </div>
}

/**
 * The auto recharge switch, worded as the plans page words it, over the rule that it follows, so that all of it is known
 * before the switch is pressed: when the card is charged, how much, and the most in a month, which sliders set while the
 * service lets the account choose. The switch turns auto recharge on as they stand, and once it is on, Save saves where
 * they were moved to, which never turns auto recharge on again after it was turned off elsewhere. Under the rule is that
 * the next use of AI charges the card, while it would, or that the month's limit is reached. For a service that lets the
 * account choose nothing, the row says what each recharge costs, while that is reported. What the account buys once, in
 * the chat or at the sidebar foot, is not sold here. Turning auto recharge on without a saved card opens the account
 * service's card page in the browser and keeps a link to it, until a balance read reports auto recharge on; returning to
 * the app reads the balance again. Why auto recharge turned off by itself shows under the switch.
 * @param props - the reported state, the account copy, and the account operations.
 * @returns the divider and the rows of the switch.
 */
export function WasdengineAutoRecharge(
  { recharge, refreshesAt, t, setAutoRecharge, saveRechargeTerms, refreshAccount }: WasdengineAutoRechargeProps,
) {
  const { enabled, choice } = recharge
  const { requested, failed, cardUrl, change } = useAutoRechargeChange(!enabled, setAutoRecharge, refreshAccount)
  const sliders = useRechargeSliders(recharge, saveRechargeTerms)
  const { terms, forgetSave } = sliders
  const id = useId()
  const ids = { below: `${id}-below`, amount: `${id}-amount`, limit: `${id}-limit` } as const satisfies RechargeSentenceIds
  const group = useRef<HTMLDivElement>(null)
  const label = t('autoRecharge')
  const on = requested ?? enabled
  const unsaved = enabled && sliders.moved
  const next = terms === undefined || choice === undefined ? undefined
    : nextCharge(terms, choice, untilTermsCount(enabled, unsaved), refreshesAt, t)
  const foot = [...unsaved ? [t('autoRechargeUnsaved')] : [], ...next === undefined ? [] : [next]]
  const describedBy = [
    `${id}-about`, ...terms === undefined ? [] : [ids.below, ids.amount, ids.limit], ...foot.length === 0 ? [] : [`${id}-foot`],
  ].join(' ')
  const busy = requested !== undefined || sliders.saving
  const toggle = useCallback((asked: boolean): void => {
    forgetSave()
    change(asked, asked ? terms : undefined)
  }, [change, forgetSave, terms])
  // Save and Undo go once nothing is left to save, and the keyboard's focus with them, which then goes on at the sliders.
  const offered = useRef(false)
  useEffect(() => {
    if (offered.current && !unsaved && document.activeElement === document.body) group.current?.focus({ preventScroll: true })
    offered.current = unsaved
  }, [unsaved])
  return <>
    <div className={css.divider} />
    <div className={css.recharge}>
      <div className={css.rechargeCopy}>
        <span>{label}</span>
        <span id={`${id}-about`} className={css.note}>
          {inARow([
            // A service that lets the account choose nothing charges the card once none is left.
            t((terms?.belowCents ?? 0) > 0 ? 'autoRechargeAbout' : 'autoRechargeAboutOut'),
            ...recharge.price === undefined || choice !== undefined ? [] : [rechargeCost(recharge.price, t)],
          ])}
        </span>
      </div>
      <Switch checked={on} disabled={busy} label={label} onChange={toggle} describedBy={describedBy} />
    </div>
    {recharge.failure !== undefined && !enabled
      && <span className={css.warning} role="status">{t('autoRechargeFailed', { reason: recharge.failure })}</span>}
    {cardUrl !== undefined && <span className={css.note} role="status">
      {t('autoRechargeCard')} <a href={cardUrl} target="_blank" rel="noreferrer">{t('autoRechargeCardOpen')}</a>
    </span>}
    {failed && sliders.unsaved === undefined && <span className={css.warning} role="alert">{t('autoRechargeError')}</span>}
    {choice !== undefined && terms !== undefined && <RechargeRule choice={choice} terms={terms} on={on} disabled={busy} ids={ids}
      label={label} groupRef={group} t={t} onMove={sliders.move} />}
    {foot.length > 0 && <div className={css.rechargeFoot}>
      <span id={`${id}-foot`} className={css.notice}>{inARow(foot)}</span>
      {unsaved && <span className={css.rechargeActions}>
        <Button variant="outline" size="sm" disabled={busy} onClick={sliders.undo}>{t('autoRechargeUndo')}</Button>
        <Button variant="primary" size="sm" disabled={busy} onClick={sliders.save}>{t('autoRechargeSave')}</Button>
      </span>}
    </div>}
    {sliders.unsaved === 'failed' && <span className={css.warning} role="alert">{t('autoRechargeError')}</span>}
    {sliders.unsaved === 'off' && !enabled && <span className={css.warning} role="alert">{t('autoRechargeOff')}</span>}
  </>
}

/**
 * Why auto recharge turned off by itself, for an account that has no switch to turn it on again, as on Free.
 * @param props - why it did, as the last balance read reported it, and the account copy.
 * @returns the row, under a line.
 */
export function WasdengineRechargeFailure({ reason, t }: { reason: string; t: Translate }) {
  return <div className={css.rechargeFoot}>
    <span className={css.warning} role="status">{t('autoRechargeStopped', { reason })}</span>
  </div>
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
