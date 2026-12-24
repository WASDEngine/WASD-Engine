/**
 * One tool of the set-up: its installation, which a plugin or the game engines own, and how the window shows it.
 * @module @deepseek-ai/dsh-game-tool-setup/src/tool
 */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Installation, InstallationView } from './installation.ts'
import type { ToolSetupCalls, ToolSetupId, ToolSetupItem } from './types.ts'

/** What the set-up asks of an installation. */
export type SetupInstallation = Pick<Installation, 'view' | 'install' | 'watch'>

/** One tool of the set-up. */
export class SetupTool {
  /**
   * @param id - the tool.
   * @param calls - tells which of the agents' calls wait for it.
   * @param installation - its installation.
   */
  constructor(
    readonly id: ToolSetupId,
    private readonly calls: () => readonly ToolSetupCalls[],
    private readonly installation: SetupInstallation,
  ) {}

  /**
   * How far the tool is. An installation that cannot tell, such as one whose files cannot be read, counts as failed,
   * so that the window still has the others.
   * @param signal - cancellation.
   * @returns the view.
   */
  async view(signal: AbortSignal): Promise<InstallationView> {
    return await this.attempt(signal, () => this.installation.view(signal))
  }

  /**
   * Install the tool, or join its running installation.
   * @param signal - ends this wait; the installation goes on.
   * @param again - whether the user asks for this attempt, which also a tool gets whose server had a wrong file.
   * @returns the view once the installation settled.
   */
  async install(signal: AbortSignal, again: boolean = false): Promise<InstallationView> {
    return await this.attempt(signal, () => this.installation.install(signal, again))
  }

  /**
   * Observe changes of the view.
   * @param listener - called after each change.
   * @returns the unsubscriber.
   */
  watch(listener: () => void): () => void {
    return this.installation.watch(listener)
  }

  /**
   * The tool as the window shows it.
   * @param signal - cancellation.
   * @param expected - whether a missing tool installs by itself, so that the window says that it waits.
   * @returns the item, or undefined for a tool that nothing installs.
   */
  async item(signal: AbortSignal, expected: boolean): Promise<ToolSetupItem | undefined> {
    const view = await this.view(signal)
    const { id } = this
    const calls = this.calls()
    const sized = 'totalBytes' in view ? { totalBytes: view.totalBytes } : {}
    switch (view.state) {
      case 'unsupported': return undefined
      case 'missing': return expected ? { id, state: 'waiting', receivedBytes: 0, ...sized, calls } : undefined
      case 'downloading': return { id, state: view.state, receivedBytes: view.receivedBytes, ...sized, calls }
      case 'installing':
      case 'ready': return { id, state: view.state, receivedBytes: view.totalBytes ?? 0, ...sized, calls }
      case 'failed': {
        const { state, receivedBytes, message, wrongFile } = view
        return { id, state, receivedBytes, ...sized, message, ...wrongFile === true ? { wrongFile } : {}, calls }
      }
      /* v8 ignore next -- closed InstallationView union exhaustiveness guard */
      default: return assertNever(view, 'InstallationView')
    }
  }

  private async attempt(signal: AbortSignal, ask: () => Promise<InstallationView>): Promise<InstallationView> {
    try {
      return await ask()
    } catch (error) {
      signal.throwIfAborted()
      return { state: 'failed', message: (error as Error).message, receivedBytes: 0 }
    }
  }
}
