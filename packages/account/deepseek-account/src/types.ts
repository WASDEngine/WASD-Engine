/** Client-supplied request identity and client-safe account state; credentials never cross this projection. */
import type {} from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Identity of the requesting UI for one account operation; the Host derives Platform request headers from it. */
export interface AccountClientMetadata {
  readonly version: string
  /** Active UI language; only its primary subtag selects the Platform wire locale. */
  readonly locale: string
  /** Offset from UTC in seconds, positive east of Greenwich. */
  readonly timezoneOffsetSeconds: number
}

/** Identity of one local login attempt, unrelated to the platform request ID. */
export type SignInAttemptId = Branded<'SignInAttemptId'>
/**
 * Safe failure codes rendered through the caller's locale dictionary.
 * `no-response`: fetch returned no Response; `network`: HTTP or account-detail retrieval failure.
 * `protocol`: invalid response or authorization data; `expired`: authorization expired;
 * `storage`: local credential access or commit failed.
 */
export type SignInErrorCode = 'no-response' | 'network' | 'protocol' | 'expired' | 'storage'
/** Latest login attempt, including terminal outcomes until the next attempt. */
export interface SignInAttemptView {
  readonly id: SignInAttemptId
  readonly phase: 'initializing' | 'waiting-browser' | 'exchanging' | 'committing' | 'succeeded' | 'cancelled' | 'expired' | 'failed'
  readonly authorizeUrl?: string
  readonly expiresAt?: number
  readonly errorCode?: SignInErrorCode
}
/** Browser destinations derived from the Host's platform configuration; never carry tokens. */
export interface AccountLinks {
  readonly usageUrl: string
  readonly topUpUrl: string
}
/** Stored-account presence is not a claim that the server has validated its token. */
export interface AccountView {
  readonly status: 'signed-out' | 'credential-stored'
  readonly links: AccountLinks
  readonly attempt: SignInAttemptView | null
}

/** Ordered account stream item; every item carries the latest safe state. */
export interface AccountUpdate {
  /** Initial state and progress use snapshot; credential writes and removal use credentials-changed. */
  readonly type: 'snapshot' | 'credentials-changed'
  readonly state: AccountView
}

/** Platform account identifier supplied by the current-user endpoint. */
export type AccountUserId = Branded<'AccountUserId'>
/** Display identity; contacts retain Platform masking. */
export interface AccountProfile {
  readonly id: AccountUserId | null
  readonly name: string | null
  readonly contact: string | null
  /** Profile image URL supplied by Platform, absent when no picture is configured. */
  readonly avatarUrl?: string | null
}
/** Platform recharge or bonus wallet balance; decimal strings retain server precision. */
export interface AccountWallet {
  readonly currency: 'CNY' | 'USD'
  readonly balance: string
}
/**
 * WASD Engine: how much of the plan's monthly AI usage is left, which the WASD Engine account service reports with
 * the wallets in place of a dollar balance; other services report none. On Free, which includes no monthly AI usage,
 * the service reports the credits left as a share of the free credits, which each computer gives once, to the first
 * account that signs in on it, and which do not refresh.
 */
export interface AccountAllowance {
  /** Whole percent left, from 0 to 100, rounded down so it never shows more than is left. */
  readonly remainingPercent: number
  /** Exact share left, from 0 to 1; above 0 while anything is left, even when {@link remainingPercent} is 0. */
  readonly remainingShare: number
  /**
   * When the allowance refreshes, as an ISO 8601 timestamp; absent when the usage does not refresh: the credits of a
   * Free account.
   */
  readonly refreshesAt?: string
  /**
   * When the account's plan ends, as an ISO 8601 timestamp, while it is set to end instead of renewing, whether the
   * account can take it up again ({@link cancelledPlan}) or not, as after a payment that failed; absent while the plan
   * renews, and once it has ended.
   */
  readonly planEndsAt?: string
  /**
   * Credits left, from referrals and auto recharge, which the account spends once the allowance is used up, as the
   * whole percent of the plan's monthly allowance, rounded down: 0 while they come to less than 1% of it, above 100
   * while they come to more than a month's allowance. Absent while none are left.
   */
  readonly creditsPercent?: number
  /**
   * The account's auto recharge; absent while the account cannot turn it on, which on Free it never can, so there only
   * one that is still on is reported.
   */
  readonly autoRecharge?: AccountAutoRecharge
  /**
   * Why auto recharge turned off by itself, as after a charge that failed or a payment that was given back, for an account
   * without {@link autoRecharge}, as on Free, where no switch turns it on again; absent otherwise.
   */
  readonly rechargeFailure?: string
  /** More AI usage that the account can buy once; absent while it cannot, as on Free and on the Unlimited tier. */
  readonly buyCredits?: AccountCreditsOffer
  /**
   * True while the account is on WASD Engine's Unlimited tier, which has no monthly limit: the percent and share then
   * report everything left, and the service reports no credits or auto recharge. Absent otherwise.
   */
  readonly unlimited?: true
  /** The account's plan; absent from services that do not report it. */
  readonly plan?: 'free' | 'pro' | 'max' | 'ultra'
  /**
   * Whether the allowance and the credits are used up: the service then refuses the account's AI usage, unless auto
   * recharge, on and below its limit, buys more first. Absent from services that do not report it.
   */
  readonly usedUp?: boolean
  /**
   * True while a Free account is out of AI usage because another account got the free credits of its computer; absent
   * otherwise, also once the account has used AI credits that it got in another way.
   */
  readonly freeCreditRefused?: true
  /**
   * The service's offer of Pro to a Free account that never had a plan, for apps whose summary request names the
   * offer; absent otherwise.
   */
  readonly proOffer?: AccountProOffer
  /**
   * The question what stopped the account on the page where a card is entered for a plan, once it left that page without
   * starting the plan, for apps whose summary request names the question; absent otherwise, and once it was answered.
   */
  readonly checkoutQuestion?: AccountCheckoutQuestion
  /**
   * The plan that the account cancelled, which it can take up again; absent while its plan renews, and for an account
   * that never cancelled one.
   */
  readonly cancelledPlan?: AccountCancelledPlan
  /**
   * The question why the account cancelled its plan, which the website did not ask, for apps whose summary request names
   * the question; absent otherwise, and once it was answered.
   */
  readonly cancelQuestion?: AccountCancelQuestion
  /**
   * The open payment for the account's plan, which still runs, for apps whose summary request names it; absent otherwise.
   * While it is open, the service offers the account nothing else: no auto recharge, no purchase, no other plan, and no
   * usage reset.
   */
  readonly planPayment?: AccountPlanPayment
  /** The next bigger plan, which the out-of-usage tile offers; absent on the top plan and while the account cannot subscribe. */
  readonly nextPlan?: AccountNextPlan
  /** The usage resets the account holds; absent while it holds none. */
  readonly usageResets?: AccountUsageResets
}
/**
 * WASD Engine: a payment for the account's plan that did not go through, as the service says how it stands: `failed`, the
 * account can pay it, with the same card or another one; `confirm`, the account's bank wants its customer to confirm it;
 * `on-its-way`, it was made, and arrives within days; or `ending`, there is nothing to pay any more, and the service is
 * ending the plan. The service's plans page takes the payment, never the app. Why it failed is not reported.
 */
export interface AccountPlanPayment {
  readonly state: 'failed' | 'confirm' | 'on-its-way' | 'ending'
  /** The plan that the payment is for. */
  readonly plan: 'pro' | 'max' | 'ultra'
  /** The plan's last day unless the payment goes through, as `YYYY-MM-DD`. */
  readonly lastDay: string
  /** True while the rest of the month's AI usage waits for the payment; absent otherwise. */
  readonly holdsUsage?: true
}
/**
 * WASD Engine: the usage resets the account holds, which the people who run the service send. Each one sets the plan's
 * monthly AI usage back to all of it, once, or a Free account's credits back to all of the free credits.
 * The service uses the one that expires first, and reports none that has expired.
 */
export interface AccountUsageResets {
  /** How many the account holds; at least 1. */
  readonly held: number
  /** The reset used next, which a request to use one names, so that it uses that reset or none. */
  readonly next: AccountUsageResetId
  /** Whether one would change anything now: false while all of the usage, or of the free credits, is left. */
  readonly usable: boolean
  /** The last day the reset used next works, as `YYYY-MM-DD`; absent when none of them expires. */
  readonly expiresOn?: string
  /** Why the account got resets that it still holds, newest first; absent when all came without a reason. */
  readonly promotions?: readonly AccountPromotion[]
}
/** WASD Engine: opaque identity of one usage reset, which the account service gives it. */
export type AccountUsageResetId = Branded<'AccountUsageResetId'>
/** WASD Engine: opaque identity of one reason for usage resets, for as long as the account service reports it. */
export type AccountPromotionId = Branded<'AccountPromotionId'>
/**
 * WASD Engine: what a usage reset was sent for, such as a holiday, in the words of the people who run the service,
 * which are the same in every language. They are plain text.
 */
export interface AccountPromotion {
  readonly id: AccountPromotionId
  /** The drawing that goes with the words. */
  readonly icon: AccountPromotionIcon
  /** The headline; never empty. */
  readonly title: string
  /** The sentences under the headline; absent when it has none. */
  readonly message?: string
  /** The last day the reset works, as `YYYY-MM-DD`; absent when it does not expire. */
  readonly expiresOn?: string
}
/** WASD Engine: the drawings an {@link AccountPromotion} can have; one that this version does not know is a gift. */
export type AccountPromotionIcon = 'christmas' | 'gift' | 'party' | 'heart'
/**
 * WASD Engine: the next bigger plan, with its price and about how much media its monthly AI usage makes, each figure
 * on its own and rounded down by the service; never the usage in dollars.
 */
export interface AccountNextPlan {
  readonly plan: 'pro' | 'max' | 'ultra'
  /** What the plan costs each month, in US cents. */
  readonly monthlyCents: number
  /** About how many images its monthly AI usage makes. */
  readonly images: number
  /** About how many minutes of music its monthly AI usage makes. */
  readonly musicMinutes: number
}
/**
 * WASD Engine: the offer of Pro that the service makes the account, with the terms the app words: the first month at a
 * price or a percent off, or Pro at its price from the start. Every offer's checkout asks for a card, and Pro renews at
 * {@link AccountProOfferLink.monthlyCents} after the offer until it is cancelled.
 */
export type AccountProOffer = AccountProOfferLink & (
  | { readonly kind: 'first-month-price'; readonly firstMonthCents: number }
  | { readonly kind: 'first-month-percent-off'; readonly percentOff: number }
  | { readonly kind: 'full-price' }
)
/** What every {@link AccountProOffer} has. */
export interface AccountProOfferLink {
  /** The service's plans page that opens the offer's checkout, on the configured account service origin. */
  readonly url: string
  /** Pro's monthly price once the offer ends, in US cents. */
  readonly monthlyCents: number
  /**
   * True while the offer should show only where the account looks for it, since the account said that it was just looking
   * and has more than a little of its free AI usage left; absent otherwise.
   */
  readonly quiet?: true
}
/**
 * WASD Engine: the question what stopped an account that opened the page where a card is entered for a plan, and left it
 * without starting the plan. The service asks it once.
 */
export interface AccountCheckoutQuestion {
  /** The visit to that page which the question is about, which an answer names. */
  readonly visit: AccountCheckoutVisitId
  /** The plan that the page was for. */
  readonly plan: 'pro' | 'max' | 'ultra'
}
/** WASD Engine: opaque identity of one visit to the page where a card is entered, which the account service gives it. */
export type AccountCheckoutVisitId = Branded<'AccountCheckoutVisitId'>
/**
 * WASD Engine: an answer to an {@link AccountCheckoutQuestion}, as the service names it. `other` comes with the user's own
 * words, and `closed` says that the user closed the question without an answer.
 */
export type AccountCheckoutAnswer = 'just_looking' | 'too_expensive' | 'ongoing_charges' | 'card_problem' | 'other' | 'closed'
/** WASD Engine: what the app shows an account after its answer to an {@link AccountCheckoutQuestion}. */
export interface AccountCheckoutFollowUp {
  /** `kept`, or `gone` when there is nothing to ask the account any more, as once it started a plan. */
  readonly outcome: 'kept' | 'gone'
  /** The page to go on to, with the terms it has now; absent when the answer leads to none. */
  readonly offer?: AccountCheckoutOffer
  /** Why the last card was declined, as far as the account may know; absent while nothing is known. */
  readonly decline?: AccountCardDecline
  /** The names of the other ways to pay that the page may show, such as Apple Pay; absent when there are none. */
  readonly ways?: readonly string[]
}
/** WASD Engine: the page where a card is entered for a plan, with the plan's terms there: an offer's, or its price. */
export type AccountCheckoutOffer = AccountProOffer & { readonly plan: 'pro' | 'max' | 'ultra' }
/**
 * WASD Engine: why a card was declined: too little money on it, details that the bank does not know, a confirmation that
 * did not finish, or `declined` for every other reason, which the service does not tell apart.
 */
export type AccountCardDecline = 'funds' | 'details' | 'confirmation' | 'declined'
/**
 * WASD Engine: a plan that the account cancelled, as the service says what taking it up again does: while the plan still
 * runs, it renews again, and nothing is charged before {@link endsAt}; once it ended, it starts anew, and the account's
 * saved card is charged a month at once.
 */
export interface AccountCancelledPlan {
  readonly plan: 'pro' | 'max' | 'ultra'
  /** Whether the plan has ended, so that taking it up again charges the saved card at once. */
  readonly ended: boolean
  /** What the plan costs each month, in US cents. */
  readonly monthlyCents: number
  /** When the plan ends or ended, as an ISO 8601 timestamp; absent while the service does not know. */
  readonly endsAt?: string
}
/**
 * WASD Engine: what became of taking a cancelled plan up again: `renews`, the plan that still ran goes on; `started`, the
 * plan that ended began anew, and its first month was charged; `already`, the account has a plan that renews, so nothing
 * changed; `changed`, taking it up again would do something else than the request said, so nothing changed either; or
 * `page`, no saved card could be charged, and the account can start the plan on a page of the service.
 */
export type AccountResubscribed =
  | {
    readonly outcome: 'renews' | 'started' | 'already'
    /** The plan that the account has now. */
    readonly plan: 'pro' | 'max' | 'ultra'
    /** When it renews next, as an ISO 8601 timestamp; absent while the service does not know. */
    readonly renewsAt?: string
  }
  | { readonly outcome: 'changed' }
  | {
    readonly outcome: 'page'
    /** The service's plans page, on the configured account service origin, which starts the plan. */
    readonly url: string
  }
/** WASD Engine: the question why an account cancelled its plan. The service asks it once for each cancellation. */
export interface AccountCancelQuestion {
  /** The cancellation that the question is about, which an answer names. */
  readonly cancellation: AccountCancellationId
  /** The plan that the account cancelled. */
  readonly plan: 'pro' | 'max' | 'ultra'
}
/** WASD Engine: opaque identity of one cancellation of a plan, which the account service gives it. */
export type AccountCancellationId = Branded<'AccountCancellationId'>
/**
 * WASD Engine: an answer to an {@link AccountCancelQuestion}, as the service names it, which can come with the user's own
 * words; `closed` says that the user closed the question without an answer.
 */
export type AccountCancelAnswer =
  'one_month' | 'too_expensive' | 'not_using' | 'runs_out' | 'quality' | 'missing' | 'other' | 'closed'
/** WASD Engine: what became of an answer to an {@link AccountCancelQuestion}. */
export interface AccountCancelFollowUp {
  /** `kept`, or `gone` when the service has no such cancellation of the account. */
  readonly outcome: 'kept' | 'gone'
}
/**
 * WASD Engine: auto recharge, which charges the account's saved card for more credits each time less AI usage is left
 * than the account chose, or none is. The service reports what each recharge charges, never how much usage it adds.
 */
export interface AccountAutoRecharge {
  /** Whether auto recharge is on. */
  readonly enabled: boolean
  /** Why it turned off by itself, as after a charge that failed or a payment that was given back; absent otherwise. */
  readonly failure?: string
  /**
   * True while another recharge would take what auto recharge charged this month past its limit, so it charges no more
   * until {@link AccountRechargeChoice.chargesAgainAt} or until the account raises the limit; absent otherwise.
   */
  readonly capped?: true
  /** What each recharge charges the card; absent from services that do not report it. */
  readonly price?: AccountRechargePrice
  /** When it charges, and what the account may choose; absent from services that let it choose nothing. */
  readonly choice?: AccountRechargeChoice
}
/** WASD Engine: when auto recharge charges the card, how much, and the most in a month, as the account chooses them, in US cents. */
export interface AccountRechargeTerms {
  /** The card is charged once less than this much AI usage is left; 0 charges it once none is. */
  readonly belowCents: number
  /** What each recharge charges, at least twice `belowCents`, so that one recharge is always enough. */
  readonly chargeCents: number
  /** The most that auto recharge charges in a month; what the account buys once does not count against it. */
  readonly limitCents: number
}
/** WASD Engine: when auto recharge charges the card now, and what the account may choose, in US cents. */
export interface AccountRechargeChoice {
  /** The card is charged once less than this much AI usage is left; 0 charges it once none is. */
  readonly belowCents: number
  /** The least `belowCents`; 0 only while auto recharge is on since before accounts could choose. */
  readonly belowMinCents: number
  /** The most `belowCents`; one of more than half the charge is refused whatever this is. */
  readonly belowMaxCents: number
  /** The least that a recharge charges. */
  readonly chargeMinCents: number
  /** The most that a recharge charges. */
  readonly chargeMaxCents: number
  /** The most that auto recharge charges in a month. */
  readonly limitCents: number
  /**
   * The limits are multiples of this: the least is one recharge, and the most `maxCharges` of them, each rounded up to
   * such a multiple.
   */
  readonly limitStepCents: number
  /** How many times a month auto recharge charges the card at most, whatever the limit. */
  readonly maxCharges: number
  /** What auto recharge charged this month, which with another recharge must stay within the limit. */
  readonly chargedCents: number
  /**
   * The least `belowCents` with which the account's next AI usage charges the card, since less than that is left now,
   * as long as the limit has room for another recharge; absent while none does. The service reports it in place of the
   * amount that is left.
   */
  readonly chargesFromCents?: number
  /**
   * While the limit has no room for another recharge, when it has again on these terms, as an ISO 8601 timestamp: a plan
   * that started within the month does not start the limit over, so this may be another day than the one on which the
   * plan's usage refreshes. Absent while the limit has room, and from services that do not report it.
   */
  readonly chargesAgainAt?: string
  /**
   * True once auto recharge charged the card `maxCharges` times this month, so that it charges no more until
   * {@link chargesAgainAt}, whatever the limit; absent otherwise.
   */
  readonly noMoreCharges?: true
  /** How many images the AI usage of a recharge makes for each US dollar it charges, not rounded. */
  readonly imagesPerUsd?: number
  /** How many minutes of music the AI usage of a recharge makes for each US dollar it charges, not rounded. */
  readonly musicMinutesPerUsd?: number
}
/**
 * WASD Engine: more AI usage that the account can buy once, which charges its saved card and never expires. The service
 * reports what it costs and about what it makes, never how much usage it adds.
 */
export interface AccountCreditsOffer {
  /** What the card is charged, once, in US cents. */
  readonly cents: number
  /** About how many images it makes, rounded down, when it makes nothing else. */
  readonly images: number
  /** About how many minutes of music it makes, rounded down, when it makes nothing else. */
  readonly musicMinutes: number
  /**
   * The terms on which auto recharge turns on with the purchase when the account asks for that, which the control that
   * asks says; absent while auto recharge is on.
   */
  readonly eachTime?: AccountRechargeTerms
  /** True while the account is about to run out of AI usage, so that it can buy more before it does; absent otherwise. */
  readonly low?: true
}
/** WASD Engine: opaque identity of one press of the button that buys more AI usage, a UUID that the app makes for it. */
export type AccountPurchaseId = Branded<'AccountPurchaseId'>
/** WASD Engine: one press of the button that buys an {@link AccountCreditsOffer}, with what the button said. */
export interface AccountCreditsPurchase {
  /** The press. One that is sent again under the same identity, as after a lost answer, never charges twice. */
  readonly press: AccountPurchaseId
  /** The price that the button said, in US cents: the service charges it or nothing. */
  readonly cents: number
  /** The terms that the box beside the button said, when it was ticked, which turns auto recharge on with the purchase. */
  readonly eachTime?: AccountRechargeTerms
}
/**
 * WASD Engine: what became of an {@link AccountCreditsPurchase}: `bought`, the AI usage is there; `pending`, the payment
 * still goes through and brings it once it did; `changed`, the account or the price is not what the button said any
 * more, so nothing was charged; `unknown`, nobody can say yet whether the card was charged, and the AI usage arrives by
 * itself if it was; or `page`, no saved card could be charged, and the account can pay on a page of the service.
 */
export type AccountCreditsBought =
  | {
    readonly outcome: 'bought' | 'pending' | 'changed' | 'unknown'
    /** Whether auto recharge is on now. */
    readonly autoRecharge: boolean
  }
  | {
    readonly outcome: 'page'
    /** The service's page that takes the payment, on the configured account service origin, to open in the browser. */
    readonly url: string
  }
/** WASD Engine: what each auto recharge charges the account's saved card, or the next card it saves. */
export interface AccountRechargePrice {
  /** The charge, in US cents. */
  readonly cents: number
  /** The plan whose month costs as much; absent when none does. */
  readonly samePricePlan?: 'pro' | 'max' | 'ultra'
}
/**
 * WASD Engine: the account's referral link, which earns the account free credits when people create accounts through
 * it; the service reports no amount.
 */
export interface AccountReferral {
  /** The link to share: the account service's front page with the account's referral code. */
  readonly url: string
  /** How many accounts that signed up through the link were let in. */
  readonly joined: number
  /**
   * How many people signed up through the link and are not let in yet, as many of them as the link's owner may see; absent
   * when the service is an earlier one, which does not report them.
   */
  readonly onTheWay?: number
}
/**
 * WASD Engine: one of the account's dedicated game servers, which keep a multiplayer game's world online, or several
 * alike that no game uses.
 */
export interface AccountGameServer {
  /** The size's name, the same in every language: Small, Medium, Large, or XL. */
  readonly size: string
  /**
   * What covers the server: the account's plan, a free grant, or a payment; absent while nothing does, as for a
   * suspended server and a purchase that waits for the user's confirmation.
   */
  readonly covered?: 'included' | 'granted' | 'paid'
  /**
   * `unused` while it is ready for a game and none uses it, else the state as the service names it: a used server's, such
   * as `running`, or what keeps a game from a server that none uses, `suspended` while it is not paid for and
   * `awaiting_confirmation` while it waits for the user to confirm a change.
   */
  readonly state: string
  /** How many servers the entry stands for; above 1 only for those that no game uses. */
  readonly count: number
  /** The server's name; absent while no game uses it. */
  readonly name?: string
  /** The title of the server's game; absent while no game uses it. */
  readonly game?: string
}
/** WASD Engine: the account's dedicated game servers, whether a game uses them or not. */
export interface AccountGameServers {
  /** The account's plan, which includes one of them on Pro, Max, and Ultra. */
  readonly plan: 'free' | 'pro' | 'max' | 'ultra'
  /** How many servers the account has. */
  readonly total: number
  /** How many of them are `unused`. */
  readonly unused: number
  /** The servers, the unused ones first; the service lists the first 20 entries. Never empty. */
  readonly servers: readonly AccountGameServer[]
}
/** WASD Engine: the outcome of switching auto recharge on or off, or of saving when it charges and how much. */
export interface AccountAutoRechargeChange {
  /** Whether auto recharge is on now. */
  readonly enabled: boolean
  /**
   * The account service's page that saves a card, to open in the browser; auto recharge turns on once the card is
   * saved. Absent when no card is needed.
   */
  readonly cardUrl?: string
}
/**
 * WASD Engine: what became of a request to use a usage reset: `used`, and the usage is back to all of it; `full`, all of
 * it was left already, so the account keeps the reset; `already`, the reset was used before, so the request changed
 * nothing; or `none`, the account holds no such reset any more, as after the reset's last day.
 */
export type AccountUsageResetOutcome = 'used' | 'full' | 'already' | 'none'
/** Independent query outcomes allow profile and balance failures to render separately. */
export interface AccountDetails {
  readonly profile: { readonly status: 'ready'; readonly value: AccountProfile } | { readonly status: 'failed' }
  readonly balance: { readonly status: 'ready'; readonly value: readonly AccountWallet[]; readonly bonusWallets: readonly AccountWallet[]; readonly allowance?: AccountAllowance; readonly referral?: AccountReferral; readonly gameServers?: AccountGameServers } | { readonly status: 'failed' }
}

/** Opaque string notification identity; stable across devices, sign-ins, and languages. */
export type AccountNotificationId = Branded<'AccountNotificationId'>
/** Presentation, any non-dismiss action click, or explicit dismissal; independent of backend consumption. */
export type AccountNotificationEvent = 'displayed' | 'cta_clicked' | 'dismissed'
/** Client action supported by the account notification presentation. */
export interface AccountNotificationAction {
  readonly label: string
  readonly style: 'primary' | 'secondary'
  readonly target: { readonly type: 'app_route'; readonly name: AccountNotificationRoute } | { readonly type: 'dismiss' }
}
/**
 * What a notification's button opens: Account settings, or, on WASD Engine, the account service's plans page, where an
 * open payment for the account's plan is made.
 */
export type AccountNotificationRoute = 'account' | 'plans'
/** One account notification with server-localized plain text and actions. */
export interface AccountNotification {
  readonly id: AccountNotificationId
  readonly createdAt: string
  /** Display deadline; null means the notification never expires. */
  readonly displayUntil: string | null
  readonly title: string
  readonly body: string
  readonly actions: readonly AccountNotificationAction[]
  /** Optional business data, retained independently of the localized copy. */
  readonly data?: JsonValue
}
/** Unconsumed notifications in server order, without account-profile data. */
export interface AccountNotificationBatch {
  /** Positive delay in seconds before querying again, within the browser timer range. */
  readonly nextPollAfterSeconds: number
  readonly notifications: readonly AccountNotification[]
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Server rejection removed the current account credential; this notification is not replayed.
     * @mode emit
     */
    'deepseek-account/session-expired'(): void
    /** An account model request requires the user to sign in.
     * @mode emit
     */
    'deepseek-account/model-sign-in-required'(): void
  }
}

/**
 * The account credential released for one request destination, as the request
 * carries it. Host-only: it holds the token and never crosses the Remote.
 */
export interface AccountRequestCredential {
  /** Request headers ready to send, including the account token and any client identity. */
  readonly headers: Readonly<Record<string, string>>
  /** Credential-only headers for cache scopes. When omitted, {@link headers} already contains only credentials. */
  readonly credentialHeaders?: Readonly<Record<string, string>> | undefined
  /**
   * Remove the stored token after the destination rejected it, unless a newer
   * sign-in replaced it. The removal runs on the account service mounted when
   * this is called, so a reload between the request and the rejection does
   * not keep the token; without a mounted service the token stays for the
   * next one to reject. Storage failures are contained: the caller reports
   * the destination's rejection, and the next rejection retries the removal.
   * @returns settlement after the removal attempt.
   */
  reject(): Promise<void>
  /**
   * Aborts when the account signs out of the sign-in this token belongs to, by the user or after a rejection, once
   * `deepseek-account/signed-out` listeners have run. A consumer ends the request that carries the token. It stays
   * unaborted when the account service that released it has been unloaded, because no sign-out reaches it then.
   */
  readonly revoked: AbortSignal
}

/**
 * What the server answered to a chat-history export request: `created` started a new export task, `exists` refused
 * because an earlier task is still running or its result is recent, and `no-chat-user` means the account has never
 * used DeepSeek chat.
 */
export type ChatHistoryExportRequestOutcome = 'created' | 'exists' | 'no-chat-user'

/** The account's latest chat-history export task on the server. */
export type ChatHistoryExport =
  /** The account has never used DeepSeek chat. */
  | { readonly status: 'no-chat-user' }
  /** No export was ever requested. */
  | { readonly status: 'none' }
  /** The latest export's result is past its retention. */
  | { readonly status: 'expired' }
  /** The latest export waits for a worker, is being written, or failed. */
  | { readonly status: 'queued' | 'running' | 'failed' }
  | {
    readonly status: 'finished'
    /** Signed link to the export ZIP; fetching it needs no credential. HTTPS, or loopback HTTP under `allowLoopbackHttp`. */
    readonly downloadUrl: string
    /** When the server finished the export, in Unix milliseconds. */
    readonly exportedAt: number
  }

/**
 * Chat-history export requests of one sign-in. Host-only. Both requests use the grant stored when the access was
 * opened and answer null once that grant is replaced or removed, without sending a request.
 */
export interface ChatHistoryExportAccess {
  /**
   * Ask the server to start a chat-history export.
   * @param signal - caller cancellation.
   * @returns what the server answered, or null if signed out or the grant changed.
   */
  request(signal: AbortSignal): Promise<ChatHistoryExportRequestOutcome | null>
  /**
   * Read the account's latest chat-history export task.
   * @param signal - caller cancellation.
   * @returns the task, or null if signed out or the grant changed.
   */
  read(signal: AbortSignal): Promise<ChatHistoryExport | null>
}

/** Host-only credentials for an embedded Platform document; never expose through account RPC. */
export interface PlatformSession {
  readonly origin: string
  readonly token: string
  /** Stable issuer account ID from the last successful profile read; null requires disposable browser storage. */
  readonly userId: AccountUserId | null
  /** Optional dist query value selecting the embedded frontend deployment. */
  readonly embeddedPageDist?: string
  /** Host-only deployment request headers; the consuming client adds its own dynamic identity, and neither reaches renderer bootstrap. */
  readonly requestHeaders?: Readonly<Record<string, string>>
}
