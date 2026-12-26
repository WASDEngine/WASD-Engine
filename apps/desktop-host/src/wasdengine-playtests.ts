/**
 * Publish agent playtests to the private Desktop parent. The renderer and game processes never control the tray. The
 * parent counts none for a Host that has published nothing, so a Host without playtests sends no message: a parent
 * without the tray, such as the smoke test of packaging, ends a Host whose message it does not know.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-godot'

/**
 * Follow the game service across plugin reloads, even when the app's window is hidden.
 * @param ctx - Desktop profile context.
 * @param send - private parent IPC.
 * @returns a command that stops the agent playtests active when it arrives.
 */
export function installDesktopPlaytests(ctx: Context, send: (message: object) => Promise<void>): () => void {
  let published = 0
  const publish = (count: number, project?: string): void => {
    if (count === 0 && published === 0) return
    published = count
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
