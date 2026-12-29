/**
 * WASD Engine's question at the sidebar foot what stopped an account on the page where a card is entered (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes). The account service asks it once, of a Free account that opened that
 * page for a plan and left it without starting the plan; the website asks the same on the page that the card page links
 * back to. The questions' card (`wasdengine-question-card.tsx`) has five answers, each of which leads somewhere: just
 * looking to thanks, too expensive to Pro's first month at a lower price, ongoing charges to how to pay for one month
 * only, a card that did not work to why it was declined, as far as the account may know, and the other ways to pay, and
 * something else to a field for the user's own words. A page that an answer leads to opens in the browser, and the card
 * that names it stays until the user closes it or the account has a plan.
 */
import { useCallback, type ReactNode } from 'react'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {
  AccountCardDecline, AccountCheckoutAnswer, AccountCheckoutFollowUp, AccountCheckoutOffer, AccountCheckoutQuestion,
  AccountCheckoutVisitId, AccountProOffer,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import calendar from './assets/wasdengine-checkout-calendar.svg'
import cardDrawing from './assets/wasdengine-checkout-card.svg'
import gift from './assets/wasdengine-promotion-gift.svg'
import heart from './assets/wasdengine-promotion-heart.svg'
import bubble from './assets/wasdengine-question.svg'
import type { WasdengineCheckoutQuestionKey } from './locales/wasdengine-checkout-question.ts'
import { dollars, pageLanguage, PLAN_NAMES } from './wasdengine-allowance.tsx'
import type { WasdengineAccountKey } from './wasdengine-copy.ts'
import { proOfferLabel, proOfferTerms } from './wasdengine-pro-offer-copy.ts'
import { SHORT_WINDOW, TOOLTIP_WIDTH } from './wasdengine-promotion-card.tsx'
import cardCss from './wasdengine-promotion-card.module.css'
import {
  createAccountQuestion, QuestionCardView, type AccountQuestion, type QuestionAnswers, type QuestionCard, type QuestionWords,
} from './wasdengine-question-card.tsx'

type Translate = PropsLocale<'settings.account'>['t']

/** An answer that the user gives; closing the question is none. */
export type CheckoutAnswer = Exclude<AccountCheckoutAnswer, 'closed'>

/** The answers in the order they are asked in, with their words. */
export const CHECKOUT_ANSWERS = [
  ['just_looking', 'checkoutJustLooking'],
  ['too_expensive', 'checkoutTooExpensive'],
  ['ongoing_charges', 'checkoutOngoingCharges'],
  ['card_problem', 'checkoutCardProblem'],
  ['other', 'checkoutOther'],
] as const satisfies QuestionAnswers<CheckoutAnswer>

/** The question that the card asks, or what an answer led to. */
export type CheckoutCard = QuestionCard<AccountCheckoutQuestion, CheckoutAnswer, AccountCheckoutFollowUp>

/** The one card of a window that asks what stopped the account. */
export type CheckoutQuestion = AccountQuestion<AccountCheckoutQuestion, CheckoutAnswer, AccountCheckoutFollowUp>

/**
 * @param account - the account settings plugin's account stream.
 * @param send - send an answer to the account service, with the user's own words or none, then read the balance again;
 * returns what to show next, or null when the account is absent or changed.
 * @param settled - called once the user answered or closed the question.
 * @returns the card, which asks nothing until it follows the account.
 */
export function createCheckoutQuestion(
  account: HostObservable<AccountSnapshot>,
  send: (visit: AccountCheckoutVisitId, answer: AccountCheckoutAnswer, words: string) => Promise<AccountCheckoutFollowUp | null>,
  settled: () => void,
): CheckoutQuestion {
  return createAccountQuestion(account, {
    asked: allowance => allowance.checkoutQuestion,
    id: question => question.visit,
    // Something else says nothing without the user's own words.
    asksForWords: (answer: CheckoutAnswer, words = '') => answer === 'other' && words.trim() === '',
    done: allowance => allowance.plan !== 'free',
    send, settled,
  })
}

/**
 * @param card - what the question's card shows.
 * @returns whether it names a page to go on to, with the plan's terms there; the small Pro offer under it then waits.
 */
export function offersPage(card: CheckoutCard | null): boolean {
  return card?.step === 'next' && card.followUp.offer !== undefined
}

/** The card's state, and what the user does with it. */
export interface WasdengineCheckoutQuestionInjected {
  readonly hooks: { readonly checkoutCard: HostObservable<CheckoutCard | null> }
  /** Send an answer; something else without words shows the field for them. */
  readonly answerCheckout: (answer: CheckoutAnswer, words?: string) => void
  /** Go back from the field to the answers. */
  readonly backToAnswers: () => void
  /** Close the card. */
  readonly closeCheckout: () => void
  /** Open the sidebar from the collapsed rail, where the card has no room. */
  readonly openSidebar: () => void
}

/** Props of {@link WasdengineCheckoutQuestion}: the sidebar foot's column state, the card, and the account copy. */
export type WasdengineCheckoutQuestionProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineCheckoutQuestionInjected>

/** What a card says, with the button that opens a page, if any. */
interface CardWords extends QuestionWords {
  readonly button?: { readonly label: string; readonly offer: AccountCheckoutOffer }
}

/** Why the card was declined, in the words of the account copy. */
const DECLINES = {
  funds: 'checkoutDeclinedFunds',
  details: 'checkoutDeclinedDetails',
  confirmation: 'checkoutDeclinedConfirmation',
  declined: 'checkoutDeclined',
} as const satisfies Readonly<Record<AccountCardDecline, WasdengineCheckoutQuestionKey>>

/** What the thanks for each answer say under the headline; an answer whose page is not known is thanked for too. */
const THANKS = {
  just_looking: 'checkoutThanksLooking',
  too_expensive: 'checkoutThanksPrice',
  ongoing_charges: 'questionThanksWords',
  card_problem: 'questionThanksWords',
  other: 'questionThanksWords',
} as const satisfies Readonly<Record<CheckoutAnswer, WasdengineAccountKey>>

/** @param offer - a plan's terms. @returns what the first month costs, in US cents. */
function firstMonthCents(offer: AccountProOffer): number {
  if (offer.kind === 'first-month-price') return offer.firstMonthCents
  return offer.kind === 'full-price' ? offer.monthlyCents : Math.round(offer.monthlyCents * (100 - offer.percentOff) / 100)
}

/**
 * What the user can do about a card that did not work: why it was declined, while that is known, and the ways to pay
 * that the page may show, as a choice in the page language.
 * @param followUp - what the service says of the card.
 * @param t - the account copy.
 * @returns a sentence or two.
 */
function cardAdvice({ decline, ways }: AccountCheckoutFollowUp, t: Translate): string {
  const advice = ways === undefined
    ? t('checkoutAnotherCard')
    : t('checkoutOtherWays', { ways: new Intl.ListFormat(pageLanguage(), { type: 'disjunction' }).format(ways) })
  return decline === undefined ? advice : t('checkoutCardText', { reason: t(DECLINES[decline]), advice })
}

/**
 * What the card says once an answer was kept: the page that the answer leads to, or thanks.
 * @param answer - the user's answer.
 * @param followUp - what the service says to show.
 * @param t - the account copy.
 * @returns the card's words.
 */
function followUpWords(answer: CheckoutAnswer, followUp: AccountCheckoutFollowUp, t: Translate): CardWords {
  const { offer } = followUp
  if (offer !== undefined) {
    const label = offer.plan === 'pro' ? proOfferLabel(offer, t) : t('checkoutUpgrade', { plan: PLAN_NAMES[offer.plan] })
    if (answer === 'too_expensive') return {
      drawing: gift, title: t('checkoutCheaperTitle', { price: dollars(firstMonthCents(offer)) }), text: proOfferTerms(offer, t),
      button: { label, offer },
    }
    if (answer === 'ongoing_charges') return {
      drawing: calendar, title: t('checkoutOneMonthTitle'), text: t('checkoutOneMonthText', { plan: PLAN_NAMES[offer.plan] }),
      button: { label, offer },
    }
    if (answer === 'card_problem') return {
      drawing: cardDrawing, title: t('checkoutCardTitle'), text: cardAdvice(followUp, t),
      button: { label: t('checkoutTryAgain'), offer },
    }
  }
  return { drawing: heart, title: t('questionThanks'), text: t(THANKS[answer]) }
}

/** @param card - what the card shows, or null. @param t - the account copy. @returns the card's words, or undefined. */
function cardWords(card: CheckoutCard | null, t: Translate): CardWords | undefined {
  if (card === null) return undefined
  if (card.step === 'next') return followUpWords(card.answer, card.followUp, t)
  const title = t('checkoutTitle')
  // The field says what to write instead.
  return card.step === 'words'
    ? { drawing: bubble, title }
    : { drawing: bubble, title, text: t('checkoutText', { plan: PLAN_NAMES[card.question.plan] }) }
}

/**
 * Render the card in the wide sidebar, and its drawing as a button in the rail, where thanks have no room.
 * @param props - composed slot props.
 * @returns the card, the rail's button, or null.
 */
export function WasdengineCheckoutQuestion({
  wide, useMediaQuery, useCheckoutCard, answerCheckout, backToAnswers, closeCheckout, openSidebar, t,
}: WasdengineCheckoutQuestionProps): ReactNode {
  const short = useMediaQuery(SHORT_WINDOW)
  const card = useCheckoutCard(current => current)
  const says = cardWords(card, t)
  const url = says?.button?.offer.url
  const openPage = useCallback((): void => { window.open(url, '_blank', 'noopener,noreferrer') }, [url])
  if (card === null || says === undefined) return null
  const { button } = says
  const terms = button === undefined ? '' : proOfferTerms(button.offer, t)
  return (
    <QuestionCardView key={card.question.visit} wide={wide} short={short} card={card} says={says} answers={CHECKOUT_ANSWERS}
      prompt={{ label: t('checkoutWords'), optional: false }} thanks={card.step === 'next' && button === undefined}
      answer={answerCheckout} back={backToAnswers} close={closeCheckout} openSidebar={openSidebar} t={t}>
      {button !== undefined && (
        <Tooltip label={terms} delayMs={500} maxWidth={TOOLTIP_WIDTH} disabled={terms === says.text}>
          <Button variant="primary" size="sm" className={cardCss.use} onClick={openPage}>{button.label}</Button>
        </Tooltip>
      )}
    </QuestionCardView>
  )
}
