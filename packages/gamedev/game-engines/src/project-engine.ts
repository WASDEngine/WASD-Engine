/**
 * The engine that the user picked for a game project, kept in the project's hidden WASD Engine folder. Until the game
 * has files of its engine, this record is all that tells which engine the game is made with.
 * @module @deepseek-ai/dsh-game-engines/src/project-engine
 */
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import type { GameEngineId } from './types.ts'

/** Folder, inside a project, of the state WASD Engine keeps for it. */
const STATE_DIR = '.wasdengine'

/** The record's file in {@link STATE_DIR}. */
const ENGINE_FILE = 'engine.json'

/** A Session's Git worktree, which WASD Engine makes inside the project; the first group is the project folder. */
const WORKTREE = /^(.+)[\\/]\.agents[\\/]worktrees[\\/][^\\/]+[\\/]?$/

const EngineFileSchema = z.object({ format: z.literal(1), engine: z.enum(['godot', 'unreal']) })

/**
 * Read which engine the user picked for a project.
 * @param folder - absolute project folder, or the Git worktree of one of the project's Sessions, which lacks the
 *   project's record until a commit holds it.
 * @returns the engine, or undefined when the project has no record or one that names no engine known here.
 */
export async function readProjectEngine(folder: string): Promise<GameEngineId | undefined> {
  let record: unknown
  try {
    record = JSON.parse(await readFile(join(WORKTREE.exec(folder)?.[1] ?? folder, STATE_DIR, ENGINE_FILE), 'utf8'))
  } catch {
    // No record, or one that is no JSON: the project then has no pick, and the next pick replaces the file.
    return undefined
  }
  return EngineFileSchema.safeParse(record).data?.engine
}

/** The record of a project's folder as it is, or undefined where it has none or something else than a file. */
async function earlierRecord(file: string): Promise<string | undefined> {
  try {
    return (await lstat(file)).isFile() ? await readFile(file, 'utf8') : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Keep the engine that the user picked for a project, in place of an earlier pick.
 * @param projectDir - absolute folder of the project, which must exist.
 * @param engine - the engine.
 * @returns the undo, which puts back the record that the project held before, or deletes the new one where it held
 *   none; its folder stays.
 * @throws {Error} when the project's folder is gone or may not be written, and when its state folder is a link or a
 *   file, so that the record never lands outside the project.
 */
export async function writeProjectEngine(projectDir: string, engine: GameEngineId): Promise<() => Promise<void>> {
  const folder = join(projectDir, STATE_DIR)
  try {
    await mkdir(folder)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (!(await lstat(folder)).isDirectory()) throw new Error(`${folder} is not a folder.`)
  const file = join(folder, ENGINE_FILE)
  const earlier = await earlierRecord(file)
  await writeFileAtomic(file, `${JSON.stringify({ format: 1, engine })}\n`, { mode: 0o644 })
  return async () => {
    await (earlier === undefined ? rm(file, { force: true }) : writeFileAtomic(file, earlier, { mode: 0o644 }))
  }
}
