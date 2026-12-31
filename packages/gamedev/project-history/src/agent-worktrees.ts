/**
 * The worktrees that coding agents make of a game: a checkout of its Git repository for a task of its own, which the agent
 * deletes once the work is in the game's folder. One is no game of its own, so it keeps no versions and is never backed up,
 * and work in it counts as work on the game that it was made from. Each agent keeps its worktrees below a folder named
 * `worktrees` or `worktree` in a hidden folder of the repository or of the home folder, so their paths tell them from the
 * worktrees that people make beside a game, which are games like every other copy.
 */
import { lstat, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { gitFolderOf } from './store.ts'

/**
 * A path below a folder of worktrees that is hidden or lies in a hidden folder, such as `.claude/worktrees/`,
 * `.agents/worktrees/`, `~/.codex/worktrees/`, and `.worktrees/`. Windows hides `AppData`, where programs keep their files.
 */
const AGENT_WORKTREE = /\/(?:(?:\.[^/]+|AppData)\/(?:[^/]+\/)*|\.)worktrees?\//u

/**
 * Git exclude patterns of the folders of worktrees that agents keep inside a game, by the rule of {@link inAgentWorktree}:
 * versions of the game leave them out, also where versions of an earlier release hold them.
 */
export const AGENT_WORKTREE_FOLDERS: readonly string[] = ['worktrees', 'worktree'].flatMap(name => [`**/.*/**/${name}/`, `.${name}/`])

/**
 * Whether a folder is a coding agent's worktree or inside one, by its path.
 * @param directory - an absolute folder, with links resolved.
 * @returns whether it is.
 */
export function inAgentWorktree(directory: string): boolean {
  return AGENT_WORKTREE.test(directory.split(sep).join('/'))
}

/**
 * The work tree of a Git repository that a folder is in: the folder, or the nearest one above it, that holds `.git`.
 * @param directory - an absolute folder.
 * @returns the work tree's folder, or undefined when no repository holds the folder.
 */
export async function workTreeOf(directory: string): Promise<string | undefined> {
  for (let folder = directory; ; folder = dirname(folder)) {
    if (await lstat(join(folder, '.git')).then(() => true, () => false)) return folder
    if (dirname(folder) === folder) return undefined
  }
}

/**
 * The folder that a folder in a worktree is a checkout of: the same folder in the main checkout of the repository.
 * @param directory - an absolute folder, with links resolved.
 * @returns the folder, or undefined when no worktree of a repository holds `directory`, when the repository has no main
 *   checkout, as a bare one, and when that checkout has no such folder.
 */
export async function mainCheckoutOf(directory: string): Promise<string | undefined> {
  const workTree = await workTreeOf(directory)
  const repository = workTree === undefined ? undefined : await gitFolderOf(workTree)
  // A main checkout holds its repository as `.git`. The repositories of a bare clone and of a submodule have other names.
  if (workTree === undefined || repository === undefined || basename(repository) !== '.git') return undefined
  const checkout = dirname(repository)
  if (checkout === workTree) return undefined
  const folder = join(checkout, relative(workTree, directory))
  return await stat(folder).then(info => info.isDirectory(), () => false) ? folder : undefined
}
