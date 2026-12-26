import { glob, readdir, readFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { OwnBuild, UnrealEngine } from '../src/engine.ts'
import { exists, moveFolder, readUnrealText } from '../src/files.ts'
import { externalEngineSteps } from '../src/own-project.ts'
import { createProject, type NewProject } from '../src/templates.ts'
import { WorkFolders } from '../src/work-folders.ts'
import { writeTemplates } from './fake-templates.ts'
import { fakePlatform } from './fake-unreal.ts'
import { going, scratch, utf16, writeFiles } from './scratch.ts'

vi.mock(import('../src/files.ts'), async (original) => {
  const files = await original()
  return { ...files, moveFolder: vi.fn(files.moveFolder) }
})

/** WASD Engine's own build, which holds no plugins. */
const OWN: OwnBuild = {
  release: '5.9.1-wasd.1',
  plugins: new Set(),
  runtimePlugins: new Set(),
  gamePlugins: new Set(),
  shaderPlugins: [],
  developerDirs: { Libraries: '', Source: '' },
}

interface Creating {
  readonly engine: UnrealEngine
  readonly folder: string
  readonly workFolders: WorkFolders
  readonly create: (project: Partial<NewProject>, signal?: AbortSignal) => Promise<string>
}

async function setUp(): Promise<Creating> {
  const root = await scratch()
  const engine = { platform: fakePlatform('mac', root), root: join(root, 'UE_5.9'), version: '5.9.1', build: '1' }
  await writeTemplates(engine.root)
  const folder = join(root, 'work', 'race')
  const workFolders = new WorkFolders(join(root, 'records'), 5000)
  const defaults = { name: 'Race', template: 'third_person', variant: undefined, cpp: false, folder } as const
  return {
    engine,
    folder,
    workFolders,
    create: (project, signal = going) => createProject(engine, { ...defaults, ...project }, workFolders, signal),
  }
}

/** Every file below a folder, hidden ones too. */
async function filesOf(folder: string): Promise<string[]> {
  const files: string[] = []
  for await (const entry of glob('**/{*,.*}', { cwd: folder, withFileTypes: true })) if (entry.isFile()) files.push(relative(folder, join(entry.parentPath, entry.name)))
  return files.sort()
}

describe('createProject', () => {
  it('keeps managed build guidance in WASD Engine for C++ projects and missing templates', async () => {
    const { engine, folder, workFolders } = await setUp()
    const own = { ...engine, own: OWN }
    const project = { name: 'Race', template: 'vehicle', variant: undefined, folder } as const
    await expect(createProject(own, { ...project, cpp: false }, workFolders, going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE', message: "WASD Engine's managed Unreal build is missing the TP_VehicleAdvBP template. Try another project template.",
    })
    await expect(createProject(own, { ...project, cpp: true }, workFolders, going)).rejects.toMatchObject({
      code: 'UNREAL_ARGUMENT',
      message: 'WASD Engine\'s own build of Unreal Engine comes without compilers, so its games are made with Blueprints alone: leave cpp out. '
        + `For C++, ${externalEngineSteps(own)}`,
    })
  })

  it('leaves out a plugin that WASD Engine\'s own build packages into no game, and the installer that the plugin needs', async () => {
    const { engine, folder, workFolders, create } = await setUp()
    const wheel = { Name: 'GameInputWindows', Enabled: true, SupportedTargetPlatforms: ['Win64'], TargetDenyList: ['Server'] }
    const others = [{ Name: 'ModelingToolsEditorMode', Enabled: true, TargetAllowList: ['Editor'] }, { Name: 'ChaosVehiclesPlugin', Enabled: true }]
    await writeFiles(join(engine.root, 'Templates', 'TP_VehicleAdvBP'), {
      'TP_VehicleAdvBP.uproject': JSON.stringify({ FileVersion: 3, Plugins: [wheel, ...others] }),
      'Config/TemplateDefs.ini': '',
      'Config/DefaultEngine.ini': '; Include the GameInput redist files on windows targets\n\n[GameInput]\nIncludeRedistFiles=True',
      'Config/DefaultGame.ini': '',
    })
    const own = { ...OWN, runtimePlugins: new Set(['GameInputWindows', 'ModelingToolsEditorMode', 'ChaosVehiclesPlugin']), gamePlugins: new Set(['ChaosVehiclesPlugin']) }
    const made = await createProject({ ...engine, own }, { name: 'Race', template: 'vehicle', variant: undefined, cpp: false, folder }, workFolders, going)
    expect(JSON.parse(await readFile(made, 'utf8'))).toMatchObject({ Plugins: others })
    expect(await readFile(join(folder, 'Config/DefaultEngine.ini'), 'utf8')).toContain('\n[GameInput]\nIncludeRedistFiles=False\n')
    const epics = join(folder, '..', 'epics')
    expect(JSON.parse(await readFile(await create({ template: 'vehicle', folder: epics }), 'utf8'))).toMatchObject({ Plugins: [wheel, ...others] })
    expect(await readFile(join(epics, 'Config/DefaultEngine.ini'), 'utf8')).toContain('\n[GameInput]\nIncludeRedistFiles=True\n')
  })

  it('makes a Blueprint project with the shared content and the settings of a new project', async () => {
    const { folder, create } = await setUp()
    expect(await create({})).toBe(join(folder, 'Race.uproject'))
    expect(await filesOf(folder)).toEqual([
      '.gitignore', 'Config/DefaultEngine.ini', 'Config/DefaultGame.ini', 'Content/Characters/Mannequins/Mesh.uasset', 'Content/LevelPrototyping/Cube.uasset',
      'Content/ThirdPerson/Lvl_ThirdPerson.umap', 'Race.uproject',
    ])
    expect(JSON.parse(await readFile(join(folder, 'Race.uproject'), 'utf8'))).toEqual({ FileVersion: 3, Plugins: [{ Name: 'StateTree', Enabled: true }], EngineAssociation: '5.9' })
    expect(await readFile(join(folder, 'Content/ThirdPerson/Lvl_ThirdPerson.umap'), 'utf8')).toBe('map of TP_ThirdPersonBP')
    const engineIni = await readFile(join(folder, 'Config/DefaultEngine.ini'), 'utf8')
    expect(engineIni).toContain('GameDefaultMap=/Game/ThirdPerson/Lvl_ThirdPerson.Lvl_ThirdPerson')
    // Unreal keeps some of a template's values and replaces others.
    expect(engineIni).toContain('\nr.RayTracing=False')
    expect(engineIni).toContain('\nr.ReflectionMethod=1')
    expect(engineIni).toContain('[/Script/HardwareTargeting.HardwareTargetingSettings]\nDefaultGraphicsPerformance=Maximum\nTargetedHardwareClass=Desktop')
    expect(engineIni).toContain('+ActiveGameNameRedirects=(OldGameName="TP_ThirdPersonBP",NewGameName="/Script/Race")')
    expect(engineIni).not.toContain('ActiveClassRedirects')
    const gameIni = await readFile(join(folder, 'Config/DefaultGame.ini'), 'utf8')
    expect(gameIni).toMatch(/^ProjectID=[0-9A-F]{32}$/mu)
    expect(gameIni).toContain('ProjectName=Race')
    expect(gameIni).not.toContain('CommonButtonAcceptKeyHandling')
  })

  it('adds the content of a variant, with the actors that Unreal keeps in files of their own', async () => {
    const { folder, create } = await setUp()
    await create({ variant: 'Combat' })
    expect(await filesOf(join(folder, 'Content'))).toEqual(expect.arrayContaining([
      'Variant_Combat/Lvl_Combat.umap', '__ExternalActors__/Variant_Combat/Lvl_Combat/A.uasset', '__ExternalObjects__/Variant_Combat/Lvl_Combat/O.uasset',
    ]))
    const engineIni = await readFile(join(folder, 'Config/DefaultEngine.ini'), 'utf8')
    expect(engineIni.match(/^(?:GameDefaultMap|EditorStartupMap)=.*$/gmu)).toEqual([
      'EditorStartupMap=/Game/Variant_Combat/Lvl_Combat.Lvl_Combat', 'GameDefaultMap=/Game/Variant_Combat/Lvl_Combat.Lvl_Combat',
    ])
  })

  it('opens the template\'s own map with a variant that has several or none', async () => {
    const { folder, create } = await setUp()
    for (const variant of ['All', 'Platforming']) {
      await create({ variant, folder: join(folder, variant) })
      expect(await readFile(join(folder, variant, 'Config/DefaultEngine.ini'), 'utf8')).toContain('GameDefaultMap=/Game/ThirdPerson/Lvl_ThirdPerson.Lvl_ThirdPerson')
    }
  })

  it('makes a C++ project under its own name, and keeps the template\'s assets pointing at its classes', async () => {
    const { folder, create } = await setUp()
    await create({ cpp: true })
    expect(await filesOf(join(folder, 'Source'))).toEqual(['Race.Target.cs', 'Race/Other.h', 'Race/Race.h', 'Race/RaceCharacter.h', 'RaceEditor.Target.cs'])
    expect(await readFile(join(folder, 'Source/Race/RaceCharacter.h'), 'utf8')).toBe('#include "RaceCharacter.generated.h"\nclass RACE_API ARaceCharacter; // race')
    expect(JSON.parse(await readFile(join(folder, 'Race.uproject'), 'utf8'))).toMatchObject({ Modules: [{ Name: 'Race', Type: 'Runtime' }] })
    const engineIni = await readFile(join(folder, 'Config/DefaultEngine.ini'), 'utf8')
    expect(engineIni.match(/ActiveClassRedirects=.*/gu)).toEqual(['ActiveClassRedirects=(OldClassName="TP_ThirdPersonCharacter",NewClassName="RaceCharacter")'])
  })

  it('makes a blank project, without the empty list of modules that makes Unreal\'s packaging look for C++ code', async () => {
    const { folder, create } = await setUp()
    await create({ template: 'blank' })
    expect(await filesOf(folder)).toEqual(['.gitignore', 'Config/DefaultEngine.ini', 'Config/DefaultGame.ini', 'Race.uproject'])
    expect(JSON.parse(await readFile(join(folder, 'Race.uproject'), 'utf8'))).toEqual({ FileVersion: 3, EngineAssociation: '5.9' })
    expect(await readFile(join(folder, 'Config/DefaultGame.ini'), 'utf8')).toContain('CommonButtonAcceptKeyHandling=TriggerClick')
    expect(await readFile(join(folder, 'Config/DefaultEngine.ini'), 'utf8')).toContain('FontDPI=72')
  })

  it('keeps the encoding and the line ends of the template\'s settings', async () => {
    const { engine, folder, create } = await setUp()
    await writeFiles(join(engine.root, 'Templates', 'TP_BlankBP'), {
      'TP_BlankBP.uproject': utf16('{"FileVersion": 3, "Description": "Köln", "Modules": []}'),
      'Config/TemplateDefs.ini': utf16('; Köln\r\nFilesToIgnore="%TEMPLATENAME%.uproject"\r\nFilesToIgnore=Config/TemplateDefs.ini\r\nFoldersToIgnore=Media\r\n'),
      'Config/DefaultEngine.ini': utf16('; Köln\r\n[/Script/EngineSettings.GameMapsSettings]\r\nGameDefaultMap=/Engine/Maps/Templates/OpenWorld\r\n'),
      'Config/DefaultGame.ini': '\uFEFF; Köln\n',
      'Media/TP_BlankBP.png': 'left out',
    })
    await create({ template: 'blank' })
    expect(await filesOf(folder)).toEqual(['.gitignore', 'Config/DefaultEngine.ini', 'Config/DefaultGame.ini', 'Race.uproject'])
    expect(JSON.parse(await readFile(join(folder, 'Race.uproject'), 'utf8'))).toEqual({ FileVersion: 3, Description: 'Köln', EngineAssociation: '5.9' })
    const engineIni = await readUnrealText(join(folder, 'Config/DefaultEngine.ini'))
    expect(engineIni).toEqual({ mark: 'utf16le', text: expect.stringMatching(/^; Köln\r\n(?:[^\r\n]*\r\n)*FontDPI=72\r\n(?:[^\r\n]*\r\n)*$/u) as string })
    const gameIni = await readUnrealText(join(folder, 'Config/DefaultGame.ini'))
    expect(gameIni).toEqual({ mark: 'utf8', text: expect.stringMatching(/^; Köln\n(?:[^\r\n]*\n)*ProjectName=Race\n(?:[^\r\n]*\n)*$/u) as string })
  })

  it('keeps what Unreal writes out of the project\'s versions, after the rules that the folder already has, and nothing else', async () => {
    const ignored = async (rules?: string): Promise<string> => {
      const { folder, create } = await setUp()
      if (rules !== undefined) await writeFiles(folder, { '.gitignore': rules })
      await create({})
      return readFile(join(folder, '.gitignore'), 'utf8')
    }
    // A rule without a slash at its start would leave out the libraries of a plugin, and a content folder of that name.
    expect(await ignored()).toBe('/Binaries/\n/DerivedDataCache/\n/Intermediate/\n/Saved/\n/Plugins/*/Intermediate/\n')
    expect(await ignored('mine\n')).toBe('mine\n/Binaries/\n/DerivedDataCache/\n/Intermediate/\n/Saved/\n/Plugins/*/Intermediate/\n')
    expect(await ignored('/Saved/\r\nBinaries')).toBe('/Saved/\r\nBinaries\n/DerivedDataCache/\n/Intermediate/\n/Plugins/*/Intermediate/\n')
    const whole = 'Intermediate/\nSaved\nBinaries/\nPlugins/*/Intermediate\nDerivedDataCache/'
    expect(await ignored(whole)).toBe(whole)
    expect(await ignored('\uFEFFSaved/\n')).toBe('\uFEFFSaved/\n/Binaries/\n/DerivedDataCache/\n/Intermediate/\n/Plugins/*/Intermediate/\n')
  })

  it('keeps what a folder holds, and refuses one that holds a project', async () => {
    const { folder, create } = await setUp()
    // What a Mac kept beside a project that was deleted on another computer is no project.
    await writeFiles(folder, { 'notes.md': 'my notes', '._Old.uproject': 'Mac OS X' })
    await create({})
    expect(await readFile(join(folder, 'notes.md'), 'utf8')).toBe('my notes')
    await expect(create({ name: 'Other' })).rejects.toMatchObject({ code: 'UNREAL_PROJECT', message: expect.stringContaining('already holds') as string })
    const other = join(folder, '..', 'other')
    await writeFiles(other, { 'Other.uproject': '{}' })
    await expect(create({ folder: other })).rejects.toMatchObject({ code: 'UNREAL_PROJECT', message: expect.stringContaining('already holds Other.uproject') as string })
  })

  it('makes nothing in a folder whose path Unreal misreads', async () => {
    const { folder, create } = await setUp()
    const cash = join(folder, 'Cash $ Rush')
    await expect(create({ folder: cash })).rejects.toMatchObject({
      code: 'UNREAL_PROJECT', message: expect.stringContaining(`cannot open ${join(cash, 'Race.uproject')}: it misreads $ in a project's path.`) as string,
    })
    expect(await exists(cash, 'folder')).toBe(false)
  })

  it('refuses a folder whose own entries differ from a project\'s in letter case alone', async () => {
    const { folder, create } = await setUp()
    for (const [entry, file] of [['content', 'page.md'], ['CONFIG', 'mine.ini'], ['Old.UPROJECT', '']] as const) {
      const taken = join(folder, entry)
      await writeFiles(taken, { [join(entry, file)]: 'mine' })
      await expect(create({ folder: taken })).rejects.toThrow(`${taken} already holds ${entry}, so no new project can go there.`)
      expect(await filesOf(taken)).toEqual([join(entry, file)])
    }
  })

  it('takes away what a crash left of an earlier one', async () => {
    const { folder, create } = await setUp()
    const name = 'new-project-0a1b2c'
    await writeFiles(join(folder, '..', '..', 'records'), { [name]: folder })
    await writeFiles(join(folder, `.${name}`), { 'project/Content/Mesh.uasset': 'half' })
    await create({})
    expect((await readdir(folder)).sort()).toEqual(['.gitignore', 'Config', 'Content', 'Race.uproject'])
  })

  it('leaves the folder free for another try when a part of the project cannot move into it', async () => {
    const { folder, create } = await setUp()
    await writeFiles(folder, { 'notes.md': 'my notes' })
    const move = vi.mocked(moveFolder).getMockImplementation()!
    const held = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    vi.mocked(moveFolder).mockImplementationOnce(move).mockImplementationOnce(move).mockRejectedValueOnce(held)
    await expect(create({})).rejects.toBe(held)
    expect(vi.mocked(moveFolder).mock.calls.slice(-3).map(([, to]) => basename(to))).toEqual(['Config', 'Content', 'Race.uproject'])
    expect((await readdir(folder)).sort()).toEqual(['.gitignore', 'notes.md'])
    expect(await create({})).toBe(join(folder, 'Race.uproject'))
  })

  it('refuses names that Unreal does, and variants that the template lacks', async () => {
    const { create } = await setUp()
    for (const name of ['', '1Race', 'My Race', 'A'.repeat(21), 'Windows', 'ios']) await expect(create({ name })).rejects.toMatchObject({ code: 'UNREAL_ARGUMENT' })
    await expect(create({ variant: 'Racing' })).rejects.toThrow('The third_person template has the variants Combat, Platforming, All, not "Racing".')
    await expect(create({ template: 'blank', variant: 'Combat' })).rejects.toThrow('The blank template has no variants, not "Combat".')
    await expect(create({ cpp: true, variant: 'Combat' })).rejects.toThrow('leave variant out with cpp')
  })

  it('says how to get templates that are not installed, and leaves nothing behind', async () => {
    const { folder, create } = await setUp()
    await expect(create({ template: 'vehicle' })).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: expect.stringContaining('Templates and Feature Packs') as string })
    expect(await filesOf(folder)).toEqual([])
    await expect(create({}, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
    expect(await filesOf(folder)).toEqual([])
  })
})
