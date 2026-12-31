/** The options that let Unreal package a project's content in folders with a system's name. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allowedFolderOptions } from '../src/allowed-folders.ts'
import { readProject } from '../src/project.ts'
import { going, scratch, writeFiles, type Files } from './scratch.ts'

const allow = (path: string): string => `-ini:Game:[Staging]:+AllowedDirectories="$(ProjectName)/${path}"`

/** The options for a project `Race` with these files, whose folder lies in one with `beside`. */
async function options(files: Files, beside: Files = {}): Promise<string[]> {
  const folder = await scratch()
  await writeFiles(folder, beside)
  await writeFiles(join(folder, 'Race'), { 'Race.uproject': '{}', ...files })
  return await allowedFolderOptions(await readProject(join(folder, 'Race', 'Race.uproject')), going)
}

describe('allowedFolderOptions', () => {
  it('allows the content of the project and of the plugins in its folder, and nothing else of them', async () => {
    expect(await options({ 'Content/Props/windows/Glass.uasset': '', 'Config/Windows/WindowsGame.ini': '' })).toEqual([allow('Content')])
    expect(await options({
      'Race.uproject': '{"AdditionalPluginDirectories": ["Extra", "../Shared"]}',
      'Content/Hero.uasset': '',
      'Plugins/Trees/Trees.uplugin': '{}', 'Plugins/Trees/Content/Desktop/Oak.uasset': '',
      'Plugins/Packs/Rocks and Sand/Rocks.uplugin': '{}', 'Plugins/Packs/Rocks and Sand/Content/Rock.uasset': '',
      'Plugins/Tools/Tools.uplugin': '{}', 'Plugins/Tools/Binaries/Win64/Tools.dll': '',
      'Extra/Signs/Signs.uplugin': '{}', 'Extra/Signs/Content/Sign.uasset': '',
    }, { 'Shared/Cars/Cars.uplugin': '{}', 'Shared/Cars/Content/Car.uasset': '' })).toEqual([
      allow('Content'), allow('Plugins/Packs/Rocks and Sand/Content'), allow('Plugins/Trees/Content'), allow('Extra/Signs/Content'),
    ])
    expect(await options({})).toEqual([])
  })

  it.each(['NoRedist', 'NOREDIST', 'NotForLicensees', 'LimitedAccess', 'CarefullyRedist', 'EpicInternal'])(
    'leaves out content with a folder %s, whose files Unreal keeps from players', async (name) => {
      expect(await options({ [`Content/Props/windows/${name}/Glass.uasset`]: '', 'Plugins/Trees/Trees.uplugin': '{}', 'Plugins/Trees/Content/Oak.uasset': '' }))
        .toEqual([allow('Plugins/Trees/Content')])
      expect(await options({ 'Content/Hero.uasset': '', [`Plugins/${name}/Trees/Trees.uplugin`]: '{}', [`Plugins/${name}/Trees/Content/Oak.uasset`]: '' }))
        .toEqual([allow('Content')])
    },
  )

  it('leaves out a plugin in a folder with a comma, at which Unreal would split the option', async () => {
    expect(await options({ 'Content/Hero.uasset': '', 'Plugins/Rocks, Sand/Rocks.uplugin': '{}', 'Plugins/Rocks, Sand/Content/Rock.uasset': '' })).toEqual([allow('Content')])
  })
})
