import { chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { findEngine, type EngineSearch } from '../src/engine.ts'
import { scratch, writeFiles } from './scratch.ts'

const VERSION_FILE = 'Engine/Binaries/Mac/UnrealEditor.version'
const CURRENT_LOG = 'Library/Application Support/com.epicgames.eglv2/installations.jsonl'
const EARLIER_LIST = 'Library/Application Support/Epic/UnrealEngineLauncher/LauncherInstalled.dat'

const version = (fields: object = {}): string => JSON.stringify({ MajorVersion: 5, MinorVersion: 9, PatchVersion: 1, BuildId: '61469031', ...fields })

/** A home folder and an install folder, both empty. */
async function computer(): Promise<EngineSearch & { readonly folder: string }> {
  const folder = await scratch()
  return { folder, version: '5.9', root: '', home: join(folder, 'home'), installFolder: join(folder, 'Epic Games') }
}

const log = (...lines: readonly object[]): string => `${lines.map(line => JSON.stringify(line)).join('\n')}\n`

describe('findEngine', () => {
  it('finds nothing on a computer without Unreal Engine', async () => {
    expect(await findEngine(await computer())).toBeUndefined()
  })

  it('finds the engine in the usual folder', async () => {
    const search = await computer()
    await writeFiles(search.installFolder, { [`UE_5.9/${VERSION_FILE}`]: version() })
    expect(await findEngine(search)).toEqual({ engine: { root: join(search.installFolder, 'UE_5.9'), version: '5.9.1', build: '61469031' } })
  })

  it('refuses another release, a version file without a build, and one that is no JSON object', async () => {
    const search = await computer()
    for (const text of [version({ MinorVersion: 8 }), version({ BuildId: undefined }), '{', 'null', '7']) {
      await writeFiles(search.installFolder, { [`UE_5.9/${VERSION_FILE}`]: text })
      expect(await findEngine(search)).toBeUndefined()
    }
    await writeFiles(search.installFolder, { [`UE_5.9/${VERSION_FILE}`]: version({ PatchVersion: undefined }) })
    expect(await findEngine(search)).toMatchObject({ engine: { version: '5.9.0' } })
  })

  it('looks in the configured folder alone when one is set', async () => {
    const search = await computer()
    await writeFiles(search.installFolder, { [`UE_5.9/${VERSION_FILE}`]: version() })
    const root = join(search.folder, 'own')
    expect(await findEngine({ ...search, root })).toBeUndefined()
    await writeFiles(root, { [VERSION_FILE]: version({ BuildId: 'own' }) })
    expect(await findEngine({ ...search, root })).toEqual({ engine: { root, version: '5.9.1', build: 'own' } })
  })

  it('finds the folder that the current launcher installed into, by its last line about an installation', async () => {
    const search = await computer()
    const chosen = join(search.folder, 'Games', 'UE_5.9')
    const line = { installationId: 'a', artifactId: 'UE_5.9', dir: chosen, complete: true }
    await writeFiles(search.home, {
      [CURRENT_LOG]: `${log({ ...line, complete: false }, { ...line, installationId: 'b', dir: '/elsewhere', artifactId: 'UE_5.8' }, { ...line, installationId: 7 })}not json\n${log(line)}`,
    })
    expect(await findEngine(search)).toBeUndefined()
    await writeFiles(chosen, { [VERSION_FILE]: version() })
    expect(await findEngine(search)).toMatchObject({ engine: { root: chosen } })
  })

  it('reads the backup of the launcher\'s log while the log is absent', async () => {
    const search = await computer()
    const chosen = join(search.folder, 'UE_5.9')
    await writeFiles(chosen, { [VERSION_FILE]: version() })
    await writeFiles(search.home, { [`${CURRENT_LOG}.prev`]: log({ installationId: 'a', artifactId: 'UE_5.9', dir: chosen, complete: true }) })
    expect(await findEngine(search)).toMatchObject({ engine: { root: chosen } })
  })

  it('says that the launcher still installs the engine, and forgets a removed one or a part of one', async () => {
    const search = await computer()
    const usual = join(search.installFolder, 'UE_5.9')
    const line = { installationId: 'a', artifactId: 'UE_5.9', dir: usual, complete: false, parentInstallationId: '' }
    await writeFiles(search.home, { [CURRENT_LOG]: log(line) })
    // The editor's files come before the installation is complete, and cannot run yet.
    await writeFiles(usual, { [VERSION_FILE]: version() })
    expect(await findEngine(search)).toBe('installing')
    await writeFiles(search.home, { [CURRENT_LOG]: log(line, { ...line, deleted: true }, { ...line, installationId: 'b', parentInstallationId: 'a' }) })
    expect(await findEngine(search)).toMatchObject({ engine: { root: usual } })
  })

  it('finds the folder that the earlier launcher lists', async () => {
    const search = await computer()
    const chosen = join(search.folder, 'Old', 'UE_5.9')
    await writeFiles(chosen, { [VERSION_FILE]: version() })
    const list = { InstallationList: [{ AppName: 'UE_5.8', InstallLocation: '/elsewhere' }, { AppName: 'UE_5.9' }, { AppName: 'UE_5.9', InstallLocation: chosen }] }
    await writeFiles(search.home, { [EARLIER_LIST]: JSON.stringify(list) })
    expect(await findEngine(search)).toMatchObject({ engine: { root: chosen } })
    await writeFiles(search.home, { [EARLIER_LIST]: '{"InstallationList": "broken"}' })
    expect(await findEngine(search)).toBeUndefined()
  })

  it('skips a list that it may not read, and reports one that is broken in another way', async () => {
    const search = await computer()
    await writeFiles(search.home, { [CURRENT_LOG]: 'secret' })
    await chmod(join(search.home, CURRENT_LOG), 0)
    onTestFinished(() => chmod(join(search.home, CURRENT_LOG), 0o600))
    expect(await findEngine(search)).toBeUndefined()
    await writeFiles(search.home, { [`${EARLIER_LIST}/inside`]: 'a folder where the list should be' })
    await expect(findEngine(search)).rejects.toMatchObject({ code: 'EISDIR' })
  })
})
