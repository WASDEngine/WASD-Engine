/**
 * What a project may use with WASD Engine's own build of Unreal Engine, which has no compilers and only some of Epic's
 * plugins: no C++ code, only plugins of the build or of the project, and in a packaged game only plugins whose code the
 * build's game program holds. Unreal waits forever, instead of ending, at a plugin that is missing, so every editor,
 * game, and packaging of the build checks its project first.
 * @module @deepseek-ai/dsh-unreal/src/own-project
 */
import { basename, join } from 'node:path'
import { z } from 'zod'
import { TOOLS_NAME } from './developer-tools.ts'
import { engineRelease, type OwnBuild, type UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { listFolder, readUnrealText } from './files.ts'
import type { UnrealProject } from './project.ts'
import type { GameTarget } from './targets.ts'

/** A plugin that a project names, with the computers and programs that load it. */
const PluginReference = z.looseObject({
  Name: z.string(),
  Enabled: z.boolean().default(true),
  Optional: z.boolean().default(false),
  PlatformAllowList: z.array(z.string()).default([]),
  PlatformDenyList: z.array(z.string()).default([]),
  SupportedTargetPlatforms: z.array(z.string()).default([]),
  HasExplicitPlatforms: z.boolean().default(false),
  TargetAllowList: z.array(z.string()).default([]),
  TargetDenyList: z.array(z.string()).default([]),
})

type PluginReference = z.infer<typeof PluginReference>

/** The parts of a `.uproject` or `.uplugin` file that these checks read. */
const Descriptor = z.looseObject({
  Modules: z.array(z.looseObject({ Name: z.string() })).optional(),
  Plugins: z.array(PluginReference).default([]),
})

/** Folders of a project's plugins that hold no plugin of their own. */
const SKIPPED = new Set(['Binaries', 'Content', 'Intermediate', 'Resources', 'Saved', 'Source'])

/** How deep below `Plugins` a project's plugin may lie. */
const PLUGIN_DEPTH = 4

/**
 * Read a file that Unreal's tools wrote, which may be UTF-16 and hold commas before a closing bracket.
 * @param path - absolute `.uproject` or `.uplugin` file.
 * @returns the parts that the checks read.
 * @throws {UnrealError} `UNREAL_PROJECT` for a file that is not such JSON.
 */
async function readDescriptor(path: string): Promise<z.infer<typeof Descriptor>> {
  const text = (await readUnrealText(path)).text.replace(/,(\s*[}\]])/gu, '$1')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new UnrealError(`${path} is not valid JSON.`, UNREAL_ERROR.project, { cause: error })
  }
  const parsed = Descriptor.safeParse(value)
  if (!parsed.success) throw new UnrealError(`${path} is not a valid Unreal file: ${z.prettifyError(parsed.error)}`, UNREAL_ERROR.project)
  return parsed.data
}

/** The project's own plugins, by name, each with whether it has C++ modules. */
async function projectPlugins(folder: string, depth = 0): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>()
  for (const entry of await listFolder(folder)) {
    const path = join(folder, entry.name)
    if (entry.isFile() && entry.name.endsWith('.uplugin')) found.set(basename(entry.name, '.uplugin'), ((await readDescriptor(path)).Modules?.length ?? 0) > 0)
    else if (entry.isDirectory() && depth < PLUGIN_DEPTH && !SKIPPED.has(entry.name)) {
      for (const [name, code] of await projectPlugins(path, depth + 1)) found.set(name, code)
    }
  }
  return found
}

/**
 * Whether a project has C++ code: modules of its own, or of one of its plugins, as a project made with Blueprints may have.
 * @param project - the project.
 * @returns whether it does.
 * @throws {UnrealError} `UNREAL_PROJECT` for a project or plugin file that is not valid.
 */
export async function projectHasCode(project: UnrealProject): Promise<boolean> {
  if (((await readDescriptor(project.file)).Modules?.length ?? 0) > 0) return true
  return [...(await projectPlugins(join(project.dir, 'Plugins'))).values()].includes(true)
}

/** Whether a plugin that a project names is one for a kind of program, on the systems that load it. */
function isFor(entry: PluginReference, program: 'Editor' | 'Game'): boolean {
  const { TargetAllowList: programs } = entry
  return (programs.length === 0 || programs.includes(program)) && !entry.TargetDenyList.includes(program)
}

/**
 * Whether a kind of program on a system loads a plugin that a project names: its lists of systems and of kinds of
 * programs leave that one in.
 */
function loads(entry: PluginReference, system: string, program: 'Editor' | 'Game'): boolean {
  const allows = (systems: readonly string[]): boolean => systems.includes(system) || (systems.length === 0 && !entry.HasExplicitPlatforms)
  // An editor also loads a plugin that supports only other systems, since it cooks games for them.
  return isFor(entry, program) && (program === 'Editor' || allows(entry.SupportedTargetPlatforms))
    && allows(entry.PlatformAllowList) && !entry.PlatformDenyList.includes(system)
}

/** Whether a plugin of the build has code that a game program lacks. */
function lacksCode(own: OwnBuild, gamePlugins: ReadonlySet<string>, name: string): boolean {
  return own.runtimePlugins.has(name) && !gamePlugins.has(name)
}

/**
 * Whether a new project keeps a plugin that Epic's template names. It leaves out one that games load on some system
 * although the build's game program lacks its code, since no game of the project could be packaged for that system.
 * @param own - what the build holds.
 * @param entry - the plugin's entry in the template's project file.
 * @returns whether it does.
 */
export function keepsTemplatePlugin(own: OwnBuild, entry: object): boolean {
  const plugin = PluginReference.parse(entry)
  return !isFor(plugin, 'Game') || !lacksCode(own, own.gamePlugins, plugin.Name)
}

/**
 * What the user does for a game that needs C++ or a plugin that the managed build lacks: use Epic's own engine.
 * @param engine - the managed build.
 * @returns the steps, which end with the lines for the profile's patch file.
 */
export function externalEngineSteps(engine: UnrealEngine): string {
  const release = engineRelease(engine)
  return `have the user switch WASD Engine to Unreal Engine ${release} from Epic Games: they install it and ${TOOLS_NAME[engine.platform.developerTools.need]}, `
    + 'add these lines, with the folder of their engine, to the file cordis.patch.yml in .wasdengine/profiles/desktop in their home folder, and restart WASD Engine:\n'
    + `- id: unreal\n  config:\n    dataRoot: !!js dshHomePath('unreal')\n    engineRoot: '${join(engine.platform.installFolder, `UE_${release}`)}'`
}

/**
 * What a project is checked for: `edit` for the editor and the Game tab, and `package` for a packaged game, whose program
 * holds less, with the plugins whose code the game program of the target's system holds.
 */
export type OwnBuildUse =
  | { readonly for: 'edit' }
  | { readonly for: 'package'; readonly target: GameTarget; readonly gamePlugins: ReadonlySet<string> }

/**
 * Refuse a project that needs more than WASD Engine's own build of Unreal Engine has, before Unreal starts for it.
 * @param engine - the build.
 * @param own - what it holds.
 * @param project - the project.
 * @param use - what the project is checked for.
 * @throws {UnrealError} `UNREAL_PROJECT` that names what the project needs and what the user can do, and
 *   `GAME_EXPORT_UNAVAILABLE` for a plugin that only the game program of another system than the computer's lacks.
 */
export async function checkOwnBuildProject(engine: UnrealEngine, own: OwnBuild, project: UnrealProject, use: OwnBuildUse): Promise<void> {
  const descriptor = await readDescriptor(project.file)
  const plugins = await projectPlugins(join(project.dir, 'Plugins'))
  const file = basename(project.file)
  if (project.editorTarget !== undefined || (descriptor.Modules?.length ?? 0) > 0 || [...plugins.values()].includes(true)) {
    throw new UnrealError(`${project.name} has C++ code, which WASD Engine's own build of Unreal Engine cannot compile, since it comes without compilers. `
      + `Make the game with Blueprints alone, or ${externalEngineSteps(engine)}`, UNREAL_ERROR.project)
  }
  if (descriptor.Modules !== undefined && use.for === 'package') {
    throw new UnrealError(`${file} holds an empty "Modules" list, which makes Unreal's packaging look for C++ code. Remove that list from it.`, UNREAL_ERROR.project)
  }
  for (const entry of descriptor.Plugins) {
    if (!entry.Enabled || entry.Optional || plugins.has(entry.Name)) continue
    if (loads(entry, engine.platform.name, 'Editor') && !own.plugins.has(entry.Name)) {
      throw new UnrealError(`${file} turns on the plugin ${entry.Name}, which WASD Engine's own build of Unreal Engine does not have. `
        + `Turn it off in the project's plugin list, or ${externalEngineSteps(engine)}`, UNREAL_ERROR.project)
    }
    if (use.for === 'package' && loads(entry, use.target.name, 'Game') && lacksCode(own, use.gamePlugins, entry.Name)) {
      const { name, title } = use.target
      const missing = `${file} turns on the plugin ${entry.Name}, whose code is not in the games that WASD Engine's own build of Unreal Engine packages`
      // An engine from Epic Games would package for the computer's own system alone.
      throw name === engine.platform.name
        ? new UnrealError(`${missing}. Turn it off to package the game, or ${externalEngineSteps(engine)}`, UNREAL_ERROR.project)
        : new UnrealError(`${missing} for ${title}. Turn it off to package the game for ${title}.`, UNREAL_ERROR.export)
    }
  }
}
