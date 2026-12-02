/** The native extensions come from a local folder or the pinned archive, checked against its digest, into a game. */
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installNativeExtensions, NATIVE_DIR, NativeExtensionsError, nativeExtensionsFolder } from '../src/native-extensions.ts'

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(folder => rm(folder, { recursive: true, force: true }))) })

async function folder(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), 'dsh-wasd-native-spec-'))
  scratch.push(created)
  return created
}

/** Writes addons/wasd_native/ with both extension files and one library into a folder. */
async function extensions(root: string, marker = 'v1'): Promise<void> {
  await mkdir(join(root, NATIVE_DIR, 'webrtc', 'lib'), { recursive: true })
  await writeFile(join(root, NATIVE_DIR, 'twovoip.gdextension'), marker)
  await writeFile(join(root, NATIVE_DIR, 'webrtc.gdextension'), marker)
  await writeFile(join(root, NATIVE_DIR, 'webrtc', 'lib', 'libwebrtc_native.windows.template_release.x86_64.dll'), marker)
}

const ARCHIVE = Buffer.from('the archive bytes')
const DIGEST = createHash('sha256').update(ARCHIVE).digest('hex')
const never = new AbortController().signal

describe('nativeExtensionsFolder', () => {
  it('takes a local folder that holds the extensions, and refuses one that does not', async () => {
    const local = await folder()
    await extensions(local)
    const source = { path: local, archiveUrl: 'https://unused.test/a.zip', sha256: DIGEST }
    expect(await nativeExtensionsFolder(source, await folder(), () => Promise.reject(new Error('no fetch')), () => Promise.reject(new Error('no unpack')), never)).toBe(local)
    await expect(nativeExtensionsFolder({ ...source, path: await folder() }, await folder(), fetch, () => Promise.resolve(), never))
      .rejects.toBeInstanceOf(NativeExtensionsError)
    expect(await nativeExtensionsFolder({ path: '', archiveUrl: '', sha256: '' }, await folder(), fetch, () => Promise.resolve(), never)).toBeUndefined()
  })

  it('downloads the pinned archive once, checks its digest, and unpacks it into the cache', async () => {
    const cache = await folder()
    const fetched: string[] = []
    const fetchUrl: typeof fetch = (input) => {
      fetched.push(input instanceof Request ? input.url : input instanceof URL ? input.href : input)
      return Promise.resolve(new Response(ARCHIVE))
    }
    const unpacked: string[] = []
    const unpack = async (archive: string, into: string): Promise<void> => {
      expect(await readFile(archive)).toEqual(ARCHIVE)
      unpacked.push(into)
      await extensions(into)
    }
    const source = { path: '', archiveUrl: 'https://releases.test/wasd-native-1.0.0.zip', sha256: DIGEST }
    const found = await nativeExtensionsFolder(source, cache, fetchUrl, unpack, never)
    expect(found).toBe(join(cache, DIGEST))
    expect(await nativeExtensionsFolder(source, cache, fetchUrl, unpack, never)).toBe(found)
    expect(fetched).toEqual(['https://releases.test/wasd-native-1.0.0.zip'])
    // Nothing but the unpacked archive stays in the cache.
    expect(await readdir(cache)).toEqual([DIGEST])
  })

  it('refuses another digest, a failed download, and an archive without the extensions, leaving no cache', async () => {
    const cache = await folder()
    const answer = (status: number): typeof fetch => () => Promise.resolve(new Response(status === 200 ? ARCHIVE : 'missing', { status }))
    const source = { path: '', archiveUrl: 'https://releases.test/a.zip', sha256: DIGEST }
    await expect(nativeExtensionsFolder({ ...source, sha256: 'f'.repeat(64) }, cache, answer(200), extensions, never))
      .rejects.toThrow(`the native extensions archive has SHA-256 ${DIGEST}, not the pinned ${'f'.repeat(64)}`)
    await expect(nativeExtensionsFolder(source, cache, answer(404), extensions, never)).rejects.toThrow('did not download (HTTP 404)')
    await expect(nativeExtensionsFolder(source, cache, answer(200), () => Promise.resolve(), never)).rejects.toThrow(`holds no ${NATIVE_DIR}`)
    expect(await readdir(cache)).toEqual([])
  })
})

describe('installNativeExtensions', () => {
  it('replaces the project\'s copy, lists the extensions where Godot keeps its list, and leaves a link alone', async () => {
    const source = await folder()
    await extensions(source, 'v2')
    const project = await folder()
    await extensions(project, 'v1')
    await writeFile(join(project, NATIVE_DIR, 'old.dll'), 'old')
    await installNativeExtensions(project, source)
    expect(await readFile(join(project, NATIVE_DIR, 'twovoip.gdextension'), 'utf8')).toBe('v2')
    expect(await readdir(join(project, NATIVE_DIR))).not.toContain('old.dll')
    // Without a .godot folder there is no list to keep.
    await expect(lstat(join(project, '.godot'))).rejects.toThrow()
    await mkdir(join(project, '.godot'))
    await writeFile(join(project, '.godot', 'extension_list.cfg'), 'res://addons/other/other.gdextension\nres://addons/wasd_native/webrtc.gdextension\n')
    await installNativeExtensions(project, source)
    expect(await readFile(join(project, '.godot', 'extension_list.cfg'), 'utf8')).toBe(
      'res://addons/other/other.gdextension\nres://addons/wasd_native/webrtc.gdextension\nres://addons/wasd_native/twovoip.gdextension\n',
    )
    expect((await readdir(join(project, 'addons'))).filter(name => name.startsWith('.'))).toEqual([])

    const linked = await folder()
    await mkdir(join(linked, 'addons'))
    await symlink(source, join(linked, NATIVE_DIR))
    await expect(installNativeExtensions(linked, source)).rejects.toThrow('is a link')
  })
})
