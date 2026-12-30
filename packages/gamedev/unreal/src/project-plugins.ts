/**
 * The plugins of an Unreal project as Unreal sees them: which ones lie in the project's own folders, and which ones a kind
 * of program on a system turns on, as `PluginManager.cpp`, `PluginReferenceDescriptor.cpp`, and `ModuleDescriptor.cpp` in
 * Unreal's source decide it.
 * @module @deepseek-ai/dsh-unreal/src/project-plugins
 */
import type { Dirent } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { isNetworkPath } from '@deepseek-ai/dsh-game-mcp/kit'
import { z } from 'zod'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { listFolder, readUnrealText } from './files.ts'
import { ifReadable, throughLink, type UnrealProject } from './project.ts'

/** A kind of program that loads plugins: the editor, or the program of a packaged game. */
export type Program = 'Editor' | 'Game'

const Names = z.array(z.string())

/**
 * The lists that say on which systems and in which kinds of programs Unreal loads a plugin or a module. Unreal reads each one
 * by its name from Unreal Engine 4 where the new name is missing.
 */
const LIMITS = {
  PlatformAllowList: Names.optional(),
  WhitelistPlatforms: Names.optional(),
  PlatformDenyList: Names.optional(),
  BlacklistPlatforms: Names.optional(),
  HasExplicitPlatforms: z.boolean().default(false),
  TargetAllowList: Names.optional(),
  WhitelistTargets: Names.optional(),
  TargetDenyList: Names.optional(),
  BlacklistTargets: Names.optional(),
}

type Limits = z.infer<z.ZodObject<typeof LIMITS>>

/** An entry of a "Plugins" list, by which a project or a plugin turns a plugin on or off. */
export const PluginReference = z.looseObject({
  ...LIMITS,
  Name: z.string(),
  Enabled: z.boolean().default(true),
  Optional: z.boolean().default(false),
  SupportedTargetPlatforms: Names.default([]),
  /** The plugin's page in Epic's store, which the editor writes for a plugin from there. */
  MarketplaceURL: z.string().default(''),
})

/** An entry of a "Plugins" list. */
export type PluginReference = z.infer<typeof PluginReference>

/** A part of a project or a plugin that is C++ code. */
const Module = z.looseObject({ ...LIMITS, Name: z.string(), Type: z.string().default('Runtime') })

/** What this plugin reads of a `.uproject` file. */
const ProjectDescriptor = z.looseObject({
  Modules: z.array(Module).optional(),
  Plugins: z.array(PluginReference).default([]),
  AdditionalPluginDirectories: Names.default([]),
})

/** What this plugin reads of a `.uplugin` file. A project's own plugin is on unless a file turns it off. */
const PluginDescriptor = z.looseObject({
  EnabledByDefault: z.boolean().default(true),
  SupportedTargetPlatforms: Names.default([]),
  HasExplicitPlatforms: z.boolean().default(false),
  Modules: z.array(Module).default([]),
  Plugins: z.array(PluginReference).default([]),
})

type PluginDescriptor = z.infer<typeof PluginDescriptor>

/** The types of modules that an editor does not load. */
const OUTSIDE_EDITORS: ReadonlySet<string> = new Set(['CookedOnly', 'Program'])

/** The types of modules that a packaged game loads. */
const IN_GAMES: ReadonlySet<string> = new Set([
  'Runtime', 'RuntimeNoCommandlet', 'RuntimeAndProgram', 'CookedOnly', 'ServerOnly', 'ClientOnly', 'ClientOnlyNoCommandlet',
])

/** A plugin that lies in a folder of the project's. */
export interface OwnPlugin {
  /** Its name: that of its file without the extension. */
  readonly name: string
  /** Its absolute `.uplugin` file. */
  readonly file: string
  /** What the file says. */
  readonly descriptor: PluginDescriptor
  /** The folder outside the project that holds it, as the `.uproject` file names it from there; absent for every other plugin. */
  readonly beside?: string
}

/** A project's file, and the plugins in its folders. */
export interface ProjectPlugins {
  /** What the `.uproject` file says. */
  readonly descriptor: z.infer<typeof ProjectDescriptor>
  /** The project's own plugins, by {@link pluginId}. */
  readonly own: ReadonlyMap<string, OwnPlugin>
  /** Why the files of other plugins there cannot be read, by {@link pluginId}. An editor and a game go on without them. */
  readonly unreadable: ReadonlyMap<string, string>
}

/** A plugin that is on, as one entry names it. */
export interface TurnedOn {
  /** The entry; a plugin of the project's own that is on by default has none, and gets one here. */
  readonly reference: PluginReference
  /** The absolute file with the entry, or where one turns the plugin off: the `.uproject` file, or a plugin's `.uplugin` file. */
  readonly file: string
}

/**
 * What tells plugins apart: their names without the letter case, which Unreal ignores.
 * @param name - a plugin's name.
 * @returns the name in lower case.
 */
export function pluginId(name: string): string {
  return name.toLowerCase()
}

/**
 * Whether names hold one, in any letter case.
 * @param names - the names, such as those of a build's plugins.
 * @param name - the sought one.
 * @returns whether they do.
 */
export function holds(names: Iterable<string>, name: string): boolean {
  const id = pluginId(name)
  for (const one of names) if (pluginId(one) === id) return true
  return false
}

/**
 * Read a file that Unreal's tools wrote, which may be UTF-16 and hold commas before a closing bracket.
 * @throws {UnrealError} `UNREAL_PROJECT` for a file that is not such JSON.
 */
async function readDescriptor<Schema extends z.ZodType>(path: string, schema: Schema): Promise<z.output<Schema>> {
  const file = await ifReadable(readUnrealText(path))
  if (file === undefined) throw new UnrealError(`${path} cannot be read.`, UNREAL_ERROR.project)
  let value: unknown
  try {
    value = JSON.parse(file.text.replace(/,(\s*[}\]])/gu, '$1'))
  } catch (error) {
    throw new UnrealError(`${path} is not valid JSON.`, UNREAL_ERROR.project, { cause: error })
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new UnrealError(`${path} is not a valid Unreal file: ${z.prettifyError(parsed.error)}`, UNREAL_ERROR.project)
  return parsed.data
}

/**
 * Look through a folder and the folders below it. Links count as what they lead to, as for Unreal.
 * @param folder - absolute folder; none or an unreadable one has no entries.
 * @param signal - cancellation.
 * @param look - takes a folder and its entries, and returns the entries to look below.
 * @param holders - the real paths of the folders that hold the links which lead to the folder.
 */
export async function lookThrough(
  folder: string, signal: AbortSignal, look: (folder: string, entries: readonly Dirent[]) => readonly Dirent[],
  holders: readonly string[] = [],
): Promise<void> {
  const entries = await listFolder(folder)
  signal.throwIfAborted()
  for (const entry of look(folder, entries)) {
    const path = join(folder, entry.name)
    const isLink = entry.isSymbolicLink()
    const target = isLink ? await ifReadable(stat(path)) : entry
    if (target?.isDirectory() !== true) continue
    const through = isLink ? await throughLink(path, holders) : holders
    if (through !== undefined) await lookThrough(path, signal, look, through)
  }
}

/** The `.uplugin` files below a folder. What lies below a plugin's own folder is a part of that plugin, whatever it holds. */
async function pluginFiles(folder: string, signal: AbortSignal): Promise<string[]> {
  const files: string[] = []
  await lookThrough(folder, signal, (inside, entries) => {
    const file = entries.find(entry => entry.name.endsWith('.uplugin') && !entry.isDirectory())
    if (file === undefined) return entries.filter(({ name }) => name.toLowerCase() !== 'content')
    files.push(join(inside, file.name))
    return []
  })
  return files
}

/**
 * Read a project's file, and find the plugins in the folders where Unreal looks for a project's own ones: `Plugins`, `Mods`,
 * and those that the file names.
 * @param project - the project.
 * @param signal - cancellation.
 * @returns what they say.
 * @throws {UnrealError} `UNREAL_PROJECT` for a `.uproject` file that Unreal cannot read.
 */
export async function readProjectPlugins(project: UnrealProject, signal: AbortSignal): Promise<ProjectPlugins> {
  const descriptor = await readDescriptor(project.file, ProjectDescriptor)
  const own = new Map<string, OwnPlugin>()
  const unreadable = new Map<string, string>()
  for (const named of ['Plugins', 'Mods', ...descriptor.AdditionalPluginDirectories]) {
    // Opening a folder on another computer signs in to it with the user's name on Windows.
    if (isNetworkPath(named)) continue
    const folder = resolve(project.dir, named)
    const beside = isAbsolute(named) || folder.startsWith(`${project.dir}${sep}`) ? {} : { beside: named }
    for (const file of await pluginFiles(folder, signal)) {
      const name = basename(file, '.uplugin')
      const id = pluginId(name)
      if (own.has(id)) continue
      try {
        own.set(id, { name, file, descriptor: await readDescriptor(file, PluginDescriptor), ...beside })
      } catch (error) {
        if (!(error instanceof UnrealError)) throw error
        unreadable.set(id, error.message)
      }
    }
  }
  return { descriptor, own, unreadable }
}

/**
 * Whether a kind of program loads a plugin on some system.
 * @param limits - the lists of the plugin's entry.
 * @param program - the kind of program.
 * @returns whether the lists of kinds of programs leave it in.
 */
export function isFor(limits: Limits, program: Program): boolean {
  const programs = limits.TargetAllowList ?? limits.WhitelistTargets ?? []
  return (programs.length === 0 || holds(programs, program)) && !holds(limits.TargetDenyList ?? limits.BlacklistTargets ?? [], program)
}

/** Whether a list of systems includes one. An empty list includes all, unless the file says that its lists are explicit. */
function includes(systems: readonly string[], explicit: boolean, system: string): boolean {
  return systems.length === 0 ? !explicit : holds(systems, system)
}

/** Whether the lists of a plugin or a module leave a kind of program on a system in. */
function allows(limits: Limits, system: string, program: Program): boolean {
  return isFor(limits, program)
    && includes(limits.PlatformAllowList ?? limits.WhitelistPlatforms ?? [], limits.HasExplicitPlatforms, system)
    && !holds(limits.PlatformDenyList ?? limits.BlacklistPlatforms ?? [], system)
}

/** Whether a kind of program on a system turns on the plugin that an entry names, where it finds one. */
function turnsOn(reference: PluginReference, own: ProjectPlugins['own'], system: string, program: Program): boolean {
  if (!reference.Enabled || !allows(reference, system, program)) return false
  // An editor also turns on a plugin that supports only other systems, since it cooks games for them.
  if (program === 'Editor') return true
  const files = [reference, own.get(pluginId(reference.Name))?.descriptor]
  return files.every(file => file === undefined || includes(file.SupportedTargetPlatforms, file.HasExplicitPlatforms, system))
}

/**
 * The plugins that a project turns on itself: those that its file names, of which Unreal takes the first entry of each name,
 * and its own ones that are on by default.
 * @param project - the project.
 * @param plugins - its file and plugins.
 * @param system - Unreal's name of the system that the program runs on.
 * @param program - the kind of program.
 * @returns the plugins that this kind of program turns on there.
 */
export function turnedOnByProject(project: UnrealProject, plugins: ProjectPlugins, system: string, program: Program): TurnedOn[] {
  const first = new Map<string, PluginReference>()
  for (const reference of plugins.descriptor.Plugins) {
    const id = pluginId(reference.Name)
    if (!first.has(id)) first.set(id, reference)
  }
  for (const [id, { name, descriptor }] of plugins.own) {
    if (descriptor.EnabledByDefault && !first.has(id)) first.set(id, PluginReference.parse({ Name: name }))
  }
  return [...first.values()].filter(reference => turnsOn(reference, plugins.own, system, program))
    .map(reference => ({ reference, file: project.file }))
}

/**
 * The plugins that one of the project's own plugins turns on, which Unreal follows also where the project's file turns them off.
 * @param plugin - the project's own plugin.
 * @param plugins - the project's file and plugins.
 * @param system - Unreal's name of the system that the program runs on.
 * @param program - the kind of program.
 * @returns the plugins of its list that this kind of program turns on there.
 */
export function turnedOnByPlugin(plugin: OwnPlugin, plugins: ProjectPlugins, system: string, program: Program): TurnedOn[] {
  return plugin.descriptor.Plugins.filter(reference => turnsOn(reference, plugins.own, system, program))
    .map(reference => ({ reference, file: plugin.file }))
}

/**
 * The plugins that the editor turns on for a project: those that the project turns on itself, and those that its own plugins
 * need, however deep.
 * @param project - the project.
 * @param plugins - its file and plugins.
 * @param system - Unreal's name of the editor's system.
 * @returns the plugins, each once for every file that turns it on.
 */
export function turnedOnInEditor(project: UnrealProject, plugins: ProjectPlugins, system: string): TurnedOn[] {
  const on = turnedOnByProject(project, plugins, system, 'Editor')
  const followed = new Set<OwnPlugin>()
  // The list grows as it is read, until each of the project's own plugins in it was followed once.
  for (const { reference } of on) {
    const plugin = plugins.own.get(pluginId(reference.Name))
    if (plugin === undefined || followed.has(plugin)) continue
    followed.add(plugin)
    on.push(...turnedOnByPlugin(plugin, plugins, system, 'Editor'))
  }
  return on
}

/**
 * Whether a kind of program on a system loads C++ code of a plugin.
 * @param plugin - the plugin.
 * @param system - Unreal's name of the system.
 * @param program - the kind of program.
 * @returns whether one of the plugin's modules is for it.
 */
export function hasCode(plugin: OwnPlugin, system: string, program: Program): boolean {
  return plugin.descriptor.Modules.some(module => allows(module, system, program)
    && (program === 'Editor' ? !OUTSIDE_EDITORS.has(module.Type) : IN_GAMES.has(module.Type)))
}
