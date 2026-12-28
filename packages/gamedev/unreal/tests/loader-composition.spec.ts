/**
 * REAL-composition proof: a test-only `cordis.yml` boots the model, Session, tool, prompt, Agent, agent loop,
 * filesystem, working directory, attachment, subprocess, and Typert rows and the shipped `game-engines`, `godot`, and
 * `unreal` rows through the vendored Loader, with a stand-in for WASD Engine's own build of Unreal Engine. For a user who
 * chose Unreal and accepted Epic's license, a scripted model that sees images has the Unreal section and tools in its
 * request, makes a project and plays its game, and receives the report and the picture, also in a profile that names an
 * engine from Epic Games, as earlier versions of WASD Engine could. Without a choice, as in a new profile, the model has
 * neither. A synthetic release exercises the installation that the user's consent starts, and again after its download
 * failed.
 */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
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
import * as Unreal from '../src/index.ts'
import { EXPORT_NOTICE } from '../src/installation.ts'
import { EPIC_TERMS, pluginSourceDigits } from '../src/own-build.ts'
import { onRelease } from './composition.ts'
import { acceptLicense, COMPUTERS, type FakeSystem } from './fake-build.ts'
import { fakeToolsRuntime, installFakeUnreal, onComputer, type FakeUnreal } from './fake-unreal.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'
import { installFrom, MANIFEST, network, published, sha256, VERSION } from './test-release.ts'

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
  /** The plugin's data folder, which holds the installed build. */
  readonly dataRoot: string
  /** What the plugins warned of. */
  readonly warnings: () => readonly string[]
}

/** What a boot has besides the shipped rows. */
interface BootOptions {
  readonly system?: FakeSystem
  /** Whether the user accepted Epic's license, and the build is installed; else the stand-ins lie beside the data folder. Default: true. */
  readonly installed?: boolean
  /** The configuration of the synthetic release, for the `unreal` row. */
  readonly release?: Pick<Unreal.Config, 'ownBuildManifestUrl' | 'ownBuildManifestSha256'>
  /** The profile's patch file for the shipped `unreal` row, given the folder of the spec. */
  readonly patch?: (folder: string) => string
}

/** A release of WASD Engine's own build that the running test can download. */
interface TestRelease {
  /** The files that its server has, by URL. */
  readonly files: ReadonlyMap<string, string>
  /** Serves them, and names what was asked of it. */
  readonly download: ReturnType<typeof network>
  /** The name of the plugin's source. */
  readonly source: string
  readonly config: NonNullable<BootOptions['release']>
}

/** Publish a synthetic release for the rest of the test. */
async function publishTestRelease(): Promise<TestRelease> {
  const source = await pluginSourceDigits(fileURLToPath(new URL('../plugin/', import.meta.url)))
  const files = published({ source, windows: true })
  const download = network(files)
  installFrom(download)
  return { files, download, source, config: { ownBuildManifestUrl: MANIFEST, ownBuildManifestSha256: sha256(files.get(MANIFEST)!) } }
}

/**
 * Boot the test composition through the Loader.
 * @param choice - the profile's saved choice of engines, if any.
 * @param options - the computer, and what its profile and the user did.
 * @returns the context, the stand-ins, and the working directory.
 */
async function boot(choice: object, { system = 'mac', installed = true, release, patch }: BootOptions = {}): Promise<Booted> {
  const folder = await scratch()
  const dataRoot = join(folder, 'home', 'unreal')
  const unreal = await installFakeUnreal(folder, {}, system, installed ? dataRoot : join(folder, 'beside'))
  if (installed) await acceptLicense(dataRoot)
  // Nothing reaches the network, also where the test published no release.
  if (release === undefined) installFrom(network(new Map()))
  onComputer(COMPUTERS[system])
  onRelease(COMPUTERS[system].release)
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
    ...patch === undefined ? [shippedRow('unreal', release ?? {})] : [],
  ]
  const config = join(folder, 'cordis.yml')
  await writeFile(config, rows.map(row => `- ${JSON.stringify(row)}\n`).join(''))
  const profile = join(folder, 'cordis.patch.yml')
  if (patch !== undefined) await writeFile(profile, patch(folder))
  const patches = patch === undefined ? [] : [{ insert: [shippedRow('unreal', {})] }, ...loadOverlayPatches('unreal', profile)]
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const warned = vi.spyOn(ctx.logger, 'warn')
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
  return { ...unreal, ctx, work, dataRoot, warnings: () => warned.mock.calls.map(([message]) => String(message)) }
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

/** The build that a synthetic release installs, as the choice of engines shows it. */
const READY = { id: 'unreal', state: 'ready', version: '5.9.0', terms: EPIC_TERMS, metaHumanCoreData: 'included' }

/** The profile's entry with which earlier versions of WASD Engine used an engine from Epic Games. */
const EPIC_PATCH = (folder: string): string => `- id: unreal
  config:
    dataRoot: !!js dshHomePath('unreal')
    engineRoot: '${folder}/Epic Games/UE_5.9'
`

describe('Unreal in a Loader-booted composition', () => {
  it.each([
    ['a new profile', {}],
    ['a profile that names an engine from Epic Games', { patch: EPIC_PATCH }],
  ])('makes and plays a game in WASD Engine\'s own build for a user who chose Unreal, with %s', async (_profile, options: BootOptions) => {
    const booted = await boot({ engines: 'unreal' }, options)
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
    // The build in the row's own data folder plays the game, with the plugin that came with it.
    const { args } = (await booted.records()).findLast(({ program }) => program === 'UnrealEditor-Cmd')!
    expect(args).toContain(`-PLUGIN=${join(booted.dataRoot, 'engine', VERSION, basename(dirname(booted.plugin)), 'WasdEngine.uplugin')}`)
    expect(booted.warnings().filter(message => message.startsWith('Unreal plugin:'))).toEqual(options.patch === undefined ? [] : [
      expect.stringContaining(`so these settings have no effect any more: engineRoot: "${booted.folder}/Epic Games/UE_5.9".`) as string,
    ])
  })

  it.each(['mac', 'windows'] as const)('installs the build with Creator once the user accepted Epic\'s license on %s', async (system) => {
    const { files, download, source, config } = await publishTestRelease()
    const { ctx, work, dataRoot, engine, programs, records, configure } = await boot({ engines: 'unreal' }, { system, installed: false, release: config })
    // Choosing Unreal starts the background size check without fetching any archives.
    await until(() => download.asked.includes(MANIFEST))
    expect(await ctx.gameEngines.installEngine('unreal', going)).toMatchObject({
      state: 'missing', needs: 'agreement', terms: EPIC_TERMS, metaHumanCoreData: 'included',
    })
    expect(download.asked).toEqual([MANIFEST])
    expect(await ctx.gameEngines.acceptTerms('unreal', EPIC_TERMS.version, EXPORT_NOTICE, going)).toEqual(READY)
    expect(await ctx.gameEngines.installEngine('unreal', going)).toEqual(READY)
    const suffix = system === 'windows' ? '.tar.gz' : '.tar.xz'
    expect(download.asked.toSorted()).toEqual([...files.keys()].filter(url => url === MANIFEST || url.endsWith(suffix)).sort())
    if (system === 'mac') return
    // Replace the inert program of the synthetic release with the stand-in that speaks the editor's protocol.
    const root = join(dataRoot, 'engine', VERSION)
    const executable = join('Engine', 'Binaries', 'Win64', 'UnrealEditor-Cmd.exe')
    await copyFile(join(engine.root, executable), join(root, executable))
    const character = { ok: true, mesh: '/Game/People/Ada/Ada/SkeletalMeshes/Ada' }
    await configure({ editor: { code: { 'def import_human': { value: character } } } })
    await writeFiles(work, { 'Demo.uproject': '{}' })
    const spec = { name: 'Ada', quality: 'hero', preset: 'lead', seed: 17 } as const
    expect(await ctx.serial('game-mcp/unreal-human', work, spec, join(work, 'Ada.glb'), false, going)).toEqual(character)
    expect(await readFile(join(work, 'Demo.uproject'), 'utf8')).toBe('{}')
    expect(await programs()).toEqual(['UnrealEditor-Cmd.exe'])
    const args = (await records()).find(record => record.program === 'UnrealEditor-Cmd.exe')?.args
    expect(args).not.toContain('-EnablePlugins=MetaHumanCharacter')
    expect(args).toEqual(expect.arrayContaining([
      '-AgentMode', '-unattended', '-NoMetaHumanAccountPortalLoginFallback',
      `-PLUGIN=${join(root, `WasdEngine-${source}`, 'WasdEngine.uplugin')}`,
    ]))
  })

  it('says that the user has to accept Epic\'s license before an export, and downloads the build again once the user asks', async () => {
    const { download, config } = await publishTestRelease()
    const { ctx, work } = await boot({ engines: 'unreal' }, { installed: false, release: config })
    await writeFiles(work, { 'Race.uproject': '{}' })
    // Only the export itself says what is missing.
    expect(await ctx.godot.exportUnavailable(work, 'windows', going)).toBeUndefined()
    await expect(ctx.godot.exportDesktop({ projectDir: work, platform: 'windows', outputDir: join(work, 'out') }, going)).rejects.toThrow(
      'Before WASD Engine runs Unreal Engine, the user accepts Epic\'s license for WASD Engine\'s own build of it in Settings › General')
    const server = { ...download }
    const served = vi.spyOn(download, 'fetch').mockImplementation(async (url, init) => {
      if (url === MANIFEST) return await server.fetch(url, init)
      throw new Error('The network is gone.')
    })
    const failed = { state: 'failed', message: expect.stringContaining('The network is gone.') as string }
    expect(await ctx.gameEngines.acceptTerms('unreal', EPIC_TERMS.version, EXPORT_NOTICE, going)).toMatchObject(failed)
    expect(await ctx.gameEngines.installEngine('unreal', going)).toMatchObject(failed)
    served.mockRestore()
    expect(await ctx.gameEngines.installEngine('unreal', going)).toEqual(READY)
  })

  it('offers no Unreal before the user chose', async () => {
    const booted = await boot({})
    const [request] = await turn(booted, [textResponse('Hello.')])
    expect(engines(request)).toEqual(['godot'])
    expect(lastMessage(request, 'system').text).not.toContain('Unreal')
    expect(await booted.programs()).toEqual([])
  })
})
