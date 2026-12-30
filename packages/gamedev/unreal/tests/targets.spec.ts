/** What packages games for another system than the computer's, as the add-on's own file describes it. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GAME_TARGETS, nativeTarget, readOwnTarget, targetFile } from '../src/targets.ts'
import { fakePlatform } from './fake-build.ts'
import { scratch, writeFiles } from './scratch.ts'

const TARGET = {
  format: 1, id: '0011223344556677', build: '61469031', gamePlugins: ['EnhancedInput'], shaderPlugins: ['Niagara'],
  plugin: 'targets/windows/WasdWindowsTarget.uplugin', files: ['Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe', 'Engine/Config/Windows/..notes.ini'],
}

/** What the description of the add-on for browsers says besides. */
const WEB = {
  sdk: 'EmscriptenStandIn', notices: 'targets/web/NOTICES.txt',
  program: { packed: 'Engine/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm.br', sha1: '0123456789abcdef0123456789abcdef01234567' },
}

/** Read what `described` says of the add-on for Windows, beside a build of Epic's id 61469031. */
async function read(described: string | object): Promise<Awaited<ReturnType<typeof readOwnTarget>>> {
  const root = await scratch()
  await writeFiles(root, { [targetFile('windows')]: typeof described === 'string' ? described : JSON.stringify(described) })
  return await readOwnTarget(root, 'windows', '61469031')
}

describe('the add-on for another system', () => {
  it('is what its file in the build\'s folder describes', async () => {
    expect(targetFile('windows')).toBe('targets/windows.json')
    expect(await read(TARGET)).toEqual({
      id: '0011223344556677', gamePlugins: new Set(['EnhancedInput']), shaderPlugins: ['Niagara'], plugin: TARGET.plugin, files: TARGET.files,
    })
    const { plugin: _none, ...without } = TARGET
    expect(await read(without)).not.toHaveProperty('plugin')
    expect(await read(TARGET)).not.toHaveProperty('web')
    expect(await read(TARGET)).not.toHaveProperty('metal')
    expect(await read({ ...without, web: WEB })).toMatchObject({ web: WEB })
    expect(await read({ ...without, metal: 'MetalStandIn' })).toMatchObject({ metal: 'MetalStandIn' })
  })

  it('is missing without that file, and with one that is damaged or of another build', async () => {
    expect(await readOwnTarget(join(await scratch(), 'nowhere'), 'web', '61469031')).toBeUndefined()
    for (const described of [
      '{ broken', { ...TARGET, format: 2 }, { ...TARGET, id: 'short' }, { ...TARGET, files: [] }, { ...TARGET, build: '1' },
      { ...TARGET, web: { ...WEB, program: { ...WEB.program, sha1: 'short' } } }, { ...TARGET, web: { sdk: WEB.sdk } },
    ]) {
      expect(await read(described)).toBeUndefined()
    }
  })

  it.each(['../runtime.json', '/etc/hosts', 'Engine/../../x', 'Engine/..', 'Engine//x', './x', 'Engine\\x', 'C:x', ''])('names no file outside that folder, such as "%s"', async (path) => {
    expect(await read({ ...TARGET, files: [path] })).toBeUndefined()
    expect(await read({ ...TARGET, plugin: path })).toBeUndefined()
    expect(await read({ ...TARGET, metal: path })).toBeUndefined()
    for (const web of [{ ...WEB, sdk: path }, { ...WEB, notices: path }, { ...WEB, program: { ...WEB.program, packed: path } }]) {
      expect(await read({ ...TARGET, web })).toBeUndefined()
    }
  })
})

it('knows the target of the computer\'s own system', () => {
  expect(nativeTarget(fakePlatform('mac'))).toBe(GAME_TARGETS.macos)
  expect(nativeTarget(fakePlatform('windows'))).toBe(GAME_TARGETS.windows)
})
