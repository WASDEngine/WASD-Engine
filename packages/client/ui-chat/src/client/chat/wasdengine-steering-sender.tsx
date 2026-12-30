/**
 * WASD Engine's rows of the messages to an agent that works (fork-owned; `wasdengine/FORK.md` lists the fork changes):
 * Chat's bubbles for one that waits and for one that the agent has read, each with a message-source seat of its own,
 * `conversation.chat.pending-steering.before` and `conversation.chat.steering.before`. Another agent that the user
 * connected may write to WASD Engine's agent while it works, and without a line that names the sender its message reads
 * as the user's.
 */
import { memo, useCallback, type ReactNode } from 'react'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChatFlowSlotProps, ChatNodeViewProps } from '../contract/slots.ts'
import { PendingSteeringBubble, UserMessageNodeView } from './MessageItem.tsx'

/** The renderer of the seat that Chat's bubbles ask for. */
type RenderSeat = PropsRenderSlots<'conversation.chat.user.before'>['renderSlotChain']

/** A message that waits until the working agent reads it, as the Session's inbox holds it. */
type WaitingMessage = Extract<ChatFlowSlotProps['pendingInputs'][number], { readonly source: unknown }>

/** Steering rows declare no action list. */
const NO_ACTIONS: PropsRenderSlots<'conversation.chat.user-actions'>['renderSlot'] = () => null

/** Admitted-steering keyed Chat renderer: the user row's bubble under the line that names who sent the message. */
export const SteeringMessageNodeView = memo(function SteeringMessageNodeView({
  renderSlotChain, ...row
}: ChatNodeViewProps<'steering'> & Pick<PropsRenderSlots<'conversation.chat.steering.before'>, 'renderSlotChain'>) {
  const { source } = row.node.data
  const seat = useCallback<RenderSeat>(
    (_name, _owner, options) => renderSlotChain('conversation.chat.steering.before', { source, kind: 'steering' }, options),
    [renderSlotChain, source],
  )
  return <UserMessageNodeView {...row} renderSlotChain={seat} renderSlot={NO_ACTIONS} />
})

/**
 * Render a message that waits for the working agent: the waiting bubble under the same line.
 * @param props - the message, the seat's renderer, authorized image loader, and Factory/locale seats.
 * @returns the row.
 */
export function PendingSteeringRow({ message, renderSlotChain, ...bubble }: {
  readonly message: WaitingMessage
} & Pick<ChatFlowSlotProps, 'renderSlotChain' | 'renderFactorySlot' | 'loadImage' | 't'>): ReactNode {
  const { source } = message
  const seat = useCallback<RenderSeat>(
    (_name, _owner, options) => renderSlotChain('conversation.chat.pending-steering.before', { source, kind: 'steering' }, options),
    [renderSlotChain, source],
  )
  return <PendingSteeringBubble {...bubble} content={message.content} renderSlotChain={seat} />
}
