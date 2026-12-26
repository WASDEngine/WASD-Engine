/** The launcher of a Windows game that a Mac packages: what it starts, and its icon, where Unreal's packaging writes neither. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { completeLauncher } from '../src/launcher.ts'
import { readProject } from '../src/project.ts'
import { scratch, writeFiles, type Files } from './scratch.ts'
import { iconFile, readProgram, windowsProgram } from './windows-programs.ts'

const GAME = 'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe'

/** Complete the launcher of a game of the project `Race` with the `files` beside it, and read it. */
async function complete(files: { readonly game?: Files; readonly project?: Files } = {}): Promise<ReturnType<typeof readProgram>> {
  const root = await scratch()
  const folder = join(root, 'out')
  await writeFiles(folder, { 'Race.exe': windowsProgram({ texts: { 7: 'Epic\'s own', 201: 'old' } }), [GAME]: windowsProgram({ icon: 1 }), ...files.game })
  await writeFiles(join(root, 'project'), { 'Race.uproject': '{}', ...files.project })
  const launcher = join(folder, 'Race.exe')
  await completeLauncher(launcher, { folder, game: GAME, project: await readProject(join(root, 'project', 'Race.uproject')) })
  return readProgram(await readFile(launcher))
}

const picture = (fill: string): string => fill.repeat(16)

describe('the launcher of a Windows game', () => {
  it('starts the game\'s program with the project, under Unreal\'s icon, and keeps its other resources', async () => {
    expect(await complete()).toEqual({
      texts: { 7: 'Epic\'s own\0', 201: 'Engine\\Binaries\\Win64\\UnrealGame-Win64-Shipping.exe\0', 202: '..\\..\\..\\Race\\Race.uproject\0', 205: '\0' },
      icons: { 101: [picture('01')] },
    })
  })

  it('has the project\'s own icon', async () => {
    const { icons } = await complete({ project: { 'Build/Windows/Application.ico': iconFile(2) } })
    expect(icons).toEqual({ 101: [picture('02')] })
  })

  it('installs Microsoft\'s GameInput where the game brings it', async () => {
    const { texts } = await complete({ game: { 'Engine/Extras/Redist/en-us/GameInputRedist.msi': 'installer' } })
    expect(texts).toMatchObject({ 206: '\0' })
  })

  it('has no icon when neither the project nor the game\'s program has one', async () => {
    expect((await complete({ game: { [GAME]: windowsProgram() } })).icons).toEqual({})
  })

  it.each<[string, Parameters<typeof complete>[0]]>([
    ['a launcher that is no program', { game: { 'Race.exe': 'text' } }],
    ['a game program that is none', { game: { [GAME]: 'text' } }],
    ['an icon file that is none', { project: { 'Build/Windows/Application.ico': 'text' } }],
  ])('fails for %s', async (_what, files) => {
    await expect(complete(files)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: expect.stringMatching(/^The launcher of Race's Windows game could not be written: ./u) as string,
    })
  })
})
