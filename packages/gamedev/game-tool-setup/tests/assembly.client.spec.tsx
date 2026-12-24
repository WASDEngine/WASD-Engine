// @vitest-environment jsdom
/**
 * The shipped Web client composition: the set-up adds its line to the Desktop introduction, its row to the sidebar's foot,
 * and its line to the Chat, and unloading the plugin removes all three. In the Desktop app's window, the introduction
 * shows how far the tools are over its pages, and the sidebar has the row, which tries again what failed.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { SetupLine } from '../src/client/SetupLine.tsx'
import { SetupRow } from '../src/client/SetupRow.tsx'
import { SetupWait } from '../src/client/SetupWait.tsx'
import type { ToolSetupItem, ToolSetupView } from '../src/types.ts'

const SELF = '@deepseek-ai/dsh-game-tool-setup'
const it = createClientTest({ roster: webApp })

const BLENDER: ToolSetupItem = { id: 'blender', state: 'downloading', receivedBytes: 40, totalBytes: 100, calls: [{ prefix: 'mcp__wasd_blender__' }] }
const view = (...items: ToolSetupItem[]): ToolSetupView => ({ items })

beforeEach(() => {
  // The account plugin declares the introduction, and with it the line's slot, in the Desktop app only.
  vi.stubGlobal('dshDesktop', {})
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('adds its line, its row, and the Chat\'s line, and removes them on unload', async ({ mock, start }) => {
  const c = await start()
  const own = () => (['settings.account.onboarding.status', 'sidebar.footer.action', 'conversation.chat.process.status'] as const)
    .flatMap(slot => c.ctx.slots.entries(slot)).map(entry => entry.component)
    .filter(component => ([SetupLine, SetupRow, SetupWait] as unknown[]).includes(component))
  await vi.waitFor(() => { expect(own()).toEqual([SetupLine, SetupRow, SetupWait]) })
  // Without a window, nothing reads the set-up, so the Host starts no download.
  expect(mock.log.streams('toolSetup/follow')).toEqual([])

  await c.unload(SELF)
  expect(own()).toEqual([])
}, 60_000)

createClientTest({ roster: webApp }, { mount: true })('shows how far the tools are in the window, and tries again what failed', async ({ mock, start }) => {
  mock.stream('toolSetup/follow', (_args, stream) => { stream.push(view(BLENDER)) })
  mock.unary('toolSetup/retry', ok(undefined))
  await start()
  const row = await screen.findByRole('button', { name: `${en['setup.running']}: 40%` })
  // One stream serves every place that shows it.
  expect(mock.log.streams('toolSetup/follow')).toHaveLength(1)
  await act(async () => { fireEvent.click(row) })
  const list = screen.getByRole('dialog', { name: en['setup.running'] })
  expect(within(list).getByRole('listitem').textContent).toContain(en['blender.name'])

  await act(async () => { mock.streams.push('toolSetup/follow', view({ ...BLENDER, state: 'failed', message: 'Cannot reach the archive.' })) })
  await waitFor(() => { expect(list.textContent).toContain('Cannot reach the archive.') })
  await act(async () => { fireEvent.click(within(list).getByRole('button', { name: en['action.retry'] })) })
  expect(mock.log.calls('toolSetup/retry')).toHaveLength(1)
}, 60_000)
