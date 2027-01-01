/**
 * WASD Engine's dialog that asks an account whether to contribute to the Asset Library (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes). It shows what the introduction's page of the library shows, the preview
 * and the toggle, which is on until the user turns it off, to every signed-in account that the balance read reports
 * without a choice: accounts from before that page, and those that the introduction did not ask. It waits until the
 * introduction is over, and while a choice made there is on its way to the account service. Continue keeps the choice
 * and is the only way on, since a dialog that Escape or a click outside closed would leave open whether the toggle
 * counts; its first focus is on its title, so that keys typed as it opens choose nothing, and stays in the dialog. A
 * choice that the service did not take leaves the dialog open to try again, or to close with Not now, which leaves the
 * account asked again after the next start or sign-in. The dialog closes when the account signs out, another one signs
 * in, or its choice was made elsewhere.
 */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  Button, focusWithoutRing, IconLoadingOutlineRegular, isBehindModal, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `shell.overlay` slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { accountId } from './wasdengine-allowance.tsx'
import { AssetLibraryChoice, AssetLibraryPreview, signedInAssetLibrary, type SetAssetLibrary } from './wasdengine-asset-library.tsx'
import type { AssetLibraryPictures } from './wasdengine-asset-library-pictures.ts'
import css from './wasdengine-asset-library.module.css'
import resetCss from './wasdengine-usage-reset.module.css'

/** Id of the dialog in `shell.overlay`. */
export const ASSET_LIBRARY_ID = 'wasdengine-asset-library'

/** The question whether to contribute, while the dialog asks it. */
export interface AssetLibraryQuestion {
  /** The account that it asks; undefined while its profile was not read. */
  readonly account: AccountUserId | undefined
  /** What contributing takes off AI usage, in percent. */
  readonly discountPercent: number
  /** Whether the toggle is on. */
  readonly contribute: boolean
  /** The request that keeps the choice: not made yet, running, or failed. */
  readonly request: 'none' | 'running' | 'failed'
}

/** The one Asset Library dialog of a window. */
export interface AssetLibraryDialog {
  /** The question that the dialog asks; null while it is closed. */
  readonly question: HostObservable<AssetLibraryQuestion | null>
  /**
   * Turn the toggle on or off, unless the choice is being kept.
   * @param contribute - whether it is on.
   */
  readonly choose: (contribute: boolean) => void
  /** Keep the choice and close the dialog; a second call while it is being kept does nothing. */
  readonly confirm: () => Promise<void>
  /** Close the dialog after the service did not take the choice, until the next start or sign-in. */
  readonly later: () => void
  /**
   * Ask the account once it may be asked, and close the question once it no longer applies.
   * @returns the disposer, which also closes the dialog.
   */
  readonly follow: () => () => void
}

/**
 * @param account - the account settings plugin's account stream, which also tells whether the introduction shows.
 * @param setAssetLibrary - keep the choice at the account service.
 * @param loadPictures - ask for the library's pictures, which the dialog does as it opens.
 * @param introduction - the choice made in the introduction that the service does not have yet, if there is one; absent
 * in a client without the introduction.
 * @returns the closed dialog.
 */
export function createAssetLibraryDialog(
  account: HostObservable<AccountSnapshot>, setAssetLibrary: SetAssetLibrary, loadPictures: () => void,
  introduction?: HostObservable<boolean | null>,
): AssetLibraryDialog {
  const question = createSnapshotStore<AssetLibraryQuestion | null>(null)
  /** The account that chose Not now; it is asked again after the next start or sign-in. */
  let later: { readonly account: AccountUserId | undefined } | undefined
  const update = (): void => {
    const snapshot = account.getSnapshot()
    const id = accountId(snapshot)
    const isAnother = (asked: AccountUserId | undefined): boolean => id !== undefined && asked !== undefined && id !== asked
    const signedIn = snapshot.view?.status === 'credential-stored'
    if (later !== undefined && (!signedIn || isAnother(later.account))) later = undefined
    const library = signedInAssetLibrary(snapshot)
    const shown = question.getSnapshot()
    if (shown !== null) {
      if (!signedIn || isAnother(shown.account)) question.set(null)
      else {
        if (shown.request === 'running' || library === undefined) return
        if (library.contributes !== null) question.set(null)
        else if (library.discountPercent !== shown.discountPercent) question.set({ ...shown, discountPercent: library.discountPercent })
        return
      }
    }
    if (library?.contributes !== null || later !== undefined || snapshot.desktopOnboardingVisible === true
      || (introduction?.getSnapshot() ?? null) !== null) return
    loadPictures()
    question.set({ account: id, discountPercent: library.discountPercent, contribute: true, request: 'none' })
  }
  return {
    question,
    choose: (contribute) => {
      const shown = question.getSnapshot()
      if (shown !== null && shown.request !== 'running') question.set({ ...shown, contribute })
    },
    confirm: async () => {
      const shown = question.getSnapshot()
      if (shown === null || shown.request === 'running') return
      const running: AssetLibraryQuestion = { ...shown, request: 'running' }
      question.set(running)
      const kept = await setAssetLibrary(running.contribute, false).then(() => true, (_shownInDialog: unknown) => false)
      // A question that closed meanwhile belonged to an account that has signed out.
      if (question.getSnapshot() !== running) return
      question.set(kept ? null : { ...running, request: 'failed' })
    },
    later: () => {
      const shown = question.getSnapshot()
      if (shown?.request !== 'failed') return
      later = { account: shown.account }
      question.set(null)
    },
    follow: () => {
      const unfollow = [account.subscribe(update), ...introduction === undefined ? [] : [introduction.subscribe(update)]]
      update()
      return () => {
        for (const stop of unfollow) stop()
        question.set(null)
      }
    },
  }
}

/** The dialog's question, the library's pictures, and what the user does, which the `shell.overlay` entry reads. */
export interface WasdengineAssetLibraryInjected {
  readonly hooks: {
    readonly question: HostObservable<AssetLibraryQuestion | null>
    readonly pictures: AssetLibraryPictures['pictures']
  }
  readonly choose: (contribute: boolean) => void
  readonly confirm: () => void
  readonly later: () => void
}

/** Props of {@link WasdengineAssetLibraryDialog}: the question, the pictures, what the user does, and the account copy. */
export type WasdengineAssetLibraryDialogProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<'settings.account'> & InjectFace<WasdengineAssetLibraryInjected>

/**
 * Show the dialog while the `shell.overlay` seat exists, and keep it on the account.
 * @param ctx - the account settings plugin's Client context.
 * @param dialog - the dialog, which stays usable after the disposer ran and before another call.
 * @param pictures - the library's pictures.
 * @returns the disposer that withdraws and closes it.
 */
export function wasdengineAssetLibrary(ctx: Context, dialog: AssetLibraryDialog, pictures: AssetLibraryPictures['pictures']): () => void {
  return ctx.slots.inject('shell.overlay', () => {
    const withdraw = ctx.slots.register({
      name: 'shell.overlay', id: ASSET_LIBRARY_ID, locale: 'settings.account',
      inject: (): WasdengineAssetLibraryInjected => ({
        hooks: { question: dialog.question, pictures },
        choose: dialog.choose, confirm: () => { void dialog.confirm() }, later: dialog.later,
      }),
    }, WasdengineAssetLibraryDialog)
    const unfollow = dialog.follow()
    return () => {
      unfollow()
      withdraw()
    }
  })
}

/** Continue is the only way on, so Escape and a click outside do nothing. */
const stay = (): void => undefined

/**
 * Keep the focus in the open dialog: it opens as the app starts, when the composer behind it focuses itself for a
 * Session that loads later, and typing would go there unseen.
 * @param title - the dialog's title, which takes the focus back; null while the dialog is closed.
 * @param open - whether the dialog shows.
 */
function useFocusInside(title: RefObject<HTMLHeadingElement | null>, open: boolean): void {
  useEffect(() => {
    const heading = title.current
    if (!open || heading === null) return
    const page = heading.ownerDocument
    const hold = (): void => {
      if (isBehindModal(page.activeElement as HTMLElement | null)) focusWithoutRing(heading, { preventScroll: true })
    }
    hold()
    page.addEventListener('focusin', hold)
    return () => { page.removeEventListener('focusin', hold) }
  }, [title, open])
}

/**
 * Render the question while the dialog asks it.
 * @param props - composed slot props.
 * @returns the dialog, portaled to the page's body, or null.
 */
export function WasdengineAssetLibraryDialog({
  useQuestion, usePictures, choose, confirm, later, t,
}: WasdengineAssetLibraryDialogProps): ReactNode {
  const question = useQuestion(value => value)
  const pictures = usePictures(value => value)
  const heading = useRef<HTMLHeadingElement>(null)
  useFocusInside(heading, question !== null)
  if (question === null) return null
  const running = question.request === 'running'
  const failed = question.request === 'failed'
  const title = t('assetLibraryTitle')
  const action = t('onboardingContinue')
  return <Modal open headless title={title} onClose={stay} className={css.dialog as string}>
    <div className={css.dialogContent}>
      <div className={css.dialogCopy}>
        <h2 ref={heading} data-modal-autofocus="" tabIndex={-1}>{title}</h2>
        <p>{t('assetLibraryIntroduction')}</p>
      </div>
      <AssetLibraryPreview pictures={pictures} />
      <AssetLibraryChoice contribute={question.contribute} discountPercent={question.discountPercent} disabled={running}
        onChange={choose} t={t} />
      {failed && <p className={css.dialogError} role="alert">{t('assetLibraryError')}</p>}
    </div>
    <div className={css.dialogActions}>
      {failed && <Button variant="outline" className={resetCss.button} onClick={later}>{t('assetLibraryLater')}</Button>}
      <Button variant="primary" className={resetCss.button} aria-label={action} aria-busy={running} aria-disabled={running || undefined}
        onClick={confirm}>
        <span className={resetCss.action}>
          <span className={resetCss.label}>{action}</span>
          {running && <IconLoadingOutlineRegular className={resetCss.spinner} />}
        </span>
      </Button>
    </div>
  </Modal>
}
