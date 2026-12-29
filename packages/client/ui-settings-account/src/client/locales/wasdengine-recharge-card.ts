/**
 * WASD Engine's copy for the auto recharge card at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes), which upstream's `settings.account` dictionaries do not have: that the account's AI usage is used up and
 * what turning auto recharge on buys, at which price and how often; and, once the card's switch turned it on, that the
 * next message buys the credits. `{price}` is what each recharge charges, and `{below}` how little AI usage is left when
 * one does, formatted US dollar amounts.
 */

/** English messages; every language has the same keys. */
const en = {
  rechargeCardTitle: 'Auto recharge',
  rechargeCardOffer: "You're out of AI usage. Turn this on to buy more credits for {price} each time you have less than {below} of AI usage left.",
  rechargeCardOfferOut: "You're out of AI usage. Turn this on to buy more credits for {price} each time you run out.",
  rechargeCardOn: "It's on. Your next message buys more credits for {price}.",
} as const

/** Keys of the auto recharge card's messages. */
export type WasdengineRechargeCardKey = keyof typeof en
type Messages = Readonly<Record<WasdengineRechargeCardKey, string>>

/** The auto recharge card's messages, by language; English covers a language without its own. */
export const WASDENGINE_RECHARGE_CARD_MESSAGES: { readonly en: Messages; readonly [language: string]: Messages | undefined } = {
  en,
  zh: {
    rechargeCardTitle: '自动充值',
    rechargeCardOffer: 'AI 用量已用完。开启后，每当剩余 AI 用量不足 {below}，都会扣款 {price} 购买更多额度。',
    rechargeCardOfferOut: 'AI 用量已用完。开启后，每次额度用完时扣款 {price} 购买更多额度。',
    rechargeCardOn: '已开启。发送下一条消息时，将扣款 {price} 购买更多额度。',
  },
  ja: {
    rechargeCardTitle: '自動チャージ',
    rechargeCardOffer: 'AI 使用量を使い切りました。オンにすると、AI 使用量の残りが {below} を下回るたびに {price} でクレジットを追加購入します。',
    rechargeCardOfferOut: 'AI 使用量を使い切りました。オンにすると、クレジットを使い切るたびに {price} で追加購入します。',
    rechargeCardOn: 'オンになりました。次のメッセージを送ると、{price} でクレジットを追加購入します。',
  },
  es: {
    rechargeCardTitle: 'Recarga automática',
    rechargeCardOffer: 'Tu uso de IA se agotó. Activa esta opción para comprar más créditos por {price} cada vez que te queden menos de {below} de uso de IA.',
    rechargeCardOfferOut: 'Tu uso de IA se agotó. Activa esta opción para comprar más créditos por {price} cada vez que se te acaben.',
    rechargeCardOn: 'Está activada. Tu próximo mensaje compra más créditos por {price}.',
  },
  fr: {
    rechargeCardTitle: 'Recharge automatique',
    rechargeCardOffer: "Votre utilisation d'IA est épuisée. Activez cette option pour acheter des crédits pour {price} chaque fois qu'il vous reste moins de {below} d'utilisation d'IA.",
    rechargeCardOfferOut: "Votre utilisation d'IA est épuisée. Activez cette option pour acheter des crédits pour {price} chaque fois que vous n'en avez plus.",
    rechargeCardOn: 'Elle est activée. Votre prochain message achètera des crédits pour {price}.',
  },
  de: {
    rechargeCardTitle: 'Automatische Aufladung',
    rechargeCardOffer: 'Ihre KI-Nutzung ist aufgebraucht. Aktivieren Sie diese Option, um jedes Mal für {price} neues Guthaben zu kaufen, wenn Sie weniger als {below} an KI-Nutzung übrig haben.',
    rechargeCardOfferOut: 'Ihre KI-Nutzung ist aufgebraucht. Aktivieren Sie diese Option, um jedes Mal für {price} neues Guthaben zu kaufen, wenn es aufgebraucht ist.',
    rechargeCardOn: 'Die Aufladung ist aktiv. Ihre nächste Nachricht kauft für {price} neues Guthaben.',
  },
  ru: {
    rechargeCardTitle: 'Автопополнение',
    rechargeCardOffer: 'Лимит ИИ исчерпан. Включите автопополнение, чтобы покупать кредиты за {price} каждый раз, когда у вас остается меньше {below} на использование ИИ.',
    rechargeCardOfferOut: 'Лимит ИИ исчерпан. Включите автопополнение, чтобы покупать кредиты за {price} каждый раз, когда они заканчиваются.',
    rechargeCardOn: 'Автопополнение включено. Со следующим сообщением вы купите кредиты за {price}.',
  },
  pt: {
    rechargeCardTitle: 'Recarga automática',
    rechargeCardOffer: 'Seu uso de IA está esgotado. Ative esta opção para comprar mais créditos por {price} sempre que restarem menos de {below} de uso de IA.',
    rechargeCardOfferOut: 'Seu uso de IA está esgotado. Ative esta opção para comprar mais créditos por {price} sempre que eles acabarem.',
    rechargeCardOn: 'Está ativada. Sua próxima mensagem compra mais créditos por {price}.',
  },
}
