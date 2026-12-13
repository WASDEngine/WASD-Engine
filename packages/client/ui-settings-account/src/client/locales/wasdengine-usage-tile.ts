/**
 * WASD Engine's copy for the out-of-usage tile that ends a refused turn in the transcript (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes), which upstream's `settings.account` dictionaries do not have: why the
 * account's AI usage is used up, a Free account's free AI credits or a plan's monthly usage until the day it refreshes,
 * and how to get more, by upgrading to Pro on Free, by upgrading the plan or turning on auto recharge on a paid plan, or
 * by turning on auto recharge on the top plan; and, once the account has usage again, why the turn stopped.
 * `{date}` is a formatted month and day.
 */

/** English messages; every language has the same keys. */
const en = {
  usageTileCreditsTitle: 'Your free AI credits are used up',
  usageTileUntilTitle: 'Your AI usage is used up until {date}',
  usageTileTitle: 'Your AI usage is used up',
  usageTileFreeBody: "Upgrade to Pro to keep building with WASD Engine's AI and give your game full-quality music, sound effects, voices, and art.",
  usageTilePaidBody: "Upgrade your plan or turn on auto recharge to keep building with WASD Engine's AI.",
  usageTileTopBody: "Turn on auto recharge on the plans page to keep building with WASD Engine's AI.",
  usageTileUpgradePro: 'Upgrade to Pro',
  usageTileUpgrade: 'Upgrade',
  usageTilePlans: 'See plans',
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
    usageTileUntilTitle: 'AI 用量已用完，将于{date}刷新',
    usageTileTitle: 'AI 用量已用完',
    usageTileFreeBody: '升级到 Pro，即可继续用 WASD Engine 的 AI 开发，并为你的游戏打造高品质的音乐、音效、配音和美术。',
    usageTilePaidBody: '升级套餐或开启自动充值，即可继续用 WASD Engine 的 AI 开发。',
    usageTileTopBody: '在套餐页面开启自动充值，即可继续用 WASD Engine 的 AI 开发。',
    usageTileUpgradePro: '升级到 Pro',
    usageTileUpgrade: '升级',
    usageTilePlans: '查看套餐',
    usageTileStopped: 'AI 用量已用完，本轮已停止。',
  },
  ja: {
    usageTileCreditsTitle: '無料の AI クレジットを使い切りました',
    usageTileUntilTitle: 'AI 使用量を使い切りました（{date}にリセット）',
    usageTileTitle: 'AI 使用量を使い切りました',
    usageTileFreeBody: 'Pro にアップグレードすると、WASD Engine の AI で開発を続けられ、ゲームに高品質な音楽、効果音、ボイス、アートを加えられます。',
    usageTilePaidBody: 'プランをアップグレードするか自動チャージをオンにすると、WASD Engine の AI で開発を続けられます。',
    usageTileTopBody: 'プランのページで自動チャージをオンにすると、WASD Engine の AI で開発を続けられます。',
    usageTileUpgradePro: 'Pro にアップグレード',
    usageTileUpgrade: 'アップグレード',
    usageTilePlans: 'プランを見る',
    usageTileStopped: 'AI 使用量を使い切ったため、このターンは停止しました。',
  },
  es: {
    usageTileCreditsTitle: 'Tus créditos de IA gratuitos se agotaron',
    usageTileUntilTitle: 'Tu uso de IA se agotó hasta el {date}',
    usageTileTitle: 'Tu uso de IA se agotó',
    usageTileFreeBody: 'Pásate a Pro para seguir creando con la IA de WASD Engine y darle a tu juego música, efectos de sonido, voces y arte de máxima calidad.',
    usageTilePaidBody: 'Mejora tu plan o activa la recarga automática para seguir creando con la IA de WASD Engine.',
    usageTileTopBody: 'Activa la recarga automática en la página de planes para seguir creando con la IA de WASD Engine.',
    usageTileUpgradePro: 'Pasar a Pro',
    usageTileUpgrade: 'Mejorar plan',
    usageTilePlans: 'Ver planes',
    usageTileStopped: 'Este turno se detuvo porque se agotó tu uso de IA.',
  },
  fr: {
    usageTileCreditsTitle: "Vos crédits d'IA gratuits sont épuisés",
    usageTileUntilTitle: "Votre utilisation d'IA est épuisée jusqu'au {date}",
    usageTileTitle: "Votre utilisation d'IA est épuisée",
    usageTileFreeBody: "Passez à Pro pour continuer à créer avec l'IA de WASD Engine et offrir à votre jeu une musique, des effets sonores, des voix et des visuels de qualité optimale.",
    usageTilePaidBody: "Passez à un forfait supérieur ou activez la recharge automatique pour continuer à créer avec l'IA de WASD Engine.",
    usageTileTopBody: "Activez la recharge automatique sur la page des forfaits pour continuer à créer avec l'IA de WASD Engine.",
    usageTileUpgradePro: 'Passer à Pro',
    usageTileUpgrade: 'Mettre à niveau',
    usageTilePlans: 'Voir les forfaits',
    usageTileStopped: "Ce tour s'est arrêté, car votre utilisation d'IA était épuisée.",
  },
  de: {
    usageTileCreditsTitle: 'Ihr kostenloses KI-Guthaben ist aufgebraucht',
    usageTileUntilTitle: 'Ihre KI-Nutzung ist bis zum {date} aufgebraucht',
    usageTileTitle: 'Ihre KI-Nutzung ist aufgebraucht',
    usageTileFreeBody: 'Upgraden Sie auf Pro, um weiter mit der KI von WASD Engine zu entwickeln und Ihrem Spiel Musik, Soundeffekte, Stimmen und Grafiken in voller Qualität zu geben.',
    usageTilePaidBody: 'Upgraden Sie Ihren Tarif oder aktivieren Sie die automatische Aufladung, um weiter mit der KI von WASD Engine zu entwickeln.',
    usageTileTopBody: 'Aktivieren Sie die automatische Aufladung auf der Tarifseite, um weiter mit der KI von WASD Engine zu entwickeln.',
    usageTileUpgradePro: 'Auf Pro upgraden',
    usageTileUpgrade: 'Upgraden',
    usageTilePlans: 'Tarife ansehen',
    usageTileStopped: 'Diese Runde wurde beendet, weil Ihre KI-Nutzung aufgebraucht war.',
  },
  ru: {
    usageTileCreditsTitle: 'Бесплатные кредиты ИИ закончились',
    usageTileUntilTitle: 'Лимит ИИ исчерпан до {date}',
    usageTileTitle: 'Лимит ИИ исчерпан',
    usageTileFreeBody: 'Перейдите на Pro, чтобы продолжить работу с ИИ WASD Engine и добавить в игру музыку, звуковые эффекты, озвучку и графику высокого качества.',
    usageTilePaidBody: 'Перейдите на более высокий тариф или включите автопополнение, чтобы продолжить работу с ИИ WASD Engine.',
    usageTileTopBody: 'Включите автопополнение на странице тарифов, чтобы продолжить работу с ИИ WASD Engine.',
    usageTileUpgradePro: 'Перейти на Pro',
    usageTileUpgrade: 'Улучшить тариф',
    usageTilePlans: 'Посмотреть тарифы',
    usageTileStopped: 'Этот ход остановлен, потому что лимит ИИ исчерпан.',
  },
  pt: {
    usageTileCreditsTitle: 'Seus créditos de IA gratuitos acabaram',
    usageTileUntilTitle: 'Seu uso de IA está esgotado até {date}',
    usageTileTitle: 'Seu uso de IA está esgotado',
    usageTileFreeBody: 'Faça upgrade para o Pro para continuar criando com a IA do WASD Engine e dar ao seu jogo música, efeitos sonoros, vozes e arte com qualidade máxima.',
    usageTilePaidBody: 'Faça upgrade do plano ou ative a recarga automática para continuar criando com a IA do WASD Engine.',
    usageTileTopBody: 'Ative a recarga automática na página de planos para continuar criando com a IA do WASD Engine.',
    usageTileUpgradePro: 'Fazer upgrade para o Pro',
    usageTileUpgrade: 'Fazer upgrade',
    usageTilePlans: 'Ver planos',
    usageTileStopped: 'Este turno parou porque seu uso de IA se esgotou.',
  },
}
