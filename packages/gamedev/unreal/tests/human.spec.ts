/** Human creation reaches the same project queue and real Python transport as ordinary Unreal editor calls. */
import { globSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HumanSpec, UnrealHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { describe, expect, it, vi } from 'vitest'
import { readUnrealText } from '../src/files.ts'
import { CREATOR_FILES } from './creator-files.ts'
import { going, until, utf16, writeFiles } from './scratch.ts'
import { studio, type Studio } from './studio.ts'

const HUMAN: HumanSpec = { name: 'Aria', quality: 'hero', preset: 'lead', seed: 17 }
const PROJECT = 'Demo.uproject'
const CREATOR = { Name: 'MetaHumanCharacter', Enabled: true }
const OUTPUT = {
  ok: true, character: '/Game/MetaHumans/Aria/Source/Aria', blueprint: '/Game/MetaHumans/Aria/BP_Aria', preset: 'Ada', note: 'Preset hair.',
} as const
const MESH = { ok: true, mesh: '/Game/People/Aria/Aria/SkeletalMeshes/Aria' } as const

async function creator(made: Studio, descriptor: string | Uint8Array = '{}'): Promise<string> {
  await writeFiles(made.work, { [PROJECT]: descriptor })
  await writeFiles(made.engine.root, CREATOR_FILES)
  return join(made.work, PROJECT)
}

async function create(made: Studio, glb?: string, signal = going): Promise<UnrealHumanResult | undefined> {
  return await made.ctx.serial('game-mcp/unreal-human', made.work, HUMAN, glb, signal)
}

describe('game_create_human in Unreal', () => {
  it('ships both editor scripts in the plugin source that the Desktop app unpacks', async () => {
    const cwd = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')) as { readonly files: string[] }
    const files = globSync(manifest.files, { cwd })
    expect(files).toEqual(expect.arrayContaining(['plugin/Content/Python/wasd_human.py', 'plugin/Content/Python/wasd_makehuman.py']))
  })

  it('withdraws the provider with the Unreal tools', async () => {
    const made = await studio()
    await made.unload()
    expect(await create(made)).toBeUndefined()
  })

  it('does not launch with missing plugins or Core Data, and imports the GLB without enabling Creator', async () => {
    const made = await studio({ editor: { code: { 'def import_human': { value: MESH } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    expect(await create(made)).toMatchObject({ ok: false, reason: expect.stringContaining('MetaHuman Creator plugin') as string })
    await writeFiles(made.engine.root, { 'Engine/Plugins/MetaHuman/MetaHumanCharacter/MetaHumanCharacter.uplugin': '{}' })
    expect(await create(made)).toMatchObject({ ok: false, reason: 'This Unreal Engine installation lacks MetaHuman Creator Core Data. MakeHuman is available in automatic mode.' })
    expect(await made.programs()).not.toContain('UnrealEditor-Cmd')
    const path = join(made.work, 'An "artist"\'s models', 'Aria.glb')
    expect(await create(made, path)).toEqual(MESH)
    const [request] = await made.requests('eval')
    expect(request).toMatchObject({ levelChanges: false })
    expect(request?.code).toContain(JSON.stringify(JSON.stringify([HUMAN, path])))
    expect(request?.code).toContain('task.automated = True')
    const args = (await made.records()).find(({ program }) => program === 'UnrealEditor-Cmd')?.args
    expect(args).toContain('-AgentMode')
    expect(args).not.toContain('-EnablePlugins=MetaHumanCharacter')
    expect(await readFile(join(made.work, PROJECT), 'utf8')).toBe('{}')
  })

  it('preserves the user’s explicit plugin choices and refuses to convert older projects', async () => {
    const made = await studio()
    const disabled = '{"Plugins":[{"Name":"MetaHumanCharacter","Enabled":false}]}'
    const file = await creator(made, disabled)
    expect(await create(made)).toMatchObject({ ok: false, reason: expect.stringContaining('disables') as string })
    expect(await readFile(file, 'utf8')).toBe(disabled)
    await writeFiles(made.work, { [PROJECT]: '{"EngineAssociation":"5.7"}' })
    expect(await create(made)).toMatchObject({ ok: false, reason: expect.stringContaining('5.7') as string, fallback: false })
    expect(await create(made, join(made.work, 'Aria.glb'))).toMatchObject({ ok: false, fallback: false })
    expect(await made.programs()).not.toContain('UnrealEditor-Cmd')
  })

  it('enables Creator after verified assembly and reuses the same headless editor', async () => {
    const made = await studio({ editor: { code: { 'def create_human': { value: OUTPUT } } } })
    const existing = { Name: 'Existing', Enabled: true, TargetAllowList: ['Editor'] }
    const file = await creator(made, utf16(JSON.stringify({ Description: '過場', Plugins: [existing] })))
    expect(await create(made)).toEqual(OUTPUT)
    expect(await create(made)).toEqual(OUTPUT)
    const { text, mark } = await readUnrealText(file)
    expect(mark).toBe('utf16le')
    expect(JSON.parse(text)).toEqual({ Description: '過場', Plugins: [CREATOR, existing] })
    const launches = (await made.records()).filter(({ program }) => program === 'UnrealEditor-Cmd')
    expect(launches).toHaveLength(1)
    expect(launches[0]?.args).toEqual(expect.arrayContaining([
      '-AgentMode', '-unattended', '-nop4', '-EnablePlugins=MetaHumanCharacter', '-NoMetaHumanAccountPortalLoginFallback',
    ]))
    const script = (await made.requests('eval'))[0]?.code
    expect(script).toContain('scope["create_human"]')
    expect(script).toContain(JSON.stringify(JSON.stringify([HUMAN, false])))
  })

  it('restarts an ordinary editor with Creator only when it can leave the project safely', async () => {
    const made = await studio({ editor: { code: { 'get_dirty_map_packages': { value: false }, 'def create_human': { value: OUTPUT } } } })
    const file = await creator(made, '{"FileVersion":3}')
    await made.call('unreal_python', { code: '1', save: false })
    expect(await create(made)).toEqual(OUTPUT)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ FileVersion: 3, Plugins: [CREATOR] })
    expect((await made.programs()).filter(program => program === 'UnrealEditor-Cmd')).toHaveLength(2)
  })

  it('reads the current permission for each character in the same portal-free editor', async () => {
    const made = await studio({ editor: { code: { 'def create_human': { value: OUTPUT } } } })
    await creator(made)
    const cloud = vi.spyOn(made.ctx.gameEngines, 'usesMetaHumanCloud').mockReturnValueOnce(true)
    expect(await create(made)).toEqual(OUTPUT)
    expect(await create(made)).toEqual(OUTPUT)
    expect(cloud).toHaveBeenCalledTimes(2)
    const requests = await made.requests('eval')
    expect(requests[0]?.code).toContain(JSON.stringify(JSON.stringify([HUMAN, true])))
    expect(requests[1]?.code).toContain(JSON.stringify(JSON.stringify([HUMAN, false])))
    const launches = (await made.records()).filter(({ program }) => program === 'UnrealEditor-Cmd')
    expect(launches).toHaveLength(1)
    expect(launches[0]?.args).toContain('-NoMetaHumanAccountPortalLoginFallback')
  })

  it('leaves an editor with unsaved work running', async () => {
    const made = await studio({ editor: { code: { 'get_dirty_map_packages': { value: true } } } })
    const file = await creator(made)
    await made.call('unreal_python', { code: '1', save: false })
    expect(await create(made)).toMatchObject({ ok: false, reason: expect.stringContaining('Save the project') as string })
    expect(await made.requests('quit')).toEqual([])
    expect(await readFile(file, 'utf8')).toBe('{}')
  })

  it.each([
    { value: { ok: false, reason: 'No prepared preset.' }, fallback: undefined },
    { value: { ok: false, reason: 'Choose a new name.', fallback: false }, fallback: false },
    { value: { ok: true, character: OUTPUT.character }, fallback: false },
    { value: MESH, fallback: false },
  ])('leaves the project alone and reports whether a fallback is safe for $value', async ({ value, fallback }) => {
    const made = await studio({ editor: { code: { 'def create_human': { value } } } })
    const file = await creator(made)
    const result = await create(made)
    expect(result?.ok).toBe(false)
    if (result?.ok === false) expect(result.fallback).toBe(fallback)
    expect(await readFile(file, 'utf8')).toBe('{}')
  })

  it.each(['assembly', 'import'])('does not retry a timed out %s and keeps the ordinary editor deadline separate', async (kind) => {
    const made = await studio({ editor: { silentOn: 'eval' } }, { config: { humanTimeoutMs: 1000 } })
    const file = await creator(made)
    const glb = kind === 'import' ? join(made.work, 'Aria.glb') : undefined
    expect(await create(made, glb)).toMatchObject({ ok: false, reason: expect.stringContaining('within 1 seconds') as string, fallback: false })
    expect(await readFile(file, 'utf8')).toBe('{}')
  })

  it('propagates cancellation of a dispatched script without retrying or changing project plugins', async () => {
    const made = await studio({ editor: { silentOn: 'eval' } })
    const file = await creator(made)
    const stop = new AbortController()
    const call = create(made, undefined, stop.signal)
    await until(async () => (await made.requests('eval')).length === 1)
    stop.abort(new Error('stop creating'))
    await expect(call).rejects.toThrow('stop creating')
    expect(await readFile(file, 'utf8')).toBe('{}')
  })
})
