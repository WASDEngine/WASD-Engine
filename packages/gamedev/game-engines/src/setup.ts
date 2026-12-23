/**
 * One chosen engine as a tool of WASD Engine's set-up, whose progress the window shows beside the other tools'. The
 * game engines service installs a chosen engine by itself; the set-up tells how far it is and tries a failed one again.
 */
import type { InstallationView, SetupInstallation } from '@deepseek-ai/dsh-game-tool-setup'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { GameEngineView } from './types.ts'

/** Nothing that the set-up shows. */
const NONE: InstallationView = { state: 'unsupported' }

/** What the set-up reads of an engine. */
export interface SetupEngine {
  /**
   * Look at the engine.
   * @param signal - cancellation.
   * @returns its view, or undefined while the user does not build games with it or no plugin provides it.
   */
  view(signal: AbortSignal): Promise<GameEngineView | undefined>
  /**
   * Install the engine, or join its running installation.
   * @param signal - ends this wait; the installation goes on.
   * @param again - whether the user asks for this attempt.
   * @returns the view once the installation settled.
   */
  install(signal: AbortSignal, again: boolean): Promise<GameEngineView>
  /**
   * Observe changes of the view.
   * @param listener - called after each change.
   * @returns the unsubscriber.
   */
  watch(listener: () => void): () => void
}

/**
 * Show an engine as a tool of the set-up. It is `unsupported`, which the window leaves out, while the user does not
 * build games with it, and while it waits for something that only the user can do.
 * @param engine - the engine.
 * @returns its installation.
 */
export function engineSetup(engine: SetupEngine): SetupInstallation {
  /** What arrived of the engine's last download, which its view leaves out once the download ended. */
  let arrived: { readonly receivedBytes: number; readonly totalBytes?: number } = { receivedBytes: 0 }
  const viewOf = ({ state, progress, needs, message, wrongFile }: GameEngineView): InstallationView => {
    const { totalBytes } = arrived
    const sized = totalBytes === undefined ? {} : { totalBytes }
    switch (state) {
      case 'unsupported': return NONE
      case 'missing': return needs === undefined ? { state } : NONE
      case 'installing':
        // The engine's own installer shows its progress in its own window.
        if (progress?.phase === 'external') return NONE
        if (progress !== undefined && progress.phase !== 'downloading') return { state, ...sized }
        arrived = {
          receivedBytes: progress?.receivedBytes ?? 0,
          ...progress?.totalBytes === undefined ? {} : { totalBytes: progress.totalBytes },
        }
        return { state: 'downloading', ...arrived }
      case 'ready': return { state, ...sized }
      case 'failed': return { state, message: message ?? '', ...wrongFile === undefined ? {} : { wrongFile }, ...arrived }
      /* v8 ignore next -- closed GameEngineState union exhaustiveness guard */
      default: return assertNever(state, 'GameEngineView.state')
    }
  }
  return {
    async view(signal) {
      const view = await engine.view(signal)
      return view === undefined ? NONE : viewOf(view)
    },
    async install(signal, again = false) { return viewOf(await engine.install(signal, again)) },
    watch: listener => engine.watch(listener),
  }
}
