/** What the plugin offers to agents, to the Game tab, and to the choice of engines, as the user's choice changes. */
import { access, readdir, readFile, utimes } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { GameEngineId, GameEnginesView } from '@deepseek-ai/dsh-game-engines'
import type { GodotFollowItem, GodotRuntimeView } from '@deepseek-ai/dsh-godot'
import { describe, expect, it, vi } from 'vitest'
import * as Unreal from '../src/index.ts'
import { EXPORT_NOTICE, statusMessage } from '../src/installation.ts'
import { EPIC_TERMS, pluginSourceDigits } from '../src/own-build.ts'
import { unrealPrompt } from '../src/prompt.ts'
import { text } from './composition.ts'
import { acceptLicense } from './fake-build.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'
import { studio, type Studio } from './studio.ts'

const TOOLS = ['unreal_project', 'unreal_run', 'unreal_play', 'unreal_logs', 'unreal_stop', 'unreal_tools', 'unreal_edit', 'unreal_python', 'unreal_package']
/** How long a state may take to show: longer than vitest's second, since a busy computer starts processes slowly. */
const SOON = { timeout: 10_000 }

/** The installed build whose license the user accepted, as the choice of engines shows it. */
const READY = { id: 'unreal', state: 'ready', version: '5.9.0', metaHumanCoreData: 'missing', terms: EPIC_TERMS }

const { Config } = Unreal

/** The tools that the Session's agent has, and whether its system prompt has their guide. */
const offered = async ({ ctx }: Studio): Promise<[readonly string[], boolean]> => [
  TOOLS.filter(name => ctx.tools.get(name) !== undefined),
  (await ctx.systemPrompt.assemble()).sections.find(({ name }) => name === 'unreal')?.text === unrealPrompt('5.9'),
]

/** Read a stream into a list until the spec ends. */
function collect<T>(made: Studio, stream: (signal: AbortSignal) => AsyncIterable<T>): T[] {
  const items: T[] = []
  const stop = new AbortController()
  made.ctx.effect(() => () => { stop.abort() })
  void (async () => { for await (const item of stream(stop.signal)) items.push(item) })().catch(() => {})
  return items
}

/** The states of Unreal that the choice of engines showed. */
function engineViews(made: Studio): () => unknown[] {
  const views = collect<GameEnginesView>(made, signal => made.ctx.gameEngines.follow(signal))
  return () => views.map(({ engines }) => engines.find(({ id }) => id === 'unreal'))
}

/** The states of the engine that the Session's Game tab showed. */
function tabViews(made: Studio): () => GodotRuntimeView[] {
  const items = collect<GodotFollowItem>(made, signal => made.ctx.godot.follow(made.agent.id, signal))
  return () => items.flatMap(item => 'runtime' in item ? [item.runtime] : [])
}

/** What the plugin warns of as it starts with settings of a profile. */
async function warnings(settings: Partial<Unreal.Config>): Promise<string[]> {
  const made = await studio()
  await made.unload()
  const warned = vi.spyOn(made.ctx.logger, 'warn').mockImplementation(() => {})
  await made.ctx.plugin(Unreal, Config({ dataRoot: join(made.folder, 'unreal'), ...settings }))
  return warned.mock.calls.map(([message]) => String(message))
}

describe('the configuration', () => {
  it('pins the managed release built from the plugin in this app', async () => {
    const config = Config({ dataRoot: '/data' })
    const source = await pluginSourceDigits(join(import.meta.dirname, '../plugin'))
    const [folder = '', ...ids] = config.ownBuildManifestUrl.split(/-(?=[0-9a-f]{16}[-.])/u)
    // The add-ons came after the build, whose release takes no more files.
    expect(folder).toBe(`https://github.com/WASDEngine/WASD-Engine/releases/download/unreal-${config.ownBuildVersion}-add-ons.1/manifest`)
    // The source of the plugin, then the add-ons: a Mac's for browser and Windows games, and a PC's for browser games.
    const id: unknown = expect.stringMatching(/^[0-9a-f]{16}$/u)
    expect(ids).toEqual([source, id, id, expect.stringMatching(/^[0-9a-f]{16}\.json$/u)])
    expect(config.ownBuildManifestSha256).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('ends every process within the few seconds that a closing app has', () => {
    // One that ignores the request to end takes the grace twice.
    expect(2 * Config({ dataRoot: '/data' }).stopGraceMs).toBeLessThanOrEqual(8000)
  })

  it('refuses a time that Node cannot wait for', () => {
    for (const field of ['startTimeoutMs', 'stopGraceMs', 'callTimeoutMs', 'humanTimeoutMs', 'editorIdleMs', 'buildTimeoutMs', 'packageTimeoutMs', 'checkIntervalMs']) {
      expect(() => Config({ dataRoot: '/data', [field]: 2 ** 31 }), field).toThrow()
      expect(Config({ dataRoot: '/data', [field]: 2 ** 31 - 1 })[field as 'callTimeoutMs']).toBe(2 ** 31 - 1)
    }
  })

  it('refuses a manifest that would come without TLS from another computer', () => {
    for (const url of ['http://example.com/manifest.json', 'ftp://example.com/manifest.json', 'manifest.json']) {
      expect(() => { Unreal.apply({} as never, Config({ dataRoot: '/data', ownBuildManifestUrl: url })) }).toThrow(
        `Unreal plugin: ownBuildManifestUrl must be empty, an https URL, or an http URL of this computer, got ${JSON.stringify(url)}.`)
    }
  })

  it('refuses a version of the build that does not start with Unreal\'s release', () => {
    for (const ownBuildVersion of ['', '5.9', '5.9-wasd.2', 'wasd-5.9.0']) {
      expect(() => Config({ dataRoot: '/data', ownBuildVersion }), ownBuildVersion).toThrow()
    }
    expect(Config({ dataRoot: '/data', ownBuildVersion: '5.10.1-wasd.1' }).ownBuildVersion).toBe('5.10.1-wasd.1')
  })

  it.each([
    [{ engineRoot: '/Users/Shared/Epic Games/UE_5.9' }, 'engineRoot: "/Users/Shared/Epic Games/UE_5.9"'],
    [{ engineVersion: '5.8' }, 'engineVersion: "5.8"'],
    [{ engineRoot: 'C:\\UE_5.8', engineVersion: '5.8' }, 'engineRoot: "C:\\\\UE_5.8", engineVersion: "5.8"'],
  ])('warns that %o has lost its effect', async (settings, named) => {
    expect(await warnings(settings)).toEqual([
      'Unreal plugin: WASD Engine runs its own build of Unreal Engine alone, which the user installs in Settings › General, so these settings have no effect '
      + `any more: ${named}.`,
    ])
  })

  it.each([{}, { engineRoot: '', engineVersion: '5.9' }])('says nothing about %o, which never had another effect', async (settings) => {
    expect(await warnings(settings)).toEqual([])
  })
})

describe('the data folder', () => {
  it('loses the plugins that an earlier version compiled for an Unreal Engine from Epic Games as the plugin starts', async () => {
    const made = await studio({}, { engines: 'godot' })
    await made.unload()
    const dataRoot = join(made.folder, 'unreal')
    const old = join(dataRoot, 'plugin', '61469031-0fedcf60765eab9e')
    await writeFiles(old, { 'WasdEngine.uplugin': '{}' })
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(old, before, before)
    await made.ctx.plugin(Unreal, Config({ dataRoot }))
    await vi.waitFor(async () => { await expect(access(dirname(old))).rejects.toThrow('ENOENT') }, SOON)
    await access(made.engine.root)
  })
})

describe('the tools', () => {
  it('exist while the user builds games with Unreal, and go away with the plugin', async () => {
    const made = await studio({}, { engines: 'both' })
    expect(await offered(made)).toEqual([TOOLS, true])
    await made.unload()
    expect(await offered(made)).toEqual([[], false])
  })

  it.each(['godot', null] as const)('do not exist for the choice %s', async (engines) => {
    const made = await studio({}, { engines })
    expect(await offered(made)).toEqual([[], false])
    await made.unload()
  })

  it('come and go with the choice', async () => {
    const made = await studio({}, { engines: 'godot' })
    const chosen = vi.spyOn(made.ctx.gameEngines, 'offers')
    const choose = (...ids: GameEngineId[]): void => {
      chosen.mockImplementation(id => ids.includes(id))
      made.ctx.emit('game-engines/changed')
    }
    choose('unreal')
    expect(await offered(made)).toEqual([TOOLS, true])
    choose('godot', 'unreal')
    expect(await offered(made)).toEqual([TOOLS, true])
    choose('godot')
    expect(await offered(made)).toEqual([[], false])
  })

  it('are not offered by a choice that comes while the plugin stops', async () => {
    const made = await studio({}, { engines: 'godot' })
    const chosen = vi.spyOn(made.ctx.gameEngines, 'offers')
    const unloaded = made.unload()
    chosen.mockImplementation(id => id === 'unreal')
    made.ctx.emit('game-engines/changed')
    await unloaded
    expect(await offered(made)).toEqual([[], false])
  })
})

describe('the choice of engines', () => {
  it.each(['unreal', 'godot'] as const)('shows the installed build to a user who chose %s', async (engines) => {
    const made = await studio({}, { engines })
    const views = engineViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual(READY) }, SOON)
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual(READY)
  })

  it('asks for Epic\'s license, and shows the build once the user accepted it there', async () => {
    const made = await studio({}, { accepted: false })
    const views = engineViews(made)
    const asks = { id: 'unreal', state: 'missing', version: '5.9', needs: 'agreement', terms: EPIC_TERMS }
    await vi.waitFor(() => { expect(views().at(-1)).toEqual(asks) }, SOON)
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual(asks)
    expect(await made.ctx.gameEngines.acceptTerms('unreal', EPIC_TERMS.version, EXPORT_NOTICE, going)).toEqual(READY)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual(READY) }, SOON)
  })

  it('shows the build once the user accepted the license in another copy of WASD Engine, while the window stays open', async () => {
    const made = await studio({}, { accepted: false, config: { checkIntervalMs: 1000 } })
    const views = engineViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toMatchObject({ state: 'missing', needs: 'agreement' }) }, SOON)
    await acceptLicense(join(made.folder, 'unreal'))
    await vi.waitFor(() => { expect(views().at(-1)).toEqual(READY) }, SOON)
  })

  it('says why it cannot use a damaged build, and goes on once that is repaired', async () => {
    const made = await studio({}, { engines: 'godot' })
    const { root } = made.engine
    const whole = await readFile(join(root, 'runtime.json'))
    await writeFiles(root, { 'runtime.json': '{}' })
    const damaged = {
      id: 'unreal', state: 'failed', version: '5.9',
      message: `WASD Engine could not look for Unreal Engine: ${join(root, 'runtime.json')} does not describe a build of Unreal Engine for this computer. Delete `
        + `${root}, and WASD Engine installs the build again.`,
    }
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual(damaged)
    const views = engineViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual(damaged) }, SOON)
    await writeFiles(root, { 'runtime.json': whole })
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual(READY)
  })

  it.each([['Intel', 'x64', '25.1.0'], ['macOS 13', 'arm64', '22.6.0']])('says that a Mac with %s does not run it', async (_mac, arch, release) => {
    const made = await studio({}, { computer: { platform: 'darwin', arch, release } })
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual({ id: 'unreal', state: 'unsupported', version: '5.9' })
    const message = statusMessage({ state: 'unsupported' })
    expect(text(await made.call('unreal_project', { name: 'Race', template: 'blank' }))).toBe(`Error: ${message}`)
    const views = tabViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual({ kind: 'unreal', state: 'unsupported', message }) }, SOON)
  })
})

describe('the Game tab', () => {
  it('shows Unreal for a Session whose folder holds its project, and runs it with sound and the default size', async () => {
    const made = await studio({}, { engines: 'both' })
    await writeFiles(made.work, { 'Race.uproject': '{}', 'Config/DefaultEngine.ini': '[/Script/EngineSettings.GameMapsSettings]\nGameDefaultMap=/Game/Start.Start\n' })
    made.ctx.provide('sessionController', { resolveAgent: () => Promise.resolve({ agent: made.agent }) } as never)
    const views = tabViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual({ kind: 'unreal', state: 'ready', version: '5.9.0', windowless: true, commandModifier: 'meta' }) }, SOON)
    const run = await made.ctx.godot.run(made.agent.id, {}, going)
    expect(run).toMatchObject({ muted: false, projectName: 'Race', runtime: 'unreal' })
    const started = async (): Promise<readonly string[] | undefined> => (await made.records()).find(({ program }) => program === 'UnrealEditor-Cmd')?.args
    await vi.waitFor(async () => { expect(await started()).toBeDefined() }, SOON)
    const args = await started()
    expect(args).toEqual(expect.arrayContaining(['-ResX=1280', '-ResY=720']))
    expect(args!.some(arg => arg.includes('nosound'))).toBe(false)
    expect(text(await made.call('unreal_stop'))).toBe('Stopped the game.')
  })

  it('asks for Epic\'s license, which only the choice of engines accepts, and then shows the engine', async () => {
    const made = await studio({}, { accepted: false })
    await writeFiles(made.work, { 'Race.uproject': '{}' })
    const views = tabViews(made)
    const asks = { kind: 'unreal', state: 'missing', message: statusMessage({ state: 'missing', needs: 'agreement' }) }
    await vi.waitFor(() => { expect(views().at(-1)).toEqual(asks) }, SOON)
    expect(await made.ctx.godot.installRuntime('unreal', going)).toEqual(asks)
    await made.ctx.gameEngines.acceptTerms('unreal', EPIC_TERMS.version, EXPORT_NOTICE, going)
    await vi.waitFor(() => { expect(views().at(-1)).toMatchObject({ kind: 'unreal', state: 'ready', version: '5.9.0' }) }, SOON)
  })

  it('shows the build once the user accepted the license in another copy of WASD Engine, while the tab stays open', async () => {
    const made = await studio({}, { accepted: false, config: { checkIntervalMs: 1000 } })
    await writeFiles(made.work, { 'Race.uproject': '{}' })
    const views = tabViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toMatchObject({ kind: 'unreal', state: 'missing' }) }, SOON)
    await acceptLicense(join(made.folder, 'unreal'))
    await vi.waitFor(() => { expect(views().at(-1)).toMatchObject({ kind: 'unreal', state: 'ready' }) }, SOON)
  })
})

describe('a Windows PC', () => {
  it('makes, plays, edits, and packages a game as a Mac does', async () => {
    const made = await studio({}, { system: 'windows' })
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual(READY)
    const tab = tabViews(made)
    await vi.waitFor(() => { expect(tab().at(-1)).toEqual({ kind: 'unreal', state: 'ready', version: '5.9.0', windowless: true, commandModifier: 'ctrl' }) }, SOON)
    expect(text(await made.call('unreal_project', { name: 'Race', template: 'third_person' }))).toContain('Race')
    expect(text(await made.call('unreal_run'))).toContain('Race runs in Unreal Engine 5.9.0')
    expect(text(await made.call('unreal_python', { code: '1', save: false }))).toBe('The code ran.')
    expect(text(await made.call('unreal_package'))).toBe(`Packaged the game: ${join(`${made.work} builds`, 'Race', 'Race.exe')}`)
    expect(await made.programs()).toEqual(['UnrealEditor-Cmd.exe', 'UnrealEditor-Cmd.exe', 'AutomationTool.dll'])
  }, 20_000)
})

describe('a project with C++ code', () => {
  const code = 'Race has C++ code of its own, in the "Modules" list of Race.uproject, which WASD Engine\'s build of Unreal Engine cannot compile'

  it('is refused by every tool and export before anyone has to accept Epic\'s license', async () => {
    const made = await studio({}, { accepted: false })
    const calls: readonly [string, Record<string, unknown>?][] = [
      ['unreal_run'], ['unreal_tools'], ['unreal_python', { code: '1' }], ['unreal_python', { code: '1', convert: true }], ['unreal_package'],
    ]
    const asks = `Error: ${statusMessage({ state: 'missing', needs: 'agreement' })}`
    await writeFiles(made.work, { 'Race.uproject': '{}' })
    for (const call of calls) expect(text(await made.call(...call)), call[0]).toBe(asks)
    await writeFiles(made.work, { 'Race.uproject': '{"Modules":[{"Name":"Race","Type":"Runtime"}]}' })
    for (const call of calls) expect(text(await made.call(...call)), call[0]).toContain(code)
    const request = { projectDir: made.work, platform: 'macos', outputDir: join(made.work, '.wasdengine', 'desktop', 'macos') } as const
    await expect(made.ctx.godot.exportDesktop(request, going)).rejects.toThrow(code)
  })

  it('hears in the Game tab that WASD Engine cannot run it, before that asks to install the engine', async () => {
    const made = await studio({}, { accepted: false })
    await writeFiles(made.work, { 'Race.uproject': '{"Plugins":[{"Name":"Doors","Enabled":true}]}', 'Plugins/Doors/Doors.uplugin': '{}' })
    const missing = { kind: 'unreal', state: 'missing', message: statusMessage({ state: 'missing', needs: 'agreement' }) }
    const asked = tabViews(made)
    await vi.waitFor(() => { expect(asked()[0]).toEqual(missing) }, SOON)
    await writeFiles(made.work, { 'Plugins/Doors/Doors.uplugin': '{"Modules":[{"Name":"Doors","Type":"Runtime"}]}' })
    const refused = tabViews(made)
    await vi.waitFor(() => { expect(refused()[0]).toEqual({ ...missing, cppCode: true }) }, SOON)
  })

  it('hears on a computer without a build that there is none', async () => {
    const made = await studio({}, { computer: { platform: 'darwin', arch: 'x64', release: '25.1.0' } })
    await writeFiles(made.work, { 'Race.uproject': '{"Modules":[{"Name":"Race","Type":"Runtime"}]}' })
    expect(text(await made.call('unreal_run'))).toBe(`Error: ${statusMessage({ state: 'unsupported' })}`)
    const views = tabViews(made)
    await vi.waitFor(() => { expect(views()[0]).toEqual({ kind: 'unreal', state: 'unsupported', message: statusMessage({ state: 'unsupported' }) }) }, SOON)
  })
})

describe('the exports of a project', () => {
  it('go through the Godot plugin, which finds the project of whichever engine made it', async () => {
    const made = await studio({}, { system: 'windows', engines: 'both' })
    await writeFiles(made.work, { 'Racing/Race.uproject': '{}' })
    const project = await made.ctx.godot.gameProject(made.work, undefined, going)
    expect(project).toEqual({ engine: 'unreal', dir: join(made.work, 'Racing'), name: 'Race' })
    expect(await made.ctx.godot.gameProject(made.work, 'Racing/Race.uproject', going)).toEqual(project)
    const exports = join(project.dir, '.wasdengine')
    for (const platform of ['windows', 'web'] as const) expect(await made.ctx.godot.exportUnavailable(project.dir, platform, going)).toBeUndefined()
    expect(await made.ctx.godot.exportUnavailable(project.dir, 'macos', going)).toBe('Unreal Engine packages games for macOS only on a Mac.')
    const outputDir = join(exports, 'desktop', 'windows')
    expect(await made.ctx.godot.exportDesktop({ projectDir: project.dir, platform: 'windows', outputDir }, going)).toMatchObject({ entry: 'Race.zip', warnings: [] })
    expect(await readdir(outputDir)).toEqual(['Race.zip'])
    const web = await made.ctx.godot.exportWeb({ projectDir: project.dir, outputDir: join(exports, 'web') }, going)
    expect(web).toMatchObject({ entry: 'index.html', fileName: 'Race' })
    expect(await readdir(join(exports, 'web'))).toContain('index.html')
    // The games came together in the plugin's own data folder.
    expect(await readdir(join(made.folder, 'unreal', 'exports'))).toEqual([])
  })
})

describe('a build', () => {
  it('waits until the editor that a change outdates has ended', async () => {
    const made = await studio()
    await made.call('unreal_project', { name: 'Race', template: 'third_person' })
    const events = async (): Promise<readonly string[]> => (await made.records()).flatMap(({ program, editor, request }) => {
      if (program !== undefined) return [program]
      return editor !== undefined && request?.type === 'quit' ? ['quit'] : []
    })
    for (const [build, starts] of [['unreal_run', 'UnrealEditor-Cmd'], ['unreal_package', 'AutomationTool.dll']] as const) {
      await made.call('unreal_python', { code: '1', save: false })
      const before = (await events()).length
      // The file's time is after the editor's last call, whatever the file system's resolution.
      await new Promise(resolve => setTimeout(resolve, 20))
      await writeFiles(made.work, { 'Config/Race.ini': `; ${build}` })
      await made.call(build)
      expect((await events()).slice(before, before + 2)).toEqual(['quit', starts])
    }
  })

  it('that packages a game ends with the plugin, which has stopped only once nothing of that game is left', async () => {
    const made = await studio()
    await made.call('unreal_project', { name: 'Race', template: 'blank' })
    await made.configure({ package: { delayMs: 60_000 } })
    const packaging = made.call('unreal_package')
    await until(async () => (await made.records()).some(({ args }) => args?.[0] === 'BuildCookRun'), SOON.timeout)
    expect(await readdir(`${made.work} builds`)).toHaveLength(1)
    await made.unload()
    expect(await readdir(`${made.work} builds`)).toEqual([])
    expect(text(await packaging)).toContain('The Unreal plugin stopped.')
  })
})

describe('the plugin in the build', () => {
  it('starts neither a game nor an editor from a folder whose path Unreal misreads', async () => {
    const made = await studio({}, { config: { dataRoot: join(await scratch(), 'A–B') } })
    expect((await made.call('unreal_project', { name: 'Race', template: 'third_person' })).isError).toBe(false)
    for (const tool of ['unreal_run', 'unreal_tools']) {
      const result = await made.call(tool)
      expect(result.isError).toBe(true)
      expect(text(result)).toContain(`cannot load WASD Engine's plugin from ${dirname(made.plugin)}: it misreads an en dash (–) in that path. `)
    }
    expect(await made.programs()).toEqual([])
  })
})
