/**
 * Which folders are coding agents' worktrees, which Git patterns keep them out of a game's versions, and which folder of
 * the main checkout a worktree was made from, with the worktrees, bare clones, and submodules that Git makes.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { findSystemGit } from '@deepseek-ai/dsh-git-runtime'
import { AGENT_WORKTREE_FOLDERS, inAgentWorktree, mainCheckoutOf } from '../src/agent-worktrees.ts'
import { addWorktree, commitFolder, runGit } from './repository.ts'

const git = await findSystemGit()

/** Folders below `~/dev/frogs`, the game's repository, and below the home folder, where agents keep worktrees. */
const IN_REPOSITORY = [
  '.claude/worktrees/jump', '.agents/worktrees/jump/game', '.gemini/worktrees/jump', '.worktrees/jump', 'game/.worktree/jump',
]
const IN_HOME = [
  '.codex/worktrees/1a2b/frogs', '.cursor/worktrees/frogs/jump', '.windsurf/worktrees/frogs/jump',
  '.local/share/opencode/worktree/1a2b/jump', 'AppData/Roaming/devin/cli/worktrees/frogs/jump',
]

/** Folders that people make: the game, a clone or a worktree beside it, and VS Code's folder of worktrees. */
const PEOPLES = ['dev/frogs', 'dev/frogs-jump', 'dev/frogs.worktrees/jump', 'dev/worktrees/jump', '.config/frogs', '.claude/worktrees']

describe('inAgentWorktree', () => {
  it.each([...IN_REPOSITORY.map(folder => `dev/frogs/${folder}`), ...IN_HOME])('finds the worktree ~/%s', (folder) => {
    expect(inAgentWorktree(join('/home/kim', folder))).toBe(true)
    expect(inAgentWorktree(join('/home/kim', folder, 'levels'))).toBe(true)
  })

  it.each(PEOPLES)('leaves ~/%s a folder of the user\'s', (folder) => {
    expect(inAgentWorktree(join('/home/kim', folder))).toBe(false)
  })
})

/** A game with a Git repository that tracks its files, in a new folder, with links resolved. */
async function repository(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-agent-worktrees-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const frogs = join(root, 'frogs')
  await mkdir(join(frogs, 'game'), { recursive: true })
  await writeFile(join(frogs, 'game', 'project.godot'), 'config_version=5\n')
  commitFolder(frogs)
  return frogs
}

describe.skipIf(git === undefined)('a game\'s Git repository', { timeout: 60_000 }, () => {
  it('leaves what the rule finds inside the game out of its versions, and nothing else', async () => {
    const frogs = await repository()
    await writeFile(join(frogs, '.git', 'info', 'exclude'), AGENT_WORKTREE_FOLDERS.join('\n'))
    const kept = ['worktrees/jump/player.gd', 'game/worktree.gd', '.github/worktrees.md', 'game/addons/worktrees/plugin.gd']
    const files = [...IN_REPOSITORY.map(folder => `${folder}/player.gd`), ...kept]
    for (const file of files) {
      await mkdir(dirname(join(frogs, file)), { recursive: true })
      await writeFile(join(frogs, file), '')
    }
    expect(runGit(frogs, 'ls-files', '--others', '--exclude-standard').trim().split('\n').sort()).toEqual([...kept].sort())
  })

  it('names the same folder of the main checkout for a folder in a worktree', async () => {
    const frogs = await repository()
    for (const folder of ['.claude/worktrees/jump', '../frogs-jump']) {
      const worktree = await addWorktree(frogs, join(frogs, folder))
      expect(await mainCheckoutOf(worktree)).toBe(frogs)
      expect(await mainCheckoutOf(join(worktree, 'game'))).toBe(join(frogs, 'game'))
      await mkdir(join(worktree, 'only-here'))
      expect(await mainCheckoutOf(join(worktree, 'only-here'))).toBeUndefined()
    }
  })

  it('names no folder for a main checkout, a folder outside Git, a worktree of a bare clone, and a submodule', async () => {
    const frogs = await repository()
    const root = dirname(frogs)
    runGit(root, 'clone', '--quiet', '--bare', 'frogs', 'frogs.git')
    const fromBare = await addWorktree(join(root, 'frogs.git'), join(root, 'from-bare'))
    runGit(root, 'init', '--quiet', 'studio')
    runGit(join(root, 'studio'), 'submodule', '--quiet', 'add', frogs, 'frogs')
    for (const folder of [frogs, join(frogs, 'game'), root, fromBare, join(root, 'studio', 'frogs')]) {
      expect(await mainCheckoutOf(folder)).toBeUndefined()
    }
  })
})
