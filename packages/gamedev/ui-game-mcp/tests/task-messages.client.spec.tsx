// @vitest-environment jsdom
/**
 * A connected agent's messages in Chat: the line above one names the agent, read from the Session's log, which is a file
 * that may hold anything; the note that WASD Engine's agent reads ahead of them has no row in a Chat assembled from the
 * real Definitions, and without the Definition it shows as a context row.
 */
import { cleanup, render } from '@testing-library/react'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatConversationViewNode } from '../../../client/ui-chat/src/client/contract/chat-nodes.ts'
import type { ChatSnapshot } from '../../../client/ui-chat/src/client/contract/snapshot.ts'
import { chatViewDefinition } from '../../../client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts'
import { messageDefinition } from '../../../client/ui-chat/src/client/conversation-nodes/message.ts'
import { ConversationNodeAssembler } from '../../../client/ui-conversation/src/client/conversation/assembler.ts'
import { en } from '../src/client/locales.ts'
import { SenderLine, senderName, TASK_NOTE_SOURCE, taskNoteDefinition } from '../src/client/task-messages.tsx'

afterEach(cleanup)

const MUSE = { kind: 'user', rpcId: 'request-1', principal: { kind: 'connected-agent', id: 'muse', title: 'Muse' } }

/** One logged event as the Client history delivers it. */
function event(type: string, seq: number, data: unknown, surfaceOp: 'append' | null = null) {
  return { type, seq: SessionSeq(seq), time: seq * 1_000, ...surfaceOp === null ? {} : { surfaceOp }, data } as never
}

function message(id: string, source: Record<string, unknown>, text: string, seq: number, surfaceOp: 'append' | null = 'append') {
  return event('user/message', seq, { id, role: 'user', source, content: [{ type: 'text', text }] }, surfaceOp)
}

/** The Nodes of a Chat in which Muse gave WASD Engine's agent a task. */
function chatNodes(extra: readonly ConversationNodeDefinition[]): ChatConversationViewNode[] {
  const assembler = new ConversationNodeAssembler(
    { entries: () => [...extra, messageDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
  )
  assembler.replaceWindow([
    event('turn/start', 1, { turn: 1 }),
    event('step/start', 2, { turn: 1, step: 1 }),
    message('note', { kind: TASK_NOTE_SOURCE }, 'The next message is from Muse.', 3),
    message('task', MUSE, 'I am hitting frame drops.', 4),
  ].map(entry => ({ type: 'event' as const, event: entry })), false)
  assembler.activateTarget('chat')
  return [...(assembler.snapshot('chat') as ChatSnapshot).nodes.values()] as ChatConversationViewNode[]
}

describe('taskNoteDefinition', () => {
  it('claims the appended notes and nothing else', () => {
    expect(taskNoteDefinition.match(message('note', { kind: TASK_NOTE_SOURCE }, 'Note', 3))).toEqual({ id: 'note', role: 'start', exclusive: true })
    expect(taskNoteDefinition.match(message('note', { kind: TASK_NOTE_SOURCE }, 'Note', 3, null))).toBeNull()
    expect(taskNoteDefinition.match(message('task', MUSE, 'Task', 4))).toBeNull()
    expect(taskNoteDefinition.match(event('turn/start', 1, { turn: 1 }))).toBeNull()
  })

  it('keeps the note out of Chat, which shows the agent\'s message', () => {
    expect(chatNodes([taskNoteDefinition]).map(node => node.kind)).toEqual(['user'])
    expect(chatNodes([]).map(node => node.kind)).toEqual(['context', 'user'])
  })
})

describe('senderName', () => {
  it('names the connected agent that sent a message', () => {
    expect(senderName(MUSE)).toBe('Muse')
  })

  it.each([
    ['the user\'s own message', { kind: 'user' }],
    ['a share viewer\'s message', { kind: 'user', principal: { kind: 'share-viewer', title: 'Sam' } }],
    ['another kind of message', { kind: 'cron', principal: MUSE.principal }],
    ['a principal without a name', { kind: 'user', principal: { kind: 'connected-agent', id: 'muse' } }],
    ['a blank name', { kind: 'user', principal: { kind: 'connected-agent', title: ' ' } }],
    ['a name that is no text', { kind: 'user', principal: { kind: 'connected-agent', title: 7 } }],
    ['a principal that is no object', { kind: 'user', principal: 'Muse' }],
    ['an empty principal', { kind: 'user', principal: null }],
    ['a source that is no object', 'user'],
    ['no source', null],
  ])('names nobody for %s', (_name, source) => {
    expect(senderName(source)).toBeNull()
  })
})

it('writes the sender above the message', () => {
  const { container } = render(<SenderLine matched="Muse" t={makeTranslate(en)} />)
  expect(container.textContent).toBe('From Muse')
})
