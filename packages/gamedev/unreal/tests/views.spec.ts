/**
 * The choice of engines shows Epic's license for WASD Engine's own build before and after it is installed, with the
 * download's size and progress; the Game tab shows what keeps a game from starting.
 */
import { describe, expect, it } from 'vitest'
import { EPIC_TERMS } from '../src/own-build.ts'
import { engineView, runtimeView } from '../src/views.ts'
import { CREATOR_FILES } from './creator-files.ts'
import { fakeEngine } from './fake-build.ts'
import { scratch, writeFiles } from './scratch.ts'

const READY = { state: 'ready', engine: fakeEngine('mac', '/build'), plugin: '/p' } as const

describe('the views of the installation', () => {
  it('shows Epic\'s license before the user accepts it and with the installed build', async () => {
    expect(await engineView(READY, '5.9')).toEqual({ id: 'unreal', version: '5.9.0', state: 'ready', metaHumanCoreData: 'missing', terms: EPIC_TERMS })
    expect(await engineView({ state: 'missing', needs: 'agreement' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing', needs: 'agreement', metaHumanCoreData: 'included', terms: EPIC_TERMS })
    expect(await engineView({ state: 'missing', needs: 'agreement', bytes: 4e9 }, '5.9')).toMatchObject({ terms: EPIC_TERMS, downloadBytes: 4e9 })
    // A build that is there downloads none of Creator's data, which an older one may lack.
    expect(await engineView({ state: 'missing', needs: 'agreement', installed: true }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing', needs: 'agreement', terms: EPIC_TERMS })
  })

  it('says whether the installed build holds MetaHuman Creator\'s data, which an older one may lack', async () => {
    const root = await scratch()
    const status = { ...READY, engine: fakeEngine('mac', root) }
    expect(await engineView(status, '5.9')).toMatchObject({ state: 'ready', metaHumanCoreData: 'missing' })
    await writeFiles(root, CREATOR_FILES)
    expect(await engineView(status, '5.9')).toMatchObject({ state: 'ready', metaHumanCoreData: 'included' })
  })

  it('shows an installation on its way as missing or installing, with its progress', async () => {
    expect(await engineView({ state: 'downloadable' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'missing' })
    expect(await engineView({ state: 'installing', phase: 'downloading', receivedBytes: 1, totalBytes: 2 }, '5.9')).toEqual({
      id: 'unreal', version: '5.9', state: 'installing', progress: { phase: 'downloading', receivedBytes: 1, totalBytes: 2 },
    })
    expect(await engineView({ state: 'failed', message: 'why' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'failed', message: 'why' })
    expect(await engineView({ state: 'failed', message: 'why', wrongFile: true }, '5.9')).toMatchObject({ state: 'failed', wrongFile: true })
    expect(await engineView({ state: 'unsupported' }, '5.9')).toEqual({ id: 'unreal', version: '5.9', state: 'unsupported' })
  })

  it('tells the Game tab what keeps a game from starting', () => {
    expect(runtimeView(READY)).toEqual({ kind: 'unreal', state: 'ready', version: '5.9.0', windowless: true, commandModifier: 'meta' })
    expect(runtimeView({ state: 'downloadable' })).toMatchObject({ kind: 'unreal', state: 'missing', message: expect.stringContaining('about to download') as string })
    expect(runtimeView({ state: 'missing', needs: 'agreement' })).toMatchObject({ state: 'missing', message: expect.stringContaining('Epic\'s license') as string })
    expect(runtimeView({ state: 'installing', phase: 'extracting' })).toMatchObject({ state: 'installing', message: expect.stringContaining('still unpacking') as string })
    expect(runtimeView({ state: 'failed', message: 'why' })).toEqual({ kind: 'unreal', state: 'failed', message: 'why' })
    expect(runtimeView({ state: 'failed', message: 'why', wrongFile: true })).toEqual({ kind: 'unreal', state: 'failed', message: 'why', wrongFile: true })
    expect(runtimeView({ state: 'unsupported' })).toMatchObject({ state: 'unsupported', message: expect.stringContaining('no build of Unreal Engine for this computer') as string })
  })
})
