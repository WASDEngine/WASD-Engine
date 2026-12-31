/** Which folders near the home folder count as game projects: a game's own repository there does, and Documents does not. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isGameProject } from '../src/project-file.ts'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), homedir: () => home.path }))

beforeEach(async () => { home.path = await realpath(await mkdtemp(join(tmpdir(), 'dsh-project-folders-'))) })

afterEach(async () => { await rm(home.path, { recursive: true, force: true }) })

/** Make a folder below the home folder with an empty file of each name; a name that ends with `/` makes a folder. */
async function folder(path: string, ...entries: readonly string[]): Promise<string> {
  const made = join(home.path, path)
  await mkdir(made, { recursive: true })
  for (const entry of entries) await (entry.endsWith('/') ? mkdir(join(made, entry)) : writeFile(join(made, entry), ''))
  return made
}

describe('isGameProject', () => {
  it.each([
    ['a Godot game in a folder of games', 'dev/frogs', ['project.godot'], true],
    ['a new, empty project there', 'dev/toads', [], true],
    ['the repository of a Godot game in the home folder', 'frogs', ['.git/', 'project.godot'], true],
    ['a worktree of one that lies there', 'frogs-jump', ['.git', 'project.godot'], true],
    ['the repository of an Unreal game there', 'Rocket', ['.git/', 'Rocket.uproject'], true],
    ['a repository there without a game', 'website', ['.git/', 'index.html'], false],
    ['Documents, where someone keeps a Godot game\'s files', 'Documents', ['project.godot', 'taxes.pdf'], false],
    ['an empty folder there', 'Music', [], false],
    ['the home folder, though a repository holds its settings', '', ['.git/', 'project.godot'], false],
  ])('says whether %s is one', async (_, path, entries, is) => {
    expect(await isGameProject(await folder(path, ...entries))).toBe(is)
  })
})
