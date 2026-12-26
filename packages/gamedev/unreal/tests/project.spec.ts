import { chmod, mkdir, realpath, rm, symlink, utimes } from 'node:fs/promises'
import { join, parse } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  changedFiles, checkMap, editorFiles, findProjectFile, gameFiles, projectLogCategories, projectMaps, readProject, resolveProject,
  type UnrealProject,
} from '../src/project.ts'
import { type Files, going, scratch, utf16, writeFiles } from './scratch.ts'

vi.mock('node:fs/promises', { spy: true })

const MAPS = '[/Script/Engine.Engine]\nGameDefaultMap=/Wrong/Section\n\n[/Script/EngineSettings.GameMapsSettings]\nEditorStartupMap=/Game/Maps/Edit.Edit\nGameDefaultMap=/Game/Maps/Level1.Level1\n'

describe('finding a project', () => {
  it('finds the nearest project file, up to three folders down, and skips generated folders', async () => {
    const folder = await scratch()
    expect(await findProjectFile(folder, going)).toBeUndefined()
    await writeFiles(folder, { 'a/b/c/d/Deep.uproject': '{}', 'Saved/Copy.uproject': '{}', '.hidden/Hidden.uproject': '{}' })
    expect(await findProjectFile(folder, going)).toBeUndefined()
    await writeFiles(folder, { 'z/y/x/Third.uproject': '{}' })
    expect(await findProjectFile(folder, going)).toBe(join(folder, 'z/y/x/Third.uproject'))
    // On a disk such as an exFAT one, a Mac keeps a file beside the project's that sorts before it.
    await writeFiles(folder, { 'games/Near.uproject': '{}', 'games/._Near.uproject': 'Mac OS X' })
    expect(await findProjectFile(folder, going)).toBe(join(folder, 'games/Near.uproject'))
    // The path of a project's file is that project, whatever else its folder holds.
    expect(await findProjectFile(join(folder, 'z/y/x/Third.uproject'), going)).toBe(join(folder, 'z/y/x/Third.uproject'))
    expect(await findProjectFile(join(folder, 'z/y/x/Absent.uproject'), going)).toBeUndefined()
  })

  it('stops when the call is cancelled', async () => {
    await expect(findProjectFile(await scratch(), AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
  })

  it('takes a folder or the project file itself, relative to the working directory', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'game/Race.uproject': '{}', 'game/Config/DefaultEngine.ini': MAPS, 'game/Source/RaceEditor.Target.cs': '', 'game/Source/Race.Target.cs': '' })
    const race = { dir: join(folder, 'game'), file: join(folder, 'game/Race.uproject'), name: 'Race', map: '/Game/Maps/Level1', editorTarget: 'RaceEditor' }
    expect(await resolveProject(folder, undefined, going)).toEqual(race)
    expect(await resolveProject(folder, 'game', going)).toEqual(race)
    expect(await resolveProject(folder, 'game/Race.uproject', going)).toEqual(race)
    expect(await resolveProject('/', join(folder, 'game'), going)).toEqual(race)
    await expect(resolveProject(folder, 'game/Other.uproject', going)).rejects.toMatchObject({ code: 'UNREAL_PROJECT', message: expect.stringContaining('unreal_project') as string })
  })

  it('reads a project without settings, without a map, and without code', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'Plain.uproject': '{}' })
    const plain = { dir: folder, file: join(folder, 'Plain.uproject'), name: 'Plain' }
    expect(await readProject(plain.file)).toEqual(plain)
    await writeFiles(folder, { 'Config/DefaultEngine.ini': '[/Script/EngineSettings.GameMapsSettings]\nOther=1\n' })
    expect(await readProject(plain.file)).toEqual(plain)
  })

  /** The file of a build target, as Epic's templates have it. */
  const target = (type: string, before = ''): string =>
    `${before}using UnrealBuildTool;\n\npublic class RaceTarget : TargetRules\n{\n\tpublic RaceTarget(TargetInfo Target) : base(Target)\n\t{\n\t\tType = TargetType.${type};\n\t}\n}\n`

  it.each<[string, string, Files, string | undefined]>([
    ['the editor\'s target of a project whose own name ends in Editor', 'TrackEditor', { 'TrackEditor.Target.cs': target('Game'), 'TrackEditorEditor.Target.cs': target('Editor') }, 'TrackEditorEditor'],
    ['no target for such a project with a game alone', 'TrackEditor', { 'TrackEditor.Target.cs': target('Game') }, undefined],
    ['an editor\'s target with a name of its own', 'Race', { 'Race.Target.cs': target('Game'), 'RaceServer.Target.cs': target('Server'), 'Workshop.Target.cs': target('Editor') }, 'Workshop'],
    ['the type outside comments', 'Race', {
      'AEditor.Target.cs': target('Game', '// Type = TargetType.Editor;\n/* Not\n * Type = TargetType.Editor;\n */\n'), 'Race.Target.cs': target('Editor', '// Type = TargetType.Game;\n'),
    }, 'Race'],
    ['the type that a target sets, not one that it compares', 'Race', {
      'Race.Target.cs': target('Game').replace('Type =', 'if (Target.Type == TargetType.Editor) bUseChecks = true;\n\t\tType ='), 'RaceTools.Target.cs': target('Editor').replace('Type = ', 'this.Type=UnrealBuildTool.'),
    }, 'RaceTools'],
    ['targets in UTF-16', 'TrackEditor', { 'TrackEditor.Target.cs': utf16(target('Game', '// © Köln\r\n')), 'TrackEditorEditor.Target.cs': utf16(target('Editor', '// © Köln\r\n')) }, 'TrackEditorEditor'],
    ['the project\'s own among several', 'Race', { 'CityEditor.Target.cs': target('Editor'), 'RaceEditor.Target.cs': target('Editor') }, 'RaceEditor'],
    ['the first among several with other names', 'Race', { 'Town.Target.cs': target('Editor'), 'City.Target.cs': target('Editor') }, 'City'],
    ['by its name a target that leaves the type to the one that it extends', 'TrackEditor', { 'TrackEditor.Target.cs': target('Game'), 'TrackEditorEditor.Target.cs': 'public class TrackEditorEditorTarget : ToolsTarget {}' }, 'TrackEditorEditor'],
    ['no file that macOS keeps beside a target on another system\'s disk', 'Race', { '._RaceEditor.Target.cs': 'Mac OS X', 'RaceEditor.Target.cs': target('Editor') }, 'RaceEditor'],
    ['a target in any letter case', 'Race', { 'RaceEditor.target.cs': target('Editor') }, 'RaceEditor'],
  ])('builds the editor with %s', async (_case, name, targets, editorTarget) => {
    const folder = await scratch()
    await writeFiles(folder, { [`${name}.uproject`]: '{}' })
    await writeFiles(join(folder, 'Source'), targets)
    expect((await readProject(join(folder, `${name}.uproject`))).editorTarget).toBe(editorTarget)
  })

  it.each([
    ['=TownEditor', 'TownEditor'], [' = "TownEditor"', 'TownEditor'], ['=Shared', 'Shared'], ['=Race', 'RaceEditor'], ['=Gone', 'RaceEditor'],
  ])('builds the editor with the one of several targets that DefaultEditorTarget%s in the settings names, if there is one', async (chosen, editorTarget) => {
    const folder = await scratch()
    await writeFiles(folder, {
      'Race.uproject': '{}', 'Source/Race.Target.cs': target('Game'), 'Source/Shared.Target.cs': 'public class SharedTarget : TownEditorTarget {}',
      'Source/CityEditor.Target.cs': target('Editor'), 'Source/RaceEditor.Target.cs': target('Editor'), 'Source/TownEditor.Target.cs': target('Editor'),
      'Config/DefaultEngine.ini': `${MAPS}\nDefaultEditorTarget=Shared\n[/Script/BuildSettings.BuildSettings]\nDefaultGameTarget=Race\nDefaultEditorTarget${chosen}\n`,
    })
    expect(await readProject(join(folder, 'Race.uproject'))).toMatchObject({ map: '/Game/Maps/Level1', editorTarget })
  })

  it('reads settings in UTF-16', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'Race.uproject': '{}', 'Config/DefaultEngine.ini': utf16(`; Köln\r\n${MAPS}`) })
    expect(await readProject(join(folder, 'Race.uproject'))).toMatchObject({ map: '/Game/Maps/Level1' })
  })

  it.each([
    ['/Game/マップ/レベル1.レベル1', '/Game/マップ/レベル1'], ['"/Game/Karten/Übungsplatz.Übungsplatz"', '/Game/Karten/Übungsplatz'], ['/Game/Maps/Level+1', '/Game/Maps/Level+1'],
    // A call could not name these, and a part of such a name could be another map's.
    ['/Game/My Maps/Level1.Level1', undefined], ['/Game/A=B/Level1.Level1', undefined], ['/Game/Maps/Level1 2', undefined],
  ])('names the map %s of the settings only if a call can', async (value, map) => {
    const folder = await scratch()
    await writeFiles(folder, { 'Race.uproject': '{}', 'Config/DefaultEngine.ini': `[/Script/EngineSettings.GameMapsSettings]\nGameDefaultMap=${value}\n` })
    expect((await readProject(join(folder, 'Race.uproject'))).map).toBe(map)
  })

  it('reports settings that are no file', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'Plain.uproject': '{}' })
    await mkdir(join(folder, 'Config/DefaultEngine.ini'), { recursive: true })
    await expect(readProject(join(folder, 'Plain.uproject'))).rejects.toMatchObject({ code: 'EISDIR' })
  })
})

describe('log categories', () => {
  it('finds the ones that the project\'s own code declares', async () => {
    const folder = await scratch()
    await writeFiles(folder, {
      'Code.uproject': '{}',
      'Source/Code/Code.h': 'DECLARE_LOG_CATEGORY_EXTERN(LogCode, Log, All);\n  DECLARE_LOG_CATEGORY_CLASS( LogInner, Log, All);',
      'Source/Code/Code.cpp': 'DEFINE_LOG_CATEGORY(LogCode);\nDEFINE_LOG_CATEGORY_STATIC(LogLocal, Log, All);',
      'Source/Code/Huge.cpp': `DEFINE_LOG_CATEGORY_STATIC(LogHuge, Log, All);${' '.repeat(1024 * 1024)}`,
      'Source/Code/Wide.cpp': utf16('// Köln\r\nDEFINE_LOG_CATEGORY_STATIC(LogWide, Log, All);'),
      'Source/Code/notes.txt': 'DEFINE_LOG_CATEGORY_STATIC(LogNotes, Log, All);',
      'Plugins/Other/Source/Other.cpp': 'DEFINE_LOG_CATEGORY_STATIC(LogOther, Log, All);',
    })
    const project = await readProject(join(folder, 'Code.uproject'))
    expect(await projectLogCategories(project, going)).toEqual([])
    await writeFiles(folder, { 'Source/CodeEditor.Target.cs': '' })
    expect(await projectLogCategories(await readProject(project.file), going)).toEqual(['LogLocal', 'LogCode', 'LogInner', 'LogWide'])
  })
})

describe('the files on disk', () => {
  const BEFORE = new Date('2026-12-01T00:00:00Z')
  const AFTER = new Date('2026-12-03T00:00:00Z')

  interface OldProject {
    readonly project: UnrealProject
    /** Change a file. */
    readonly touch: (path: string, time?: Date) => Promise<void>
  }

  /** A project whose files are all old, in a folder whose name says nothing about them. */
  async function oldProject(): Promise<OldProject> {
    const folder = join(await scratch(), 'Source', 'Game')
    const files = {
      'Game.uproject': '{}', 'Config/DefaultEngine.ini': '', 'Content/Maps/Level.umap': '', 'Source/Game/Game.cpp': '',
      'Plugins/Tool/Tool.uplugin': '{}', 'Plugins/Tool/Config/Tool.ini': '', 'Plugins/Tool/Source/Tool.cpp': '', 'Plugins/Tool/Content/Tool.uasset': '',
      'Saved/Logs/Game.log': '', 'Intermediate/Build.txt': '', '.vscode/settings.json': '', 'Content/.DS_Store': '',
    }
    await writeFiles(folder, files)
    const touch = (path: string, time = AFTER): Promise<void> => utimes(join(folder, path), time, time)
    for (const path of Object.keys(files)) await touch(path, BEFORE)
    return { project: await readProject(join(folder, 'Game.uproject')), touch }
  }

  it('lists the game\'s own files that changed, came, or went, in name order', async () => {
    const { project, touch } = await oldProject()
    const before = await gameFiles(project, going)
    expect(changedFiles(before, await gameFiles(project, going))).toEqual([])
    for (const path of ['Source/Game/Game.cpp', 'Saved/Logs/Game.log', 'Intermediate/Build.txt', '.vscode/settings.json', 'Content/.DS_Store']) await touch(path)
    await rm(join(project.dir, 'Content/Maps/Level.umap'))
    await writeFiles(project.dir, { 'Plugins/New.uplugin': '{}' })
    expect(changedFiles(before, await gameFiles(project, going))).toEqual(['Content/Maps/Level.umap', 'Plugins/New.uplugin', 'Source/Game/Game.cpp'])
    await expect(gameFiles(project, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
  })

  it('takes every folder in Content for the game\'s own, but none of another tool', async () => {
    const { project } = await oldProject()
    const before = await gameFiles(project, going)
    const own = ['Content/Binaries/Level2.umap', 'Content/Maps/Saved/Level3.umap', 'Plugins/Tool/Content/Saved/Tool.uasset']
    for (const path of [...own, 'Plugins/Tool/Saved/Tool.log', 'Content/Scripts/node_modules/a.js', 'Content/.git/b']) await writeFiles(project.dir, { [path]: '' })
    expect(changedFiles(before, await gameFiles(project, going))).toEqual(own)
    expect(await projectMaps(project.dir, going)).toEqual(['/Game/Binaries/Level2', '/Game/Maps/Level', '/Game/Maps/Saved/Level3'])
  })

  it('lists the maps that a call can name', async () => {
    const { project } = await oldProject()
    for (const name of ['レベル1', 'Level 2', 'A$', 'TestCommandlet']) await writeFiles(project.dir, { [`Content/Maps/${name}.umap`]: '' })
    expect(await projectMaps(project.dir, going)).toEqual(['/Game/Maps/Level', '/Game/Maps/レベル1'])
  })

  it('knows what an editor reads: the code apart from the files that it writes itself', async () => {
    const { project } = await oldProject()
    await writeFiles(project.dir, {
      'Content/Source/Rock.uasset': '', 'Content/Textures/Rock.png': '', 'Plugins/Group/Other/Content/Source/Rock.uasset': '',
      'Plugins/Group/Other/Source/Content/Other.cpp': '', 'Plugins/Tool/Resources/Icon.png': '', 'Plugins/Tool/Saved/Tool.uasset': '', 'Saved/Autosaves/Level.umap': '',
    })
    const { code, data } = await editorFiles(project, going)
    expect([...code.states.keys()].sort()).toEqual(['Plugins/Group/Other/Source/Content/Other.cpp', 'Plugins/Tool/Source/Tool.cpp', 'Source/Game/Game.cpp'])
    expect([...data.states.keys()].sort()).toEqual([
      'Config/DefaultEngine.ini', 'Content/Maps/Level.umap', 'Content/Source/Rock.uasset', 'Game.uproject', 'Plugins/Group/Other/Content/Source/Rock.uasset',
      'Plugins/Tool/Config/Tool.ini', 'Plugins/Tool/Content/Tool.uasset', 'Plugins/Tool/Tool.uplugin',
    ])
    await expect(editorFiles(project, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
  })

  it('takes a link for what it leads to, but in the project\'s own folder only one in the place of a folder that Unreal reads', async () => {
    const { project } = await oldProject()
    const elsewhere = join(project.dir, '..', 'Elsewhere')
    await writeFiles(elsewhere, {
      'Tool/Tool.uplugin': '{}', 'Tool/Source/Tool.cpp': '', 'Tool/Saved/Tool.log': '', 'Rock.uasset': '', 'Maps/Far.umap': '', 'Config/DefaultGame.ini': '', 'Engine/Core.cpp': '',
    })
    const link = (target: string, path: string): Promise<void> => symlink(target, join(project.dir, path), 'junction')
    await link(join(elsewhere, 'Tool'), 'Plugins/Linked')
    await link(join(elsewhere, 'Maps'), 'Content/Far')
    await link(join(elsewhere, 'Engine'), 'Engine')
    await rm(join(project.dir, 'Config'), { recursive: true })
    await link(join(elsewhere, 'Config'), 'Config')
    // Two links that lead to a folder which holds them, one to the whole disk, and one to nothing.
    await link(join(project.dir, 'Content'), 'Content/Again')
    await link(join(project.dir, 'Content'), '../Elsewhere/Maps/Back')
    await link(parse(project.dir).root, 'Content/Disk')
    await link(join(elsewhere, 'gone'), 'Content/Gone')
    const { code, data } = await editorFiles(project, going)
    expect([...code.states.keys()].sort()).toEqual(['Plugins/Linked/Source/Tool.cpp', 'Plugins/Tool/Source/Tool.cpp', 'Source/Game/Game.cpp'])
    expect([...data.states.keys()].sort()).toEqual([
      'Config/DefaultGame.ini', 'Content/Far/Far.umap', 'Content/Maps/Level.umap', 'Game.uproject',
      'Plugins/Linked/Tool.uplugin', 'Plugins/Tool/Config/Tool.ini', 'Plugins/Tool/Content/Tool.uasset', 'Plugins/Tool/Tool.uplugin',
    ])
    expect(await projectMaps(project.dir, going)).toEqual(['/Game/Far/Far', '/Game/Maps/Level'])
    const before = await gameFiles(project, going)
    await writeFiles(elsewhere, { 'Tool/Source/Tool.cpp': 'changed', 'Config/DefaultGame.ini': 'changed', 'Engine/Core.cpp': 'changed' })
    expect(changedFiles(before, await gameFiles(project, going))).toEqual(['Config/DefaultGame.ini', 'Plugins/Linked/Source/Tool.cpp'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('passes over the files of a folder that nobody may enter', async () => {
    const { project } = await oldProject()
    const folder = join(project.dir, 'Content', 'Maps')
    await chmod(folder, 0o444)
    onTestFinished(() => chmod(folder, 0o755))
    const { data } = await editorFiles(project, going)
    expect([...data.states.keys()].filter(path => path.startsWith('Content/'))).toEqual([])
  })

  it('tells a file of another size or another time from what it was', async () => {
    const { project, touch } = await oldProject()
    const before = await editorFiles(project, going)
    await writeFiles(project.dir, { 'Content/Maps/Level.umap': 'another size' })
    await touch('Content/Maps/Level.umap', BEFORE)
    await touch('Source/Game/Game.cpp')
    const now = await editorFiles(project, going)
    expect(changedFiles(before.data, now.data)).toEqual(['Content/Maps/Level.umap'])
    expect(changedFiles(before.code, now.code)).toEqual(['Source/Game/Game.cpp'])
  })

  it('says when the latest was written, unless that is ahead of the clock, as a file from an archive can be', async () => {
    const { project, touch } = await oldProject()
    const latest = async (): Promise<number> => (await editorFiles(project, going)).data.writtenAt
    expect(await latest()).toBe(BEFORE.getTime())
    await touch('Config/DefaultEngine.ini', new Date(Date.now() + 3_600_000))
    expect(await latest()).toBe(BEFORE.getTime())
    await touch('Plugins/Tool/Content/Tool.uasset')
    expect(await latest()).toBe(AFTER.getTime())
  })

  it('leaves out a file or a link that went away since it was listed, and reports a file that cannot be read', async () => {
    const { project } = await oldProject()
    await symlink(join(project.dir, 'Content'), join(project.dir, 'Plugins', 'Linked'), 'junction')
    vi.mocked(realpath).mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' }))
    const { data } = await editorFiles({ ...project, file: join(project.dir, 'Gone.uproject') }, going)
    expect([...data.states.keys()].filter(path => /Gone|Linked/u.test(path))).toEqual([])
    await expect(editorFiles({ ...project, file: `/${'x'.repeat(5000)}` }, going)).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
  })
})

describe('checkMap', () => {
  it('takes package names alone', () => {
    for (const map of ['/Game/Maps/Level1', '/Engine/Maps/Templates/OpenWorld', '/Game/Maps-2/Level+1', '/Game/Commandlets/Level1']) expect(checkMap(map)).toBe(map)
    for (const map of ['Level1', '/Game', '/Game/', '/Game/Maps/', '/Game//Level1', '//host/share/Level1', '/Game/Maps/Level1.umap', '/Game/Maps/Level1?game=X', '-game', '/Game/A B', '']) {
      expect(() => checkMap(map)).toThrow(expect.objectContaining({ code: 'UNREAL_ARGUMENT' }))
    }
  })

  it('takes names in any language, also with accents apart from their letters, as a Mac can keep them', () => {
    for (const map of ['/Game/Karten/Übungsplatz', '/Game/Karten/Übungsplatz'.normalize('NFD'), '/Game/マップ/レベル1', '/Игра/Карты/Уровень1']) expect(checkMap(map)).toBe(map)
  })

  it('refuses names that Unreal takes and misreads on its command line', () => {
    for (const name of ['A\u3000B', 'A\u00A0B', 'A\tB', 'A\u0001B', 'EXEC=B', 'A$B', 'A–B', 'TestCommandlet', 'commandlet']) {
      expect(() => checkMap(`/Game/Maps/${name}`), name).toThrow('or ends in Commandlet, needs another name first, since Unreal misreads that on its command line.')
    }
  })
})
