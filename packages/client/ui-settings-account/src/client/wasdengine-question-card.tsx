/**
 * The card at the sidebar foot that asks an account one of WASD Engine's questions (fork-owned; `wasdengine/FORK.md`
 * lists the fork changes): what stopped it at a checkout (`wasdengine-checkout-question.tsx`), or why it cancelled its
 * plan (`wasdengine-cancel-question.tsx`). The account service asks each question once, with the balance read. The card
 * has the promotion card's place and look, the answers one under the other, and, for the answers that ask for it, a field
 * for the user's own words; what an answer leads to takes their place, and thanks close by themselves. Closing the
 * question counts as an answer, so it does not come back. An answer that does not reach the service can be sent again.
 * While the card shows, the promotion card waits. In the collapsed rail the card is its drawing alone, as a button that
 * opens the sidebar.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  Button, IconCloseOutlineRegular, IconLoadingOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountAllowance, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { accountId, signedInAllowance } from './wasdengine-allowance.tsx'
import type { WasdengineAccountKey } from './wasdengine-copy.ts'
import { TOOLTIP_WIDTH } from './wasdengine-promotion-card.tsx'
import cardCss from './wasdengine-promotion-card.module.css'
import css from './wasdengine-question-card.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/** The most characters of the user's own words that the account service keeps. */
export const QUESTION_WORDS_LIMIT = 500

/** How long the card that thanks the user stays, unless the user closes it before. */
export const QUESTION_THANKS_MS = 6_000

/** What a question's card shows: the answers, the field for the user's own words, or what an answer led to. */
export interface QuestionStep {
  readonly step: 'ask' | 'words' | 'next'
}

/** The request that carries an answer: not made yet, running, or failed. */
export type QuestionRequest = 'none' | 'running' | 'failed'

/** A question that the card asks, or what an answer led to. */
export type QuestionCard<Question, Answer extends string, FollowUp> = {
  /** The account that was asked; undefined while its profile was not read. */
  readonly account: AccountUserId | undefined
  readonly question: Question
} & (
  | {
    readonly step: 'ask'
    /** The answer that is on its way to the service, or did not reach it; undefined before the first. */
    readonly answer?: Answer
    readonly request: QuestionRequest
  }
  | {
    readonly step: 'words'
    /** The answer that the field's words go with. */
    readonly answer: Answer
    readonly request: QuestionRequest
  }
  | { readonly step: 'next'; readonly answer: Answer; readonly followUp: FollowUp })

/** One of the questions: how a balance read brings it, and where its answers go. */
export interface QuestionKind<Question, Id, Answer extends string, FollowUp> {
  /**
   * @param allowance - what the last balance read brought.
   * @returns the question that it asks, if any.
   */
  readonly asked: (allowance: AccountAllowance) => Question | undefined
  /**
   * @param question - a question of this kind.
   * @returns what tells it from the others, which an answer names.
   */
  readonly id: (question: Question) => Id
  /**
   * @param answer - the user's answer.
   * @param words - what the field held; undefined for an answer that was pressed.
   * @returns whether to show the field for the user's own words before the answer goes to the service.
   */
  readonly asksForWords: (answer: Answer, words: string | undefined) => boolean
  /**
   * @param allowance - what a balance read brought while the card shows what an answer led to.
   * @returns whether that is done, so the card goes.
   */
  readonly done: (allowance: AccountAllowance) => boolean
  /**
   * Send an answer to the account service, then read the balance again.
   * @param id - the question's id.
   * @param answer - the user's answer, or that the user closed the question.
   * @param words - the user's own words, or none.
   * @returns what to show next, or null when the account is absent or changed.
   */
  readonly send: (id: Id, answer: Answer | 'closed', words: string) => Promise<FollowUp | null>
  /** Called once the user answered or closed the question. */
  readonly settled: () => void
}

/** The one card of a window that asks a kind of question. */
export interface AccountQuestion<Question, Answer extends string, FollowUp> {
  /** What the card shows; null while there is nothing to ask. */
  readonly card: HostObservable<QuestionCard<Question, Answer, FollowUp> | null>
  /**
   * Send an answer, and show what it leads to; does nothing while another is on its way. An answer that asks for the
   * user's own words shows the field for them first.
   * @param answer - the user's answer.
   * @param words - what the field held; absent for an answer that was pressed.
   */
  readonly answer: (answer: Answer, words?: string) => Promise<void>
  /** Go back from the field to the answers, unless the words are on their way. */
  readonly back: () => void
  /** Close the card; a question that has no answer yet counts as closed by the user, and does not come back. */
  readonly close: () => void
  /**
   * Follow the account: ask what the last balance read brought, and take the card down once the account signs out or
   * changes, the service no longer asks, unless the user writes their own words, or what an answer led to is done.
   * @returns the disposer, which also takes the card down.
   */
  readonly follow: () => () => void
}

/**
 * @param account - the account settings plugin's account stream.
 * @param kind - the kind of question.
 * @returns the card, which asks nothing until it follows the account.
 */
export function createAccountQuestion<Question, Id, Answer extends string, FollowUp extends { readonly outcome: 'kept' | 'gone' }>(
  account: HostObservable<AccountSnapshot>, kind: QuestionKind<Question, Id, Answer, FollowUp>,
): AccountQuestion<Question, Answer, FollowUp> {
  type Card = QuestionCard<Question, Answer, FollowUp>
  const card = createSnapshotStore<Card | null>(null)
  /** The questions that were answered or closed here, which a balance read that began before may still ask. */
  const settled = new Set<Id>()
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
    // While the balance loads, and after a failed read, the card stays as it is; so does one whose answer is on its way,
    // and one that the user writes in, whose words the service still takes or answers that there is nothing to ask.
    if (allowance === undefined || shown?.step === 'words'
      || (shown !== null && shown.step !== 'next' && shown.request === 'running')) return
    if (shown?.step === 'next') {
      if (kind.done(allowance)) card.set(null)
      return
    }
    const question = kind.asked(allowance)
    if (question === undefined || settled.has(kind.id(question))) {
      if (shown !== null) card.set(null)
    } else if (shown === null || kind.id(shown.question) !== kind.id(question)) {
      card.set({ account: id, question, step: 'ask', request: 'none' })
    }
  }
  const settle = (question: Question): void => {
    settled.add(kind.id(question))
    kind.settled()
  }
  return {
    card,
    answer: async (answer, words) => {
      const shown = card.getSnapshot()
      if (shown === null || shown.step === 'next' || shown.request === 'running') return
      const { account: asked, question } = shown
      if (kind.asksForWords(answer, words)) {
        card.set({ account: asked, question, step: 'words', answer, request: 'none' })
        return
      }
      const running: Card = { account: asked, question, step: shown.step, answer, request: 'running' }
      card.set(running)
      const followUp = await kind.send(kind.id(question), answer, (words ?? '').trim()).catch(() => 'failed' as const)
      // A card that closed meanwhile has shown all it will.
      if (card.getSnapshot() !== running) return
      if (followUp === 'failed') {
        card.set({ account: asked, question, step: shown.step, answer, request: 'failed' })
        return
      }
      if (followUp !== null) settle(question)
      card.set(followUp === null || followUp.outcome === 'gone' ? null : { account: asked, question, step: 'next', answer, followUp })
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
      settle(shown.question)
      // An answer that is on its way counts instead. The service asks again at another start unless it hears of this.
      if (shown.request !== 'running') void kind.send(kind.id(shown.question), 'closed', '').catch(() => undefined)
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
 * What the other cards at the sidebar foot read of the questions' cards, of which one shows at a time.
 * @param cards - the questions' cards.
 * @returns the step of the card that shows, or null while none does.
 */
export function shownQuestion(...cards: readonly HostObservable<QuestionStep | null>[]): HostObservable<QuestionStep | null> {
  return {
    getSnapshot: () => cards.reduce<QuestionStep | null>((shown, card) => shown ?? card.getSnapshot(), null),
    subscribe: (listener) => {
      const unfollow = cards.map(card => card.subscribe(listener))
      return () => { for (const stop of unfollow) stop() }
    },
  }
}

/** A page that an answer leads to, which opens in the browser. */
export interface QuestionPage {
  /** What the button that opens it says. */
  readonly label: string
  /** The terms of what it sells, which the button's tooltip says unless the card's own sentences do. */
  readonly terms: string
  readonly url: string
}

/** What a question's card says: its drawing, its headline, the sentences under it, and the page to go on to. */
export interface QuestionWords {
  readonly drawing: string
  readonly title: string
  /** Absent while the field for the user's own words says what to write instead. */
  readonly text?: string
  /** Absent unless an answer leads to one. */
  readonly page?: QuestionPage
}

/** The answers in the order they are asked in, with their words. */
export type QuestionAnswers<Answer extends string> = readonly (readonly [Answer, WasdengineAccountKey])[]

/**
 * The answers. The one on its way to the service has a spinner, and none does anything meanwhile.
 * @param props - the answers, the one that was pressed, while it is on its way, what a press does, and the account copy.
 * @returns the buttons.
 */
function Answers<Answer extends string>({ answers, sending, answer, t }: {
  readonly answers: QuestionAnswers<Answer>
  readonly sending: Answer | undefined
  readonly answer: (answer: Answer) => void
  readonly t: Translate
}) {
  return (
    <div className={css.answers}>
      {answers.map(([id, words]) => (
        <button key={id} type="button" className={css.answer} aria-busy={sending === id || undefined}
          aria-disabled={sending === undefined ? undefined : true} onClick={() => { answer(id) }}>
          <span>{t(words)}</span>
          {sending === id && <IconLoadingOutlineRegular className={css.spinner} />}
        </button>
      ))}
    </div>
  )
}

/** What the field for the user's own words asks for, and whether it may stay empty. */
export interface QuestionPrompt {
  readonly label: string
  readonly optional: boolean
}

/**
 * The field for the user's own words, over the way back to the answers and the button that sends them, as Enter does.
 * @param props - what the field asks for, the words, whether they are on their way, the card's operations, and the
 * account copy.
 * @returns the field and its two buttons.
 */
function OwnWords({ prompt: { label, optional }, words, sending, edit, send, back, t }: {
  readonly prompt: QuestionPrompt
  readonly words: string
  readonly sending: boolean
  readonly edit: (words: string) => void
  readonly send: () => void
  readonly back: () => void
  readonly t: Translate
}) {
  const sendable = optional || words.trim() !== ''
  const sendOnEnter = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    if (sendable) send()
  }, [send, sendable])
  return <>
    <textarea className={css.field} autoFocus rows={3} maxLength={QUESTION_WORDS_LIMIT} aria-label={label} placeholder={label}
      value={words} readOnly={sending} onChange={(event) => { edit(event.target.value) }} onKeyDown={sendOnEnter} />
    <div className={css.actions}>
      <Button variant="outline" size="sm" className={css.action} disabled={sending} onClick={back}>{t('questionBack')}</Button>
      <Button variant="primary" size="sm" className={css.action} aria-label={t('questionSend')} aria-busy={sending || undefined}
        disabled={sending || !sendable} onClick={send}>
        {sending ? <IconLoadingOutlineRegular className={css.spinner} /> : t('questionSend')}
      </Button>
    </div>
  </>
}

/** @param props - the page, and whether the card says its terms already. @returns the button that opens it in the browser. */
function PageButton({ page: { label, terms, url }, said }: { readonly page: QuestionPage; readonly said: boolean }) {
  const open = useCallback((): void => { window.open(url, '_blank', 'noopener,noreferrer') }, [url])
  return (
    <Tooltip label={terms} delayMs={500} maxWidth={TOOLTIP_WIDTH} disabled={said}>
      <Button variant="primary" size="sm" className={cardCss.use} onClick={open}>{label}</Button>
    </Tooltip>
  )
}

/**
 * Keep the keyboard on a card whose pressed button is gone with the step it belonged to, unless the user went on to
 * something else meanwhile.
 * @param step - what the card shows.
 * @returns the card's ref.
 */
function useCardFocus(step: QuestionStep['step']): (card: HTMLElement | null) => void {
  const element = useRef<HTMLElement | null>(null)
  const shown = useRef(step)
  useLayoutEffect(() => {
    const before = shown.current
    shown.current = step
    const { activeElement, body } = document
    if (before === step || (activeElement !== null && activeElement !== body)) return
    element.current?.focus({ preventScroll: true })
  }, [step])
  return useCallback((card) => { element.current = card }, [])
}

/** What the user does with a question's card, which its slot entry injects. */
export interface QuestionActions<Answer extends string> {
  /** Send an answer, with what the field held; one that asks for the user's own words shows the field first. */
  readonly answer: (answer: Answer, words?: string) => void
  /** Go back from the field to the answers. */
  readonly back: () => void
  /** Close the card. */
  readonly close: () => void
  /** Open the sidebar from the collapsed rail, where the card has no room. */
  readonly openSidebar: () => void
}

/** Props of {@link QuestionCardView}. */
export interface QuestionCardViewProps<Answer extends string> extends QuestionActions<Answer> {
  /** Whether the sidebar is wide, or else the rail. */
  readonly wide: boolean
  /** Whether the window is so short that the card is denser, with the sentence under the question left to assistive technology. */
  readonly short: boolean
  /** What the card shows. */
  readonly card: QuestionCard<unknown, Answer, unknown>
  /** What it says. */
  readonly says: QuestionWords
  readonly answers: QuestionAnswers<Answer>
  /** What the field for the user's own words asks for. */
  readonly prompt: QuestionPrompt
  /** Whether the card only thanks the user, so it closes by itself. */
  readonly thanks: boolean
  readonly t: Translate
}

/**
 * Render a question's card in the wide sidebar, and its drawing as a button in the rail, where thanks have no room. Key
 * it by the question, so that another question starts with an empty field.
 * @param props - what the card shows and says, what the user does with it, and the account copy.
 * @returns the card, the rail's button, or null.
 */
export function QuestionCardView<Answer extends string>({
  wide, short, card, says: { drawing, title, text, page }, answers, prompt, thanks, answer, back, close, openSidebar, t,
}: QuestionCardViewProps<Answer>): ReactNode {
  const titleId = useId()
  const textId = useId()
  const cardRef = useCardFocus(card.step)
  // The rail and the way back to the answers leave the user's own words as they are.
  const [words, setWords] = useState('')
  const pressed = card.step === 'words' ? card.answer : undefined
  const send = useCallback((): void => { if (pressed !== undefined) answer(pressed, words) }, [answer, pressed, words])
  useEffect(() => {
    if (!thanks) return undefined
    const timer = window.setTimeout(close, QUESTION_THANKS_MS)
    return () => { window.clearTimeout(timer) }
  }, [close, thanks])
  if (!wide) {
    if (thanks) return null
    return (
      <Tooltip label={text === undefined ? title : `${title}\n${text}`} delayMs={500} maxWidth={TOOLTIP_WIDTH}>
        <button type="button" className={cardCss.railUse} aria-label={title} onClick={openSidebar} data-wasdengine-question={card.step}>
          <img className={cardCss.railDrawing} src={drawing} alt="" draggable={false} />
        </button>
      </Tooltip>
    )
  }
  const sending = card.step !== 'next' && card.request === 'running'
  const failed = card.step !== 'next' && card.request === 'failed'
  return (
    <div ref={cardRef} className={`${cardCss.card} ${css.card}${short ? ` ${css.dense}` : ''}`} role="group" tabIndex={-1} aria-labelledby={titleId}
      aria-describedby={text === undefined ? undefined : textId} data-wasdengine-question={card.step}>
      <div className={cardCss.header}>
        {/* An image of its own for each drawing, so the question's never stands over what an answer leads to. */}
        <img key={drawing} className={cardCss.drawing} src={drawing} alt="" draggable={false} />
        <div className={cardCss.heading}><span id={titleId} className={cardCss.title}>{title}</span></div>
        <button type="button" className={cardCss.close} aria-label={t('close')} onClick={close}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      {text !== undefined && <p id={textId} className={short && card.step === 'ask' ? cardCss.visuallyHidden : cardCss.text}>{text}</p>}
      {card.step === 'ask' && <Answers answers={answers} sending={sending ? card.answer : undefined} answer={answer} t={t} />}
      {card.step === 'words' && <OwnWords prompt={prompt} words={words} sending={sending} edit={setWords} send={send} back={back} t={t} />}
      {failed && <p className={css.failed} role="alert">{t('questionFailed')}</p>}
      {page !== undefined && <PageButton page={page} said={page.terms === text} />}
    </div>
  )
}
