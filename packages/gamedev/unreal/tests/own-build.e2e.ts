/**
 * Set WASD_UNREAL_RELEASE_DIR to check real local archives in a fresh temporary folder. No consent is recorded
 * and no engine runs. WASD_UNREAL_TEST_GAME=1 adds a manual license prompt for the tester, followed by the real
 * app installation and headless game, packaging and character tests. Only the shader cache can persist between runs.
 */
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { cpus, release as kernel, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeDownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Config } from '../src/index.ts'
import { EXPORT_NOTICE } from '../src/installation.ts'
import { EPIC_TERMS, OwnBuildInstaller, pluginSourceDigits, systemFreeBytes, systemTar } from '../src/own-build.ts'
import { unrealPlatform } from '../src/platform.ts'
import { callTool, compose, text, type Composition } from './composition.ts'
import { nativeHumans } from './native-humans.ts'
import { serveRelease, type Release } from './native-release.ts'
import { writeFiles } from './scratch.ts'

const releaseRoot = process.env.WASD_UNREAL_RELEASE_DIR ?? ''
const cacheRoot = process.env.WASD_UNREAL_CACHE_DIR ?? ''
const play = process.env.WASD_UNREAL_TEST_GAME === '1'
if (play && !releaseRoot) throw new Error('Set WASD_UNREAL_RELEASE_DIR to the local release under test')

/** A first start compiles the shaders of everything that the template draws. */
const START_MS = 20 * 60_000

const LEVEL = '/Game/ThirdPerson/Lvl_ThirdPerson'

/** The location of the player's pawn, in whole centimeters. */
const PLAYER = '[round(v) for v in unreal.GameplayStatics.get_player_pawn(world, 0).get_actor_location().to_tuple()]'

const packageFolder = dirname(dirname(fileURLToPath(import.meta.url)))

describe.skipIf(releaseRoot === '')('WASD Engine\'s own build of Unreal Engine', { timeout: START_MS, retry: 0 }, () => {
  let root = ''
  let source: string
  let release: Release
  let composition: Composition

  /** Call a tool that must succeed, and return its text. */
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const result = await callTool(composition, name, args)
    expect(result.isError, text(result)).not.toBe(true)
    return text(result)
  }

  beforeAll(async () => {
    await expect(access(join(packageFolder, 'runtime')), 'move the source checkout’s build in runtime/ aside')
      .rejects.toMatchObject({ code: 'ENOENT' })
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-unreal-own-e2e-')))
    source = await pluginSourceDigits(join(packageFolder, 'plugin'))
    release = await serveRelease(releaseRoot, source)
    if (play) {
      const zen = join(cacheRoot || root, 'zen')
      await mkdir(zen, { recursive: true })
      vi.stubEnv(process.platform === 'win32' ? 'UE-ZenSubprocessDataPath' : 'UE_ZenSubprocessDataPath', zen)
    }
    composition = await compose({
      root, config: { dataRoot: join(root, 'unreal'), ownBuildManifestUrl: release.manifestUrl, ownBuildManifestSha256: release.sha256 },
    })
  })

  afterAll(async () => {
    try {
      await composition?.cleanup()
    } finally {
      vi.unstubAllEnvs()
      await release?.close()
      if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }, START_MS)

  it('refuses a tool request before consent and fetches no archives', async ({ signal }) => {
    const waiting = await composition.ctx.gameEngines.installEngine('unreal', signal)
    expect(waiting).toMatchObject({ state: 'missing', needs: 'agreement', terms: EPIC_TERMS, metaHumanCoreData: 'included' })
    const refused = await callTool(composition, 'unreal_project', { name: 'Early', template: 'blank', project: 'early' })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('the user accepts Epic\'s license for WASD Engine\'s own build of it in Settings › General')
    expect(release.requests).toEqual([])
    await expect(access(join(root, 'unreal', 'agreement.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  // Exercise the archive reader in a disposable directory separate from the app's installations.
  it.skipIf(play)('downloads and extracts the native archives and verifies Core Data without starting Unreal', async ({ signal }) => {
    const { platform: system, arch, env } = process
    const platform = unrealPlatform({ platform: system, arch, cpu: cpus()[0]?.model, release: kernel(), env })
    if (platform === undefined) throw new Error('Use a supported Apple silicon Mac or Windows x64 computer')
    const { key, tar, osascript } = platform.ownBuild
    const config = Config({ dataRoot: join(root, 'archive-check') })
    const commands = { subprocess: composition.ctx.subprocess, graceMs: config.stopGraceMs, outputBytes: config.outputBytes }
    const installer = new OwnBuildInstaller({
      platform, version: config.ownBuildVersion, root: join(config.dataRoot, 'engine'), local: undefined,
      manifestUrl: release.manifestUrl, manifestSha256: release.sha256, download: nodeDownloadHost,
      unpack: systemTar(commands, tar, config.buildTimeoutMs),
      freeBytes: systemFreeBytes(commands, osascript, config.buildTimeoutMs),
    })
    await installer.readManifest(signal)
    const found = await installer.find(source)
    if (found.state !== 'downloadable' || !found.bytes) throw new Error('Expected a fresh download')
    let received = 0
    const phases = new Set<string>()
    await installer.install(source, (step) => {
      phases.add(step.phase)
      if (step.receivedBytes !== undefined) received = step.receivedBytes
    }, signal)
    expect(received).toBe(found.bytes)
    expect([...phases]).toEqual(['downloading', 'extracting'])
    expect(await installer.find(source)).toMatchObject({ state: 'installed', engine: { version: '5.9.0', own: { release: config.ownBuildVersion } } })
    expect(release.requests.length).toBeGreaterThan(1)
    const parts = [`-${key}.`, `-${key}-plugin-${source}.`, `-${key}-windows-games-`, `-${key}-macos-games-`, `-${key}-web-games-`]
    expect(release.requests.filter(name => !parts.some(part => name.includes(part)))).toEqual([])
    // The add-ons that the manifest lists came with the build.
    expect(await installer.missingTargets(signal)).toEqual([])
    await expect(access(join(config.dataRoot, 'agreement.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(root, 'unreal', 'agreement.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, 2 * START_MS)

  describe.skipIf(!play)('interactive test of the managed build', () => {
    beforeAll(async () => {
      const review = release.review()
      console.info(`Review Epic's terms for this test on this computer at ${review.url}`)
      if (!await review.decision) throw new Error('The tester cancelled the installation')
      const { gameEngines } = composition.ctx
      const watch = new AbortController()
      const phases = new Set<string>()
      const following = (async () => {
        try {
          for await (const { engines } of gameEngines.follow(watch.signal)) {
            for (const view of engines) {
              if (view.id === 'unreal' && view.state === 'installing' && view.progress) phases.add(view.progress.phase)
            }
          }
        } catch (error) {
          if (!watch.signal.aborted) throw error
        }
      })()
      try {
        const ready = await gameEngines.acceptTerms('unreal', EPIC_TERMS.version, EXPORT_NOTICE, watch.signal)
        expect(ready, ready.message).toMatchObject({ id: 'unreal', state: 'ready', version: '5.9.0', terms: EPIC_TERMS, metaHumanCoreData: 'included' })
      } finally {
        watch.abort()
        await following
      }
      expect([...phases]).toEqual(expect.arrayContaining(['downloading', 'extracting']))
      expect(release.requests.length).toBeGreaterThan(1)
      expect(gameEngines.usesMetaHumanCloud()).toBe(false)
    }, 2 * START_MS)

    nativeHumans(() => composition, call, START_MS)

    it('makes a game with Blueprints, changes its level in the editor, plays it, and packages it', async () => {
      expect(await call('unreal_project', { name: 'Walker', template: 'third_person', project: 'walker' })).toContain(`Its game opens ${LEVEL}.`)
      const edited = await call('unreal_edit', {
        calls: [
          { tool: 'LevelToolset.LoadLevel', args: { levelPath: LEVEL } },
          { tool: 'LevelToolset.AddToSceneFromAsset', args: { assetPath: '/Engine/BasicShapes/Cone', name: 'Signpost', xform: { translation: { x: 600, y: 0, z: 200 } } } },
        ],
      })
      expect(edited).not.toContain('failed')

      expect(await call('unreal_run', {})).toContain('runs in Unreal Engine 5.9.0 in WASD Engine\'s own build, a fork of Unreal Engine maintained independently of Epic Games')
      const played = await call('unreal_play', {
        steps: [
          { label: 'shape', python: '[a.static_mesh_component.static_mesh.get_name() for a in unreal.GameplayStatics.get_all_actors_of_class(world, unreal.StaticMeshActor) if a.static_mesh_component.static_mesh].count("Cone")' },
          { label: 'before', python: PLAYER },
          { label: 'walk', events: [{ key: 'W', hold: 0.5 }], wait: 0.8 },
          { label: 'after', python: PLAYER },
        ],
      })
      const [cones, before, after] = [...played.matchAll(/^ {3}value (.+)$/gmu)]
        .map(match => JSON.parse(match[1] as string) as number | number[])
      expect(cones).toBe(1)
      const [[fromX, fromY], [toX, toY]] = [before as [number, number], after as [number, number]]
      expect(Math.hypot(toX - fromX, toY - fromY)).toBeGreaterThan(50)
      expect(played).toContain('No new errors or warnings.')
      expect(await call('unreal_stop', { editor: true })).toBe('Stopped the game and the editor.')

      const packaged = /^Packaged the game: (.+)$/u.exec(await call('unreal_package', { configuration: 'development' }))?.[1] ?? ''
      const windows = process.platform === 'win32'
      expect(basename(packaged)).toBe(windows ? 'Walker.exe' : 'Walker.app')
      const files = (await readdir(windows ? dirname(packaged) : packaged, { recursive: true, withFileTypes: true }))
        .filter(entry => entry.isFile()).map(({ name }) => name)
      expect(files).toContain(windows ? 'UnrealGame.exe' : 'Walker')
      expect(files.some(name => name.endsWith('.pak') || name.endsWith('.ucas'))).toBe(true)
      expect(files.filter(name => /wasd/iu.test(name))).toEqual([])
      if (!windows) expect(await readFile(join(packaged, 'Contents', 'Info.plist'), 'utf8')).toContain('<string>Walker</string>')
    }, 3 * START_MS)

    it('leaves an asset unsaved that uses a plugin which is gone, until it is saved on purpose', async () => {
      const folder = join(composition.work, 'glazier')
      const asset = '/Game/Glazier/Window'
      const file = join(folder, 'Content', 'Glazier', 'Window.uasset')
      const frame = join(folder, 'Content', 'Glazier', 'Frame.uasset')
      const run = (code: string): Promise<string> => call('unreal_python', { project: 'glazier', code })
      const change = (): Promise<string> => run(`unreal.load_asset('${asset}').modify()`)
      const move = (...names: string[]): Promise<string> => call('unreal_edit', {
        project: 'glazier',
        calls: names.slice(1).map((name, index) => ({ tool: 'AssetToolset.Move', args: { path: `/Game/Glazier/${names[index]}`, newPath: `/Game/Glazier/${name}` } })),
      })
      await call('unreal_project', { name: 'Glazier', template: 'blank', project: 'glazier' })
      await writeFiles(join(folder, 'Plugins', 'Props'), {
        'Props.uplugin': JSON.stringify({ FileVersion: 3, CanContainContent: true }), 'Content/README.txt': 'Props of another studio.',
      })
      expect(await run([
        'tools = unreal.AssetToolsHelpers.get_asset_tools()',
        'glass = tools.create_asset("Glass", "/Props", unreal.Material, unreal.MaterialFactoryNew())',
        'window = tools.create_asset("Window", "/Game/Glazier", unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())',
        'unreal.MaterialEditingLibrary.set_material_instance_parent(window, glass)',
        // Moving Wood saves this mesh, which uses the plugin too.
        'frame = unreal.EditorAssetLibrary.duplicate_asset("/Engine/BasicShapes/Cube", "/Game/Glazier/Frame")',
        'frame.set_material(0, glass)',
        'frame.add_material(tools.create_asset("Wood", "/Game/Glazier", unreal.Material, unreal.MaterialFactoryNew()))',
      ].join('\n'))).toContain(`Saved /Game/Glazier/Frame, ${asset}, /Game/Glazier/Wood, /Props/Glass.`)
      // Unreal notices by itself too late that the mesh was saved, and saved again by the first move.
      expect(await move('Wood', 'Oak', 'Pine')).toContain('2. EditorToolset.AssetToolset.Move: true')
      // The plugin is there, so the asset is saved like any other.
      expect(await change()).toContain(`Saved ${asset}.`)
      await call('unreal_stop', { project: 'glazier', editor: true })

      await rm(join(folder, 'Plugins'), { recursive: true })
      const whole = await readFile(frame)
      expect(await run('unreal.load_asset("/Game/Glazier/Frame").get_material(1).get_path_name()')).toContain('Value: "/Game/Glazier/Pine.Pine"')
      expect(await move('Pine', 'Timber')).toContain('failed: This tool did not run. It saves assets by itself, even unchanged ones, and could save these, '
        + 'which would lose for good what they use of missing plugins: /Game/Glazier/Frame (uses Props).')
      expect((await readFile(frame)).equals(whole)).toBe(true)
      await run('unreal.EditorLoadingAndSavingUtils.save_packages([unreal.load_package("/Game/Glazier/Frame")], False)')
      await expect.poll(() => move('Pine', 'Timber'), { timeout: 60_000 }).toContain('AssetToolset.Move: true')

      const before = await readFile(file)
      expect(await change()).toContain(`Not saved: ${asset} (uses Props).`)
      const itself = [{ tool: 'AssetToolset.SaveAsset', args: { assetPath: asset } }]
      expect(await call('unreal_edit', { project: 'glazier', calls: itself })).toContain('failed: The editor changed assets')
      expect((await readFile(file)).equals(before)).toBe(true)

      await run(`unreal.EditorLoadingAndSavingUtils.save_packages([unreal.find_package("${asset}")], True)`)
      expect((await readFile(file)).equals(before)).toBe(false)
      // The editor reads the new file, which uses the plugin no more, a moment later.
      await expect.poll(change, { timeout: 60_000 }).toContain(`Saved ${asset}.`)
      await call('unreal_stop', { project: 'glazier', editor: true })
    }, START_MS)

    it('refuses a project with C++ code, which needs compilers', async () => {
      await call('unreal_project', { name: 'Coded', template: 'blank', project: 'coded' })
      await writeFiles(join(composition.work, 'coded', 'Source'), { 'CodedEditor.Target.cs': '' })
      for (const tool of ['unreal_run', 'unreal_tools', 'unreal_package']) {
        const refused = await callTool(composition, tool, { project: 'coded' })
        expect(refused.isError, tool).toBe(true)
        expect(text(refused)).toMatch(/Coded has C\+\+ code of its own, in .*Source, which WASD Engine's build/u)
      }
    })
  })
})
