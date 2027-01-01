/**
 * WASD Engine's Asset Library page of the Desktop introduction (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes): after the choices and before the sign-in, it shows a preview of the library and the toggle that offers a
 * discount on AI usage for contributing, which is on until the user turns it off. The page shows while the account
 * service asks for contributions: it tells a signed-out user what contributing takes off without a sign-in, and a
 * signed-in account with its balance, which also says whether the account has made its choice already. The introduction
 * keeps the choice of a signed-out user in its progress, on this computer, until the account that signs in at the end
 * can have it ({@link followIntroductionChoice}). A service that cannot be reached shows no page, and the dialog
 * (wasdengine-asset-library-dialog.tsx) asks after the sign-in. `WasdengineDesktopOnboardingEntry` hands
 * `DesktopOnboarding` the `renderLibrary` that draws the page.
 */
import { useCallback, type Ref } from 'react'
import { createSnapshotStore, shallowEqual } from '@deepseek-ai/dsh-client-store'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountAssetLibrary, AccountAssetLibraryOffer, AccountAssetLibraryPicture } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { DesktopOnboardingState } from './onboarding-contract.ts'
import { AssetLibraryChoice, AssetLibraryPreview, signedInAssetLibrary, type SetAssetLibrary } from './wasdengine-asset-library.tsx'
import onboardingCss from './DesktopOnboarding.module.css'
import css from './wasdengine-asset-library.module.css'

/** What the introduction passes to its Asset Library page. */
export interface OnboardingLibraryOwner {
  /** The heading's ref; the introduction focuses the heading when the step appears. */
  readonly heading: Ref<HTMLHeadingElement>
  /** Whether the introduction is saving or changing steps; the step's controls wait until it is not. */
  readonly busy: boolean
  /** Whether the toggle is on. */
  readonly contribute: boolean
  /** Turn the toggle on or off. @param contribute - whether it is on. */
  readonly onChange: (contribute: boolean) => void
  /** Keep the choice and go on. */
  readonly onContinue: () => void
  /** The class of the row under the page that holds the step's action, opposite Back; absent, the action shows under the step. */
  readonly forward?: string | undefined
}

/** Whether the introduction asks to contribute: not known yet, not, or for that many percent off AI usage. */
export type OnboardingLibraryOffer =
  { readonly status: 'reading' } | { readonly status: 'none' } | { readonly status: 'offered'; readonly discountPercent: number }

/**
 * The Asset Library page: the preview, the toggle over the terms, and Continue.
 * @param props - the introduction's heading, state, and callbacks, what is offered, the library's pictures, and the
 * account copy.
 * @returns the step's page content; without a toggle and Continue while the offer is read.
 */
export function OnboardingLibraryStep({
  heading, busy, contribute, onChange, onContinue, forward, offer, pictures, t,
}: OnboardingLibraryOwner & {
  /** What the account service offers; undefined while it is read. */
  readonly offer: { readonly discountPercent: number } | undefined
  /** The account service's pictures of the library; undefined until it answered. */
  readonly pictures: readonly AccountAssetLibraryPicture[] | undefined
  readonly t: PropsLocale<'settings.account'>['t']
}) {
  const change = useCallback((next: boolean): void => { if (!busy) onChange(next) }, [busy, onChange])
  const continueClick = useCallback((): void => { if (!busy) onContinue() }, [busy, onContinue])
  return <>
    <div className={`${onboardingCss.content} ${onboardingCss.process} ${css.step}`}>
      <div className={onboardingCss.copy}>
        <h1 id="desktop-onboarding-title" ref={heading} tabIndex={-1}>{t('assetLibraryTitle')}</h1>
        <p className={onboardingCss.subtitle}>{t('assetLibraryIntroduction')}</p>
      </div>
      <AssetLibraryPreview pictures={pictures} />
      {offer === undefined ? <p className={css.reading} role="status">{t('onboardingLoading')}</p>
        : <AssetLibraryChoice contribute={contribute} discountPercent={offer.discountPercent} disabled={false} onChange={change} t={t} />}
      {offer !== undefined && forward === undefined && <Button className={onboardingCss.action} variant="primary"
        aria-disabled={busy} onClick={continueClick}>{t('onboardingContinue')}</Button>}
    </div>
    {offer !== undefined && forward !== undefined && <div className={forward}>
      <Button className={onboardingCss.action} variant="primary" aria-disabled={busy} onClick={continueClick}>{t('onboardingContinue')}</Button>
    </div>}
  </>
}

/**
 * Read whether the introduction asks to contribute, while it shows: from the balance of a signed-in account, and
 * without a sign-in from the account service otherwise, once for as long as the page is loaded.
 * @param account - the account settings plugin's account stream.
 * @param introduction - the introduction's state.
 * @param read - ask the account service what contributing takes off; null while it asks nobody to contribute.
 * @param loadPictures - ask for the library's pictures, which it does as soon as there is an offer, so that they are
 * there when the user comes to the page.
 * @returns the offer, and `follow`, which keeps it current until its disposer runs.
 */
export function createLibraryOffer(
  account: HostObservable<AccountSnapshot>, introduction: HostObservable<DesktopOnboardingState>,
  read: () => Promise<AccountAssetLibraryOffer | null>, loadPictures: () => void,
): { readonly offer: HostObservable<OnboardingLibraryOffer>; readonly follow: () => () => void } {
  const offer = createSnapshotStore<OnboardingLibraryOffer>({ status: 'reading' })
  /** What the service offers without a sign-in; undefined until it was asked. */
  let open: OnboardingLibraryOffer | undefined
  const ask = async (): Promise<void> => {
    open = { status: 'reading' }
    open = await read().then(
      value => value === null ? { status: 'none' } : { status: 'offered', discountPercent: value.discountPercent },
      (_askedByTheDialog: unknown) => ({ status: 'none' }),
    )
    update()
  }
  const update = (): void => {
    // The page keeps what it offered while the introduction fades out.
    const { visible, status } = introduction.getSnapshot()
    if (!visible || status === 'loading') return
    const snapshot = account.getSnapshot()
    const signedIn = snapshot.view?.status === 'credential-stored'
    if (!signedIn && open === undefined) void ask()
    const next = signedIn ? offerTo(snapshot) : open ?? { status: 'reading' }
    if (next.status === 'offered') loadPictures()
    if (!shallowEqual(offer.getSnapshot(), next)) offer.set(next)
  }
  return {
    offer,
    follow: () => {
      const unfollow = [account.subscribe(update), introduction.subscribe(update)]
      update()
      return () => { for (const stop of unfollow) stop() }
    },
  }
}

/**
 * @param snapshot - the account stream's snapshot of a signed-in account.
 * @returns what the introduction offers it: nothing once it has made its choice.
 */
function offerTo(snapshot: AccountSnapshot): OnboardingLibraryOffer {
  const library = signedInAssetLibrary(snapshot)
  if (library?.contributes === null) return { status: 'offered', discountPercent: library.discountPercent }
  return snapshot.details?.balance === undefined ? { status: 'reading' } : { status: 'none' }
}

/** The introduction's side of a choice that the account service does not have yet. */
export interface IntroductionChoice {
  /** The introduction's state, whose progress holds the choice. */
  readonly state: HostObservable<DesktopOnboardingState>
  /** Forget the choice; false when Host settings refused it. Transport failures reject. */
  readonly forgetAssetLibrary: () => Promise<boolean>
}

/**
 * Hand the choice made on the introduction's page to the account that signed in, and forget it once the service has it:
 * a yes only if the account has made no choice before, so that it never undoes an earlier no, and a no also when it
 * has. A request that fails is made again after the next balance read. A choice is dropped without a request when the
 * introduction ended without its Continue, or when the user signed out before the service had it: the dialog then asks
 * the account that signs in next.
 * @param account - the account settings plugin's account stream.
 * @param introduction - the choice and how to forget it.
 * @param setAssetLibrary - keep the choice at the account service.
 * @returns the disposer.
 */
export function followIntroductionChoice(
  account: HostObservable<AccountSnapshot>, introduction: IntroductionChoice, setAssetLibrary: SetAssetLibrary,
): () => void {
  let running = false
  /** Whether the service has the choice, which then only waits to be forgotten and never undoes a later one. */
  let kept = false
  /** What the last balance read reported when a request failed. */
  let tried: AccountAssetLibrary | undefined
  const forget = async (): Promise<void> => {
    try { await introduction.forgetAssetLibrary() }
    catch (_error) {
      // The choice stays saved, and the next balance read forgets it.
    }
  }
  const handOn = async (contribute: boolean, library: AccountAssetLibrary): Promise<void> => {
    running = true
    const stands = kept || library.contributes !== null && (contribute || !library.contributes)
    kept = stands || await setAssetLibrary(contribute, contribute).then(answer => answer !== null, (_triedAgain: unknown) => false)
    if (kept) await forget()
    else tried = library
    running = false
  }
  const update = (): void => {
    const { progress } = introduction.state.getSnapshot()
    const { assetLibrary: contribute, step, completion } = progress
    if (contribute === null || running) return
    const snapshot = account.getSnapshot()
    const over = step === 'done'
    if (over && (completion !== 'completed' || snapshot.view?.status === 'signed-out')) {
      running = true
      void forget().finally(() => { running = false })
      return
    }
    const library = signedInAssetLibrary(snapshot)
    if ((over || step === 'signin') && library !== undefined && library !== tried) void handOn(contribute, library)
  }
  const unfollow = [account.subscribe(update), introduction.state.subscribe(update)]
  update()
  return () => { for (const stop of unfollow) stop() }
}
