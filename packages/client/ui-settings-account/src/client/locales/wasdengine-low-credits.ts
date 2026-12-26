/**
 * WASD Engine's copy for the card at the sidebar foot that offers Pro once a Free account's AI usage runs low (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes), which upstream's `settings.account` dictionaries do not have: how much of
 * the free AI usage is left, and that Pro gives more every month, before the offer's terms. `{percent}` is a formatted
 * percent, 1% beside "less than", and `{terms}` a sentence or two in the words of the Pro offer.
 */

/** English messages; every language has the same keys. */
const en = {
  lowCreditsTitle: '{percent} of your free AI usage is left',
  lowCreditsTitleUnderOnePercent: 'Less than {percent} of your free AI usage is left',
  lowCreditsText: 'Pro gives you more every month. {terms}',
} as const

/** Keys of the low usage card's messages. */
export type WasdengineLowCreditsKey = keyof typeof en
type Messages = Readonly<Record<WasdengineLowCreditsKey, string>>

/** The low usage card's messages, by language; English covers a language without its own. */
export const WASDENGINE_LOW_CREDITS_MESSAGES: { readonly en: Messages; readonly [language: string]: Messages | undefined } = {
  en,
  zh: {
    lowCreditsTitle: '免费 AI 用量还剩 {percent}',
    lowCreditsTitleUnderOnePercent: '免费 AI 用量还剩不到 {percent}',
    lowCreditsText: 'Pro 每月提供更多用量。{terms}',
  },
  ja: {
    lowCreditsTitle: '無料の AI 使用量は残り {percent} です',
    lowCreditsTitleUnderOnePercent: '無料の AI 使用量は残り {percent}未満です',
    lowCreditsText: 'Pro なら毎月もっと使えます。{terms}',
  },
  es: {
    lowCreditsTitle: 'Te queda el {percent} de tu IA gratuita',
    lowCreditsTitleUnderOnePercent: 'Te queda menos del {percent} de tu IA gratuita',
    lowCreditsText: 'Pro te da más cada mes. {terms}',
  },
  fr: {
    lowCreditsTitle: 'Il reste {percent} de votre IA gratuite',
    lowCreditsTitleUnderOnePercent: 'Il reste moins de {percent} de votre IA gratuite',
    lowCreditsText: 'Pro vous en donne plus chaque mois. {terms}',
  },
  de: {
    lowCreditsTitle: 'Noch {percent} Ihrer kostenlosen KI übrig',
    lowCreditsTitleUnderOnePercent: 'Weniger als {percent} Ihrer kostenlosen KI übrig',
    lowCreditsText: 'Pro gibt Ihnen jeden Monat mehr. {terms}',
  },
  ru: {
    lowCreditsTitle: 'Осталось {percent} бесплатного ИИ',
    lowCreditsTitleUnderOnePercent: 'Осталось менее {percent} бесплатного ИИ',
    lowCreditsText: 'Pro дает больше каждый месяц. {terms}',
  },
  pt: {
    lowCreditsTitle: 'Restam {percent} do seu uso de IA gratuito',
    lowCreditsTitleUnderOnePercent: 'Resta menos de {percent} do seu uso de IA gratuito',
    lowCreditsText: 'O Pro oferece mais todo mês. {terms}',
  },
}
