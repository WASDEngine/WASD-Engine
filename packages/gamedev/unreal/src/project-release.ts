/**
 * The release of Unreal Engine that a project belongs to, which its `.uproject` file names. Unreal saves each asset in
 * its own version, which no older release opens, so a project of an older release is changed only after the user agreed to
 * convert it, and a project of a newer one is refused.
 * @module @deepseek-ai/dsh-unreal/src/project-release
 */
import { realpath, stat } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { readUnrealText, unrealTextBytes, type UnrealText } from './files.ts'
import type { UnrealProject } from './project.ts'

/** The value of a project file that names its engine. */
const ASSOCIATION = /(?<="EngineAssociation"\s*:\s*")[^"]*/iu

/**
 * A release in that value, such as `5.3`. An engine built from source has a GUID or a folder there instead, whose release
 * nothing tells.
 */
const RELEASE = /^\s*(\d+)\.(\d+)[^/\\]*$/u

/** Another release than the running one that a project names. */
interface OtherRelease {
  /** The release, `major.minor`. */
  readonly release: string
  readonly newer: boolean
  /** The project file that names it. */
  readonly file: UnrealText
}

/** The release that a project names, unless it is the running one or the project names none. */
async function otherRelease(project: UnrealProject, running: string): Promise<OtherRelease | undefined> {
  const file = await readUnrealText(project.file)
  const [, major, minor] = RELEASE.exec(ASSOCIATION.exec(file.text)?.[0] ?? '') ?? []
  if (major === undefined || minor === undefined) return undefined
  const [runningMajor, runningMinor] = running.split('.').map(Number) as [number, number]
  const difference = (Number(major) - runningMajor) || (Number(minor) - runningMinor)
  return difference === 0 ? undefined : { release: `${major}.${minor}`, newer: difference > 0, file }
}

/**
 * Whether a project belongs to an older Unreal Engine, so that only a user who agreed to convert it lets a call change it.
 * @param project - the project.
 * @param running - the release that runs, `major.minor`.
 * @returns whether it does.
 */
export async function isOlderProject(project: UnrealProject, running: string): Promise<boolean> {
  return (await otherRelease(project, running))?.newer === false
}

/**
 * Refuse a project of a newer Unreal Engine, whose assets the running one cannot open.
 * @param project - the project.
 * @param running - the release that runs, `major.minor`.
 * @throws {UnrealError} `UNREAL_PROJECT` for such a project.
 */
export async function refuseNewerProject(project: UnrealProject, running: string): Promise<void> {
  const other = await otherRelease(project, running)
  if (other?.newer !== true) return
  throw new UnrealError(`${project.name} was made with Unreal Engine ${other.release}, and WASD Engine runs Unreal Engine ${running}, which cannot open the assets `
    + `of a newer one. It needs a copy of the project that Unreal Engine ${running} or an older one saved last.`, UNREAL_ERROR.project)
}

/**
 * Get a project ready for changes, which the running Unreal Engine saves in its own version. A project of an older one
 * then names the running one, as after "Convert in-place" in Epic's own project browser, so that nobody is asked again.
 * @param project - the project.
 * @param running - the release that runs, `major.minor`.
 * @param agreed - whether the user agreed to convert a project of an older release.
 * @throws {UnrealError} `UNREAL_PROJECT` for such a project before the user agreed.
 */
export async function convertOlderProject(project: UnrealProject, running: string, agreed: boolean): Promise<void> {
  const other = await otherRelease(project, running)
  if (other === undefined || other.newer) return
  if (!agreed) {
    throw new UnrealError(`${project.name} was made with Unreal Engine ${other.release}, and WASD Engine runs Unreal Engine ${running}: every asset that this call `
      + `changes would be saved for ${running}, and ${other.release} cannot open it any more. Ask the user whether to convert this project, or to work on a copy `
      + 'of it. To convert it, call again with convert: true. For a copy, copy its folder, and pass the copy as project with convert: true.', UNREAL_ERROR.project)
  }
  const { text, mark } = other.file
  const converted = unrealTextBytes({ text: text.replace(ASSOCIATION, running), mark })
  // A new file would take the place of a link instead of the file that the link leads to.
  const path = await realpath(project.file)
  await writeFileAtomic(path, converted, { mode: (await stat(path)).mode & 0o777 })
}
