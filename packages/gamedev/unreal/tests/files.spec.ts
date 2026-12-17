import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exists, isNodeErrno, listFolder } from '../src/files.ts'
import { scratch } from './scratch.ts'

/** A path that no file system accepts, whose failure is none of the expected ones. */
const TOO_LONG = `/${'x'.repeat(5000)}`

describe('file helpers', () => {
  it('lists a folder in name order, and nothing for one that is absent or a file', async () => {
    const folder = await scratch()
    await writeFile(join(folder, 'b.txt'), '')
    await mkdir(join(folder, 'c'))
    await writeFile(join(folder, 'a.txt'), '')
    expect((await listFolder(folder)).map(entry => entry.name)).toEqual(['a.txt', 'b.txt', 'c'])
    expect(await listFolder(join(folder, 'absent'))).toEqual([])
    expect(await listFolder(join(folder, 'a.txt'))).toEqual([])
    await expect(listFolder(TOO_LONG)).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
  })

  it('tells files from folders', async () => {
    const folder = await scratch()
    await writeFile(join(folder, 'file'), '')
    expect([await exists(join(folder, 'file'), 'file'), await exists(join(folder, 'file'), 'folder')]).toEqual([true, false])
    expect([await exists(folder, 'file'), await exists(folder, 'folder')]).toEqual([false, true])
    expect(await exists(join(folder, 'absent'), 'file')).toBe(false)
    await expect(exists(TOO_LONG, 'file')).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
  })

  it('recognizes file system errors by their codes', () => {
    expect(isNodeErrno(Object.assign(new Error('gone'), { code: 'ENOENT' }), 'EACCES', 'ENOENT')).toBe(true)
    expect(isNodeErrno(Object.assign(new Error('gone'), { code: 'ENOENT' }), 'EACCES')).toBe(false)
    expect(isNodeErrno(Object.assign(new Error('odd'), { code: 5 }), 'ENOENT')).toBe(false)
    expect(isNodeErrno(new Error('plain'), 'ENOENT')).toBe(false)
    expect(isNodeErrno('ENOENT', 'ENOENT')).toBe(false)
  })
})
