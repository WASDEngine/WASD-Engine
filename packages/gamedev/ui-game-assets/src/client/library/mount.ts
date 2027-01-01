/**
 * The Asset Library's part of the plugin, apart from the project's own Assets tab: the `assetLibrary` Remote, and the
 * tab that searches the library, whose guide entry shows while the signed-in account may use it. The tab type is
 * registered once the library was offered for the first time and stays, so that an open tab keeps its body when the
 * account signs out; the body then says why it finds nothing.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-asset-library/remote'
import type { LibraryCatalog, LibraryView } from '@deepseek-ai/dsh-asset-library/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { ViewerLimits } from '../AssetsTab.tsx'
import { NS } from '../locales.ts'
import { sessionStates } from '../project-tab.ts'
import { LIBRARY_TAB_KIND } from '../tab-kinds.ts'
import { libraryCalls, readLibraryFile } from './calls.ts'
import { followLibrary } from './follow.ts'
import { LibraryGlyph } from './icon.tsx'
import { LibraryTab, LibraryTabTitle, type LibraryTabInjected } from './LibraryTab.tsx'
import { LibrarySource } from './source.ts'

/** Registry id of the library's tab type, also its slot key. */
export const LIBRARY_TAB_ID = '@deepseek-ai/dsh-client-ui-game-assets/library'

/** Services that the library's part needs before its Remote mounts. */
export const LIBRARY_INJECT = ['remote', 'slots', 'locale', 'remoteAccess', 'sidebarRightTabs', 'sessions']

/** What the plugin's Assets tab and its library share. */
export interface LibrarySeat {
  /**
   * The folder that a Session works in now, where an asset is added.
   * @param sessionId - the Session.
   * @returns the folder; undefined until the Host names one.
   */
  readonly folderOf: (sessionId: SessionId) => string | undefined
  /** Whether the library is offered, which the Assets tab's button to it follows. */
  readonly offered: SnapshotStore<boolean>
  /** The caps of what the views read and decode. */
  readonly limits: ViewerLimits
}

function registerUi(ctx: Context, { folderOf, offered, limits }: LibrarySeat): void {
  const t = ctx.locale.bind(NS)
  const remote = ctx.remote.assetLibrary
  const catalog = createSnapshotStore<LibraryCatalog | null>(null)
  const sourceOf = sessionStates(ctx, 'ui-game-assets library', sessionId => new LibrarySource(
    libraryCalls(remote, () => folderOf(sessionId)),
    () => Date.now(),
    (error) => { ctx.logger.warn('ui-game-assets: a call of the Asset Library failed', error) },
  ))
  const injected = (scopeKey: string): LibraryTabInjected => {
    const source = sourceOf(brandString<SessionId>(scopeKey))
    return {
      hooks: { library: source.state, playing: source.player.state, catalog },
      source,
      read: (id, signal) => readLibraryFile(document.baseURI, id, signal),
      limits,
    }
  }
  ctx.remoteAccess.whenAccess('assetLibrary/follow', function* () {
    let withdraw: (() => void) | undefined
    /** Register the tab type, with its guide entry while the library is offered. */
    const register = (guide: boolean): void => {
      withdraw?.()
      withdraw = ctx.sidebarRightTabs.register({
        id: LIBRARY_TAB_ID,
        kind: LIBRARY_TAB_KIND,
        priority: 'builtin',
        title: () => t('library.title'),
        ...guide
          ? { guide: [{ id: 'library', order: 2, title: () => t('library.title'), description: () => t('library.guide'), icon: LibraryGlyph }] }
          : {},
      })
    }
    const offer = (next: LibraryCatalog | null): void => {
      catalog.set(next)
      const now = next !== null
      if (now === offered.getSnapshot()) return
      register(now)
      offered.set(now)
    }
    yield () => {
      withdraw?.()
      offered.set(false)
    }
    yield ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab', key: LIBRARY_TAB_ID, locale: NS, inject: injected,
    }, LibraryTab))
    yield ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab.title', key: LIBRARY_TAB_ID, locale: NS,
    }, LibraryTabTitle))
    yield followLibrary(() => ctx.remote.$stream<LibraryView>({
      name: 'Asset Library',
      open: signal => remote.follow(signal),
      ended: () => /* plain-error: the stream's own retry logs it. */ new Error('the Asset Library stream ended'),
    }), offer)
  })
}

/**
 * Mount the `assetLibrary` Remote, then the tab that calls it; the tab is withdrawn before the Remote.
 * @param ctx - the lifetime of the library's part.
 * @param contribution - generated `assetLibrary` Remote definitions.
 * @param seat - what the Assets tab shares.
 * @returns the disposer that removes both contributions.
 */
export async function mountLibrary(ctx: Context, contribution: TypertRemoteContribution, seat: LibrarySeat): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.assetLibrary', ...LIBRARY_INJECT.slice(1)], (scope) => { registerUi(scope, seat) })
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
