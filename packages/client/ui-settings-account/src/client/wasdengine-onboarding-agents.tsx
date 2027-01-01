/**
 * WASD Engine's extension points of the Desktop introduction (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes): the setup of another agent, which another plugin contributes, such as setting WASD Engine up with another
 * agent on this computer, and the agents' logos, which the same plugin may contribute. While the setup's slot has an
 * occupant, the introduction asks after the welcome whether the user works with WASD Engine on its own or with another
 * agent, its With another agent card shows the logos' occupant in place of its icon, and the second choice leads to the
 * setup; without one, the introduction asks nothing about it and continues with the purpose. The occupant draws the
 * whole page inside the introduction's page: its heading, which takes {@link OnboardingAgentsOwner.heading} so the
 * introduction can focus it, its content, and, given {@link OnboardingAgentsOwner.next}, the action that calls it. The
 * introduction keeps its Back button under the page. After the choices comes the page of the Asset Library while the
 * account service asks for contributions ({@link OnboardingLibraryStep}), and a signed-out user then signs in
 * ({@link OnboardingSignInStep}), so signing in comes last. {@link WasdengineDesktopOnboardingEntry},
 * the `desktop-onboarding` overlay entry that declares both slots, the welcome step's art
 * (wasdengine-onboarding-welcome-art.tsx), the pages on each part of a game (wasdengine-onboarding-areas.ts), the
 * choice of game engines (wasdengine-onboarding-engines.ts), and the line under the pages
 * (wasdengine-onboarding-status.ts), hands
 * upstream's entry the renderers of these steps, of the pages, of the art, and of the line, and `forwardInNavigation`: the
 * introduction offers no Skip and shows each step's action, the setup's Continue and the pages' included, at the right
 * of the row under the page, opposite Back, so the user goes through every step.
 */
import { useCallback, useMemo, type RefObject } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { DesktopOnboardingEntry, type DesktopOnboardingInjected } from './DesktopOnboardingEntry.tsx'
import { AREAS_STEP_SLOT, type OnboardingAreasOwner } from './wasdengine-onboarding-areas.ts'
import { ENGINES_STEP_SLOT, type OnboardingEnginesOwner } from './wasdengine-onboarding-engines.ts'
import type { AssetLibraryPictures } from './wasdengine-asset-library-pictures.ts'
import { OnboardingLibraryStep, type OnboardingLibraryOffer, type OnboardingLibraryOwner } from './wasdengine-onboarding-library.tsx'
import { OnboardingSignInStep } from './wasdengine-onboarding-sign-in.tsx'
import { STATUS_SLOT, type OnboardingStatusOwner } from './wasdengine-onboarding-status.ts'
import { WELCOME_ART_SLOT, type RenderOnboardingWelcomeArt } from './wasdengine-onboarding-welcome-art.tsx'
import { OnboardingWorkflowStep, type OnboardingWorkflowOwner } from './wasdengine-onboarding-workflow.tsx'

/** Key of the introduction's setup of another agent. */
export const AGENTS_STEP_SLOT = 'settings.account.onboarding.agents'

/** Key of the agents' logos on the workflow step's With another agent card. */
export const AGENT_LOGOS_SLOT = 'settings.account.onboarding.agent-logos'

/** Classes of the introduction's own elements, which the step uses to look like the other steps. */
export interface OnboardingAgentsClassNames {
  /** The step's centered column. */
  readonly content: string
  /** The heading block, which holds the `h1` heading and the paragraph under it. */
  readonly copy: string
  /** The paragraph under the heading. */
  readonly subtitle: string
  /** The row under the column that holds the step's action. */
  readonly primaryAction: string
  /** The step's action button. */
  readonly action: string
}

/** What the introduction passes to its setup of another agent. */
export interface OnboardingAgentsOwner {
  /** The heading's ref; the introduction focuses the heading when the step appears. */
  readonly heading: RefObject<HTMLHeadingElement | null>
  /** The heading's id, which names the introduction's page. */
  readonly headingId: string
  /** Whether the introduction is saving or changing steps; the step's action waits until it is not. */
  readonly busy: boolean
  /**
   * Finish the introduction and reveal the app; absent, the step shows no action, and the introduction shows Continue
   * under the page.
   */
  readonly next?: (() => void) | undefined
  /** The introduction's classes. */
  readonly classNames: OnboardingAgentsClassNames
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** The Desktop introduction's setup of another agent; without an occupant the introduction offers no other agent. */
    'settings.account.onboarding.agents': { kind: 'single'; scope: 'root'; owner: OnboardingAgentsOwner }
    /**
     * The decorative logos of the agents that connect, in one row 40 pixels high, which the introduction's With another
     * agent card shows in place of its icon; without an occupant the card shows the icon.
     */
    'settings.account.onboarding.agent-logos': { kind: 'single'; scope: 'root'; owner: Record<never, never> }
  }
}

/**
 * Registration-side dependencies of {@link WasdengineDesktopOnboardingEntry}: upstream's entry's, whether the
 * introduction asks to contribute to the Asset Library, the presence of the slots' occupants, and the account's sign-in
 * actions.
 */
export interface WasdengineDesktopOnboardingInjected extends DesktopOnboardingInjected,
  Pick<AccountSectionInjected, 'start' | 'cancel' | 'showLogin'> {
  hooks: DesktopOnboardingInjected['hooks'] & {
    libraryOffer: HostObservable<OnboardingLibraryOffer>
    libraryPictures: AssetLibraryPictures['pictures']
  }
  /** Whether a plugin occupies the introduction's setup of another agent, read at each render. */
  readonly agentsStep: () => boolean
  /** Whether a plugin occupies the agents' logos, read at each render. */
  readonly agentLogos: () => boolean
  /** Whether a plugin occupies the pages on each part of a game, read at each render. */
  readonly areasStep: () => boolean
  /** Whether a plugin occupies the choice of game engines, read at each render. */
  readonly enginesStep: () => boolean
}

/**
 * The `desktop-onboarding` overlay entry: upstream's {@link DesktopOnboardingEntry}, whose introduction, while a plugin
 * occupies `settings.account.onboarding.agents`, asks after the welcome whether the user works with WASD Engine on its
 * own or with another agent ({@link OnboardingWorkflowStep}), and leads the second choice to the occupant. The last choice
 * leads to the page of the Asset Library ({@link OnboardingLibraryStep}) once the account service has said that it asks
 * for contributions, and a signed-out user then signs in ({@link OnboardingSignInStep}). Its welcome step shows the occupant of
 * `settings.account.onboarding.welcome-art` in place of the still picture, and leads to the occupant of
 * `settings.account.onboarding.areas` while a plugin occupies it; the occupant of `settings.account.onboarding.engines`
 * then asks for the game engines. It offers no Skip: each step's action shows at the right of the row under the page,
 * whose middle, and the sign-in dialog at the end, hold the occupant of `settings.account.onboarding.status`.
 * @param props - upstream's entry's props, what the Asset Library's page offers and shows, the slots' presence and
 * renderer, and the account's sign-in actions.
 * @returns upstream's entry.
 */
export function WasdengineDesktopOnboardingEntry({
  agentsStep, agentLogos, areasStep, enginesStep, start, cancel, showLogin, renderSlot, useLibraryOffer, useLibraryPictures, ...props
}: PropsRuntime<'shell.overlay'> & PropsLocale<'settings.account'> & InjectFace<WasdengineDesktopOnboardingInjected>
  & PropsRenderSlots<'settings.account.onboarding.agents' | 'settings.account.onboarding.agent-logos' | 'settings.account.onboarding.welcome-art'
    | 'settings.account.onboarding.areas' | 'settings.account.onboarding.engines' | 'settings.account.onboarding.status'>) {
  const account = props.useAccount(value => value)
  const colorScheme = props.useTheme(snapshot => snapshot.active.colorScheme)
  const libraryOffer = useLibraryOffer(value => value)
  const pictures = useLibraryPictures(value => value)
  const atLibrary = props.useOnboarding(state => state.progress.step === 'library')
  const { t } = props
  const agents = agentsStep()
  const hasLogos = agentLogos()
  const hasAreas = areasStep()
  const hasEngines = enginesStep()
  const logos = useMemo(() => hasLogos ? () => renderSlot(AGENT_LOGOS_SLOT, {}) : undefined, [hasLogos, renderSlot])
  const renderAgents = useMemo(
    () => agents ? (owner: OnboardingAgentsOwner) => renderSlot(AGENTS_STEP_SLOT, owner) : undefined, [agents, renderSlot])
  const renderAreas = useMemo(
    () => hasAreas ? (owner: OnboardingAreasOwner) => renderSlot(AREAS_STEP_SLOT, owner) : undefined, [hasAreas, renderSlot])
  const renderEngines = useMemo(
    () => hasEngines ? (owner: OnboardingEnginesOwner) => renderSlot(ENGINES_STEP_SLOT, owner) : undefined, [hasEngines, renderSlot])
  const renderWorkflow = useMemo(() => agents
    ? (owner: OnboardingWorkflowOwner) => <OnboardingWorkflowStep {...owner} agentLogos={logos} t={t} />
    : undefined, [agents, logos, t])
  // A restart on the page reads the offer again, and the page waits for it; no other step does.
  const renderLibrary = useMemo(() => {
    if (libraryOffer.status === 'none' || libraryOffer.status === 'reading' && !atLibrary) return undefined
    const offer = libraryOffer.status === 'offered' ? libraryOffer : undefined
    return (owner: OnboardingLibraryOwner) => <OnboardingLibraryStep {...owner} offer={offer} pictures={pictures} t={t} />
  }, [atLibrary, libraryOffer, pictures, t])
  const renderStatus = useCallback((owner: OnboardingStatusOwner) => renderSlot(STATUS_SLOT, owner), [renderSlot])
  const renderSignIn = useCallback(() => <OnboardingSignInStep account={account}
    colorScheme={colorScheme} start={start} cancel={cancel} showLogin={showLogin} renderStatus={renderStatus} t={t} />,
  [account, cancel, colorScheme, renderStatus, showLogin, start, t])
  const renderWelcomeArt = useCallback<RenderOnboardingWelcomeArt>(
    (owner, still) => renderSlot(WELCOME_ART_SLOT, owner, { fallback: still }), [renderSlot])
  return <DesktopOnboardingEntry {...props} renderAgents={renderAgents} renderAreas={renderAreas} renderEngines={renderEngines}
    renderWorkflow={renderWorkflow} renderLibrary={renderLibrary} renderSignIn={renderSignIn} renderStatus={renderStatus}
    renderWelcomeArt={renderWelcomeArt} forwardInNavigation />
}
