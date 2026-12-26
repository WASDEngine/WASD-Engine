/**
 * The game project of a call: the nearest one, of several at the same depth the one that the engine's own tools take and a
 * Godot project before an Unreal one, a refusal of a folder that holds two, and of a network path before anything is
 * opened; and the folders in which an installation may start a Godot project.
 */
import type { Dirent } from 'node:fs'
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, parse } from 'node:path'
import { isNetworkPath } from '@deepseek-ai/dsh-game-mcp/kit'
import { resolveGodotProject } from '@deepseek-ai/dsh-godot'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The plugin itself works without the Unreal one.
import { findProjectFile } from '../../unreal/src/project.ts'
import { addonProject, checkNewProjectFolder } from '../src/project.ts'
import { scratch, type Scratch } from './fixtures.ts'

vi.mock('node:fs/promises', { spy: true })
vi.mock('node:os', { spy: true })

let dir: Scratch

beforeEach(async () => { dir = await scratch('project') })

afterEach(async () => {
  vi.mocked(readdir).mockRestore()
  vi.mocked(homedir).mockRestore()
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

describe('no game project', () => {
  it.each([
    [undefined, '', ' or the 3 folder levels below it. Pass the project folder.'],
    ['game', 'game', '. Pass the project folder.'],
    ['game/project.godot', 'game', '; pass the folder that holds project.godot, or create the Godot project there first.'],
    ['game/Race.uproject', 'game/Race.uproject', '. Pass the project folder.'],
  ])('names the folder where a call that passed %s looked', async (requested, folder, advice) => {
    await mkdir(join(dir.root, 'game'))
    const where = join(dir.root, folder)
    await expect(find(requested)).rejects.toMatchObject({ name: 'NoGameProjectError', code: 'GAME_ADDON_PROJECT_NOT_FOUND', folder: where, message: expect.stringContaining(`${where}${advice}`) as string })
  })
})

describe('the folder where an installation starts a Godot project', () => {
  const check = (folder: string): Promise<void> => checkNewProjectFolder(join(dir.root, folder), signal)
  const refusal = (message: string) => ({ code: 'GAME_ADDON_PROJECT_NOT_FOUND', message })

  it('may be empty or hold a game\'s first files, and lie beside other games', async () => {
    await projects('games/other/project.godot', 'games/new/scripts/player.gd', 'games/new/.git/HEAD', 'games/new/node_modules/kit/project.godot')
    await mkdir(join(dir.root, 'games', 'empty'))
    await expect(check('games/new')).resolves.toBeUndefined()
    await expect(check('games/empty')).resolves.toBeUndefined()
  })

  it('must exist and be a folder', async () => {
    await projects('notes.txt')
    await expect(check('absent')).rejects.toMatchObject(refusal(`There is no folder ${join(dir.root, 'absent')}. Create it first, or pass the folder of the game.`))
    await expect(check('notes.txt')).rejects.toMatchObject(refusal(`${join(dir.root, 'notes.txt')} is a file. Pass the folder of the game.`))
  })

  it('is neither a disk nor the home folder, nor a folder of it that holds files, such as Documents', async () => {
    vi.mocked(homedir).mockReturnValue(join(dir.root, 'home'))
    await projects('home/Documents/letter.txt', 'home/fresh/.git/HEAD', 'home/Documents/games/frogs/player.gd')
    const disk = 'is a disk or holds the home folder, so no game project starts there. Pass the folder of one game.'
    for (const folder of ['', 'home']) await expect(check(folder)).rejects.toMatchObject(refusal(`${join(dir.root, folder)} ${disk}`))
    const root = parse(dir.root).root
    await expect(checkNewProjectFolder(root, signal)).rejects.toMatchObject(refusal(`${root} ${disk}`))
    await expect(check('home/Documents')).rejects.toMatchObject(refusal(`${join(dir.root, 'home/Documents')} holds other files and no project.godot, `
      + 'so no game project starts there by itself. Pass the folder of one game, or write its project.godot first if this is one.'))
    await expect(check('home/fresh')).resolves.toBeUndefined()
    await expect(check('home/Documents/games/frogs')).resolves.toBeUndefined()
  })

  it.each(['project.godot', 'Race.uproject'])('lies in no game project of %s, but may be a worktree of one, which the engine does not look into', async (file) => {
    await projects(`game/${file}`, 'game/scenes/main/level.tscn', 'game/.agents/worktrees/jump/player.gd')
    const game = join(dir.root, 'game')
    const inside = expect.stringMatching(/^\S+ lies in the game project \S+\/game\. Pass that folder\.$/u) as string
    for (const folder of ['game/scenes', 'game/scenes/main']) await expect(check(folder)).rejects.toMatchObject(refusal(inside))
    expect(await find('game')).toBe(game)
    await expect(check('game/.agents/worktrees/jump')).resolves.toBeUndefined()
  })

  it.each(['project.godot', 'Race.uproject'])('holds no game project of %s below it', async (file) => {
    await projects(`work/prototypes/race/${file}`)
    const work = join(dir.root, 'work')
    const race = await realpath(join(work, 'prototypes', 'race'))
    await expect(check('work')).rejects.toMatchObject(
      refusal(`No project.godot or .uproject file in ${work}, but the game project ${race} lies in it. Pass that folder.`))
  })
})
