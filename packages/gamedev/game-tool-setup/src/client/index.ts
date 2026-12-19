/** Browser half of the tool set-up: how far it is, in the introduction, at the sidebar's foot, and in the Chat. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-game-tool-setup/remote'
import { mountToolSetup } from './mount.ts'

export { inject } from './mount.ts'
export type { ToolSetupUiKey } from './locales.ts'
export type { SetupPhase, SetupSnapshot } from './progress.ts'
export type { SetupLineProps } from './SetupLine.tsx'
export type { SetupFace, SetupInjected } from './SetupParts.tsx'
export type { SetupRowProps } from './SetupRow.tsx'
export type { SetupWaitProps } from './SetupWait.tsx'

/**
 * Mount the `toolSetup` Remote, then the set-up's progress.
 * @param ctx - browser plugin context.
 * @returns the disposer that withdraws the progress, then the Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountToolSetup(ctx, remote)
}
