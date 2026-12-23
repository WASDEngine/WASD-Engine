/** Which projects the running Unreal Engine may open and change, by the release that their project file names. */
import { chmod, lstat, readFile, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { convertOlderProject, refuseNewerProject } from '../src/project-release.ts'
import type { UnrealProject } from '../src/project.ts'
import { scratch, utf16, writeFiles } from './scratch.ts'

/** A project whose file holds `content`. */
async function withFile(content: string | Uint8Array): Promise<UnrealProject> {
  const dir = await scratch()
  await writeFiles(dir, { 'Race.uproject': content })
  return { dir, file: join(dir, 'Race.uproject'), name: 'Race' }
}

/** A project file that names an engine. */
const naming = (engine: string): string => JSON.stringify({ FileVersion: 3, EngineAssociation: engine, Category: '' })

describe('a project of the running Unreal Engine, or of one that its file does not name', () => {
  it.each([
    ['no engine', '{"FileVersion": 3}'],
    ['an empty name', naming('')],
    ['the running release', naming('5.9')],
    ['a patch of the running release', naming('5.9.4')],
    ['a build from source', naming('{8BB6A4F9-42E0-7C1D-93A5-0D1F5C6E7B21}')],
    ['a folder', naming('../UE_5.3')],
    ['a folder whose name starts as a release does', naming('5.3/Engine')],
    ['a folder on Windows', naming('5.3\\Engine')],
  ])('is changed without asking, and its file stays as it is: %s', async (_what, content) => {
    const project = await withFile(content)
    await refuseNewerProject(project, '5.9')
    for (const agreed of [false, true]) await convertOlderProject(project, '5.9', agreed)
    expect(await readFile(project.file, 'utf8')).toBe(content)
  })
})

describe('a project of an older Unreal Engine', () => {
  it.each([['5.3', '5.3'], ['5.8.2', '5.8'], ['4.27', '4.27'], ['5.0EA', '5.0']])('is opened, and changed only after the user agreed: %s', async (named, release) => {
    const project = await withFile(naming(named))
    await refuseNewerProject(project, '5.9')
    await expect(convertOlderProject(project, '5.9', false)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT',
      message: `Race was made with Unreal Engine ${release}, and WASD Engine runs Unreal Engine 5.9: every asset that this call changes would be saved for 5.9, and `
        + `${release} cannot open it any more. Ask the user whether to convert this project, or to work on a copy of it. To convert it, call again with convert: true. `
        + 'For a copy, copy its folder, and pass the copy as project with convert: true.',
    })
    expect(await readFile(project.file, 'utf8')).toBe(naming(named))
    await convertOlderProject(project, '5.9', true)
    expect(await readFile(project.file, 'utf8')).toBe(naming('5.9'))
    // It is a project of the running one from now on.
    await convertOlderProject(project, '5.9', false)
  })

  it('is older by its numbers, not by its letters', async () => {
    await expect(convertOlderProject(await withFile(naming('5.9')), '5.10', false)).rejects.toThrow('Race was made with Unreal Engine 5.9')
  })

  it.each<[string, (text: string) => Uint8Array]>([['UTF-8', text => Buffer.from(text)], ['UTF-16', utf16]])('keeps the rest of its file in %s', async (_encoding, bytes) => {
    const file = (engine: string): string => `{\r\n\t"FileVersion": 3,\r\n\t"engineAssociation" : "${engine}",\r\n\t"Description": "Zoë’s 5.3"\r\n}`
    const project = await withFile(bytes(file('5.3')))
    await convertOlderProject(project, '5.9', true)
    expect(await readFile(project.file)).toEqual(Buffer.from(bytes(file('5.9'))))
  })

  it.skipIf(process.platform === 'win32')('keeps a link to its file, and the file\'s permissions', async () => {
    const { file } = await withFile(naming('5.3'))
    await chmod(file, 0o640)
    const dir = await scratch()
    const link = join(dir, 'Race.uproject')
    await symlink(file, link)
    await convertOlderProject({ dir, file: link, name: 'Race' }, '5.9', true)
    expect((await lstat(link)).isSymbolicLink()).toBe(true)
    expect(await readFile(file, 'utf8')).toBe(naming('5.9'))
    expect((await stat(file)).mode & 0o777).toBe(0o640)
  })
})

describe('a project of a newer Unreal Engine', () => {
  it.each([['5.10', '5.10'], ['6.0.1', '6.0']])('is refused, whatever the user agreed to: %s', async (named, release) => {
    const project = await withFile(naming(named))
    await expect(refuseNewerProject(project, '5.9')).rejects.toMatchObject({
      code: 'UNREAL_PROJECT',
      message: `Race was made with Unreal Engine ${release}, and WASD Engine runs Unreal Engine 5.9, which cannot open the assets of a newer one. It needs a copy of the `
        + 'project that Unreal Engine 5.9 or an older one saved last.',
    })
    await convertOlderProject(project, '5.9', true)
    expect(await readFile(project.file, 'utf8')).toBe(naming(named))
  })
})
