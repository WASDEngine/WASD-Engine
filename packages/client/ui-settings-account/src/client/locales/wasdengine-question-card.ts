/**
 * WASD Engine's copy that the cards of its questions at the sidebar foot share (fork-owned; `wasdengine/FORK.md` lists the
 * fork changes), which upstream's `settings.account` dictionaries do not have: the buttons of the field for the user's own
 * words, that an answer did not arrive, and thanks.
 */

/** English messages; every language has the same keys. */
const en = {
  questionBack: 'Back',
  questionSend: 'Send',
  questionFailed: "Your answer didn't reach us. Try again.",
  questionThanks: 'Thanks for telling us',
  questionThanksWords: 'We read every answer.',
} as const

/** Keys of the messages that the questions' cards share. */
export type WasdengineQuestionCardKey = keyof typeof en
type Messages = Readonly<Record<WasdengineQuestionCardKey, string>>

/** The messages that the questions' cards share, by language; English covers a language without its own. */
export const WASDENGINE_QUESTION_CARD_MESSAGES: { readonly en: Messages; readonly [language: string]: Messages | undefined } = {
  en,
  zh: {
    questionBack: '返回',
    questionSend: '发送',
    questionFailed: '回答未能送达，请重试。',
    questionThanks: '谢谢你告诉我们',
    questionThanksWords: '每一条回答我们都会看。',
  },
  ja: {
    questionBack: '戻る',
    questionSend: '送信',
    questionFailed: '回答を送信できませんでした。もう一度お試しください。',
    questionThanks: '教えていただきありがとうございます',
    questionThanksWords: 'いただいた回答はすべて読んでいます。',
  },
  es: {
    questionBack: 'Atrás',
    questionSend: 'Enviar',
    questionFailed: 'Tu respuesta no nos llegó. Inténtalo de nuevo.',
    questionThanks: 'Gracias por contárnoslo',
    questionThanksWords: 'Leemos todas las respuestas.',
  },
  fr: {
    questionBack: 'Retour',
    questionSend: 'Envoyer',
    questionFailed: 'Votre réponse ne nous est pas parvenue. Réessayez.',
    questionThanks: "Merci de nous l'avoir dit",
    questionThanksWords: 'Nous lisons toutes les réponses.',
  },
  de: {
    questionBack: 'Zurück',
    questionSend: 'Senden',
    questionFailed: 'Ihre Antwort kam nicht an. Versuchen Sie es erneut.',
    questionThanks: 'Danke für Ihre Antwort',
    questionThanksWords: 'Wir lesen jede Antwort.',
  },
  ru: {
    questionBack: 'Назад',
    questionSend: 'Отправить',
    questionFailed: 'Ваш ответ не дошел до нас. Попробуйте еще раз.',
    questionThanks: 'Спасибо за ответ',
    questionThanksWords: 'Мы читаем каждый ответ.',
  },
  pt: {
    questionBack: 'Voltar',
    questionSend: 'Enviar',
    questionFailed: 'Sua resposta não chegou até nós. Tente novamente.',
    questionThanks: 'Agradecemos a resposta',
    questionThanksWords: 'Lemos todas as respostas.',
  },
}
