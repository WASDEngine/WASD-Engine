/**
 * WASD Engine's own build of Unreal Engine refuses a project that needs compilers or a plugin that the build lacks, before
 * Unreal ends over it, and a packaged game that needs code that the game program lacks. It counts what Unreal itself counts.
 */
import { mkdir, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkOwnBuildProject, refuseCode, type OwnBuildUse } from '../src/own-project.ts'
import { readProject } from '../src/project.ts'
import { GAME_TARGETS } from '../src/targets.ts'
import { fakeEngine } from './fake-build.ts'
import { going, scratch, utf16, writeFiles, type Files } from './scratch.ts'

const ENGINE = fakeEngine('mac', '/build', {
  plugins: new Set(['EnhancedInput', 'Paper2D', 'ModelingToolsEditorMode', 'DataRegistry', 'GameInputWindows']),
  runtimePlugins: new Set(['EnhancedInput', 'Paper2D', 'DataRegistry', 'GameInputWindows']),
  gamePlugins: new Set(['EnhancedInput', 'DataRegistry']),
})

/** Packaging for the Mac that the build runs on. */
const PACKAGE: OwnBuildUse = { for: 'package', target: GAME_TARGETS.macos, gamePlugins: ENGINE.own.gamePlugins }

/** Packaging for Windows on that Mac. */
const PACKAGE_WINDOWS: OwnBuildUse = { ...PACKAGE, target: GAME_TARGETS.windows }

/** Links by their paths relative to a folder, each with the path that it leads to. */
type Links = Readonly<Record<string, string>>

/** Write a project of `files` in the folder `Race`, and the links to it. */
async function made(files: Files, links: Links = {}): Promise<string> {
  const folder = join(await scratch(), 'Race')
  await writeFiles(folder, files)
  for (const [link, target] of Object.entries(links)) {
    await mkdir(dirname(join(folder, link)), { recursive: true })
    await symlink(target, join(folder, link), 'junction')
  }
  return folder
}

/** Check a project of `files`. */
async function check(files: Files, use: OwnBuildUse = { for: 'edit' }, links?: Links): Promise<void> {
  await checkOwnBuildProject(ENGINE, await readProject(join(await made(files, links), 'Race.uproject')), use, going)
}

const project = (descriptor: object): string => JSON.stringify({ FileVersion: 3, EngineAssociation: '5.9', ...descriptor })
const plugin = (descriptor: object): string => JSON.stringify({ FileVersion: 3, ...descriptor })

/** A plugin with C++ code that an editor and a game load. */
const CODE = { Modules: [{ Name: 'Tools', Type: 'Runtime' }] }
const TOOLS = 'Plugins/Tools/Tools.uplugin'

/** What a refusal says of plugins with C++ code. */
const coded = (who: string, how: string): string =>
  `${who} with C++ code, which WASD Engine's build of Unreal Engine cannot compile, since it comes without compilers. ${how}, with "Enabled": false in the file's "Plugins" list.`

/** What a refusal says of plugins that the build lacks. */
const lacks = (who: string, how: string): string =>
  `${who}, which WASD Engine's build of Unreal Engine does not have. ${how}, with "Enabled": false in the file's "Plugins" list, or, for a plugin that holds only `
  + 'content, copy its folder into the project\'s Plugins folder, which keeps what the project uses of it.'

describe('a project with WASD Engine\'s own build', () => {
  it('runs and packages a Blueprint game whose plugins the build has', async () => {
    const files = { 'Race.uproject': project({ Plugins: [{ Name: 'EnhancedInput', Enabled: true }, { Name: 'ModelingToolsEditorMode', Enabled: true, TargetAllowList: ['Editor'] }] }) }
    await check(files)
    await check(files, PACKAGE)
  })

  it.each([
    ['its list of modules', { 'Race.uproject': project({ Modules: [{ Name: 'Race', Type: 'Runtime' }] }) }, () => 'the "Modules" list of Race.uproject'],
    ['its Source folder, which declares an editor', { 'Race.uproject': project({}), 'Source/RaceEditor.Target.cs': '' }, (folder: string) => join(folder, 'Source')],
  ])('refuses C++ code in %s, which the build cannot compile', async (_where, files, where) => {
    const folder = await made(files)
    const race = await readProject(join(folder, 'Race.uproject'))
    const refusal = {
      code: 'UNREAL_PROJECT',
      message: `Race has C++ code of its own, in ${where(folder)}, which WASD Engine's build of Unreal Engine cannot compile, since it comes without compilers. `
        + 'WASD Engine runs only Unreal projects made with Blueprints alone, such as those that unreal_project creates.',
    }
    for (const use of [{ for: 'edit' }, PACKAGE] as const) await expect(checkOwnBuildProject(ENGINE, race, use, going)).rejects.toMatchObject(refusal)
    // The same holds before the build is there.
    await expect(refuseCode({ name: 'Win64' }, race, going)).rejects.toMatchObject(refusal)
  })

  it.each([
    ['the declaration of a game', { 'Source/Race.Target.cs': '' }],
    ['source files', { 'Source/Race/Private/Doors/Door.CPP': '', 'Source/README.md': '' }],
    ['headers', { 'Source/Race/Door.h': '' }],
  ])('runs a project whose Source folder still holds %s, and packages it once that folder is gone', async (_what, code) => {
    const files = { 'Race.uproject': project({}), ...code }
    await check(files)
    const packaging = check(files, PACKAGE_WINDOWS)
    await expect(packaging).rejects.toMatchObject({ code: 'UNREAL_PROJECT' })
    await expect(packaging).rejects.toThrow(/^Race has C\+\+ code in .*Race.Source, for which Unreal's packaging looks for a program /u)
    await expect(packaging).rejects.toThrow('Move that folder out of the project to package the game.')
    await check({ 'Race.uproject': project({}), 'Source/README.md': '' }, PACKAGE)
  })

  it('packages no project with an empty list of modules, which Unreal\'s packaging takes for C++ code', async () => {
    const files = { 'Race.uproject': `\uFEFF${project({ Modules: [] }).replace('}', ',}')}` }
    await check(files)
    await expect(check(files, PACKAGE)).rejects.toThrow('Race.uproject holds an empty "Modules" list, which makes Unreal\'s packaging look for C++ code. Remove that list from it.')
  })

  it('reads the files that Unreal wrote as UTF-16, since they hold a character beyond ASCII', async () => {
    const race = utf16(project({ Description: 'Ein Rennen in Köln', Plugins: [{ Name: 'Paper2D', Enabled: true }] }))
    await check({ 'Race.uproject': race })
    await expect(check({ 'Race.uproject': race }, PACKAGE)).rejects.toThrow('Race uses the plugin Paper2D, whose code is not in the games')
    const tools = utf16(plugin({ Description: 'Türen', ...CODE }))
    await expect(check({ 'Race.uproject': race, [TOOLS]: tools })).rejects.toThrow('Race uses the plugin Tools with C++ code')
  })

  it('refuses a project file that is not Unreal\'s JSON', async () => {
    await expect(check({ 'Race.uproject': '{ broken' })).rejects.toThrow('Race.uproject is not valid JSON.')
    await expect(check({ 'Race.uproject': project({ Plugins: [{ Enabled: true }] }) })).rejects.toThrow('Race.uproject is not a valid Unreal file: ')
  })
})

describe('a project\'s own plugin with C++ code', () => {
  it('keeps the project from running while it is on, and the refusal says how to turn it off', async () => {
    const message = coded('Race uses the plugin Tools', 'Turn Tools off in Race.uproject')
    await expect(check({ 'Race.uproject': project({}), [TOOLS]: plugin(CODE) })).rejects.toMatchObject({ code: 'UNREAL_PROJECT', message })
    const off = plugin({ ...CODE, EnabledByDefault: false })
    const on = [{ Name: 'tools', Enabled: true }, { Name: 'Tools', Enabled: false }]
    // Unreal takes the first entry of a name, in any letter case.
    await expect(check({ 'Race.uproject': project({ Plugins: on }), [TOOLS]: off })).rejects.toThrow('Race uses the plugin tools with C++ code')
    await expect(refuseCode({ name: 'Mac' }, await readProject(join(await made({ 'Race.uproject': project({}), [TOOLS]: plugin(CODE) }), 'Race.uproject')), going))
      .rejects.toMatchObject({ code: 'UNREAL_PROJECT', message })
  })

  it('names all such plugins at once', async () => {
    await expect(check({
      'Race.uproject': project({}), [TOOLS]: plugin(CODE), 'Plugins/Doors/Doors.uplugin': plugin({ Modules: [{ Name: 'DoorsEditor', Type: 'Editor' }] }),
    })).rejects.toThrow(coded('Race uses the plugins Doors and Tools', 'Turn Doors and Tools off in Race.uproject'))
  })

  const entry = (limits: object): object => ({ 'Race.uproject': project({ Plugins: [{ Name: 'Tools', Enabled: true, ...limits }] }), [TOOLS]: plugin(CODE) })
  const module = (limits: object): object => ({ 'Race.uproject': project({}), [TOOLS]: plugin({ Modules: [{ Name: 'Tools', Type: 'Runtime', ...limits }] }) })
  it.each([
    ['the project turned it off', entry({ Enabled: false })],
    ['it is off by default and nothing turns it on', { 'Race.uproject': project({}), [TOOLS]: plugin({ ...CODE, EnabledByDefault: false }) }],
    ['its entry is for another system', entry({ PlatformAllowList: ['Win64'] })],
    ['its entry leaves this system out', entry({ PlatformDenyList: ['Mac'] })],
    ['its entry has explicit systems and names none', entry({ HasExplicitPlatforms: true })],
    ['its entry is for games alone', entry({ TargetAllowList: ['Game'] })],
    ['its entry leaves editors out', entry({ TargetDenyList: ['Editor'] })],
    ['its entry is for another system, as Unreal Engine 4 wrote it', entry({ WhitelistPlatforms: ['Win64'] })],
    ['its entry leaves this system out, as Unreal Engine 4 wrote it', entry({ BlacklistPlatforms: ['Mac'] })],
    ['its entry is for games alone, as Unreal Engine 4 wrote it', entry({ WhitelistTargets: ['Game'] })],
    ['its entry leaves editors out, as Unreal Engine 4 wrote it', entry({ BlacklistTargets: ['Editor'] })],
    ['its code is for another system', module({ PlatformAllowList: ['Win64'] })],
    ['its code leaves this system out', module({ PlatformDenyList: ['Mac'] })],
    ['its code is for another system, as Unreal Engine 4 wrote it', module({ WhitelistPlatforms: ['Win64'] })],
    ['its code leaves editors out', module({ TargetDenyList: ['Editor'] })],
    ['its code is for packaged games alone', module({ Type: 'CookedOnly' })],
    ['its code is for programs of its own', module({ Type: 'Program' })],
    ['it lies inside another plugin', { 'Race.uproject': project({}), 'Plugins/Kit/Kit.uplugin': plugin({}), 'Plugins/Kit/Extras/Tools/Tools.uplugin': plugin(CODE) }],
    ['it lies in a folder of content', { 'Race.uproject': project({}), 'Plugins/content/Tools/Tools.uplugin': plugin(CODE) }],
  ])('does not count when %s', async (_why, files) => {
    await check(files as Files)
  })

  it('counts when another plugin turns it on, also where the project turned it off', async () => {
    const folder = await made({
      'Race.uproject': project({ Plugins: [{ Name: 'Tools', Enabled: false }] }), [TOOLS]: plugin(CODE),
      'Plugins/Doors/Doors.uplugin': plugin({ Plugins: [{ Name: 'Tools', Enabled: true }] }),
    })
    await expect(checkOwnBuildProject(ENGINE, await readProject(join(folder, 'Race.uproject')), { for: 'edit' }, going))
      .rejects.toThrow(coded('Race\'s plugin Doors uses the plugin Tools', `Turn Tools off in ${join(folder, 'Plugins/Doors/Doors.uplugin')}`))
  })

  it('keeps the game from being packaged for the systems whose games would load its code', async () => {
    const files = module({ PlatformAllowList: ['Win64'] }) as Files
    await check(files, PACKAGE)
    await expect(check(files, PACKAGE_WINDOWS)).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE',
      message: 'Race uses the plugin Tools, whose code is not in the games that WASD Engine\'s build of Unreal Engine packages for Windows. '
        + 'Turn Tools off in Race.uproject, with "Enabled": false in the file\'s "Plugins" list, to package the game for Windows.',
    })
    await expect(check(module({ Type: 'CookedOnly' }) as Files, PACKAGE)).rejects.toThrow('Race uses the plugin Tools, whose code is not in the games')
    for (const limits of [{ Type: 'Editor', PlatformAllowList: ['Win64'] }, { TargetAllowList: ['Program'] }]) await check(module(limits) as Files, PACKAGE_WINDOWS)
    // Its own file, not the project's, says which games it supports.
    await check({ 'Race.uproject': project({}), [TOOLS]: plugin({ Modules: [{ Name: 'Tools', PlatformAllowList: ['Win64'] }], SupportedTargetPlatforms: ['Mac'] }) }, PACKAGE_WINDOWS)
    // A game leaves out an optional plugin whose code it does not hold.
    await check({ 'Race.uproject': project({ Plugins: [{ Name: 'Tools', Enabled: true, Optional: true }] }), [TOOLS]: files[TOOLS]! }, PACKAGE_WINDOWS)
  })
})

describe('a project\'s plugins', () => {
  it('are found in a linked folder, as Unreal follows links', async () => {
    const uses = project({ Plugins: [{ Name: 'Tools', Enabled: true }] })
    const links = { 'Plugins/Tools': join('..', '..', 'Shared', 'Tools') }
    await check({ 'Race.uproject': uses, '../Shared/Tools/Tools.uplugin': plugin({ CanContainContent: true }) }, PACKAGE, links)
    await expect(check({ 'Race.uproject': uses, '../Shared/Tools/Tools.uplugin': plugin(CODE) }, { for: 'edit' }, links)).rejects.toThrow('Race uses the plugin Tools with C++ code')
  })

  it('are found however deep they lie, and links that lead back end the look', async () => {
    const deep = 'Plugins/Studio/Team/Shared/World/Doors/Tools/Tools.uplugin'
    const uses = project({ Plugins: [{ Name: 'Tools', Enabled: true }] })
    await check({ 'Race.uproject': uses, [deep]: plugin({}) }, { for: 'edit' }, { 'Plugins/Studio/All': '..', 'Plugins/Studio/Project': join('..', '..') })
    await expect(check({ 'Race.uproject': uses, [deep]: plugin(CODE) })).rejects.toThrow('Race uses the plugin Tools with C++ code')
  })

  it('are found in Mods and in the folders that the project names, and packaging needs the full path of one beside the project', async () => {
    const tools = { 'Mods/Tools/Tools.uplugin': plugin(CODE) }
    await expect(check({ 'Race.uproject': project({}), ...tools })).rejects.toThrow('Race uses the plugin Tools with C++ code')
    const race = (folder: string): string => project({ Plugins: [{ Name: 'Doors', Enabled: true }], AdditionalPluginDirectories: [folder] })
    const doors = plugin({ CanContainContent: true })
    await check({ 'Race.uproject': race('Kits/Mine'), 'Kits/Mine/Doors/Doors.uplugin': doors }, PACKAGE)
    const beside = { 'Race.uproject': race('../Shared'), '../Shared/Doors/Doors.uplugin': doors }
    await check(beside)
    await expect(check(beside, PACKAGE_WINDOWS)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT',
      message: 'Unreal\'s packaging does not find the plugin Doors in ../Shared. Name that folder by its full path in the "AdditionalPluginDirectories" list of '
        + 'Race.uproject, or move the plugin into the project\'s Plugins folder.',
    })
    const folder = await made({ '../Shared/Doors/Doors.uplugin': doors })
    await check({ 'Race.uproject': race(join(folder, '../Shared')) }, PACKAGE)
    // Nothing opens a folder on another computer, to which Windows would sign in with the user's name.
    await expect(check({ 'Race.uproject': race('\\\\studio\\plugins') })).rejects.toThrow('Race uses the plugin Doors, which WASD Engine\'s build of Unreal Engine does not have.')
  })

  it('may hold a file that Unreal cannot read, as long as nothing turns that plugin on', async () => {
    const broken = { [TOOLS]: '{ broken', 'Plugins/Doors/Doors.uplugin': plugin({}) }
    await check({ 'Race.uproject': project({}), ...broken })
    await check({ 'Race.uproject': project({ Plugins: [{ Name: 'Tools', Enabled: false }] }), ...broken })
    const using = check({ 'Race.uproject': project({ Plugins: [{ Name: 'Tools', Enabled: true }] }), ...broken })
    await expect(using).rejects.toMatchObject({ code: 'UNREAL_PROJECT' })
    await expect(using).rejects.toThrow(/^Race uses the plugin Tools, which Unreal leaves out: .*Tools\.uplugin is not valid JSON\. Re/u)
    // Unreal's packaging reads the file of every plugin.
    await expect(check({ 'Race.uproject': project({}), ...broken }, PACKAGE)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT', message: expect.stringMatching(/also of those that are off: .*Tools\.uplugin is not valid JSON\. Repair the file, or move the plugin's folder out/u) as string,
    })
  })
})

describe('a plugin that the build lacks', () => {
  it('is refused, unless the project brings it or the editor does not load it', async () => {
    await expect(check({ 'Race.uproject': project({ Plugins: [{ Name: 'Water', Enabled: true }] }) }))
      .rejects.toMatchObject({ code: 'UNREAL_PROJECT', message: lacks('Race uses the plugin Water', 'Turn Water off in Race.uproject') })
    // The editor loads a plugin that supports only another system, since it cooks games for that system.
    await expect(check({ 'Race.uproject': project({ Plugins: [{ Name: 'Water', Enabled: true, SupportedTargetPlatforms: ['Win64'] }] }) }))
      .rejects.toThrow('Race uses the plugin Water, which')
    await check({
      'Race.uproject': project({
        Plugins: [
          { Name: 'Water', Enabled: false },
          { Name: 'Bridge', Enabled: true, Optional: true },
          { Name: 'XInput', Enabled: true, PlatformAllowList: ['Win64'] },
          { Name: 'MacOnly', Enabled: true, HasExplicitPlatforms: true },
          { Name: 'NotOnMac', Enabled: true, PlatformDenyList: ['Mac'] },
          { Name: 'GameOnly', Enabled: true, TargetAllowList: ['Game'] },
          { Name: 'NoEditor', Enabled: true, TargetDenyList: ['Editor'] },
          { Name: 'OldXInput', Enabled: true, WhitelistPlatforms: ['Win64'] },
          { Name: 'OldGameOnly', Enabled: true, WhitelistTargets: ['Game'] },
          { Name: 'Tools', Enabled: true },
          // Unreal compares names without their letter case.
          { Name: 'enhancedinput', Enabled: true },
          { Name: 'doors', Enabled: true },
        ],
      }),
      'Plugins/Group/Tools/Tools.uplugin': '{}',
      'Plugins/Group/Tools/._Tools.uplugin': 'Mac OS X',
      'Plugins/Doors/Doors.uplugin': plugin({}),
    })
  })

  it('is refused with all others at once, also when only a plugin of the project turns it on, however deep', async () => {
    const files = {
      'Race.uproject': project({ Plugins: [{ Name: 'Water', Enabled: true }, { Name: 'Bridge', Enabled: true }, { Name: 'Kit', Enabled: true }] }),
      'Plugins/Kit/Kit.uplugin': plugin({ EnabledByDefault: false, Plugins: [{ Name: 'Doors', Enabled: true }, { Name: 'EnhancedInput', Enabled: true }] }),
      'Plugins/Doors/Doors.uplugin': plugin({
        EnabledByDefault: false,
        Plugins: [{ Name: 'HDRIBackdrop', Enabled: true }, { Name: 'Glass', Enabled: true, Optional: true }, { Name: 'Kit', Enabled: true }, { Name: 'Wood', Enabled: false }],
      }),
      // A plugin that is off needs nothing.
      'Plugins/Boats/Boats.uplugin': plugin({ EnabledByDefault: false, Plugins: [{ Name: 'Sails', Enabled: true }] }),
    }
    const folder = await made(files)
    const doors = join(folder, 'Plugins/Doors/Doors.uplugin')
    await expect(checkOwnBuildProject(ENGINE, await readProject(join(folder, 'Race.uproject')), { for: 'edit' }, going)).rejects.toThrow(
      lacks('Race uses the plugins Water and Bridge and Race\'s plugin Doors uses the plugin HDRIBackdrop', `Turn Water and Bridge off in Race.uproject and HDRIBackdrop off in ${doors}`))
  })

  it('comes back with its folder when it is from Fab, where turning it off would take its content away', async () => {
    const url = 'https://www.fab.com/listings/1'
    const advice = 'For a plugin from Fab (CityPack), copy its folder from Engine/Plugins/Marketplace of Epic\'s Unreal Engine 5.9 into the project\'s Plugins folder: '
      + 'turned off, it takes the content away that the project uses of it.'
    const uses = 'which WASD Engine\'s build of Unreal Engine does not have.'
    const city = { Name: 'CityPack', Enabled: true, MarketplaceURL: url }
    await expect(check({ 'Race.uproject': project({ Plugins: [city] }) })).rejects.toThrow(`Race uses the plugin CityPack, ${uses} ${advice}`)
    await expect(check({ 'Race.uproject': project({ Plugins: [city, { Name: 'Water', Enabled: true }] }) })).rejects.toThrow(
      `${lacks('Race uses the plugins CityPack and Water', 'Turn Water off in Race.uproject')} ${advice}`)
    await check({ 'Race.uproject': project({ Plugins: [city] }), 'Plugins/CityPack/CityPack.uplugin': plugin({ CanContainContent: true, Installed: true }) }, PACKAGE)
  })
})

describe('a packaged game', () => {
  it('is refused with a plugin whose code the game program lacks', async () => {
    const files = { 'Race.uproject': project({ Plugins: [{ Name: 'Paper2D', Enabled: true }] }) }
    await check(files)
    await expect(check(files, PACKAGE)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT',
      message: 'Race uses the plugin Paper2D, whose code is not in the games that WASD Engine\'s build of Unreal Engine packages. '
        + 'Turn Paper2D off in Race.uproject, with "Enabled": false in the file\'s "Plugins" list, to package the game.',
    })
  })

  it('may be packaged for a system on which it does not load such a plugin', async () => {
    const wheel = { 'Race.uproject': project({ Plugins: [{ Name: 'Paper2D', Enabled: true, SupportedTargetPlatforms: ['Win64'], TargetDenyList: ['Server'] }] }) }
    await check(wheel, PACKAGE)
    await check(wheel, { for: 'package', target: GAME_TARGETS.web, gamePlugins: new Set() })
    await expect(check(wheel, PACKAGE_WINDOWS)).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE',
      message: 'Race uses the plugin Paper2D, whose code is not in the games that WASD Engine\'s build of Unreal Engine packages for Windows. '
        + 'Turn Paper2D off in Race.uproject, with "Enabled": false in the file\'s "Plugins" list, to package the game for Windows.',
    })
    // With explicit platforms, a list that is missing names no system.
    await check({ 'Race.uproject': project({ Plugins: [{ Name: 'Paper2D', Enabled: true, HasExplicitPlatforms: true, PlatformAllowList: ['Mac'] }] }) }, PACKAGE)
  })

  it('is checked for another system with that system\'s own game program and plugin lists', async () => {
    const files = { 'Race.uproject': project({
      Plugins: [
        { Name: 'Paper2D', Enabled: true },
        { Name: 'EnhancedInput', Enabled: true, PlatformAllowList: ['Mac'] },
        // The editor on the Mac does not load it, but the game on Windows does.
        { Name: 'DataRegistry', Enabled: true, PlatformAllowList: ['Win64'] },
      ],
    }) }
    await check(files, { ...PACKAGE_WINDOWS, gamePlugins: new Set(['Paper2D', 'DataRegistry']) })
    // The game may still be packaged for the computer's own system, so a release leaves this one out.
    await expect(check(files, { ...PACKAGE_WINDOWS, gamePlugins: new Set(['Paper2D']) })).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE', message: expect.stringMatching(/^Race uses the plugin DataRegistry, whose code is not in the games .* packages for Windows\. /u) as string,
    })
    // The editor on the Mac does not need a plugin for Windows that the build lacks, but the game there does.
    const water = { 'Race.uproject': project({ Plugins: [{ Name: 'Water', Enabled: true, PlatformAllowList: ['Win64'] }] }) }
    await check(water, PACKAGE)
    await expect(check(water, PACKAGE_WINDOWS)).rejects.toThrow('Race uses the plugin Water, whose code is not in the games')
  })

  it('needs what the project\'s own plugins turn on too: the code in the game program, and plugins without code turned on by the project itself', async () => {
    const folder = await made({
      'Race.uproject': project({ Plugins: [{ Name: 'Lamps', Enabled: true }] }),
      'Plugins/Doors/Doors.uplugin': plugin({
        Plugins: ['EnhancedInput', 'Paper2D', 'Lamps', 'Glass', 'ModelingToolsEditorMode'].map(Name => ({ Name, Enabled: true })),
      }),
      'Plugins/Lamps/Lamps.uplugin': plugin({ EnabledByDefault: false }),
      'Plugins/Glass/Glass.uplugin': plugin({ EnabledByDefault: false }),
    })
    const race = await readProject(join(folder, 'Race.uproject'))
    await checkOwnBuildProject(ENGINE, race, { for: 'edit' }, going)
    await expect(checkOwnBuildProject(ENGINE, race, PACKAGE, going)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT',
      message: 'Race\'s plugin Doors uses the plugin Paper2D, whose code is not in the games that WASD Engine\'s build of Unreal Engine packages. '
        + `Turn Paper2D off in ${join(folder, 'Plugins/Doors/Doors.uplugin')}, with "Enabled": false in the file's "Plugins" list, to package the game. `
        + 'Race\'s plugin Doors uses the plugins Glass and ModelingToolsEditorMode, which Unreal\'s packaging takes into the game only if Race.uproject turns on the same. '
        + 'Add an entry with "Enabled": true to the "Plugins" list of Race.uproject for Glass and ModelingToolsEditorMode.',
    })
    await checkOwnBuildProject(ENGINE, race, { ...PACKAGE, target: GAME_TARGETS.web, gamePlugins: new Set(['EnhancedInput', 'Paper2D', 'Glass', 'ModelingToolsEditorMode']) }, going)
  })

  it('that drops Epic\'s plugin for GameInput no longer installs GameInput either', async () => {
    const files = { 'Race.uproject': project({ Plugins: [{ Name: 'GameInputWindows', Enabled: true, PlatformAllowList: ['Win64'] }] }) }
    await check(files, PACKAGE)
    await expect(check(files, PACKAGE_WINDOWS)).rejects.toThrow(
      'to package the game for Windows. Also set IncludeRedistFiles=False in the section [GameInput] of Config/DefaultEngine.ini, or the game still installs GameInput on the player\'s computer.')
  })
})
