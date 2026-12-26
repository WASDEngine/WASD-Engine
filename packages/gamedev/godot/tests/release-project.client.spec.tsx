// @vitest-environment jsdom
/** Releasing a project needs confirmation, waits for exit, then shows any remaining DLL owners. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { ReleaseProject, type ReleaseInjected } from '../src/client/ReleaseProject.tsx'
import type { ProjectRelease } from '../src/types.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const project = { workspaceId: brandString<WorkspaceId>('workspace-1'), title: 'Asteroids' }

function view(release: ReleaseInjected['release']) {
  const dismiss = vi.fn()
  render(<ReleaseProject useTarget={select => select(project)} release={release} dismiss={dismiss} t={t} />)
  const confirm = () => fireEvent.click(screen.getByRole('button', { name: en['release.action'] }))
  return { dismiss, confirm }
}

it('names the project and permits cancelling without touching active games', () => {
  const release = vi.fn()
  const { dismiss } = view(release)
  expect(screen.getByRole('dialog').textContent).toContain('Release Asteroids')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(dismiss).toHaveBeenCalledOnce()
  expect(release).not.toHaveBeenCalled()
})

it('waits for project shutdown and shows file, owner and PID as plain text', async () => {
  const exit = Promise.withResolvers<{ ok: true; value: ProjectRelease }>()
  const release = vi.fn(() => exit.promise)
  const { confirm } = view(release)
  confirm()
  expect(release).toHaveBeenCalledExactlyOnceWith(project.workspaceId)
  expect(screen.getByRole('button', { name: en['release.working'] }).hasAttribute('disabled')).toBe(true)
  const library = { process: '<editor>', file: 'bin\\lib.dll', pid: 22 }
  await act(async () => { exit.resolve({ ok: true, value: { stopped: 2, libraries: [library] } }) })
  expect(screen.getByRole('listitem').textContent).toContain('<editor> (PID 22)')
  expect(screen.getByRole('listitem').textContent).toContain(library.file)
  expect(screen.getByRole('dialog').textContent).toContain('Tasks stopped (2)')
  expect(screen.queryByRole('button', { name: en['release.action'] })).toBeNull()
})

it('allows retry after a failed shutdown and distinguishes an unavailable DLL check from an empty one', async () => {
  const release = vi.fn<ReleaseInjected['release']>()
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce({ ok: true, value: { stopped: 0, libraries: null } })
  const { confirm } = view(release)
  confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('Unavailable')
  confirm()
  expect((await screen.findByRole('alert')).textContent).toBe(en['release.unknown'])
})
