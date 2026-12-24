// @vitest-environment jsdom
/**
 * The line in the Chat under steps that wait for a tool of the set-up: which running call it finds, that it shows only once
 * the call took a moment, and how far the tool is.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ChatNode, ChatSnapshot, ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_CHAT_SNAPSHOT } from '../../../client/ui-chat/src/client/contract/snapshot.ts'
import { en } from '../src/client/locales.ts'
import type { SetupSnapshot } from '../src/client/progress.ts'
import { SetupWait, WAIT_SHOWN_AFTER_MS } from '../src/client/SetupWait.tsx'
import type { ToolSetupItem } from '../src/types.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })

const MB = 1e6
const BLENDER: ToolSetupItem = { id: 'blender', state: 'downloading', receivedBytes: 63 * MB, totalBytes: 100 * MB, calls: [{ prefix: 'mcp__wasd_blender__' }] }
const MAKEHUMAN: ToolSetupItem = { id: 'makehuman', state: 'waiting', receivedBytes: 0, calls: [{ prefix: 'install_addon', naming: ['mpfb', 'makehuman-assets'] }] }

type Started = Extract<ToolCallBlock, { phase: 'start' }>
let calls = 0
const started = (name: string, argsRaw = '{}', subCalls: readonly ToolCallBlock[] = []): Started =>
  ({ phase: 'start', callId: `call-${String(++calls)}`, name, argsRaw, subCalls, turn: 1, step: 1, time: 0 }) as Partial<Started> as Started
const settled = (name: string, subCalls: readonly ToolCallBlock[] = []): ToolCallBlock =>
  ({ kind: 'tool-result', callId: `call-${String(++calls)}`, name, subCalls }) as Partial<ToolCallBlock> as ToolCallBlock

/** A Chat whose first Turn has these calls after a message. */
function chatWith(...roots: ToolCallBlock[]): ChatSnapshot {
  const nodes = new Map<string, ChatNode>([
    ['message', { kind: 'user' } as ChatNode],
    ...roots.map((root): [string, ChatNode] => [root.callId, { kind: 'tool-call', data: { root } } as ChatNode]),
  ])
  return {
    ...EMPTY_CHAT_SNAPSHOT,
    nodes: { ...EMPTY_CHAT_SNAPSHOT.nodes, get: key => nodes.get(key) },
    locations: { getTurn: turn => turn === 1 ? [...nodes.keys(), 'gone'] : [], getStep: () => [] },
  }
}

const setupWith = (...items: ToolSetupItem[]): SetupSnapshot => ({ phase: 'running', items, percent: 63, secondsLeft: undefined })

function mount(chat: ChatSnapshot, setup: SetupSnapshot, turn = 1) {
  const chats = createSnapshotStore(chat)
  const setups = createSnapshotStore(setup)
  const { container } = render(
    <SetupWait turn={turn} useChat={bindSnapshotSelector(chats)} useSetup={bindSnapshotSelector(setups)} retry={vi.fn()}
      t={makeTranslate(en)} />,
  )
  return {
    container,
    pass: (ms: number) => { act(() => { vi.advanceTimersByTime(ms) }) },
    chat: (next: ChatSnapshot) => { act(() => { chats.set(next) }) },
    setup: (next: SetupSnapshot) => { act(() => { setups.set(next) }) },
  }
}

describe('the line', () => {
  it('shows what a call waits for once it took a moment, until the tool is ready', () => {
    const view = mount(chatWith(started('mcp__wasd_blender__build_models')), setupWith(BLENDER))
    view.pass(WAIT_SHOWN_AFTER_MS - 1)
    expect(view.container.textContent).toBe('')
    view.pass(1)
    expect(view.container.textContent).toBe('Waiting for Blender to download63%')
    expect(view.container.querySelector<HTMLElement>('[aria-hidden="true"] > span')!.style.width).toBe('63%')
    view.setup(setupWith({ ...BLENDER, receivedBytes: 64 * MB }))
    expect(view.container.textContent).toBe('Waiting for Blender to download64%')
    view.setup(setupWith({ ...BLENDER, state: 'installing', receivedBytes: 100 * MB }))
    expect(view.container.textContent).toBe('Waiting for Blender to install')
    expect(view.container.querySelector('[aria-hidden="true"]')).toBeNull()
    view.setup(setupWith({ ...BLENDER, state: 'ready', receivedBytes: 100 * MB }))
    expect(view.container.childElementCount).toBe(0)
  })

  it('shows a moving bar without a percentage before the size is known', () => {
    const { totalBytes: _size, ...unknown } = BLENDER
    const view = mount(chatWith(started('mcp__wasd_blender__render')), setupWith(unknown))
    view.pass(WAIT_SHOWN_AFTER_MS)
    expect(view.container.textContent).toBe('Waiting for Blender to download')
    expect(view.container.querySelector('[data-moving]')).not.toBeNull()
  })

  it('shows nothing for a call that ended before, and begins anew with the next one', () => {
    const view = mount(chatWith(started('mcp__wasd_blender__get_status')), setupWith(BLENDER))
    view.pass(WAIT_SHOWN_AFTER_MS - 1)
    view.chat(chatWith(settled('mcp__wasd_blender__get_status'), started('mcp__wasd_blender__build_models')))
    view.pass(WAIT_SHOWN_AFTER_MS - 1)
    expect(view.container.textContent).toBe('')
    view.pass(1)
    expect(view.container.textContent).toBe('Waiting for Blender to download63%')
  })
})

describe('the call that waits', () => {
  const shows = (chat: ChatSnapshot, setup: SetupSnapshot, turn?: number): string => {
    const view = mount(chat, setup, turn)
    view.pass(WAIT_SHOWN_AFTER_MS)
    const text = view.container.textContent
    cleanup()
    return text
  }

  it('may be one that a program made', () => {
    const program = started('run_code', '{}', [settled('read'), started('read'), started('mcp__wasd_blender__build_models')])
    expect(shows(chatWith(program), setupWith(BLENDER))).toBe('Waiting for Blender to download63%')
  })

  it('names the tool in its arguments, where the tool\'s calls share their name with others', () => {
    expect(shows(chatWith(started('install_addon', '{"addon":"mpfb"}')), setupWith(BLENDER, MAKEHUMAN))).toBe('Waiting for MakeHuman to download')
    expect(shows(chatWith(started('install_addon', '{"addon":"terrain3d"}')), setupWith(BLENDER, MAKEHUMAN))).toBe('')
  })

  it('gets to the engine last, when it needs several tools', () => {
    const person = chatWith(started('game_create_human', '{"name":"Ari"}'))
    const calls = [{ prefix: 'game_create_human' }]
    const unreal: ToolSetupItem = { id: 'unreal', state: 'downloading', receivedBytes: 3 * MB, totalBytes: 100 * MB, calls: [{ prefix: 'unreal_' }, ...calls] }
    const makehuman: ToolSetupItem = { ...MAKEHUMAN, calls: [...MAKEHUMAN.calls, ...calls] }
    const blender: ToolSetupItem = { ...BLENDER, calls: [...BLENDER.calls, ...calls] }
    expect(shows(person, setupWith(blender, unreal, makehuman))).toBe('Waiting for Blender to download63%')
    expect(shows(person, setupWith({ ...blender, state: 'ready' }, unreal, makehuman))).toBe('Waiting for MakeHuman to download')
    expect(shows(person, setupWith({ ...blender, state: 'ready' }, unreal, { ...makehuman, state: 'ready' }))).toBe('Waiting for Unreal Engine to download3%')
    // Nobody can tell which of two engines the project needs.
    expect(shows(person, setupWith({ ...unreal, calls: [{ prefix: 'unreal_' }] }, { ...makehuman, state: 'ready' }))).toBe('')
  })

  it.each<[string, ChatSnapshot, SetupSnapshot, number]>([
    ['calls of other tools', chatWith(started('bash')), setupWith(BLENDER), 1],
    ['a call whose arguments are still written', chatWith({ ...started('mcp__wasd_blender__render'), phase: 'preparing' }), setupWith(BLENDER), 1],
    ['a call that ended', chatWith(settled('mcp__wasd_blender__render')), setupWith(BLENDER), 1],
    ['a call of another turn', chatWith(started('mcp__wasd_blender__render')), setupWith(BLENDER), 2],
    ['a tool that is ready', chatWith(started('mcp__wasd_blender__render')), setupWith({ ...BLENDER, state: 'ready' }, MAKEHUMAN), 1],
    ['a tool that failed', chatWith(started('mcp__wasd_blender__render')), setupWith({ ...BLENDER, state: 'failed', message: 'offline' }), 1],
    ['no tool at all', chatWith(started('mcp__wasd_blender__render')), setupWith(), 1],
  ])('is none among %s', (_case, chat, setup, turn) => {
    expect(shows(chat, setup, turn)).toBe('')
  })
})
