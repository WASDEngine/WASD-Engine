/** Account settings registration and reconnecting Remote subscription. */
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import type { TranscriptViewMode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {
  AccountAssetLibrary,
  AccountAutoRechargeChange, AccountRechargeTerms, AccountCancelAnswer, AccountCancelFollowUp, AccountCancellationId, AccountCancelledPlan,
  AccountCheckoutAnswer, AccountCheckoutFollowUp, AccountCheckoutVisitId, AccountClientMetadata, AccountCreditsBought,
  AccountCreditsPurchase, AccountResubscribed, AccountUpdate, AccountDetails, AccountUsageResetId, AccountUsageResetOutcome,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { OnboardingChange } from './onboarding-contract.ts'
import type { PlatformBridge } from './PlatformOverlay.tsx'
import { ContactConfig, CONTACT_CONFIG_GLOBAL } from '../contact-config.ts'
import { contactUrl } from './contact-url.ts'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { BrowserLogin } from './browser-login.ts'
import { AccountOnboarding } from './AccountOnboarding.tsx'
import { AccountPlatformHost, type AccountPlatformHostInjected } from './AccountPlatformHost.tsx'
import { AccountMenu } from './AccountMenu.tsx'
import { AccountNotices } from './AccountNotices.tsx'
import { createPlatformPages, type PlatformPages } from './platform-pages.ts'
import { AccountSection, type AccountSnapshot, type AccountSectionInjected } from './AccountSection.tsx'
import { accountClientMetadata } from './client-metadata.ts'
import { en, ja, es, fr, de, ru, pt, zh, type AccountKey } from './locales.ts'
import { brandAccountDictionaries, type WasdengineAccountKey } from './wasdengine-copy.ts'
import { HeroGreeting, type HeroGreetingInjected } from './HeroGreeting.tsx'
import {
  AGENT_LOGOS_SLOT, AGENTS_STEP_SLOT, WasdengineDesktopOnboardingEntry, type WasdengineDesktopOnboardingInjected,
} from './wasdengine-onboarding-agents.tsx'
import { AREAS_STEP_SLOT } from './wasdengine-onboarding-areas.ts'
import { ENGINES_STEP_SLOT } from './wasdengine-onboarding-engines.ts'
import { createLibraryOffer, followIntroductionChoice } from './wasdengine-onboarding-library.tsx'
import { withAssetLibrary } from './wasdengine-asset-library.tsx'
import { createAssetLibraryPictures } from './wasdengine-asset-library-pictures.ts'
import { createAssetLibraryDialog, wasdengineAssetLibrary } from './wasdengine-asset-library-dialog.tsx'
import {
  usageUsedUp, WasdengineQuotaHandoff, WasdengineUsageStatus, WasdengineUsageTile,
  type WasdengineQuotaHandoffInjected, type WasdengineUsageTileInjected,
} from './wasdengine-usage-tile.tsx'
import {
  wasdengineSidebarBuyMore, wasdengineSidebarCancelQuestion, wasdengineSidebarCheckoutQuestion, wasdengineSidebarGameServers,
  wasdengineSidebarLowCreditsCard, wasdengineSidebarPromotionCard, wasdengineSidebarProOffer, wasdengineSidebarResubscribe,
  wasdengineSidebarUsage, wasdengineUsageReads,
} from './wasdengine-sidebar-usage.ts'
import { signedInAllowance } from './wasdengine-allowance.tsx'
import { createBuyMore, wasdengineBoughtMore, type BuyMoreInjected } from './wasdengine-buy-more.tsx'
import { createCancelQuestion } from './wasdengine-cancel-question.tsx'
import { createCheckoutQuestion } from './wasdengine-checkout-question.tsx'
import { LOW_CREDITS_CARD, lowCreditsOffer } from './wasdengine-low-credits-card.tsx'
import { createClosedPromotions } from './wasdengine-promotion-card.tsx'
import { shownQuestion } from './wasdengine-question-card.tsx'
import { createKeptReferral } from './wasdengine-referral.ts'
import { createResubscribe, wasdengineResubscribed } from './wasdengine-resubscribe.tsx'
import { wasdengineFirstRunOffer } from './wasdengine-first-run-offer.tsx'
import { createUsageReset, wasdengineUsageReset, withAllUsageLeft } from './wasdengine-usage-reset.tsx'
import { proOfferLabel, proOfferTerms } from './wasdengine-pro-offer-copy.ts'
import { DESKTOP_ONBOARDING_NAMESPACE, type OnboardingSettings } from '../onboarding-settings.ts'
import { DesktopOnboardingController } from './onboarding-state.ts'
import { readOnboardingApiKeyPresence } from './onboarding-credentials.ts'
import { refreshAfterReturn } from './account-refresh.ts'
import { AccountAvatarLoader } from './account-avatar.ts'
export type { AccountSectionInjected, AccountSectionProps } from './AccountSection.tsx'
export type { AccountMenuProps } from './AccountMenu.tsx'
export type { AccountSnapshot } from './AccountSection.tsx'
export type { AccountKey } from './locales.ts'
export type { OnboardingAgentsClassNames, OnboardingAgentsOwner } from './wasdengine-onboarding-agents.tsx'
export type { OnboardingAreasClassNames, OnboardingAreasOwner } from './wasdengine-onboarding-areas.ts'
export type { OnboardingEnginesClassNames, OnboardingEnginesOwner } from './wasdengine-onboarding-engines.ts'
export type { OnboardingStatusOwner } from './wasdengine-onboarding-status.ts'
export type { OnboardingWelcomeArtOwner } from './wasdengine-onboarding-welcome-art.tsx'
// WASD Engine: other plugins read and change the introduction's workflow choice through the form of this plugin's Loader
// entry, `ui-settings-account`.
export type { OnboardingSettings, OnboardingWorkflow } from '../onboarding-settings.ts'
export type { AccountUi, AccountUiState, AccountNotificationsOwnerProps } from './account-ui.ts'
// WASD Engine: what `accountUi.referral` holds.
export type { AccountReferral } from '@deepseek-ai/dsh-deepseek-account/types'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'settings.account': AccountKey | WasdengineAccountKey }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cross-plugin entry to the account sign-in dialog; present while this Peer may watch the account. */
    accountSignIn: {
      /** Show the sign-in dialog and start a browser attempt; call it from the user's click so the tab can preopen. */
      open(): void
    }
  }
}

/** Services required by account settings; `uiResponsive` owns the desktop introduction's `useMediaQuery` prop. */
export const inject = [
  'slots', 'locale', 'remote', 'remote.account', 'remote.models', 'theme', 'configForms', 'remoteAccess', 'uiResponsive',
]
/** Register account UI in Desktop and plain Web clients. @param ctx - client plugin context. */
export function apply(ctx: Context): void {
  const desktop = 'dshDesktop' in globalThis
  ctx.effect(() => ctx.locale.register('settings.account', brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })), 'account: dictionaries')
  const t = ctx.locale.bind('settings.account')
  const page = globalThis as Partial<Record<typeof CONTACT_CONFIG_GLOBAL, unknown>>
  const config = ContactConfig(page[CONTACT_CONFIG_GLOBAL] ?? {})
  let snapshot: AccountSnapshot = {
    view: undefined, details: undefined, avatar: undefined, failed: false, loginVisible: false, desktopOnboardingVisible: desktop,
  }
  // Desktop main opens the authorization page natively; a plain browser opens it in a tab it owns.
  const browser = new BrowserLogin(url => authorizeUrlWithTheme(url, ctx.theme.getTheme().active.colorScheme))
  ctx.effect(() => () => { browser.dispose() }, 'account: pending browser window')
  const listeners = new Set<() => void>()
  const publish = (value: AccountSnapshot) => { snapshot = value; for (const listener of listeners) listener() }
  const avatar = new AccountAvatarLoader((value) => { publish({ ...snapshot, avatar: value }) })
  ctx.effect(() => () => { avatar.dispose() }, 'account: profile picture lifetime')
  /** @param locale - requested language. @returns client metadata with the current timezone. */
  const client = (locale: string) => accountClientMetadata(locale, process.env.DSH_CLIENT_VERSION)
  // WASD Engine: other plugins hold back what needs AI usage while the account has none left and buys no more, and share
  // the account's referral link.
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
  const referral = createKeptReferral({ getSnapshot: () => snapshot, subscribe })
  ctx.effect(referral.follow, 'account: referral link')
  ctx.provide('accountUi', {
    getSnapshot: () => snapshot, clientMetadata: client,
    usedUp: { getSnapshot: () => usageUsedUp(snapshot), subscribe }, referral: referral.link,
  })
  let revision = 0
  let refreshing: Promise<void> | undefined
  const refresh = (): Promise<void> => {
    if (snapshot.view?.status !== 'credential-stored') return Promise.resolve()
    if (refreshing !== undefined) return refreshing
    const generation = revision
    const read = async <K extends keyof AccountDetails>(field: K,
      query: () => Promise<AccountDetails[K] | null>) => {
      let value: AccountDetails[K] | null
      try { value = await query() }
      catch { value = { status: 'failed' } }
      if (value?.status === 'failed') console.error('[deepseek-account] account read failed', { field })
      if (generation === revision && value !== null) publish({ ...snapshot, details: { ...snapshot.details, [field]: value } })
    }
    const request = Promise.all([
      read('profile', async () => {
        const result = await ctx.remote.account.getProfile(client(ctx.locale.getSnapshot().active))
        if (!result.ok) throw new Error('account profile failed')
        if (generation === revision && result.value?.status === 'ready') avatar.setUrl(result.value.value.avatarUrl)
        return result.value
      }),
      read('balance', async () => {
        const result = await ctx.remote.account.getBalance(client(ctx.locale.getSnapshot().active))
        if (!result.ok) throw new Error('account balance failed')
        return result.value
      }),
    ]).then(() => undefined)
    refreshing = request
    void request.finally(() => { if (refreshing === request) refreshing = undefined })
    return request
  }
  ctx.effect(() => () => { revision++ }, 'account: details request lifetime')
  // The account stream, and the reads it starts, follow access to this host's account state.
  ctx.remoteAccess.whenAccess('account/watch', function* () {
    const stream = ctx.remote.$stream<AccountUpdate>({
      name: 'account', open: signal => ctx.remote.account.watch(signal), ended: () => new Error('account stream ended'),
      carrierFailed: () => {
        publish({ ...snapshot, failed: true })
        ctx.emit('account-ui/change', snapshot, true)
      },
    })
    let accountGeneration = 0
    // Read across closures: the disposer ends this grant while the frame loop awaits.
    const grant = { ended: false }
    // Revocation clears shared account state before another access grant can start.
    yield () => {
      grant.ended = true
      revision++
      refreshing = undefined
      avatar.reset()
      browser.dispose()
      const { loginFailed: _loginFailed, ...current } = snapshot
      publish({ ...current, view: undefined, details: undefined, avatar: undefined, failed: false, loginVisible: false })
      ctx.emit('account-ui/change', snapshot, true)
      return stream.dispose()
    }
    void (async () => {
      for await (const frame of stream) {
        // A frame the stream delivered before the revocation is not this grant's to apply.
        if (grant.ended) return
        const credentialsChanged = frame.value.type === 'credentials-changed'
        const view = frame.value.state
        const generationChanged = frame.generation !== accountGeneration
        const reset = credentialsChanged || generationChanged || snapshot.view?.status !== view.status || snapshot.failed
        accountGeneration = frame.generation
        revision++
        refreshing = undefined
        avatar.reset()
        const initialize = view.status === 'credential-stored' && view.attempt?.phase === 'succeeded'
          && snapshot.view?.attempt?.phase !== 'succeeded'
        publish({ ...snapshot, view, details: undefined, avatar: undefined, failed: false })
        browser.update(view)
        frame.accept()
        ctx.emit('account-ui/change', snapshot, reset)
        if (initialize) void (async () => {
          try {
            const initialized = await ctx.remote.models.initializeDefaultModel()
            if (!initialized.ok) console.error('[deepseek-account] default model initialization failed', { reason: 'refused' })
          } catch (_error) {
            console.error('[deepseek-account] default model initialization failed', { reason: 'disconnected' })
          }
        })()
        void refresh()
      }
    })().catch(() => {
      if (!grant.ended) {
        publish({ ...snapshot, failed: true })
        ctx.emit('account-ui/change', snapshot, true)
      }
    })
  })
  const nativePlatform = (globalThis as typeof globalThis & { dshPlatform?: PlatformBridge }).dshPlatform
  // One request channel for the single native Platform view. It always exists
  // so every entry can observe whether a page is showing; only a native bridge
  // lets an entry request one.
  const platformPages = createPlatformPages()
  ctx.effect(() => () => { platformPages.dispose() }, 'account: platform page request')
  // Extensions share explicit refreshes; profile and wallet reads remain coalesced.
  const refreshAccount = async (): Promise<void> => {
    avatar.retry()
    await Promise.all([refresh(), ctx.parallel('account-ui/refresh')])
  }
  /**
   * Narrow the shared channel to one surface's post-return read: only a viewer
   * returning from top-up re-reads, so a superseded page or a plugin teardown
   * never triggers account work.
   * @param reRead - that surface's read after a returned top-up page.
   * @returns the opener that surface injects.
   */
  const platformPageOpener = (reRead: () => Promise<void>): PlatformPages['open'] =>
    (page, onClose) => platformPages.open(page, (reason) => {
      onClose(reason)
      if (reason === 'returned' && page === 'top-up') void refreshAfterReturn(refreshing, reRead)
    })
  // WASD Engine: a change of the account's auto recharge. The balance is read before this settles, so its row in Settings
  // is up to date once the change has ended; also after a failure, since the service may have made the change and only
  // its answer been lost.
  const changeAutoRecharge = async (
    request: (identity: AccountClientMetadata) => ReturnType<typeof ctx.remote.account.setAutoRecharge>,
  ): Promise<AccountAutoRechargeChange | null> => {
    try {
      const result = await request(client(ctx.locale.getSnapshot().active))
      if (!result.ok) throw new Error('account auto recharge failed')
      return result.value
    } finally {
      await refreshAfterReturn(refreshing, refresh)
    }
  }
  // WASD Engine: the auto recharge switch of the AI usage row. It passes the terms on also when there are none, as when it
  // turns auto recharge off: the Remote client counts the arguments, and refuses a call that leaves an optional one out.
  const setAutoRecharge = (enabled: boolean, terms?: AccountRechargeTerms): Promise<AccountAutoRechargeChange | null> =>
    changeAutoRecharge(identity => ctx.remote.account.setAutoRecharge(enabled, identity, terms))
  // WASD Engine: the Save under the sliders of the AI usage row's auto recharge, which never turns it on.
  const saveRechargeTerms = (terms: AccountRechargeTerms): Promise<AccountAutoRechargeChange | null> =>
    changeAutoRecharge(identity => ctx.remote.account.saveRechargeTerms(terms, identity))
  // WASD Engine: use one of the account's usage resets, and read the balance again. An answer that all of the usage is left
  // shows at once. Only a failure waits for that read, since the service may have used the reset and only its answer been
  // lost, which the balance tells.
  const resetUsage = async (reset: AccountUsageResetId): Promise<AccountUsageResetOutcome | null> => {
    let outcome: AccountUsageResetOutcome | null
    try {
      const result = await ctx.remote.account.resetUsage(reset, client(ctx.locale.getSnapshot().active))
      if (!result.ok) throw result.error
      outcome = result.value
    } catch (error) {
      await refreshAfterReturn(refreshing, refresh)
      throw error
    }
    if (outcome === 'used' || outcome === 'full') {
      // A read that began before this answer may bring the usage from before it, so it publishes nothing any more.
      revision++
      refreshing = undefined
      publish(withAllUsageLeft(snapshot))
    }
    void refreshAfterReturn(refreshing, refresh)
    return outcome
  }
  // WASD Engine: keep whether the account contributes to the Asset Library, and read the balance again. The answer shows
  // at once, and nothing else of the account changes with it.
  const setAssetLibrary = async (contribute: boolean, unlessAnswered: boolean): Promise<AccountAssetLibrary | null> => {
    const result = await ctx.remote.account.setAssetLibrary(contribute, unlessAnswered, client(ctx.locale.getSnapshot().active))
    if (!result.ok) throw result.error
    if (result.value !== null) {
      // A read that began before this answer may bring the choice from before it, so it publishes nothing any more.
      revision++
      refreshing = undefined
      publish(withAssetLibrary(snapshot, result.value))
    }
    void refreshAfterReturn(refreshing, refresh)
    return result.value
  }
  // WASD Engine: answer the question what stopped the account at a checkout, and read the balance again, which then no
  // longer asks it and has the offer that the answer led to.
  const answerCheckoutQuestion = async (
    visit: AccountCheckoutVisitId, answer: AccountCheckoutAnswer, words: string,
  ): Promise<AccountCheckoutFollowUp | null> => {
    const result = await ctx.remote.account.answerCheckoutQuestion(visit, answer, words, client(ctx.locale.getSnapshot().active))
    if (!result.ok) throw result.error
    void refreshAfterReturn(refreshing, refresh)
    return result.value
  }
  // WASD Engine: answer the question why the account cancelled its plan, and read the balance again, which then no longer
  // asks it.
  const answerCancelQuestion = async (
    cancellation: AccountCancellationId, answer: AccountCancelAnswer, words: string,
  ): Promise<AccountCancelFollowUp | null> => {
    const result = await ctx.remote.account.answerCancelQuestion(cancellation, answer, words, client(ctx.locale.getSnapshot().active))
    if (!result.ok) throw result.error
    void refreshAfterReturn(refreshing, refresh)
    return result.value
  }
  // WASD Engine: take the account's cancelled plan up again. The balance is read before this settles, so the card is up to
  // date once its spinner goes; also after a failure, since the service may have done it and only its answer been lost.
  const takePlanUpAgain = async (shown: AccountCancelledPlan): Promise<AccountResubscribed | null> => {
    try {
      const result = await ctx.remote.account.resubscribe(shown, client(ctx.locale.getSnapshot().active))
      if (!result.ok) throw result.error
      return result.value
    } finally {
      await refreshAfterReturn(refreshing, refresh)
    }
  }
  // WASD Engine: buy more AI usage once. The balance is read before this settles, so the usage shows once the spinner goes;
  // also after a failure, since the service may have charged the card and only its answer been lost.
  const buyCredits = async (purchase: AccountCreditsPurchase): Promise<AccountCreditsBought | null> => {
    try {
      const result = await ctx.remote.account.buyCredits(purchase, client(ctx.locale.getSnapshot().active))
      if (!result.ok) throw result.error
      return result.value
    } finally {
      await refreshAfterReturn(refreshing, refresh)
    }
  }
  const operations: AccountSectionInjected = {
    avatarFailed: (value) => { avatar.failed(value) },
    apiKeyEntry: config.apiKeyEntry,
    signInRequired: config.signInRequired,
    usageLink: config.usageLink,
    subscribeSessionExpired: listener => ctx.remote.$on('deepseek-account/session-expired', listener),
    subscribeModelSignInRequired: listener => ctx.remote.$on('deepseek-account/model-sign-in-required', listener),
    ...nativePlatform === undefined ? {} : { openPlatformPage: platformPageOpener(refreshAccount) },
    refreshAccount,
    contactUs() {
      // Sample the account, build and environment before awaiting native information, so
      // a profile the read outlasts cannot replace the UID this click reported.
      const profile = snapshot.details?.profile
      const context = {
        uid: profile?.status === 'ready' ? profile.value.id : null,
        version: process.env.DSH_CLIENT_VERSION,
        width: window.screen.width, height: window.screen.height, pixelRatio: window.devicePixelRatio,
      }
      const openForm = (deviceInfo: string): void => {
        window.open(contactUrl(config, { ...context, deviceInfo }), '_blank', 'noopener,noreferrer')
      }
      const readDeviceInfo = (globalThis as typeof globalThis & {
        dshDesktop?: { deviceInfo?: () => Promise<string> }
      }).dshDesktop?.deviceInfo
      if (readDeviceInfo === undefined) {
        // A plain browser, or a Desktop bridge without the optional reader, reports the renderer user agent.
        openForm(navigator.userAgent)
        return
      }
      void (async () => {
        let deviceInfo = ''
        try { deviceInfo = await readDeviceInfo() }
        catch (_error) {
          // Native information is optional; the questionnaire opens without it.
        }
        openForm(deviceInfo)
      })()
    },
    showLogin(visible) { publish({ ...snapshot, loginVisible: visible }) },
    setOnboarding(active) { publish({ ...snapshot, onboarding: active }) },
    hooks: {
      account: {
        getSnapshot: () => snapshot,
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      },
    },
    async start() {
      publish({ ...snapshot, loginVisible: true, loginFailed: false })
      const transport = (globalThis as typeof globalThis & {
        __DSH_TRANSPORT__?: { streamBaseUrl?: string }
      }).__DSH_TRANSPORT__
      const request = async () => {
        const result = await ctx.remote.account.startSignIn(client(ctx.locale.getSnapshot().active),
          desktop && transport?.streamBaseUrl !== undefined ? new URL(transport.streamBaseUrl).origin : window.location.origin,
          desktop ? 'desktop' : 'web')
        if (!result.ok) throw new Error('account start failed')
        return result.value
      }
      try {
        if (desktop) await request()
        else await browser.start(request, () => snapshot.view)
      } catch (error) {
        publish({ ...snapshot, loginFailed: true })
        throw error
      }
    },
    setAutoRecharge,
    saveRechargeTerms,
    askUsageReset: () => { usageReset.ask() },
    setAssetLibrary,
    async cancel(id) { const result = await ctx.remote.account.cancelSignIn(id); if (!result.ok) throw new Error('account cancel failed') },
    async hasRunningAccountTasks() {
      const result = await ctx.remote.account.hasRunningAccountTasks()
      if (!result.ok) throw new Error('account task query failed')
      return result.value
    },
    async signOut() {
      const result = await ctx.remote.account.signOut(client(ctx.locale.getSnapshot().active))
      if (result.ok) return
      throw result.error
    },
  }
  // WASD Engine: the dialog that uses a usage reset, which the promotion card and the AI usage row at the sidebar foot,
  // the row in Settings, and the out-of-usage tile open.
  const usageReset = createUsageReset(operations.hooks.account, resetUsage)
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineUsageReset(ctx, usageReset))
  // WASD Engine: the button that takes a cancelled plan up again, which the card at the sidebar foot has, and the banner
  // after it did.
  const resubscribe = createResubscribe(operations.hooks.account, takePlanUpAgain, refresh)
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineResubscribed(ctx, resubscribe))
  // WASD Engine: the purchase of more AI usage, once, which the out-of-usage tile and the card at the sidebar foot sell,
  // and the banner after it.
  const buyMore = createBuyMore(operations.hooks.account, buyCredits, refresh)
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineBoughtMore(ctx, buyMore))
  const buyMoreUsage: BuyMoreInjected['buyMore'] = (offer, eachTime) => { void buyMore.press(offer, eachTime) }
  // WASD Engine: the pictures of the Asset Library that the introduction's page and the dialog show.
  const libraryPictures = createAssetLibraryPictures(async () => {
    const result = await ctx.remote.account.getAssetLibraryPictures(client(ctx.locale.getSnapshot().active))
    if (!result.ok) throw result.error
    return result.value
  })
  // WASD Engine: the choice to contribute to the Asset Library that the introduction holds for the account service.
  let introductionChoice: HostObservable<boolean | null> | undefined
  if (desktop) {
    const controller = new DesktopOnboardingController(
      ctx.configForms.get<OnboardingSettings>(DESKTOP_ONBOARDING_NAMESPACE),
      ctx.configForms.get<{ transcriptView?: TranscriptViewMode | null; performanceUsage: 'compact' | 'detailed' }>('ui-chat'),
      enabled => ctx.configForms.developerTools.setEnabled(enabled),
      operations.hooks.account,
      readOnboardingApiKeyPresence,
      ctx.configForms.describe(),
    )
    ctx.effect(() => () => { controller.dispose() }, 'account: desktop onboarding lifetime')
    ctx.effect(() => {
      const refreshCredentials = () => { controller.invalidateCredentials() }
      const disposers = [
        ctx.remote.$on('credentials/reference-updated', refreshCredentials),
        ctx.remote.$on('llm/adapters-updated', refreshCredentials),
        ctx.configForms.describe().subscribe(refreshCredentials),
      ]
      return () => { for (const dispose of disposers) dispose() }
    }, 'account: desktop credential readiness')
    // WASD Engine: whether the introduction asks to contribute to the Asset Library, and its choice, which goes to the
    // account that signs in at its end.
    const library = createLibraryOffer(operations.hooks.account, controller.state, async () => {
      const result = await ctx.remote.account.getAssetLibraryOffer(client(ctx.locale.getSnapshot().active))
      if (!result.ok) throw result.error
      return result.value
    }, libraryPictures.load)
    ctx.remoteAccess.whenAccess('account/watch', () => library.follow())
    ctx.remoteAccess.whenAccess('account/watch', () => followIntroductionChoice(operations.hooks.account, controller, setAssetLibrary))
    introductionChoice = {
      getSnapshot: () => controller.state.getSnapshot().progress.assetLibrary,
      subscribe: listener => controller.state.subscribe(listener),
    }
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'desktop-onboarding', locale: 'settings.account',
      // WASD Engine: another plugin's setup of another agent, which the flow shows while one occupies the slot, the
      // agents' logos on the With another agent card, the welcome step's art, the pages on each part of a game and
      // the choice of game engines after the welcome, and the line under the pages on work that goes on meanwhile; the
      // page of the Asset Library follows the choices, and a signed-out user signs in at the end of the introduction.
      children: {
        'settings.account.onboarding.agents': { kind: 'single', scope: 'root' },
        'settings.account.onboarding.agent-logos': { kind: 'single', scope: 'root' },
        'settings.account.onboarding.welcome-art': { kind: 'single', scope: 'root' },
        'settings.account.onboarding.areas': { kind: 'single', scope: 'root' },
        'settings.account.onboarding.engines': { kind: 'single', scope: 'root' },
        'settings.account.onboarding.status': { kind: 'single', scope: 'root' },
      },
      inject: (): WasdengineDesktopOnboardingInjected => ({
        hooks: {
          account: operations.hooks.account, onboarding: controller.state,
          libraryOffer: library.offer, libraryPictures: libraryPictures.pictures,
        },
        agentsStep: () => ctx.slots.entries(AGENTS_STEP_SLOT).length > 0,
        agentLogos: () => ctx.slots.entries(AGENT_LOGOS_SLOT).length > 0,
        areasStep: () => ctx.slots.entries(AREAS_STEP_SLOT).length > 0,
        enginesStep: () => ctx.slots.entries(ENGINES_STEP_SLOT).length > 0,
        start: operations.start, cancel: operations.cancel, showLogin: operations.showLogin,
        setVisible: (visible: boolean) => {
          if (snapshot.desktopOnboardingVisible !== visible) publish({ ...snapshot, desktopOnboardingVisible: visible })
        },
        // Onboarding's recharge return re-reads profile and balance only.
        ...nativePlatform === undefined ? {} : { openPlatformPage: platformPageOpener(refresh) },
        update: (change: OnboardingChange) => controller.update(change),
        complete: (reason: 'completed' | 'skipped') => controller.complete(reason),
        retry: () => controller.retry(),
        track: (name, attributes) => ctx.get('productAnalytics')?.track(name, attributes),
      }),
    }, WasdengineDesktopOnboardingEntry))
  }
  // WASD Engine: the dialog that asks an account without a choice whether to contribute to the Asset Library, as the
  // introduction does.
  const assetLibrary = createAssetLibraryDialog(operations.hooks.account, setAssetLibrary, libraryPictures.load, introductionChoice)
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineAssetLibrary(ctx, assetLibrary, libraryPictures.pictures))
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('settings.models.sign-in', () => ctx.slots.register({
    name: 'settings.models.sign-in', locale: 'settings.account', inject: () => operations,
  }, AccountOnboarding)))
  // WASD Engine: the out-of-usage tile speaks for the quota notice of an account whose service reports its allowance;
  // the handoff falls back to upstream's AccountQuotaNotice otherwise.
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('shell.quota-notice', () => ctx.slots.register({
    name: 'shell.quota-notice', locale: 'settings.account',
    select: owner => owner.code === 'ACCOUNT_QUOTA' ? owner : null,
    inject: (): WasdengineQuotaHandoffInjected => ({
      hooks: { account: operations.hooks.account, platformPage: platformPages },
      ...nativePlatform === undefined ? {} : { openPlatformPage: platformPageOpener(refreshAccount) },
      refreshAccount,
    }),
  }, WasdengineQuotaHandoff)))
  // WASD Engine: a turn the gateway refused because the account's AI usage is used up ends in the transcript with the
  // out-of-usage tile, in place of Chat's failure row and Failed status. A Free account's Pro offer has the sidebar's
  // words; the tile's purchase is the sidebar card's, and its usage reset button opens the dialog that the AI usage rows
  // open.
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('conversation.chat.turn-failure.row', () => ctx.slots.register({
    name: 'conversation.chat.turn-failure.row', locale: 'settings.account',
    select: owner => owner.code === 'ACCOUNT_QUOTA' ? owner : null,
    inject: (): WasdengineUsageTileInjected => ({
      hooks: { account: operations.hooks.account, buyMore: buyMore.state },
      ...nativePlatform === undefined ? {} : { openPlatformPage: platformPageOpener(refreshAccount) },
      refreshAccount,
      buyMore: buyMoreUsage,
      askUsageReset: usageReset.ask,
      offerOf: ({ proOffer }, t) => proOffer === undefined ? undefined : {
        label: proOfferLabel(proOffer, t), terms: proOfferTerms(proOffer, t), url: proOffer.url,
      },
    }),
  }, WasdengineUsageTile)))
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('conversation.chat.turn-failure.status', () => ctx.slots.register({
    name: 'conversation.chat.turn-failure.status', locale: 'settings.account',
    select: owner => owner.code === 'ACCOUNT_QUOTA' ? owner : null,
  }, WasdengineUsageStatus)))
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('conversation.hero.headline', () => ctx.slots.register({
    name: 'conversation.hero.headline', id: 'account-greeting', locale: 'settings.account',
    inject: (): HeroGreetingInjected => ({ hooks: { account: operations.hooks.account } }),
  }, HeroGreeting)))
  if (nativePlatform !== undefined) {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'account.platform-page', locale: 'settings.account',
      inject: (): AccountPlatformHostInjected => ({
        platform: nativePlatform, hooks: { page: platformPages },
        closePage: platformPages.close,
      }),
    }, AccountPlatformHost))
  }
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('settings.launcher', () => ctx.slots.register({
    name: 'settings.launcher', locale: 'settings.account', inject: () => operations,
  }, AccountMenu)))
  // WASD Engine: the questions what stopped the account at a checkout and why it cancelled its plan, the promotion card,
  // the game servers row, the low usage card, the card that sells more AI usage, the card that takes a cancelled plan up
  // again, the Pro offer, and the AI usage row above the account launcher, and the balance reads that keep them current. The
  // promotion card waits while a question's card shows, and the AI usage row leaves the account's only usage reset to the
  // promotion card while that shows.
  const closedPromotions = createClosedPromotions(operations.hooks.account)
  ctx.effect(closedPromotions.follow, 'account: closed promotion cards')
  const checkoutQuestion = createCheckoutQuestion(operations.hooks.account, answerCheckoutQuestion, () => {
    // An account that answers while its free AI usage is low has been offered Pro just now.
    if (lowCreditsOffer(signedInAllowance(snapshot), []) !== undefined) closedPromotions.close(LOW_CREDITS_CARD)
  })
  ctx.remoteAccess.whenAccess('account/watch', () => checkoutQuestion.follow())
  const cancelQuestion = createCancelQuestion(operations.hooks.account, answerCancelQuestion)
  ctx.remoteAccess.whenAccess('account/watch', () => cancelQuestion.follow())
  const { account } = operations.hooks
  const questionCard = shownQuestion(checkoutQuestion.card, cancelQuestion.card)
  const cardHooks = { account, questionCard, closedPromotions: closedPromotions.ids }
  // Only accounts that never had a plan get the offers of Pro, so they wait for the question of those accounts alone.
  const offerHooks = { account, checkoutCard: checkoutQuestion.card, closedPromotions: closedPromotions.ids }
  const openSidebar = (): void => { ctx.get('layout')?.toggleSidebar() }
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarCheckoutQuestion(ctx, {
    hooks: { checkoutCard: checkoutQuestion.card },
    answerCheckout: (answer, words) => { void checkoutQuestion.answer(answer, words) },
    backToAnswers: checkoutQuestion.back,
    closeCheckout: checkoutQuestion.close,
    openSidebar,
  }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarCancelQuestion(ctx, {
    hooks: { cancelCard: cancelQuestion.card },
    answerCancel: (answer, words) => { void cancelQuestion.answer(answer, words) },
    backToAnswers: cancelQuestion.back,
    closeCancel: cancelQuestion.close,
    openSidebar,
  }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarPromotionCard(ctx, {
    hooks: cardHooks, askUsageReset: usageReset.ask, closePromotion: closedPromotions.close,
  }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarGameServers(ctx, account))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarLowCreditsCard(ctx, {
    hooks: offerHooks, closePromotion: closedPromotions.close,
  }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarUsage(ctx, { hooks: cardHooks, askUsageReset: usageReset.ask }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarProOffer(ctx, { hooks: offerHooks }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarResubscribe(ctx, {
    hooks: { account, questionCard, resubscribe: resubscribe.state },
    takeUpAgain: (shown) => { void resubscribe.press(shown) },
    openSidebar,
  }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineSidebarBuyMore(ctx, {
    hooks: { ...cardHooks, buyMore: buyMore.state }, buyMore: buyMoreUsage, closePromotion: closedPromotions.close,
  }))
  ctx.remoteAccess.whenAccess('account/watch', () => wasdengineUsageReads(ctx, refresh))
  // WASD Engine: the Pro offer of a Free account the first time its game runs.
  ctx.remoteAccess.whenAccess('account/watch', () =>
    wasdengineFirstRunOffer(ctx, account, checkoutQuestion.card))
  ctx.remoteAccess.whenAccess('account/watch', () => {
    const withdraw = ctx.reflect.provide('accountSignIn', { open: () => { void operations.start().catch((_shownInDialog: unknown) => {
      // start() already published loginFailed, which the sign-in dialog renders for this attempt.
    }) } })
    return () => { void withdraw() }
  })
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('settings.notice', () => ctx.slots.register({
    name: 'settings.notice', inject: () => operations,
    children: { 'settings.launcher.notifications': { kind: 'single', scope: 'root' } },
  }, AccountNotices)))
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('settings.section', () => {
    let unregister: (() => void) | undefined
    const update = () => {
      if (snapshot.view?.status === 'credential-stored') {
        unregister ??= ctx.slots.register({
          name: 'settings.section', id: 'account', order: -10, label: () => t('nav'),
          locale: 'settings.account', inject: () => operations,
        }, AccountSection)
      } else {
        unregister?.()
        unregister = undefined
      }
    }
    listeners.add(update)
    update()
    return () => { listeners.delete(update); unregister?.() }
  }))
}
