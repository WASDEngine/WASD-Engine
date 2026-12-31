/**
 * A project's content in folders with a system's name, such as `Content/Props/windows`, which an import of `windows.glb`
 * makes. Unreal takes what lies in such a folder for files of that system, and refuses to package a game for another one
 * with them unless a setting allows the folder.
 * @module @deepseek-ai/dsh-unreal/src/allowed-folders
 */
import { dirname, join, sep } from 'node:path'
import { exists } from './files.ts'
import { lookThrough, readProjectPlugins } from './project-plugins.ts'
import { pathBelow, type UnrealProject } from './project.ts'

/**
 * The names, in lower case, of folders whose files Unreal keeps from the players of every game, such as those that nobody
 * may hand on, as `RestrictedFolders.cs` in Unreal's source lists them.
 */
const WITHHELD: ReadonlySet<string> = new Set(['carefullyredist', 'epicinternal', 'limitedaccess', 'noredist', 'notforlicensees'])

/** Whether a folder of a project lies in one with a {@link WITHHELD} name, or holds one at any depth. */
async function isWithheld(project: UnrealProject, folder: string, signal: AbortSignal): Promise<boolean> {
  const some = (names: readonly string[]): boolean => names.some(name => WITHHELD.has(name.toLowerCase()))
  let found = some(pathBelow(project.dir, folder).split('/'))
  await lookThrough(folder, signal, (_folder, entries) => {
    found ||= some(entries.map(({ name }) => name))
    return found ? [] : entries
  })
  return found
}

/**
 * Allow a project's content in folders with a system's name, for one packaging and without a change to the project.
 * @param project - the project.
 * @param signal - cancellation.
 * @returns the options of Unreal's packaging. Each allows the whole `Content` folder of the project or of a plugin in it,
 *   where Unreal refuses nothing else than folders with a system's name and those with a {@link WITHHELD} one. For the sake
 *   of the latter, a `Content` folder with one gets no option.
 */
export async function allowedFolderOptions(project: UnrealProject, signal: AbortSignal): Promise<string[]> {
  const { own } = await readProjectPlugins(project, signal)
  const plugins = [...own.values()].map(({ file }) => dirname(file)).filter(folder => folder.startsWith(`${project.dir}${sep}`))
  const options: string[] = []
  for (const folder of [project.dir, ...plugins]) {
    const content = join(folder, 'Content')
    const path = pathBelow(project.dir, content)
    // Unreal splits the option at a comma, also at one between quotes, and then ends over the second part.
    if (path.includes(',') || !await exists(content, 'folder') || await isWithheld(project, content, signal)) continue
    // Unreal itself fills in the project's name, whatever characters it holds.
    options.push(`-ini:Game:[Staging]:+AllowedDirectories="$(ProjectName)/${path}"`)
  }
  return options
}
