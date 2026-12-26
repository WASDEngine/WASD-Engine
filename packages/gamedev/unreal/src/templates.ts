/**
 * New Unreal projects from the templates in the user's Unreal Engine, as the editor's project browser makes them: the
 * template's files with the project's name in them, the content that templates share, and the settings of a new project.
 * @module @deepseek-ai/dsh-unreal/src/templates
 */
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { engineRelease, type UnrealEngine } from './engine.ts'
import { argumentError, UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, listFolder, moveFolder, readUnrealText, removeUnneeded, unrealTextBytes, type UnrealText } from './files.ts'
import { checkProjectPath } from './launch.ts'
import { externalEngineSteps, keepsTemplatePlugin } from './own-project.ts'
import { projectMaps } from './project.ts'
import type { WorkFolders } from './work-folders.ts'

/** The templates that a new game starts from, by the name the tool takes, and Epic's name of each. */
export const TEMPLATES = {
  blank: 'TP_Blank',
  first_person: 'TP_FirstPerson',
  third_person: 'TP_ThirdPerson',
  top_down: 'TP_TopDown',
  vehicle: 'TP_VehicleAdv',
} as const

/** One of {@link TEMPLATES}. */
export type TemplateName = keyof typeof TEMPLATES

/** A project to create. */
export interface NewProject {
  /** The project's name. */
  readonly name: string
  /** The template it starts from. */
  readonly template: TemplateName
  /** The template's genre-specific addition, such as `Combat`; undefined takes none. */
  readonly variant: string | undefined
  /** Whether the project starts with C++ code instead of Blueprints alone. */
  readonly cpp: boolean
  /** The absolute folder that will hold the project file. */
  readonly folder: string
}

/** What a template's `TemplateDefs.ini` says about copying it. */
interface TemplateRules {
  /** Folders and files to leave out, relative to the template, in lower case. */
  readonly ignored: readonly string[]
  /** The shared content it needs. */
  readonly packs: readonly string[]
  /** The shared content of each variant, by its name. */
  readonly variants: ReadonlyMap<string, readonly string[]>
}

/** One line of a config file that a new project gets. */
interface Setting {
  readonly section: string
  readonly key: string
  readonly value: string
  /** `set` replaces the template's value, `default` keeps it, and `add` appends one more value to a list. */
  readonly mode: 'set' | 'default' | 'add'
}

/** Files whose name and text carry the template's name. */
const NAMED_FILES = new Set(['.cpp', '.h', '.ini', '.cs'])

/** What a new project adds to its folder; a folder that holds one of them holds a project already. */
const PROJECT_ENTRIES = ['Config', 'Content', 'Source'] as const

/**
 * The rules of a new project's `.gitignore` for what Unreal writes while it works, which no version or backup needs: the
 * folders beside the project file, and what a build of a plugin's code works with. Folders of such names elsewhere are
 * the project's own: a plugin that came built has its libraries in `Binaries`.
 */
const IGNORE_RULES = ['/Binaries/', '/DerivedDataCache/', '/Intermediate/', '/Saved/', '/Plugins/*/Intermediate/'] as const

/** Epic's plugin that reads racing wheels and other controllers on Windows through Microsoft's GameInput. */
const GAME_INPUT = 'GameInputWindows'

/** Longest project name that Unreal accepts. */
const NAME_CHARS = 20

/** Names that Unreal refuses because a platform has them. */
const PLATFORM_NAMES = new Set(['windows', 'mac', 'ios', 'tvos', 'visionos', 'android', 'linux', 'linuxarm64'])

const RENDERER = '/Script/Engine.RendererSettings'
const HARDWARE = '/Script/HardwareTargeting.HardwareTargetingSettings'
const WINDOWS = '/Script/WindowsTargetPlatform.WindowsTargetSettings'
const ENGINE = '/Script/Engine.Engine'
const INTERFACE = '/Script/Engine.UserInterfaceSettings'
const VARIABLES = 'ConsoleVariables'

/** The settings that Unreal gives every new project for a desktop computer at its highest quality. */
const NEW_PROJECT: readonly Setting[] = [
  { section: HARDWARE, key: 'TargetedHardwareClass', value: 'Desktop', mode: 'set' },
  { section: HARDWARE, key: 'DefaultGraphicsPerformance', value: 'Maximum', mode: 'set' },
  { section: RENDERER, key: 'r.GenerateMeshDistanceFields', value: 'True', mode: 'set' },
  { section: RENDERER, key: 'r.DynamicGlobalIlluminationMethod', value: '1', mode: 'set' },
  { section: RENDERER, key: 'r.ReflectionMethod', value: '1', mode: 'set' },
  { section: WINDOWS, key: 'DefaultGraphicsRHI', value: 'DefaultGraphicsRHI_DX12', mode: 'default' },
  { section: RENDERER, key: 'r.SkinCache.CompileShaders', value: 'True', mode: 'default' },
  { section: RENDERER, key: 'r.RayTracing', value: 'True', mode: 'default' },
  { section: RENDERER, key: 'r.RayTracing.RayTracingProxies.ProjectEnabled', value: 'True', mode: 'default' },
  { section: RENDERER, key: 'r.Substrate', value: 'True', mode: 'default' },
  { section: RENDERER, key: 'r.Substrate.ProjectGBufferFormat', value: '0', mode: 'default' },
  { section: RENDERER, key: 'r.Shadow.Virtual.Enable', value: '1', mode: 'set' },
  { section: RENDERER, key: 'r.DefaultFeature.AutoExposure.ExtendDefaultLuminanceRange', value: 'True', mode: 'default' },
  { section: RENDERER, key: 'r.DefaultFeature.LocalExposure.HighlightContrastScale', value: '0.8', mode: 'default' },
  { section: RENDERER, key: 'r.DefaultFeature.LocalExposure.ShadowContrastScale', value: '0.8', mode: 'default' },
]

/** The settings that a blank project gets besides. */
const BLANK_PROJECT: readonly Setting[] = [
  { section: '/Script/WorldPartitionEditor.WorldPartitionEditorSettings', key: 'CommandletClass', value: 'Class\'/Script/UnrealEd.WorldPartitionConvertCommandlet\'', mode: 'set' },
  { section: INTERFACE, key: 'bAuthorizeAutomaticWidgetVariableCreation', value: 'False', mode: 'set' },
  { section: INTERFACE, key: 'FontDPIPreset', value: 'Standard', mode: 'set' },
  { section: INTERFACE, key: 'FontDPI', value: '72', mode: 'set' },
]

/** The names of the shared content in a `SharedContentPacks` value. */
function packNames(value: string): string[] {
  return [...value.matchAll(/MountName="([^"]+)"/gu)].map(match => match[1] as string)
}

async function readRules(folder: string, template: string): Promise<TemplateRules> {
  const ignored: string[] = []
  const packs: string[] = []
  const variants = new Map<string, readonly string[]>()
  for (const line of (await readUnrealText(join(folder, 'Config', 'TemplateDefs.ini'))).text.split(/\r?\n/u)) {
    const skip = /^(?:FoldersToIgnore|FilesToIgnore)="?([^"]+)"?$/u.exec(line.trim())?.[1]
    if (skip !== undefined) ignored.push(skip.replace('%TEMPLATENAME%', template).toLowerCase())
    if (line.startsWith('SharedContentPacks=')) packs.push(...packNames(line))
    const variant = /^Variants=\(Name="([^"]+)"/u.exec(line)?.[1]
    if (variant !== undefined) variants.set(variant, packNames(line))
  }
  return { ignored, packs, variants }
}

/** Every file below a folder, relative to it, with `/` separators. */
async function filesBelow(folder: string, inner = ''): Promise<string[]> {
  const files: string[] = []
  for (const entry of await listFolder(join(folder, inner))) {
    const path = inner === '' ? entry.name : `${inner}/${entry.name}`
    if (entry.isDirectory()) files.push(...await filesBelow(folder, path))
    else files.push(path)
  }
  return files
}

/** Copy a file and create its folder; the copy takes no space of its own on a volume that shares blocks. */
async function copy(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true })
  await copyFile(from, to, constants.COPYFILE_FICLONE)
}

/** Put the project's name in place of the template's, in the same case. */
function renamed(text: string, template: string, name: string): string {
  return text.replace(new RegExp(template, 'giu'), (found) => {
    if (found === template.toUpperCase()) return name.toUpperCase()
    return found === template.toLowerCase() ? name.toLowerCase() : name
  })
}

/**
 * Copy the template's own files under the project's name.
 * @returns the C++ classes that got a new name, each with its old one, which the template's assets still refer to.
 */
async function copyTemplate(
  from: string, template: string, name: string, to: string, ignored: readonly string[], signal: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const classes = new Map<string, string>()
  for (const file of await filesBelow(from)) {
    signal.throwIfAborted()
    const lower = file.toLowerCase()
    if (ignored.some(skip => lower === skip || lower.startsWith(`${skip}/`))) continue
    if (!NAMED_FILES.has(extname(file))) {
      await copy(join(from, file), join(to, file))
      continue
    }
    const target = renamed(file, template, name)
    const { text, mark } = await readUnrealText(join(from, file))
    await mkdir(dirname(join(to, target)), { recursive: true })
    await writeFile(join(to, target), unrealTextBytes({ text: renamed(text, template, name), mark }))
    // A header that Unreal's header tool reads declares a class with the file's name.
    const declares = file.endsWith('.h') && baseName(target) !== baseName(file) && text.toLowerCase().includes('.generated.h"')
    if (declares) classes.set(baseName(file), baseName(target))
  }
  return classes
}

function baseName(file: string): string {
  return file.slice(file.lastIndexOf('/') + 1, file.lastIndexOf('.'))
}

/**
 * Copy content that Epic's templates share, such as the mannequin characters, to `Content/<pack>`; the actors and
 * objects that Unreal keeps in files of their own go below the folders it looks for them in.
 */
async function copyPack(engine: UnrealEngine, pack: string, to: string, signal: AbortSignal): Promise<void> {
  const resources = join(engine.root, 'Templates', 'TemplateResources')
  const high = join(resources, 'High', pack)
  const from = await exists(high, 'folder') ? high : join(resources, 'Standard', pack)
  for (const folder of ['Content', '__ExternalActors__', '__ExternalObjects__']) {
    const target = folder === 'Content' ? join('Content', pack) : join('Content', folder, pack)
    for (const file of await filesBelow(join(from, folder))) {
      signal.throwIfAborted()
      await copy(join(from, folder, file), join(to, target, file))
    }
  }
}

/**
 * Change a config file.
 * @param text - the file's text.
 * @param settings - the settings; one whose section is missing adds it at the end.
 * @returns the new text, with the line ends of the old one.
 */
function withSettings(text: string, settings: readonly Setting[]): string {
  const lines = text.split(/\r?\n/u)
  for (const { section, key, value, mode } of settings) {
    const line = `${key}=${value}`
    const start = lines.findIndex(candidate => candidate.trim() === `[${section}]`)
    if (start === -1) {
      lines.push(`[${section}]`, line, '')
      continue
    }
    const next = lines.findIndex((candidate, index) => index > start && candidate.trim().startsWith('['))
    const end = next === -1 ? lines.length : next
    const found = mode === 'add' ? -1 : lines.findIndex((candidate, index) => index > start && index < end && candidate.trim().startsWith(`${key}=`))
    if (found === -1) lines.splice(start + 1, 0, line)
    else if (mode === 'set') lines[found] = line
  }
  return lines.join(text.includes('\r\n') ? '\r\n' : '\n')
}

async function changeConfig(project: string, file: string, settings: readonly Setting[]): Promise<void> {
  const path = join(project, 'Config', file)
  const { text, mark } = await readUnrealText(path)
  await writeFile(path, unrealTextBytes({ text: withSettings(text, settings), mark }))
}

/** The identity that Unreal gives each project, in the form its settings hold it. */
function projectId(): string {
  return randomBytes(16).toString('hex').toUpperCase()
}

/** Check a new project's name, which also names its C++ code. */
function checkName(name: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/u.test(name) || name.length > NAME_CHARS || PLATFORM_NAMES.has(name.toLowerCase())) {
    throw argumentError(`name must start with a letter, hold letters, digits, and _ alone, be at most ${NAME_CHARS} characters long, and name no platform, unlike ${JSON.stringify(name)}.`)
  }
}

/**
 * Refuse a folder in which a new project would overwrite something or lie inside another project. Names count in any
 * letter case, since most volumes take `content` and `Content` for the same folder.
 */
async function checkFolder(folder: string): Promise<void> {
  const taken = (await listFolder(folder)).find(({ name }) => {
    const lower = name.toLowerCase()
    return lower.endsWith('.uproject') || PROJECT_ENTRIES.some(entry => entry.toLowerCase() === lower)
  })
  if (taken !== undefined) {
    throw new UnrealError(`${folder} already holds ${taken.name}, so no new project can go there. Pass another folder.`, UNREAL_ERROR.project)
  }
}

/** The shared content of the project's variant, and refuse a variant that its template lacks. */
function variantPacks(rules: TemplateRules, project: NewProject): readonly string[] {
  if (project.variant === undefined) return []
  if (project.cpp) throw argumentError('The C++ templates hold every variant, so leave variant out with cpp.')
  const packs = rules.variants.get(project.variant)
  if (packs === undefined) {
    const names = [...rules.variants.keys()]
    throw argumentError(`The ${project.template} template has ${names.length === 0 ? 'no variants' : `the variants ${names.join(', ')}`}, not ${JSON.stringify(project.variant)}.`)
  }
  return packs
}

/**
 * The settings that open a variant's own map. Epic's project browser leaves the template's plain map as the one that a
 * game opens, although the variant's map holds what the user picked it for.
 */
async function variantMap(folder: string, packs: readonly string[], signal: AbortSignal): Promise<readonly Setting[]> {
  const maps = (await projectMaps(folder, signal)).filter(map => packs.some(pack => map.startsWith(`/Game/${pack}/`)))
  const [map] = maps
  if (map === undefined || maps.length > 1) return []
  const value = `${map}.${map.slice(map.lastIndexOf('/') + 1)}`
  return ['GameDefaultMap', 'EditorStartupMap'].map(key => ({ section: '/Script/EngineSettings.GameMapsSettings', key, value, mode: 'set' }))
}

/** Write the project into an empty folder. */
async function writeProject(engine: UnrealEngine, project: NewProject, to: string, signal: AbortSignal): Promise<void> {
  const template = `${TEMPLATES[project.template]}${project.cpp ? '' : 'BP'}`
  const from = join(engine.root, 'Templates', template)
  if (!await exists(from, 'folder')) {
    if (engine.own !== undefined) {
      throw new UnrealError(`WASD Engine's managed Unreal build is missing the ${template} template. Try another project template.`, UNREAL_ERROR.unavailable)
    }
    throw new UnrealError(`This Unreal Engine has no ${template} template. Add "Templates and Feature Packs" to the installation's options in the Epic Games Launcher.`, UNREAL_ERROR.unavailable)
  }
  const { name } = project
  const rules = await readRules(from, template)
  const ofVariant = variantPacks(rules, project)
  const classes = await copyTemplate(from, template, name, to, rules.ignored, signal)
  for (const pack of [...rules.packs, ...ofVariant]) await copyPack(engine, pack, to, signal)
  await mkdir(join(to, 'Content'), { recursive: true })
  await changeConfig(to, 'DefaultEngine.ini', [
    ...NEW_PROJECT,
    ...project.template === 'blank' ? BLANK_PROJECT : [],
    ...await variantMap(to, ofVariant, signal),
    // The template's maps and Blueprints name its C++ classes by the template's name.
    { section: ENGINE, key: '+ActiveGameNameRedirects', value: `(OldGameName="${template}",NewGameName="/Script/${name}")`, mode: 'add' },
    { section: ENGINE, key: '+ActiveGameNameRedirects', value: `(OldGameName="/Script/${template}",NewGameName="/Script/${name}")`, mode: 'add' },
    ...[...classes].map(([from, to]): Setting => ({
      section: ENGINE, key: '+ActiveClassRedirects', value: `(OldClassName="${from}",NewClassName="${to}")`, mode: 'add',
    })),
  ])
  await changeConfig(to, 'DefaultGame.ini', [
    { section: '/Script/EngineSettings.GeneralProjectSettings', key: 'ProjectID', value: projectId(), mode: 'set' },
    { section: '/Script/EngineSettings.GeneralProjectSettings', key: 'ProjectName', value: name, mode: 'set' },
    ...project.template === 'blank'
      ? [{ section: '/Script/CommonUI.CommonUISettings', key: 'CommonButtonAcceptKeyHandling', value: 'TriggerClick', mode: 'set' } as const]
      : [],
    ...['CheckKeyboardFocusAndParentage', 'DisallowUserFocusedWidgetForPendingFocusRecipient', 'FallbackToDesiredOnAutoRestoreFailure']
      .map((key): Setting => ({ section: VARIABLES, key: `CommonUI.${key}`, value: '1', mode: 'set' })),
  ])
  // Epic's templates are project files of this engine, so their modules and plugins have names. Unreal's packaging takes
  // a project with a "Modules" list for one with C++ code, also when the list is empty, as in Epic's blank template.
  const { Modules: templateModules, ...descriptor } = JSON.parse((await readUnrealText(join(from, `${template}.uproject`))).text) as {
    readonly Modules?: ReadonlyArray<{ readonly Name: string }>
    readonly Plugins?: ReadonlyArray<{ readonly Name: string }>
  }
  const modules = templateModules?.map(module => ({ ...module, Name: renamed(module.Name, template, name) })) ?? []
  const { own } = engine
  const { Plugins: plugins = [] } = descriptor
  const leftOut = own === undefined ? [] : plugins.filter(plugin => !keepsTemplatePlugin(own, plugin))
  if (leftOut.some(plugin => plugin.Name === GAME_INPUT)) {
    // The template has a packaged game bring the installer of GameInput, which only that plugin uses.
    await changeConfig(to, 'DefaultEngine.ini', [{ section: 'GameInput', key: 'IncludeRedistFiles', value: 'False', mode: 'set' }])
  }
  await writeFile(join(to, `${name}.uproject`), `${JSON.stringify({
    ...descriptor,
    EngineAssociation: engineRelease(engine),
    ...modules.length === 0 ? {} : { Modules: modules },
    ...leftOut.length === 0 ? {} : { Plugins: plugins.filter(plugin => !leftOut.includes(plugin)) },
  }, undefined, '\t')}\n`)
}

/** An ignore rule without a slash at its start or end, to compare it with another. */
function bareRule(rule: string): string {
  return rule.trim().replace(/^\/|\/$/gu, '')
}

/** Keep what Unreal writes out of the project's versions, after the rules that the folder already has. */
async function ignoreGenerated(folder: string): Promise<void> {
  const file = join(folder, '.gitignore')
  const { text: rules, mark }: UnrealText = await exists(file, 'file') ? await readUnrealText(file) : { text: '', mark: undefined }
  const ignored = new Set(rules.split('\n').map(bareRule))
  const missing = IGNORE_RULES.filter(rule => !ignored.has(bareRule(rule)))
  if (missing.length === 0) return
  const text = `${rules}${rules === '' || rules.endsWith('\n') ? '' : '\n'}${missing.map(rule => `${rule}\n`).join('')}`
  await writeFile(file, unrealTextBytes({ text, mark }))
}

/** Move a finished project into its folder; when one of its entries cannot move, the folder gets none of them. */
async function moveProject(from: string, folder: string): Promise<void> {
  const moved: string[] = []
  try {
    for (const { name } of await listFolder(from)) {
      await moveFolder(join(from, name), join(folder, name))
      moved.push(join(folder, name))
    }
  } catch (error) {
    for (const entry of moved) await removeUnneeded(entry)
    throw error
  }
}

/**
 * Create a project.
 * @param engine - the installed engine, whose templates it copies.
 * @param project - what to create.
 * @param workFolders - the folders in which new projects come together.
 * @param signal - cancellation; nothing stays behind.
 * @returns the absolute project file.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for a name or variant that cannot be used and for C++ with WASD Engine's own
 *   build, which has no compilers, and `UNREAL_PROJECT` when the folder holds a project or Unreal misreads its path.
 */
export async function createProject(
  engine: UnrealEngine, project: NewProject, workFolders: WorkFolders, signal: AbortSignal,
): Promise<string> {
  const { folder, name } = project
  const file = join(folder, `${name}.uproject`)
  checkName(name)
  checkProjectPath(file, engine.platform.name)
  if (project.cpp && engine.own !== undefined) {
    throw argumentError('WASD Engine\'s own build of Unreal Engine comes without compilers, so its games are made with Blueprints alone: leave cpp out. '
      + `For C++, ${externalEngineSteps(engine)}`)
  }
  await checkFolder(folder)
  await mkdir(folder, { recursive: true })
  // The project comes together beside its place, so a failure leaves nothing there.
  await workFolders.use('new-project', folder, signal, async (work, signal) => {
    // The work folder holds a file of its own, which is no part of the project.
    const made = join(work, 'project')
    await writeProject(engine, project, made, signal)
    signal.throwIfAborted()
    await ignoreGenerated(folder)
    await moveProject(made, folder)
  })
  return file
}
