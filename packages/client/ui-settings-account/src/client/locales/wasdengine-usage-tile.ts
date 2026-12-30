/**
 * WASD Engine's copy for the out-of-usage tile that ends a refused turn in the transcript (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes), which upstream's `settings.account` dictionaries do not have: why the
 * account's AI usage is used up, a Free account's free AI credits or a plan's monthly usage until the day it refreshes,
 * or why a Free account never had any, since another account got the free AI credits of this computer, which gives them
 * once; the plan above the account's, with its price and about how many images or minutes of music its monthly usage
 * makes, or, beside an offer's own terms, only how many; that auto recharge, which is on, uses none of the account's
 * usage resets; and, once the account has usage again, why the turn stopped. What else the tile says of auto recharge,
 * and of buying more AI usage once, is in `wasdengine-buy-more.ts`. `{date}` is a formatted month and day; `{plan}` is a
 * plan's name; `{images}` and `{minutes}` are formatted whole numbers; and `{price}` is what the plan costs each month, a
 * formatted US dollar amount.
 */

/** English messages; every language has the same keys. */
const en = {
  usageTileCreditsTitle: 'Your free AI credits are used up',
  usageTileTakenTitle: "Another account got this computer's free AI credits",
  usageTileTakenText: "Each computer gets them once. To use what's left of them, sign in with that account.",
  usageTileUntilTitle: 'Your AI usage is used up until {date}',
  usageTileTitle: 'Your AI usage is used up',
  usageTilePlan: '{plan} plan',
  usageTilePlanOffer: '{price} a month for about {images} images or {minutes} minutes of music. Cancel anytime.',
  usageTilePlanValue: 'About {images} images or {minutes} minutes of music each month.',
  usageTileBiggerPlan: 'A bigger plan',
  usageTilePlanMore: 'More AI usage every month.',
  usageTileUpgrade: 'Upgrade',
  usageTileRechargeKeepsReset: "It won't use a reset for you.",
  usageTileStopped: 'This turn stopped because your AI usage ran out.',
} as const

/** Keys of the out-of-usage tile's messages. */
export type WasdengineUsageTileKey = keyof typeof en
type Messages = Readonly<Record<WasdengineUsageTileKey, string>>

/** The out-of-usage tile's messages, by language; English covers a language without its own. */
export const WASDENGINE_USAGE_TILE_MESSAGES: { readonly en: Messages; readonly [language: string]: Messages | undefined } = {
  en,
  zh: {
    usageTileCreditsTitle: '免费 AI 额度已用完',
    usageTileTakenTitle: '这台电脑的免费 AI 额度已由另一个账号领取',
    usageTileTakenText: '每台电脑只能领取一次。如需使用剩余的额度，请登录那个账号。',
    usageTileUntilTitle: 'AI 用量已用完，将于{date}刷新',
    usageTileTitle: 'AI 用量已用完',
    usageTilePlan: '{plan} 套餐',
    usageTilePlanOffer: '每月 {price}，约可生成 {images} 张图片或 {minutes} 分钟音乐。可随时取消。',
    usageTilePlanValue: '每月约可生成 {images} 张图片或 {minutes} 分钟音乐。',
    usageTileBiggerPlan: '更高的套餐',
    usageTilePlanMore: '每月可用更多 AI 用量。',
    usageTileUpgrade: '升级',
    usageTileRechargeKeepsReset: '它不会替你使用重置机会。',
    usageTileStopped: 'AI 用量已用完，本轮已停止。',
  },
  ja: {
    usageTileCreditsTitle: '無料の AI クレジットを使い切りました',
    usageTileTakenTitle: 'このコンピューターの無料の AI クレジットは、別のアカウントが受け取り済みです',
    usageTileTakenText: '受け取れるのは、1 台のコンピューターにつき 1 回だけです。残りを使うには、そのアカウントでサインインしてください。',
    usageTileUntilTitle: 'AI 使用量を使い切りました（{date}にリセット）',
    usageTileTitle: 'AI 使用量を使い切りました',
    usageTilePlan: '{plan} プラン',
    usageTilePlanOffer: '月額 {price} で、約 {images} 枚の画像、または約 {minutes} 分の音楽を作れます。いつでも解約できます。',
    usageTilePlanValue: '毎月、約 {images} 枚の画像、または約 {minutes} 分の音楽を作れます。',
    usageTileBiggerPlan: '上位のプラン',
    usageTilePlanMore: '毎月の AI 使用量が増えます。',
    usageTileUpgrade: 'アップグレード',
    usageTileRechargeKeepsReset: 'リセットが自動で使われることはありません。',
    usageTileStopped: 'AI 使用量を使い切ったため、このターンは停止しました。',
  },
  es: {
    usageTileCreditsTitle: 'Tus créditos de IA gratuitos se agotaron',
    usageTileTakenTitle: 'Otra cuenta recibió los créditos de IA gratuitos de este equipo',
    usageTileTakenText: 'Cada equipo los recibe una sola vez. Para usar los que queden, inicia sesión con esa cuenta.',
    usageTileUntilTitle: 'Tu uso de IA se agotó hasta el {date}',
    usageTileTitle: 'Tu uso de IA se agotó',
    usageTilePlan: 'Plan {plan}',
    usageTilePlanOffer: '{price} al mes para unas {images} imágenes o {minutes} minutos de música. Cancela cuando quieras.',
    usageTilePlanValue: 'Unas {images} imágenes o {minutes} minutos de música cada mes.',
    usageTileBiggerPlan: 'Un plan superior',
    usageTilePlanMore: 'Más uso de IA cada mes.',
    usageTileUpgrade: 'Mejorar plan',
    usageTileRechargeKeepsReset: 'No usará un reinicio por ti.',
    usageTileStopped: 'Este turno se detuvo porque se agotó tu uso de IA.',
  },
  fr: {
    usageTileCreditsTitle: "Vos crédits d'IA gratuits sont épuisés",
    usageTileTakenTitle: "Un autre compte a reçu les crédits d'IA gratuits de cet ordinateur",
    usageTileTakenText: "Chaque ordinateur ne les reçoit qu'une fois. Pour utiliser ceux qui restent, connectez-vous avec cet autre compte.",
    usageTileUntilTitle: "Votre utilisation d'IA est épuisée jusqu'au {date}",
    usageTileTitle: "Votre utilisation d'IA est épuisée",
    usageTilePlan: 'Forfait {plan}',
    usageTilePlanOffer: '{price} par mois pour environ {images} images ou {minutes} minutes de musique. Résiliable à tout moment.',
    usageTilePlanValue: 'Environ {images} images ou {minutes} minutes de musique chaque mois.',
    usageTileBiggerPlan: 'Un forfait supérieur',
    usageTilePlanMore: "Plus d'utilisation d'IA chaque mois.",
    usageTileUpgrade: 'Mettre à niveau',
    usageTileRechargeKeepsReset: "Elle n'utilisera pas de réinitialisation à votre place.",
    usageTileStopped: "Ce tour s'est arrêté, car votre utilisation d'IA était épuisée.",
  },
  de: {
    usageTileCreditsTitle: 'Ihr kostenloses KI-Guthaben ist aufgebraucht',
    usageTileTakenTitle: 'Das kostenlose KI-Guthaben dieses Computers ging an ein anderes Konto',
    usageTileTakenText: 'Jeder Computer erhält es nur einmal. Um den Rest zu nutzen, melden Sie sich mit dem anderen Konto an.',
    usageTileUntilTitle: 'Ihre KI-Nutzung ist bis zum {date} aufgebraucht',
    usageTileTitle: 'Ihre KI-Nutzung ist aufgebraucht',
    usageTilePlan: '{plan}-Tarif',
    usageTilePlanOffer: '{price} pro Monat für etwa {images} Bilder oder {minutes} Minuten Musik. Jederzeit kündbar.',
    usageTilePlanValue: 'Etwa {images} Bilder oder {minutes} Minuten Musik jeden Monat.',
    usageTileBiggerPlan: 'Ein größerer Tarif',
    usageTilePlanMore: 'Jeden Monat mehr KI-Nutzung.',
    usageTileUpgrade: 'Upgraden',
    usageTileRechargeKeepsReset: 'Ein Reset wird dabei nicht eingelöst.',
    usageTileStopped: 'Diese Runde wurde beendet, weil Ihre KI-Nutzung aufgebraucht war.',
  },
  ru: {
    usageTileCreditsTitle: 'Бесплатные кредиты ИИ закончились',
    usageTileTakenTitle: 'Бесплатные кредиты ИИ этого компьютера получил другой аккаунт',
    usageTileTakenText: 'Каждый компьютер получает их один раз. Чтобы использовать остаток, войдите в тот аккаунт.',
    usageTileUntilTitle: 'Лимит ИИ исчерпан до {date}',
    usageTileTitle: 'Лимит ИИ исчерпан',
    usageTilePlan: 'Тариф {plan}',
    usageTilePlanOffer: '{price} в месяц, примерно {images} изображений или {minutes} минут музыки. Отменить можно в любой момент.',
    usageTilePlanValue: 'Примерно {images} изображений или {minutes} минут музыки каждый месяц.',
    usageTileBiggerPlan: 'Более высокий тариф',
    usageTilePlanMore: 'Увеличенный лимит ИИ каждый месяц.',
    usageTileUpgrade: 'Улучшить тариф',
    usageTileRechargeKeepsReset: 'Сброс при этом не применяется.',
    usageTileStopped: 'Этот ход остановлен, потому что лимит ИИ исчерпан.',
  },
  pt: {
    usageTileCreditsTitle: 'Seus créditos de IA gratuitos acabaram',
    usageTileTakenTitle: 'Outra conta recebeu os créditos de IA gratuitos deste computador',
    usageTileTakenText: 'Cada computador os recebe uma única vez. Para usar o que resta deles, entre com essa conta.',
    usageTileUntilTitle: 'Seu uso de IA está esgotado até {date}',
    usageTileTitle: 'Seu uso de IA está esgotado',
    usageTilePlan: 'Plano {plan}',
    usageTilePlanOffer: '{price} por mês para cerca de {images} imagens ou {minutes} minutos de música. Cancele quando quiser.',
    usageTilePlanValue: 'Cerca de {images} imagens ou {minutes} minutos de música por mês.',
    usageTileBiggerPlan: 'Um plano maior',
    usageTilePlanMore: 'Mais uso de IA todo mês.',
    usageTileUpgrade: 'Fazer upgrade',
    usageTileRechargeKeepsReset: 'Ela não usará uma redefinição por você.',
    usageTileStopped: 'Este turno parou porque seu uso de IA se esgotou.',
  },
}
