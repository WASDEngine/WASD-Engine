/**
 * What a project may use with WASD Engine's own build of Unreal Engine, which has no compilers and only some of Epic's
 * plugins: no C++ code, only plugins of the build or of the project, and in a packaged game only plugins whose code the
 * build's game program holds. Unreal ends as it starts at a plugin or a module that is missing, on a Mac at times only at
 * the deadline of the start, so every editor, game, and packaging checks its project first.
 * @module @deepseek-ai/dsh-unreal/src/own-project
 */
import { basename, join } from 'node:path'
import { engineRelease, type OwnBuild, type UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { listFolder } from './files.ts'
import type { UnrealPlatform } from './platform.ts'
import {
  hasCode, holds, isFor, lookThrough, pluginId, PluginReference, readProjectPlugins, turnedOnByPlugin, turnedOnByProject, turnedOnInEditor,
  type ProjectPlugins, type TurnedOn,
} from './project-plugins.ts'
import { resolveProject, type UnrealProject } from './project.ts'
import type { GameTarget } from './targets.ts'

/** A file that declares a program of the project's own, which Unreal's packaging would compile. */
const TARGET_FILE = /\.Target\.cs$/iu

/** Such a file for the project's own editor, as Unreal names it. */
const EDITOR_TARGET_FILE = /Editor\.Target\.cs$/iu

/** The files below `Source` for which Unreal's packaging takes a project for one with a program of its own. */
const CODE_FILE = /\.(?:cpp|h)$/iu

/** Epic's plugin that reads racing wheels and other controllers on Windows through Microsoft's GameInput. */
export const GAME_INPUT = 'GameInputWindows'

const list = new Intl.ListFormat('en', { type: 'conjunction' })

/** The names of plugins, each once. */
function namesOf(plugins: readonly TurnedOn[]): string {
  return list.format(new Set(plugins.map(({ reference }) => reference.Name)))
}

/** What uses plugins: `Race uses the plugin Water`, or `Race's plugin Doors uses the plugins Glass and Hinges`. */
function whatUses(plugins: readonly TurnedOn[], project: UnrealProject): string {
  return list.format([...Map.groupBy(plugins, ({ file }) => file)].map(([file, its]) => {
    const user = file === project.file ? project.name : `${project.name}'s plugin ${basename(file, '.uplugin')}`
    return `${user} uses the plugin${new Set(its.map(({ reference }) => reference.Name)).size === 1 ? '' : 's'} ${namesOf(its)}`
  }))
}

/** How to turn plugins off, each in the file that turns it on. */
function turnOff(plugins: readonly TurnedOn[], project: UnrealProject): string {
  const places = [...Map.groupBy(plugins, ({ file }) => file)].map(([file, its]) => `${namesOf(its)} off in ${file === project.file ? basename(file) : file}`)
  return `Turn ${list.format(places)}, with "Enabled": false in the file's "Plugins" list`
}

/** Whether a plugin of the build has code that a game program lacks. */
function lacksCode(own: OwnBuild, gamePlugins: ReadonlySet<string>, name: string): boolean {
  return holds(own.runtimePlugins, name) && !holds(gamePlugins, name)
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
 * Say which C++ code a project's editor would load, of its own or of a plugin that is on, and undefined for none. The
 * declaration of a game's program alone does not count, since no editor reads it.
 */
async function codeProblem(project: UnrealProject, plugins: ProjectPlugins, system: string): Promise<string | undefined> {
  const source = join(project.dir, 'Source')
  const named = (plugins.descriptor.Modules?.length ?? 0) > 0
  if (named || (await listFolder(source)).some(({ name }) => EDITOR_TARGET_FILE.test(name))) {
    return `${project.name} has C++ code of its own, in ${named ? `the "Modules" list of ${basename(project.file)}` : source}, which WASD Engine's `
      + 'build of Unreal Engine cannot compile, since it comes without compilers. WASD Engine runs only Unreal projects made with Blueprints alone, such as '
      + 'those that unreal_project creates.'
  }
  const coded = turnedOnInEditor(project, plugins, system).filter(({ reference }) => {
    const plugin = plugins.own.get(pluginId(reference.Name))
    return plugin !== undefined && hasCode(plugin, system, 'Editor')
  })
  if (coded.length === 0) return undefined
  return `${whatUses(coded, project)} with C++ code, which WASD Engine's build of Unreal Engine cannot compile, since it comes without `
    + `compilers. ${turnOff(coded, project)}.`
}

/** Refuse a project whose editor would load C++ code. */
async function checkCode(project: UnrealProject, plugins: ProjectPlugins, system: string): Promise<void> {
  const problem = await codeProblem(project, plugins, system)
  if (problem !== undefined) throw new UnrealError(problem, UNREAL_ERROR.project)
}

/**
 * Refuse a project with C++ code that an editor on this computer would load, the part of {@link checkOwnBuildProject} that
 * reads nothing of the build. With it a user whose project cannot run hears so before the license and the download.
 * @param platform - Unreal on this computer.
 * @param project - the project.
 * @param signal - cancellation.
 * @throws {UnrealError} `UNREAL_PROJECT` that names the code and, for a plugin's, how to turn the plugin off.
 */
export async function refuseCode(platform: Pick<UnrealPlatform, 'name'>, project: UnrealProject, signal: AbortSignal): Promise<void> {
  await checkCode(project, await readProjectPlugins(project, signal), platform.name)
}

/**
 * Tell whether {@link refuseCode} refuses the project in a folder.
 * @param platform - Unreal on this computer.
 * @param dir - the folder that holds the project's file.
 * @param signal - cancellation.
 * @returns whether it does; false also while the project's files cannot be read, which the start of its game reports.
 */
export async function hasRefusedCode(platform: Pick<UnrealPlatform, 'name'>, dir: string, signal: AbortSignal): Promise<boolean> {
  const look = async (): Promise<boolean> => {
    const project = await resolveProject(dir, undefined, signal)
    return await codeProblem(project, await readProjectPlugins(project, signal), platform.name) !== undefined
  }
  return await look().catch((_unread: unknown) => false)
}

/** Refuse a project whose editor would turn on a plugin that neither the build nor the project has. */
function checkMissing(engine: UnrealEngine, project: UnrealProject, plugins: ProjectPlugins): void {
  const missing = turnedOnInEditor(project, plugins, engine.platform.name).filter(({ reference: { Name: name, Optional: optional } }) => (
    !optional && !plugins.own.has(pluginId(name)) && !holds(engine.own.plugins, name)))
  if (missing.length === 0) return
  const broken = missing.filter(({ reference }) => plugins.unreadable.has(pluginId(reference.Name)))
  if (broken.length > 0) {
    const reasons = new Set(broken.map(({ reference }) => plugins.unreadable.get(pluginId(reference.Name))))
    throw new UnrealError(`${whatUses(broken, project)}, which Unreal leaves out: ${[...reasons].join(' ')} Repair the file, or turn the plugin off.`, UNREAL_ERROR.project)
  }
  const { fab = [], other = [] } = Object.groupBy(missing, ({ reference }) => reference.MarketplaceURL === '' ? 'other' : 'fab')
  throw new UnrealError([
    `${whatUses(missing, project)}, which WASD Engine's build of Unreal Engine does not have.`,
    ...other.length === 0 ? [] : [
      `${turnOff(other, project)}, or, for a plugin that holds only content, copy its folder into the project's Plugins folder, which keeps what the project uses of it.`,
    ],
    ...fab.length === 0 ? [] : [
      `For a plugin from Fab (${namesOf(fab)}), copy its folder from Engine/Plugins/Marketplace of Epic's Unreal Engine ${engineRelease(engine)} into the project's `
      + 'Plugins folder: turned off, it takes the content away that the project uses of it.',
    ],
  ].join(' '), UNREAL_ERROR.project)
}

/**
 * What a project is checked for: `edit` for the editor and the Game tab, and `package` for a packaged game, whose program
 * holds less, with the plugins whose code the game program of the target's system holds.
 */
export type OwnBuildUse =
  | { readonly for: 'edit' }
  | { readonly for: 'package'; readonly target: GameTarget; readonly gamePlugins: ReadonlySet<string> }

/** Refuse a project whose files Unreal's packaging misreads, for whatever system it packages. */
async function checkPackaging(project: UnrealProject, plugins: ProjectPlugins, system: string, signal: AbortSignal): Promise<void> {
  const file = basename(project.file)
  if (plugins.descriptor.Modules !== undefined) {
    throw new UnrealError(`${file} holds an empty "Modules" list, which makes Unreal's packaging look for C++ code. Remove that list from it.`, UNREAL_ERROR.project)
  }
  const source = join(project.dir, 'Source')
  let code = (await listFolder(source)).some(({ name }) => TARGET_FILE.test(name))
  await lookThrough(source, signal, (_folder, entries) => {
    code ||= entries.some(({ name }) => CODE_FILE.test(name))
    return code ? [] : entries
  })
  if (code) {
    throw new UnrealError(`${project.name} has C++ code in ${source}, for which Unreal's packaging looks for a program of the project's own. WASD Engine's build of `
      + 'Unreal Engine cannot compile one, since it comes without compilers. Move that folder out of the project to package the game.', UNREAL_ERROR.project)
  }
  if (plugins.unreadable.size > 0) {
    throw new UnrealError(`Unreal's packaging reads the files of all plugins in the project, also of those that are off: ${[...plugins.unreadable.values()].join(' ')} `
      + 'Repair the file, or move the plugin\'s folder out of the project.', UNREAL_ERROR.project)
  }
  // Unreal packages the project by a link to its folder, and nothing of what lies beside the folder lies beside the link.
  const [beside] = turnedOnInEditor(project, plugins, system).flatMap(({ reference }) => {
    const plugin = plugins.own.get(pluginId(reference.Name))
    return plugin?.beside === undefined ? [] : [{ name: plugin.name, folder: plugin.beside }]
  })
  if (beside !== undefined) {
    throw new UnrealError(`Unreal's packaging does not find the plugin ${beside.name} in ${beside.folder}. Name that folder by its full path in the `
      + `"AdditionalPluginDirectories" list of ${file}, or move the plugin into the project's Plugins folder.`, UNREAL_ERROR.project)
  }
}

/**
 * Find the plugins that keep a packaged game from starting: `lacking` ones, whose code the game program does not hold, and
 * `unlisted` ones, which only another plugin of the project names, while Unreal's packaging takes into the game what the
 * project turns on itself.
 */
function gamePluginProblems(
  own: OwnBuild, project: UnrealProject, plugins: ProjectPlugins, { target, gamePlugins }: Extract<OwnBuildUse, { for: 'package' }>,
): { readonly lacking: readonly TurnedOn[]; readonly unlisted: readonly TurnedOn[] } {
  const lacking: TurnedOn[] = []
  const unlisted: TurnedOn[] = []
  const on = turnedOnByProject(project, plugins, target.name, 'Game')
  const staged = on.map(({ reference }) => reference.Name)
  // A plugin of the build that holds no code for games comes into one like the project's own.
  const hasNoCode = (name: string): boolean => holds(own.plugins, name) && !holds(own.runtimePlugins, name)
  for (const entry of on) {
    const { Name: name, Optional: optional } = entry.reference
    const plugin = plugins.own.get(pluginId(name))
    if (plugin === undefined ? !holds(gamePlugins, name) && !hasNoCode(name) : hasCode(plugin, target.name, 'Game')) {
      // A game goes on without an optional plugin that is missing or whose code its program does not hold.
      if (!optional) lacking.push(entry)
    } else if (plugin !== undefined) {
      const needs = turnedOnByPlugin(plugin, plugins, target.name, 'Game')
        .filter(({ reference }) => !reference.Optional && !holds(gamePlugins, reference.Name) && !holds(staged, reference.Name))
      for (const need of needs) {
        const { Name: needed } = need.reference
        const comes = plugins.own.has(pluginId(needed)) || hasNoCode(needed)
        const problems = comes ? unlisted : lacking
        problems.push(need)
      }
    }
  }
  return { lacking, unlisted }
}

/** Refuse a project whose packaged game would end as it starts, over plugins that it does not hold. */
function checkGamePlugins(engine: UnrealEngine, project: UnrealProject, plugins: ProjectPlugins, use: Extract<OwnBuildUse, { for: 'package' }>): void {
  const { name, title } = use.target
  const { lacking, unlisted } = gamePluginProblems(engine.own, project, plugins, use)
  if (lacking.length === 0 && unlisted.length === 0) return
  // A release goes on without another system that the game cannot be packaged for, but not without the computer's own.
  const isNative = name === engine.platform.name
  const forSystem = isNative ? '' : ` for ${title}`
  const file = basename(project.file)
  throw new UnrealError([
    ...lacking.length === 0 ? [] : [
      `${whatUses(lacking, project)}, whose code is not in the games that WASD Engine's build of Unreal Engine packages${forSystem}.`,
      `${turnOff(lacking, project)}, to package the game${forSystem}.`,
    ],
    ...holds(lacking.map(({ reference }) => reference.Name), GAME_INPUT)
      ? ['Also set IncludeRedistFiles=False in the section [GameInput] of Config/DefaultEngine.ini, or the game still installs GameInput on the player\'s computer.']
      : [],
    ...unlisted.length === 0 ? [] : [
      `${whatUses(unlisted, project)}, which Unreal's packaging takes into the game only if ${file} turns on the same.`,
      `Add an entry with "Enabled": true to the "Plugins" list of ${file} for ${namesOf(unlisted)}.`,
    ],
  ].join(' '), isNative ? UNREAL_ERROR.project : UNREAL_ERROR.export)
}

/**
 * Refuse a project that needs more than WASD Engine's own build of Unreal Engine has, before Unreal starts for it.
 * @param engine - the build.
 * @param project - the project.
 * @param use - what the project is checked for.
 * @param signal - cancellation.
 * @throws {UnrealError} `UNREAL_PROJECT` that names what the project needs and what the user can do, and
 *   `GAME_EXPORT_UNAVAILABLE` for a plugin that only the game program of another system than the computer's lacks.
 */
export async function checkOwnBuildProject(
  engine: UnrealEngine, project: UnrealProject, use: OwnBuildUse, signal: AbortSignal,
): Promise<void> {
  const system = engine.platform.name
  const plugins = await readProjectPlugins(project, signal)
  await checkCode(project, plugins, system)
  checkMissing(engine, project, plugins)
  if (use.for === 'edit') return
  await checkPackaging(project, plugins, system, signal)
  checkGamePlugins(engine, project, plugins, use)
}
