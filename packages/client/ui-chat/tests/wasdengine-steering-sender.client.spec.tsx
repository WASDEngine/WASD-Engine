// @vitest-environment jsdom
/**
 * WASD Engine's sender seats of the messages to a working agent (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes): one that the agent has read offers its source to `conversation.chat.steering.before`, and one that waits to
 * `conversation.chat.pending-steering.before`, which render above the bubble; the user's own message that waits for the
 * Host has no seat. Without an entry that elects the source, the rows render as upstream's.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import type { SteeringMessageNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ChatNode } from '../src/client/contract/chat-nodes.ts'
import type { ChatFlowSlotProps, ChatNodeViewProps, UserContentInput } from '../src/client/contract/slots.ts'
import { ChatFlow } from '../src/client/chat/ChatFlow.tsx'
import { PendingSteeringRow, SteeringMessageNodeView } from '../src/client/chat/wasdengine-steering-sender.tsx'
import { en } from '../src/client/locale.ts'
import { createUserContentFixture } from './user-content-component-fixture.tsx'
import { unusedImageLoader } from './reasoning-component-fixture.tsx'

afterEach(cleanup)

const t: ChatNodeViewProps['t'] = makeTranslate(en, commonEn)

const FROM_MUSE = { kind: 'user', principal: { kind: 'connected-agent', id: 'muse', title: 'Muse' } }

const DATA: SteeringMessageNode = {
  kind: 'steering',
  messageId: 'fixture-steering' as SteeringMessageNode['messageId'],
  seq: 8,
  time: 8_000,
  content: [{ type: 'text', text: 'Check the shadows too.' }] as never,
  source: FROM_MUSE,
}

/** Renders the content of a bubble. */
function userContent(): ChatNodeViewProps<'steering'>['renderFactorySlot'] {
  const renderUserContent = createUserContentFixture()
  return (name, input) => {
    if (name !== 'conversation.chat.user.content') throw new Error(`Unexpected Chat Factory: ${name}`)
    return renderUserContent(input as UserContentInput, () => null, t)
  }
}

/** The row of the message once the agent has read it. */
function readRow(renderSlotChain: PropsRenderSlots<'conversation.chat.steering.before'>['renderSlotChain']) {
  const node = {
    key: 'fixture:steering:8', id: '8', kind: 'steering', target: 'chat', anchorSeq: 8,
    location: { kind: 'session' }, visibility: 'visible', data: DATA,
  } as ChatNode<'steering'>
  const props: Partial<ChatNodeViewProps<'steering'>> & Pick<ChatNodeViewProps<'steering'>, 'node' | 't'> = {
    node, t, loadImage: unusedImageLoader, openFile: vi.fn(), renderFactorySlot: userContent(),
  }
  return <SteeringMessageNodeView {...props as ChatNodeViewProps<'steering'>} renderSlotChain={renderSlotChain} />
}

/** The message as the Session's inbox holds it. */
const WAITING = { id: 'fixture-waiting', role: 'user', content: DATA.content, source: FROM_MUSE } as never

/** The row of the message while it waits. */
function waitingRow(renderSlotChain: PropsRenderSlots<'conversation.chat.pending-steering.before'>['renderSlotChain']) {
  return <PendingSteeringRow message={WAITING} renderSlotChain={renderSlotChain} loadImage={unusedImageLoader}
    renderFactorySlot={userContent()} t={t} />
}

/** The flow of an agent that works, without rows of its own. */
function flow(pendingInputs: ChatFlowSlotProps['pendingInputs'], renderSlotChain: ChatFlowSlotProps['renderSlotChain']) {
  const props: Partial<ChatFlowSlotProps> = {
    entries: [], pendingInputs, deferCollapse: false,
    useChat: select => select({ nodes: new Map(), navigation: { items: () => [] } } as never),
    useSession: select => select({ running: true } as never),
    useConnectionState: select => select('connected'),
    useChatNode: () => undefined,
    renderSlotChain, renderFactorySlot: userContent(), loadImage: unusedImageLoader, t,
  }
  return <ChatFlow {...props as ChatFlowSlotProps} />
}

it.each([
  ['has read', 'conversation.chat.steering.before', readRow],
  ['has not read yet', 'conversation.chat.pending-steering.before', waitingRow],
] as const)('offers the source of a message that the agent %s to its own seat, above the bubble', (_name, seat, row) => {
  const renderSlotChain = vi.fn(() => <span data-test-sender="">From Muse</span>)
  const { container } = render(row(renderSlotChain))
  expect(renderSlotChain).toHaveBeenCalledExactlyOnceWith(seat, { source: FROM_MUSE, kind: 'steering' }, { fallback: null })
  const sender = container.querySelector('[data-test-sender]')!
  const bubble = container.querySelector('[data-message-bubble]')!
  expect(bubble.textContent).toContain('Check the shadows too.')
  expect(sender.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
})

it.each([readRow, waitingRow])('renders the message alone while no entry elects its source', (row) => {
  const { container } = render(row((_key, _owner, options) => options?.fallback ?? null))
  expect(container.querySelector('[data-message-bubble]')?.textContent).toContain('Check the shadows too.')
  expect(container.textContent).not.toContain('From')
})

it('has the flow offer the messages that wait at the Host, and not the one that this window just sent', () => {
  const sent = { requestId: 'fixture-sent', placement: 'steering', time: 9_000, text: 'And the fog.', attachments: [] } as never
  const { container } = render(flow([WAITING, sent], (_key, owner) =>
    <p>{'source' in owner && owner.source === FROM_MUSE ? 'From Muse' : 'From nobody'}</p>))
  const bubbles = [...container.querySelectorAll('[data-message-bubble]')].map(bubble => bubble.textContent)
  expect(bubbles).toEqual([expect.stringContaining('Check the shadows too.'), expect.stringContaining('And the fog.')])
  expect([...container.querySelectorAll('p')].map(line => line.textContent)).toEqual(['From Muse'])
})
