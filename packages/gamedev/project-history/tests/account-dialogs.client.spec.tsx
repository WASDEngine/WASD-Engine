// @vitest-environment jsdom
/**
 * The account's dialogs: the backup question, asked once per run of an account that has not answered and has games
 * here, and Continue a game, which opens a game this computer holds, downloads one it lacks, or restores a deleted one,
 * and which the Create game project dialog offers while the account backs up games.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { fileSizeText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackupQuestionDialog, ContinueButton, ContinueDialog } from '../src/client/AccountDialogs.tsx'
import { ContinueGames, type ContinueDependencies } from '../src/client/continue.ts'
import { en } from '../src/client/locales.ts'
import type { Outcome } from '../src/client/model.ts'
import { BackupQuestion } from '../src/client/question.ts'
import type { AccountProjectView, AccountProjectsView, BackupSettingsView, ProjectId, VersionId } from '../src/types.ts'
import { SETTINGS_ON } from './support.client.ts'

const t = makeTranslate(en)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const UNDECIDED: BackupSettingsView = { ...SETTINGS_ON, enabled: false, decided: false, usedBytes: 0 }
const SIGNED_OUT: BackupSettingsView = { ...UNDECIDED, signedIn: false }

describe('backup question', () => {
  const accepted = async (enabled: boolean): Promise<Outcome<BackupSettingsView>> => ({
    ok: true, value: { ...UNDECIDED, enabled, decided: true },
  })

  function question(answers: readonly BackupSettingsView[], write: (enabled: boolean) => Promise<Outcome<BackupSettingsView>> = accepted) {
    let index = 0
    const read = vi.fn(async (): Promise<Outcome<BackupSettingsView>> => {
      const value = answers[Math.min(index++, answers.length - 1)] ?? UNDECIDED
      return { ok: true, value }
    })
    const writes = vi.fn(write)
    const controller = new BackupQuestion(read, writes, 30_000, vi.fn())
    return { controller, read, writes }
  }

  it('asks an account that has not answered and has games here, and records Back up my games', async () => {
    const { controller, writes } = question([UNDECIDED])
    controller.start()
    await vi.waitFor(() => { expect(controller.state.getSnapshot().open).toBe(true) })
    const answer = (enabled: boolean): void => { controller.answer(enabled) }
    const later = (): void => { controller.later() }
    render(<BackupQuestionDialog useQuestion={bindSnapshotSelector(controller.state)} answer={answer} later={later} t={t} />)
    const dialog = screen.getByRole('dialog', { name: en['question.title'] })
    expect(dialog.textContent).toContain(`Your games on this computer: ${fileSizeText(UNDECIDED.localBytes)}. Your account holds up to ${fileSizeText(UNDECIDED.quotaBytes)}.`)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: en['question.accept'] })) })
    expect(writes).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the question open with the reason when the answer cannot be saved, and closes it unanswered on Close', async () => {
    const { controller } = question([UNDECIDED], async () => ({ ok: false, code: 'failed', message: 'Offline.' }))
    controller.start()
    await vi.waitFor(() => { expect(controller.state.getSnapshot().open).toBe(true) })
    const answer = (enabled: boolean): void => { controller.answer(enabled) }
    const later = (): void => { controller.later() }
    render(<BackupQuestionDialog useQuestion={bindSnapshotSelector(controller.state)} answer={answer} later={later} t={t} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['question.decline'] })) })
    expect(screen.getByRole('alert').textContent).toBe('Couldn\'t save your choice. Offline.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['confirm.close'] })) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks nothing of an account that answered or has no games here', async () => {
    for (const settings of [SETTINGS_ON, { ...UNDECIDED, localBytes: 0 }]) {
      const { controller, read } = question([settings])
      controller.start()
      await vi.waitFor(() => { expect(read).toHaveBeenCalledOnce() })
      controller.start()
      await Promise.resolve()
      expect(controller.state.getSnapshot().open).toBe(false)
      expect(read).toHaveBeenCalledOnce()
    }
  })

  it('reads again while no account is signed in, and asks once one is', async () => {
    vi.useFakeTimers()
    const { controller, read } = question([SIGNED_OUT, SIGNED_OUT, UNDECIDED])
    controller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.state.getSnapshot().open).toBe(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(controller.state.getSnapshot().open).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(read).toHaveBeenCalledTimes(3)
    controller.dispose()
  })
})

const LATEST = { id: brandString<VersionId>('v9'), label: 'Boss fight', createdAt: Date.now() - 60 * 60_000, deviceName: 'Laptop' }

function game(name: string, overrides: Partial<AccountProjectView> = {}): AccountProjectView {
  return {
    id: brandString<ProjectId>(`id-${name}`), name, bytes: 3 * 1024 * 1024, latest: LATEST, directory: null, deletedAt: null, purgeAt: null,
    waiting: [], ...overrides,
  }
}

describe('Continue a game', () => {
  function bench(view: AccountProjectsView, overrides: Partial<ContinueDependencies> = {}) {
    const dependencies = {
      accountProjects: vi.fn(async (): Promise<Outcome<AccountProjectsView>> => ({ ok: true, value: view })),
      backupSettings: vi.fn(async (): Promise<Outcome<BackupSettingsView>> => ({ ok: true, value: SETTINGS_ON })),
      gamesFolder: vi.fn(async (): Promise<string | undefined> => '/Users/me/Documents/WASD Engine'),
      download: vi.fn(async (projectId: string): Promise<Outcome<{ directory: string; workspaceId: string }>> => ({ ok: true, value: { directory: `/games/${projectId}`, workspaceId: 'workspace-9' } })),
      restoreBackup: vi.fn(async (): Promise<Outcome<null>> => ({ ok: true, value: null })),
      workspaceOf: vi.fn(async () => 'workspace-1'),
      openWorkspace: vi.fn(async () => {}),
      ...overrides,
    }
    const games = new ContinueGames(dependencies)
    render(
      <ContinueDialog
        useContinue={bindSnapshotSelector(games.state)}
        close={() => { games.close() }}
        reload={() => { games.reload() }}
        openHere={(projectId, directory) => { games.openHere(projectId, directory) }}
        download={(projectId) => { games.download(projectId) }}
        restore={(projectId) => { games.restore(projectId) }}
        t={t}
      />,
    )
    return { games, dependencies }
  }

  async function openDialog(games: ContinueGames): Promise<HTMLElement> {
    act(() => { games.open() })
    return await screen.findByRole('dialog', { name: en['continue.title'] })
  }

  function row(name: string): HTMLElement {
    const item = screen.getByText(name).closest('li')
    if (!(item instanceof HTMLElement)) throw new Error(`no row for ${name}`)
    return item
  }

  it('lists the account\'s games with their latest version, where each is, and the changes other computers have not uploaded', async () => {
    const { games } = bench({
      signedIn: true,
      projects: [
        game('Cube', { directory: '/games/cube' }),
        game('Racer', { waiting: [{ deviceName: 'Desk', bytes: 2048, since: Date.now() - 2 * 60 * 60_000 }] }),
        game('Old', { deletedAt: Date.now(), purgeAt: new Date(2027, 0, 10).getTime(), latest: null }),
      ],
    })
    await openDialog(games)
    await screen.findByText('Cube')
    expect(row('Cube').textContent).toContain(en['continue.here'])
    expect(row('Cube').textContent).toContain('“Boss fight”, 1 hour ago on “Laptop”')
    expect(within(row('Cube')).getByRole('button', { name: en['continue.open'] })).toBeTruthy()
    expect(row('Racer').textContent).toContain(`“Desk” has ${fileSizeText(2048)} of changes from 2 hours ago that haven't uploaded.`)
    expect(within(row('Racer')).getByRole('button', { name: en['continue.download'] })).toBeTruthy()
    expect(within(row('Old')).getByRole('button', { name: en['continue.restore'] })).toBeTruthy()
  })

  it('opens a game this computer holds in its Workspace and closes', async () => {
    const { games, dependencies } = bench({ signedIn: true, projects: [game('Cube', { directory: '/games/cube' })] })
    await openDialog(games)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: en['continue.open'] })) })
    expect(dependencies.workspaceOf).toHaveBeenCalledWith('/games/cube')
    expect(dependencies.openWorkspace).toHaveBeenCalledWith('workspace-1')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('downloads a game into the games folder, opens it, and closes', async () => {
    const { games, dependencies } = bench({ signedIn: true, projects: [game('Racer')] })
    await openDialog(games)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: en['continue.download'] })) })
    expect(dependencies.download).toHaveBeenCalledWith('id-Racer', '/Users/me/Documents/WASD Engine')
    expect(dependencies.openWorkspace).toHaveBeenCalledWith('workspace-9')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says why a download failed on the game\'s row and keeps the dialog open', async () => {
    const download = vi.fn(async (): Promise<Outcome<{ directory: string; workspaceId: string }>> => ({ ok: false, code: 'projectHistory/no-space', message: 'no space' }))
    const { games } = bench({ signedIn: true, projects: [game('Racer')] }, { download })
    await openDialog(games)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: en['continue.download'] })) })
    expect(within(row('Racer')).getByRole('alert').textContent).toBe(en['continue.noSpace'])
    cleanup()
    const noFolder = bench({ signedIn: true, projects: [game('Racer')] }, { gamesFolder: async () => undefined })
    await openDialog(noFolder.games)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: en['continue.download'] })) })
    expect(screen.getByRole('alert').textContent).toBe(en['continue.noFolder'])
    expect(noFolder.dependencies.download).not.toHaveBeenCalled()
  })

  it('restores a deleted game and reads the list again', async () => {
    const { games, dependencies } = bench({ signedIn: true, projects: [game('Old', { deletedAt: 1, purgeAt: Date.now() + 86_400_000 })] })
    await openDialog(games)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: en['continue.restore'] })) })
    expect(dependencies.restoreBackup).toHaveBeenCalledWith('id-Old')
    await vi.waitFor(() => { expect(dependencies.accountProjects).toHaveBeenCalledTimes(2) })
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('says when no account is signed in or the account backs up no games, and offers to read the list again after a failure', async () => {
    const signedOut = bench({ signedIn: false, projects: [] })
    await openDialog(signedOut.games)
    expect(await screen.findByText(en['continue.signedOut'])).toBeTruthy()
    cleanup()
    const empty = bench({ signedIn: true, projects: [] })
    await openDialog(empty.games)
    expect(await screen.findByText(en['continue.empty'])).toBeTruthy()
    cleanup()
    const failing = bench({ signedIn: true, projects: [] }, { accountProjects: vi.fn(async (): Promise<Outcome<AccountProjectsView>> => ({ ok: false, code: 'failed', message: 'Offline.' })) })
    await openDialog(failing.games)
    expect((await screen.findByRole('alert')).textContent).toContain('Couldn\'t load your games. Offline.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['project.retry'] })) })
    expect(failing.dependencies.accountProjects).toHaveBeenCalledTimes(2)
  })

  it('is offered in the Create game project dialog while the account backs up games, and leaves that dialog for its own', async () => {
    const backupSettings = vi.fn(async (): Promise<Outcome<BackupSettingsView>> => ({ ok: true, value: SETTINGS_ON }))
    const { games } = bench({ signedIn: true, projects: [] }, { backupSettings })
    const close = vi.fn()
    const openContinue = vi.fn(() => { games.open() })
    const useOffer = bindSnapshotSelector(games.offer)
    const readOffer = (): void => { games.readOffer() }
    const { rerender } = render(
      <ContinueButton close={close} busy={false} useOffer={useOffer} readOffer={readOffer} openContinue={openContinue} t={t} />,
    )
    await vi.waitFor(() => { expect(screen.getByRole('button', { name: en['continue.button'] })).toBeTruthy() })
    expect(backupSettings).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en['continue.button'] }))
    expect(close).toHaveBeenCalledOnce()
    expect(openContinue).toHaveBeenCalledOnce()
    // An account that backs up nothing is not offered it.
    backupSettings.mockResolvedValueOnce({ ok: true, value: { ...SETTINGS_ON, usedBytes: 0 } })
    act(() => { games.readOffer() })
    await vi.waitFor(() => { expect(screen.queryByRole('button', { name: en['continue.button'] })).toBeNull() })
    rerender(<></>)
  })
})
