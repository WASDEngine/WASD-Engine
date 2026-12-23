/**
 * Game tools, browser half: the Game tools tab of the Plugins page, which Settings → Plugins opens. It lists ambientCG,
 * Blender, ElevenLabs, the game add-ons, Nano Banana, and Poly Haven with their package logos and Loader state and
 * switches each tool in the profile patch through the `pluginManager` Remote; a `shell.overlay` entry shows what a
 * switch write left to say. The tab does not read the Host before it renders. Settings → General also gets
 * the usage reports switch of Agent feedback while the Host serves that entry, and the header of Settings loses its Open
 * configuration file button.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the ctx.remote merge with its forwarded-event keys, and the plugin manager's event declarations `$on` reads.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-plugin-manager/types'
// Type-only: the `settings.general.item`, `settings.action`, `plugins.tab`, and `shell.overlay` SlotMap merges; their
// owners declare the slots at runtime.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { LocalizedText } from '@deepseek-ai/dsh-package-manifest'
import { GameToolsController } from './controller.ts'
import { GameToolsNoticeToast, type GameToolsNoticeToastInjected } from './GameToolsNoticeToast.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { PluginsGameToolsTab, type PluginsGameToolsTabInjected } from './PluginsGameToolsTab.tsx'
import { AGENT_FEEDBACK_ENTRY, UsageReportsPreference, type UsageReportsSettings } from './usage-reports.ts'
import { UsageReportsRow, UsageReportsToast, type UsageReportsInjected } from './UsageReportsRow.tsx'

export type { GameToolNotice, GameToolOutcome, GameToolsSnapshot, GameToolsState, ManagedGameTool, ToolControl } from './controller.ts'
export type { GameToolsNoticeToastInjected, GameToolsNoticeToastProps } from './GameToolsNoticeToast.tsx'
export type { GameToolsLocaleKey } from './locales.ts'
export type { PluginsGameToolsTabInjected, PluginsGameToolsTabProps } from './PluginsGameToolsTab.tsx'
export type { GameToolEntry, GameToolSlot, ReadFailure } from './tools.ts'
export type { UsageReportsMutation, UsageReportsSettings } from './usage-reports.ts'
export type { UsageReportsInjected, UsageReportsRowProps, UsageReportsToastProps } from './UsageReportsRow.tsx'

/** Registration id of the tab. */
const TAB_ID = 'game-tools'

/** Registration id of the usage reports switch in Settings → General, after the Session log upload row. */
const USAGE_REPORTS_ID = 'agent-feedback.usage-reports'

/** Services the tab reads besides `remote.pluginManager`, which the tab and its toast wait for on their own. */
export const inject = ['slots', 'locale', 'remote', 'remote.pluginInventory']

/** Renders nothing where ui-settings-general's Open configuration file button would be. */
function NoConfigurationFileButton(): null {
  return null
}

/**
 * Contribute the Game tools tab of the Plugins page and the toast of its switch writes, which register in their own scope
 * once `remote.pluginManager` exists, and the usage reports switch of Settings → General, and take the Open configuration
 * file button out of the header of Settings.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-game-tools: dictionaries')
  const t = ctx.locale.bind(NS)
  const resolveText = (text: LocalizedText): string => ctx.locale.resolveText(text)

  ctx.inject(['remote.pluginManager'], (scope) => {
    const controller = new GameToolsController(scope)
    scope.effect(() => () => { controller.dispose() }, 'ui-game-tools: controller')
    // A plugin manager operation from this tab, the Plugins page, or another client, or a reconnection, reads the tools again.
    scope.effect(() => {
      const disposers = [
        scope.remote.$on('plugin-manager/changed', () => { controller.changed() }),
        scope.on('connection/reset', () => { controller.changed() }),
      ]
      return () => { for (const dispose of disposers) dispose() }
    }, 'ui-game-tools: Host changes')
    const face: PluginsGameToolsTabInjected = controller.face(resolveText)
    scope.slots.inject('plugins.tab', () => scope.slots.register({
      name: 'plugins.tab',
      id: TAB_ID,
      order: -10,
      label: () => t('tab'),
      locale: NS,
      inject: () => face,
    }, PluginsGameToolsTab))
    // The frame's overlay outlives the tab, so leaving the tab or the page cuts no toast short.
    const notices: GameToolsNoticeToastInjected = controller.noticeFace(resolveText)
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay',
      id: 'game-tools.toast',
      locale: NS,
      inject: () => notices,
    }, GameToolsNoticeToast))
  })

  // The button has no switch of its own. An entry with its id and a lower priority renders in its place.
  ctx.slots.inject('settings.action', () => ctx.slots.register({
    name: 'settings.action', id: 'open-document', priority: -1,
  }, NoConfigurationFileButton))

  // Agent feedback's usage reports switch, in Settings → General while the Host serves the `agent-feedback` entry; its
  // notice outlives Settings.
  ctx.inject(['configForms'], (scope) => {
    const form = scope.configForms.get<UsageReportsSettings>(AGENT_FEEDBACK_ENTRY)
    const preference = new UsageReportsPreference(form)
    const face = (): UsageReportsInjected => ({
      hooks: { usageReports: form, mutation: preference.state },
      setEnabled: enabled => preference.setEnabled(enabled),
      dismiss: () => { preference.dismiss() },
    })
    scope.effect(() => scope.configForms.whileServed([AGENT_FEEDBACK_ENTRY], () => scope.slots.inject('settings.general.item', () =>
      scope.slots.register({ name: 'settings.general.item', id: USAGE_REPORTS_ID, order: 91, locale: NS, inject: face }, UsageReportsRow))),
    'ui-game-tools: usage reports switch')
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: `${USAGE_REPORTS_ID}.toast`, locale: NS, inject: face,
    }, UsageReportsToast))
  })
}
