/**
 * WASD Engine's question at the sidebar foot why an account cancelled its plan (fork-owned; `wasdengine/FORK.md` lists
 * the fork changes). The account service asks it once for each cancellation, of an account that cancelled on Stripe's page
 * and was not asked by the website, which asks the same. The questions' card (`wasdengine-question-card.tsx`) has seven
 * answers; what was not good enough, what is missing, and something else ask for a few words first, which the user may
 * leave out, and every answer is thanked for. The card for taking the plan up again stands under it
 * (`wasdengine-resubscribe.tsx`), so the question leads nowhere else.
 */
import type { ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {
  AccountCancelAnswer, AccountCancelFollowUp, AccountCancellationId, AccountCancelQuestion,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AccountSnapshot } from './AccountSection.tsx'
import heart from './assets/wasdengine-promotion-heart.svg'
import bubble from './assets/wasdengine-question.svg'
import type { WasdengineCancelQuestionKey } from './locales/wasdengine-cancel-question.ts'
import {
  createAccountQuestion, QuestionCardView, type AccountQuestion, type QuestionAnswers, type QuestionCard, type QuestionWords,
} from './wasdengine-question-card.tsx'

/** An answer that the user gives; closing the question is none. */
export type CancelAnswer = Exclude<AccountCancelAnswer, 'closed'>

/** The answers in the order they are asked in, with their words. */
export const CANCEL_ANSWERS = [
  ['one_month', 'cancelQuestionOneMonth'],
  ['too_expensive', 'cancelQuestionTooExpensive'],
  ['not_using', 'cancelQuestionNotUsing'],
  ['runs_out', 'cancelQuestionRunsOut'],
  ['quality', 'cancelQuestionQuality'],
  ['missing', 'cancelQuestionMissing'],
  ['other', 'cancelQuestionOther'],
] as const satisfies QuestionAnswers<CancelAnswer>

/**
 * The windows without room for the whole card, the one under it for taking the plan up again, and the AI usage row. The
 * app's own window opens 820 pixels high, where they fit once the card is dense.
 */
const SHORT_WINDOW = '(max-height: 900px)'

/** What the field asks for, after the answers that ask for a few words. */
const PROMPTS: Readonly<Partial<Record<CancelAnswer, WasdengineCancelQuestionKey>>> = {
  quality: 'cancelQuestionQualityWords',
  missing: 'cancelQuestionMissingWords',
}

/** @param answer - the user's answer. @returns whether it asks for a few words. */
function asksForWords(answer: CancelAnswer): boolean {
  return answer === 'other' || PROMPTS[answer] !== undefined
}

/** The question that the card asks, or the thanks for an answer. */
export type CancelCard = QuestionCard<AccountCancelQuestion, CancelAnswer, AccountCancelFollowUp>

/** The one card of a window that asks why the account cancelled its plan. */
export type CancelQuestion = AccountQuestion<AccountCancelQuestion, CancelAnswer, AccountCancelFollowUp>

/**
 * @param account - the account settings plugin's account stream.
 * @param send - send an answer to the account service, with the user's own words or none, then read the balance again;
 * returns what became of it, or null when the account is absent or changed.
 * @returns the card, which asks nothing until it follows the account.
 */
export function createCancelQuestion(
  account: HostObservable<AccountSnapshot>,
  send: (cancellation: AccountCancellationId, answer: AccountCancelAnswer, words: string) => Promise<AccountCancelFollowUp | null>,
): CancelQuestion {
  return createAccountQuestion(account, {
    asked: allowance => allowance.cancelQuestion,
    id: question => question.cancellation,
    // Without words, the answer still says why.
    asksForWords: (answer: CancelAnswer, words) => words === undefined && asksForWords(answer),
    // Thanks close by themselves.
    done: () => false,
    send,
    settled: () => {},
  })
}

/** The card's state, and what the user does with it. */
export interface WasdengineCancelQuestionInjected {
  readonly hooks: { readonly cancelCard: HostObservable<CancelCard | null> }
  /** Send an answer, with what the field held; one that asks for a few words shows the field first. */
  readonly answerCancel: (answer: CancelAnswer, words?: string) => void
  /** Go back from the field to the answers. */
  readonly backToAnswers: () => void
  /** Close the card. */
  readonly closeCancel: () => void
  /** Open the sidebar from the collapsed rail, where the card has no room. */
  readonly openSidebar: () => void
}

/** Props of {@link WasdengineCancelQuestion}: the sidebar foot's column state, the card, and the account copy. */
export type WasdengineCancelQuestionProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineCancelQuestionInjected>

/** @param card - what the card shows. @param t - the account copy. @returns the card's words. */
function cardWords({ step }: CancelCard, t: WasdengineCancelQuestionProps['t']): QuestionWords {
  switch (step) {
    case 'ask': return { drawing: bubble, title: t('cancelQuestionTitle'), text: t('cancelQuestionText') }
    // The field says what to write instead.
    case 'words': return { drawing: bubble, title: t('cancelQuestionTitle') }
    case 'next': return { drawing: heart, title: t('questionThanks'), text: t('questionThanksWords') }
    default: return assertNever(step, 'CancelCard.step')
  }
}

/**
 * Render the card in the wide sidebar, and its drawing as a button in the rail, where thanks have no room.
 * @param props - composed slot props.
 * @returns the card, the rail's button, or null.
 */
export function WasdengineCancelQuestion({
  wide, useMediaQuery, useCancelCard, answerCancel, backToAnswers, closeCancel, openSidebar, t,
}: WasdengineCancelQuestionProps): ReactNode {
  const short = useMediaQuery(SHORT_WINDOW)
  const card = useCancelCard(current => current)
  if (card === null) return null
  const prompt = card.step === 'words' ? PROMPTS[card.answer] : undefined
  return (
    <QuestionCardView key={card.question.cancellation} wide={wide} short={short} card={card} says={cardWords(card, t)}
      answers={CANCEL_ANSWERS} prompt={{ label: t(prompt ?? 'cancelQuestionOtherWords'), optional: true }}
      thanks={card.step === 'next'} answer={answerCancel} back={backToAnswers} close={closeCancel}
      openSidebar={openSidebar} t={t} />
  )
}
