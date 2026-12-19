/**
 * Remote contribution and registrations of the set-up's progress, while the Peer may follow the `toolSetup` Remote: the
 * line in the Desktop introduction, the row at the sidebar's foot with its list, and the line in the Chat under steps that
 * wait for a tool.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-game-tool-setup/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { ToolSetupView } from '../types.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { createSetupModel } from './model.ts'
import { SetupLine } from './SetupLine.tsx'
import type { SetupInjected } from './SetupParts.tsx'
import { SetupRow } from './SetupRow.tsx'
import { SetupWait } from './SetupWait.tsx'

/** Services required before the Remote contribution mounts. */
export const inject = ['remote', 'slots', 'locale', 'remoteAccess']

/** Id of the row at the sidebar's foot and of the line in the Chat. */
const ENTRY_ID = 'game-tool-setup'

/** Order of the row at the sidebar's foot: first, before the row that sets up another agent (-10). */
const SIDEBAR_ORDER = -20

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'game-tool-setup: dictionaries')
  const remote = ctx.remote.toolSetup
  /** Try again what failed; the follow stream tells how it goes. */
  const retry = async (): Promise<void> => {
    try {
      const answer = await remote.retry()
      if (!answer.ok) ctx.logger.warn('game-tool-setup: trying again failed', answer.error.message)
    } catch (error) {
      ctx.logger.warn('game-tool-setup: trying again failed', error)
    }
  }
  ctx.remoteAccess.whenAccess('toolSetup/follow', function* () {
    const model = createSetupModel(() => ctx.remote.$stream<ToolSetupView>({
      name: 'tool set-up',
      open: signal => remote.follow(signal),
      ended: () => new Error('the tool set-up stream ended'),
    }))
    yield () => { model.close() }
    const injected = (): SetupInjected => ({
      hooks: { setup: model.observable },
      retry: () => { void retry() },
    })
    yield ctx.slots.inject('settings.account.onboarding.status', () => ctx.slots.register({
      name: 'settings.account.onboarding.status', locale: NS, inject: injected,
    }, SetupLine))
    yield ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
      name: 'sidebar.footer.action', id: ENTRY_ID, order: SIDEBAR_ORDER, locale: NS, inject: injected,
    }, SetupRow))
    yield ctx.slots.inject('conversation.chat.process.status', () => ctx.slots.register({
      name: 'conversation.chat.process.status', id: ENTRY_ID, locale: NS, inject: injected,
    }, SetupWait))
  })
}

/**
 * Mount the `toolSetup` Remote, then the UI that calls it; the UI is withdrawn before the Remote.
 * @param ctx - client plugin lifetime.
 * @param contribution - generated `toolSetup` Remote definitions.
 * @returns the disposer that removes both contributions.
 */
export async function mountToolSetup(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.toolSetup', ...inject.slice(1)], registerUi)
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
