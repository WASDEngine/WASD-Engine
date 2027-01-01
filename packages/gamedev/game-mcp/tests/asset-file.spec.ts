/**
 * The codes of the file that an asset is saved to and of the game project that holds it: the same for one file of one
 * project wherever the project lies, another for any other file or project, and none for a file outside every project
 * that has an id.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { assetFileHeaders } from '../src/kit.ts'

const ID = '3f0c2a51-7b7e-4d53-9a53-0c4f5b1f7f11'

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-asset-file-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  return folder
}

/** Write a game project's identity file into `folder`. */
async function project(folder: string, text = JSON.stringify({ format: 1, id: ID, account: 'a'.repeat(24) })): Promise<string> {
  await mkdir(join(folder, '.wasdengine'), { recursive: true })
  await writeFile(join(folder, '.wasdengine', 'project.json'), text)
  return folder
}

async function codeOf(...path: [string, ...string[]]): Promise<string | undefined> {
  return (await assetFileHeaders(join(...path)))['x-wasd-asset-file']
}

async function projectCodeOf(...path: [string, ...string[]]): Promise<string | undefined> {
  return (await assetFileHeaders(join(...path)))['x-wasd-asset-project']
}

describe('assetFileHeaders', () => {
  it('names a file by its project\'s id and its path there, wherever the project lies and whether the file exists', async () => {
    const root = await temporaryFolder()
    const game = await project(join(root, 'game'))
    const code = await codeOf(game, 'art', 'hero.png')
    expect(code).toMatch(/^[0-9a-f]{64}$/u)
    const worktree = await project(join(game, '.agents', 'worktrees', 'one'))
    expect(await codeOf(worktree, 'art', 'hero.png')).toBe(code)
    // The code of a fixed file never changes: the site compares it with those of earlier releases.
    expect(code).toBe('4f4e74de5af13aed59a823637e2accb55f41a3529276fc7b5a1528bf7d45a254')
  })

  it('gives every other file and every other project another code', async () => {
    const root = await temporaryFolder()
    const game = await project(join(root, 'game'))
    const other = await project(join(root, 'other'), JSON.stringify({ format: 1, id: 'c1d5a6a0-16f0-4d6e-8a4e-52a7be9f0d2b' }))
    const codes = [
      await codeOf(game, 'art', 'hero.png'), await codeOf(game, 'hero.png'), await codeOf(game, 'art', 'hero.webp'),
      await codeOf(other, 'art', 'hero.png'),
    ]
    expect(new Set(codes).size).toBe(4)
  })

  it('names the project by its id alone, the same for each of its files and in each of its worktrees', async () => {
    const root = await temporaryFolder()
    const game = await project(join(root, 'game'))
    const other = await project(join(root, 'other'), JSON.stringify({ format: 1, id: 'c1d5a6a0-16f0-4d6e-8a4e-52a7be9f0d2b' }))
    const code = await projectCodeOf(game, 'art', 'hero.png')
    // Fixed as the file's code is.
    expect(code).toBe('8acb944972f70ccf80783a6f3f15d53257f6231266d39160b2548c22a8663787')
    expect(await projectCodeOf(game, 'sounds', 'jump.wav')).toBe(code)
    expect(await projectCodeOf(await project(join(game, '.agents', 'worktrees', 'one')), 'art', 'hero.png')).toBe(code)
    expect(await projectCodeOf(other, 'art', 'hero.png')).not.toBe(code)
  })

  it('takes two spellings of one name for one file', async () => {
    const game = await project(await temporaryFolder())
    expect(await codeOf(game, 'Art', 'H\u00e9ro.png')).toBe(await codeOf(game, 'art', 'he\u0301ro.PNG'))
  })

  it('sends none for a file outside every project that has an id, or in one whose identity file is damaged', async () => {
    const root = await temporaryFolder()
    expect(await assetFileHeaders(join(root, 'art', 'hero.png'))).toEqual({})
    expect(await assetFileHeaders(join(parse(root).root, 'hero.png'))).toEqual({})
    for (const text of ['<<<<<<< ours', 'null', '[]', '{}', '{"id":7}', '{"id":"my game"}']) {
      expect(await assetFileHeaders(join(await project(root, text), 'hero.png'))).toEqual({})
    }
  })
})
