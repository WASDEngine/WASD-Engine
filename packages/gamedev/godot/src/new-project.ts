/**
 * The first `project.godot` of a new game, for a plugin that needs the project before the agent wrote it, such as the
 * installation of an add-on. It holds the settings that the MCP server's instructions name for a new game
 * (`newProject` in `mcp.ts`), with the 3D renderer, and no main scene.
 */
import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { godotString } from './project.ts'

/** A Godot project that {@link createGodotProject} started. */
export interface NewGodotProject {
  /** The `project.godot` text. */
  readonly text: string
  /** Its settings in a few words for the agent, such as `Godot 4.8, Forward+ rendering, and Jolt Physics`. */
  readonly settings: string
}

/**
 * The `project.godot` of a new game.
 * @param name - the game's name.
 * @param release - the Godot release that the tools run; undefined leaves it out of the features.
 * @returns the text and its settings in a few words.
 */
export function newGodotProject(name: string, release: string | undefined): NewGodotProject {
  const features = [...release === undefined ? [] : [release], 'Forward Plus']
  return {
    text: `config_version=5

[application]

config/name=${godotString(name)}
config/features=PackedStringArray(${features.map(godotString).join(', ')})

[display]

window/size/viewport_width=1280
window/size/viewport_height=720
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"

[physics]

3d/physics_engine="Jolt Physics"

[rendering]

renderer/rendering_method="forward_plus"
limits/opengl/max_renderable_lights=128
`,
    settings: `${release === undefined ? '' : `Godot ${release}, `}Forward+ rendering, Jolt Physics, and a 1280 x 720 window`,
  }
}

/**
 * Start a Godot project in a folder: write its `project.godot`, named for the folder.
 * @param dir - absolute existing folder.
 * @param release - the Godot release that the tools run, when known.
 * @returns the new project; undefined when the folder has a `project.godot`, which stays as it is.
 * @throws when the file cannot be written.
 */
export async function createGodotProject(dir: string, release: string | undefined): Promise<NewGodotProject | undefined> {
  const project = newGodotProject(basename(dir), release)
  try {
    await writeFile(join(dir, 'project.godot'), project.text, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined
    throw error
  }
  return project
}
