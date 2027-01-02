/**
 * The Unreal side of game_create_human. Assemble a MetaHuman from a prepared local preset or, with the user's permission,
 * a stock preset that Epic prepares, or import a MakeHuman GLB with Interchange, and take away what an import left that
 * failed, and what an import or an assembly left that was cut off, so that the same call can follow. Only a completed
 * assembly makes Creator a project dependency.
 * @module @deepseek-ai/dsh-unreal/src/human
 */
import { readFile, realpath, rmdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { HumanSpec, UnrealHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { z } from 'zod'
import { untilAborted } from './command.ts'
import { CREATOR, creatorStatus } from './creator.ts'
import { ownFunction, type UnrealEditor } from './editor.ts'
import type { UnrealEngine } from './engine.ts'
import { EditorRefusal, UNREAL_ERROR, UnrealError, UnsavedChangesError } from './errors.ts'
import { exists, listFolder, parseJson, readUnrealText, removeUnneeded, unrealTextBytes } from './files.ts'
import type { UnrealHost } from './game-tools.ts'
import { refuseNewerProject } from './project-release.ts'
import { resolveProject } from './project.ts'
import { clip } from './report.ts'

/** Starts an editor with Creator in a project that does not enable it. */
const CREATOR_ARGS = [`-EnablePlugins=${CREATOR}`]

/**
 * The file that the scripts put into a person's folder as they make it, and that WASD Engine deletes once the person is
 * finished, or a call says that an assembly failed. While it is there, the folder holds nothing but what an import or an
 * assembly wrote that failed or was cut off, and the next call for that person deletes it.
 */
const UNFINISHED = '.wasd-unfinished'

/** Most errors of the editor's log that a failure quotes, and most characters of each. */
const QUOTED_ERRORS = 3
const QUOTED_CHARS = 300

/** How often the mark of a finished person is deleted while another program holds it, about 0.6 seconds each time. */
const MARK_TRIES = 5

/** What the failure of an editor that ended quotes of its log, with the words that lead to it. */
const LOG_QUOTE = /( Its log ends with:\n)([\s\S]*)$/u

const Descriptor = z.looseObject({
  Plugins: z.array(z.looseObject({ Name: z.string(), Enabled: z.boolean().optional() })).optional(),
})

const Failure = z.object({
  ok: z.literal(false), reason: z.string().min(1), fallback: z.boolean().optional(), taken: z.string().startsWith('/Game/').optional(),
})
const CreatorReply = z.union([Failure, z.object({
  ok: z.literal(true), character: z.string().startsWith('/Game/MetaHumans/'), blueprint: z.string().startsWith('/Game/MetaHumans/'),
  preset: z.string().optional(), note: z.string().optional(),
})])
const ImportReply = z.union([Failure, z.object({ ok: z.literal(true), mesh: z.string().startsWith('/Game/People/') })])

/** Do not launch an editor with an unavailable plugin. Missing plugins can block startup even in unattended mode. */
async function checkCreator(engine: UnrealEngine): Promise<void> {
  const status = await creatorStatus(engine)
  if (status === 'included') return
  const missing = status === 'plugin' ? 'the MetaHuman Creator plugin' : 'MetaHuman Creator Core Data'
  throw new UnrealError(`This Unreal Engine installation lacks ${missing}. MakeHuman is available in automatic mode.`, UNREAL_ERROR.unavailable)
}

/** Keep the project's formatting, trailing commas and other plugin choices intact. */
function withCreator(text: string): string {
  const read = (source: string): z.infer<typeof Descriptor> => {
    const parsed = Descriptor.safeParse(parseJson(source.replace(/,(\s*[}\]])/gu, '$1')))
    if (!parsed.success) throw new UnrealError('Could not read the plugin list in the .uproject file.', UNREAL_ERROR.project)
    return parsed.data
  }
  const project = read(text)
  const entry = project.Plugins?.find(item => item.Name.toLowerCase() === CREATOR.toLowerCase())
  if (entry?.Enabled === false) throw new UnrealError('The project explicitly disables MetaHuman Creator.', UNREAL_ERROR.unavailable)
  if (entry !== undefined) return text
  const plugin = JSON.stringify({ Name: CREATOR, Enabled: true })
  let updated: string
  if (project.Plugins === undefined) {
    const comma = Object.keys(project).length > 0 ? ',' : ''
    updated = text.replace('{', `{"Plugins":[${plugin}]${comma}`)
  } else {
    const comma = project.Plugins.length > 0 ? ',' : ''
    updated = text.replace(/"Plugins"\s*:\s*\[/u, `$&${plugin}${comma}`)
  }
  if (read(updated).Plugins?.[0]?.Name !== CREATOR) throw new UnrealError('Could not add MetaHuman Creator to the project plugin list.', UNREAL_ERROR.project)
  return updated
}

/** Apply the edit to the current file after assembly, preserving changes made while the editor worked. */
async function enableCreator(file: string): Promise<void> {
  const path = await realpath(file)
  const original = await readUnrealText(path)
  const text = withCreator(original.text)
  if (text === original.text) return
  await writeFileAtomic(path, unrealTextBytes({ text, mark: original.mark }), { mode: (await stat(path)).mode & 0o777 })
}

/** Give the script its own namespace in the editor's Python. All tool inputs cross as JSON data. */
async function script(plugin: string, spec: HumanSpec, glb: string | undefined, epicCloud: boolean): Promise<string> {
  const file = glb === undefined ? 'wasd_human.py' : 'wasd_makehuman.py'
  const source = await readFile(join(plugin, 'Content', 'Python', file), 'utf8')
  const args = [spec, glb ?? epicCloud, UNFINISHED]
  const fn = glb === undefined ? 'create_human' : 'import_human'
  return `${ownFunction(`def _wasd_human():
    import json
    scope = {"__name__": "wasd_human"}
    exec(compile(${JSON.stringify(source)}, "${file}", "exec"), scope)
    return scope["${fn}"](*json.loads(${JSON.stringify(JSON.stringify(args))}))
`, '_wasd_human')}_wasd_human()`
}

/**
 * Take the folders of the project and of the user out of a message of Unreal's. Most of its messages name a file from the
 * engine's folder on, such as `../../../../Users/Jo/Race/Content/Rock.uasset`, whose start depends on where the engine is.
 */
function withoutFolders(text: string, folders: readonly string[]): string {
  let shown = text
  for (const folder of folders) {
    const names = folder.split(/[\\/]+/u).filter(name => name !== '').map(name => name.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&'))
    const ends = names.map((_name, index) => names.slice(index).join(String.raw`[\\/]+`))
    if (ends[0] === undefined) continue
    const path = String.raw`(?:(?:\.\.[\\/]+)+(?:${ends.join('|')})|[\\/]*${ends[0]})(?![\p{L}\p{N}_-])`
    shown = shown.replace(new RegExp(path, 'giu'), '...')
  }
  return shown
}

/** Texts one after another, each that another one follows ended as a sentence. */
function sentences(...texts: readonly string[]): string {
  const said = texts.filter(text => text !== '')
  return said.map((text, index) => index === said.length - 1 || /[.!?…]$/u.test(text) ? text : `${text}.`).join(' ')
}

/** The first line of each of the last errors that the editor logged since the last look, without those that a reason holds. */
function lastErrors(editor: UnrealEditor, reason: string): string[] {
  const errors = editor.takeLog().filter(({ level }) => level === 'error').map(({ message }) => message.replace(/\s*\n[\s\S]*$/u, ''))
  return [...new Set(errors)].filter(error => !reason.includes(error.replace(/^\w+: /u, ''))).slice(-QUOTED_ERRORS)
}

/**
 * Run the script to its end, also for a call that is gone. Unknown outcomes after sending a mutating request must not
 * trigger a second character. What the editor logs meanwhile belongs to a failure's reason and not to the next call.
 * While Epic's services may take part, a reason quotes none of it, since it can name the user's account.
 */
async function run(
  editor: UnrealEditor, code: string, { creator, online }: { readonly creator: boolean; readonly online: boolean },
  humanTimeoutMs: number,
): Promise<UnrealHumanResult> {
  const shown = (text: string, limit = 500): string => clip(withoutFolders(text, [editor.project.dir, homedir()]), limit)
  const withErrors = (reason: string, advice = ''): string => {
    if (online) return sentences(shown(reason.replace(LOG_QUOTE, '')), advice)
    // An editor that ended has quoted its log.
    const errors = editor.over ? [] : lastErrors(editor, reason).map(error => shown(error, QUOTED_CHARS))
    return sentences(shown(reason), advice, errors.length === 0 ? '' : `Unreal's last errors: ${errors.join(' | ')}`)
  }
  editor.takeLog()
  try {
    const { value, error } = await editor.python(code, new AbortController().signal, { levelChanges: false, timeoutMs: humanTimeoutMs })
    if (error !== undefined) throw new UnrealError(error.split('\n').at(-1) ?? error, UNREAL_ERROR.editor)
    const reply = (creator ? CreatorReply : ImportReply).safeParse(value)
    if (!reply.success) throw new UnrealError('The Unreal editor returned no recognizable character result.', UNREAL_ERROR.editor)
    const result = reply.data
    if (!result.ok) {
      const { reason, fallback, taken } = result
      return { ok: false, reason: withErrors(reason), ...fallback === false ? { fallback } : {}, ...taken === undefined ? {} : { taken } }
    }
    if ('mesh' in result) return result
    // Also for a call that is gone, since the person is in the project now.
    await enableCreator(editor.project.file)
    const { character, blueprint, preset, note } = result
    return { ok: true, character, blueprint, ...preset === undefined ? {} : { preset }, ...note === undefined ? {} : { note: shown(note) } }
  } catch (error) {
    // What an assembly wrote that failed by itself stays in the project.
    return { ok: false, reason: withErrors(errorMessage(error), creator ? 'Check the project\'s assets before retrying.' : ''), fallback: false }
  } finally {
    editor.takeLog()
  }
}

/** The folder of a person's assets below the project's own, whose name the scripts refuse once something is there. */
function assetFolder(name: string, creator: boolean): string {
  return `Content/${creator ? 'MetaHumans' : 'People'}/${name}`
}

/** Whether a person's absolute folder holds what an import or an assembly left unfinished. */
async function isUnfinished(folder: string): Promise<boolean> {
  return await exists(join(folder, UNFINISHED), 'file')
}

/**
 * Take the mark off a person's folder, whose assets are the project's own from then on.
 * @throws {UnrealError} when another program holds the mark for longer than a virus scanner does, since the next call for
 *   that person would delete the folder.
 */
async function removeMark(folder: string, name: string): Promise<void> {
  const mark = join(folder, UNFINISHED)
  for (let tries = 0; tries < MARK_TRIES; tries++) {
    await removeUnneeded(mark)
    if (!await exists(mark, 'file')) return
  }
  throw new UnrealError(`Another program holds ${mark}. Delete that file, or the next call for ${name} deletes the folder it is in.`, UNREAL_ERROR.project)
}

/**
 * Delete the folder of a person that did not get finished. The mark goes last, so that files which another program still
 * holds, as a virus scanner on Windows does, are known for what they are until they are gone.
 * @returns whether the folder is gone.
 */
async function removeAssets(folder: string): Promise<boolean> {
  const others = async (): Promise<string[]> =>
    (await listFolder(folder)).flatMap(({ name }) => name === UNFINISHED ? [] : [join(folder, name)])
  await Promise.all((await others()).map(removeUnneeded))
  if ((await others()).length > 0) return false
  await removeUnneeded(folder)
  return !await exists(folder, 'folder')
}

/**
 * Take away what a script marked and left that did not succeed. Its editor has the assets in memory, so it ends first,
 * unless that would lose unsaved changes of other calls.
 * @returns whether nothing is left, or only files that another program holds.
 */
async function clearAssets(editor: UnrealEditor, unsaved: boolean, folder: string): Promise<boolean> {
  if (!await isUnfinished(folder)) return true
  if (unsaved && !editor.over) return false
  await editor.stop()
  await removeAssets(folder)
  return true
}

/**
 * Refuse a project that a rigged GLB cannot be imported into, before one is built for it. Nothing of the project changes.
 * @param host - the Unreal tools' checks of the project.
 * @param version - the Unreal Engine release that runs, `major.minor`.
 * @param projectDir - absolute Unreal project folder.
 * @param name - the person's asset name.
 * @param built - whether the GLB is there already and waits for its import, which looks at the person's folder itself.
 * @param convert - whether the user agreed to convert a project of an older Unreal Engine.
 * @param signal - cancellation.
 * @returns the folder of the project's people that has the name already, as Unreal calls it.
 * @throws {UnrealError} `UNREAL_PROJECT` for a project that no editor opens, such as one of a newer Unreal Engine, with C++
 *   code, or with a plugin that is missing, and for one of an older Unreal Engine before the user agreed.
 */
export async function checkHumanImport(
  host: Pick<UnrealHost, 'allowChanges' | 'check'>, version: string, projectDir: string, name: string, built: boolean, convert: boolean, signal: AbortSignal,
): Promise<string | undefined> {
  const project = await resolveProject(projectDir, undefined, signal)
  await refuseNewerProject(project, version)
  await host.check(project, signal)
  if (!convert) await host.allowChanges(project, false, signal)
  const folder = join(project.dir, assetFolder(name, false))
  // The import deletes what an earlier one left unfinished.
  return !built && await exists(folder, 'folder') && !await isUnfinished(folder) ? `/Game/People/${name}` : undefined
}

/**
 * Create a MetaHuman or import a MakeHuman GLB while holding the project's editor queue. After dispatch, only the
 * script can confirm that a retry with MakeHuman is safe. A cancellation ends the editor, whose script would otherwise
 * keep the project's next call waiting for as long as it goes on. An editor that holds unsaved changes of other calls
 * finishes the script instead, and the calls that would wait for it are told so. The person that it finishes then stays. What
 * an import saved that failed, and what an import or an assembly saved that was cancelled or cut off by the end of the app,
 * goes away again: as it ends, or, when the editor that has it in memory holds unsaved changes, before the next call for
 * that person.
 * @param host - the Unreal tools' editor and installation.
 * @param plugin - folder of the packaged plugin scripts.
 * @param humanTimeoutMs - deadline of an import or assembly, in milliseconds.
 * @param projectDir - absolute Unreal project folder.
 * @param spec - character choices.
 * @param glb - absolute MakeHuman GLB for import, absent for Creator.
 * @param convert - whether the user agreed to convert a project of an older Unreal Engine.
 * @param signal - cancellation, which also ends the work.
 * @param epicCloud - read the owner's permission for stock Creator requests at dispatch.
 * @returns the saved asset paths or the reason and whether the caller may fall back, once nothing works on the project any
 *   more; also after a cancellation, the assets of a person that the editor finished.
 */
export async function unrealHuman(
  host: UnrealHost, plugin: string, humanTimeoutMs: number,
  projectDir: string, spec: HumanSpec, glb: string | undefined, convert: boolean, signal: AbortSignal,
  epicCloud: () => boolean,
): Promise<UnrealHumanResult> {
  // The wait for the editor ends with the call; once the script runs, the operation decides what the cancellation ends.
  const waiting = new AbortController()
  const stopWaiting = (): void => { waiting.abort(signal.reason) }
  signal.addEventListener('abort', stopWaiting, { once: true })
  try {
    signal.throwIfAborted()
    const project = await resolveProject(projectDir, undefined, signal)
    const creator = glb === undefined
    const folder = assetFolder(spec.name, creator)
    const assets = join(project.dir, folder)
    return await host.editors.use(project.file, waiting.signal, async (editor, leave) => {
      const taken = await exists(assets, 'folder')
      const unsaved = await editor.unsaved(signal)
      // Read permission only when the editor queue reaches this call. A tool argument cannot grant it.
      const online = creator && epicCloud()
      const code = await script(plugin, spec, glb, online)
      signal.throwIfAborted()
      signal.removeEventListener('abort', stopWaiting)
      const running = run(editor, code, { creator, online }, humanTimeoutMs)
      try {
        await untilAborted(running, signal)
      } catch (_cancelled) {
        if (unsaved) leave({ work: `${creator ? 'creating' : 'importing'} ${spec.name}`, folder })
        else await editor.stop()
      }
      const result = await running
      // A finished person stays, also of a call that is gone: other calls were told the name meanwhile and may use the person
      // by the time of a later call. An assembly that failed by itself leaves its assets too, which its reason says to check.
      // Without the mark they are the project's own, and no call deletes them.
      if (result.ok || (creator && !signal.aborted)) {
        await removeMark(assets, spec.name)
        // Where the assembly wrote nothing, its empty folder would only take the name.
        if (!taken) await rmdir(assets).catch(() => {})
        return result
      }
      const stays = !taken && !await clearAssets(editor, unsaved, assets)
      signal.throwIfAborted()
      if (!stays) return result
      return { ...result, reason: sentences(result.reason, 'The editor still has what the import left, beside unsaved changes of other calls. Save the project with unreal_python before the next try.') }
    }, async (signal, running) => {
      if (!convert) await host.allowChanges(project, false, signal)
      let extraArgs: readonly string[] = []
      if (creator) {
        await checkCreator((await host.require(signal)).engine)
        const { text } = await readUnrealText(project.file)
        // Where the project enables Creator, any editor of it has it, also one that another tool started.
        if (withCreator(text) !== text) extraArgs = CREATOR_ARGS
      }
      if (await isUnfinished(assets)) {
        const left = `An earlier ${creator ? 'assembly' : 'import'} left unfinished assets in`
        // An editor that still runs has the assets in its memory.
        if (await running?.unsaved(signal) === true) {
          throw new UnsavedChangesError(`${left} ${folder.replace('Content', '/Game')}. To delete them, the Unreal editor has to start again, which would lose its unsaved changes. Save the project with unreal_python first.`)
        }
        await running?.stop()
        if (!await removeAssets(assets)) {
          throw new UnrealError(`${left} ${assets}, and another program holds them. Try again in a moment, or delete that folder.`, UNREAL_ERROR.project)
        }
      }
      // Last, since it writes the running release into the project file.
      if (convert) await host.allowChanges(project, true, signal)
      return extraArgs
    })
  } catch (error) {
    signal.throwIfAborted()
    const reason = clip(errorMessage(error).replace(LOG_QUOTE, (_quote, lead: string, log: string) =>
      `${lead}${withoutFolders(log, [projectDir, homedir()])}`), 500)
    // The same call can still make the MetaHuman once this is out of the way, and a MakeHuman model could meet it too,
    // after minutes of building it. It meets unsaved changes only where an earlier import of that name left something,
    // since an editor imports it as it runs.
    const same = error instanceof EditorRefusal || (error instanceof UnrealError && error.code === UNREAL_ERROR.project)
    return { ok: false, reason, ...same ? { fallback: false } : {}, ...error instanceof UnsavedChangesError ? { unsaved: true } : {} }
  } finally {
    signal.removeEventListener('abort', stopWaiting)
  }
}
