/**
 * WASD Engine's own build of Unreal Engine refuses a project that needs compilers or a plugin that the build lacks,
 * before Unreal waits for it forever, and a packaged game that needs code that the game program lacks.
 */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkOwnBuildProject, type OwnBuildUse } from '../src/own-project.ts'
import { readProject } from '../src/project.ts'
import { GAME_TARGETS } from '../src/targets.ts'
import { fakeEngine } from './fake-build.ts'
import { scratch, utf16, writeFiles, type Files } from './scratch.ts'

const ENGINE = fakeEngine('mac', '/build', {
  plugins: new Set(['EnhancedInput', 'Paper2D', 'ModelingToolsEditorMode', 'DataRegistry']),
  runtimePlugins: new Set(['EnhancedInput', 'Paper2D', 'DataRegistry']),
  gamePlugins: new Set(['EnhancedInput', 'DataRegistry']),
})

/** Packaging for the Mac that the build runs on. */
const PACKAGE: OwnBuildUse = { for: 'package', target: GAME_TARGETS.macos, gamePlugins: ENGINE.own.gamePlugins }

/** Check a project of `files`. */
async function check(files: Files, use: OwnBuildUse = { for: 'edit' }): Promise<void> {
  const folder = await scratch()
  await writeFiles(folder, files)
  await checkOwnBuildProject(ENGINE, await readProject(join(folder, 'Race.uproject')), use)
}

const project = (descriptor: object): string => JSON.stringify({ FileVersion: 3, EngineAssociation: '5.9', ...descriptor })

describe('a project with WASD Engine\'s own build', () => {
  it('runs and packages a Blueprint game whose plugins the build has', async () => {
    const files = { 'Race.uproject': project({ Plugins: [{ Name: 'EnhancedInput', Enabled: true }, { Name: 'ModelingToolsEditorMode', Enabled: true, TargetAllowList: ['Editor'] }] }) }
    await check(files)
    await check(files, PACKAGE)
  })

  it.each([
    ['its own modules', { 'Race.uproject': project({ Modules: [{ Name: 'Race', Type: 'Runtime' }] }) }],
    ['an editor target', { 'Race.uproject': project({}), 'Source/RaceEditor.Target.cs': '' }],
    ['a plugin with code', { 'Race.uproject': project({}), 'Plugins/Tools/Tools.uplugin': JSON.stringify({ Modules: [{ Name: 'Tools', Type: 'Runtime' }] }) }],
  ])('refuses C++ code in %s, which the build cannot compile', async (_where, files) => {
    await expect(check(files)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT',
      message: 'Race has C++ code, its own or a plugin\'s, which WASD Engine\'s build of Unreal Engine cannot compile, since it comes without compilers. '
        + 'WASD Engine runs only Unreal projects made with Blueprints alone, such as those that unreal_project creates.',
    })
  })

  it('packages no project with an empty list of modules, which Unreal\'s packaging takes for C++ code', async () => {
    const files = { 'Race.uproject': `\uFEFF${project({ Modules: [] }).replace('}', ',}')}` }
    await check(files)
    await expect(check(files, PACKAGE)).rejects.toThrow('Race.uproject holds an empty "Modules" list, which makes Unreal\'s packaging look for C++ code. Remove that list from it.')
  })

  it('refuses a plugin that the build lacks, unless the project brings it or the editor does not load it', async () => {
    await expect(check({ 'Race.uproject': project({ Plugins: [{ Name: 'Water', Enabled: true }] }) }))
      .rejects.toThrow('Race.uproject turns on the plugin Water, which WASD Engine\'s build of Unreal Engine does not have. Turn it off in the project\'s plugin list.')
    // The editor loads a plugin that supports only another system, since it cooks games for that system.
    await expect(check({ 'Race.uproject': project({ Plugins: [{ Name: 'Water', Enabled: true, SupportedTargetPlatforms: ['Win64'] }] }) }))
      .rejects.toThrow('Race.uproject turns on the plugin Water, which')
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
          { Name: 'Tools', Enabled: true },
        ],
      }),
      'Plugins/Group/Tools/Tools.uplugin': '{}',
      'Plugins/Group/Tools/._Tools.uplugin': 'Mac OS X',
      'Plugins/Content/Skipped/Skipped.uplugin': '{"Modules": [{"Name": "Skipped"}]}',
    })
  })

  it('packages no game with a plugin whose code the game program lacks', async () => {
    const files = { 'Race.uproject': project({ Plugins: [{ Name: 'Paper2D', Enabled: true }] }) }
    await check(files)
    await expect(check(files, PACKAGE)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT',
      message: 'Race.uproject turns on the plugin Paper2D, whose code is not in the games that WASD Engine\'s build of Unreal Engine packages. Turn it off to package the game.',
    })
  })

  it('packages a game for a system on which the game does not load such a plugin', async () => {
    const wheel = { 'Race.uproject': project({ Plugins: [{ Name: 'Paper2D', Enabled: true, SupportedTargetPlatforms: ['Win64'], TargetDenyList: ['Server'] }] }) }
    await check(wheel, PACKAGE)
    await check(wheel, { for: 'package', target: GAME_TARGETS.web, gamePlugins: new Set() })
    await expect(check(wheel, { for: 'package', target: GAME_TARGETS.windows, gamePlugins: ENGINE.own.gamePlugins })).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE',
      message: 'Race.uproject turns on the plugin Paper2D, whose code is not in the games that WASD Engine\'s build of Unreal Engine packages for Windows. '
        + 'Turn it off to package the game for Windows.',
    })
    // With explicit platforms, a list that is missing names no system.
    await check({ 'Race.uproject': project({ Plugins: [{ Name: 'Paper2D', Enabled: true, HasExplicitPlatforms: true, PlatformAllowList: ['Mac'] }] }) }, PACKAGE)
  })

  it('checks a game for another system with that system\'s own game program and plugin lists', async () => {
    const files = { 'Race.uproject': project({
      Plugins: [
        { Name: 'Paper2D', Enabled: true },
        { Name: 'EnhancedInput', Enabled: true, PlatformAllowList: ['Mac'] },
        // The editor on the Mac does not load it, but the game on Windows does.
        { Name: 'DataRegistry', Enabled: true, PlatformAllowList: ['Win64'] },
      ],
    }) }
    await check(files, { for: 'package', target: GAME_TARGETS.windows, gamePlugins: new Set(['Paper2D', 'DataRegistry']) })
    // The game may still be packaged for the computer's own system, so a release leaves this one out.
    await expect(check(files, { for: 'package', target: GAME_TARGETS.windows, gamePlugins: new Set(['Paper2D']) })).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE',
      message: 'Race.uproject turns on the plugin DataRegistry, whose code is not in the games that WASD Engine\'s build of Unreal Engine packages for Windows. '
        + 'Turn it off to package the game for Windows.',
    })
  })

  it('reads the files that Unreal wrote as UTF-16, since they hold a character beyond ASCII', async () => {
    const race = utf16(project({ Description: 'Ein Rennen in Köln', Plugins: [{ Name: 'Paper2D', Enabled: true }] }))
    await check({ 'Race.uproject': race })
    await expect(check({ 'Race.uproject': race }, PACKAGE)).rejects.toThrow('Race.uproject turns on the plugin Paper2D, whose code is not in the games')
    const tools = utf16(JSON.stringify({ Description: 'Türen', Modules: [{ Name: 'Tools', Type: 'Runtime' }] }))
    await expect(check({ 'Race.uproject': race, 'Plugins/Tools/Tools.uplugin': tools })).rejects.toThrow('Race has C++ code')
  })

  it('refuses a project file that is not Unreal\'s JSON', async () => {
    await expect(check({ 'Race.uproject': '{ broken' })).rejects.toThrow('Race.uproject is not valid JSON.')
    await expect(check({ 'Race.uproject': project({ Plugins: [{ Enabled: true }] }) })).rejects.toThrow('Race.uproject is not a valid Unreal file: ')
  })
})
