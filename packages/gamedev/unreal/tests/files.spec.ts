import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readdir, readFile, readlink, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  exists, folderFiles, isNodeErrno, listFolder, moveFolder, parseJson, readUnrealText, removeUnneeded, replaceFolder, unrealTextBytes,
  type UnrealText,
} from '../src/files.ts'
import { going, scratch, writeFiles } from './scratch.ts'

vi.mock('node:fs/promises', { spy: true })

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

  it('lists no file that a Mac keeps beside another one on a disk such as an exFAT one', async () => {
    const folder = await scratch()
    await writeFiles(folder, { '._Race.uproject': 'Mac OS X', '._Content': 'Mac OS X', '.gitignore': '', 'Race.uproject': '{}', 'Content/._Level.umap': 'Mac OS X' })
    expect((await listFolder(folder)).map(entry => entry.name)).toEqual(['.gitignore', 'Content', 'Race.uproject'])
    expect(await listFolder(join(folder, 'Content'))).toEqual([])
  })

  it('lists everything below a folder for an archive, a linked folder as the link alone', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'game/b/2.pak': '', 'game/b/._2.pak': '', 'game/b.txt': '', 'game/A.txt': '', 'other/x.txt': '' })
    await symlink(join(folder, 'other'), join(folder, 'game', 'linked'), 'junction')
    expect(await folderFiles(join(folder, 'game'))).toEqual(['A.txt', 'b.txt', 'b/._2.pak', 'b/2.pak', 'linked'])
    await expect(folderFiles(join(folder, 'absent'))).rejects.toMatchObject({ code: 'ENOENT' })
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

  it('moves a folder with what it holds', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'from/a/b.txt': 'b' })
    await moveFolder(join(folder, 'from'), join(folder, 'to'))
    expect(await readdir(folder)).toEqual(['to'])
    expect(await readdir(join(folder, 'to', 'a'))).toEqual(['b.txt'])
    await expect(moveFolder(join(folder, 'from'), join(folder, 'other'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('puts a folder in the place of an earlier one, or where there is none yet', async () => {
    const folder = await scratch()
    const place = join(folder, 'exports', 'web')
    await writeFiles(folder, { 'first/index.html': 'first', 'second/index.html': 'second', 'exports/web.new/left.txt': 'by a crash' })
    await replaceFolder(join(folder, 'first'), place, going)
    expect(await readFile(join(place, 'index.html'), 'utf8')).toBe('first')
    await writeFiles(place, { 'older.html': '' })
    await replaceFolder(join(folder, 'second'), place, going)
    expect(await readdir(place)).toEqual(['index.html'])
    expect(await readFile(join(place, 'index.html'), 'utf8')).toBe('second')
    expect((await readdir(folder)).concat(await readdir(join(folder, 'exports')))).toEqual(['exports', 'web'])
  })

  it.skipIf(process.platform === 'win32')('copies a folder to a place on another disk, with its links as they are', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'game/data/1.pak': 'data' })
    await symlink('data', join(folder, 'game', 'current'))
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' }))
    await replaceFolder(join(folder, 'game'), join(folder, 'place'), going)
    expect((await readdir(join(folder, 'place'))).sort()).toEqual(['current', 'data'])
    expect(await readlink(join(folder, 'place', 'current'))).toBe('data')
    expect(await readFile(join(folder, 'place', 'data', '1.pak'), 'utf8')).toBe('data')
  })

  it('leaves an earlier folder as it is, and nothing beside it, when the new one cannot take its place', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'new/index.html': 'new', 'place/index.html': 'earlier' })
    await expect(replaceFolder(join(folder, 'absent'), join(folder, 'place'), going)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(replaceFolder(join(folder, 'new'), join(folder, 'place'), AbortSignal.abort(new Error('never mind')))).rejects.toThrow('never mind')
    expect(await readdir(folder)).toEqual(['place'])
    expect(await readFile(join(folder, 'place', 'index.html'), 'utf8')).toBe('earlier')
  })

  it('deletes what nothing needs, and leaves what it may not delete', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'old/a.txt': '', 'held/a.txt': '' })
    await removeUnneeded(join(folder, 'old'))
    await removeUnneeded(join(folder, 'old'))
    await chmod(join(folder, 'held'), 0o500)
    onTestFinished(() => chmod(join(folder, 'held'), 0o700))
    await removeUnneeded(join(folder, 'held'))
    expect(await readdir(folder)).toEqual(['held'])
  })

  it.skipIf(process.platform !== 'darwin')('gives up within a second on a file that cannot go, however deep it lies, and deletes the rest', async () => {
    const folder = await scratch()
    const held = join(folder, 'old/a/b/c/d/held.txt')
    await writeFiles(folder, { 'old/a/b/c/d/held.txt': '', 'old/a/b/c/free.txt': '', 'old/a/free.txt': '' })
    // A Mac refuses to delete a file with this flag as Windows does one that a program holds. With Node's own retries the
    // removal below would take a quarter of an hour.
    execFileSync('chflags', ['uchg', held])
    onTestFinished(() => { execFileSync('chflags', ['nouchg', held]) })
    await removeUnneeded(join(folder, 'old'))
    expect(await readdir(join(folder, 'old'), { recursive: true })).toEqual(['a', join('a', 'b'), join('a', 'b', 'c'), join('a', 'b', 'c', 'd'), join('a', 'b', 'c', 'd', 'held.txt')])
  })

  it.each<[string, UnrealText['mark'], readonly number[]]>([
    ['UTF-8 without a byte order mark', undefined, [0x5B, 0xC3, 0xA9, 0x5D]],
    ['UTF-8 with one', 'utf8', [0xEF, 0xBB, 0xBF, 0x5B, 0xC3, 0xA9, 0x5D]],
    ['UTF-16 LE', 'utf16le', [0xFF, 0xFE, 0x5B, 0, 0xE9, 0, 0x5D, 0]],
    ['UTF-16 BE', 'utf16be', [0xFE, 0xFF, 0, 0x5B, 0, 0xE9, 0, 0x5D]],
  ])('reads a text in %s, and holds another as the same bytes', async (_encoding, mark, bytes) => {
    const file = join(await scratch(), 'text.ini')
    await writeFile(file, Uint8Array.from(bytes))
    expect(await readUnrealText(file)).toEqual({ text: '[é]', mark })
    expect([...unrealTextBytes({ text: '[é]', mark })]).toEqual(bytes)
  })

  it.each<[string, readonly number[], UnrealText]>([
    ['is empty', [], { text: '', mark: undefined }],
    ['holds a mark alone', [0xFF, 0xFE], { text: '', mark: 'utf16le' }],
    ['ends within a character', [0xFF, 0xFE, 0x41, 0, 0x42], { text: 'A', mark: 'utf16le' }],
    ['ends within a character of UTF-16 BE', [0xFE, 0xFF, 0, 0x41, 0], { text: 'A', mark: 'utf16be' }],
  ])('reads a text file that %s', async (_what, bytes, read) => {
    const file = join(await scratch(), 'text.ini')
    await writeFile(file, Uint8Array.from(bytes))
    expect(await readUnrealText(file)).toEqual(read)
  })

  it('reads JSON, and nothing from a text that is none', () => {
    expect(parseJson('{"a":[1]}')).toEqual({ a: [1] })
    expect(parseJson('{"a":')).toBeUndefined()
  })
})
