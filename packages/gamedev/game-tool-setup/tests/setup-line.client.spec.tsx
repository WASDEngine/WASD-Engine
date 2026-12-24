// @vitest-environment jsdom
/**
 * The set-up's line in the Desktop introduction: the percentage over a bar while tools install, that they are ready, for a
 * moment or for as long as its place wants, which one could not be installed with a way to try again, and nothing
 * otherwise.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import type { SetupSnapshot } from '../src/client/progress.ts'
import { SetupLine } from '../src/client/SetupLine.tsx'
import type { ToolSetupItem } from '../src/types.ts'

afterEach(() => { cleanup() })

const IDLE: SetupSnapshot = { phase: 'idle', items: [], percent: undefined, secondsLeft: undefined }
const MAKEHUMAN: ToolSetupItem = { id: 'makehuman', state: 'failed', message: 'Cannot reach the archive.', receivedBytes: 0, calls: [{ prefix: 'm_' }] }

function mount(setup: Partial<SetupSnapshot>, lasting = false) {
  const store = createSnapshotStore<SetupSnapshot>({ ...IDLE, ...setup })
  const retry = vi.fn()
  const { container } = render(
    <SetupLine className="place" lasting={lasting} useSetup={bindSnapshotSelector(store)} retry={retry} t={makeTranslate(en)} />,
  )
  return { container, retry, show: (next: Partial<SetupSnapshot>) => { act(() => { store.set({ ...IDLE, ...next }) }) } }
}

describe('the line', () => {
  it('shows the percentage over a bar, which a screen reader reads as progress', () => {
    const { container, show } = mount({ phase: 'running', percent: 42 })
    expect(container.firstElementChild!.classList.contains('place')).toBe(true)
    expect(container.textContent).toBe('Setting up your tools42%')
    const bar = screen.getByRole('progressbar', { name: 'Setting up your tools' })
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemin'), bar.getAttribute('aria-valuemax')]).toEqual(['42', '0', '100'])
    expect(bar.querySelector<HTMLElement>('span')!.style.width).toBe('42%')
    expect(bar.hasAttribute('data-moving')).toBe(false)
    show({ phase: 'running', percent: 43 })
    expect(screen.getByRole('progressbar')).toBe(bar)
    expect(bar.querySelector<HTMLElement>('span')!.style.width).toBe('43%')
  })

  it('shows a moving bar and no percentage before a size is known', () => {
    const { container } = mount({ phase: 'running' })
    expect(container.textContent).toBe('Setting up your tools')
    const bar = screen.getByRole('progressbar')
    expect(bar.hasAttribute('aria-valuenow')).toBe(false)
    expect(bar.hasAttribute('data-moving')).toBe(true)
    expect(bar.querySelector<HTMLElement>('span')!.style.width).toBe('')
  })

  it('tells that the tools are ready, then goes away', () => {
    const { container, show } = mount({ phase: 'ready' })
    expect(screen.getByRole('status').textContent).toBe('Your tools are ready')
    expect(container.firstElementChild!.classList.contains('place')).toBe(true)
    expect(container.firstElementChild!.hasAttribute('data-failed')).toBe(false)
    expect(screen.queryByRole('button')).toBeNull()
    show({ phase: 'idle' })
    expect(container.childElementCount).toBe(0)
  })

  it('goes on telling that the tools are ready in a place that wants it to last', () => {
    const { container, show } = mount({ phase: 'running', percent: 97 }, true)
    show({ phase: 'ready' })
    const line = container.firstElementChild
    show({ phase: 'idle' })
    expect(container.firstElementChild).toBe(line)
    expect(container.textContent).toBe('Your tools are ready')
  })

  it('tells nothing there either when every tool was there before, or when the tools went away', () => {
    const { container, show } = mount({ phase: 'idle' }, true)
    expect(container.childElementCount).toBe(0)
    show({ phase: 'running', percent: 5 })
    show({ phase: 'idle' })
    expect(container.childElementCount).toBe(0)
  })

  it('names the tool that could not be installed, and tries again', () => {
    const { container, retry } = mount({ phase: 'failed', items: [MAKEHUMAN] })
    expect(screen.getByRole('alert').textContent).toBe('MakeHuman could not be installed')
    expect(container.firstElementChild!.hasAttribute('data-failed')).toBe(true)
    expect(container.firstElementChild!.classList.contains('place')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledOnce()
  })
})
