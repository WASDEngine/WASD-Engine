/**
 * REAL-composition proof: a test-only `cordis.yml` boots the model, Session, tool, prompt, Agent, agent loop,
 * filesystem, working directory, attachment, subprocess, and Typert rows and the shipped `game-engines`, `godot`, and
 * `unreal` rows through the vendored Loader, with stand-ins for Unreal Engine and Apple's developer tools. For a user
 * who chose Unreal, a scripted model that sees images has the Unreal section and tools in its request, makes a project
 * and plays its game, and receives the report and the picture, also with an engine from Epic Games while the user has not
 * accepted the license of WASD Engine's own build. Without a choice, as in a new profile, the model has neither. A synthetic
 * release exercises the licensed background installation with and without an Epic installation, and again after its download
 * failed.
 */
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import * as AgentRegistry from '@deepseek-ai/dsh-agent'
import * as AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import * as LocalAttachments from '@deepseek-ai/dsh-attachment-local'
import * as LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as GameEngines from '@deepseek-ai/dsh-game-engines'
import * as Godot from '@deepseek-ai/dsh-godot'
import * as Llm from '@deepseek-ai/dsh-llm'
import { createUserMessage, type GenerateOptions, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import * as SessionProjection from '@deepseek-ai/dsh-session-projection'
import * as SessionStore from '@deepseek-ai/dsh-session-store'
import * as SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as Tools from '@deepseek-ai/dsh-tools'
import * as TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import * as WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as Engine from '../src/engine.ts'
import * as Unreal from '../src/index.ts'
import { EXPORT_NOTICE } from '../src/installation.ts'
import * as Build from '../src/own-build.ts'
import { onRelease } from './composition.ts'
import { CREATOR_FILES, OPTIONAL, WINDOWS_CREATOR_FILES } from './creator-files.ts'
import { COMPUTERS, fakeToolsRuntime, installFakeUnreal, onComputer, windowsFolders, type FakeUnreal } from './fake-unreal.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'
import { MANIFEST, network, published, sha256, unpack, VERSION } from './test-release.ts'

/** The fork's overlay that inserts the shipped rows of the game tools. */
const GAME_TOOLS_OVERLAY = fileURLToPath(new URL('../../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml', import.meta.url))

/** A shipped row of the game tools, with more configuration for this computer. */
function shippedRow(id: string, config: object): EntryOptions {
  const row = loadOverlayPatches('unreal', GAME_TOOLS_OVERLAY).flatMap(patch => patch.insert ?? []).find(entry => entry.id === id)
  if (row === undefined) throw new Error(`the game tools overlay has no row ${id}`)
  return { ...row, config: { ...row.config as object, ...config } }
}

/** A scripted model that takes images, so a tool result's picture reaches it. */
class SeeingAdapter extends MockAdapter {
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { ...await super.resolveModel(provider, model), inputModalities: ['text', 'image'] }
  }
}

/** One booted composition. */
interface Booted extends FakeUnreal {
  readonly ctx: Context
  /** The Agents' working directory. */
  readonly work: string
}

/** A release of WASD Engine's own build that the next composition can download, and what Epic's launcher installed. */
interface TestRelease {
  /** The files that its server has, by URL. */
  readonly files: ReadonlyMap<string, string>
  /** Serves them, and names what was asked of it. */
  readonly download: ReturnType<typeof network>
  /** The name of the plugin's source. */
  readonly source: string
  /** The managed download's configuration. */
  readonly config: Pick<Unreal.Config, 'ownBuildManifestUrl' | 'ownBuildManifestSha256'>
}

/**
 * Publish a synthetic release for the rest of the test.
 * @param epic - the engine that Epic's launcher installed, if any.
 * @returns the release.
 */
async function publishTestRelease(epic: Engine.UnrealEngine | undefined): Promise<TestRelease> {
  const source = await Build.pluginSourceDigits(fileURLToPath(new URL('../plugin/', import.meta.url)))
  const files = published({ source, windows: true })
  const download = network(files)
  const launcher = vi.spyOn(Engine, 'findEngine').mockResolvedValue(epic === undefined ? undefined : { engine: epic })
  const Installer = Build.OwnBuildInstaller
  const managed = vi.spyOn(Build, 'OwnBuildInstaller').mockImplementation(function (options: Build.OwnBuildOptions) {
    return new Installer({ ...options, local: undefined, download, unpack, freeBytes: () => Promise.resolve(1e12) })
  })
  onTestFinished(() => {
    managed.mockRestore()
    launcher.mockRestore()
  })
  return { files, download, source, config: { ownBuildManifestUrl: MANIFEST, ownBuildManifestSha256: sha256(files.get(MANIFEST)!) } }
}

async function installationFiles(root: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files.set(path, await readFile(path))
  }
  return files
}

/**
 * Boot the test composition through the Loader.
 * @param choice - the profile's saved choice of engines, if any.
 * @param release - a computer with the managed download configured and no explicit engine path.
 * @param patch - a profile's patch file for the shipped `unreal` row, given the engine's folder; the row alone without one.
 * @returns the context, the stand-ins, and the working directory.
 */
async function boot(choice: object, release?: {
  readonly computer: FakeUnreal
  readonly config: Pick<Unreal.Config, 'ownBuildManifestUrl' | 'ownBuildManifestSha256'>
}, patch?: (engineRoot: string) => string): Promise<Booted> {
  const system = release?.computer.engine.platform.name === 'Win64' ? COMPUTERS.windows : COMPUTERS.mac
  const unreal = release?.computer ?? await installFakeUnreal(await scratch())
  const { folder } = unreal
  onComputer({ ...system, env: windowsFolders(folder) })
  onRelease(system.release)
  await sharp({ create: { width: 64, height: 36, channels: 3, background: '#ff0000' } }).jpeg().toFile(join(folder, 'picture.jpg'))
  const work = join(folder, 'game')
  await mkdir(work)
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-llm', Llm],
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionData],
    ['@deepseek-ai/dsh-session-projection', SessionProjection],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', Tools],
    ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-agent-loop', AgentLoop],
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-working-directory', WorkingDirectory],
    ['@deepseek-ai/dsh-attachment-local', LocalAttachments],
    ['@deepseek-ai/dsh-subprocess-local', { default: fakeToolsRuntime(folder) }],
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@deepseek-ai/dsh-game-engines', GameEngines],
    ['@deepseek-ai/dsh-godot', Godot],
    ['@deepseek-ai/dsh-unreal', Unreal],
  ])
  // JSON is YAML, so each configuration and the shipped rows keep their exact values.
  const rows: object[] = [
    { name: '@deepseek-ai/dsh-llm' },
    { name: '@deepseek-ai/dsh-session-store' },
    { name: '@deepseek-ai/dsh-session-data-persisted' },
    { name: '@deepseek-ai/dsh-session-projection' },
    { name: '@deepseek-ai/dsh-system-prompt' },
    { name: '@deepseek-ai/dsh-tools' },
    { name: '@deepseek-ai/dsh-tool-registry-native' },
    { name: '@deepseek-ai/dsh-agent' },
    { name: '@deepseek-ai/dsh-agent-loop' },
    { name: '@deepseek-ai/dsh-fs-local', config: { cwd: work } },
    { name: '@deepseek-ai/dsh-working-directory', config: { defaultDirectory: work } },
    { name: '@deepseek-ai/dsh-attachment-local', config: { dshHome: join(folder, 'home') } },
    { name: '@deepseek-ai/dsh-subprocess-local' },
    { name: '@deepseek-ai/dsh-typert-registry' },
    shippedRow('game-engines', choice),
    // A start of a game needs this much free memory, which the computer that runs the specs may lack.
    shippedRow('godot', { minAvailableMemoryBytes: 0 }),
    ...patch === undefined ? [shippedRow('unreal', release?.config ?? { engineRoot: unreal.engine.root })] : [],
  ]
  const config = join(folder, 'cordis.yml')
  await writeFile(config, rows.map(row => `- ${JSON.stringify(row)}\n`).join(''))
  const profile = join(folder, 'cordis.patch.yml')
  if (patch !== undefined) await writeFile(profile, patch(unreal.engine.root))
  const patches = patch === undefined ? [] : [{ insert: [shippedRow('unreal', {})] }, ...loadOverlayPatches('unreal', profile)]
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.baseUrl = `${pathToFileURL(folder).href}/`
  ctx.provide('dshHomePath', (...parts: string[]) => join(folder, 'home', ...parts))
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  // Entry trees call only the module loader's `import`; this one answers from the test's own imports.
  Reflect.set(ctx.loader, 'internal', {
    version: 'v2',
    import: (specifier: string): Promise<unknown> => modules.has(specifier)
      ? Promise.resolve(modules.get(specifier))
      : Promise.reject(new Error(`unexpected Loader import: ${specifier}`)),
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href, patches } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].filter(({ fiber }) => fiber?.state !== FiberState.ACTIVE).map(({ options }) => options.name)).toEqual([])
  return { ...unreal, ctx, work }
}

/** The text and the kinds of content in a request's last message of one role. */
function lastMessage(request: GenerateOptions | undefined, role: 'system' | 'tool'): { readonly text: string; readonly types: readonly string[] } {
  const content = request?.messages.findLast(message => message.role === role)?.content ?? []
  const blocks = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content
  return { text: blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'), types: blocks.map(({ type }) => type) }
}

/** Run one turn of a Session with a scripted model. */
async function turn({ ctx, work }: Booted, script: ConstructorParameters<typeof MockAdapter>[0]): Promise<GenerateOptions[]> {
  const model = new SeeingAdapter(script)
  ctx.llm.registerAdapter(['mock'], model)
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('loader-unreal'), meta: { cwd: work }, agentOptions: { provider: 'mock', model: 'mock' },
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Make a racing game.' }], source: { kind: 'user' } }))
  await Promise.resolve()
  await agent.whenIdle()
  return model.requests
}

/** The engines whose tools a request offers. */
const engines = (request: GenerateOptions | undefined): readonly string[] =>
  ['godot', 'unreal'].filter(engine => request?.tools?.some(({ name }) => name === `${engine}_run`))

describe('Unreal in a Loader-booted composition', () => {
  it.each([
    'an explicit engine folder', 'the engine from Epic Games while the own build waits for the user\'s consent',
  ])('makes and plays a game for a user who chose it, with %s', async (which) => {
    const computer = which === 'an explicit engine folder' ? undefined : await installFakeUnreal(await scratch())
    const release = computer === undefined ? undefined : await publishTestRelease(computer.engine)
    const booted = await boot({ engines: 'unreal' }, computer === undefined || release === undefined ? undefined : { computer, config: release.config })
    const requests = await turn(booted, [
      toolCallResponse('unreal-1', 'unreal_project', { name: 'Race', template: 'third_person' }),
      toolCallResponse('unreal-2', 'unreal_play', { steps: [{ label: 'drive', events: [{ key: 'W', hold: 1 }], shot: true }] }),
      textResponse('The game runs.'),
    ])
    expect(requests).toHaveLength(3)
    expect(engines(requests[0])).toEqual(['unreal'])
    expect(lastMessage(requests[0], 'system').text).toContain('# Unreal Engine\nThe unreal_* tools make, edit, run, and test Unreal Engine 5.9 games')
    expect(lastMessage(requests[1], 'tool').text).toBe(
      `Created ${booted.work}/Race.uproject. Its game opens /Game/ThirdPerson/Lvl_ThirdPerson. Run it with unreal_run.`)
    const played = lastMessage(requests[2], 'tool')
    expect(played.text).toContain('Started the game.\n1. drive: done, shot 1')
    expect(played.types).toEqual(['text', 'image'])
    // The plugin is compiled into the row's own data folder, and the game ends with the composition.
    const { args = [] } = (await booted.records()).findLast(({ program }) => program === 'UnrealEditor-Cmd')!
    expect(args.find(arg => arg.startsWith('-PLUGIN='))).toContain(join(booted.folder, 'home', 'unreal', 'plugin'))
    if (release !== undefined) expect(release.download.asked).toEqual([MANIFEST])
  })

  it.each(['README.md', 'README.zh.md'])('uses the external engine that the profile patch in %s selects, and loads', async (readme) => {
    const text = await readFile(new URL(`../${readme}`, import.meta.url), 'utf8')
    const entry = [...text.matchAll(/```yaml\n(.*?)```/gsu)].map(([, block]) => block!).find(block => block.includes('engineRoot'))
    expect(entry).toMatch(/engineRoot: '[^']+'\n$/u)
    const { ctx } = await boot({ engines: 'unreal' }, undefined, root => entry!.replace(/'[^']+'\n$/u, () => `'${root}'\n`))
    expect(ctx.tools.get('unreal_run')).toBeDefined()
    const view = await ctx.gameEngines.installEngine('unreal', going)
    expect(view).toMatchObject({ state: 'ready', version: '5.9.0' })
    // Only the managed build has a license that the user accepts in the app, which offers none beside an explicit engine.
    expect(view.terms).toBeUndefined()
    expect(view.ownBuild).toBeUndefined()
  })

  it.each((['mac', 'windows'] as const).flatMap(system => [
    'no Epic installation', 'Epic without Core Data', 'Epic with Core Data',
  ].map(existing => ({ system, existing }))))('installs managed Unreal and Creator after consent on $system with $existing', async ({ system, existing }) => {
    const computer = await installFakeUnreal(await scratch(), {}, system)
    const { engine } = computer
    if (existing !== 'no Epic installation') {
      const files = Object.entries(system === 'windows' ? WINDOWS_CREATOR_FILES : CREATOR_FILES).filter(([path]) => existing === 'Epic with Core Data' || !path.startsWith(OPTIONAL))
      await writeFiles(engine.root, Object.fromEntries(files))
    }
    const before = await installationFiles(engine.root)
    const { files, download, source, config } = await publishTestRelease(existing === 'no Epic installation' ? undefined : engine)
    const { ctx, work } = await boot({ engines: 'unreal' }, { computer, config })
    // Choosing Unreal starts the background size check without fetching any archives.
    await until(() => download.asked.includes(MANIFEST))
    const waiting = await ctx.gameEngines.installEngine('unreal', going)
    if (existing === 'no Epic installation') {
      expect(waiting, waiting.message).toMatchObject({
        state: 'missing', needs: 'agreement', terms: Build.EPIC_TERMS, metaHumanCoreData: 'included',
      })
      expect(await computer.programs()).toEqual([])
    } else {
      // WASD Engine compiled its plugin for Epic's engine, which runs games, and offers its own build beside it.
      const metaHumanCoreData = existing === 'Epic with Core Data' ? 'included' : 'missing'
      expect(waiting, waiting.message).toMatchObject({
        state: 'ready', version: '5.9.0', metaHumanCoreData, ownBuild: { state: 'missing', terms: Build.EPIC_TERMS },
      })
      expect(waiting.terms).toBeUndefined()
      expect(await computer.programs()).toContain('AutomationTool.dll')
    }
    expect(download.asked).toEqual([MANIFEST])
    const compiled = (await computer.programs()).length
    const ready = await ctx.gameEngines.acceptTerms('unreal', Build.EPIC_TERMS.version, EXPORT_NOTICE, going)
    expect(ready, ready.message).toEqual({
      id: 'unreal', state: 'ready', version: '5.9.0', terms: Build.EPIC_TERMS, metaHumanCoreData: 'included',
    })
    expect(await ctx.gameEngines.installEngine('unreal', going)).toEqual(ready)
    const suffix = system === 'windows' ? '.tar.gz' : '.tar.xz'
    expect(download.asked.toSorted()).toEqual([...files.keys()].filter(url => url === MANIFEST || url.endsWith(suffix)).sort())
    // The own build needs no compiler.
    expect((await computer.programs()).slice(compiled)).not.toContain('AutomationTool.dll')
    if (system === 'windows' && existing === 'no Epic installation') {
      // Replace the inert fixture executable with a stub speaking the editor protocol from the managed directory.
      const managedRoot = join(computer.folder, 'home', 'unreal', 'engine', VERSION)
      const executable = join('Engine', 'Binaries', 'Win64', 'UnrealEditor-Cmd.exe')
      await copyFile(join(engine.root, executable), join(managedRoot, executable))
      const character = { ok: true, mesh: '/Game/People/Ada/Ada/SkeletalMeshes/Ada' }
      await computer.configure({ editor: { code: { 'def import_human': { value: character } } } })
      await writeFiles(work, { 'Demo.uproject': '{}' })
      const spec = { name: 'Ada', quality: 'hero', preset: 'lead', seed: 17 } as const
      expect(await ctx.serial('game-mcp/unreal-human', work, spec, join(work, 'Ada.glb'), false, going)).toEqual(character)
      expect(await readFile(join(work, 'Demo.uproject'), 'utf8')).toBe('{}')
      expect(await computer.programs()).toEqual(['UnrealEditor-Cmd.exe'])
      const args = (await computer.records()).find(record => record.program === 'UnrealEditor-Cmd.exe')?.args
      expect(args).not.toContain('-EnablePlugins=MetaHumanCharacter')
      expect(args).toEqual(expect.arrayContaining([
        '-AgentMode', '-unattended', '-NoMetaHumanAccountPortalLoginFallback',
        `-PLUGIN=${join(managedRoot, `WasdEngine-${source}`, 'WasdEngine.uplugin')}`,
      ]))
    }
    expect(await installationFiles(engine.root)).toEqual(before)
  })

  it('says that the own build, which makes games for Windows on a Mac, is on its way, and downloads it again once the user asks', async () => {
    const computer = await installFakeUnreal(await scratch())
    const { download, config } = await publishTestRelease(computer.engine)
    const { ctx, work } = await boot({ engines: 'unreal' }, { computer, config })
    await writeFiles(work, { 'Race.uproject': '{}' })
    // The engine from Epic Games is ready once the plugin for it compiled.
    expect(await ctx.gameEngines.installEngine('unreal', going)).toMatchObject({ state: 'ready', ownBuild: { state: 'missing' } })
    const forWindows = async (): Promise<string> => await ctx.godot.exportUnavailable(work, 'windows', going) ?? 'can'
    expect(await forWindows()).toContain('The user installs it in Settings › General')
    const server = { ...download }
    const seen = Promise.withResolvers<undefined>()
    const served = vi.spyOn(download, 'fetch').mockImplementation(async (url, init) => {
      if (url === MANIFEST) return await server.fetch(url, init)
      await seen.promise
      throw new Error('The network is gone.')
    })
    const accepted = ctx.gameEngines.acceptTerms('unreal', Build.EPIC_TERMS.version, EXPORT_NOTICE, going)
    await until(async () => (await forWindows()).includes('It is still being installed'))
    seen.resolve(undefined)
    const failed = { state: 'ready', ownBuild: { state: 'failed', message: expect.stringContaining('The network is gone.') as string } }
    expect(await accepted).toMatchObject(failed)
    served.mockRestore()
    expect(await ctx.gameEngines.installEngine('unreal', going)).toMatchObject(failed)
    expect(await ctx.gameEngines.installOwnBuild('unreal', going)).toEqual({
      id: 'unreal', state: 'ready', version: '5.9.0', terms: Build.EPIC_TERMS, metaHumanCoreData: 'included',
    })
  })

  it('offers no Unreal before the user chose', async () => {
    const booted = await boot({})
    const [request] = await turn(booted, [textResponse('Hello.')])
    expect(engines(request)).toEqual(['godot'])
    expect(lastMessage(request, 'system').text).not.toContain('Unreal')
    expect(await booted.programs()).not.toContain('AutomationTool.dll')
  })
})
