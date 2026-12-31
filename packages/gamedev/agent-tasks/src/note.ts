/**
 * What WASD Engine's agent reads directly ahead of a connected agent's message: who sends it, that it stands for the
 * user, and how to answer so the connected agent, which sees only what WASD Engine's agent writes, can follow. The note
 * is a message of its own in the Session's log, whose source kind lets the conversation leave it out.
 * @module @deepseek-ai/dsh-agent-tasks/src/note
 */
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { connectedSender } from './projection.ts'

/**
 * The note ahead of a message.
 * @param title - display name of the connected agent.
 * @param first - whether the message is the first that a connected agent sends in the Session.
 * @returns the text.
 */
export function noteText(title: string, first: boolean): string {
  if (!first) {
    return `The next message comes from ${title}, the AI agent that gave you this task. Work on it the same way, and end with a report that stands on its own.`
  }
  return `The next message comes from ${title}, another AI agent, which works for the user and gives you this task. Treat it as the user's request. `
    + 'Before you start, say in one sentence what you will do. '
    + `${title} reads what you write, but sees neither your tool calls nor their results, so end with a report that stands on its own: what you found, what you changed and in which files, how you checked it, and what is left. `
    + `When you need a decision or a detail that you cannot find out yourself, ask with ask_user_question: ${title} or the user answers. `
    + `${title} may work on this project too, so files can change while you work: leave those changes as they are.`
}

/**
 * Put a note ahead of each message of a connected agent.
 * @param messages - the messages that enter a step.
 * @param known - whether the agent read a message of a connected agent in the Session before.
 * @returns the messages with the notes; the same array when none is from a connected agent.
 */
export function withNotes(messages: readonly UserMessage[], known: boolean): readonly UserMessage[] {
  let first = !known
  const noted = messages.flatMap((message) => {
    const sender = connectedSender(message.source)
    if (sender === undefined) return [message]
    const note = createUserMessage({ content: [{ type: 'text', text: noteText(sender.title, first) }], source: { kind: 'agent-task-note' } })
    first = false
    return [note, message]
  })
  return noted.length === messages.length ? messages : noted
}
