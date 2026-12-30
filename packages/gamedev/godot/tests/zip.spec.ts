/** Archives of a game's build hold every file, readable by any ZIP reader, without loading the build into memory. */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFile, chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { Unzip, UnzipInflate, unzipSync } from 'fflate'
import { describe, expect, it, onTestFinished } from 'vitest'
import { archiveEnd, directoryRecord, entryHeader, renameEntries, writeZip } from '../src/zip.ts'

const run = promisify(execFile)

async function temporaryFolder(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), 'dsh-godot-zip-'))
  onTestFinished(() => rm(created, { recursive: true, force: true }))
  return created
}

const signal = new AbortController().signal

/** What an archive holds, as a reader finds it that goes by the header before each entry's data, from front to back. */
function readForward(archive: Uint8Array): Record<string, Buffer> {
  const files: Record<string, Buffer> = {}
  const reader = new Unzip((file) => {
    const chunks: Uint8Array[] = []
    file.ondata = (error, data, final) => {
      if (error !== null) throw error
      chunks.push(data)
      if (final) files[file.name] = Buffer.concat(chunks)
    }
    file.start()
  })
  reader.register(UnzipInflate)
  reader.push(archive, true)
  return files
}

describe('writeZip', () => {
  it('stores every file under its name, deflating text and keeping compressed formats as they are', async () => {
    const folder = await temporaryFolder()
    const files: Record<string, Buffer> = {
      'index.html': Buffer.from('<!doctype html>'.repeat(500)),
      'index.wasm': Buffer.concat([Buffer.from('\0asm'), Buffer.alloc(100_000)]),
      'index.png': randomBytes(5000),
      'assets/menü.json': Buffer.from('{"a":1}'),
      'empty.txt': Buffer.alloc(0),
    }
    await mkdir(join(folder, 'assets'))
    for (const [name, data] of Object.entries(files)) await writeFile(join(folder, name), data)
    const destination = join(await temporaryFolder(), 'build.zip')
    const size = await writeZip({ folder, files: Object.keys(files), destination }, signal)
    const bytes = new Uint8Array(await readFile(destination))
    expect(size).toBe(bytes.length)
    expect(size).toBeLessThan(Object.values(files).reduce((sum, data) => sum + data.length, 0))
    const entries = unzipSync(bytes)
    expect(Object.keys(entries).sort()).toEqual(Object.keys(files).sort())
    for (const [name, data] of Object.entries(files)) expect(Buffer.from(entries[name]!)).toEqual(data)
    expect(readForward(bytes)).toEqual(files)
  })

  it('never overwrites an existing file', async () => {
    const folder = await temporaryFolder()
    await writeFile(join(folder, 'index.html'), 'x')
    const destination = join(folder, 'exists.zip')
    await writeFile(destination, 'keep')
    await expect(writeZip({ folder, files: ['index.html'], destination }, signal)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(destination, 'utf8')).toBe('keep')
  })

  // Windows has neither permissions to run a file nor links that every user may make.
  it.skipIf(process.platform === 'win32')('keeps what may run and what is a link, so an app still starts once unpacked', async () => {
    const app = join(await temporaryFolder(), 'Race.app')
    await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true })
    await writeFile(join(app, 'Contents', 'MacOS', 'Race'), '#!/bin/sh\necho started\n')
    await chmod(join(app, 'Contents', 'MacOS', 'Race'), 0o755)
    await writeFile(join(app, 'Contents', 'Info.plist'), '<plist/>')
    await symlink('MacOS', join(app, 'Contents', 'Programs'))
    const destination = join(await temporaryFolder(), 'Race.zip')
    await writeZip({ folder: app, files: ['Contents/Info.plist', 'Contents/MacOS/Race', 'Contents/Programs'], prefix: 'Race.app/', destination }, signal)
    const out = await temporaryFolder()
    await run('unzip', ['-q', destination, '-d', out])
    expect((await stat(join(out, 'Race.app/Contents/Info.plist'))).mode & 0o777).toBe(0o644)
    expect((await lstat(join(out, 'Race.app/Contents/Programs'))).isSymbolicLink()).toBe(true)
    expect(await readlink(join(out, 'Race.app/Contents/Programs'))).toBe('MacOS')
    expect((await run(join(out, 'Race.app/Contents/Programs/Race'))).stdout).toBe('started\n')
  })

  it('lets run what the caller names, for a disk that does not tell', async () => {
    const folder = await temporaryFolder()
    for (const name of ['Race', 'notes.txt']) await writeFile(join(folder, name), name, { mode: 0o644 })
    const destination = join(await temporaryFolder(), 'Race.zip')
    await writeZip({ folder, files: ['Race', 'notes.txt'], programs: ['Race'], destination }, signal)
    const bytes = await readFile(destination)
    // The directory at the archive's end has the permissions in the upper half of each entry's attributes.
    const modes = ['Race', 'notes.txt'].map((name) => {
      const record = bytes.lastIndexOf(name) - 46
      expect(bytes.readUInt32LE(record)).toBe(0x02014b50)
      return bytes.readUInt32LE(record + 38) >>> 16
    })
    expect(modes).toEqual([0o100755, 0o100644])
  })
})

describe('renameEntries', () => {
  /** An archive of files, as Godot writes one: the sizes before the data, and the directory in the same order. */
  async function makeArchive(files: Readonly<Record<string, Buffer>>): Promise<string> {
    const folder = await temporaryFolder()
    for (const [name, data] of Object.entries(files)) {
      await mkdir(dirname(join(folder, name)), { recursive: true })
      await writeFile(join(folder, name), data)
    }
    const destination = join(await temporaryFolder(), 'game.zip')
    await writeZip({ folder, files: Object.keys(files), destination }, signal)
    return destination
  }

  it('names files anew, with more or fewer bytes, and leaves every file\'s data where a reader finds it', async () => {
    const files = {
      'Race.app/Contents/CodeResources': Buffer.from('<plist/>'.repeat(50)),
      'Race.app/Contents/MacOS/Mu\u0308ller': randomBytes(200_000),
      'Race.app/Contents/Resources/M\u00fcller.pck': randomBytes(3000),
      'Race.app/Contents/PkgInfo': Buffer.alloc(0),
    }
    const archive = await makeArchive(files)
    const before = await readFile(archive)
    const names: Readonly<Record<string, string>> = { 'Race.app/Contents/MacOS/Mu\u0308ller': 'Race.app/Contents/MacOS/M\u00fcller', 'Race.app/Contents/PkgInfo': 'Race.app/Contents/PackageInfo' }
    await renameEntries(archive, name => names[name] ?? name, signal)
    const after = await readFile(archive)
    const expected = Object.fromEntries(Object.entries(files).map(([name, data]) => [names[name] ?? name, data]))
    expect(readForward(after)).toEqual(expected)
    expect(Object.fromEntries(Object.entries(unzipSync(after)).map(([name, data]) => [name, Buffer.from(data)]))).toEqual(expected)
    // One byte less for the program's name and four more for the other, each in two places, and no file left beside it.
    expect(after.length - before.length).toBe(6)
    expect(await readdir(dirname(archive))).toEqual(['game.zip'])
    await renameEntries(archive, name => Object.keys(names).find(old => names[old] === name) ?? name, signal)
    expect((await readFile(archive)).equals(before)).toBe(true)
  })

  it('leaves the archive as it is when it is cancelled', async () => {
    const archive = await makeArchive({ 'a.bin': randomBytes(1000) })
    const before = await readFile(archive)
    await expect(renameEntries(archive, name => `b/${name}`, AbortSignal.abort(new Error('never mind')))).rejects.toThrow()
    expect((await readFile(archive)).equals(before)).toBe(true)
  })

  it('leaves one of 4 GiB or more as it is, whose directory has 64-bit places', async () => {
    const archive = await makeArchive({ 'a.bin': randomBytes(1000) })
    const end = archiveEnd(1, 2 ** 32, 60)
    await appendFile(archive, end)
    const before = await readFile(archive)
    await renameEntries(archive, name => `b/${name}`, signal)
    expect((await readFile(archive)).equals(before)).toBe(true)
  })
})

/** The 64-bit numbers of a buffer from an offset on. */
function numbers(bytes: Buffer, from: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) => Number(bytes.readBigUInt64LE(from + 8 * index)))
}

describe('an archive past the limits of the first ZIP format', () => {
  const GIB = 2 ** 30
  const entry = { name: Buffer.from('big'), method: 8, mode: 0o100644, large: false, crc: 1, compressedSize: 5, size: 9, offset: 7 }

  it('counts its entries and finds its directory by the records of ZIP64', () => {
    expect(archiveEnd(65_534, 100, 200)).toHaveLength(22)
    for (const [count, start, size] of [[65_535, 100, 200], [3, 4 * GIB, 200], [3, 100, 4 * GIB]] as const) {
      const bytes = archiveEnd(count, start, size)
      expect(bytes).toHaveLength(56 + 20 + 22)
      expect([0, 56, 76].map(at => bytes.readUInt32LE(at))).toEqual([0x06064b50, 0x07064b50, 0x06054b50])
      expect(numbers(bytes, 24, 4)).toEqual([count, count, size, start])
      expect(numbers(bytes, 64, 1)).toEqual([start + size])
    }
  })

  it('names the sizes and the offset that do not fit in the ZIP64 record of the entry, in its order', () => {
    expect(directoryRecord(entry)).toHaveLength(46 + 3)
    const far = directoryRecord({ ...entry, offset: 5 * GIB })
    expect([far.readUInt32LE(20), far.readUInt32LE(24), far.readUInt32LE(42)]).toEqual([5, 9, 0xffff_ffff])
    expect(numbers(far, 46 + 3 + 4, 1)).toEqual([5 * GIB])
    const large = directoryRecord({ ...entry, large: true, size: 6 * GIB, compressedSize: 4 * GIB })
    expect([large.readUInt32LE(20), large.readUInt32LE(24), large.readUInt32LE(42)]).toEqual([0xffff_ffff, 0xffff_ffff, 7])
    expect(numbers(large, 46 + 3 + 4, 2)).toEqual([6 * GIB, 4 * GIB])
  })

  it('has the sizes before each entry\'s data, a large file\'s in 64 bits', () => {
    const small = entryHeader(entry)
    expect(small).toHaveLength(30 + 3)
    expect([small.readUInt32LE(14), small.readUInt32LE(18), small.readUInt32LE(22)]).toEqual([1, 5, 9])
    const large = entryHeader({ ...entry, large: true, size: 6 * GIB, compressedSize: 5 * GIB })
    expect(large).toHaveLength(30 + 3 + 20)
    expect([large.readUInt32LE(14), large.readUInt32LE(18), large.readUInt32LE(22)]).toEqual([1, 0xffff_ffff, 0xffff_ffff])
    expect(numbers(large, 30 + 3 + 4, 2)).toEqual([6 * GIB, 5 * GIB])
  })
})
