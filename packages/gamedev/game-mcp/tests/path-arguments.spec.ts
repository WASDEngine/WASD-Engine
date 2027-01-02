/**
 * The paths among a tool call's arguments: which values become absolute and from which folder, which stay as the call
 * gave them, the game project that a connected agent's relative paths start from, the files that a Session's calls name,
 * and the text that refuses a path that starts from no known folder.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  absolutePaths, projectFolder, projectPaths, sessionFiles, startsItself, unresolvedPathsText, type PathArguments,
} from '../src/path-arguments.ts'

const PATHS: PathArguments = { names: new Set(['script', 'glb', 'sheet_with']), read: new Set(['script', 'sheet_with']) }

let folder: string

beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'path-arguments-')) })
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

/** A folder in the test's own, with an empty file at each path in it. */
async function game(name: string, ...files: string[]): Promise<string> {
  const path = join(folder, name)
  for (const file of [...files, 'readme.txt']) {
    await mkdir(dirname(join(path, file)), { recursive: true })
    await writeFile(join(path, file), '')
  }
  return path
}

describe('startsItself', () => {
  it('tells a path that no folder comes before from a relative one', () => {
    for (const path of [resolve('/a.png'), '//host/share/a.png', String.raw`\\host\share\a.png`, '~', '~/a.png', 'res://a.png', 'user://a.png']) {
      expect([path, startsItself(path)]).toEqual([path, true])
    }
    for (const path of ['a.png', './a.png', '../a.png', '~a.png', 'res/a.png', 'art:a.png']) expect([path, startsItself(path)]).toEqual([path, false])
  })
})

describe('absolutePaths', () => {
  it('starts relative paths from the folder, at any depth and in lists, and leaves every other argument alone', () => {
    const args = {
      models: [{ script: 'tools/crate.py', glb: resolve('/out/crate.glb'), args: ['tools/x.txt'] }, { script: '../shared/barrel.py' }],
      sheet_with: ['a.glb', resolve('/b.glb')], code: 'x.py', count: 2, open: true, nothing: null,
    }
    expect(absolutePaths(args, PATHS, folder)).toEqual({
      args: {
        models: [
          { script: join(folder, 'tools', 'crate.py'), glb: resolve('/out/crate.glb'), args: ['tools/x.txt'] },
          { script: resolve(folder, '../shared/barrel.py') },
        ],
        sheet_with: [join(folder, 'a.glb'), resolve('/b.glb')], code: 'x.py', count: 2, open: true, nothing: null,
      },
      unresolved: [],
    })
    expect(args.models[0]!.script).toBe('tools/crate.py')
  })

  it('names the paths that start from no known folder and keeps them', () => {
    const args = { models: [{ script: 'crate.py', glb: resolve('/crate.glb') }], sheet_with: [resolve('/a.glb'), 'b.glb'] }
    expect(absolutePaths(args, PATHS, undefined)).toEqual({ args, unresolved: ['models[0].script', 'sheet_with[1]'] })
  })

  it('leaves a relative path in the call\'s own folder, and completes every other there', async () => {
    const paths: PathArguments = { names: new Set(['folder', 'path']), inFolder: new Set(['path']) }
    await writeFile(join(folder, 'project.godot'), '')
    const given = { folder: 'art', items: [{ path: 'coin.png' }, { path: 'res://ui/gem.png' }, { path: '~/key.png' }, { path: 'user://save.png' }] }
    expect(absolutePaths(given, paths, folder)).toEqual({
      args: { folder: join(folder, 'art'), items: [{ path: 'coin.png' }, { path: join(folder, 'ui', 'gem.png') }, { path: join(homedir(), 'key.png') }, { path: 'user://save.png' }] },
      unresolved: ['items[3].path'],
    })
  })

  it('expands the home folder with and without a known folder', () => {
    for (const from of [folder, undefined]) {
      expect(absolutePaths({ script: '~/crate.py', glb: '~' }, PATHS, from)).toEqual({ args: { script: join(homedir(), 'crate.py'), glb: homedir() }, unresolved: [] })
    }
    expect(absolutePaths({ script: '~crate.py' }, PATHS, folder).args).toEqual({ script: join(folder, '~crate.py') })
  })

  it('starts a res:// path from the folder that holds project.godot, and no path of another scheme', async () => {
    expect(absolutePaths({ script: 'res://tools/crate.py' }, PATHS, folder).unresolved).toEqual(['script'])
    await writeFile(join(folder, 'project.godot'), '')
    expect(absolutePaths({ script: 'res://tools/crate.py', glb: 'res://' }, PATHS, folder).args).toEqual({ script: join(folder, 'tools', 'crate.py'), glb: folder })
    expect(absolutePaths({ script: 'user://crate.py', glb: 'https://example.com/a.glb' }, PATHS, folder).unresolved).toEqual(['script', 'glb'])
  })

  it('leaves text that cannot be a path, and a path on another computer, for the tool to refuse', () => {
    const args = { script: 'from wasd_model import *\nbox()', glb: '', sheet_with: ['//fileserver/share/a.glb', '\\\\fileserver\\share\\b.glb'] }
    for (const from of [folder, undefined]) expect(absolutePaths(args, PATHS, from)).toEqual({ args, unresolved: [] })
  })
})

describe('projectFolder', () => {
  it('is the project around the paths that the call writes, before any other that the agent\'s calls named', async () => {
    const [known, godot, unreal] = [await game('known'), await game('godot', 'project.godot'), await game('unreal', 'Race.uproject', '._Race.uproject')]
    expect(projectFolder({ glb: join(godot, 'models', 'new.glb'), script: 'a.py' }, PATHS, [known])).toBe(godot)
    expect(projectFolder({ glb: join(unreal, 'Art', 'new.glb'), script: 'a.py' }, PATHS, [known])).toBe(unreal)
    expect(projectFolder({ glb: join(known, 'models', 'new.glb'), script: 'a.py' }, PATHS, [godot, known])).toBe(known)
    expect(projectFolder({ models: [{ glb: join(godot, 'a.glb') }, { glb: join(known, 'b.glb') }], script: 'a.py' }, PATHS, [known])).toBeUndefined()
    // A worktree of a game lies in the game's own folder.
    const worktree = await game(join('godot', '.worktrees', 'boss'), 'project.godot')
    expect(projectFolder({ glb: join(worktree, 'new.glb'), script: 'a.py' }, PATHS, [godot])).toBe(worktree)
    expect(projectFolder({ glb: join(folder, 'elsewhere.glb'), script: 'a.py' }, PATHS, [known])).toBe(known)
  })

  it('is no project just because the call reads a file of it', async () => {
    const [race, other] = [await game('race'), await game('other', 'project.godot', 'art/ghoul.glb')]
    const args = { glb: 'new.glb', sheet_with: [join(other, 'art', 'ghoul.glb')] }
    expect(projectFolder(args, PATHS, [race])).toBe(race)
    expect(projectFolder(args, PATHS, [race, other])).toBeUndefined()
    expect(projectFolder(args, PATHS, [])).toBeUndefined()
  })

  it('is the only one that has a file which the call reads by a relative path', async () => {
    const [zombies, race] = [await game('zombies', 'art/ghoul.glb'), await game('race', 'art/car.glb')]
    expect(projectFolder({ glb: 'new.glb', sheet_with: ['art/ghoul.glb'] }, PATHS, [race, zombies])).toBe(zombies)
    expect(projectFolder({ glb: 'new.glb', sheet_with: ['art/ghoul.glb', 'art/car.glb'] }, PATHS, [race, zombies])).toBeUndefined()
    expect(projectFolder({ glb: 'new.glb', sheet_with: ['readme.txt'] }, PATHS, [race, zombies])).toBeUndefined()
    // The project around an absolute path that the call reads may be the one, too.
    const other = await game('other', 'project.godot', 'tools/make.py')
    expect(projectFolder({ glb: 'new.glb', sheet_with: [join(other, 'a.glb')], script: 'tools/make.py' }, PATHS, [race])).toBe(other)
  })

  it('is no project just because it has a file where the call writes one', async () => {
    const [zombies, race] = [await game('zombies', 'models/crate.glb'), await game('race')]
    expect(projectFolder({ glb: 'models/crate.glb' }, PATHS, [race, zombies])).toBeUndefined()
  })

  it('is the only project that the agent\'s calls named', async () => {
    const [zombies, race] = [await game('zombies'), await game('race')]
    expect(projectFolder({ glb: 'new.glb' }, PATHS, [])).toBeUndefined()
    expect(projectFolder({ glb: 'new.glb', sheet_with: ['missing.glb'] }, PATHS, [race])).toBe(race)
    expect(projectFolder({ glb: 'new.glb' }, PATHS, [race, zombies])).toBeUndefined()
  })

  it('looks nothing up on another computer', async () => {
    const [known, godot] = [await game('known'), await game('godot', 'project.godot')]
    // Where two slashes start a path of this computer, a lookup would find the project there.
    expect(projectFolder({ glb: `/${godot}/a.glb`, script: 'a.py' }, PATHS, [known])).toBe(known)
  })
})

describe('projectPaths', () => {
  it('completes the paths from the project folder, and refuses with the tool\'s own error when none is certain', () => {
    const refusal = (message: string): Error => new TypeError(`${message} Nothing was made.`)
    expect(projectPaths({ script: 'a.py', count: 2 }, PATHS, [folder], refusal)).toEqual({ script: join(folder, 'a.py'), count: 2 })
    expect(projectPaths({ script: join(folder, 'a.py') }, PATHS, [], refusal)).toEqual({ script: join(folder, 'a.py') })
    expect(() => projectPaths({ script: 'a.py' }, PATHS, [], refusal))
      .toThrow(new TypeError('WASD Engine cannot tell which folder script starts from. Pass its absolute path. Nothing was made.'))
  })
})

describe('sessionFiles', () => {
  const { signal } = new AbortController()
  const context = { workingDirectory: { ensure: (agent: string) => Promise.resolve(join(folder, agent)) } }

  it('completes a path from the Session\'s working directory, where a project.godot starts a res:// path', async () => {
    const file = sessionFiles(context, message => new TypeError(message))
    await game('game', 'project.godot')
    expect(await file('art/coin.png', { agent: 'game', signal })).toBe(join(folder, 'game', 'art', 'coin.png'))
    expect(await file('res://art/coin.png', { agent: 'game', signal })).toBe(join(folder, 'game', 'art', 'coin.png'))
    expect(await file('~/coin.png', { agent: 'game', signal })).toBe(join(homedir(), 'coin.png'))
    expect(await file(resolve('/coin.png'), { signal })).toBe(resolve('/coin.png'))
  })

  it('refuses a path that names no file of this computer, in the tool\'s own words', async () => {
    const file = sessionFiles(context, message => new TypeError(message), 'image')
    await expect(file('res://coin.png', { agent: 'notes', signal }))
      .rejects.toEqual(new TypeError('WASD Engine cannot tell which folder res://coin.png starts from. Pass its absolute path.'))
    await expect(file('//host/share/coin.png', { agent: 'notes', signal })).rejects.toEqual(new TypeError('//host/share/coin.png is a network path; pass a path on this computer.'))
    await expect(file('coin.png', { signal })).rejects.toEqual(new TypeError('Pass image as an absolute path.'))
    await expect(sessionFiles(context, message => new RangeError(message))('coin.png', { signal })).rejects.toEqual(new RangeError('Pass path as an absolute path.'))
  })
})

describe('unresolvedPathsText', () => {
  it('names at most three places and what to pass', () => {
    expect(unresolvedPathsText(['script'])).toBe('WASD Engine cannot tell which folder script starts from. Pass its absolute path.')
    expect(unresolvedPathsText(['script', 'glb'], ', or pass project'))
      .toBe('WASD Engine cannot tell which folder script and glb start from. Pass absolute paths, or pass project.')
    expect(unresolvedPathsText(['a', 'b', 'c', 'd', 'e']))
      .toBe('WASD Engine cannot tell which folder a, b, c, and 2 more start from. Pass absolute paths.')
  })
})
