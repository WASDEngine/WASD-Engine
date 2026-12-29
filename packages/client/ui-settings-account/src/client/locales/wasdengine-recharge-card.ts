/**
 * WASD Engine's copy for the auto recharge card at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes), which upstream's `settings.account` dictionaries do not have: that the account's AI usage is used up and
 * what turning auto recharge on buys, at which price and how often; and, once the card's switch turned it on, that the
 * next message buys the credits. `{price}` is what each recharge charges, a formatted US dollar amount.
 */

/** English messages; every language has the same keys. */
const en = {
  rechargeCardTitle: 'Auto recharge',
  rechargeCardOffer: "You're out of AI usage. Turn this on to buy more credits for {price} each time you run low.",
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
    rechargeCardOffer: 'AI 用量已用完。开启后，每次额度不足时扣款 {price} 购买更多额度。',
    rechargeCardOn: '已开启。发送下一条消息时，将扣款 {price} 购买更多额度。',
  },
  ja: {
    rechargeCardTitle: '自動チャージ',
    rechargeCardOffer: 'AI 使用量を使い切りました。オンにすると、クレジットが少なくなるたびに {price} で追加購入します。',
    rechargeCardOn: 'オンになりました。次のメッセージを送ると、{price} でクレジットを追加購入します。',
  },
  es: {
    rechargeCardTitle: 'Recarga automática',
    rechargeCardOffer: 'Tu uso de IA se agotó. Activa esta opción para comprar más créditos por {price} cada vez que te queden pocos.',
    rechargeCardOn: 'Está activada. Tu próximo mensaje compra más créditos por {price}.',
  },
  fr: {
    rechargeCardTitle: 'Recharge automatique',
    rechargeCardOffer: "Votre utilisation d'IA est épuisée. Activez cette option pour acheter des crédits pour {price} chaque fois qu'il vous en reste peu.",
    rechargeCardOn: 'Elle est activée. Votre prochain message achètera des crédits pour {price}.',
  },
  de: {
    rechargeCardTitle: 'Automatische Aufladung',
    rechargeCardOffer: 'Ihre KI-Nutzung ist aufgebraucht. Aktivieren Sie diese Option, um jedes Mal für {price} neues Guthaben zu kaufen, wenn es zur Neige geht.',
    rechargeCardOn: 'Die Aufladung ist aktiv. Ihre nächste Nachricht kauft für {price} neues Guthaben.',
  },
  ru: {
    rechargeCardTitle: 'Автопополнение',
    rechargeCardOffer: 'Лимит ИИ исчерпан. Включите автопополнение, чтобы покупать кредиты за {price} каждый раз, когда их остается мало.',
    rechargeCardOn: 'Автопополнение включено. Со следующим сообщением вы купите кредиты за {price}.',
  },
  pt: {
    rechargeCardTitle: 'Recarga automática',
    rechargeCardOffer: 'Seu uso de IA está esgotado. Ative esta opção para comprar mais créditos por {price} sempre que restarem poucos.',
    rechargeCardOn: 'Está ativada. Sua próxima mensagem compra mais créditos por {price}.',
  },
}
