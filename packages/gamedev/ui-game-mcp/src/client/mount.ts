/**
 * Remote contribution and registrations of the game MCP browser plugin: the setup for another agent as the Desktop
 * introduction's step after its With another agent choice, whose card shows the agents' logos, and as the Other agents
 * section of Settings, with the choice of how the user builds games; while that choice is With another agent, the
 * projects view in place of the conversation; and the window opening each Session that a connected agent's call asks it
 * to show, such as the one whose game the agent started; the Session's Game tab then opens for the agent's run.
 */
import type { Context } from '@deepseek-ai/cordis'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { OnboardingSettings } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-game-mcp/remote'
import type { GameMcpView } from '@deepseek-ai/dsh-game-mcp/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { AgentProjects } from './AgentProjects.tsx'
import {
  AgentLogoRow, AgentSetupIcon, AgentSetupSection, AgentSetupStep, type AgentSetupInjected, type AgentSetupSectionInjected,
} from './AgentSetup.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { createServerSource, type ServerSource } from './source.ts'

/** Services required before the Remote contribution mounts. */
export const inject = ['remote', 'slots', 'locale', 'remoteAccess', 'configForms']

/** Id of the Other agents section of Settings. */
const SECTION_ID = 'other-agents'

/** Loader entry of the account plugin, whose settings hold the Desktop introduction's progress with the workflow choice. */
const ONBOARDING_ENTRY = 'ui-settings-account'

/** Key of the main column's Conversation, which the projects view shadows. */
const CONVERSATION_PANEL = 'conversation'

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-game-mcp: dictionaries')
  const t = ctx.locale.bind(NS)
  // The Host forwards the event only to windows that may read the Session.
  ctx.effect(() => ctx.remote.$on('game-mcp/reveal', (sessionId) => { ctx.get('uiWorkspace')?.openSession(sessionId) }), 'ui-game-mcp: reveal Sessions')
  const onboarding = ctx.configForms.get<OnboardingSettings>(ONBOARDING_ENTRY)
  ctx.remoteAccess.whenAccess('gameMcp/watch', function* () {
    const source: ServerSource = createServerSource(() => ctx.remote.$stream<GameMcpView>({
      name: 'game MCP server',
      open: signal => ctx.remote.gameMcp.watch(signal),
      ended: () => new Error('the game MCP server stream ended'),
    }))
    yield () => { source.close() }
    const injected = (): AgentSetupInjected => ({
      hooks: { server: source.observable },
      copyText: writeClipboard,
    })
    const sectionInjected = (): AgentSetupSectionInjected => ({
      hooks: { server: source.observable, onboarding },
      copyText: writeClipboard,
      setWorkflow: workflow => onboarding.set('workflow', workflow),
    })
    // The introduction shows the step and the logos before a signed-out user signs in; Settings, which only a signed-in
    // user reaches, keeps the section.
    yield ctx.slots.inject('settings.account.onboarding.agents', () => ctx.slots.register({
      name: 'settings.account.onboarding.agents', locale: NS, inject: injected,
    }, AgentSetupStep))
    yield ctx.slots.inject('settings.account.onboarding.agent-logos', () => ctx.slots.register({
      name: 'settings.account.onboarding.agent-logos',
    }, AgentLogoRow))
    yield ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: SECTION_ID, order: 5, label: () => t('nav'), locale: NS, inject: sectionInjected,
    }, AgentSetupSection))
    // While the user builds games with another agent, the projects view shadows the Conversation, which stays registered
    // and shows again when the choice changes back; the view keeps the right column's Session, and so its Game tab.
    yield ctx.slots.inject('main', () => {
      let unregister: (() => void) | undefined
      const sync = (): void => {
        const agent = onboarding.getSnapshot().value?.workflow === 'agent'
        if (agent === (unregister !== undefined)) return
        if (agent) {
          unregister = ctx.slots.register({
            name: 'main', key: CONVERSATION_PANEL, priority: -1, locale: NS, inject: injected,
            children: { 'game-mcp.projects.actions': { kind: 'list', scope: 'root' } },
          }, AgentProjects)
          return
        }
        unregister?.()
        unregister = undefined
      }
      const unsubscribe = onboarding.subscribe(sync)
      sync()
      return () => {
        unsubscribe()
        unregister?.()
      }
    })
    yield ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
      name: 'settings.section.icon', id: SECTION_ID,
    }, AgentSetupIcon))
  })
}

/**
 * Mount the game MCP Remote, then the UI that calls it; the UI is withdrawn before the Remote.
 * @param ctx - client plugin lifetime.
 * @param contribution - generated game MCP Remote definitions.
 * @returns the disposer that removes both contributions.
 */
export async function mountGameMcp(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.gameMcp', ...inject.slice(1)], registerUi)
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await unmountRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
