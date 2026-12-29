import { createHash } from 'node:crypto'
import { access, readFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isUnused } from '@deepseek-ai/dsh-game-mcp/kit'
import type { GameExportPlatform } from '@deepseek-ai/dsh-godot'
import { describe, expect, it, onTestFinished } from 'vitest'
import { untilAborted } from '../src/command.ts'
import {
  EXPORT_NOTICE, statusMessage, UnrealInstallation, type InstallationOptions, type OwnBuildSource, type ReadyUnreal, type UnrealStatus,
} from '../src/installation.ts'
import { EPIC_TERMS, WrongBuildError, type OwnBuildFound } from '../src/own-build.ts'
import type { OwnTarget } from '../src/targets.ts'
import { acceptLicense, fakeEngine, WINDOWS_ADD_ON } from './fake-build.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'

/** The digits that name the source of the plugin that {@link computer} gives the installation. */
const SOURCE_DIGITS = createHash('sha256').update('Source/WasdEngine/Private/A.cpp\x000\x00').update('WasdEngine.uplugin\x002\x00{}').digest('hex').slice(0, 16)

const AGREEMENT = { version: EPIC_TERMS.version, exportNotice: EXPORT_NOTICE, acceptedAt: '2026-12-17T00:00:00.000Z' }

const DOWNLOADS_OFF = 'WASD Engine\'s settings turn off the download of its build of Unreal Engine: ownBuildManifestUrl is empty. The build, or the plugin of this '
  + 'version of WASD Engine for it, is not installed.'

const NO_BUILD = 'WASD Engine has no build of Unreal Engine for this computer. Its builds run on Macs with Apple silicon and macOS 14 or later, and on Windows PCs with an '
  + 'Intel or AMD processor.'

/** A build and WASD Engine's plugin in it, in a folder that need not be there. */
function buildAt(root: string): ReadyUnreal {
  return { engine: fakeEngine('mac', root), plugin: join(root, 'WasdEngine-abc123', 'WasdEngine.uplugin') }
}

const BUILD = buildAt('/build')
const INSTALLED: OwnBuildFound = { state: 'installed', ...BUILD }
const READY = { state: 'ready', ...BUILD } as const

/** WASD Engine's build as its installer tells of it, how the installer behaves, and what the installation asked of it. */
interface FakeInstaller extends OwnBuildSource {
  /** What a look finds; a download that succeeds changes it. */
  found: OwnBuildFound
  /** Why a look fails. */
  unseen?: Error
  /** Why a read of the manifest fails, and what it waits for. */
  unread?: Error
  answer?: Promise<undefined>
  /** Why a download fails, and what it waits for after its first bytes. */
  failure?: Error | undefined
  downloaded?: Promise<undefined>
  /** The systems whose add-ons the installed build lacks. */
  missing: () => Promise<GameExportPlatform[]>
  /** How often the manifest was read, and how often a look for missing add-ons began. */
  reads: number
  looks: number
  /** The downloads that began: the digits of the plugin's source, and whether the whole build may download. */
  readonly installs: { readonly source: string; readonly build: boolean | undefined }[]
  /** The downloads of add-ons that began, and what ends each. */
  readonly targets: { readonly platform: string; readonly signal: AbortSignal; readonly done: PromiseWithResolvers<OwnTarget> }[]
}

/** An installer whose build is published and not installed yet, unless `found` says otherwise. */
function installer(found: OwnBuildFound = { state: 'downloadable' }): FakeInstaller {
  const own: FakeInstaller = {
    found,
    missing: () => Promise.resolve([]),
    reads: 0,
    looks: 0,
    installs: [],
    targets: [],
    find: () => own.unseen === undefined ? Promise.resolve(own.found) : Promise.reject(own.unseen),
    readManifest: async () => {
      own.reads += 1
      await own.answer
      if (own.unread !== undefined) throw own.unread
      if (own.found.state === 'downloadable') own.found = { ...own.found, bytes: 4_000_000_000 }
    },
    install: async (source, progress, signal, build) => {
      own.installs.push({ source, build })
      progress({ phase: 'downloading', receivedBytes: 0, totalBytes: 100 })
      progress({ phase: 'downloading', receivedBytes: 0, totalBytes: 100 })
      if (own.downloaded !== undefined) await untilAborted(own.downloaded, signal)
      progress({ phase: 'downloading', receivedBytes: 100, totalBytes: 100 })
      progress({ phase: 'extracting' })
      if (own.failure !== undefined) throw own.failure
      own.found = INSTALLED
    },
    targetUnavailable: platform => Promise.resolve(platform === 'windows' ? undefined : `No add-on for ${platform}.`),
    missingTargets: () => {
      own.looks += 1
      return own.missing()
    },
    installTarget: (platform, signal) => {
      const done = Promise.withResolvers<OwnTarget>()
      signal.addEventListener('abort', () => { done.reject(signal.reason as Error) }, { once: true })
      own.targets.push({ platform, signal, done })
      return done.promise
    },
  }
  return own
}

interface Computer {
  readonly installation: UnrealInstallation
  /** The folder that holds the record of the user's acceptance. */
  readonly data: string
  /** Every status that the installation told of, in order. */
  readonly states: readonly UnrealStatus[]
}

async function computer(ownBuild: OwnBuildSource | undefined, options: Partial<InstallationOptions> = {}): Promise<Computer> {
  const folder = await scratch()
  const pluginSource = join(folder, 'plugin')
  await writeFiles(pluginSource, { 'WasdEngine.uplugin': '{}', 'Source/WasdEngine/Private/A.cpp': '' })
  const data = join(folder, 'data')
  const installation = new UnrealInstallation({
    dataRoot: data, pluginSource, checkIntervalMs: 10, wanted: () => false, ownBuild, ...options,
  })
  onTestFinished(() => installation.dispose())
  const states: UnrealStatus[] = []
  installation.watch(() => states.push(installation.latest()))
  return { installation, data, states }
}

/** Accept the license as the user does in the window. */
async function accept({ installation }: Computer, signal: AbortSignal = going): Promise<UnrealStatus> {
  return await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, signal)
}

describe('Epic\'s license', () => {
  it('is asked for with the download\'s size, and the build downloads once the user accepted it', async () => {
    const own = installer()
    const made = await computer(own)
    const { installation, data, states } = made
    expect(installation.latest()).toEqual({ state: 'missing', needs: 'agreement' })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    const sized = { state: 'missing', needs: 'agreement', bytes: 4_000_000_000 }
    await until(() => states.length > 0)
    expect(states).toEqual([sized])
    expect(await installation.install(going)).toEqual(sized)
    await expect(installation.require(going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE', message: expect.stringContaining('the user accepts Epic\'s license for WASD Engine\'s own build of it') as string,
    })
    await expect(installation.accept('2026-01-01', EXPORT_NOTICE, going)).rejects.toMatchObject({
      code: 'UNREAL_ARGUMENT', message: `WASD Engine asks to accept the version of Epic's license of ${EPIC_TERMS.version}, not 2026-01-01. Read it again.`,
    })
    // A window that was open while WASD Engine updated shows an earlier notice, and one of an earlier version names none.
    for (const notice of [undefined, 'unreal-exports-v0']) {
      await expect(installation.accept(EPIC_TERMS.version, notice, going)).rejects.toMatchObject({
        code: 'UNREAL_ARGUMENT', message: 'WASD Engine\'s notice about exported games changed since this page opened. Reload the page and read it again.',
      })
    }
    await expect(access(join(data, 'agreement.json'))).rejects.toThrow('ENOENT')
    expect(own.installs).toEqual([])
    expect(await accept(made)).toEqual(READY)
    expect(own.installs).toEqual([{ source: SOURCE_DIGITS, build: true }])
    expect(JSON.parse(await readFile(join(data, 'agreement.json'), 'utf8'))).toEqual({
      ...AGREEMENT, acceptedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u) as string,
    })
    // One status per percent and phase.
    expect(states).toEqual([
      sized,
      { state: 'installing', phase: 'downloading' },
      { state: 'installing', phase: 'downloading', receivedBytes: 0, totalBytes: 100 },
      { state: 'installing', phase: 'downloading', receivedBytes: 100, totalBytes: 100 },
      { state: 'installing', phase: 'extracting' },
      READY,
    ])
    expect(await installation.require(going)).toEqual(READY)
    expect(await installation.engine()).toBe(BUILD.engine)
  })

  it('counts for a download only when the user accepted it in this run, not for a record alone, which an agent could write', async () => {
    const own = installer()
    const made = await computer(own)
    await acceptLicense(made.data)
    expect(await made.installation.view()).toMatchObject({ state: 'missing', needs: 'agreement' })
    await expect(made.installation.require(going)).rejects.toThrow('Only the user can accept it.')
    expect(own.installs).toEqual([])
    expect(await accept(made)).toEqual(READY)
    expect(own.installs).toHaveLength(1)
  })

  it('starts no download that WASD Engine cannot record', async () => {
    const own = installer()
    const made = await computer(own)
    await writeFiles(made.data, { 'agreement.json/blocked': '' })
    await expect(accept(made)).rejects.toThrow()
    await expect(made.installation.require(going)).rejects.toThrow('Only the user can accept it.')
    expect(own.installs).toEqual([])
  })

  it('is asked for again on an installed build and before a plugin update when it changed, or the notice about exported games did', async () => {
    const own = installer(INSTALLED)
    const made = await computer(own)
    const { installation, data } = made
    for (const older of [
      { ...AGREEMENT, version: '2026-01-01' },
      { version: AGREEMENT.version, acceptedAt: AGREEMENT.acceptedAt },
      { ...AGREEMENT, exportNotice: 'unreal-exports-v0' },
      { ...AGREEMENT, acceptedAt: 'invalid' },
    ]) {
      await writeFiles(data, { 'agreement.json': JSON.stringify(older) })
      for (const found of [INSTALLED, { state: 'downloadable', pluginOnly: true }] as const) {
        own.found = found
        expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement', installed: true })
        await expect(installation.require(going)).rejects.toThrow('Only the user can accept it.')
        expect(await installation.engine()).toBeUndefined()
      }
    }
    expect(own.installs).toEqual([])
    expect(await accept(made)).toEqual(READY)
    expect(own.installs).toHaveLength(1)
  })

  it('needs no download for a build that is there', async () => {
    const own = installer(INSTALLED)
    expect(await accept(await computer(own))).toEqual(READY)
    expect(own.installs).toEqual([])
  })

  it('counts at the next view when another Host recorded it', async () => {
    const { installation, data } = await computer(installer(INSTALLED))
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement', installed: true })
    await acceptLicense(data)
    expect(await installation.view()).toEqual(READY)
  })
})

describe('the size of the download', () => {
  it('is missing while the manifest cannot be read, which later views read again until a read succeeds', async () => {
    const own = installer()
    own.unread = new Error('The network is gone.')
    const answer = Promise.withResolvers<undefined>()
    own.answer = answer.promise
    const { installation } = await computer(own)
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    // One read runs at a time.
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    expect(own.reads).toBe(1)
    answer.resolve(undefined)
    await until(async () => {
      expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
      return own.reads > 1
    })
    delete own.unread
    const sized = { state: 'missing', needs: 'agreement', bytes: 4_000_000_000 }
    await until(async () => JSON.stringify(await installation.view()) === JSON.stringify(sized))
    const { reads } = own
    expect(await installation.view()).toEqual(sized)
    expect(own.reads).toBe(reads)
  })

  it('is asked for again only once checkIntervalMs passed after a read failed', async () => {
    const own = installer()
    own.unread = new Error('The network is gone.')
    const { installation } = await computer(own, { checkIntervalMs: 60_000 })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    // The read failed meanwhile.
    await delay(20)
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    expect(own.reads).toBe(1)
  })

  it('reaches the other watchers when one of them fails', async () => {
    const { installation } = await computer(installer())
    let told = false
    installation.watch(() => {
      if (!('bytes' in installation.latest())) return
      told = true
      throw new Error('The watcher broke.')
    })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    await until(() => told)
    // An unhandled rejection would fail the spec.
    await delay(20)
  })
})

describe('a computer without a build', () => {
  it('is told so, and which computers have one', async () => {
    const made = await computer(undefined)
    const { installation } = made
    expect(await installation.view()).toEqual({ state: 'unsupported' })
    expect(await installation.engine()).toBeUndefined()
    const refusal = { code: 'UNREAL_UNAVAILABLE', message: NO_BUILD }
    await expect(installation.require(going)).rejects.toMatchObject(refusal)
    await expect(accept(made)).rejects.toMatchObject(refusal)
    await expect(access(join(made.data, 'agreement.json'))).rejects.toThrow('ENOENT')
    expect(await installation.targetUnavailable('web', going)).toBe(NO_BUILD)
    await expect(installation.requireTarget('web', going)).rejects.toMatchObject(refusal)
  })

  it('is told so by itself once the manifest lists none for it', async () => {
    const own = installer()
    own.readManifest = () => {
      own.found = { state: 'unavailable' }
      return Promise.reject(new Error('It is not made for this computer yet.'))
    }
    const { installation, states } = await computer(own)
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    await until(() => states.length > 0)
    expect(states).toEqual([{ state: 'unsupported' }])
    await expect(installation.require(going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: NO_BUILD })
  })
})

describe('settings that turn downloads off', () => {
  it('are named as the reason, not the computer, and an installed build still runs', async () => {
    const own = installer({ state: 'off' })
    const { installation, data } = await computer(own)
    await acceptLicense(data)
    expect(await installation.view()).toEqual({ state: 'unsupported', off: true })
    await expect(installation.require(going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: DOWNLOADS_OFF })
    own.found = INSTALLED
    expect(await installation.require(going)).toEqual(READY)
    expect(own.installs).toEqual([])
  })
})

describe('a view that somebody follows', () => {
  /** How often the installer was asked for the build. */
  const counted = (own: FakeInstaller): (() => number) => {
    let looks = 0
    const { find } = own
    own.find = (source) => {
      looks += 1
      return find(source)
    }
    return () => looks
  }

  it('shows the build that another copy of WASD Engine installs, for a user who builds games with Unreal, and then looks no more', async () => {
    const own = installer()
    const looks = counted(own)
    let wanted = false
    const { installation, data, states } = await computer(own, { wanted: () => wanted })
    await acceptLicense(data)
    expect(await installation.view()).toMatchObject({ state: 'missing', needs: 'agreement' })
    await until(() => states.length > 0)
    const before = looks()
    own.found = INSTALLED
    await delay(50)
    const stop = new AbortController()
    installation.follow(stop.signal)
    await delay(50)
    // Nobody followed at first, and then the user built no games with Unreal.
    expect(looks()).toBe(before)
    wanted = true
    await until(() => installation.latest().state === 'ready')
    expect(states.at(-1)).toEqual(READY)
    const found = looks()
    await delay(50)
    expect(looks()).toBe(found)
    stop.abort()
  })

  it.each([
    ['nobody follows it any more', async (_installation: UnrealInstallation, stop: AbortController) => { stop.abort(); await delay(20) }],
    ['the plugin stopped', async (installation: UnrealInstallation) => { await installation.dispose() }],
  ])('is looked at no more once %s', async (_end, end) => {
    const own = installer()
    const looks = counted(own)
    const { installation } = await computer(own, { wanted: () => true })
    const stop = new AbortController()
    installation.follow(stop.signal)
    await until(() => looks() > 1)
    // The follower reads nothing from the network by itself.
    expect(own.reads).toBe(0)
    await end(installation, stop)
    const ended = looks()
    await delay(50)
    expect(looks()).toBe(ended)
  })
})

describe('a download', () => {
  it('brings only the plugin of a newer WASD Engine for a build that is there, once the user accepted Epic\'s license in an earlier run', async () => {
    const own = installer({ state: 'downloadable', pluginOnly: true })
    own.failure = new Error('The network is gone.')
    const { installation, data } = await computer(own)
    await acceptLicense(data)
    expect(await installation.view()).toEqual({ state: 'downloadable', pluginOnly: true })
    await expect(installation.require(going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE', message: 'The network is gone. WASD Engine\'s build of Unreal Engine runs no games until this download of its plugin succeeds.',
    })
    own.failure = undefined
    expect(await installation.require(going)).toEqual(READY)
    expect(own.installs).toEqual(Array.from({ length: 2 }, () => ({ source: SOURCE_DIGITS, build: false })))
  })

  it('that failed is told until the next attempt', async () => {
    const own = installer()
    own.failure = new Error('The network is gone.')
    const made = await computer(own)
    const failed = { state: 'failed', message: 'The network is gone.' }
    expect(await accept(made)).toEqual(failed)
    expect(await made.installation.view()).toEqual(failed)
    own.failure = undefined
    expect(await made.installation.install(going)).toEqual(READY)
  })

  it('whose server has a wrong file starts again only when the user asks, which agents are told', async () => {
    const own = installer()
    own.failure = new WrongBuildError('Unreal Engine has 5 bytes instead of 8.')
    const made = await computer(own)
    const { installation } = made
    const failed = { state: 'failed', message: own.failure.message, wrongFile: true }
    expect(await accept(made)).toEqual(failed)
    expect(await installation.view()).toEqual(failed)
    await expect(installation.require(going)).rejects.toThrow(own.failure.message)
    expect(await installation.install(going)).toEqual(failed)
    expect(own.installs).toHaveLength(1)
    expect(await installation.install(going, true)).toEqual(failed)
    expect(own.installs).toHaveLength(2)
    own.failure = undefined
    expect(await installation.install(going, true)).toEqual(READY)
  })

  it('goes on when a caller stops waiting, and is one for all who ask', async () => {
    const own = installer()
    const downloaded = Promise.withResolvers<undefined>()
    own.downloaded = downloaded.promise
    const made = await computer(own)
    const { installation } = made
    const caller = new AbortController()
    const waiting = accept(made, caller.signal)
    const progress = { state: 'installing', phase: 'downloading', receivedBytes: 0, totalBytes: 100 }
    await until(() => JSON.stringify(installation.latest()) === JSON.stringify(progress))
    caller.abort(new Error('enough'))
    await expect(waiting).rejects.toThrow('enough')
    // Neither a view nor a look for the engine waits for it.
    expect(await installation.view()).toEqual(progress)
    expect(await installation.engine()).toBeUndefined()
    const joined = [installation.require(going), installation.install(going, true)]
    downloaded.resolve(undefined)
    expect(await Promise.all(joined)).toEqual([READY, READY])
    expect(own.installs).toHaveLength(1)
  })

  it('ends with the plugin, without a new status', async () => {
    const own = installer()
    own.downloaded = new Promise(() => {})
    const made = await computer(own)
    const waiting = accept(made)
    await until(() => made.states.length === 2)
    await made.installation.dispose()
    expect(await waiting).toEqual({ state: 'failed', message: 'The Unreal plugin stopped.' })
    expect(made.states).toHaveLength(2)
  })

  it('gives way to the build that another Host installed, while it goes on and once it failed', async () => {
    for (const ends of ['later', 'first'] as const) {
      const own = installer()
      const downloaded = Promise.withResolvers<undefined>()
      own.downloaded = downloaded.promise
      const made = await computer(own)
      const { installation } = made
      const accepted = accept(made)
      await until(() => installation.latest().state === 'installing')
      if (ends === 'first') {
        downloaded.reject(new Error('The network is gone.'))
        expect(await accepted).toEqual({ state: 'failed', message: 'The network is gone.' })
      }
      own.found = INSTALLED
      expect(await installation.require(going)).toEqual(READY)
      if (ends === 'later') {
        downloaded.reject(new Error('The network is gone.'))
        expect(await accepted).toEqual(READY)
      }
      expect(await installation.view()).toEqual(READY)
      expect(own.installs).toHaveLength(1)
    }
  })

  it('succeeds although a watcher fails as it ends', async () => {
    const made = await computer(installer())
    made.installation.watch(() => { if (made.installation.latest().state === 'ready') throw new Error('The watcher broke.') })
    expect(await accept(made)).toEqual(READY)
    // An unhandled rejection would fail the spec.
    await delay(20)
  })
})

describe('a look at the installation', () => {
  it('that fails says why, until a look works', async () => {
    const own = installer()
    own.unseen = new Error('EACCES: permission denied')
    const { installation } = await computer(own)
    const failed = { state: 'failed', message: 'WASD Engine could not look for Unreal Engine: EACCES: permission denied' }
    expect(await installation.view()).toEqual(failed)
    expect(await installation.install(going)).toEqual(failed)
    await expect(installation.require(going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: failed.message })
    delete own.unseen
    expect(await installation.view()).toMatchObject({ state: 'missing', needs: 'agreement' })
  })

  it('reads the plugin\'s source again after it could not', async () => {
    const pluginSource = join(await scratch(), 'plugin')
    const { installation } = await computer(installer(), { pluginSource })
    expect(await installation.view()).toMatchObject({ state: 'failed', message: expect.stringContaining('could not look for Unreal Engine: ENOENT') as string })
    await writeFiles(pluginSource, { 'WasdEngine.uplugin': '{}' })
    expect(await installation.view()).toMatchObject({ state: 'missing', needs: 'agreement' })
  })

  it('says why a build is not complete', async () => {
    const { installation } = await computer(installer({ state: 'failed', message: 'No plugin.' }))
    expect(await installation.view()).toEqual({ state: 'failed', message: 'No plugin.' })
  })

  it('that began later counts when an earlier one ends after it', async () => {
    const own = installer()
    const { installation, data } = await computer(own)
    await acceptLicense(data)
    const { find } = own
    const slow = Promise.withResolvers<OwnBuildFound>()
    own.find = () => slow.promise
    const earlier = installation.view()
    own.find = find
    own.found = INSTALLED
    expect(await installation.view()).toEqual(READY)
    slow.resolve({ state: 'downloadable' })
    expect(await earlier).toEqual(READY)
  })
})

describe('a build that runs', () => {
  it('counts as used with its plugin, which keeps another copy of the app from deleting them for a day', async () => {
    const root = join(await scratch(), 'engine', '5.9.0-wasd.2')
    const build = buildAt(root)
    const plugin = join(build.plugin, '..')
    await writeFiles(plugin, { 'WasdEngine.uplugin': '{}' })
    const { installation, data } = await computer(installer({ state: 'installed', ...build }))
    await acceptLicense(data)
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    for (const folder of [plugin, root]) {
      await utimes(folder, before, before)
      expect(await isUnused(folder)).toBe(true)
    }
    await installation.require(going)
    for (const folder of [plugin, root]) expect(await isUnused(folder)).toBe(false)
  })
})

describe('the add-ons for games of other systems', () => {
  it('download once for all who ask for one, also when one of them stops waiting, and again after a failure', async () => {
    const own = installer(INSTALLED)
    const { installation } = await computer(own)
    const impatient = new AbortController()
    const stopped = installation.requireTarget('windows', impatient.signal)
    const waits = installation.requireTarget('windows', going)
    impatient.abort(new Error('The user pressed Stop.'))
    await expect(stopped).rejects.toThrow('The user pressed Stop.')
    expect(own.targets).toHaveLength(1)
    own.targets[0]!.done.resolve(WINDOWS_ADD_ON)
    expect(await waits).toBe(WINDOWS_ADD_ON)
    const failed = installation.requireTarget('windows', going)
    own.targets[1]!.done.reject(new Error('The network is gone.'))
    await expect(failed).rejects.toThrow('The network is gone.')
    const again = installation.requireTarget('windows', going)
    own.targets[2]!.done.resolve(WINDOWS_ADD_ON)
    expect(await again).toBe(WINDOWS_ADD_ON)
    expect(await installation.targetUnavailable('windows', going)).toBeUndefined()
    expect(await installation.targetUnavailable('web', going)).toBe('No add-on for web.')
  })

  it('that an installed build lacks download once in a run, and only for a user who builds games with Unreal', async () => {
    const own = installer(INSTALLED)
    own.missing = () => Promise.resolve(['windows', 'web'])
    let wanted = true
    const { installation, data } = await computer(own, { wanted: () => wanted })
    // Nothing downloads before the user accepted Epic's license.
    expect(await installation.view()).toMatchObject({ state: 'missing', needs: 'agreement' })
    await acceptLicense(data)
    wanted = false
    expect(await installation.view()).toEqual(READY)
    expect(own.looks).toBe(0)
    wanted = true
    // The build is ready meanwhile, and an export that needs one of them joins its download.
    expect(await installation.view()).toEqual(READY)
    await until(() => own.targets.length === 2)
    expect(own.targets.map(({ platform }) => platform)).toEqual(['windows', 'web'])
    const exporting = installation.requireTarget('web', going)
    own.targets[0]!.done.reject(new Error('The network is gone.'))
    own.targets[1]!.done.resolve(WINDOWS_ADD_ON)
    expect(await exporting).toBe(WINDOWS_ADD_ON)
    expect(await installation.install(going)).toEqual(READY)
    expect([own.looks, own.targets.length]).toEqual([1, 2])
  })

  it('leave the build ready when nobody can tell which are missing', async () => {
    const own = installer(INSTALLED)
    own.missing = () => Promise.reject(new Error('The disk is gone.'))
    const { installation, data } = await computer(own, { wanted: () => true })
    await acceptLicense(data)
    expect(await installation.install(going)).toEqual(READY)
    await installation.dispose()
    expect(installation.latest()).toEqual(READY)
  })

  it('stop downloading with the plugin', async () => {
    const own = installer(INSTALLED)
    const { installation } = await computer(own)
    const refused = expect(installation.requireTarget('windows', going)).rejects.toThrow('The Unreal plugin stopped.')
    await installation.dispose()
    await refused
    expect(own.targets[0]!.signal.aborted).toBe(true)
  })
})

describe('statusMessage', () => {
  it('tells what to do in each state', () => {
    expect(statusMessage({ state: 'unsupported' })).toBe(NO_BUILD)
    expect(statusMessage({ state: 'unsupported', off: true })).toBe(DOWNLOADS_OFF)
    expect(statusMessage({ state: 'missing', needs: 'agreement' })).toBe('Before WASD Engine runs Unreal Engine, the user accepts Epic\'s license for WASD Engine\'s own build '
      + 'of it in Settings › General, under Game engines. Only the user can accept it. WASD Engine runs no other Unreal Engine, also none that the user installed from '
      + 'Epic Games.')
    expect(statusMessage({ state: 'downloadable' })).toBe('WASD Engine is about to download Unreal Engine; try again in a few minutes.')
    expect(statusMessage({ state: 'installing', phase: 'downloading', receivedBytes: 1, totalBytes: 2 })).toBe('WASD Engine is still downloading Unreal Engine; try again in a few minutes.')
    expect(statusMessage({ state: 'installing', phase: 'extracting' })).toBe('WASD Engine is still unpacking Unreal Engine; try again in a minute.')
    expect(statusMessage({ state: 'failed', message: 'why' })).toBe('why')
  })
})
