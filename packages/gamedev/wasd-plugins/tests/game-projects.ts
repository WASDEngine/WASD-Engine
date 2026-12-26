/** Game projects as the Godot plugin finds them, for specs whose stand-in of that plugin or of the Host needs its look-up. */
import { resolveGodotProject, type GameProject } from '@deepseek-ai/dsh-godot'

/**
 * Find a Godot project.
 * @param workingDirectory - absolute folder that the requested one is relative to.
 * @param requested - project folder; undefined finds the nearest one in the working directory.
 * @param signal - cancellation.
 * @returns the project as `ctx.godot.gameProject` answers it.
 */
export async function findGodotProject(workingDirectory: string, requested: string | undefined, signal: AbortSignal): Promise<GameProject> {
  const { dir, name } = await resolveGodotProject(workingDirectory, requested, signal)
  return { engine: 'godot', dir, ...name === undefined ? {} : { name } }
}
