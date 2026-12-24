/** One tool of the set-up: how the window shows each state of its installation, and an installation that throws. */
import { describe, expect, it } from 'vitest'
import type { InstallationView } from '../src/installation.ts'
import { SetupTool } from '../src/tool.ts'
import type { ToolSetupItem } from '../src/types.ts'
import { fakeInstallation } from './fixtures.ts'

const calls = [{ prefix: 'mcp__wasd_blender__' }]
const signal = new AbortController().signal

const item = async (view: InstallationView, expected = true): Promise<ToolSetupItem | undefined> =>
  await new SetupTool('blender', () => calls, fakeInstallation(view)).item(signal, expected)

describe('what the window shows', () => {
  it.each<[InstallationView, Omit<ToolSetupItem, 'id' | 'calls'>]>([
    [{ state: 'missing' }, { state: 'waiting', receivedBytes: 0 }],
    [{ state: 'missing', totalBytes: 10 }, { state: 'waiting', receivedBytes: 0, totalBytes: 10 }],
    [{ state: 'downloading', receivedBytes: 3 }, { state: 'downloading', receivedBytes: 3 }],
    [{ state: 'downloading', receivedBytes: 3, totalBytes: 10 }, { state: 'downloading', receivedBytes: 3, totalBytes: 10 }],
    [{ state: 'installing', totalBytes: 10 }, { state: 'installing', receivedBytes: 10, totalBytes: 10 }],
    [{ state: 'installing' }, { state: 'installing', receivedBytes: 0 }],
    [{ state: 'ready', totalBytes: 10 }, { state: 'ready', receivedBytes: 10, totalBytes: 10 }],
    [{ state: 'ready' }, { state: 'ready', receivedBytes: 0 }],
    [
      { state: 'failed', message: 'No space.', receivedBytes: 3, totalBytes: 10 },
      { state: 'failed', message: 'No space.', receivedBytes: 3, totalBytes: 10 },
    ],
    [
      { state: 'failed', message: 'Another file.', wrongFile: true, receivedBytes: 3 },
      { state: 'failed', message: 'Another file.', wrongFile: true, receivedBytes: 3 },
    ],
  ])('tells %j as an item with its bytes', async (view, expected) => {
    expect(await item(view)).toEqual({ id: 'blender', calls, ...expected })
  })

  it('leaves out a tool that nothing installs, and a missing one that only a call installs', async () => {
    expect(await item({ state: 'unsupported' })).toBeUndefined()
    expect(await item({ state: 'missing', totalBytes: 10 }, false)).toBeUndefined()
  })
})

describe('an installation that throws', () => {
  it('counts as failed, so that the window still has the other tools', async () => {
    const installation = fakeInstallation()
    installation.view.mockRejectedValue(new Error('The folder cannot be read.'))
    installation.install.mockRejectedValue(new Error('The folder cannot be written.'))
    const tool = new SetupTool('blender', () => calls, installation)
    expect(await tool.view(signal)).toEqual({ state: 'failed', message: 'The folder cannot be read.', receivedBytes: 0 })
    expect(await tool.install(signal)).toEqual({ state: 'failed', message: 'The folder cannot be written.', receivedBytes: 0 })
    expect(await tool.item(signal, true)).toMatchObject({ state: 'failed', message: 'The folder cannot be read.' })
  })

  it('ends with the reason of a cancelled wait instead', async () => {
    const installation = fakeInstallation()
    const ended = new AbortController()
    const waiting = new SetupTool('blender', () => calls, installation).install(ended.signal)
    ended.abort(new Error('The window closed.'))
    await expect(waiting).rejects.toThrow('The window closed.')
  })
})
