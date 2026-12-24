/**
 * Why an agent's work takes so long while a tool that it needs still arrives, as with the first 3D request right after
 * the first start: under the steps that run in the Chat, what they wait for and how far that is.
 */
import { useEffect, useState } from 'react'
import type { ChatNode, ChatSnapshot, StartedToolCall, ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolSetupItem } from '../types.ts'
import type { NS } from './locales.ts'
import { isPending, itemPercent } from './progress.ts'
import { SetupBar, type SetupFace } from './SetupParts.tsx'
import { waitText, type Translate } from './texts.ts'
import css from './SetupWait.module.css'

/** How long a call runs before the line shows: one that needs no part of the tool ends sooner. */
export const WAIT_SHOWN_AFTER_MS = 1000

/** Props of {@link SetupWait}: the Turn whose steps run, the followed set-up, and copy. */
export type SetupWaitProps = Pick<PropsRuntime<'conversation.chat.process.status'>, 'turn' | 'useChat'> & PropsLocale<typeof NS> & SetupFace

/**
 * The tool that a call waits for: one on its way whose calls have the call's name and, for some tools, name it. Of several,
 * the game engine comes last, since it takes in what the others make.
 */
function awaitedTool(items: readonly ToolSetupItem[], { name, argsRaw }: StartedToolCall): ToolSetupItem | undefined {
  const awaited = items.filter(item => isPending(item) && item.calls.some(({ prefix, naming }) =>
    name.startsWith(prefix) && (naming === undefined || naming.some(id => argsRaw.includes(id)))))
  return awaited.find(({ id }) => id !== 'godot' && id !== 'unreal') ?? awaited[0]
}

/** The first call that waits for a tool among one that runs and the calls that it made. */
function waitingCall(items: readonly ToolSetupItem[], call: ToolCallBlock): StartedToolCall | undefined {
  if (!('phase' in call) || call.phase === 'preparing') return undefined
  if (awaitedTool(items, call) !== undefined) return call
  for (const child of call.subCalls) {
    const waiting = waitingCall(items, child)
    if (waiting !== undefined) return waiting
  }
  return undefined
}

/** The first call of a Turn that waits for a tool. */
function waitingInTurn(items: readonly ToolSetupItem[], chat: ChatSnapshot, turn: number): StartedToolCall | undefined {
  if (!items.some(isPending)) return undefined
  for (const key of chat.locations.getTurn(turn)) {
    const node = chat.nodes.get(key) as ChatNode | undefined
    const waiting = node?.kind === 'tool-call' ? waitingCall(items, node.data.root) : undefined
    if (waiting !== undefined) return waiting
  }
  return undefined
}

function WaitLine({ item, t }: { readonly item: ToolSetupItem; readonly t: Translate }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => { setShown(true) }, WAIT_SHOWN_AFTER_MS)
    return () => { clearTimeout(timer) }
  }, [])
  if (!shown) return null
  const percent = itemPercent(item)
  const downloads = item.state !== 'installing'
  return (
    <div className={css.wait}>
      <span>{waitText(item, t)}</span>
      {downloads && <span className={css.bar}><SetupBar percent={percent} /></span>}
      {downloads && percent !== undefined && <span className={css.percent}>{t('setup.percent', { percent })}</span>}
    </div>
  )
}

/**
 * Draw the line of the running steps that wait for a tool of the set-up.
 * @param props - the Turn, the set-up, and copy.
 * @returns the line, or null while no call waits for a tool.
 */
export function SetupWait({ turn, useChat, useSetup, t }: SetupWaitProps) {
  const items = useSetup(setup => setup.items)
  const call = useChat(chat => waitingInTurn(items, chat, turn))
  const item = call === undefined ? undefined : awaitedTool(items, call)
  return call === undefined || item === undefined ? null : <WaitLine key={call.callId} item={item} t={t} />
}
