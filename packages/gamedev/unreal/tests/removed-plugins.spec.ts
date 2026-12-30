/**
 * The clean-up of the plugins that earlier versions of WASD Engine compiled for an Unreal Engine from Epic Games, and of
 * the copies of their source: it deletes what no copy of the app used for a day, keeps everything else in the data folder,
 * and stops before its next step when the plugin stops, without ever rejecting.
 */
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { removeCompiledPlugins } from '../src/removed-plugins.ts'
import { going, scratch, writeFiles } from './scratch.ts'

/** Make folders with a file in each, last used so many hours ago. */
async function used(root: string, hours: number, ...folders: string[]): Promise<void> {
  const then = new Date(Date.now() - hours * 60 * 60 * 1000)
  for (const folder of folders) {
    await writeFiles(join(root, folder), { 'WasdEngine.uplugin': '{}' })
    await utimes(join(root, folder), then, then)
  }
}

/** The paths of the files and folders in a folder, sorted. */
async function tree(folder: string): Promise<string[]> {
  return (await readdir(folder, { recursive: true })).map(path => path.replaceAll('\\', '/')).sort()
}

describe('removeCompiledPlugins', () => {
  it('deletes the plugins, what a compilation that was cut off left, the copies of the source, and their empty folders alone', async () => {
    const root = await scratch()
    await used(root, 25, 'plugin/61469031-0fedcf60765eab9e', 'plugin/.build-Ab12Cd', 'payload/3e11393cc6e64278', 'engine/5.9.0-wasd.2', 'work/1')
    await writeFiles(root, { 'agreement.json': '{}' })
    await removeCompiledPlugins(root, going)
    expect(await tree(root)).toEqual([
      'agreement.json', 'engine', 'engine/5.9.0-wasd.2', 'engine/5.9.0-wasd.2/WasdEngine.uplugin', 'work', 'work/1', 'work/1/WasdEngine.uplugin',
    ])
  })

  it('keeps what such a version used in the last day for a later start', async () => {
    const root = await scratch()
    await used(root, 25, 'plugin/61469031-0fedcf60765eab9e', 'payload/3e11393cc6e64278')
    await used(root, 23, 'plugin/61469031-fef398c130e7b710')
    await removeCompiledPlugins(root, going)
    expect(await tree(root)).toEqual(['plugin', 'plugin/61469031-fef398c130e7b710', 'plugin/61469031-fef398c130e7b710/WasdEngine.uplugin'])
  })

  it('leaves a data folder without them as it is, also a file of such a name', async () => {
    const root = await scratch()
    await removeCompiledPlugins(root, going)
    await removeCompiledPlugins(join(root, 'missing'), going)
    expect(await tree(root)).toEqual([])
    await mkdir(join(root, 'data'))
    await writeFile(join(root, 'data', 'plugin'), '')
    await removeCompiledPlugins(join(root, 'data'), going)
    expect(await tree(root)).toEqual(['data', 'data/plugin'])
  })

  it('deletes nothing once the plugin stopped', async () => {
    const root = await scratch()
    await used(root, 25, 'plugin/61469031-0fedcf60765eab9e')
    await removeCompiledPlugins(root, AbortSignal.abort(new Error('The Unreal plugin stopped.')))
    expect(await tree(root)).toEqual(['plugin', 'plugin/61469031-0fedcf60765eab9e', 'plugin/61469031-0fedcf60765eab9e/WasdEngine.uplugin'])
  })
})
