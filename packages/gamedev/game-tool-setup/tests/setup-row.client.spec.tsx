// @vitest-environment jsdom
/**
 * The set-up at the sidebar's foot: the row with its percentage, its icon in a ring in the rail, the list that it opens
 * with each tool's state, how that list closes, and trying failed tools again from both.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import type { SetupSnapshot } from '../src/client/progress.ts'
import { SetupRow } from '../src/client/SetupRow.tsx'
import type { ToolSetupId, ToolSetupItem, ToolSetupState } from '../src/types.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

const MB = 1e6
const item = (id: ToolSetupId, state: ToolSetupState, extra: Partial<ToolSetupItem> = {}): ToolSetupItem =>
  ({ id, state, receivedBytes: 0, calls: [{ prefix: `${id}_` }], ...extra })
const IDLE: SetupSnapshot = { phase: 'idle', items: [], percent: undefined, secondsLeft: undefined }
const RUNNING: SetupSnapshot = {
  phase: 'running', percent: 63, secondsLeft: 61,
  items: [
    item('blender', 'ready', { receivedBytes: 282 * MB, totalBytes: 282 * MB }),
    item('godot', 'installing', { receivedBytes: 60 * MB, totalBytes: 60 * MB }),
    item('makehuman', 'downloading', { receivedBytes: 64 * MB, totalBytes: 309 * MB }),
    item('animations', 'waiting', { totalBytes: 24 * MB }),
  ],
}
const FAILED: SetupSnapshot = {
  ...IDLE, phase: 'failed', items: [item('blender', 'ready'), item('makehuman', 'failed', { message: 'Cannot reach the archive.' })],
}

function mount(setup: SetupSnapshot, wide = true) {
  const store = createSnapshotStore(setup)
  const retry = vi.fn()
  const useSetup = bindSnapshotSelector(store)
  const row = (isWide: boolean) => (
    <>
      <SetupRow wide={isWide} useSetup={useSetup} retry={retry} t={makeTranslate(en)} />
      <button type="button">Elsewhere</button>
    </>
  )
  const { container, rerender } = render(row(wide))
  return {
    retry,
    row: () => container.querySelector<HTMLElement>('[data-collapsed]'),
    show: (next: SetupSnapshot) => { act(() => { store.set(next) }) },
    narrow: () => { rerender(row(false)) },
  }
}

const opener = () => screen.getByRole('button', { name: /Setting up your tools|Your tools are ready|could not be installed/ })
const list = () => screen.queryByRole('dialog')
const open = (): HTMLElement => {
  fireEvent.click(opener())
  return screen.getByRole('dialog')
}

describe('the row', () => {
  it('shows nothing while the set-up has nothing to tell', () => {
    const { row, show } = mount(IDLE)
    expect(row()).toBeNull()
    show(RUNNING)
    expect(row()).not.toBeNull()
  })

  it('shows the percentage over a bar, and names it in the control that opens the list', () => {
    const { row, show } = mount(RUNNING)
    expect(row()!.textContent).toBe('Setting up your tools63%')
    expect(opener().getAttribute('aria-label')).toBe('Setting up your tools: 63%')
    expect([opener().getAttribute('aria-haspopup'), opener().getAttribute('aria-expanded')]).toEqual(['dialog', 'false'])
    // The control's name has the percentage, so the bar is drawn only.
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(row()!.querySelector<HTMLElement>('[aria-hidden="true"] > span')!.style.width).toBe('63%')
    expect(row()!.querySelector('[data-icon]')!.getAttribute('data-icon')).toContain('download')
    show({ ...RUNNING, percent: undefined })
    expect(row()!.textContent).toBe('Setting up your tools')
    expect(opener().getAttribute('aria-label')).toBe('Setting up your tools')
    expect(row()!.querySelector('[data-moving]')).not.toBeNull()
  })

  it('tells that the tools are ready without a bar', () => {
    const { row } = mount({ ...IDLE, phase: 'ready', items: [item('blender', 'ready')] })
    expect(row()!.textContent).toBe('Your tools are ready')
    expect(row()!.querySelector('[aria-hidden="true"] > span')).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })

  it('names the tool that could not be installed, and tries again with the focus on what stays', () => {
    const { row, retry } = mount(FAILED)
    expect(row()!.textContent).toBe('MakeHuman could not be installedTry again')
    expect(row()!.querySelector('[data-failed]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(opener())
    expect(list()).toBeNull()
  })
})

describe('the rail', () => {
  it('shows the icon in a ring that fills, with the words as its tooltip', () => {
    vi.useFakeTimers()
    const { row, show } = mount(RUNNING, false)
    expect(row()!.getAttribute('data-collapsed')).toBe('true')
    expect(opener().textContent).toBe('')
    const arc = () => row()!.querySelector('circle[stroke-dasharray]')?.getAttribute('stroke-dasharray')
    expect(arc()).toBe('63 100')
    fireEvent.pointerEnter(opener())
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByRole('tooltip').textContent).toBe('Setting up your tools: 63%')
    show({ ...RUNNING, percent: 0 })
    expect(arc()).toBeUndefined()
    show({ ...RUNNING, percent: undefined })
    expect(arc()).toBe('25 100')
    expect(row()!.querySelector('svg[data-moving]')).not.toBeNull()
  })

  it('shows a failure as its icon, without room for Try again, and opens the list', () => {
    const { row } = mount(FAILED, false)
    expect(row()!.querySelector('[data-failed]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(within(open()).getByRole('button', { name: 'Try again' })).not.toBeNull()
  })
})

describe('the list', () => {
  it('shows each tool, what it is for, and how far it is, over the time left', () => {
    const { show } = mount(RUNNING)
    const dialog = open()
    expect(document.activeElement).toBe(dialog)
    expect(dialog.getAttribute('aria-label')).toBe('Setting up your tools')
    expect(opener().getAttribute('aria-expanded')).toBe('true')
    expect(opener().getAttribute('aria-controls')).toBe(dialog.id)
    const rows = () => within(dialog).getAllByRole('listitem').map(row => row.textContent)
    expect(rows()).toEqual([
      'Blender3D modelsReady',
      'GodotRuns your gamesInstalling',
      'MakeHumanPeople and characters64 of 309 MB',
      'AnimationsWalks, runs, and moreNext, 24 MB',
    ])
    expect(dialog.textContent).toContain('Setting up your tools63%')
    expect(dialog.textContent).toContain('You can play and build while this finishes.')
    expect(dialog.textContent).toContain('About 1 minute left')
    const mark = (tool: ToolSetupId) => dialog.querySelector(`[data-tool="${tool}"]`)!
    expect(mark('blender').querySelector('[data-icon]')!.getAttribute('data-icon')).toContain('check')
    expect(mark('godot').querySelector('svg')!.hasAttribute('data-moving')).toBe(true)
    expect(mark('makehuman').querySelector('[stroke-dasharray]')!.getAttribute('stroke-dasharray')).toBe('20 100')
    expect(mark('animations').querySelector('svg')).toBeNull()
    show({ ...RUNNING, percent: undefined, secondsLeft: undefined })
    expect(dialog.textContent).toContain('Working out the time left…')
    expect(dialog.textContent).not.toContain('%')
  })

  it('says why a tool could not be installed, and tries again with the focus on the list', () => {
    const { retry, show } = mount(FAILED)
    const dialog = open()
    const failed = dialog.querySelector('[data-tool="makehuman"]')!
    expect(failed.textContent).toBe('MakeHumanCannot reach the archive.Try again')
    // Long reasons are cut; the hover text holds all of them.
    expect(within(failed as HTMLElement).getByText('Cannot reach the archive.').title).toBe('Cannot reach the archive.')
    expect(dialog.textContent).not.toContain('You can play and build while this finishes.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(dialog)
    show(RUNNING)
    expect(list()).toBe(dialog)
  })

  it('says in the user\'s language that only an update brings the right file, with the Host\'s words as the hover text', () => {
    const message = 'The archive has 5 bytes instead of 10.'
    mount({ ...FAILED, items: [item('makehuman', 'failed', { message, wrongFile: true })] })
    const failed = open().querySelector<HTMLElement>('[data-tool="makehuman"]')!
    expect(failed.textContent).toBe(`MakeHuman${en['failed.wrongFile']}Try again`)
    expect(within(failed).getByText(en['failed.wrongFile']).title).toBe(message)
  })

  it('stays open once the tools are ready, until the user closes it', () => {
    const { row, show } = mount(RUNNING)
    const dialog = open()
    show({ ...IDLE, phase: 'ready', items: [item('blender', 'ready')] })
    show({ ...IDLE, items: [item('blender', 'ready')] })
    expect(dialog.getAttribute('aria-label')).toBe('Your tools are ready')
    expect(row()!.textContent).toBe('Your tools are ready')
    fireEvent.click(opener())
    expect(list()).toBeNull()
    expect(row()).toBeNull()
  })

  it('closes on Escape from inside it, back on the row, and leaves other keys to the window', () => {
    const { row } = mount(RUNNING)
    const dialog = open()
    const outer = vi.fn()
    document.addEventListener('keydown', outer)
    fireEvent.keyDown(dialog, { key: 'a' })
    expect(list()).toBe(dialog)
    expect(outer).toHaveBeenCalledOnce()
    expect(fireEvent.keyDown(dialog, { key: 'Escape' })).toBe(false)
    document.removeEventListener('keydown', outer)
    expect(list()).toBeNull()
    expect(document.activeElement).toBe(opener())
    // A closed list leaves Escape to the window as well.
    expect(fireEvent.keyDown(row()!, { key: 'Escape' })).toBe(true)
  })

  it('closes when the user points or tabs elsewhere, and not within it', () => {
    mount(FAILED)
    const dialog = open()
    const retry = within(dialog).getByRole('button', { name: 'Try again' })
    fireEvent.pointerDown(retry)
    act(() => { retry.focus() })
    act(() => { opener().focus() })
    expect(list()).toBe(dialog)
    // A window that loses the focus keeps the list.
    fireEvent.blur(opener(), { relatedTarget: null })
    expect(list()).toBe(dialog)
    fireEvent.pointerDown(document.body)
    expect(list()).toBeNull()
    open()
    act(() => { screen.getByRole('button', { name: 'Elsewhere' }).focus() })
    expect(list()).toBeNull()
  })

  it('stays with the row when the sidebar becomes narrow', () => {
    const { narrow, row } = mount(RUNNING)
    const dialog = open()
    const anchor = (element: HTMLElement): string => element.style.getPropertyValue('--dsh-tool-setup-anchor')
    expect(anchor(dialog)).toMatch(/^--dsh-tool-setup-[\w-]+$/)
    narrow()
    expect(list()).toBe(dialog)
    expect(anchor(row()!)).toBe(anchor(dialog))
  })
})
