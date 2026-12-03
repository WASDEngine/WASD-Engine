/**
 * WASD Engine's sign-in step of the Desktop introduction (fork-owned; `wasdengine/FORK.md` lists the fork changes): a
 * signed-out user reaches it after the choices, so signing in comes second to last, before the Create game project
 * dialog. It shows the account's sign-in dialog over the introduction; closing the dialog returns to the step before,
 * and the introduction ends once the sign-in is stored. `WasdengineDesktopOnboardingEntry` hands `DesktopOnboarding`
 * the `renderSignIn` that draws it.
 */
import { useEffect } from 'react'
import type { SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { AccountKey } from './locales.ts'
import { SignInDialog } from './SignInDialog.tsx'

/** What the introduction passes to its sign-in step. */
export interface OnboardingSignInOwner {
  /** Return to the step before the sign-in. */
  readonly back: () => void
}

/** Props of {@link OnboardingSignInStep}: the introduction's, and the account state, actions, and copy. */
export interface OnboardingSignInProps extends OnboardingSignInOwner {
  readonly account: AccountSnapshot
  /** Resolved scheme of the active theme; the copied sign-in link carries it. */
  readonly colorScheme: 'light' | 'dark'
  /** @returns after the sign-in attempt is created. */
  readonly start: () => Promise<void>
  /** @param id - attempt to cancel. @returns after cancellation or an already-admitted commit. */
  readonly cancel: (id: SignInAttemptId) => Promise<void>
  /** Open or dismiss the account menu's sign-in dialog, which `start` opens and the step dismisses. */
  readonly showLogin: (visible: boolean) => void
  readonly t: (key: AccountKey) => string
}

/**
 * The sign-in dialog; Close, Escape, and a click outside end a browser attempt and return to the step before.
 * @param props - the introduction's Back, and the account state, actions, and copy.
 * @returns the dialog, or nothing once the sign-in is stored.
 */
export function OnboardingSignInStep({ account, colorScheme, start, cancel, showLogin, back, t }: OnboardingSignInProps) {
  const signedIn = account.view?.status === 'credential-stored'
  const loginVisible = account.loginVisible === true
  useEffect(() => { if (signedIn && loginVisible) showLogin(false) }, [signedIn, loginVisible, showLogin])
  if (signedIn) return null
  return <SignInDialog account={account} colorScheme={colorScheme} start={start} cancel={cancel} t={t}
    close={() => { showLogin(false); back() }} />
}
