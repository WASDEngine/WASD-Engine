// @vitest-environment jsdom
/**
 * What WASD Engine's questions at the sidebar foot share (fork-owned drift spec; `wasdengine/FORK.md` lists the fork
 * changes): the other cards read which step of a question shows, whichever question it is, and every language has the
 * shared words. The cards themselves are tested with each question (`wasdengine-checkout-question.client.spec.tsx`,
 * `wasdengine-cancel-question.client.spec.tsx`).
 */
import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { WASDENGINE_QUESTION_CARD_MESSAGES } from '../src/client/locales/wasdengine-question-card.ts'
import { shownQuestion, type QuestionStep } from '../src/client/wasdengine-question-card.tsx'

describe('WASD Engine question card', () => {
  it('tells the other cards which step shows, of whichever question', () => {
    const checkout = createSnapshotStore<QuestionStep | null>(null)
    const cancel = createSnapshotStore<QuestionStep | null>(null)
    const shown = shownQuestion(checkout, cancel)
    const changed = vi.fn()
    const unfollow = shown.subscribe(changed)
    expect(shown.getSnapshot()).toBeNull()
    const asking: QuestionStep = { step: 'ask' }
    cancel.set(asking)
    // The same object each time, so that a hook which reads it renders once per change.
    expect([shown.getSnapshot(), shown.getSnapshot()]).toEqual([asking, asking])
    expect(shown.getSnapshot()).toBe(asking)
    const words: QuestionStep = { step: 'words' }
    checkout.set(words)
    expect(shown.getSnapshot()).toBe(words)
    checkout.set(null)
    expect(shown.getSnapshot()).toBe(asking)
    expect(changed).toHaveBeenCalledTimes(3)
    unfollow()
    checkout.set(words)
    cancel.set(null)
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it.each(['zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])('has the shared messages in %s', (language) => {
    const own = WASDENGINE_QUESTION_CARD_MESSAGES[language]!
    expect(Object.keys(own)).toEqual(Object.keys(WASDENGINE_QUESTION_CARD_MESSAGES.en))
    for (const [key, message] of Object.entries(own)) {
      expect(message, key).not.toBe(WASDENGINE_QUESTION_CARD_MESSAGES.en[key as keyof typeof own])
      expect(message, key).not.toMatch(/[$¥{}’]/u)
    }
  })
})
