/**
 * WASD Engine copy for the `settings.account` namespace (fork-owned; `wasdengine/FORK.md` lists
 * the fork changes): every message names WASD Engine instead of DeepSeek Harness or a DeepSeek
 * account, the sign-in dialog welcomes with the WASD Engine tagline, the desktop onboarding
 * introduces game development, and the balance, Top up and quota notice speak of the plan's
 * monthly AI usage and its upgrade, which `/top_up` offers. The messages that replace upstream's,
 * and WASD Engine's own messages, which upstream's dictionaries lack, come from `locales/wasdengine.ts`,
 * the out-of-usage tile's from `locales/wasdengine-usage-tile.ts`, those about buying more AI usage once from
 * `locales/wasdengine-buy-more.ts`, the Pro offer of a Free account's first game run from
 * `locales/wasdengine-first-run-offer.ts`, the usage resets' from `locales/wasdengine-usage-reset.ts`, the game
 * servers' from `locales/wasdengine-game-servers.ts`, the question what stopped an account at the checkout from
 * `locales/wasdengine-checkout-question.ts`, the question why it cancelled its plan from
 * `locales/wasdengine-cancel-question.ts`, what both questions' cards say from `locales/wasdengine-question-card.ts`, the
 * card that takes a cancelled plan up again from `locales/wasdengine-resubscribe.ts`, the low usage card's from
 * `locales/wasdengine-low-credits.ts`, and the Asset Library's from `locales/wasdengine-asset-library.ts`.
 */
import { brandDictionaries } from '@deepseek-ai/dsh-client-locale/brand'
import { WASDENGINE_ACCOUNT_COPY, WASDENGINE_ACCOUNT_MESSAGES, type WasdengineAccountKey as OwnAccountKey } from './locales/wasdengine.ts'
import { WASDENGINE_USAGE_TILE_MESSAGES, type WasdengineUsageTileKey } from './locales/wasdengine-usage-tile.ts'
import { WASDENGINE_BUY_MORE_MESSAGES, type WasdengineBuyMoreKey } from './locales/wasdengine-buy-more.ts'
import { WASDENGINE_FIRST_RUN_OFFER_MESSAGES, type WasdengineFirstRunOfferKey } from './locales/wasdengine-first-run-offer.ts'
import { WASDENGINE_USAGE_RESET_MESSAGES, type WasdengineUsageResetKey } from './locales/wasdengine-usage-reset.ts'
import { WASDENGINE_GAME_SERVERS_MESSAGES, type WasdengineGameServersKey } from './locales/wasdengine-game-servers.ts'
import { WASDENGINE_CHECKOUT_QUESTION_MESSAGES, type WasdengineCheckoutQuestionKey } from './locales/wasdengine-checkout-question.ts'
import { WASDENGINE_CANCEL_QUESTION_MESSAGES, type WasdengineCancelQuestionKey } from './locales/wasdengine-cancel-question.ts'
import { WASDENGINE_QUESTION_CARD_MESSAGES, type WasdengineQuestionCardKey } from './locales/wasdengine-question-card.ts'
import { WASDENGINE_RESUBSCRIBE_MESSAGES, type WasdengineResubscribeKey } from './locales/wasdengine-resubscribe.ts'
import { WASDENGINE_LOW_CREDITS_MESSAGES, type WasdengineLowCreditsKey } from './locales/wasdengine-low-credits.ts'
import { WASDENGINE_ASSET_LIBRARY_MESSAGES, type WasdengineAssetLibraryKey } from './locales/wasdengine-asset-library.ts'

/**
 * Keys of WASD Engine's own account messages, the out-of-usage tile's, the purchase's, the first-run offer's,
 * the usage resets', the game servers', the checkout question's, the cancel question's, what both questions' cards say, the
 * resubscribe card's, the low usage card's, and the Asset Library's included.
 */
export type WasdengineAccountKey =
  OwnAccountKey | WasdengineUsageTileKey | WasdengineBuyMoreKey | WasdengineFirstRunOfferKey | WasdengineUsageResetKey
  | WasdengineGameServersKey | WasdengineCheckoutQuestionKey | WasdengineCancelQuestionKey | WasdengineQuestionCardKey
  | WasdengineResubscribeKey | WasdengineLowCreditsKey | WasdengineAssetLibraryKey

/** The product and account name shown in place of the upstream names. */
export const WASDENGINE_PRODUCT_NAME = 'WASD Engine'

/**
 * "DeepSeek Harness", "Harness" on its own, and "DeepSeek" naming the account or the
 * platform. Model names such as DeepSeek-V4.1-Flash keep the DeepSeek name.
 */
const UPSTREAM_NAME = /DeepSeek Harness|\bHarness\b|DeepSeek(?!-V\d)/gu


/** Account dictionaries with WASD Engine's own messages added. */
export type WithWasdengineMessages<T extends Record<string, Record<string, string>>> =
  { [L in keyof T]: T[L] & Record<WasdengineAccountKey, string> }

/**
 * Add WASD Engine's own messages to account dictionaries, in English for a language they do not
 * cover, so the dictionaries have every key of the `settings.account` namespace. The inputs stay
 * unchanged.
 * @param dictionaries - account dictionaries, keyed by language.
 * @returns copies with WASD Engine's own messages added.
 * @throws when a dictionary already has a key of WASD Engine's own messages.
 */
export function withWasdengineMessages<T extends Record<string, Record<string, string>>>(
  dictionaries: T,
): WithWasdengineMessages<T> {
  const added: Record<string, Record<string, string>> = {}
  for (const [language, messages] of Object.entries(dictionaries)) {
    const own = {
      ...WASDENGINE_ACCOUNT_MESSAGES[language] ?? WASDENGINE_ACCOUNT_MESSAGES.en,
      ...WASDENGINE_USAGE_TILE_MESSAGES[language] ?? WASDENGINE_USAGE_TILE_MESSAGES.en,
      ...WASDENGINE_BUY_MORE_MESSAGES[language] ?? WASDENGINE_BUY_MORE_MESSAGES.en,
      ...WASDENGINE_FIRST_RUN_OFFER_MESSAGES[language] ?? WASDENGINE_FIRST_RUN_OFFER_MESSAGES.en,
      ...WASDENGINE_USAGE_RESET_MESSAGES[language] ?? WASDENGINE_USAGE_RESET_MESSAGES.en,
      ...WASDENGINE_GAME_SERVERS_MESSAGES[language] ?? WASDENGINE_GAME_SERVERS_MESSAGES.en,
      ...WASDENGINE_CHECKOUT_QUESTION_MESSAGES[language] ?? WASDENGINE_CHECKOUT_QUESTION_MESSAGES.en,
      ...WASDENGINE_CANCEL_QUESTION_MESSAGES[language] ?? WASDENGINE_CANCEL_QUESTION_MESSAGES.en,
      ...WASDENGINE_QUESTION_CARD_MESSAGES[language] ?? WASDENGINE_QUESTION_CARD_MESSAGES.en,
      ...WASDENGINE_RESUBSCRIBE_MESSAGES[language] ?? WASDENGINE_RESUBSCRIBE_MESSAGES.en,
      ...WASDENGINE_LOW_CREDITS_MESSAGES[language] ?? WASDENGINE_LOW_CREDITS_MESSAGES.en,
      ...WASDENGINE_ASSET_LIBRARY_MESSAGES[language] ?? WASDENGINE_ASSET_LIBRARY_MESSAGES.en,
    }
    for (const key of Object.keys(own)) {
      if (key in messages) throw new Error(`WASD Engine account messages: ${language} already has a message ${key}`)
    }
    added[language] = { ...messages, ...own }
  }
  return added as WithWasdengineMessages<T>
}

/**
 * Brand the account dictionaries for registration: replace the upstream names in every
 * message, apply {@link WASDENGINE_ACCOUNT_COPY}, then add WASD Engine's own messages
 * ({@link withWasdengineMessages}). The inputs stay unchanged, so code that imports the
 * upstream dictionaries directly still reads upstream copy.
 * @param dictionaries - every shipped account dictionary, keyed by language.
 * @returns branded copies with the same keys and WASD Engine's own.
 * @throws when the copy names a message key that a dictionary lacks, or a dictionary already
 * has a key of WASD Engine's own messages.
 */
export function brandAccountDictionaries<T extends Record<string, Record<string, string>>>(
  dictionaries: T,
): WithWasdengineMessages<T> {
  return withWasdengineMessages(
    brandDictionaries('account', dictionaries, { copy: WASDENGINE_ACCOUNT_COPY, rename: [UPSTREAM_NAME, WASDENGINE_PRODUCT_NAME] }),
  )
}
