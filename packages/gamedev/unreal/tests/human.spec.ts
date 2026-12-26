/** Human creation reaches the same project queue and real Python transport as ordinary Unreal editor calls. */
import { existsSync, globSync } from 'node:fs'
import { chmod, cp, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { HumanSpec, UnrealHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { readUnrealText } from '../src/files.ts'
import { UnrealInstallation } from '../src/installation.ts'
import { text as textOf } from './composition.ts'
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
const PEOPLE = 'Content/People'
const METAHUMANS = 'Content/MetaHumans'
/** What the scripts and Unreal have written in the middle of an import or an assembly: the mark of the folder, and an asset. */
const MARK = `${PEOPLE}/Aria/.wasd-unfinished`
const HALF = { [MARK]: '', [`${PEOPLE}/Aria/Aria/Textures/Skin.uasset`]: 'half' }
const ASSEMBLY_MARK = `${METAHUMANS}/Aria/.wasd-unfinished`
const HALF_ASSEMBLY = { [ASSEMBLY_MARK]: '', [`${METAHUMANS}/Aria/Common/Skin.uasset`]: 'half' }
const UNSAVED = { get_dirty_map_packages: { value: true } }

async function creator(made: Studio, descriptor: string | Uint8Array = '{}'): Promise<string> {
  await writeFiles(made.work, { [PROJECT]: descriptor })
  await writeFiles(made.engine.root, CREATOR_FILES)
  return join(made.work, PROJECT)
}

async function create(made: Studio, glb?: string, signal = going, convert = false): Promise<UnrealHumanResult | undefined> {
  return await made.ctx.serial('game-mcp/unreal-human', made.work, HUMAN, glb, convert, signal)
}

/** How many editors started so far. */
async function editors(made: Studio): Promise<number> {
  return (await made.programs()).filter(program => program === 'UnrealEditor-Cmd').length
}

/** Wait until an editor runs the import or the assembly. */
async function dispatched(made: Studio, script = 'def import_human'): Promise<void> {
  await until(async () => (await made.requests('eval')).some(({ code }) => String(code).includes(script)))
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
    expect(request?.code).toContain(JSON.stringify(JSON.stringify([HUMAN, path, basename(MARK)])))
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

  it.each([
    ['import', 'def import_human', MESH],
    ['assembly', 'def create_human', OUTPUT],
  ])('converts an older project for an %s once the user agreed, and only when it can go on', async (kind, script, value) => {
    const made = await studio({ editor: { code: { [script]: { value } } } })
    const older = '{"EngineAssociation":"5.7"}'
    const file = join(made.work, PROJECT)
    await writeFiles(made.work, { [PROJECT]: older })
    const glb = kind === 'import' ? join(made.work, 'Aria.glb') : undefined
    if (kind === 'assembly') {
      expect(await create(made, glb, going, true)).toMatchObject({ ok: false, reason: expect.stringContaining('MetaHuman Creator plugin') as string })
      expect(await readFile(file, 'utf8')).toBe(older)
      await writeFiles(made.engine.root, CREATOR_FILES)
    }
    expect(await create(made, glb, going, true)).toEqual(value)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ EngineAssociation: '5.9' })
  })

  it('says before a build whether the project can take the person, and changes nothing of it', async () => {
    const made = await studio()
    const check = (convert = false, built = false): Promise<void> =>
      made.ctx.serial('game-mcp/check-unreal-human', made.work, HUMAN.name, built, convert, going)
    const older = '{"EngineAssociation":"5.7"}'
    await writeFiles(made.work, { [PROJECT]: older })
    await expect(check()).rejects.toMatchObject({ code: 'UNREAL_PROJECT', message: expect.stringMatching(/Ask the user whether to convert .* call again with convert: true/u) as string })
    await expect(check(true)).resolves.toBeUndefined()
    expect(await readFile(join(made.work, PROJECT), 'utf8')).toBe(older)
    await writeFiles(made.work, { [PROJECT]: '{"EngineAssociation":"5.10"}' })
    for (const convert of [false, true]) await expect(check(convert)).rejects.toThrow('was made with Unreal Engine 5.10')
    await writeFiles(made.work, { [PROJECT]: '{}' })
    await expect(check()).resolves.toBeUndefined()
    await writeFiles(made.work, { 'Content/People/Aria/Aria.uasset': '' })
    await expect(check()).rejects.toMatchObject({ code: 'UNREAL_ARGUMENT', message: '/Game/People/Aria already exists. Choose a new name.' })
    // What an earlier import left unfinished goes away before the next one.
    await writeFiles(made.work, { [MARK]: '' })
    await expect(check()).resolves.toBeUndefined()
    await rm(join(made.work, MARK))
    // The import of a GLB that is built already looks at the folder itself.
    await expect(check(false, true)).resolves.toBeUndefined()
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
      '-AgentMode', '-unattended', '-EnablePlugins=MetaHumanCharacter', '-NoMetaHumanAccountPortalLoginFallback',
    ]))
    const script = (await made.requests('eval'))[0]?.code
    expect(script).toContain('scope["create_human"]')
    expect(script).toContain(JSON.stringify(JSON.stringify([HUMAN, false, basename(MARK)])))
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
    const requests = (await made.requests('eval')).filter(({ code }) => String(code).includes('def create_human'))
    expect(requests[0]?.code).toContain(JSON.stringify(JSON.stringify([HUMAN, true, basename(MARK)])))
    expect(requests[1]?.code).toContain(JSON.stringify(JSON.stringify([HUMAN, false, basename(MARK)])))
    const launches = (await made.records()).filter(({ program }) => program === 'UnrealEditor-Cmd')
    expect(launches).toHaveLength(1)
    expect(launches[0]?.args).toContain('-NoMetaHumanAccountPortalLoginFallback')
  })

  it('leaves an editor with unsaved work running that would have to start again for Creator, and imports a MakeHuman in it instead', async () => {
    const made = await studio({ editor: { code: { ...UNSAVED, 'def import_human': { value: MESH } } } })
    const file = await creator(made)
    await made.call('unreal_python', { code: '1', save: false })
    expect(await create(made)).toEqual({
      ok: false, reason: 'The Unreal editor has to start again for this, which would lose its unsaved changes. Save the project with unreal_python first.', unsaved: true,
    })
    expect(await create(made, join(made.work, 'Aria.glb'))).toEqual(MESH)
    expect(await made.requests('quit')).toEqual([])
    expect(await editors(made)).toBe(1)
    expect(await readFile(file, 'utf8')).toBe('{}')
  })

  it('leaves an editor with unsaved work running whose engine lacks Creator, also once an engine that has it takes that one\'s place', async () => {
    const made = await studio({ editor: { code: { ...UNSAVED, 'def import_human': { value: MESH } } } })
    await writeFiles(made.work, { [PROJECT]: JSON.stringify({ Plugins: [CREATOR] }) })
    await made.call('unreal_python', { code: '1', save: false })
    const root = join(made.folder, 'own')
    await cp(made.engine.root, root, { recursive: true })
    await writeFiles(root, CREATOR_FILES)
    const ready = { state: 'ready', engine: { ...made.engine, root }, plugin: join(root, 'WasdEngine', 'WasdEngine.uplugin') } as const
    const looks = [
      vi.spyOn(UnrealInstallation.prototype, 'latest').mockReturnValue(ready),
      vi.spyOn(UnrealInstallation.prototype, 'require').mockResolvedValue(ready),
    ]
    onTestFinished(() => { for (const look of looks) look.mockRestore() })
    expect(await create(made)).toEqual({
      ok: false, reason: 'The Unreal editor has to start again for this, which would lose its unsaved changes. Save the project with unreal_python first.', unsaved: true,
    })
    expect(await create(made, join(made.work, 'Aria.glb'))).toEqual(MESH)
    expect(await editors(made)).toBe(1)
    await made.configure({ editor: { code: { get_dirty_map_packages: { value: false }, 'def create_human': { value: OUTPUT } } } })
    expect(await create(made)).toEqual(OUTPUT)
    expect(await editors(made)).toBe(2)
  })

  it('assembles in the editor that another tool started, also beside unsaved work, where the project enables Creator itself', async () => {
    const made = await studio({ editor: { code: { ...UNSAVED, 'def create_human': { value: OUTPUT } } } })
    const enabled = JSON.stringify({ Plugins: [CREATOR] })
    const file = await creator(made, enabled)
    await made.call('unreal_python', { code: '1', save: false })
    expect(await create(made)).toEqual(OUTPUT)
    expect(await editors(made)).toBe(1)
    expect(await readFile(file, 'utf8')).toBe(enabled)
  })

  it('makes no other kind of person while the editor finishes work that a stopped call left, but does for an editor that does not start', async () => {
    const made = await studio({ editor: { code: { ...UNSAVED, 'def import_human': { goesOn: true, value: MESH } } } })
    await creator(made)
    await made.call('unreal_python', { code: 'level = 1', save: false })
    const stop = new AbortController()
    const left = create(made, join(made.work, 'Aria.glb'), stop.signal)
    await dispatched(made)
    stop.abort(new Error('stop creating'))
    await until(async () => textOf(await made.call('unreal_python', { code: '1', save: false })).includes('still importing Aria'))
    expect(await create(made)).toMatchObject({ ok: false, reason: expect.stringContaining('still importing Aria') as string, fallback: false })
    await made.finishCode()
    await left
    await made.call('unreal_stop', { editor: true })
    await made.configure({ editor: { stdout: `LogInit: Error: Creator broke in ${made.work}/Config\n`, exitBeforeHello: 3 } })
    const failed = await create(made)
    expect(failed).toMatchObject({ ok: false, reason: expect.stringContaining('Creator broke in .../Config') as string })
    expect(failed).not.toHaveProperty('fallback')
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

  it('ends the reason of a failure with the last errors that Unreal logged, and keeps them out of the next call', async () => {
    const logs = [
      ['warning', 'LogMetaHuman: A warning'],
      ['error', 'LogMetaHuman: The first one'],
      ...['LogMetaHuman: The body has no skin\n  a call stack', 'LogMaterial: No shader', 'LogMetaHuman: The body has no skin', 'LogMaterial: No light'].map(message => ['error', message]),
      ['error', 'LogScript: The preset has no rig.'],
    ].map(([level, message]) => ({ level: level!, message: message! }))
    const made = await studio({ editor: { code: { 'def create_human': { logs, value: { ok: false, reason: 'Creator failed. The preset has no rig.' } } } } })
    await creator(made)
    expect(await create(made)).toEqual({
      ok: false,
      reason: 'Creator failed. The preset has no rig. Unreal\'s last errors: LogMetaHuman: The body has no skin | LogMaterial: No shader | LogMaterial: No light',
    })
    expect(textOf(await made.call('unreal_python', { code: '1', save: false }))).not.toContain('Log')
  })

  it('keeps the errors that Unreal logged during an import that succeeded out of the next call', async () => {
    const made = await studio({ editor: { code: { 'def import_human': { logs: [{ level: 'error', message: 'LogInterchange: No texture' }], value: MESH } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    expect(await create(made, join(made.work, 'Aria.glb'))).toEqual(MESH)
    expect(textOf(await made.call('unreal_python', { code: '1', save: false }))).not.toContain('LogInterchange')
  })

  it('ends a reason as a sentence before what follows it', async () => {
    const made = await studio({ editor: { code: { ...UNSAVED, 'def import_human': { writes: HALF, error: 'Traceback\nRuntimeError: boom' } } } })
    await creator(made)
    await made.call('unreal_python', { code: '1', save: false })
    expect(await create(made, join(made.work, 'Aria.glb'))).toMatchObject({ reason: expect.stringMatching(/^RuntimeError: boom\. The editor still has what /u) as string })
    await made.call('unreal_stop', { editor: true })
    const logs = [{ level: 'error', message: 'LogMetaHuman: No light' }]
    await made.configure({ editor: { code: { 'def create_human': { logs, error: 'RuntimeError: boom' } } } })
    expect(await create(made)).toMatchObject({
      reason: 'RuntimeError: boom. Check the project\'s assets before retrying. Unreal\'s last errors: LogMetaHuman: No light',
    })
  })

  it('quotes nothing of a log that can name the user\'s Epic account', async () => {
    const reason = 'Creator could not download all face and body textures.'
    const logs = [{ level: 'error', message: 'LogEOSSDK: LogEOSAuth: 0123 is gone' }]
    const made = await studio({ editor: { code: { 'def create_human': { logs, value: { ok: false, reason } } } } })
    await creator(made)
    const cloud = vi.spyOn(made.ctx.gameEngines, 'usesMetaHumanCloud').mockReturnValueOnce(true)
    expect(await create(made)).toEqual({ ok: false, reason })
    expect(await create(made)).toEqual({ ok: false, reason: `${reason} Unreal's last errors: LogEOSSDK: LogEOSAuth: 0123 is gone` })
    await made.call('unreal_stop', { editor: true })
    await made.configure({ editor: { stdout: 'LogMetaHumanAuth: Display: User name is Jo\n', closeOn: 'eval' } })
    cloud.mockReturnValueOnce(true)
    expect(await create(made)).toEqual({ ok: false, reason: 'The Unreal editor closed its connection. Check the project\'s assets before retrying.', fallback: false })
  })

  it('shows no folder of the user in what Unreal says, from the root on or from the engine\'s folder on', async () => {
    const made = await studio()
    const user = basename(homedir())
    const said = [
      `A ${made.work}/Content/Rock.uasset`, `B ../../../..${made.work.replace(/^[A-Z]:/iu, '')}/Content/Rock.uasset`,
      `C ..\\..\\${basename(dirname(made.work))}\\${basename(made.work).toUpperCase()}\\Content\\Rock.uasset`,
      `D ${homedir()}/Library/x`, `E ../../../${user}/Library/x`, `F ../../../${user}-2/x`,
    ].join(', ')
    await made.configure({ editor: { code: { 'def import_human': { value: { ok: false, reason: said } } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    const result = await create(made, join(made.work, 'Aria.glb'))
    expect(result?.ok === false && result.reason).toBe([
      'A .../Content/Rock.uasset', 'B .../Content/Rock.uasset', 'C ...\\Content\\Rock.uasset', 'D .../Library/x', 'E .../Library/x', `F ../../../${user}-2/x`,
    ].join(', '))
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

  it.each([
    ['import', 'def import_human', `${PEOPLE}/Aria`, HALF],
    ['assembly', 'def create_human', `${METAHUMANS}/Aria`, HALF_ASSEMBLY],
  ])('ends the editor of a cancelled %s with what it saved so far, so that the next call goes on at once', async (kind, script, folder, half) => {
    const made = await studio({ editor: { code: { [script]: { goesOn: true } } } })
    await creator(made)
    const stop = new AbortController()
    const call = create(made, kind === 'import' ? join(made.work, 'Aria.glb') : undefined, stop.signal)
    await dispatched(made, script)
    await writeFiles(made.work, { ...half, [`${PEOPLE}/Bea/Bea.uasset`]: 'whole' })
    stop.abort(new Error('stop creating'))
    await expect(call).rejects.toThrow('stop creating')
    expect((await made.call('unreal_python', { code: '1', save: false })).isError).toBe(false)
    expect(await editors(made)).toBe(2)
    expect(existsSync(join(made.work, folder))).toBe(false)
    expect(existsSync(join(made.work, `${PEOPLE}/Bea/Bea.uasset`))).toBe(true)
  })

  it.each([
    ['its script found a problem', { value: { ok: false, reason: 'Unreal did not import the facial rig.' } }, {}, 'Unreal did not import the facial rig.'],
    ['its script raised an error', { error: 'Traceback\nRuntimeError: no memory' }, {}, 'RuntimeError: no memory'],
    ['its time ran out', { goesOn: true }, { humanTimeoutMs: 1000 }, 'did not answer within 1 seconds'],
  ])('takes away what an import left when %s, so that the same one can follow', async (_what, reply, config, reason) => {
    const made = await studio({ editor: { code: { 'def import_human': { writes: HALF, ...reply } } } }, { config })
    await writeFiles(made.work, { [PROJECT]: '{}', [`${PEOPLE}/Bea/Bea.uasset`]: 'whole' })
    const glb = join(made.work, 'Aria.glb')
    expect(await create(made, glb)).toMatchObject({ ok: false, reason: expect.stringContaining(reason) as string })
    expect(await readdir(join(made.work, PEOPLE))).toEqual(['Bea'])
    await made.configure({ editor: { code: { 'def import_human': { value: MESH } } } })
    expect(await create(made, glb)).toEqual(MESH)
    // The next editor never saw what the first one held of the person.
    expect(await editors(made)).toBe(2)
  })

  it('keeps the files that somebody else put into the person\'s folder before the script could mark it', async () => {
    const own = `${PEOPLE}/Aria/Own.uasset`
    const refusal = { ok: false, reason: '/Game/People/Aria already holds other assets.', fallback: false }
    const made = await studio({ editor: { code: { 'def import_human': { writes: { [own]: 'whole' }, value: refusal } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    expect(await create(made, join(made.work, 'Aria.glb'))).toEqual(refusal)
    expect(existsSync(join(made.work, own))).toBe(true)
  })

  it('replaces what an import left that ended with the app, and takes the mark away once the person is there', async () => {
    const made = await studio({ editor: { code: { 'def import_human': { writes: { [MARK]: '', [`${PEOPLE}/Aria/Aria.uasset`]: 'whole' }, value: MESH } } } })
    await writeFiles(made.work, { [PROJECT]: '{}', ...HALF })
    expect(await create(made, join(made.work, 'Aria.glb'))).toEqual(MESH)
    expect(await readdir(join(made.work, PEOPLE, 'Aria'))).toEqual(['Aria.uasset'])
    expect(await editors(made)).toBe(1)
  })

  it('leaves a failed import\'s assets with an editor that holds unsaved work, and imports again once that is saved', async () => {
    const failure = { writes: HALF, value: { ok: false, reason: 'No rig.' } }
    const made = await studio({ editor: { code: { ...UNSAVED, 'def import_human': failure } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    await made.call('unreal_python', { code: 'level = 1', save: false })
    const glb = join(made.work, 'Aria.glb')
    expect(await create(made, glb)).toMatchObject({
      ok: false, reason: 'No rig. The editor still has what the import left, beside unsaved changes of other calls. Save the project with unreal_python before the next try.',
    })
    expect(await create(made, glb)).toMatchObject({
      ok: false, reason: 'An earlier import left unfinished assets in /Game/People/Aria. To delete them, the Unreal editor has to start again, which would lose its '
        + 'unsaved changes. Save the project with unreal_python first.',
    })
    expect(existsSync(join(made.work, MARK))).toBe(true)
    expect(await editors(made)).toBe(1)
    await made.configure({ editor: { code: { get_dirty_map_packages: { value: false }, 'def import_human': { value: MESH } } } })
    expect(await create(made, glb)).toEqual(MESH)
    expect(await editors(made)).toBe(2)
    expect(existsSync(join(made.work, PEOPLE, 'Aria'))).toBe(false)
  })

  it('replaces what an assembly left that ended with the app, and takes the mark away once the person is there', async () => {
    const made = await studio({ editor: { code: { 'def create_human': { writes: { [ASSEMBLY_MARK]: '', [`${METAHUMANS}/Aria/BP_Aria.uasset`]: 'whole' }, value: OUTPUT } } } })
    await creator(made)
    await writeFiles(made.work, HALF_ASSEMBLY)
    expect(await create(made)).toEqual(OUTPUT)
    expect(await readdir(join(made.work, METAHUMANS, 'Aria'))).toEqual(['BP_Aria.uasset'])
    expect(await editors(made)).toBe(1)
  })

  it('keeps a MetaHuman that an editor with unsaved work finished for a stopped call, which others may use by then', async () => {
    const assembly = { writes: HALF_ASSEMBLY, goesOn: true, value: OUTPUT }
    const made = await studio({ editor: { code: { ...UNSAVED, 'def create_human': assembly } } })
    await creator(made, JSON.stringify({ Plugins: [CREATOR] }))
    await made.call('unreal_python', { code: 'level = 1', save: false })
    const stop = new AbortController()
    const stopped = create(made, undefined, stop.signal)
    await dispatched(made, 'def create_human')
    stop.abort(new Error('stop creating'))
    await until(async () => textOf(await made.call('unreal_python', { code: '1', save: false })).includes('still creating Aria'))
    await made.finishCode()
    expect(await stopped).toEqual(OUTPUT)
    expect(await readdir(join(made.work, METAHUMANS, 'Aria'))).toEqual(['Common'])
    // The script of a later call finds the name taken, also once the other work is saved.
    const taken = { ok: false, reason: '/Game/MetaHumans/Aria already exists. Choose a new name.', fallback: false } as const
    await made.configure({ editor: { code: { get_dirty_map_packages: { value: false }, 'def create_human': { value: taken } } } })
    expect(await create(made)).toEqual(taken)
    expect(await readdir(join(made.work, METAHUMANS, 'Aria'))).toEqual(['Common'])
    expect(await editors(made)).toBe(1)
  })

  it('makes a MetaHuman again whose stopped assembly failed beside unsaved work, once that is saved', async () => {
    const assembly = { writes: HALF_ASSEMBLY, goesOn: true, value: { ok: false, reason: 'No clothes.', fallback: false } }
    const made = await studio({ editor: { code: { ...UNSAVED, 'def create_human': assembly } } })
    await creator(made, JSON.stringify({ Plugins: [CREATOR] }))
    await made.call('unreal_python', { code: 'level = 1', save: false })
    const stop = new AbortController()
    const stopped = expect(create(made, undefined, stop.signal)).rejects.toThrow('stop creating')
    await dispatched(made, 'def create_human')
    stop.abort(new Error('stop creating'))
    await until(async () => textOf(await made.call('unreal_python', { code: '1', save: false })).includes('still creating Aria'))
    await made.finishCode()
    await stopped
    // Nobody heard of the failure, so the next call may not take the name for somebody else's.
    expect(await create(made)).toEqual({
      ok: false, unsaved: true,
      reason: 'An earlier assembly left unfinished assets in /Game/MetaHumans/Aria. To delete them, the Unreal editor has to start again, which would lose its '
        + 'unsaved changes. Save the project with unreal_python first.',
    })
    expect(existsSync(join(made.work, METAHUMANS, 'Aria/Common/Skin.uasset'))).toBe(true)
    expect(await editors(made)).toBe(1)
    await made.configure({ editor: { code: { get_dirty_map_packages: { value: false }, 'def create_human': { value: OUTPUT } } } })
    expect(await create(made)).toEqual(OUTPUT)
    expect(await editors(made)).toBe(2)
    expect(existsSync(join(made.work, METAHUMANS, 'Aria'))).toBe(false)
  })

  it.each([
    ['import', HALF, `${PEOPLE}/Aria`, 'def import_human'],
    ['assembly', HALF_ASSEMBLY, `${METAHUMANS}/Aria`, 'def create_human'],
  ])('leaves nothing of an %s that ends as the app quits, since nobody may read its answer', async (kind, half, folder, script) => {
    const made = await studio({ editor: { code: { [script]: { writes: half, goesOn: true } } } })
    await creator(made)
    const call = create(made, kind === 'import' ? join(made.work, 'Aria.glb') : undefined).catch((error: unknown) => ({ rejected: String(error) }))
    await until(() => Object.keys(half).every(file => existsSync(join(made.work, file))))
    await made.unload()
    expect(existsSync(join(made.work, folder))).toBe(false)
    expect(await call).not.toMatchObject({ ok: true })
  })

  it.each([
    ['its script found a problem', { value: { ok: false, reason: 'No clothes.', fallback: false } }, {}],
    ['its script raised an error', { error: 'RuntimeError: no memory' }, {}],
    ['its time ran out', { goesOn: true }, { humanTimeoutMs: 1000 }],
  ])('keeps what an assembly left when %s, also from later calls, since its reason says to look at it', async (_what, reply, config) => {
    const made = await studio({ editor: { code: { 'def create_human': { writes: HALF_ASSEMBLY, ...reply } } } }, { config })
    await creator(made)
    expect(await create(made)).toMatchObject({ ok: false, fallback: false })
    expect(await readdir(join(made.work, METAHUMANS, 'Aria'))).toEqual(['Common'])
    await made.configure({ editor: { code: { 'def create_human': { value: { ok: false, reason: 'Occupied.', fallback: false } } } } })
    expect(await create(made)).toMatchObject({ ok: false, reason: 'Occupied.' })
    expect(await readFile(join(made.work, METAHUMANS, 'Aria/Common/Skin.uasset'), 'utf8')).toBe('half')
  })

  it('leaves no empty folder of an assembly that wrote nothing, which would take the name, but keeps one that was there before', async () => {
    const nothing = { value: { ok: false, reason: 'No memory.', fallback: false } }
    const made = await studio({ editor: { code: { 'def create_human': { writes: { [ASSEMBLY_MARK]: '' }, ...nothing } } } })
    await creator(made)
    expect(await create(made)).toMatchObject({ reason: 'No memory.' })
    expect(await readdir(join(made.work, METAHUMANS))).toEqual([])
    await mkdir(join(made.work, METAHUMANS, 'Aria'))
    await made.configure({ editor: { code: { 'def create_human': nothing } } })
    expect(await create(made)).toMatchObject({ reason: 'No memory.' })
    expect(await readdir(join(made.work, METAHUMANS))).toEqual(['Aria'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([
    ['import', HALF, `${PEOPLE}/Aria`, 'def import_human', MESH],
    ['assembly', HALF_ASSEMBLY, `${METAHUMANS}/Aria`, 'def create_human', OUTPUT],
  ])('says which files of an unfinished %s another program holds, and makes the person once it lets go of them', async (kind, half, folder, script, value) => {
    const made = await studio({ editor: { code: { [script]: { value } } } })
    await creator(made)
    await writeFiles(made.work, half)
    const held = join(made.work, dirname(Object.keys(half)[1]!))
    // As on Windows, where a file that a program has open cannot be deleted.
    await chmod(held, 0o555)
    const glb = kind === 'import' ? join(made.work, 'Aria.glb') : undefined
    const refused = await create(made, glb)
    await chmod(held, 0o755)
    expect(refused).toMatchObject({
      ok: false, fallback: false, reason: `An earlier ${kind} left unfinished assets in ${join(made.work, folder)}, and another program holds them. Try again in a moment, or delete that folder.`,
    })
    // The mark is still there, so the files are known for what they are.
    expect(await readdir(join(made.work, folder))).toContain(basename(MARK))
    expect(await made.programs()).not.toContain('UnrealEditor-Cmd')
    expect(await create(made, glb)).toEqual(value)
    expect(existsSync(join(made.work, folder))).toBe(false)
  })

  // Five rounds of file removal retries take three seconds on their own. Leave time to start the editor fixture too.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([
    ['a moment, and gives the person', 900],
    ['longer, and says that the next call would delete the person', undefined],
  ])('waits while another program holds the mark of a finished person for %s', { timeout: 15_000 }, async (_what, releaseMs) => {
    const made = await studio({ editor: { code: { 'def import_human': { writes: HALF, goesOn: true, value: MESH } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    const call = create(made, join(made.work, 'Aria.glb'))
    await until(() => existsSync(join(made.work, MARK)))
    const held = join(made.work, PEOPLE, 'Aria')
    await chmod(held, 0o555)
    try {
      await made.finishCode()
      if (releaseMs !== undefined) {
        await setTimeout(releaseMs)
        await chmod(held, 0o755)
      }
      const reason = `Another program holds ${join(made.work, MARK)}. Delete that file, or the next call for Aria deletes the folder it is in.`
      expect(await call).toEqual(releaseMs === undefined ? { ok: false, reason, fallback: false } : MESH)
      expect(existsSync(join(made.work, MARK))).toBe(releaseMs === undefined)
    } finally {
      await chmod(held, 0o755)
    }
  })

  it('waits with the same import until a cancelled one has ended and is gone', async () => {
    const made = await studio({ editor: { ignoresTerm: true, code: { 'def import_human': { writes: HALF, goesOn: true } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    const glb = join(made.work, 'Aria.glb')
    const stop = new AbortController()
    const call = create(made, glb, stop.signal)
    await dispatched(made)
    await made.configure({ editor: { code: { 'def import_human': { value: MESH } } } })
    stop.abort(new Error('stop creating'))
    const again = create(made, glb)
    await expect(call).rejects.toThrow('stop creating')
    expect(await again).toEqual(MESH)
    expect(existsSync(join(made.work, PEOPLE, 'Aria'))).toBe(false)
  })

  it('passes on the file of a project on a mapped drive, which Windows resolves to a path of another computer', async () => {
    const made = await studio({ editor: { code: { 'def import_human': { value: MESH } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    const glb = '\\\\nas\\games\\cast\\models\\people\\Aria.glb'
    expect(await create(made, glb)).toEqual(MESH)
    expect((await made.requests('eval'))[0]?.code).toContain(JSON.stringify(JSON.stringify([HUMAN, glb, basename(MARK)])))
  })

  it('finishes a cancelled import whose editor holds another call\'s unsaved work, and tells the calls that would wait for its end', async () => {
    const made = await studio({ editor: { code: { ...UNSAVED, 'def import_human': { writes: HALF, goesOn: true, value: MESH } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    await made.call('unreal_python', { code: 'level = 1', save: false })
    const stop = new AbortController()
    const call = create(made, join(made.work, 'Aria.glb'), stop.signal)
    await dispatched(made)
    const waiting = made.call('unreal_python', { code: 'waits = 1', save: false })
    stop.abort(new Error('stop creating'))
    const busy = 'The Unreal editor of Demo is still importing Aria for a call that was stopped, and holds changes of other calls that are not saved. '
      + 'Try again once it is done. An agent can end it with unreal_stop and editor: true, which loses them.'
    expect(textOf(await waiting)).toContain(busy)
    expect(textOf(await made.call('unreal_python', { code: 'later = 1', save: false }))).toContain(busy)
    expect(textOf(await made.call('unreal_run'))).toContain(busy)
    // The import saves its assets and ends. The editor stays with the unsaved work in it.
    await writeFiles(made.work, { [`${PEOPLE}/Aria/Aria.uasset`]: 'whole' })
    await made.finishCode()
    expect(await call).toEqual(MESH)
    expect(existsSync(join(made.work, MARK))).toBe(false)
    expect((await made.call('unreal_python', { code: 'after = 1', save: false })).isError).toBe(false)
    expect(await editors(made)).toBe(1)
    const sent = (await made.requests('eval')).map(({ code }) => String(code))
    expect(sent).toContain('after = 1')
    for (const told of ['waits = 1', 'later = 1']) expect(sent).not.toContain(told)
  })

  it('goes on after unreal_stop ended the editor that a cancelled import kept busy, without what that left', async () => {
    const made = await studio({ editor: { code: { ...UNSAVED, 'def import_human': { writes: HALF, goesOn: true } } } })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    await made.call('unreal_python', { code: '1', save: false })
    const glb = join(made.work, 'Aria.glb')
    const stop = new AbortController()
    const gone = expect(create(made, glb, stop.signal)).rejects.toThrow('stop creating')
    await dispatched(made)
    stop.abort(new Error('stop creating'))
    await until(async () => textOf(await made.call('unreal_python', { code: '1', save: false })).includes('still importing Aria'))
    expect(textOf(await made.call('unreal_stop', { editor: true }))).toBe('Stopped the editor.')
    await made.configure({ editor: { code: { 'def import_human': { value: MESH } } } })
    expect((await made.call('unreal_python', { code: '1', save: false })).isError).toBe(false)
    await gone
    expect(existsSync(join(made.work, PEOPLE, 'Aria'))).toBe(false)
    expect(await create(made, glb)).toEqual(MESH)
    expect(await editors(made)).toBe(2)
  })

  it.each([
    ['an import', 'cancelled', `${PEOPLE}/Aria/Aria.uasset`, 'def import_human'],
    ['an import', 'failed', `${PEOPLE}/Aria/Aria.uasset`, 'def import_human'],
    ['an assembly', 'cancelled', `${METAHUMANS}/Aria/BP_Aria.uasset`, 'def create_human'],
    ['an assembly', 'failed', `${METAHUMANS}/Aria/BP_Aria.uasset`, 'def create_human'],
  ])('keeps assets that were there before %s that %s', async (kind, ends, asset, script) => {
    const made = await studio({ editor: { code: { [script]: ends === 'cancelled' ? { goesOn: true } : { value: { ok: false, reason: 'Occupied.' } } } } })
    await creator(made)
    await writeFiles(made.work, { [asset]: 'mine' })
    const stop = new AbortController()
    const call = create(made, kind === 'an import' ? join(made.work, 'Aria.glb') : undefined, stop.signal)
    await dispatched(made, script)
    if (ends === 'cancelled') {
      stop.abort(new Error('stop creating'))
      await expect(call).rejects.toThrow('stop creating')
    } else expect(await call).toEqual({ ok: false, reason: 'Occupied.' })
    await made.call('unreal_python', { code: '1', save: false })
    expect(await readFile(join(made.work, asset), 'utf8')).toBe('mine')
  })

  it.each([
    [{}, 2700],
    [{ humanTimeoutMs: 60_000 }, 1200],
    [{ humanTimeoutMs: 60_000, startTimeoutMs: 60_000, callTimeoutMs: 90_500 }, 91],
  ])('gives the editor the longest of its limits before Unreal takes it for hung: %j', async (config, seconds) => {
    const made = await studio({ editor: { code: { 'def import_human': { value: MESH } } } }, { config })
    await writeFiles(made.work, { [PROJECT]: '{}' })
    expect(await create(made, join(made.work, 'Aria.glb'))).toEqual(MESH)
    const args = (await made.records()).find(({ program }) => program === 'UnrealEditor-Cmd')?.args
    expect(args?.filter(arg => arg.startsWith('-HangTimeout='))).toEqual([`-HangTimeout=${seconds}`])
  })
})
