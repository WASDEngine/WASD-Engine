/**
 * The tools that change a project: `unreal_tools`, `unreal_edit`, and `unreal_python` over the project's windowless
 * editor, and `unreal_package`.
 * @module @deepseek-ai/dsh-unreal/src/editor-tools
 */
import { Buffer } from 'node:buffer'
import { resolve } from 'node:path'
import { ATTACHED_IMAGE_SCHEMA, clamp, takesOtherForms, type OtherNames } from '@deepseek-ai/dsh-game-mcp/kit'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { ownFunction, type UnrealEditor } from './editor.ts'
import { argumentError, UNREAL_ERROR, UnrealError } from './errors.ts'
import { playedGame, runGamePython, STARTS, unrealGame, type PlayedGame } from './game.ts'
import { agentOf, describeStart, notRun, PROJECT, textBlock, type UnrealHost } from './game-tools.ts'
import { attachImage, imageBlocks, type AttachedImage, type KeepPicture, type PictureSurface } from './pictures.ts'
import { SET_IN_GAME } from './play.ts'
import { clip, formatGameIssues, formatIssues, GAME_ISSUES_SCHEMA, ISSUES_SCHEMA, issuesOf, takeIssues } from './report.ts'
import { localPath } from './project.ts'
import { ToolCatalog } from './toolsets.ts'

/** Most tool calls of one edit. */
const MAX_CALLS = 40

/** Most assets that the refusal of a tool names, whose advice follows them. */
const MAX_LACKING = 10

/** Tools that a search lists. */
const SEARCH_RESULTS = { fallback: 12, max: 60 } as const

/** Most characters of one tool's result, and of a script's value. */
const RESULT_CHARS = 4000

/** Most pictures that one edit's result attaches, of all its calls together. */
const MAX_PICTURES = 4

/** Most printed lines of a script, and most characters of each. */
const MAX_PRINTED = 60
const LINE_CHARS = 500

/** Deadline of a script in the running game, in milliseconds. */
const GAME_SCRIPT_MS = 60_000

/** The `convert` argument of the tools that save a project's assets. */
const CONVERT = {
  type: 'boolean',
  description: 'Convert a project of an older Unreal Engine, which cannot open what this one saves. Only after the user agreed to it. Default: false.',
} as const

/**
 * Brings a file into a project, for the description of the tool that runs it. A project's settings for glTF make a skeletal
 * mesh of each mesh of a character, whose animations and shapes then play apart, so the import takes copies that do not.
 */
const IMPORT_SCRIPT = `file = '/absolute/model.glb'; task = unreal.AssetImportTask(); task.filename = file; task.destination_path = '/Game/Models'; task.automated = True; task.save = True
settings = unreal.InterchangeProjectSettingsScript.get_pipeline_stack_from_source_data(False, unreal.InterchangeManager.create_source_data(file)); task.options = unreal.InterchangePipelineStackOverride()
for part in settings:
    if isinstance(part, unreal.InterchangeGenericAssetsPipeline): part.mesh_pipeline.combine_skeletal_meshes_behavior = unreal.InterchangeCombineSkeletalMeshesBehavior.BY_SKELETON
    task.options.add_pipeline(part)
unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task]); list(task.imported_object_paths)`

/**
 * Saves what the editor changed, in a function of its own, so that no name of it stays in the agent's scripts; without
 * `write` it only tells what it would leave unsaved. Unreal reads what an asset uses of a plugin that is missing as nothing,
 * and would save it like that for good. So an asset stays unsaved whose file refers to the content of such a plugin, or to a
 * C++ module that is not there and whose classes Unreal's configuration finds nowhere else. A level stays unsaved with an
 * actor of this kind, since Unreal saves the changed files of a level's actors along with the level. With `how`, a value of
 * {@link Rewrites}, and the `places` that a call of the editor's tools names, it also tells which assets would lose
 * something if that tool saved them, whether anybody changed them or not.
 *
 * Unreal notices the files that it wrote itself only a moment later. Until then a move would not reach the assets whose new
 * files use the moved one, and they would lose it. So this has the asset registry read what it saved, and at its next call,
 * which comes before a tool that moves something, also what the tool wrote that ran after it. `goals` are the places that
 * such a tool moves something to.
 */
const SAVE_SCRIPT = String.raw`
def _wasd_save(write, how=None, places=(), goals=()):
    import functools, pathlib, re
    files = unreal.EditorLoadingAndSavingUtils
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    # Until the editor has read the files that are new to it, it does not know what they use.
    registry.wait_for_completion()
    vars(unreal).pop('_wasd_read', lambda: None)()
    # A soft reference to something that is missing stays in the asset, as text.
    hard = unreal.AssetRegistryDependencyOptions(include_soft_package_references=False)

    def changed():
        return {package.get_name(): package for package in [*files.get_dirty_map_packages(), *files.get_dirty_content_packages()]}

    @functools.cache
    def moved():
        plugins = unreal.PluginBlueprintLibrary
        folders = [unreal.Paths.engine_config_dir(), unreal.Paths.project_config_dir()]
        folders += [f'{plugins.get_plugin_base_dir(name)}/Config' for name in plugins.get_enabled_plugin_names()]
        redirects = []
        for folder in folders:
            for path in pathlib.Path(unreal.Paths.convert_relative_path_to_full(folder)).glob('*.ini'):
                data = path.read_bytes()
                text = data.decode('utf-16' if data[:2] in (b'\xff\xfe', b'\xfe\xff') else 'utf-8', 'replace')
                redirects += re.findall(r'OldName\s*=\s*"?(/Script/\w+)[^,\n]*,\s*NewName\s*=\s*"?(/Script/\w+)', text)
        return {old for old, new in redirects if unreal.find_package(new)}

    @functools.cache
    def missing(place):
        if place.startswith('/Script/'):
            return not unreal.find_package(place) and place not in moved()
        return place not in ('/Config', '/Engine', '/Game', '/Memory', '/Temp') and not registry.has_assets(place, True)

    @functools.cache
    def lacking(asset):
        uses = [re.match('/Script/[^/]+|/[^/]+', str(name)) for name in registry.get_dependencies(asset, hard) or []]
        return {use[0].split('/')[-1] for use in uses if use and missing(use[0])}

    def actors(level):
        root, _, path = level[1:].partition('/')
        return tuple(f'/{root}/{folder}/{path}/' for folder in ('__ExternalActors__', '__ExternalObjects__'))

    before = changed()
    lost = {asset: names for asset in before if (names := lacking(asset))}

    def losses(asset):
        folders = actors(asset)
        return lacking(asset).union(*(names for other, names in lost.items() if other.startswith(folders)))

    held = {asset: names for asset in before if (names := losses(asset))}

    def paths(place):
        # Unreal takes /Game/Chair, /Game/Chair.Chair, Material'/Game/Chair.Chair', and /Game/Props/, and some tools /All/Game/Props.
        spellings = f'{place} {unreal.ToolsetLibrary.resolve_asset_path(place)}'
        return {re.sub(r'[\\/]+', '/', path) for path in re.findall(r'[\\/][^.:\x22\x27 ]+', spellings)} - {'/'}

    def within(path):
        path = path.rstrip('/')
        return [*(registry.get_assets_by_package_name(path) or []), *(registry.get_assets_by_path(path, True) or [])]

    def packages(assets):
        return {str(asset.package_name) for asset in assets}

    def users(asset):
        return {str(name) for name in registry.get_referencers(asset, unreal.AssetRegistryDependencyOptions()) or []}

    def read(names):
        registry.scan_files_synchronous([name for name in names if not name.startswith(('/Memory/', '/Temp/'))], True)

    def in_level(asset):
        found = registry.get_assets_by_package_name(asset) or []
        return '/__ExternalActors__/' in asset or any(str(one.asset_class_path.asset_name) == 'World' for one in found)

    def with_actors(found):
        return found.union(*(packages(within(folder)) for name in found if in_level(name) for folder in actors(name)))

    def own_folders():
        # Not the engine's, some of whose assets use plugins that this build leaves out.
        plugins, full = unreal.PluginBlueprintLibrary, unreal.Paths.convert_relative_path_to_full
        engine = full(unreal.Paths.engine_dir())
        return {'/Game', *(f'/{name}' for name in plugins.get_enabled_plugin_names() if not full(plugins.get_plugin_base_dir(name)).startswith(engine))}

    def rewritten():
        if how == 'level':
            level = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).get_current_level()
            return {level.get_outermost().get_name()} if level else set()
        names, asked = set(), set()
        for place in places:
            # An actor can have a file of its own.
            thing = unreal.find_object(None, place) if how == 'named' and ':' in place else None
            if thing:
                names.add(thing.get_outermost().get_name())
            else:
                asked |= paths(place)
        if how in ('named', 'sounds') and not names:
            own = own_folders()
            asked = asked if any('/' + path.split('/')[1] in own for path in asked) else own
        assets = [asset for path in asked for asset in within(path)]
        if how == 'sounds':
            assets = [asset for asset in assets if str(asset.asset_class_path.asset_name).startswith('MetaSound')]
        found = packages(assets)
        if how in ('redirected', 'deleted'):
            names.update(*(users(asset.package_name) for asset in assets if asset.is_redirector()))
            return names if how == 'redirected' else names - found
        names |= with_actors(found)
        for name in found if how == 'moved' else ():
            # With another level or an actor of one among these, Unreal saves none of them and leaves a redirector instead.
            others = users(name) - names
            if not any(in_level(other) for other in others):
                names |= others
        return names

    # A level that was never saved has no place in the project yet, and asking for one needs a window.
    ready = [package for asset, package in before.items() if write and asset not in held and not asset.startswith('/Temp/')]
    if ready and held:
        files.save_packages(ready, True)
    elif ready:
        files.save_dirty_packages(True, True)
    left = changed()
    saved = before.keys() - left.keys()
    read(saved)
    own = rewritten() if how else set()
    if not write:
        written = {*before, *own}
        unreal._wasd_read = lambda: read(written | with_actors(packages(one for place in (*places, *goals) for path in paths(place) for one in within(path))))
    return {
        'saved': sorted(saved),
        'unsaved': sorted(left),
        'lacking': [{'asset': asset, 'names': sorted(held[asset])} for asset in sorted(held)],
        'rewritten': [{'asset': asset, 'names': sorted(names)} for asset in sorted(own) if (names := losses(asset))],
    }
`

const Lacking = z.array(z.object({ asset: z.string(), names: z.array(z.string()) }))

const Saved = z.object({ saved: z.array(z.string()), unsaved: z.array(z.string()), lacking: Lacking })

/** What {@link SAVE_SCRIPT} tells of a tool that saves by itself. */
const Losses = z.object({ lacking: Lacking, rewritten: Lacking })

/** What became of the editor's changes. */
type SavedChanges = z.infer<typeof Saved>

/**
 * How {@link SAVE_SCRIPT} finds the assets that a tool saves by itself, whether anybody changed them or not: `level` is the
 * open level. `named` are the assets that the call names, with all that lies in a folder, or all of the project when it names
 * none, and `sounds` the MetaSounds among them. `moved` are the named ones too, and what uses them, which then refers to
 * their new place. `redirected` is what uses the redirectors among them, and `deleted` the same without what goes away itself.
 */
type Rewrites = 'level' | 'named' | 'sounds' | 'moved' | 'redirected' | 'deleted'

/** What one of the editor's own tools saves by itself. */
interface OwnSave {
  /** Whether it saves what the editor changed. */
  readonly changes: boolean
  /** Which assets it saves besides. */
  readonly rewrites?: Rewrites
}

const list = new Intl.ListFormat('en', { type: 'conjunction' })

/** What became of the changes of a call that saves none. */
const NOTHING_SAVED: SavedChanges = { saved: [], unsaved: [], lacking: [] }

/** What the editor's tools return for a picture. */
const ImageResult = z.object({ mimeType: z.string().startsWith('image/'), data: z.string().min(1) })

const SAVED_SCHEMA = {
  saved: { type: 'array', required: true, items: { type: 'string' }, description: 'Assets that the call saved.' },
  unsaved: { type: 'array', required: true, items: { type: 'string' }, description: 'Changed assets that are not on disk, so the game does not have them.' },
  lacking: {
    type: 'array',
    required: true,
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        asset: { type: 'string', required: true },
        names: { type: 'array', required: true, items: { type: 'string' }, description: 'Plugins and C++ modules that the asset uses and the editor does not have.' },
      },
    },
    description: 'The unsaved assets that would lose what they use of missing plugins for good if they were saved.',
  },
} as const

/** The names besides `args` that calls of other tools give a tool's arguments. */
const ARGS_NAMES: readonly string[] = ['arguments', 'params', 'parameters', 'input']

/** One call of an edit as the tool takes it, with any other field that it holds. */
interface EditCall {
  readonly tool: string
  readonly args?: { readonly [name: string]: JsonValue }
  readonly [field: string]: JsonValue | undefined
}

/**
 * The arguments that a call of an edit gives its tool, also under one of {@link ARGS_NAMES}.
 * @param call - the call.
 * @param name - what a refusal calls it, such as `calls[0]`.
 * @returns the arguments; none for a call that gives none.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for any other field, before the edit changes anything.
 */
function callInput({ tool: _tool, args, ...others }: EditCall, name: string): { readonly [name: string]: JsonValue } {
  const [field, ...more] = Object.keys(others)
  if (field === undefined) return args ?? {}
  const input = others[field]
  if (args !== undefined || more.length > 0 || !ARGS_NAMES.includes(field) || typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw argumentError(`${name} takes tool and args, an object with the tool's arguments, and no ${field}.`)
  }
  return input
}

/** Run {@link SAVE_SCRIPT} with the arguments of its function, as Python writes them. */
async function runSave(editor: UnrealEditor, args: string, signal: AbortSignal): Promise<JsonValue> {
  // Saving changes no actor, so the editor need not look for actors that it changed.
  const { value, error } = await editor.python(`${ownFunction(SAVE_SCRIPT, '_wasd_save')}_wasd_save(${args})`, signal, { levelChanges: false })
  if (error !== undefined) throw new UnrealError(`The editor could not save the changes:\n${error}`, UNREAL_ERROR.editor)
  return value
}

/** Save the editor's changes when the call asks for it, and say what is on disk. */
async function save(editor: UnrealEditor, wanted: boolean, signal: AbortSignal): Promise<SavedChanges> {
  return wanted ? Saved.parse(await runSave(editor, 'True', signal)) : NOTHING_SAVED
}

/** The texts of a call's arguments that can be paths, at any depth. */
function placesOf(value: JsonValue): string[] {
  // Unreal ends when it takes a longer text for a name.
  if (typeof value === 'string') return /[\\/]/u.test(value) && value.length < 1000 ? [value] : []
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(placesOf) : []
}

/** Tell whether a switch among a call's arguments, at any depth, asks a tool to save. */
function asksToSave(value: JsonValue): boolean {
  if (typeof value !== 'object' || value === null) return false
  return Object.entries(value).some(([name, item]) => {
    if (typeof item === 'object') return asksToSave(item)
    // Unreal takes more than true for a yes, and the switch bSaveGame of a variable is about the saved games of players.
    return /^b?save(?!game)/iu.test(name) && /^(?:true|yes|on|[1-9]\d*)$/iu.test(String(item))
  })
}

/**
 * Tell what one of the editor's own tools saves by itself, also of what {@link SAVE_SCRIPT} would leave unsaved.
 * @param tool - its full name.
 * @param input - the arguments of the call, whose names Unreal reads in any letter case.
 * @returns undefined for a tool that saves nothing, or only assets that are new.
 */
function savesByItself(tool: string, input: { readonly [name: string]: JsonValue }): OwnSave | undefined {
  const values = Object.values(input)
  switch (tool.split('.').slice(-2).join('.')) {
    case 'AssetToolset.SaveAsset': return { changes: true }
    case 'LevelToolset.SaveActor': return { changes: true, rewrites: 'named' }
    case 'LevelToolset.SaveCurrentLevel': return { changes: true, rewrites: 'level' }
    // Its only switch drops the changes instead.
    case 'LevelToolset.CommitLevelInstance': return values.includes(true) ? undefined : { changes: true }
    // These save what is unsaved when an argument says so.
    case 'LevelToolset.LoadLevel':
    case 'EditorAppToolset.CloseEditorForAsset':
      return values.some(value => typeof value === 'string' && /^(?:\w+::)?save$/iu.test(value)) ? { changes: true } : undefined
    // Nothing tells which MetaSound a builder belongs to.
    case 'MetaSoundAuthoringToolset.CommitBuilderToAsset': return { changes: true, rewrites: 'sounds' }
    case 'AssetToolset.Move': return { changes: false, rewrites: 'moved' }
    case 'AssetToolset.FixUpRedirectors': return { changes: false, rewrites: 'redirected' }
    case 'AssetToolset.Delete': return { changes: false, rewrites: 'deleted' }
    // These save settings, a pose for the clipboard, and a state in the open sequence, but no asset.
    case 'ConfigSettingsToolset.SaveSection':
    case 'ControlRigSequencerEditorLibrary.SaveControlRigPoseToClipboard':
    case 'LevelSequenceEditorSubsystem.SaveDefaultSpawnableState': return undefined
    default:
      // Others say in their name that they save, such as SaveDataAsAsset, or save when a switch asks for it, such as ImportFile.
      if (/\.(?:[Rr]e)?(?:[Ss]ave|[Cc]ommit)(?![a-z])[^.]*$/u.test(tool)) return { changes: true, rewrites: 'named' }
      return asksToSave(input) ? { changes: false, rewrites: 'named' } : undefined
  }
}

/** Refuse a tool that would save by itself what must stay as it is on disk. */
async function refuseLoss(
  editor: UnrealEditor, { changes, rewrites }: OwnSave, input: { readonly [name: string]: JsonValue }, signal: AbortSignal,
): Promise<void> {
  const entries = Object.entries(input)
  // A move leaves alone what lies in the folder that it goes to.
  const goals = rewrites === 'moved' ? entries.filter(([name]) => /^newPath$/iu.test(name)) : []
  const places = entries.filter(entry => !goals.includes(entry))
  const args = rewrites === undefined ? 'False' : `False, '${rewrites}', ${JSON.stringify(placesOf(places))}, ${JSON.stringify(placesOf(goals))}`
  const { lacking, rewritten } = Losses.parse(await runSave(editor, args, signal))
  if (changes && lacking.length > 0) {
    throw new UnrealError(
      `The editor changed assets that would lose for good what they use of missing plugins if they were saved: ${listLacking(lacking)}. This tool saves by itself, so leave `
      + 'it out: the edit saves the other assets afterwards.',
      UNREAL_ERROR.editor,
    )
  }
  const [first] = rewritten
  if (first === undefined) return
  const more = rewritten.length - MAX_LACKING
  throw new UnrealError(
    'This tool did not run. It saves assets by itself, even unchanged ones, and could save these, which would lose for good what they use of missing plugins: '
    + `${listLacking(rewritten.slice(0, MAX_LACKING))}${more > 0 ? `, and ${more} more` : ''}. The editor has no plugin or C++ module of these names. Leave out a tool or `
    + 'an argument that only saves: the edit saves what changed afterwards. Otherwise tell the user, who can bring back a plugin that holds only content by copying its '
    + 'folder into the project\'s Plugins folder. Once the user agreed to lose what is missing, save each of these assets with unreal_python and then run this tool '
    + `again: unreal.EditorLoadingAndSavingUtils.save_packages([unreal.load_package("${first.asset}")], False)`,
    UNREAL_ERROR.editor,
  )
}

/** Name the assets that stay unsaved, with what they use of missing plugins. */
function listLacking(lacking: SavedChanges['lacking']): string {
  return lacking.map(({ asset, names }) => `${asset} (uses ${list.format(names)})`).join(', ')
}

/** Say what a call saved. */
function describeSaved({ saved, unsaved, lacking }: SavedChanges): string {
  const pathless = unsaved.filter(name => lacking.every(({ asset }) => asset !== name))
  const [held] = lacking
  return [
    ...saved.length === 0 ? [] : [`Saved ${saved.join(', ')}.`],
    ...pathless.length === 0 ? [] : [`Not saved: ${pathless.join(', ')}. A level that was never saved needs a path first, such as with EditorToolset.LevelToolset.CreateLevel.`],
    ...held === undefined ? [] : [
      `Not saved: ${listLacking(lacking)}. The editor has no plugin or C++ module of these names, `
      + 'and saving an asset would remove for good what it uses of them. Its changes last until the editor ends; unreal_stop with editor: true drops them. '
      + 'Tell the user, who can bring back a plugin that holds only content by copying its folder into the project\'s Plugins folder. Once the user agreed to lose '
      + `what is missing, save an asset with unreal_python: unreal.EditorLoadingAndSavingUtils.save_packages([unreal.find_package("${held.asset}")], True)`,
    ],
  ].join('\n')
}

/** What became of Python code. */
function describeOutcome({ value, error }: { readonly value?: string; readonly error?: string }): string {
  if (error !== undefined) return `The code failed:\n${error}`
  return value === undefined ? 'The code ran.' : `Value: ${value}`
}

/** Take the pictures out of a tool's result, whose bytes would fill it; `take` names the one that it is given. */
function takePictures(value: JsonValue, take: (data: string) => string): JsonValue {
  const picture = ImageResult.safeParse(value)
  if (picture.success) return take(picture.data.data)
  if (Array.isArray(value)) return value.map(item => takePictures(item, take))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, takePictures(item, take)]))
}

/** The pictures of one edit, which its text names by their place among them. */
interface EditPictures {
  /** Keeps a picture for the edit's result; undefined when the caller's model takes none. */
  readonly keep: KeepPicture | undefined
  /** The attached ones, at most {@link MAX_PICTURES}. */
  readonly images: AttachedImage[]
}

/**
 * Read the result of one editor tool, and attach its pictures to the edit's.
 * @returns the result as text, or undefined for nothing.
 */
async function readResult(tool: string, json: string, { keep, images }: EditPictures): Promise<string | undefined> {
  let value: JsonValue
  try {
    value = JSON.parse(json) as JsonValue
  } catch (_plainText) {
    // Some of the editor's tools answer with plain text instead of JSON.
    return clip(json, RESULT_CHARS)
  }
  const shown: string[] = []
  let left = 0
  const result = takePictures(isObject(value) && 'returnValue' in value ? value.returnValue : value, (data) => {
    if (keep !== undefined && images.length + shown.length < MAX_PICTURES) return `picture ${images.length + shown.push(data)}`
    left += 1
    return 'picture not shown'
  })
  if (keep !== undefined) for (const data of shown) images.push(await attachImage(Buffer.from(data, 'base64'), `${tool}.png`, keep))
  if (result === null) return undefined
  const text = clip(JSON.stringify(result), RESULT_CHARS)
  return keep === undefined || left === 0 ? text : `${text} An edit shows ${MAX_PICTURES} pictures at most.`
}

function isObject(value: JsonValue): value is { readonly [name: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** What agents also call arguments of these tools, by the tool's name. */
const OTHER_NAMES: Readonly<Record<string, OtherNames>> = {
  unreal_tools: { search: ['query', 'keywords'], describe: ['tools', 'tool', 'names', 'name'] },
  unreal_edit: { calls: ['call', 'steps', 'edits', 'operations', 'actions'] },
  unreal_python: { code: ['python', 'script', 'source'] },
}

/**
 * The tools that change a project.
 * @param host - plugin operations.
 * @param surface - how the callers receive pictures.
 * @returns the definitions, in catalog order.
 */
export function editorTools(host: UnrealHost, surface: PictureSurface): ToolDefinition[] {
  const catalogs = new WeakMap<UnrealEditor, ToolCatalog>()
  const catalogOf = async (editor: UnrealEditor, signal: AbortSignal): Promise<ToolCatalog> => {
    const catalog = catalogs.get(editor) ?? new ToolCatalog(await editor.listTools(signal))
    catalogs.set(editor, catalog)
    return catalog
  }
  return [
    defineTool({
      name: 'unreal_tools',
      description: 'Find the Unreal editor\'s own tools, about 2,300, which unreal_edit runs: levels, actors, Blueprints, materials, meshes, animation, UI, effects, '
        + 'input, and more. Without arguments it lists the groups; search finds tools with their parameters; describe gives a tool in full.',
      parameters: {
        project: PROJECT,
        search: { type: 'string', description: 'Words of a tool\'s name or description, such as blueprint variable, or a group, such as LevelToolset.' },
        describe: { type: 'array', items: { type: 'string' }, description: 'Tools to describe in full, such as LevelToolset.AddToSceneFromAsset.' },
        limit: { type: 'integer', description: `Most tools that search lists, at most ${SEARCH_RESULTS.max}. Default: ${SEARCH_RESULTS.fallback}.` },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => textBlock(value.text),
      },
      async execute(args, exec) {
        const limit = clamp(args.limit ?? SEARCH_RESULTS.fallback, 1, SEARCH_RESULTS.max)
        const project = await host.project(agentOf(exec), args.project, exec.signal)
        return await host.editors.use(project.file, exec.signal, async (editor) => {
          const catalog = await catalogOf(editor, exec.signal)
          const parts = [
            ...args.describe === undefined || args.describe.length === 0 ? [] : [catalog.describe(args.describe)],
            ...args.search === undefined ? [] : [catalog.search(args.search, limit)],
          ]
          return { text: parts.length > 0 ? parts.join('\n\n') : `The editor has ${catalog.size} tools in these groups, each with its number of tools:\n${catalog.overview()}` }
        })
      },
    }),
    defineTool({
      name: 'unreal_edit',
      description: 'Change the Unreal project with the editor\'s own tools, in a windowless editor that stays ready for the next call: run calls in order, stop at the '
        + 'first that fails, then save. Find tools and their parameters with unreal_tools. Load the level to change first, with EditorToolset.LevelToolset.LoadLevel. '
        + 'A reference to an actor or asset is {"refPath": path}, which other calls return. Its first call takes about 20 seconds.',
      parameters: {
        project: PROJECT,
        calls: {
          type: 'array',
          required: true,
          // Open, because callInput takes the names that other tools have for args.
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              tool: { type: 'string', required: true, description: 'Tool name, such as LevelToolset.LoadLevel.' },
              args: { type: 'object', additionalProperties: true, description: 'Its arguments, such as {"levelPath": "/Game/Maps/Level1"}.' },
            },
          },
          description: `1 to ${MAX_CALLS} calls.`,
        },
        save: { type: 'boolean', description: 'Save every changed asset and level afterwards, so that the game has the changes. Default: true.' },
        convert: CONVERT,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            results: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  tool: { type: 'string', required: true },
                  result: { type: 'string', description: 'What the tool returned; absent for nothing.' },
                  error: { type: 'string', description: 'Why the call failed, which ended the edit.' },
                },
              },
            },
            left: { type: 'integer', required: true, description: 'Calls that did not run.' },
            ...SAVED_SCHEMA,
            images: { type: 'array', required: true, items: ATTACHED_IMAGE_SCHEMA },
            issues: { ...ISSUES_SCHEMA, required: true },
          },
        },
        render: (_args, value) => [
          ...textBlock(
            [
              ...value.results.map(({ tool, result = 'done', error }, index) => `${index + 1}. ${tool}: ${error === undefined ? result : `failed: ${error}`}`),
              ...notRun(value.left, 'call'),
            ].join('\n'),
            describeSaved(value),
            formatIssues(value.issues, 'The editor'),
          ),
          ...imageBlocks(...value.images),
        ],
      },
      async execute(args, exec) {
        const { calls } = args
        if (calls.length === 0 || calls.length > MAX_CALLS) throw argumentError(`calls needs 1 to ${MAX_CALLS} calls.`)
        const inputs = calls.map((call, index) => callInput(call, `calls[${index}]`))
        const project = await host.project(agentOf(exec), args.project, exec.signal)
        const keep = await surface.pictures(exec)
        return await host.editors.use(project.file, exec.signal, async (editor) => {
          const catalog = await catalogOf(editor, exec.signal)
          // A wrong name fails before the first call changes anything.
          const named = calls.map((call, index) => ({ tool: catalog.find(call.tool).name, input: inputs[index] ?? {} }))
          const results: { tool: string; result?: string; error?: string }[] = []
          const images: AttachedImage[] = []
          // A failure other than a call's, such as a picture that cannot be kept, is thrown once what ran is saved.
          let thrown: Error | undefined
          // The whole message of the call that failed, which its result may show clipped.
          let failure: string | undefined
          for (const { tool, input } of named) {
            try {
              const own = savesByItself(tool, input)
              if (own !== undefined) await refuseLoss(editor, own, input, exec.signal)
              const result = await readResult(tool, await editor.callTool(tool, input, exec.signal), { keep, images })
              results.push({ tool, ...result === undefined ? {} : { result } })
            } catch (error) {
              exec.signal.throwIfAborted()
              if (editor.over) throw error
              if (error instanceof UnrealError) {
                failure = error.message.trim()
                results.push({ tool, error: clip(error.message, RESULT_CHARS) })
              } else thrown = error as Error
              break
            }
          }
          const files = await save(editor, args.save ?? true, exec.signal)
          if (thrown !== undefined) throw thrown
          // A failed call says itself what the editor logged about it; a message without words says nothing.
          const log = editor.takeLog().filter(({ message }) => failure === undefined || failure === '' || !message.includes(failure))
          return { results, left: calls.length - results.length, ...files, images, issues: issuesOf(log) }
        }, signal => host.allowChanges(project, args.convert === true, signal))
      },
    }),
    defineTool({
      name: 'unreal_python',
      description: 'Run Python code with Unreal\'s unreal module, in the project\'s windowless editor, or in the running game. Use it for what unreal_edit\'s tools lack, for '
        + 'loops over many assets or actors, and to read a state. In the editor it can create and change every asset; the changes are saved afterwards, so '
        + 'leave saving out of the code. The last expression is the result; names stay defined for the next call.',
      parameters: {
        project: PROJECT,
        code: {
          type: 'string',
          required: true,
          description: `The code. unreal is imported, and world is the open level's or the running game's world. This imports a .glb, .png, or .wav file, with the meshes of one skeleton as one:\n${IMPORT_SCRIPT}`,
        },
        where: { type: 'string', enum: ['editor', 'game'], description: `Where the code runs. Default: editor. In the game, ${SET_IN_GAME}` },
        save: { type: 'boolean', description: 'editor: save every changed asset and level afterwards. Default: true.' },
        convert: CONVERT,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            started: { type: 'string', enum: STARTS, description: 'game: why the call started it; absent when it ran.' },
            value: { type: 'string', description: 'The last expression\'s value, as JSON.' },
            printed: { type: 'array', required: true, items: { type: 'string' } },
            error: { type: 'string', description: 'The exception that ended the code.' },
            ...SAVED_SCHEMA,
            ...GAME_ISSUES_SCHEMA,
          },
        },
        render: (args, value) => textBlock(
          [...describeStart(value.started, []), ...value.printed, describeOutcome(value)].join('\n'),
          describeSaved(value),
          args.where === 'game' ? formatGameIssues(value) : formatIssues(value.issues, 'The editor'),
        ),
      },
      async execute(args, exec) {
        const agent = agentOf(exec)
        const describe = ({ value, output, droppedOutput = 0, error }: Awaited<ReturnType<UnrealEditor['python']>>): { value?: string; printed: string[]; error?: string } => ({
          ...value === null ? {} : { value: clip(JSON.stringify(value), RESULT_CHARS) },
          printed: [
            ...output.slice(0, MAX_PRINTED).map(line => clip(line, LINE_CHARS)),
            ...output.length > MAX_PRINTED ? [`… ${output.length - MAX_PRINTED + droppedOutput} more lines`] : [],
          ],
          ...error === undefined ? {} : { error: clip(error, RESULT_CHARS) },
        })
        if (args.where === 'game') {
          const session = host.runs.session(agent)
          const current = unrealGame(session)
          const { run, started }: Pick<PlayedGame, 'run' | 'started'> = current?.connected === true
            ? { run: current }
            : await playedGame(host.runs, agent, await host.project(agent, args.project, exec.signal), false, exec.signal)
          const reply = await runGamePython(run, args.code, GAME_SCRIPT_MS, exec.signal)
          return { ...started === undefined ? {} : { started }, ...describe(reply), ...NOTHING_SAVED, ...takeIssues(session) }
        }
        const project = await host.project(agent, args.project, exec.signal)
        return await host.editors.use(project.file, exec.signal, async (editor) => {
          const reply = await editor.python(args.code, exec.signal)
          const files = await save(editor, args.save ?? true, exec.signal)
          return { ...describe(reply), ...files, issues: issuesOf(editor.takeLog()) }
        }, signal => host.allowChanges(project, args.convert === true, signal))
      },
    }),
    defineTool({
      name: 'unreal_package',
      description: 'Package the Unreal game to run without Unreal Engine on this computer\'s own system: an app on a Mac, a folder with an .exe on Windows. It takes '
        + 'minutes. To share or release the game, or to build it for another system or for browsers, use wasd_release_game, wasd_export_desktop, or wasd_export_web '
        + 'instead, when you have them. To give a Mac app to others, the user signs and notarizes it with an Apple developer account; a Windows game needs its whole folder.',
      parameters: {
        project: PROJECT,
        configuration: { type: 'string', enum: ['shipping', 'development'], description: 'shipping is what players get; development keeps the console and the log. Default: shipping.' },
        folder: { type: 'string', description: 'Folder for the game, relative to the working directory. Default: a builds folder beside the project\'s.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { game: { type: 'string', required: true, description: 'The absolute app or .exe that starts the game.' } } },
        render: (_args, value) => textBlock(`Packaged the game: ${value.game}`),
      },
      async execute(args, exec) {
        const agent = agentOf(exec)
        const project = await host.project(agent, args.project, exec.signal)
        const folder = args.folder === undefined ? undefined : resolve(await host.folder(agent, exec.signal), localPath(args.folder, 'folder'))
        return { game: await host.package(project, { configuration: args.configuration ?? 'shipping', folder }, exec.signal) }
      },
    }),
  ].map(definition => takesOtherForms(definition, OTHER_NAMES[definition.name]))
}
