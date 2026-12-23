/**
 * Which files of an Unreal plugin Unreal's build tool makes again from the plugin's source, so that a version need not
 * hold them. Many plugins come built, with a part of their source or none, and no build brings back their libraries or
 * those of other vendors. In doubt a file is part of the plugin: one too many takes space, and a missing one breaks it.
 */
import { z } from 'zod'

/** A file and its path as the project's file system compares it. */
interface ListedFile {
  readonly path: string
  readonly key: string
}

/** Gives the bytes of a file, or undefined when it cannot be read. */
type ReadFile = (path: string) => Promise<Uint8Array | undefined>

/** The files that {@link rebuiltPlugins} looks at, as the ends of their names. */
export const PLUGIN_FILES = ['.uplugin', '.build.cs', '.cpp', '.cc', '.cxx', '.mm'] as const

/**
 * What the names of the files start with that the build tool writes for a plugin's modules, in the folder of each
 * platform in the plugin's `Binaries` folder: `Win64/UnrealEditor-Tool.dll`, `Mac/libUnrealEditor-Tool.dylib`,
 * `Mac/UnrealEditor.modules`. Another file there, such as `Win64/sound.dll`, came with the plugin.
 */
const BUILD_NAMES = ['UnrealEditor', 'libUnrealEditor'] as const

/**
 * The letters that no platform's folder in `Binaries` starts with: Unreal Editor runs on none with a T, and plugins
 * bring the libraries of other vendors in `ThirdParty`.
 */
const NO_PLATFORM = 'Tt'

const BUILD_PATH = new RegExp(`^((?:.*/)?Binaries/)[^${NO_PLATFORM}/][^/]*/(?:${BUILD_NAMES.join('|')})`, 'isu')

/** The part of a `.uplugin` file that names the plugin's modules. */
const PluginDescription = z.object({ Modules: z.array(z.object({ Name: z.string() })) })

/**
 * The `Binaries` folder that a file lies in under a name that the build tool gives.
 * @param path - the file's path, with `/` separators.
 * @returns the folder's path, ending with `/`, or undefined for any other file.
 */
export function buildsFolderOf(path: string): string | undefined {
  return BUILD_PATH.exec(path)?.[1]
}

/**
 * The Git exclude patterns of the files for which {@link buildsFolderOf} gives one folder.
 * @param folder - the folder's path as a pattern that matches only it, starting and ending with `/`.
 * @returns the patterns.
 */
export function buildPatterns(folder: string): string[] {
  return BUILD_NAMES.map(name => `${folder}[!${NO_PLATFORM}]*/${name}*`)
}

/**
 * Tell for each plugin whether the build tool makes all of its modules again. It does when the plugin's `Source` folder
 * holds the `.Build.cs` file and the code of every module that its `.uplugin` file names, unless a file says that the
 * plugin came built: the `.uplugin` file with `"Installed": true`, or a `.Build.cs` file with `bUsePrecompiled`.
 * @param paths - the project's files, with `/` separators, of which those that end with one of {@link PLUGIN_FILES} count.
 * @param read - reads one of them.
 * @param fold - gives a path as the project's file system compares it.
 * @param among - the `Binaries` folders to tell about, folded and ending with `/`; all when omitted.
 * @returns whether it does, by the path of the `Binaries` folder beside each `.uplugin` file that can be read, which ends
 * with `/`.
 */
export async function rebuiltPlugins(
  paths: readonly string[], read: ReadFile, fold: (path: string) => string, among?: ReadonlySet<string>,
): Promise<Map<string, boolean>> {
  const rebuilt = new Map<string, boolean>()
  const files = paths.map(path => ({ path, key: fold(path) }))
  for (const { path } of files) {
    if (!/\.uplugin$/iu.test(path)) continue
    const binaries = `${folderOf(path)}Binaries/`
    if (among?.has(fold(binaries)) === false) continue
    const description = await read(path)
    if (description === undefined) continue
    const source = fold(`${folderOf(path)}Source/`)
    const modules = moduleNames(textOf(description)).map(fold)
    rebuilt.set(binaries, await buildsAll(modules, files.filter(file => file.key.startsWith(source)), read))
  }
  return rebuilt
}

/** Whether the files of a `Source` folder build each of some modules, of which there is at least one, by their folded names. */
async function buildsAll(modules: readonly string[], sources: readonly ListedFile[], read: ReadFile): Promise<boolean> {
  if (modules.length === 0) return false
  const missing = new Set(modules)
  for (const { path, key } of sources) {
    if (!/\.build\.cs$/iu.test(path)) continue
    const rules = await read(path)
    if (rules === undefined || /\bbUsePrecompiled\s*=(?!=|\s*false\b)/u.test(textOf(rules))) return false
    // All code below the folder of a module's `.Build.cs` file is the module's.
    const folder = folderOf(key)
    const hasCode = sources.some(file => file.key.startsWith(folder) && /\.(?:cpp|cc|cxx|mm)$/iu.test(file.path))
    if (hasCode) missing.delete(key.slice(folder.length, -'.build.cs'.length))
  }
  return missing.size === 0
}

/** The names of a plugin's modules by its `.uplugin` file; none when it came built or the file cannot be understood. */
function moduleNames(description: string): string[] {
  if (/"Installed"\s*:(?!\s*false\b)/iu.test(description)) return []
  try {
    // Unreal Engine accepts a comma before a closing bracket, which some of its own plugins have.
    return PluginDescription.parse(JSON.parse(description.replace(/,(?=\s*[}\]])/gu, ''))).Modules.map(module => module.Name)
  } catch {
    // A SyntaxError or a ZodError: nothing tells what builds the plugin, so its files stay part of it.
    return []
  }
}

/** The text of a file that Unreal Editor or an editor of code wrote; Unreal Editor writes UTF-16 for text that is not ASCII. */
function textOf(bytes: Uint8Array): string {
  return new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes)
}

/** The path of the folder that a file lies in, ending with `/`, or an empty text for the project folder. */
function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1)
}
