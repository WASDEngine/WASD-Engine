/**
 * WASD Engine's copy for the question at the sidebar foot why an account cancelled its plan (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes), which upstream's `settings.account` dictionaries do not have: the
 * question with its answers, and what the field for the user's own words asks for after three of them. The words that every
 * question's card has are in `wasdengine-question-card.ts`. The website asks the same as a plan is cancelled there, and on
 * the page that Stripe's links back to (`cancellations.py` in the backend).
 */

/** English messages; every language has the same keys. */
const en = {
  cancelQuestionTitle: 'Why did you cancel?',
  cancelQuestionText: 'Your answer helps us make WASD Engine better.',
  cancelQuestionOneMonth: 'Just wanted to try it for a month',
  cancelQuestionTooExpensive: 'Too expensive',
  cancelQuestionNotUsing: 'Not using it enough',
  cancelQuestionRunsOut: 'AI usage runs out too fast',
  cancelQuestionQuality: "Results weren't good enough",
  cancelQuestionMissing: 'Missing something I need',
  cancelQuestionOther: 'Something else',
  cancelQuestionQualityWords: 'What went wrong?',
  cancelQuestionMissingWords: "What's missing?",
  cancelQuestionOtherWords: "What's the reason?",
} as const

/** Keys of the cancel question's messages. */
export type WasdengineCancelQuestionKey = keyof typeof en
type Messages = Readonly<Record<WasdengineCancelQuestionKey, string>>

/** The cancel question's messages, by language; English covers a language without its own. */
export const WASDENGINE_CANCEL_QUESTION_MESSAGES: { readonly en: Messages; readonly [language: string]: Messages | undefined } = {
  en,
  zh: {
    cancelQuestionTitle: '你为什么取消？',
    cancelQuestionText: '你的回答能帮助我们改进 WASD Engine。',
    cancelQuestionOneMonth: '只想试用一个月',
    cancelQuestionTooExpensive: '太贵了',
    cancelQuestionNotUsing: '用得不多',
    cancelQuestionRunsOut: 'AI 用量消耗得太快',
    cancelQuestionQuality: '效果不够好',
    cancelQuestionMissing: '缺少我需要的功能',
    cancelQuestionOther: '其他原因',
    cancelQuestionQualityWords: '哪里不够好？',
    cancelQuestionMissingWords: '缺少什么？',
    cancelQuestionOtherWords: '是什么原因？',
  },
  ja: {
    cancelQuestionTitle: '解約の理由を教えてください',
    cancelQuestionText: 'いただいた回答は WASD Engine の改善に役立てます。',
    cancelQuestionOneMonth: '1 か月だけ試したかった',
    cancelQuestionTooExpensive: '高すぎる',
    cancelQuestionNotUsing: 'あまり使っていない',
    cancelQuestionRunsOut: 'AI 使用量がすぐになくなる',
    cancelQuestionQuality: '仕上がりに満足できなかった',
    cancelQuestionMissing: '必要な機能がない',
    cancelQuestionOther: 'その他',
    cancelQuestionQualityWords: 'どこがよくありませんでしたか？',
    cancelQuestionMissingWords: '何が足りませんか？',
    cancelQuestionOtherWords: '理由を教えてください',
  },
  es: {
    cancelQuestionTitle: '¿Por qué cancelaste?',
    cancelQuestionText: 'Tu respuesta nos ayuda a mejorar WASD Engine.',
    cancelQuestionOneMonth: 'Solo quería probarlo un mes',
    cancelQuestionTooExpensive: 'Es demasiado caro',
    cancelQuestionNotUsing: 'No lo uso lo suficiente',
    cancelQuestionRunsOut: 'El uso de IA se acaba muy rápido',
    cancelQuestionQuality: 'Los resultados no eran buenos',
    cancelQuestionMissing: 'Falta algo que necesito',
    cancelQuestionOther: 'Otro motivo',
    cancelQuestionQualityWords: '¿Qué salió mal?',
    cancelQuestionMissingWords: '¿Qué falta?',
    cancelQuestionOtherWords: '¿Cuál es el motivo?',
  },
  fr: {
    cancelQuestionTitle: 'Pourquoi avoir résilié ?',
    cancelQuestionText: 'Votre réponse nous aide à améliorer WASD Engine.',
    cancelQuestionOneMonth: "Je voulais juste l'essayer un mois",
    cancelQuestionTooExpensive: "C'est trop cher",
    cancelQuestionNotUsing: "Je ne l'utilise pas assez",
    cancelQuestionRunsOut: "L'utilisation d'IA s'épuise trop vite",
    cancelQuestionQuality: 'Les résultats étaient décevants',
    cancelQuestionMissing: 'Il me manque quelque chose',
    cancelQuestionOther: 'Autre chose',
    cancelQuestionQualityWords: "Qu'est-ce qui n'allait pas ?",
    cancelQuestionMissingWords: "Qu'est-ce qui manque ?",
    cancelQuestionOtherWords: 'Quelle est la raison ?',
  },
  de: {
    cancelQuestionTitle: 'Warum die Kündigung?',
    cancelQuestionText: 'Ihre Antwort hilft uns, WASD Engine zu verbessern.',
    cancelQuestionOneMonth: 'Ich wollte es nur einen Monat testen',
    cancelQuestionTooExpensive: 'Zu teuer',
    cancelQuestionNotUsing: 'Ich nutze es zu selten',
    cancelQuestionRunsOut: 'Die KI-Nutzung ist zu schnell weg',
    cancelQuestionQuality: 'Ergebnisse nicht gut genug',
    cancelQuestionMissing: 'Mir fehlt etwas, das ich brauche',
    cancelQuestionOther: 'Etwas anderes',
    cancelQuestionQualityWords: 'Was war nicht gut?',
    cancelQuestionMissingWords: 'Was fehlt Ihnen?',
    cancelQuestionOtherWords: 'Was ist der Grund?',
  },
  ru: {
    cancelQuestionTitle: 'Почему вы отменили подписку?',
    cancelQuestionText: 'Ваш ответ поможет нам улучшить WASD Engine.',
    cancelQuestionOneMonth: 'Хотелось попробовать месяц',
    cancelQuestionTooExpensive: 'Слишком дорого',
    cancelQuestionNotUsing: 'Редко пользуюсь',
    cancelQuestionRunsOut: 'Лимит ИИ быстро заканчивается',
    cancelQuestionQuality: 'Результаты недостаточно хорошие',
    cancelQuestionMissing: 'Не хватает того, что мне нужно',
    cancelQuestionOther: 'Другая причина',
    cancelQuestionQualityWords: 'Что было не так?',
    cancelQuestionMissingWords: 'Чего не хватает?',
    cancelQuestionOtherWords: 'В чем причина?',
  },
  pt: {
    cancelQuestionTitle: 'Por que você cancelou?',
    cancelQuestionText: 'Sua resposta nos ajuda a melhorar o WASD Engine.',
    cancelQuestionOneMonth: 'Só queria testar por um mês',
    cancelQuestionTooExpensive: 'Caro demais',
    cancelQuestionNotUsing: 'Não uso o suficiente',
    cancelQuestionRunsOut: 'O uso de IA acaba rápido demais',
    cancelQuestionQuality: 'Os resultados não foram bons',
    cancelQuestionMissing: 'Falta algo de que preciso',
    cancelQuestionOther: 'Outro motivo',
    cancelQuestionQualityWords: 'O que deu errado?',
    cancelQuestionMissingWords: 'O que está faltando?',
    cancelQuestionOtherWords: 'Qual é o motivo?',
  },
}
