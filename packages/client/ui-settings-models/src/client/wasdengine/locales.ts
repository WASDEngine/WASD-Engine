/**
 * WASD Engine copy owned by ui-settings-models (fork-owned; `wasdengine/FORK.md` lists the fork changes): the API key
 * step of the models onboarding, which no shipped profile shows. The WASD Engine service answers only the account sign-in,
 * so the step sends whoever reaches it back to that.
 */

/** Messages of the `settings.models` namespace that WASD Engine rewrites, by language. */
export const WASDENGINE_MODELS_COPY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  en: { onboardingDescription: "WASD Engine's AI takes no API key. Go back and sign in to start." },
  zh: { onboardingDescription: 'WASD Engine 的 AI 不使用 API 密钥，请返回登录后开始使用' },
  ja: { onboardingDescription: 'WASD Engine の AI に API キーは不要です。戻ってログインすると始められます' },
  es: { onboardingDescription: 'La IA de WASD Engine no usa claves API. Vuelve e inicia sesión para empezar' },
  fr: { onboardingDescription: "L'IA de WASD Engine n'utilise pas de clé API. Revenez en arrière et connectez-vous pour commencer" },
  de: { onboardingDescription: 'Die KI von WASD Engine verwendet keinen API-Schlüssel. Gehen Sie zurück und melden Sie sich an, um loszulegen' },
  ru: { onboardingDescription: 'ИИ WASD Engine не использует ключ API. Вернитесь назад и войдите, чтобы начать' },
  pt: { onboardingDescription: 'A IA do WASD Engine não usa chave de API. Volte e faça login para começar' },
}
