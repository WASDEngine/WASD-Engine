/**
 * WASD Engine's question at the sidebar foot what stopped an account on the page where a card is entered (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes). The account service asks it once, of a Free account that opened that
 * page for a plan and left it without starting the plan; the website asks the same on the page that the card page links
 * back to. The card has the promotion card's place and look, and five answers, each of which leads somewhere: just
 * looking to thanks, too expensive to Pro's first month at a lower price, ongoing charges to how to pay for one month
 * only, a card that did not work to why it was declined, as far as the account may know, and the other ways to pay, and
 * something else to a field for the user's own words. A page that an answer leads to opens in the browser, and the card
 * that names it stays until the user closes it or the account has a plan; thanks close by themselves. Closing the
 * question counts as an answer, so it does not come back. An answer that does not reach the service can be sent again.
 * While the card shows, the promotion card waits. In the collapsed rail the card is its drawing alone, as a button that
 * opens the sidebar.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  Button, IconCloseOutlineRegular, IconLoadingOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {
  AccountCardDecline, AccountCheckoutAnswer, AccountCheckoutFollowUp, AccountCheckoutOffer, AccountCheckoutQuestion,
  AccountCheckoutVisitId, AccountProOffer, AccountUserId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import calendar from './assets/wasdengine-checkout-calendar.svg'
import cardDrawing from './assets/wasdengine-checkout-card.svg'
import bubble from './assets/wasdengine-checkout-question.svg'
import gift from './assets/wasdengine-promotion-gift.svg'
import heart from './assets/wasdengine-promotion-heart.svg'
import type { WasdengineCheckoutQuestionKey } from './locales/wasdengine-checkout-question.ts'
import { accountId, dollars, pageLanguage, PLAN_NAMES, signedInAllowance } from './wasdengine-allowance.tsx'
import { proOfferLabel, proOfferTerms } from './wasdengine-pro-offer-copy.ts'
import { SHORT_WINDOW, TOOLTIP_WIDTH } from './wasdengine-promotion-card.tsx'
import cardCss from './wasdengine-promotion-card.module.css'
import css from './wasdengine-checkout-question.module.css'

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
] as const satisfies readonly (readonly [CheckoutAnswer, WasdengineCheckoutQuestionKey])[]

/** The most characters of the user's own words that the account service keeps. */
export const CHECKOUT_WORDS_LIMIT = 500

/** How long the card that thanks the user stays, unless the user closes it before. */
export const CHECKOUT_THANKS_MS = 6_000

/** The question that the card asks, or what an answer led to. */
export type CheckoutCard = {
  /** The account that was asked; undefined while its profile was not read. */
  readonly account: AccountUserId | undefined
  readonly question: AccountCheckoutQuestion
} & (
  | {
    /** The five answers, or the field for the user's own words. */
    readonly step: 'ask' | 'words'
    /** The answer that is on its way to the service, or did not reach it; undefined before the first. */
    readonly answer?: CheckoutAnswer
    /** The request that carries the answer: not made yet, running, or failed. */
    readonly request: 'none' | 'running' | 'failed'
  }
  | { readonly step: 'next'; readonly answer: CheckoutAnswer; readonly followUp: AccountCheckoutFollowUp })

/** The one card of a window that asks what stopped the account. */
export interface CheckoutQuestion {
  /** What the card shows; null while there is nothing to ask. */
  readonly card: HostObservable<CheckoutCard | null>
  /**
   * Send an answer, and show what it leads to; does nothing while another is on its way. Something else without words
   * shows the field for them.
   * @param answer - the user's answer.
   * @param words - the user's own words, for something else.
   */
  readonly answer: (answer: CheckoutAnswer, words?: string) => Promise<void>
  /** Go back from the field to the answers, unless the words are on their way. */
  readonly back: () => void
  /** Close the card; a question that has no answer yet counts as closed by the user, and does not come back. */
  readonly close: () => void
  /**
   * Follow the account: ask what the last balance read brought, and take the card down once the account signs out or
   * changes, the service no longer asks, or an account that was shown a page to go on to has a plan.
   * @returns the disposer, which also takes the card down.
   */
  readonly follow: () => () => void
}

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
  const card = createSnapshotStore<CheckoutCard | null>(null)
  /** The visits that were answered or closed here, which a balance read that began before may still ask about. */
  const done = new Set<AccountCheckoutVisitId>()
  const update = (): void => {
    const snapshot = account.getSnapshot()
    const id = accountId(snapshot)
    let shown = card.getSnapshot()
    // A sign-out and the next sign-in can arrive as one state, whose profile alone tells them apart.
    const switched = id !== undefined && shown?.account !== undefined && id !== shown.account
    if (shown !== null && (switched || snapshot.view?.status !== 'credential-stored')) {
      card.set(null)
      shown = null
    }
    const allowance = signedInAllowance(snapshot)
    // While the balance loads, and after a failed read, the card stays as it is; so does one whose answer is on its way.
    if (allowance === undefined || (shown !== null && shown.step !== 'next' && shown.request === 'running')) return
    if (shown?.step === 'next') {
      if (allowance.plan !== 'free') card.set(null)
      return
    }
    const question = allowance.checkoutQuestion
    if (question === undefined || done.has(question.visit)) {
      if (shown !== null) card.set(null)
    } else if (shown?.question.visit !== question.visit) card.set({ account: id, question, step: 'ask', request: 'none' })
  }
  const settle = (visit: AccountCheckoutVisitId): void => {
    done.add(visit)
    settled()
  }
  return {
    card,
    answer: async (answer, words = '') => {
      const shown = card.getSnapshot()
      if (shown === null || shown.step === 'next' || shown.request === 'running') return
      const { question } = shown
      const text = words.trim()
      if (answer === 'other' && text === '') {
        card.set({ account: shown.account, question, step: 'words', request: 'none' })
        return
      }
      const running: CheckoutCard = { account: shown.account, question, step: shown.step, answer, request: 'running' }
      card.set(running)
      const followUp = await send(question.visit, answer, text).catch(() => 'failed' as const)
      // A card that closed meanwhile has shown all it will.
      if (card.getSnapshot() !== running) return
      if (followUp === 'failed') {
        card.set({ ...running, request: 'failed' })
        return
      }
      if (followUp !== null) settle(question.visit)
      card.set(followUp === null || followUp.outcome === 'gone'
        ? null
        : { account: shown.account, question, step: 'next', answer, followUp })
    },
    back: () => {
      const shown = card.getSnapshot()
      if (shown?.step !== 'words' || shown.request === 'running') return
      card.set({ account: shown.account, question: shown.question, step: 'ask', request: 'none' })
    },
    close: () => {
      const shown = card.getSnapshot()
      if (shown === null) return
      card.set(null)
      if (shown.step === 'next') return
      const { visit } = shown.question
      settle(visit)
      // An answer that is on its way counts instead. The service asks again at another start unless it hears of this.
      if (shown.request !== 'running') void send(visit, 'closed', '').catch(() => undefined)
    },
    follow: () => {
      const unfollow = account.subscribe(update)
      update()
      return () => {
        unfollow()
        card.set(null)
      }
    },
  }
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

/** What a card says: its drawing, its headline, the sentences under it, and the button that opens a page, if any. */
interface CardWords {
  readonly drawing: string
  readonly title: string
  readonly text?: string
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
  ongoing_charges: 'checkoutThanksWords',
  card_problem: 'checkoutThanksWords',
  other: 'checkoutThanksWords',
} as const satisfies Readonly<Record<CheckoutAnswer, WasdengineCheckoutQuestionKey>>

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
  return { drawing: heart, title: t('checkoutThanks'), text: t(THANKS[answer]) }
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
 * The five answers. The one on its way to the service has a spinner, and none does anything meanwhile.
 * @param props - the answer that was pressed, while it is on its way, what a press does, and the account copy.
 * @returns the buttons.
 */
function Answers({ sending, answer, t }: {
  readonly sending: CheckoutAnswer | undefined
  readonly answer: (answer: CheckoutAnswer) => void
  readonly t: Translate
}) {
  return (
    <div className={css.answers}>
      {CHECKOUT_ANSWERS.map(([id, words]) => (
        <button key={id} type="button" className={css.answer} aria-busy={sending === id || undefined}
          aria-disabled={sending === undefined ? undefined : true} onClick={() => { answer(id) }}>
          <span>{t(words)}</span>
          {sending === id && <IconLoadingOutlineRegular className={css.spinner} />}
        </button>
      ))}
    </div>
  )
}

/**
 * The field for the user's own words, over the way back to the answers and the button that sends them, as Enter does.
 * @param props - the words, whether they are on their way, the card's operations, and the account copy.
 * @returns the field and its two buttons.
 */
function OwnWords({ words, sending, edit, send, back, t }: {
  readonly words: string
  readonly sending: boolean
  readonly edit: (words: string) => void
  readonly send: () => void
  readonly back: () => void
  readonly t: Translate
}) {
  const sendOnEnter = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    if (words.trim() !== '') send()
  }, [send, words])
  const label = t('checkoutWords')
  return <>
    <textarea className={css.field} autoFocus rows={3} maxLength={CHECKOUT_WORDS_LIMIT} aria-label={label} placeholder={label}
      value={words} readOnly={sending} onChange={(event) => { edit(event.target.value) }} onKeyDown={sendOnEnter} />
    <div className={css.actions}>
      <Button variant="outline" size="sm" className={css.action} disabled={sending} onClick={back}>{t('checkoutBack')}</Button>
      <Button variant="primary" size="sm" className={css.action} aria-label={t('checkoutSend')} aria-busy={sending || undefined}
        disabled={sending || words.trim() === ''} onClick={send}>
        {sending ? <IconLoadingOutlineRegular className={css.spinner} /> : t('checkoutSend')}
      </Button>
    </div>
  </>
}

/**
 * Keep the keyboard on a card whose pressed button is gone with the step it belonged to, unless the user went on to
 * something else meanwhile.
 * @param step - what the card shows.
 * @returns the card's ref.
 */
function useCardFocus(step: CheckoutCard['step'] | undefined): (card: HTMLElement | null) => void {
  const element = useRef<HTMLElement | null>(null)
  const shown = useRef(step)
  useLayoutEffect(() => {
    const before = shown.current
    shown.current = step
    const { activeElement, body } = document
    if (before === undefined || step === undefined || before === step || (activeElement !== null && activeElement !== body)) return
    element.current?.focus({ preventScroll: true })
  }, [step])
  return useCallback((card) => { element.current = card }, [])
}

/**
 * Render the card in the wide sidebar, and its drawing as a button in the rail, where thanks have no room.
 * @param props - composed slot props.
 * @returns the card, the rail's button, or null.
 */
export function WasdengineCheckoutQuestion({
  wide, useMediaQuery, useCheckoutCard, answerCheckout, backToAnswers, closeCheckout, openSidebar, t,
}: WasdengineCheckoutQuestionProps): ReactNode {
  const titleId = useId()
  const textId = useId()
  const short = useMediaQuery(SHORT_WINDOW)
  const card = useCheckoutCard(current => current)
  const cardRef = useCardFocus(card?.step)
  // The rail and the way back to the answers leave the user's own words as they are.
  const [words, setWords] = useState('')
  const visit = card?.question.visit
  useEffect(() => { setWords('') }, [visit])
  const says = cardWords(card, t)
  const thanks = card?.step === 'next' && says?.button === undefined
  useEffect(() => {
    if (!thanks) return undefined
    const timer = window.setTimeout(closeCheckout, CHECKOUT_THANKS_MS)
    return () => { window.clearTimeout(timer) }
  }, [closeCheckout, thanks])
  const sendWords = useCallback((): void => { answerCheckout('other', words) }, [answerCheckout, words])
  const url = says?.button?.offer.url
  const openPage = useCallback((): void => { window.open(url, '_blank', 'noopener,noreferrer') }, [url])
  if (card === null || says === undefined) return null
  const { drawing, title, text, button } = says
  if (!wide) {
    if (thanks) return null
    return (
      <Tooltip label={text === undefined ? title : `${title}\n${text}`} delayMs={500} maxWidth={TOOLTIP_WIDTH}>
        <button type="button" className={cardCss.railUse} aria-label={title} onClick={openSidebar} data-wasdengine-checkout={card.step}>
          <img className={cardCss.railDrawing} src={drawing} alt="" draggable={false} />
        </button>
      </Tooltip>
    )
  }
  const sending = card.step !== 'next' && card.request === 'running'
  const failed = card.step !== 'next' && card.request === 'failed'
  const terms = button === undefined ? '' : proOfferTerms(button.offer, t)
  return (
    <div ref={cardRef} className={`${cardCss.card} ${css.card}`} role="group" tabIndex={-1} aria-labelledby={titleId}
      aria-describedby={text === undefined ? undefined : textId} data-wasdengine-checkout={card.step}>
      <div className={cardCss.header}>
        {/* An image of its own for each drawing, so the question's never stands over what an answer leads to. */}
        <img key={drawing} className={cardCss.drawing} src={drawing} alt="" draggable={false} />
        <div className={cardCss.heading}><span id={titleId} className={cardCss.title}>{title}</span></div>
        <button type="button" className={cardCss.close} aria-label={t('close')} onClick={closeCheckout}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      {text !== undefined && <p id={textId} className={short && card.step === 'ask' ? cardCss.visuallyHidden : cardCss.text}>{text}</p>}
      {card.step === 'ask' && <Answers sending={sending ? card.answer : undefined} answer={answerCheckout} t={t} />}
      {card.step === 'words' && <OwnWords words={words} sending={sending} edit={setWords} send={sendWords} back={backToAnswers} t={t} />}
      {failed && <p className={css.failed} role="alert">{t('checkoutFailed')}</p>}
      {button !== undefined && (
        <Tooltip label={terms} delayMs={500} maxWidth={TOOLTIP_WIDTH} disabled={terms === text}>
          <Button variant="primary" size="sm" className={cardCss.use} onClick={openPage}>{button.label}</Button>
        </Tooltip>
      )}
    </div>
  )
}
