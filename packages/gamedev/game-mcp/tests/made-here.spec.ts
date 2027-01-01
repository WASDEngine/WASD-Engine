/**
 * The list of the files that WASD Engine's tools made: an asset made from files on it is as old as its oldest part, one
 * made from any other file holds something from outside, and whatever goes wrong with the list makes files count so.
 */
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { contentDigest, FREE_FOR_EVERYONE, MadeHereFiles } from '../src/kit.ts'

const NOW = 1_798_700_000_000
const HERO = contentDigest(Buffer.from('hero'))
const TREE = contentDigest(Buffer.from('tree'))
const PHOTO = contentDigest(Buffer.from('photo'))

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-made-here-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  return folder
}

describe('MadeHereFiles', () => {
  it('dates an asset by the oldest of the files it is made from, and by the present without one', async () => {
    const list = new MadeHereFiles(join(await temporaryFolder(), 'home', 'files.txt'))
    expect(await list.oldestPart([], NOW)).toBe(NOW)
    await list.add([HERO], NOW - 5_000)
    await list.add([TREE], NOW - 9_000)
    expect(await list.oldestPart([HERO], NOW)).toBe(NOW - 5_000)
    expect(await list.oldestPart([HERO, TREE], NOW)).toBe(NOW - 9_000)
  })

  it('knows nothing of an asset with one file from outside', async () => {
    const list = new MadeHereFiles(join(await temporaryFolder(), 'files.txt'))
    expect(await list.oldestPart([PHOTO], NOW)).toBeUndefined()
    await list.add([HERO], NOW)
    expect(await list.oldestPart([HERO, PHOTO], NOW)).toBeUndefined()
  })

  it('makes no asset older with a file that is free for everyone', async () => {
    const list = new MadeHereFiles(join(await temporaryFolder(), 'files.txt'))
    await list.add([TREE], FREE_FOR_EVERYONE)
    expect(await list.oldestPart([TREE], NOW)).toBe(NOW)
  })

  it('writes the lines that Blender\'s processes read, each file once, and reads theirs', async () => {
    const path = join(await temporaryFolder(), 'files.txt')
    const [one, other] = [new MadeHereFiles(path), new MadeHereFiles(path)]
    await one.add([HERO, HERO], NOW)
    await other.add([HERO], NOW - 1)
    await Promise.all([other.add([TREE], NOW - 2), other.add([TREE], NOW - 3)])
    expect(await readFile(path, 'utf8')).toBe(`${HERO} ${String(NOW)}\n${TREE} ${String(NOW - 2)}\n`)
    await appendFile(path, `damaged\n${PHOTO} 12\n${contentDigest(Buffer.from('cut'))} 17`)
    expect(await one.oldestPart([PHOTO], NOW)).toBe(12)
    expect(await one.oldestPart([contentDigest(Buffer.from('cut'))], NOW)).toBeUndefined()
  })

  it('lets the older half go once the list is too long', async () => {
    const path = join(await temporaryFolder(), 'files.txt')
    const digestOf = (at: number): string => contentDigest(Buffer.from(String(at)))
    await writeFile(path, Array.from({ length: 54_000 }, (_, at) => `${digestOf(at)} ${String(NOW)}\n`).join(''))
    const list = new MadeHereFiles(path)
    await list.add([HERO], NOW)
    expect((await stat(path)).size).toBeLessThan(2.2 * 1024 * 1024)
    expect(await list.oldestPart([HERO, digestOf(53_999), digestOf(27_001)], NOW)).toBe(NOW)
    expect(await list.oldestPart([digestOf(26_000)], NOW)).toBeUndefined()
  })

  it('takes files by what they hold, and leaves out one that is missing or too large', async () => {
    const folder = await temporaryFolder()
    await writeFile(join(folder, 'hero.png'), 'hero')
    await writeFile(join(folder, 'large.exr'), '')
    await truncate(join(folder, 'large.exr'), 256 * 1024 * 1024 + 1)
    const path = join(folder, 'files.txt')
    await new MadeHereFiles(path).addFiles(['hero.png', 'gone.png', 'large.exr'].map(file => join(folder, file)), NOW)
    expect(await readFile(path, 'utf8')).toBe(`${HERO} ${String(NOW)}\n`)
  })

  it('counts every file as from outside without a list, or with one that cannot be read or written', async () => {
    const folder = await temporaryFolder()
    await mkdir(join(folder, 'files.txt'))
    await writeFile(join(folder, 'hero.png'), 'hero')
    for (const path of ['', join(folder, 'files.txt')]) {
      const list = new MadeHereFiles(path)
      await list.add([HERO], NOW)
      await list.addFiles([join(folder, 'hero.png')], NOW)
      expect(await list.oldestPart([HERO], NOW)).toBeUndefined()
      expect(await list.oldestPart([], NOW)).toBe(NOW)
    }
  })
})
