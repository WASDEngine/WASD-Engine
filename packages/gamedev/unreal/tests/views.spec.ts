/**
 * The choice of engines shows Epic's license for WASD Engine's own build before and after it is installed, with the
 * download's size and progress, also as an offer beside an engine from Epic Games; the Game tab shows what keeps a game
 * from starting.
 */
import { describe, expect, it } from 'vitest'
import type { UnrealEngine } from '../src/engine.ts'
import type { OwnBuildStatus } from '../src/installation.ts'
import { EPIC_TERMS } from '../src/own-build.ts'
import { engineView, runtimeView } from '../src/views.ts'
import { CREATOR_FILES } from './creator-files.ts'
import { fakePlatform } from './fake-unreal.ts'
import { scratch, writeFiles } from './scratch.ts'

const ENGINE: UnrealEngine = { platform: fakePlatform('mac', '/'), root: '/e', version: '5.9.0', build: '1' }
const OWN: UnrealEngine = {
  ...ENGINE,
  own: { release: '5.9.0-wasd.1', plugins: new Set(), runtimePlugins: new Set(), gamePlugins: new Set(), shaderPlugins: [], developerDirs: { Libraries: '', Source: '' } },
}

describe('the views of the installation', () => {
  it('shows Epic\'s license with WASD Engine\'s own build alone', async () => {
    expect(await engineView({ state: 'ready', engine: ENGINE, plugin: '/p' }, '5.9')).toEqual({ id: 'unreal', version: '5.9.0', state: 'ready', metaHumanCoreData: 'missing' })
    expect(await engineView({ state: 'ready', engine: OWN, plugin: '/p' }, '5.9')).toEqual({ id: 'unreal', version: '5.9.0', state: 'ready', metaHumanCoreData: 'missing', terms: EPIC_TERMS })
    expect(await engineView({ state: 'missing', needs: 'agreement' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing', needs: 'agreement', metaHumanCoreData: 'included', terms: EPIC_TERMS })
    expect(await engineView({ state: 'missing', needs: 'agreement', bytes: 4e9 }, '5.9')).toMatchObject({ terms: EPIC_TERMS, downloadBytes: 4e9 })
    // A build that is there downloads none of Creator's data, which an older one may lack.
    expect(await engineView({ state: 'missing', needs: 'agreement', installed: true }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing', needs: 'agreement', terms: EPIC_TERMS })
    expect(await engineView({ state: 'missing', needs: 'xcode' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing', needs: 'xcode' })
  })

  it('detects Core Data added through the Launcher without blocking Unreal or requesting a managed download', async () => {
    const root = await scratch()
    const status = { state: 'ready', engine: { ...ENGINE, root }, plugin: '/p' } as const
    expect(await engineView(status, '5.9')).toMatchObject({ state: 'ready', metaHumanCoreData: 'missing' })
    await writeFiles(root, CREATOR_FILES)
    expect(await engineView(status, '5.9')).toEqual({ id: 'unreal', version: '5.9.0', state: 'ready', metaHumanCoreData: 'included' })
  })

  it('shows an installation on its way as missing or installing, with its progress', async () => {
    expect(await engineView({ state: 'downloadable' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing' })
    expect(await engineView({ state: 'uncompiled', engine: ENGINE }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing' })
    expect(await engineView({ state: 'installing', phase: 'downloading', receivedBytes: 1, totalBytes: 2 }, '5.9')).toEqual({
      id: 'unreal', version: '5.9', state: 'installing', progress: { phase: 'downloading', receivedBytes: 1, totalBytes: 2 },
    })
    expect(await engineView({ state: 'failed', message: 'why' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'failed', message: 'why' })
    expect(await engineView({ state: 'failed', message: 'why', wrongFile: true }, '5.9')).toMatchObject({ state: 'failed', wrongFile: true })
    expect(await engineView({ state: 'unsupported' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'unsupported' })
  })

  it('offers WASD Engine\'s own build beside an engine from Epic Games', async () => {
    const status = { state: 'ready', engine: ENGINE, plugin: '/p' } as const
    const view = { id: 'unreal', version: '5.9.0', state: 'ready', metaHumanCoreData: 'missing' }
    const offer = async (ownBuild: OwnBuildStatus): Promise<unknown> => await engineView({ ...status, ownBuild }, '5.9')
    expect(await offer({ state: 'missing', needs: 'agreement', bytes: 4e9 })).toEqual({ ...view, ownBuild: { state: 'missing', terms: EPIC_TERMS, downloadBytes: 4e9 } })
    expect(await offer({ state: 'missing', needs: 'agreement', installed: true })).toEqual({ ...view, ownBuild: { state: 'missing', terms: EPIC_TERMS } })
    expect(await offer({ state: 'downloadable' })).toEqual({ ...view, ownBuild: { state: 'missing', terms: EPIC_TERMS } })
    expect(await offer({ state: 'installing', phase: 'downloading', receivedBytes: 1, totalBytes: 2 })).toEqual({
      ...view, ownBuild: { state: 'installing', terms: EPIC_TERMS, progress: { phase: 'downloading', receivedBytes: 1, totalBytes: 2 } },
    })
    expect(await offer({ state: 'failed', message: 'why', wrongFile: true })).toEqual({
      ...view, ownBuild: { state: 'failed', terms: EPIC_TERMS, message: 'why', wrongFile: true },
    })
    const ownBuild = { state: 'missing', terms: EPIC_TERMS }
    const missing = { state: 'missing', needs: 'agreement' } as const
    expect(await engineView({ state: 'uncompiled', engine: ENGINE, ownBuild: missing }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing', ownBuild })
    expect(await engineView({ state: 'installing', phase: 'preparing', ownBuild: missing }, '5.9')).toEqual({
      id: 'unreal', version: '5.9', state: 'installing', progress: { phase: 'preparing' }, ownBuild,
    })
    expect(await engineView({ state: 'failed', message: 'why', ownBuild: missing }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'failed', message: 'why', ownBuild })
  })

  it('tells the Game tab what keeps a game from starting', () => {
    expect(runtimeView({ state: 'ready', engine: OWN, plugin: '/p' }, '5.9')).toEqual({ kind: 'unreal', state: 'ready', version: '5.9.0', windowless: true, commandModifier: 'meta' })
    expect(runtimeView({ state: 'downloadable' }, '5.9')).toMatchObject({ kind: 'unreal', state: 'missing', message: expect.stringContaining('about to download') as string })
    expect(runtimeView({ state: 'missing', needs: 'agreement' }, '5.9')).toMatchObject({ state: 'missing', message: expect.stringContaining('Epic\'s license') as string })
    expect(runtimeView({ state: 'installing', phase: 'extracting' }, '5.9')).toMatchObject({ state: 'installing' })
    expect(runtimeView({ state: 'failed', message: 'why' }, '5.9')).toEqual({ kind: 'unreal', state: 'failed', message: 'why' })
    expect(runtimeView({ state: 'failed', message: 'why', wrongFile: true }, '5.9')).toEqual({ kind: 'unreal', state: 'failed', message: 'why', wrongFile: true })
    // Only the choice of engines offers the own build.
    expect(runtimeView({ state: 'failed', message: 'why', ownBuild: { state: 'missing', needs: 'agreement' } }, '5.9')).toEqual({ kind: 'unreal', state: 'failed', message: 'why' })
  })
})
