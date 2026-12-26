/** Publish agent playtests to the private Desktop parent. The renderer and game processes never control the tray. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-godot'

/**
 * Follow the game service across plugin reloads, even when the app's window is hidden.
 * @param ctx - Desktop profile context.
 * @param send - private parent IPC.
 * @returns a command that stops the agent playtests active when it arrives.
 */
export function installDesktopPlaytests(ctx: Context, send: (message: object) => Promise<void>): () => void {
  const publish = (count: number, project?: string): void => {
    const message = { type: 'wasd-playtests', count, ...project === undefined ? {} : { project } }
    void send(message).catch((error: unknown) => { console.warn('Playtest tray unavailable', error) })
  }
  ctx.inject(['godot'], (inner) => {
    inner.effect(() => {
      const unwatch = inner.godot.watchAgentPlaytests(publish)
      return () => {
        unwatch()
        publish(0)
      }
    }, 'desktop-host: agent playtests')
  })
  return () => {
    void ctx.get('godot')?.stopAgentPlaytests().catch((error: unknown) => {
      console.warn('Could not stop agent playtests', error)
    })
  }
}
