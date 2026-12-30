/**
 * How Chat shows what a connected agent sends WASD Engine's agent (`@deepseek-ai/dsh-agent-tasks`): a line above the
 * message names the sender, since the message sits where the user's own do, and the note that WASD Engine's agent reads
 * ahead of such messages has no row.
 */
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import type { NS } from './locales.ts'
import css from './task-messages.module.css'

/** The message source kind of the note. */
export const TASK_NOTE_SOURCE = 'agent-task-note'

/** Claims the notes on the Chat target, so the generic message Definition never presents them. */
export const taskNoteDefinition: ConversationNodeDefinition<null> = {
  kind: 'wasd-agent-task-note',
  target: 'chat',
  match: (event) => {
    if (event.type !== 'user/message' || !isAppendSurfaceEvent(event)) return null
    // The source kind is merge-extensible; a log may hold kinds that this package does not know.
    const kind: string = event.data.source.kind
    return kind === TASK_NOTE_SOURCE ? { id: String(event.data.id), role: 'start', exclusive: true } : null
  },
  start: () => null,
  update: context => context.state,
  buildViewNode: () => null,
}

/**
 * The connected agent that sent a message, as the Session's log names it. The log is a file, so each field is checked.
 * @param source - the message's source.
 * @returns the agent's display name, or null for a message of anyone else.
 */
export function senderName(source: unknown): string | null {
  if (typeof source !== 'object' || source === null || !('kind' in source) || source.kind !== 'user') return null
  if (!('principal' in source) || typeof source.principal !== 'object' || source.principal === null) return null
  const { principal } = source
  if (!('kind' in principal) || principal.kind !== 'connected-agent' || !('title' in principal)) return null
  return typeof principal.title === 'string' && principal.title.trim() !== '' ? principal.title : null
}

/**
 * Render the line above a connected agent's message.
 * @param props - the sender's display name, which the seat's selector matched, and copy.
 * @returns the line.
 */
export function SenderLine({ matched, t }: { readonly matched: string } & PropsLocale<typeof NS>) {
  return <span className={css.sender}>{t('tasks.from', { name: matched })}</span>
}
