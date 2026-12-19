/**
 * WASD Engine's line under the Desktop introduction (fork-owned; `wasdengine/FORK.md` lists the fork changes): another
 * plugin may show how far work is that goes on meanwhile, as the tool set-up does while the tools download. The line
 * stays in place while the steps change, on the row under the page between Back and the step's action, and moves into the
 * sign-in dialog, under its button, at the last step. It never holds the introduction up.
 */

/** Key of the line under the introduction. */
export const STATUS_SLOT = 'settings.account.onboarding.status'

/** What the introduction passes to the line under it. */
export interface OnboardingStatusOwner {
  /**
   * Class of the occupant's outermost element, which places and sizes it and sets its font. While the occupant has
   * nothing to show, it renders nothing, and the introduction keeps no room for it.
   */
  readonly className: string
  /**
   * Whether an occupant that has told that its work is done keeps saying so for as long as it is mounted, instead of
   * rendering nothing after a moment: in the sign-in dialog, which is as high as its content, the button would move then.
   */
  readonly lasting: boolean
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** The line under the Desktop introduction's pages and in its sign-in dialog on work that goes on meanwhile. */
    'settings.account.onboarding.status': { kind: 'single'; scope: 'root'; owner: OnboardingStatusOwner }
  }
}
