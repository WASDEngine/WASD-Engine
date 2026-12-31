/** Real Git repositories of games, with the worktrees that coding agents and people make of them. */
import { execFileSync } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { findSystemGit } from '@deepseek-ai/dsh-git-runtime'

const git = await findSystemGit()

/** Settings that a commit and a clone of a folder need on a computer whose Git has none. */
const SETTINGS = ['-c', 'user.name=Kim', '-c', 'user.email=kim@example.com', '-c', 'protocol.file.allow=always']

/**
 * Run the computer's Git in a folder.
 * @param folder - the folder.
 * @param args - the arguments after `git`.
 * @returns what it prints.
 */
export function runGit(folder: string, ...args: string[]): string {
  return execFileSync(git?.path ?? 'git', ['-C', folder, ...SETTINGS, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

/**
 * Make a folder a Git repository whose first commit holds its files.
 * @param folder - the folder.
 */
export function commitFolder(folder: string): void {
  runGit(folder, 'init', '--quiet')
  runGit(folder, 'add', '.')
  runGit(folder, 'commit', '--quiet', '--message=The game')
}

/**
 * Make a worktree of a repository, which holds the files of its last commit.
 * @param repository - the repository's main checkout.
 * @param worktree - the new folder.
 * @returns the folder, with links resolved.
 */
export async function addWorktree(repository: string, worktree: string): Promise<string> {
  runGit(repository, 'worktree', 'add', '--quiet', '--detach', worktree)
  return await realpath(worktree)
}
