/**
 * Keep the tools that WASD Engine downloads out of the Desktop app (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes), so that its installer stays small. The Blender plugin downloads its runtime after the app's first start; the
 * Godot plugin downloads the LibGodot runtime and the Web export template after the user picks Godot; and the Unreal
 * plugin works with the Unreal Engine that the user installed, or downloads WASD Engine's own build of it once the user
 * accepted Epic's license. The plugin packages of a source checkout may hold such files in git-ignored folders, so
 * `prepare-dsh.ts` leaves the folders that {@link downloadedToolFolder} finds out of the tree it copies, and its
 * `runtime:downloaded-tools` step, which runs after every staging step, stops a build whose tree holds one, or holds
 * anywhere a file or folder that {@link downloadedToolPart} knows by its name as a part of one.
 *
 * `pnpm --filter @deepseek-ai/dsh-desktop exec tsx scripts/wasdengine-downloaded-tools.ts <folder>` checks the packaged
 * app in a folder, with the files inside its `app.asar`, as `.github/workflows/wasd-desktop-windows.yml` does after it
 * packages one.
 */
import { readdir } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { readAsar, type Node } from 'app-builder-lib/out/asar/asar.js'

/** By plugin package, the start of the paths in it that hold a part of a tool that the app downloads. */
const DOWNLOADED_TOOL_PATHS: ReadonlyMap<string, RegExp> = new Map([
  // The Python with Blender's bpy module.
  ['@deepseek-ai/dsh-blender', /^runtime(?=\/|$)/u],
  // The LibGodot runtime and the Web export template.
  ['@deepseek-ai/dsh-godot', /^(?:libgodot|templates)(?=\/|$)/u],
  // WASD Engine's own build of Unreal Engine, and what Unreal's build tool compiles beside the source of WASD Engine's
  // plugin for Unreal Engine.
  ['@deepseek-ai/dsh-unreal', /^(?:runtime|plugin\/(?:[^/]+\/)*?(?:Binaries|Intermediate))(?=\/|$)/u],
])

/**
 * The names of the files and folders that are parts of Blender, Godot, or Unreal Engine wherever they are: LibGodot's
 * library and runner, Godot's export templates and editor, Blender's application and its bpy module, and Unreal
 * Engine's editor programs, modules, and version files.
 */
const DOWNLOADED_TOOL_NAMES: readonly RegExp[] = [
  /^libgodot(?:\.[^/]+)?\.(?:dylib|so|dll)$/u,
  /^godot_runner(?:\.exe)?$/u,
  /^web(?:_nothreads)?(?:_dlink)?_(?:release|debug)\.zip$/u,
  /^godot\.web\.template_[^/]+\.zip$/u,
  /\.tpz$/u,
  /^Godot(?:_v[^/]*)?\.(?:app|exe)$/u,
  /^godot\.[a-z]+\.editor\.[^/]+$/u,
  /^Blender\.app$/u,
  /^blender(?:-launcher)?\.exe$/u,
  /^blender\.shared$/u,
  /^UnrealEditor(?:-[^/.]+)*(?:\.(?:app|exe|dll|dylib|so|version|modules|target))?$/u,
]

/** The module file of Blender's bpy module, whose folder holds the rest of Blender. */
const BPY_MODULE = /^(?<folder>(?:.*\/)?bpy)\/__init__(?:\.[^/]+)?\.(?:so|pyd)$/u

/**
 * Find a part of a tool that the app downloads by its name, wherever it is.
 * @param path - Path relative to a prepared tree or a packaged app, with `/` or `\`.
 * @returns The path with `/`, or for the module of Blender's bpy module its folder, or undefined when its name is none.
 */
export function downloadedToolPart(path: string): string | undefined {
  const normal = path.replaceAll('\\', '/')
  const bpy = BPY_MODULE.exec(normal)?.groups?.['folder']
  if (bpy !== undefined) return bpy
  const name = normal.slice(normal.lastIndexOf('/') + 1)
  return DOWNLOADED_TOOL_NAMES.some(pattern => pattern.test(name)) ? normal : undefined
}

/**
 * Find the folder of a plugin package that holds a part of a tool that the app downloads and contains a path.
 * @param path - Path relative to a `node_modules` folder, a prepared tree, or a packaged app, with `/` or `\`.
 * @returns The folder, relative to the same root and with `/`, or undefined when the path is in no such folder.
 */
export function downloadedToolFolder(path: string): string | undefined {
  const parts = path.split(/[\\/]/u)
  const start = parts.lastIndexOf('node_modules') + 1
  const name = parts.slice(start, start + 2).join('/')
  const folder = DOWNLOADED_TOOL_PATHS.get(name)?.exec(parts.slice(start + 2).join('/'))?.[0]
  return folder === undefined ? undefined : [...parts.slice(0, start + 2), folder].join('/')
}

/** Every file and folder below `root`, relative to it; links are not followed. */
async function pathsBelow(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  return entries.map(entry => relative(root, join(entry.parentPath, entry.name)))
}

/** Every file and folder that an archive's directory lists below `node`, whose own path is `path`. */
function archivedPaths(node: Node, path: string): string[] {
  return Object.entries(node.files ?? {}).flatMap(([name, child]) => [`${path}/${name}`, ...archivedPaths(child, `${path}/${name}`)])
}

function refuseDownloadedTools(root: string, paths: readonly string[]): void {
  const found = [...new Set(paths.flatMap(path => downloadedToolFolder(path) ?? downloadedToolPart(path) ?? []))].sort()
  // A part inside another, such as the program inside an application's folder, is named with the outer one.
  const parts = found.filter((path, index) => !found.slice(0, index).some(outer => path.startsWith(`${outer}/`)))
  if (parts.length === 0) return
  throw new Error(`desktop runtime: the app downloads Blender and the game engines, but ${root} holds ${parts.join(', ')}. `
    + 'Remove the packaging step that puts it there.')
}

/**
 * Stop when a prepared dsh tree holds a part of a tool that the app downloads.
 * @param dshRoot - Prepared dsh tree, after every staging step.
 * @throws When the tree holds one; the error names each folder.
 */
export async function assertNoDownloadedTool(dshRoot: string): Promise<void> {
  refuseDownloadedTools(dshRoot, await pathsBelow(dshRoot))
}

/**
 * Stop when a packaged app holds a part of a tool that it downloads, on disk or inside its `app.asar`.
 * @param app - Folder that holds the packaged app, such as electron-builder's `win-unpacked` or `mac-arm64`.
 * @throws When the app holds one, where the error names each folder, or the folder holds no `app.asar`.
 */
export async function assertNoDownloadedToolInApp(app: string): Promise<void> {
  const paths = await pathsBelow(app)
  const archives = paths.filter(path => basename(path) === 'app.asar')
  if (archives.length === 0) throw new Error(`desktop runtime: ${app} holds no packaged app: it has no app.asar`)
  const archived = await Promise.all(archives.map(async archive => archivedPaths((await readAsar(join(app, archive))).header, archive)))
  refuseDownloadedTools(app, [...paths, ...archived.flat()])
}

async function main(): Promise<void> {
  const folder = process.argv[2]
  if (folder === undefined) throw new Error('desktop runtime: name the folder of the packaged app to check')
  const app = resolve(folder)
  await assertNoDownloadedToolInApp(app)
  console.log(`desktop runtime: ${app} holds no part of a tool that the app downloads`)
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) await main()
