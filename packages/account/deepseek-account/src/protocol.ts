/** Validated platform HTTP messages and restricted browser destinations. */
import { z } from 'zod'
import type {
  AccountCancelAnswer, AccountCancellationId, AccountCancelledPlan, AccountCheckoutAnswer, AccountCheckoutVisitId,
  AccountCreditsPurchase, AccountNotificationEvent, AccountNotificationId, AccountRechargeTerms, AccountUsageResetId,
  SignInErrorCode,
} from './types.ts'

/** Request header carrying the account token on every request the token authenticates. */
export const ACCOUNT_TOKEN_HEADER = 'x-dsh-auth-token'

/** Protocol errors expose a stable code, never a response body or authorization URL. */
export class PlatformAuthError extends Error {
  /** @param code - safe error classification. */
  constructor(readonly code: SignInErrorCode) { super(`account: ${code}`) }
}

/** An authenticated Platform request was rejected with HTTP 401 or code 40003. */
export class AccountUnauthorizedError extends PlatformAuthError {
  constructor() { super('expired') }
}

/**
 * Accept HTTPS platform endpoints, or explicitly configured loopback development HTTP.
 * @param value - configured origin.
 * @param allowLoopbackHttp - development-only opt-in.
 * @param field - configuration field named in validation errors.
 * @returns normalized origin.
 */
export function platformOrigin(value: string, allowLoopbackHttp: boolean,
  field: 'platformOrigin' | 'harnessOrigin'): string {
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || !(url.protocol === 'https:' || (allowLoopbackHttp && loopback && url.protocol === 'http:'))) {
    throw new Error(`account: ${field} must be an HTTPS origin or explicitly enabled loopback HTTP origin`)
  }
  return url.origin
}

/**
 * Validate platform-owned browser destinations without forwarding arbitrary URLs.
 * @param value - returned browser URL.
 * @param origin - configured platform origin.
 * @param path - fixed authorize or completion path.
 * @param rewriteOrigin - map validated browser pages to the configured development origin.
 * @returns normalized URL on the configured origin.
 */
export function browserUrl(value: string, origin: string, path: string, rewriteOrigin = false): string {
  let url: URL
  try { url = new URL(value) } catch {
    console.error('[deepseek-account] browser URL rejected', { path, reason: 'invalid-url' })
    throw new PlatformAuthError('protocol')
  }
  const allowedOrigin = url.origin === origin || (rewriteOrigin && url.protocol === 'https:')
  if (!allowedOrigin || url.pathname !== path || url.username || url.password || url.hash) {
    console.error('[deepseek-account] browser URL rejected', {
      path, originMismatch: !allowedOrigin, pathMismatch: url.pathname !== path,
      hasCredentials: Boolean(url.username || url.password), hasFragment: Boolean(url.hash),
    })
    throw new PlatformAuthError('protocol')
  }
  return rewriteOrigin ? `${origin}${url.pathname}${url.search}` : url.href
}

/**
 * Validate Host-only deployment headers without exposing their values in diagnostics.
 * @param values - configured headers for the Platform origin.
 * @returns normalized headers; authorization, routing and framing remain provider-owned.
 */
export function platformHeaders(values: Record<string, string>): Record<string, string> {
  const headers = new Headers()
  const names = new Set<string>()
  for (const [name, value] of Object.entries(values)) {
    const key = name.toLowerCase()
    if (['authorization', ACCOUNT_TOKEN_HEADER, 'host', 'content-length', 'transfer-encoding', 'connection', 'content-type'].includes(key)
      || names.has(key)) throw new Error('account: requestHeaders contains a reserved or duplicate header')
    names.add(key)
    try { headers.set(name, value) }
    catch { throw new Error('account: requestHeaders contains an invalid header') }
  }
  return Object.fromEntries(headers)
}

const envelope = z.object({ code: z.literal(0), data: z.object({ biz_code: z.number().int(), biz_data: z.unknown() }) })
/** Successful initialization response. */
export const initialization = z.object({
  authorize_url: z.url(), authorize_id: z.string().min(1), expires_in: z.number().positive(),
})
/** Successful code exchange response. */
export const exchange = z.object({ token: z.string().regex(/^[\x21-\x7e]+$/), authorized_url: z.url(), user: z.unknown().optional() })

/**
 * Read one bounded platform response; non-cancellation failures emit non-secret diagnostics to stderr.
 * @param origin - validated platform origin.
 * @param method - platform endpoint suffix.
 * @param body - protocol request, never logged.
 * @param signal - attempt cancellation and timeout.
 * @param headers - validated deployment headers for this origin.
 * @returns successful business payload, validated by its caller.
 */
export async function requestPlatform(origin: string, method: string, body: unknown,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/auth-api/v0/dsh/${method}`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, signal)
}

/**
 * Fetch a fixed Platform account endpoint with the grant kept in Host request headers.
 * @param origin - configured and grant-matched origin.
 * @param path - account endpoint.
 * @param token - account grant.
 * @param signal - credential lifetime and request timeout.
 * @param headers - validated deployment headers for this origin.
 * @returns successful business payload.
 */
export function requestAccount(origin: string, path: '/auth-api/v0/users/current' | '/api/v0/users/get_user_summary',
  token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}${path}`, { method: 'GET', headers: accountHeaders(headers, token) }, signal)
}

/**
 * Read unconsumed account notifications in server order.
 * @param origin - configured account API origin.
 * @param token - stored account grant.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload holding the notification list.
 */
export function requestNotifications(origin: string, token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/notifications/list`,
    { method: 'GET', headers: accountHeaders(headers, token) }, signal)
}

/**
 * Read localized notification content, including a consumed notification.
 * @param origin - configured account API origin.
 * @param token - stored account grant.
 * @param id - notification requested by its owning account.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload containing one notification.
 */
export function requestNotificationContent(origin: string, token: string, id: AccountNotificationId,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/notifications/content?id=${encodeURIComponent(id)}`,
    { method: 'GET', headers: accountHeaders(headers, token) }, signal)
}

/**
 * Report an account notification interaction to the events endpoint.
 * @param origin - configured account API origin.
 * @param token - stored account grant.
 * @param id - notification the user interacted with.
 * @param event - displayed frame, business-action click, or explicit dismissal.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload containing the consumption decision.
 */
export function requestNotificationEvent(origin: string, token: string, id: AccountNotificationId,
  event: AccountNotificationEvent, signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/notifications/events`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ notification_id: id, type: event }),
  }, signal)
}

/**
 * @param terms - when auto recharge charges the card, how much, and the most in a month.
 * @returns the terms as the WASD Engine account service reads them, which takes all three or none.
 */
function rechargeTermsBody(terms: AccountRechargeTerms): Readonly<Record<string, number>> {
  return { below_cents: terms.belowCents, charge_cents: terms.chargeCents, limit_cents: terms.limitCents }
}

/**
 * WASD Engine: switch the account's auto recharge at the WASD Engine account service.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param enabled - whether auto recharge should be on.
 * @param terms - when it charges the card, how much, and the most in a month, as the account chose them; undefined keeps
 * the saved ones.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-allowance.ts` validates.
 */
export function requestAutoRecharge(origin: string, token: string, enabled: boolean, terms: AccountRechargeTerms | undefined,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/set_auto_recharge`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ enabled, ...(terms === undefined ? {} : rechargeTermsBody(terms)) }),
  }, signal)
}

/**
 * WASD Engine: save when the account's auto recharge charges the card, how much, and the most in a month at the WASD
 * Engine account service. The request does not say whether auto recharge is on, so it never turns one on that was turned
 * off elsewhere.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param terms - when it charges the card, how much, and the most in a month, as the account chose them.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-allowance.ts` validates.
 */
export function requestRechargeTerms(origin: string, token: string, terms: AccountRechargeTerms,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/set_auto_recharge`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify(rechargeTermsBody(terms)),
  }, signal)
}

/**
 * WASD Engine: buy more AI usage once at the WASD Engine account service, which charges the account's saved card.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param purchase - the press of the button, with the price and the terms that it said; the service charges that price or
 * nothing, and once however often the same press is sent.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-allowance.ts` validates.
 */
export function requestBuyCredits(origin: string, token: string, purchase: AccountCreditsPurchase,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/buy_credits`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({
      press: purchase.press, cents: purchase.cents,
      ...(purchase.eachTime === undefined ? {} : { each_time: rechargeTermsBody(purchase.eachTime) }),
    }),
  }, signal)
}

/**
 * WASD Engine: use one of the account's usage resets at the WASD Engine account service.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param reset - the reset to use; the service uses no other in its place.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-allowance.ts` validates.
 */
export function requestUsageReset(origin: string, token: string, reset: AccountUsageResetId,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/use_usage_reset`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ reset }),
  }, signal)
}

/**
 * WASD Engine: ask the WASD Engine account service what contributing to the Asset Library takes off, which needs no
 * sign-in.
 * @param origin - configured account API origin.
 * @param signal - request timeout and the service's lifetime.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-asset-library.ts` validates.
 */
export function requestAssetLibraryOffer(origin: string, signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/asset_library`, { method: 'GET', headers }, signal)
}

/**
 * WASD Engine: ask the WASD Engine account service for small pictures of assets that accounts share in the Asset
 * Library, which needs no sign-in. The reply holds the picture files, so it may be larger than any other.
 * @param origin - configured account API origin.
 * @param signal - request timeout and the service's lifetime.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-asset-library.ts` validates.
 */
export function requestAssetLibraryPictures(origin: string, signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/asset_library/pictures`, { method: 'GET', headers }, signal, 4_194_304)
}

/**
 * WASD Engine: tell the WASD Engine account service whether the account contributes to the Asset Library.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param contribute - whether the assets that the account generates from now on are shared.
 * @param unlessAnswered - keep the choice that the account made before, if any.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-asset-library.ts` validates.
 */
export function requestAssetLibraryChoice(origin: string, token: string, contribute: boolean, unlessAnswered: boolean,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/set_asset_library`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ contribute, unless_answered: unlessAnswered }),
  }, signal)
}

/**
 * WASD Engine: tell the WASD Engine account service what stopped the account on the page where a card is entered.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param visit - the visit to that page which the question was about.
 * @param answer - the user's answer.
 * @param words - the user's own words, sent only when there are any.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-allowance.ts` validates.
 */
export function requestCheckoutAnswer(origin: string, token: string, visit: AccountCheckoutVisitId, answer: AccountCheckoutAnswer,
  words: string, signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/answer_checkout_question`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ visit, answer, ...(words === '' ? {} : { words }) }),
  }, signal)
}

/**
 * WASD Engine: tell the WASD Engine account service why the account cancelled its plan.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param cancellation - the cancellation that the question was about.
 * @param answer - the user's answer.
 * @param words - the user's own words, sent only when there are any.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-allowance.ts` validates.
 */
export function requestCancelAnswer(origin: string, token: string, cancellation: AccountCancellationId, answer: AccountCancelAnswer,
  words: string, signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/answer_cancel_question`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ cancellation, answer, ...(words === '' ? {} : { words }) }),
  }, signal)
}

/**
 * WASD Engine: take the account's cancelled plan up again at the WASD Engine account service, which may charge the
 * account's saved card.
 * @param origin - configured origin matching the grant issuer.
 * @param token - stored account grant.
 * @param shown - what the user was told of the plan; the service does nothing that differs from it.
 * @param signal - credential lifetime and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns successful business payload, which `wasdengine-allowance.ts` validates.
 */
export function requestResubscribe(origin: string, token: string, shown: AccountCancelledPlan,
  signal: AbortSignal, headers: Record<string, string>): Promise<unknown> {
  return platformRequest(`${origin}/api/v0/users/resubscribe`, {
    method: 'POST', headers: { ...accountHeaders(headers, token), 'content-type': 'application/json' },
    body: JSON.stringify({ plan: shown.plan, ended: shown.ended, monthly_cents: shown.monthlyCents }),
  }, signal)
}

/** A Platform answer whose business code its caller interprets. */
export interface AccountBusinessAnswer {
  /** `biz_code` of the answer; zero and the endpoint's documented non-zero codes are all outcomes, not failures. */
  readonly bizCode: number
  /** `biz_data` of the answer, not yet validated. */
  readonly bizData: unknown
}

/**
 * Ask the Harness API to start a chat-history export for the account.
 * @param origin - Harness API origin serving the export.
 * @param token - stored account grant.
 * @param signal - credential lifetime, caller cancellation, and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns the business code and payload of the answer.
 */
export function requestChatHistoryExport(origin: string, token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<AccountBusinessAnswer> {
  return platformAnswer(`${origin}/api/v0/chat_history/export`,
    { method: 'GET', headers: accountHeaders(headers, token) }, signal, true)
}

/**
 * Read the account's latest chat-history export task from the Harness API.
 * @param origin - Harness API origin serving the export.
 * @param token - stored account grant.
 * @param signal - credential lifetime, caller cancellation, and request timeout.
 * @param headers - deployment and client identity headers for this origin.
 * @returns the business code and payload of the answer.
 */
export function requestChatHistoryDownload(origin: string, token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<AccountBusinessAnswer> {
  return platformAnswer(`${origin}/api/v0/chat_history/download`,
    { method: 'GET', headers: accountHeaders(headers, token) }, signal, true)
}

// The grant is provider-owned; deployment requestHeaders cannot override it or the client identity.
function accountHeaders(headers: Record<string, string>, token: string): Record<string, string> {
  return { ...headers, [ACCOUNT_TOKEN_HEADER]: token }
}

/**
 * End the Platform session using its existing logout endpoint.
 * @param origin - configured account API origin.
 * @param token - stored account token.
 * @param signal - logout request deadline.
 * @param headers - validated deployment headers for this origin.
 * @returns after Platform confirms logout.
 */
export async function logoutAccount(origin: string, token: string,
  signal: AbortSignal, headers: Record<string, string>): Promise<void> {
  await platformRequest(`${origin}/auth-api/v0/users/logout`, {
    method: 'POST', headers: { ...headers, [ACCOUNT_TOKEN_HEADER]: token },
  }, signal)
}

/** Caller cancellation stays silent; standard TimeoutError aborts remain failures. */
function callerCancelled(signal: AbortSignal): boolean {
  const reason: unknown = signal.reason
  return signal.aborted && !(reason instanceof Error && reason.name === 'TimeoutError')
}

async function platformRequest(url: string, init: RequestInit, signal: AbortSignal, maxBytes?: number): Promise<unknown> {
  return (await platformAnswer(url, init, signal, false, maxBytes)).bizData
}

/**
 * Read one bounded Platform answer. With `business` unset, a non-zero business code is a protocol failure; with it
 * set, every business code is returned for the caller to interpret.
 */
async function platformAnswer(url: string, init: RequestInit, signal: AbortSignal, business: boolean,
  maxBytes = 65_536): Promise<AccountBusinessAnswer> {
  const path = new URL(url).pathname
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal })
  } catch {
    if (!callerCancelled(signal)) console.error('[deepseek-account] request failed', { path, errorCode: 'no-response', aborted: signal.aborted })
    throw new PlatformAuthError('no-response')
  }
  if (response.status === 401 && new Headers(init.headers).has(ACCOUNT_TOKEN_HEADER)) {
    if (!callerCancelled(signal)) console.error('[deepseek-account] request failed', { path, status: response.status, errorCode: 'expired' })
    await response.body?.cancel()
    throw new AccountUnauthorizedError()
  }
  if (!response.ok || response.body === null) {
    if (!callerCancelled(signal)) console.error('[deepseek-account] request failed', { path, status: response.status, errorCode: 'network' })
    await response.body?.cancel()
    throw new PlatformAuthError('network')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let stage = 'read-body'
  let codes: { code: number; data?: { biz_code: number } | undefined } | undefined
  let validationError: z.ZodError | undefined
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > maxBytes) {
        stage = 'body-limit'
        throw new PlatformAuthError('protocol')
      }
      chunks.push(next.value)
    }
    stage = 'parse-json'
    const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const responseCodes = z.object({ code: z.number().int(), data: z.object({ biz_code: z.number().int() }).optional() }).safeParse(payload)
    if (responseCodes.success) codes = responseCodes.data
    const authorization = z.object({ code: z.literal(40003) }).safeParse(payload)
    if (authorization.success && new Headers(init.headers).has(ACCOUNT_TOKEN_HEADER)) {
      throw new AccountUnauthorizedError()
    }
    stage = 'envelope'
    const parsed = envelope.safeParse(payload)
    if (!parsed.success) {
      validationError = parsed.error
      throw new PlatformAuthError('protocol')
    }
    stage = 'business-code'
    const { biz_code: bizCode, biz_data: bizData } = parsed.data.data
    if (bizCode !== 0 && !business) {
      // TODO(product-error-ui): Apply product-defined copy and UI behavior for the supplied biz_code values.
      // Business failures use the existing generic failure UI until then; backend messages stay Host-only.
      throw new PlatformAuthError('protocol')
    }
    return { bizCode, bizData }
  } catch (error) {
    if (!callerCancelled(signal)) console.error('[deepseek-account] response rejected', {
      path, status: response.status, stage, code: codes?.code, bizCode: codes?.data?.biz_code,
      issues: validationError?.issues.map(issue => ({ path: issue.path, code: issue.code })),
      errorCode: error instanceof PlatformAuthError ? error.code : 'protocol',
    })
    if (error instanceof PlatformAuthError) throw error
    throw new PlatformAuthError('protocol')
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/**
 * Accept a browser-accessible loopback HTTP origin for local or SSH-forwarded login.
 * @param value - loopback HTTP origin with an explicit port supplied by the authenticated initiating client.
 * @returns normalized origin; remote domains and path-based proxies are unsupported.
 */
export function loginOrigin(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new PlatformAuthError('protocol') }
  const explicitPort = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([0-9]+)\/?$/i.exec(value)?.[1]
  if (explicitPort === undefined || Number(explicitPort) === 0
    || url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new PlatformAuthError('protocol')
  }
  return `${url.protocol}//${url.hostname}:${Number(explicitPort)}`
}
