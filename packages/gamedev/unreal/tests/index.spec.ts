/** What the plugin offers to agents, to the Game tab, and to the choice of engines, as the user's choice changes. */
import { chmod, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { materializePayload } from '@deepseek-ai/dsh-app-mcp'
import type { GameEngineId, GameEnginesView } from '@deepseek-ai/dsh-game-engines'
import type { GodotFollowItem, GodotRuntimeView } from '@deepseek-ai/dsh-godot'
import { describe, expect, it, vi } from 'vitest'
import { apply, Config } from '../src/index.ts'
import { EXPORT_NOTICE } from '../src/installation.ts'
import { EPIC_TERMS, pluginSourceDigits } from '../src/own-build.ts'
import { unrealPrompt } from '../src/prompt.ts'
import { text } from './composition.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'
import { studio, type Studio } from './studio.ts'

const TOOLS = ['unreal_project', 'unreal_run', 'unreal_play', 'unreal_logs', 'unreal_stop', 'unreal_tools', 'unreal_edit', 'unreal_python', 'unreal_package']
/** How long a state may take to show: longer than vitest's second, since preparing the engine starts processes. */
const SOON = { timeout: 10_000 }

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

describe('the configuration', () => {
  it('pins the managed release built from the plugin in this app', async () => {
    const config = Config({ dataRoot: '/data' })
    const source = await pluginSourceDigits(join(import.meta.dirname, '../plugin'))
    expect(config.engineRoot).toBe('')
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
      expect(() => { apply({} as never, Config({ dataRoot: '/data', ownBuildManifestUrl: url })) }).toThrow(
        `Unreal plugin: ownBuildManifestUrl must be empty, an https URL, or an http URL of this computer, got ${JSON.stringify(url)}.`)
    }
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
  it('installs what WASD Engine itself installs, and shows how far it is', async () => {
    const made = await studio()
    const views = engineViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual({ id: 'unreal', state: 'ready', version: '5.9.0', metaHumanCoreData: 'missing' }) }, SOON)
    expect(views()).toContainEqual({ id: 'unreal', state: 'installing', version: '5.9', progress: { phase: 'preparing' } })
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual({ id: 'unreal', state: 'ready', version: '5.9.0', metaHumanCoreData: 'missing' })
  })

  it('shows an engine that is not prepared while the user does not build with it', async () => {
    const made = await studio({}, { engines: 'godot' })
    const views = engineViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual({ id: 'unreal', state: 'missing', version: '5.9' }) }, SOON)
  })

  it('waits for the engine that the user installs, and shows why preparing it failed', async () => {
    const made = await studio({ plugin: { exitCode: 1, stdout: 'x: error: broken\n' } }, { config: { checkIntervalMs: 1000 }, engineFolder: 'later' })
    const views = engineViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual({ id: 'unreal', state: 'missing', version: '5.9', needs: 'engine' }) }, SOON)
    await rename(made.engine.root, join(made.folder, 'later'))
    await vi.waitFor(() => {
      expect(views().at(-1)).toEqual({
        id: 'unreal', state: 'failed', version: '5.9', message: 'WASD Engine\'s plugin for Unreal Engine 5.9.0 did not compile:\nx: error: broken',
      })
    }, SOON)
  }, 20_000)

  it('shows why it cannot look for the engine, and goes on at the next try', async () => {
    const made = await studio({}, { engines: 'godot', engineFolder: 'later' })
    // A folder in the place of the file that names the engine's build cannot be read.
    await mkdir(join(made.folder, 'later', 'Engine', 'Binaries', 'Mac', 'UnrealEditor.version'), { recursive: true })
    const views = engineViews(made)
    await vi.waitFor(() => {
      expect(views().at(-1)).toEqual({
        id: 'unreal', state: 'failed', version: '5.9', message: expect.stringMatching(/^WASD Engine could not look for Unreal Engine: EISDIR/u) as string,
      })
    }, SOON)
    await rm(join(made.folder, 'later'), { recursive: true })
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual({ id: 'unreal', state: 'missing', version: '5.9', needs: 'engine' })
  })

  it('copies its plugin\'s source again after it could not', async () => {
    const made = await studio({}, { engines: 'godot' })
    const copies = join(made.folder, 'unreal', 'payload')
    // A file in the place of the folder for the copies.
    await writeFiles(join(made.folder, 'unreal'), { payload: '' })
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toMatchObject({ id: 'unreal', state: 'failed' })
    await rm(copies)
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual({ id: 'unreal', state: 'ready', version: '5.9.0', metaHumanCoreData: 'missing' })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports the same failure at each look while it cannot write the copy of its plugin\'s source', async () => {
    const made = await studio({}, { engines: 'godot' })
    // The folder of the copy is named by the source's content.
    const digits = basename(dirname(await materializePayload(new URL('../plugin', import.meta.url), await scratch())))
    const folder = join(made.folder, 'unreal', 'payload', digits)
    await mkdir(folder, { recursive: true })
    await chmod(folder, 0o555)
    const views = engineViews(made)
    const failed = {
      id: 'unreal', state: 'failed', version: '5.9',
      message: `WASD Engine could not look for Unreal Engine: EACCES: permission denied, mkdir '${join(folder, 'plugin')}'`,
    }
    await vi.waitFor(() => { expect(views()).toContainEqual(failed) }, SOON)
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual(failed)
    expect(views()).toEqual(views().map(() => failed))
    await chmod(folder, 0o755)
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual({ id: 'unreal', state: 'ready', version: '5.9.0', metaHumanCoreData: 'missing' })
  })

  it.each([['Intel', 'x64', '25.1.0'], ['macOS 13', 'arm64', '22.6.0']])('says that a Mac with %s does not run it', async (_mac, arch, release) => {
    const made = await studio({}, { computer: { platform: 'darwin', arch, release } })
    expect(await made.ctx.gameEngines.installEngine('unreal', going)).toEqual({ id: 'unreal', state: 'unsupported', version: '5.9' })
    const message = 'WASD Engine runs Unreal Engine on Macs with Apple silicon and macOS 14 or later, and on Windows PCs with an Intel or AMD processor.'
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

  it('shows what is missing, and installs it on request', async () => {
    const made = await studio({ xcode: '' })
    await writeFiles(made.work, { 'Race.uproject': '{}' })
    const views = tabViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toMatchObject({ kind: 'unreal', state: 'missing', message: expect.stringContaining('needs Xcode') as string }) }, SOON)
    await made.configure({ plugin: { exitCode: 1, stdout: 'x: error: broken\n' } })
    const view = await made.ctx.godot.installRuntime('unreal', going)
    expect(view).toMatchObject({ kind: 'unreal', state: 'failed', message: expect.stringContaining('did not compile') as string })
    expect(views().map(({ state }) => state)).toContain('installing')
  })
})

describe('a Windows PC', () => {
  it('waits for Visual Studio, then makes, plays, edits, and packages a game as a Mac does', async () => {
    const made = await studio({ visualStudio: [] }, { system: 'windows', config: { checkIntervalMs: 1000 } })
    const views = engineViews(made)
    await vi.waitFor(() => { expect(views().at(-1)).toEqual({ id: 'unreal', state: 'missing', version: '5.9', needs: 'visualStudio' }) }, SOON)
    await made.configure({})
    await vi.waitFor(() => { expect(views().at(-1)).toEqual({ id: 'unreal', state: 'ready', version: '5.9.0', metaHumanCoreData: 'missing' }) }, SOON)
    expect(text(await made.call('unreal_project', { name: 'Race', template: 'third_person', cpp: true }))).toContain('Race')
    const tab = tabViews(made)
    await vi.waitFor(() => { expect(tab().at(-1)).toEqual({ kind: 'unreal', state: 'ready', version: '5.9.0', windowless: true, commandModifier: 'ctrl' }) }, SOON)
    const before = (await made.programs()).length
    expect(text(await made.call('unreal_run'))).toContain('Race runs in Unreal Engine 5.9.0')
    expect(text(await made.call('unreal_python', { code: '1', save: false }))).toBe('The code ran.')
    expect(text(await made.call('unreal_package'))).toBe(`Packaged the game: ${join(`${made.work} builds`, 'Race', 'Game.exe')}`)
    expect((await made.programs()).slice(before)).toEqual([
      'UnrealBuildTool.dll', 'UnrealEditor-Cmd.exe', 'UnrealBuildTool.dll', 'UnrealEditor-Cmd.exe', 'AutomationTool.dll',
    ])
  }, 20_000)
})

describe('the exports of a project', () => {
  it('go through the Godot plugin, which finds the project of whichever engine made it', async () => {
    const made = await studio({}, { system: 'windows', engines: 'both' })
    await writeFiles(made.work, { 'Racing/Race.uproject': '{}' })
    const project = await made.ctx.godot.gameProject(made.work, undefined, going)
    expect(project).toEqual({ engine: 'unreal', dir: join(made.work, 'Racing'), name: 'Race' })
    expect(await made.ctx.godot.gameProject(made.work, 'Racing/Race.uproject', going)).toEqual(project)
    // The engine tells before WASD Engine's plugin is compiled for it.
    expect(await made.ctx.godot.exportUnavailable(project.dir, 'web', going)).toContain('lacks its part for browsers')
    const outputDir = join(project.dir, '.wasdengine', 'desktop', 'windows')
    expect(await made.ctx.godot.exportDesktop({ projectDir: project.dir, platform: 'windows', outputDir }, going)).toMatchObject({ entry: 'Race.zip', warnings: [] })
    expect(await readdir(outputDir)).toEqual(['Race.zip'])
    expect(await made.ctx.godot.exportUnavailable(project.dir, 'windows', going)).toBeUndefined()
    expect(await made.ctx.godot.exportUnavailable(project.dir, 'macos', going)).toBe('Unreal Engine packages games for macOS only on a Mac.')
    // The game came together in the plugin's own data folder.
    expect(await readdir(join(made.folder, 'unreal', 'exports'))).toEqual([])
    await expect(made.ctx.godot.exportWeb({ projectDir: project.dir, outputDir: join(project.dir, '.wasdengine', 'web') }, going)).rejects.toThrow('lacks its part for browsers')
  })
})

describe('Epic\'s license', () => {
  it.each(['mac', 'windows'] as const)('cannot accept the managed license with an explicit %s engine path', async (system) => {
    const made = await studio({}, { system })
    await expect(made.ctx.gameEngines.acceptTerms('unreal', EPIC_TERMS.version, EXPORT_NOTICE, going)).rejects.toThrow(
      'WASD Engine has no build of Unreal Engine of its own for this computer.')
  })
})

describe('a build', () => {
  it('waits until the editor that the changed code outdates has ended', async () => {
    const made = await studio()
    await made.call('unreal_project', { name: 'Race', template: 'third_person', cpp: true })
    const events = async (): Promise<readonly string[]> => (await made.records()).flatMap(({ program, editor, request }) => {
      // Each start first asks which Xcode is selected.
      if (program !== undefined) return program === 'xcode-select' ? [] : [program]
      return editor !== undefined && request?.type === 'quit' ? ['quit'] : []
    })
    for (const build of ['unreal_run', 'unreal_package']) {
      await made.call('unreal_python', { code: '1', save: false })
      const before = (await events()).length
      // The file's time is after the editor's last call, whatever the file system's resolution.
      await new Promise(resolve => setTimeout(resolve, 20))
      await writeFiles(made.work, { 'Source/Race/Racer.cpp': '// changed' })
      await made.call(build)
      expect((await events()).slice(before, before + 2)).toEqual(['quit', build === 'unreal_run' ? 'UnrealBuildTool.dll' : 'AutomationTool.dll'])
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

describe('the compiled plugin', () => {
  it('starts neither a game nor an editor from a folder whose path Unreal misreads', async () => {
    const made = await studio({}, { config: { dataRoot: join(await scratch(), 'A–B') } })
    expect((await made.call('unreal_project', { name: 'Race', template: 'third_person' })).isError).toBe(false)
    for (const tool of ['unreal_run', 'unreal_tools']) {
      const result = await made.call(tool)
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('A–B/plugin/')
      expect(text(result)).toContain(': it misreads an en dash (–) in that path. ')
    }
    expect(await made.programs()).not.toContain('UnrealEditor-Cmd')
  })

  it('is the folder of the app\'s own source', async () => {
    const made = await studio()
    await made.call('unreal_project', { name: 'Race', template: 'blank' })
    const { args } = (await made.records()).find(({ program }) => program === 'AutomationTool.dll')!
    expect(args![0]).toBe('BuildPlugin')
    expect(args![1]).toMatch(new RegExp(`^-Plugin=${join(made.folder, 'unreal', 'plugin')}/\\.build-\\w+/source/WasdEngine\\.uplugin$`, 'u'))
  })
})
