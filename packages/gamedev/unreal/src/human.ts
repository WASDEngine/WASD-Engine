/**
 * The Unreal side of game_create_human. Try Creator in the project's editor with a process-local plugin switch. Only a
 * completed assembly makes that plugin a project dependency. MakeHuman exports use Unreal's own Interchange importer.
 * @module @deepseek-ai/dsh-unreal/src/human
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { HumanSpec, UnrealHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { z } from 'zod'
import type { UnrealEditor } from './editor.ts'
import type { UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, parseJson, readUnrealText, unrealTextBytes } from './files.ts'
import type { UnrealHost } from './game-tools.ts'
import { localPath, resolveProject } from './project.ts'
import { clip } from './report.ts'

const CREATOR = 'MetaHumanCharacter'
const CREATOR_ARGS = [`-EnablePlugins=${CREATOR}`, '-nop4']

const Descriptor = z.looseObject({
  Plugins: z.array(z.looseObject({ Name: z.string(), Enabled: z.boolean().optional() })).optional(),
})

const Failure = z.object({ ok: z.literal(false), reason: z.string().min(1), fallback: z.boolean().optional() })
const CreatorReply = z.union([Failure, z.object({
  ok: z.literal(true), character: z.string().startsWith('/Game/MetaHumans/'), blueprint: z.string().startsWith('/Game/MetaHumans/'),
  preset: z.string().optional(), note: z.string().optional(),
})])
const ImportReply = z.union([Failure, z.object({ ok: z.literal(true), mesh: z.string().startsWith('/Game/People/') })])

/** Do not launch an editor with an unavailable plugin. Missing plugins can block startup even in unattended mode. */
async function checkCreator(engine: UnrealEngine): Promise<void> {
  const plugin = join(engine.root, 'Engine', 'Plugins', 'MetaHuman', CREATOR)
  if (engine.own?.plugins.has(CREATOR) === false || !await exists(join(plugin, `${CREATOR}.uplugin`), 'file')) {
    throw new UnrealError('MetaHuman Creator requires the Unreal Engine installation from Epic Games with the MetaHuman Creator plugin.', UNREAL_ERROR.unavailable)
  }
  for (const part of ['BodyTextures', 'TextureSynthesis', 'Presets']) {
    if (!await exists(join(plugin, 'Content', 'Optional', part), 'folder')) {
      throw new UnrealError('Install MetaHuman Creator Core Data in the Unreal Engine options in Epic Games Launcher.', UNREAL_ERROR.unavailable)
    }
  }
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

/** Give the script its own namespace in the persistent Python session. All tool inputs cross as JSON data. */
async function script(plugin: string, spec: HumanSpec, glb: string | undefined): Promise<string> {
  const file = glb === undefined ? 'wasd_human.py' : 'wasd_makehuman.py'
  const source = await readFile(join(plugin, 'Content', 'Python', file), 'utf8')
  const args = glb === undefined ? [spec] : [spec, localPath(glb, 'glb')]
  const fn = glb === undefined ? 'create_human' : 'import_human'
  return `def _wasd_human():
    import json
    scope = {"__name__": "wasd_human"}
    exec(compile(${JSON.stringify(source)}, "${file}", "exec"), scope)
    return scope["${fn}"](*json.loads(${JSON.stringify(JSON.stringify(args))}))
_wasd_human()`
}

/** Unknown outcomes after sending a mutating request must not trigger a second character. */
async function run(
  editor: UnrealEditor, code: string, creator: boolean, humanTimeoutMs: number, signal: AbortSignal,
): Promise<UnrealHumanResult> {
  try {
    const options = creator ? { levelChanges: false, timeoutMs: humanTimeoutMs } : { levelChanges: false }
    const { value, error } = await editor.python(code, signal, options)
    if (error !== undefined) throw new UnrealError(error.split('\n').at(-1) ?? error, UNREAL_ERROR.editor)
    const reply = (creator ? CreatorReply : ImportReply).safeParse(value)
    if (!reply.success) throw new UnrealError('The Unreal editor returned no recognizable character result.', UNREAL_ERROR.editor)
    const result = reply.data
    if (!result.ok) return { ok: false, reason: clip(result.reason, 500), ...result.fallback === false ? { fallback: false } : {} }
    if ('mesh' in result) return result
    signal.throwIfAborted()
    await enableCreator(editor.project.file)
    const { character, blueprint, preset, note } = result
    return { ok: true, character, blueprint, ...preset === undefined ? {} : { preset }, ...note === undefined ? {} : { note } }
  } catch (error) {
    signal.throwIfAborted()
    return { ok: false, reason: `${clip(errorMessage(error), 500)} Check the project's assets before retrying.`, fallback: false }
  }
}

/**
 * Create a MetaHuman or import a MakeHuman GLB while holding the project's editor queue. After dispatch, only the
 * script can confirm that a retry with MakeHuman is safe.
 * @param host - the Unreal tools' editor and installation.
 * @param plugin - folder of the packaged plugin scripts.
 * @param humanTimeoutMs - deadline of an assembly, in milliseconds.
 * @param projectDir - absolute Unreal project folder.
 * @param spec - character choices.
 * @param glb - absolute MakeHuman GLB for import, absent for Creator.
 * @param signal - cancellation of the wait.
 * @returns the saved asset paths or the reason and whether the caller may fall back.
 */
export async function unrealHuman(
  host: UnrealHost, plugin: string, humanTimeoutMs: number,
  projectDir: string, spec: HumanSpec, glb: string | undefined, signal: AbortSignal,
): Promise<UnrealHumanResult> {
  try {
    signal.throwIfAborted()
    const project = await resolveProject(localPath(projectDir, 'project'), undefined, signal)
    return await host.editors.use(project.file, signal, async (editor) => {
      const code = await script(plugin, spec, glb)
      return await run(editor, code, glb === undefined, humanTimeoutMs, signal)
    }, async (signal) => {
      await host.allowChanges(project, false, signal)
      if (glb !== undefined) return
      await checkCreator((await host.require(signal)).engine)
      withCreator((await readUnrealText(project.file)).text)
      return CREATOR_ARGS
    })
  } catch (error) {
    signal.throwIfAborted()
    const reason = clip(errorMessage(error), 500)
    return { ok: false, reason, ...error instanceof UnrealError && error.code === UNREAL_ERROR.project ? { fallback: false } : {} }
  }
}
