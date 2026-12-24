/**
 * The game project of a call: the nearest one, of several at the same depth the one that the engine's own tools take and a
 * Godot project before an Unreal one, a refusal of a folder that holds two, and of a network path before anything is
 * opened.
 */
import type { Dirent } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isNetworkPath } from '@deepseek-ai/dsh-game-mcp/kit'
import { resolveGodotProject } from '@deepseek-ai/dsh-godot'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The plugin itself works without the Unreal one.
import { findProjectFile } from '../../unreal/src/project.ts'
import { addonProject } from '../src/project.ts'
import { scratch, type Scratch } from './fixtures.ts'

vi.mock('node:fs/promises', { spy: true })

let dir: Scratch

beforeEach(async () => { dir = await scratch('project') })

afterEach(async () => {
  vi.mocked(readdir).mockRestore()
  await dir.cleanup()
})

const { signal } = new AbortController()

/** Write empty project files below the scratch folder. */
async function projects(...files: string[]): Promise<void> {
  for (const file of files) {
    await mkdir(join(dir.root, file, '..'), { recursive: true })
    await writeFile(join(dir.root, file), '')
  }
}

const find = (requested?: string): Promise<string> => addonProject(dir.root, requested, signal)

describe('the game project of a call', () => {
  it.each([
    ['client', 'server', 'client'],
    ['Zeta', 'alpha', 'Zeta'],
    ['game/a', 'tools/editor', 'game/a'],
    ['a/two', 'B/one', 'B/one'],
    ['Saved', 'z', 'Saved'],
    ['.hidden', 'z', '.hidden'],
    ['.agents', 'z', 'z'],
  ])('takes of Godot projects in %s and %s the one that the Godot tools take', async (one, other, first) => {
    await projects(`${other}/project.godot`, `${one}/project.godot`)
    expect(await find()).toBe(join(dir.root, first))
    expect((await resolveGodotProject(dir.root, undefined, signal)).dir).toBe(join(dir.root, first))
  })

  it.each([
    ['client', 'server', 'client'],
    ['Racer', 'arena', 'arena'],
    ['game-2', 'game_1', 'game_1'],
    ['Game 10', 'Game 2', 'Game 10'],
    ['zoo', 'éclair', 'éclair'],
    ['B/one', 'a/two', 'a/two'],
    ['Saved', 'z', 'z'],
    ['.hidden', 'z', 'z'],
    ['Binaries/x', 'z/a', 'z/a'],
  ])('takes of Unreal projects in %s and %s the one that the Unreal tools take', async (one, other, first) => {
    await projects(`${one}/One.uproject`, `${other}/Other.uproject`)
    expect(await find()).toBe(join(dir.root, first))
    expect(await findProjectFile(dir.root, signal)).toMatch(new RegExp(`/${first}/\\w+\\.uproject$`, 'u'))
  })

  it.each(['game/Race.uproject', 'game/project.godot'])('takes the project file %s for its folder, as the engine\'s own tools do', async (file) => {
    await projects(file)
    for (const named of [file, join(dir.root, file)]) expect(await find(named)).toBe(join(dir.root, 'game'))
    await expect(find('game/Other.uproject')).rejects.toMatchObject({ code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
    // The rest of the work finds the project by its folder, which would not tell the two apart.
    await projects('game/Second.uproject')
    if (file.endsWith('.uproject')) await expect(find(file)).rejects.toThrow('Several game projects are in')
  })

  it('takes the first in name order also where the system lists a folder in another order', async () => {
    await projects('client/project.godot', 'server/project.godot')
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const backwards = async (path: string): Promise<Dirent[]> => (await actual.readdir(path, { withFileTypes: true })).reverse()
    vi.mocked(readdir).mockImplementation(backwards as never)
    expect(await find()).toBe(join(dir.root, 'client'))
  })

  it.each([
    [['a/Game.uproject', 'godot/project.godot'], 'godot'],
    [['one/One.uproject', 'two/Two.uproject'], 'one'],
    // A sample project inside the game never wins over the game.
    [['unreal/Game.uproject', 'unreal/samples/project.godot'], 'unreal'],
    [['a/x/project.godot', 'b/Game.uproject'], 'b'],
  ])('takes a Godot project before an Unreal one at the same depth, and the nearest one of %j', async (files, first) => {
    await projects(...files)
    expect(await find()).toBe(join(dir.root, first))
  })

  it.each([
    ['A.uproject', 'B.uproject'],
    ['project.godot', 'Game.uproject'],
  ])('refuses a folder that itself holds %s and %s, named or found', async (one, other) => {
    await projects(`game/${one}`, `game/${other}`, 'later/project.godot')
    const refusal = {
      code: 'GAME_ADDON_PROJECT_NOT_FOUND',
      message: `Several game projects are in ${join(dir.root, 'game')}. Pass a folder with just one project.godot or .uproject file.`,
    }
    await expect(find('game')).rejects.toMatchObject(refusal)
    if (one === 'project.godot') await expect(find()).rejects.toMatchObject(refusal)
    else expect(await find()).toBe(join(dir.root, 'later'))
  })

  it.each([
    '\\\\host\\share', '//host/share/game', '\\\\?\\UNC\\host\\share', '\\/host\\share\\project.godot', '//host/share/Race.uproject',
  ])('refuses the network path %s before it opens anything, which on Windows signs in to that computer', async (path) => {
    expect(isNetworkPath(path)).toBe(true)
    vi.mocked(readdir).mockClear()
    await expect(find(path)).rejects.toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining(`${path} is a network path; pass a folder on this computer.`) as string })
    expect(readdir).not.toHaveBeenCalled()
  })
})
