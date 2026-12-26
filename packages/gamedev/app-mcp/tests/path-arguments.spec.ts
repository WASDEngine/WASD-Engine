/**
 * The paths among a tool call's arguments: which values become absolute and from which folder, which stay as the call
 * gave them, and the text that refuses a path that starts from no known folder.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { absolutePaths, unresolvedPathsText } from '../src/path-arguments.ts'

const NAMES = new Set(['script', 'glb', 'sheet_with'])

let folder: string

beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'path-arguments-')) })
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

describe('absolutePaths', () => {
  it('starts relative paths from the folder, at any depth and in lists, and leaves every other argument alone', () => {
    const args = {
      models: [{ script: 'tools/crate.py', glb: resolve('/out/crate.glb'), args: ['tools/x.txt'] }, { script: '../shared/barrel.py' }],
      sheet_with: ['a.glb', resolve('/b.glb')], code: 'x.py', count: 2, open: true, nothing: null,
    }
    const { args: absolute, completed, unresolved } = absolutePaths(args, NAMES, folder)
    const [crate, barrel, a] = [join(folder, 'tools', 'crate.py'), resolve(folder, '../shared/barrel.py'), join(folder, 'a.glb')]
    expect(absolute).toEqual({
      models: [{ script: crate, glb: resolve('/out/crate.glb'), args: ['tools/x.txt'] }, { script: barrel }],
      sheet_with: [a, resolve('/b.glb')], code: 'x.py', count: 2, open: true, nothing: null,
    })
    expect(completed).toEqual([crate, barrel, a])
    expect(unresolved).toEqual([])
    expect(args.models[0]!.script).toBe('tools/crate.py')
  })

  it('names the paths that start from no known folder and keeps them', () => {
    const args = { models: [{ script: 'crate.py', glb: resolve('/crate.glb') }], sheet_with: [resolve('/a.glb'), 'b.glb'] }
    expect(absolutePaths(args, NAMES, undefined)).toEqual({ args, completed: [], unresolved: ['models[0].script', 'sheet_with[1]'] })
  })

  it('expands the home folder with and without a known folder', () => {
    for (const from of [folder, undefined]) {
      expect(absolutePaths({ script: '~/crate.py', glb: '~' }, NAMES, from))
        .toEqual({ args: { script: join(homedir(), 'crate.py'), glb: homedir() }, completed: [join(homedir(), 'crate.py'), homedir()], unresolved: [] })
    }
    expect(absolutePaths({ script: '~crate.py' }, NAMES, folder).args).toEqual({ script: join(folder, '~crate.py') })
  })

  it('starts a res:// path from the folder that holds project.godot, and no path of another scheme', async () => {
    expect(absolutePaths({ script: 'res://tools/crate.py' }, NAMES, folder).unresolved).toEqual(['script'])
    await writeFile(join(folder, 'project.godot'), '')
    expect(absolutePaths({ script: 'res://tools/crate.py', glb: 'res://' }, NAMES, folder).args).toEqual({ script: join(folder, 'tools', 'crate.py'), glb: folder })
    expect(absolutePaths({ script: 'user://crate.py', glb: 'https://example.com/a.glb' }, NAMES, folder).unresolved).toEqual(['script', 'glb'])
  })

  it('leaves text that cannot be a path for the tool\'s schema to refuse', () => {
    const args = { script: 'from wasd_model import *\nbox()', glb: '' }
    expect(absolutePaths(args, NAMES, undefined)).toEqual({ args, completed: [], unresolved: [] })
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
