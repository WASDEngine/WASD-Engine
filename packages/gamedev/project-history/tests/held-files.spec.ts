/** Renames of files that another program holds for a while, as a virus scanner on Windows holds files just written. */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { renameHeldFile, renameHeldFolder, type RenameHost } from '../src/held-files.ts'
import { writeAtomic } from '../src/store.ts'

/** A signal that never aborts, as of an app that stays open. */
const OPEN = new AbortController().signal

/** A computer that refuses renames with the codes in turn and then renames, and what happened there. */
function computer(platform: NodeJS.Platform, codes: readonly string[]): { readonly host: RenameHost; readonly events: string[] } {
  const events: string[] = []
  const left = [...codes]
  return {
    events,
    host: {
      platform,
      rename: (from, to) => {
        const code = left.shift()
        events.push(code ?? `${from} is ${to}`)
        return code === undefined ? Promise.resolve() : Promise.reject(Object.assign(new Error(`${code}: refused`), { code }))
      },
      wait: async (milliseconds, closing) => {
        events.push(`wait ${String(milliseconds)}`)
        await Promise.resolve()
        closing?.throwIfAborted()
      },
    },
  }
}

/** The milliseconds that the computer waited in all. */
function waited(events: readonly string[]): number {
  return events.filter(event => event.startsWith('wait ')).reduce((sum, event) => sum + Number(event.slice('wait '.length)), 0)
}

describe('renames of held files', () => {
  it('tries again while Windows refuses because another program holds the file, and waits longer each time', async () => {
    const { host, events } = computer('win32', ['EPERM', 'EBUSY', 'EACCES'])
    await renameHeldFile('new', 'old', host)
    expect(events).toEqual(['EPERM', 'wait 100', 'EBUSY', 'wait 200', 'EACCES', 'wait 400', 'new is old'])
  })

  it('fails with the last refusal once a file was held for 3 seconds, and a file in a folder for 10', async () => {
    const file = computer('win32', [...Array.from({ length: 5 }, () => 'EPERM'), 'EBUSY'])
    await expect(renameHeldFile('new', 'old', file.host)).rejects.toThrow('EBUSY')
    expect(waited(file.events)).toBe(3_000)
    const folder = computer('win32', [...Array.from({ length: 8 }, () => 'EPERM'), 'EBUSY'])
    await expect(renameHeldFolder('download', 'game', OPEN, folder.host)).rejects.toThrow('EBUSY')
    expect(waited(folder.events)).toBe(10_000)
  })

  it('fails at once with any other error, and on systems where a held file is no obstacle', async () => {
    for (const [platform, code] of [['win32', 'ENOENT'], ['darwin', 'EPERM'], ['linux', 'EACCES']] as const) {
      const { host, events } = computer(platform, [code, code])
      await expect(renameHeldFile('new', 'old', host)).rejects.toThrow(code)
      await expect(renameHeldFolder('download', 'game', OPEN, host)).rejects.toThrow(code)
      expect(events).toEqual([code, code])
    }
  })

  it('ends the wait for a held folder as the app closes', async () => {
    const closing = new AbortController()
    const { host, events } = computer('win32', ['EPERM', 'EPERM', 'EPERM'])
    const moving = renameHeldFolder('download', 'game', closing.signal, host)
    closing.abort(new Error('the app closes'))
    await expect(moving).rejects.toThrow('the app closes')
    expect(events).toEqual(['EPERM', 'wait 100'])
  })

  it.runIf(process.platform === 'win32')('replaces a file, and moves a folder, that another program lets go within some seconds', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dsh-held-files-'))
    /** Have cmd.exe append a program's output to a file for a second and a half, in which nobody may rename over it. */
    const hold = async (file: string): Promise<{ readonly released: Promise<void> }> => {
      const program = `"${process.execPath}" -e "process.stdout.write('held'); setTimeout(() => {}, 1500)"`
      const holder = spawn('cmd.exe', ['/d', '/s', '/c', `"${program} >> "${file}""`], { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
      const released = new Promise<void>((settle, fail) => { holder.on('close', () => { settle() }).on('error', fail) })
      await vi.waitFor(async () => { expect(await readFile(file, 'utf8')).toBe('held') }, { timeout: 20_000 })
      return { released }
    }
    try {
      const record = join(folder, 'sync.json')
      const heldRecord = await hold(record)
      await writeFile(join(folder, 'other.json'), 'other')
      await expect(rename(join(folder, 'other.json'), record)).rejects.toThrow(/EPERM|EBUSY|EACCES/u)
      await writeAtomic(record, 'new')
      expect(await readFile(record, 'utf8')).toBe('new')
      await heldRecord.released

      await mkdir(join(folder, 'download'))
      const heldImage = await hold(join(folder, 'download', 'hero.png'))
      await renameHeldFolder(join(folder, 'download'), join(folder, 'game'), OPEN)
      await heldImage.released
      expect((await readdir(folder, { recursive: true })).sort()).toEqual(['game', join('game', 'hero.png'), 'other.json', 'sync.json'])
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }, 60_000)
})
