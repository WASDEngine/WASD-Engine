// @vitest-environment jsdom
/**
 * WASD Engine's lines under the steps that run (fork-owned; `wasdengine/FORK.md` lists the fork changes): the flow's
 * registration declares the list `conversation.chat.process.status`, and the running Turn's last process group draws it
 * outside its body, so a line stays on screen while the group hides its rows. A closed group draws none.
 */
import { cleanup, render } from '@testing-library/react'
import { useRef, type ComponentProps } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { GroupKey, GroupSnapshot, NodeKey } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { TranscriptViewMode } from '../src/chat-settings.ts'
import { ChatGroupSeat } from '../src/client/chat/ChatGroupSeat.tsx'
import type { ProcessGroupData } from '../src/client/contract/process-groups.ts'
import type { ProcessStatusOwnerProps } from '../src/client/contract/slots.ts'
import { en } from '../src/client/locale.ts'
import { presentationPolicyFor } from '../src/client/presentation-policy.ts'

afterEach(() => { cleanup() })

type SeatProps = ComponentProps<typeof ChatGroupSeat>

const GROUP = brandString<GroupKey>('group')
const RUNNING: ProcessGroupData = { turn: 3, closed: false, summary: { counts: [{ kind: 'tools', count: 1 }], running: 'tools', runningDetail: 'build' } }
const CLOSED: ProcessGroupData = { turn: 3, closed: true, summary: { counts: [{ kind: 'tools', count: 1 }], running: undefined, runningDetail: '' } }

/** Draw one group whose member rows are not loaded, and return the line under it. */
function mount(mode: TranscriptViewMode, group: GroupSnapshot<ProcessGroupData> | undefined) {
  const policy = presentationPolicyFor(mode)
  const props: Partial<SeatProps> = {
    groupKey: GROUP,
    useChatGroup: ((_key: string, select: (value: typeof group) => unknown) => select(group)) as SeatProps['useChatGroup'],
    useChatNode: () => undefined,
    useChatNodeBottom: () => false,
    useChatNodeProcess: () => undefined,
    usePresentation: select => select(policy),
    useStore: (() => false) as SeatProps['useStore'],
    useGroupAction: () => useRef(null),
    useGroupHeaderAction: () => {},
    deferCollapse: false,
    renderSlot: ((name: string, owner: ProcessStatusOwnerProps) =>
      <p data-slot={name}>{`Turn ${String(owner.turn)} waits`}</p>) as SeatProps['renderSlot'],
    t: makeTranslate(en),
  }
  const { container } = render(<ChatGroupSeat {...props as SeatProps} />)
  return container.querySelector<HTMLElement>('[data-slot="conversation.chat.process.status"]')
}

const groupOf = (data: ProcessGroupData): GroupSnapshot<ProcessGroupData> =>
  ({ key: GROUP, members: [{ kind: 'node', key: brandString<NodeKey>('call') }], data })

describe('the lines under the running steps', () => {
  it.each<TranscriptViewMode>(['compact', 'standard', 'detailed', 'verbose'])('stay outside the body that %s may hide', (mode) => {
    const line = mount(mode, groupOf(RUNNING))!
    expect(line.textContent).toBe('Turn 3 waits')
    expect(line.closest('[data-step-process-body]')).toBeNull()
    const group = line.closest('[data-chat-group-key]')!
    expect(group.lastElementChild).toBe(line)
  })

  it('are drawn for running steps only', () => {
    expect(mount('standard', groupOf(CLOSED))).toBeNull()
    expect(mount('standard', undefined)).toBeNull()
  })
})
