/**
 * The launcher of a packaged Windows game: Epic's small program at the top of the game's folder, which installs the
 * Microsoft libraries that the game needs and then starts the game's program. It reads from its own resources which
 * program that is, and with which arguments; Unreal's packaging writes them, and the icon, only on Windows, so WASD
 * Engine does it where a Mac packages the game.
 * @module @deepseek-ai/dsh-unreal/src/launcher
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists } from './files.ts'
import type { UnrealProject } from './project.ts'

/** The kind of a resource that holds plain bytes, `RT_RCDATA`. */
const RAW_DATA = 10

/** The language of the launcher's resources, United States English. */
const LANGUAGE = 1033

/** The ids of the launcher's resources, which Epic's program reads. */
const RESOURCE = {
  /** The icons that Windows shows for the launcher. */
  icon: 101,
  /** The program that the launcher starts, below its own folder. */
  program: 201,
  /** The program's arguments. */
  arguments: 202,
  /** A program that takes the place of the other one; empty for none. */
  override: 205,
  /** There while the game brings Microsoft's GameInput, which the launcher then installs too. */
  gameInput: 206,
} as const

/** The installer of Microsoft's GameInput, which Unreal stages for a project whose settings ask for it. */
const GAME_INPUT = 'Engine/Extras/Redist/en-us/GameInputRedist.msi'

/** The icon that a project gives its Windows game. */
const PROJECT_ICON = 'Build/Windows/Application.ico'

/** What a launcher starts. */
export interface LauncherGame {
  /** The absolute folder of the whole game, with the launcher at its top. */
  readonly folder: string
  /** The game's program, as a forward-slash path below that folder. */
  readonly game: string
  /** The project. */
  readonly project: UnrealProject
}

/** Text as the launcher reads it: UTF-16 with a closing zero. */
function text(value: string): ArrayBuffer {
  return new Uint8Array(Buffer.from(`${value}\0`, 'utf16le')).buffer
}

/** The pictures of an icon, as the launcher's resources take them. */
type Icons = Parameters<typeof Resource.IconGroupEntry.replaceIconsForResource>[3]

/** The icons of a project's own icon file, or else those of the game's program, which are Unreal's. */
async function gameIcons({ folder, game, project }: LauncherGame): Promise<Icons> {
  const icon = join(project.dir, ...PROJECT_ICON.split('/'))
  if (await exists(icon, 'file')) {
    const { icons } = Data.IconFile.from(await readFile(icon))
    if (icons.length === 0) throw new UnrealError(`${icon} holds no icon.`, UNREAL_ERROR.build)
    return icons.map(({ data }) => data)
  }
  const { entries } = NtExecutableResource.from(NtExecutable.from(await readFile(join(folder, ...game.split('/'))), { ignoreCert: true }))
  return Resource.IconGroupEntry.fromEntries(entries)[0]?.getIconItemsFromEntries(entries) ?? []
}

/**
 * Write into a game's launcher what it starts, and its icon, as Unreal's packaging does on Windows.
 * @param launcher - the absolute launcher, a copy of Epic's.
 * @param game - what it starts.
 * @throws {UnrealError} `UNREAL_BUILD` for a launcher, a game program, or an icon file that cannot be read as one.
 */
export async function completeLauncher(launcher: string, game: LauncherGame): Promise<void> {
  try {
    const program = NtExecutable.from(await readFile(launcher), { ignoreCert: true })
    const resources = NtExecutableResource.from(program)
    const { name } = game.project
    const texts = new Map<number, string>([
      [RESOURCE.program, game.game.replaceAll('/', '\\')],
      // The program looks for its project from the folder that it lies in, three folders below the game's.
      [RESOURCE.arguments, `..\\..\\..\\${name}\\${name}.uproject`],
      [RESOURCE.override, ''],
      ...await exists(join(game.folder, ...GAME_INPUT.split('/')), 'file') ? [[RESOURCE.gameInput, ''] as const] : [],
    ])
    resources.entries = [
      ...resources.entries.filter(({ type, id }) => type !== RAW_DATA || typeof id !== 'number' || !texts.has(id)),
      ...[...texts].map(([id, value]) => ({ type: RAW_DATA, id, lang: LANGUAGE, codepage: 0, bin: text(value) })),
    ]
    const icons = await gameIcons(game)
    if (icons.length > 0) Resource.IconGroupEntry.replaceIconsForResource(resources.entries, RESOURCE.icon, LANGUAGE, icons)
    resources.outputResource(program)
    await writeFile(launcher, new Uint8Array(program.generate()))
  } catch (error) {
    throw new UnrealError(`The launcher of ${game.project.name}'s Windows game could not be written: ${(error as Error).message}`, UNREAL_ERROR.build, { cause: error })
  }
}
