/**
 * How the choice of engines and the Game tab show the installation of Unreal Engine. WASD Engine's own build shows
 * Epic's license, which the user accepts before it downloads, and stays shown once it is installed.
 * @module @deepseek-ai/dsh-unreal/src/views
 */
import type { GameEngineView } from '@deepseek-ai/dsh-game-engines/types'
import type { GodotRuntimeView } from '@deepseek-ai/dsh-godot'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { creatorStatus } from './creator.ts'
import { statusMessage, type UnrealStatus } from './installation.ts'
import { EPIC_TERMS } from './own-build.ts'

/**
 * Show the installation in the choice of engines.
 * @param status - the installation.
 * @param version - the Unreal Engine release, `major.minor`.
 * @returns the engine's view.
 */
export async function engineView(status: UnrealStatus, version: string): Promise<GameEngineView> {
  const view = { id: 'unreal', version } as const
  switch (status.state) {
    case 'ready': {
      const metaHumanCoreData = await creatorStatus(status.engine) === 'included' ? 'included' : 'missing'
      return { ...view, state: 'ready', version: status.engine.version, metaHumanCoreData, ...status.engine.own === undefined ? {} : { terms: EPIC_TERMS } }
    }
    case 'missing':
      if (status.needs !== 'agreement') return { ...view, state: 'missing', needs: status.needs }
      return {
        ...view, state: 'missing', needs: 'agreement', terms: EPIC_TERMS,
        ...status.bytes === undefined ? {} : { downloadBytes: status.bytes },
        // Every build that WASD Engine publishes holds the data; one that is there may be older.
        ...status.installed === true ? {} : { metaHumanCoreData: 'included' },
      }
    case 'uncompiled':
    case 'downloadable':
      return { ...view, state: 'missing' }
    case 'installing': {
      const { state: _installing, ...progress } = status
      return { ...view, state: 'installing', progress }
    }
    case 'failed': return { ...view, ...status }
    case 'unsupported': return { ...view, state: 'unsupported' }
    /* v8 ignore next -- closed UnrealStatus union exhaustiveness guard */
    default: return assertNever(status, 'UnrealStatus')
  }
}

/**
 * Show the installation in the Game tab.
 * @param status - the installation.
 * @param version - the Unreal Engine release, `major.minor`.
 * @returns the runtime's view, with what keeps a game from starting.
 */
export function runtimeView(status: UnrealStatus, version: string): GodotRuntimeView {
  if (status.state === 'ready') {
    const { version: installed, platform } = status.engine
    return { kind: 'unreal', state: 'ready', version: installed, windowless: true, commandModifier: platform.commandModifier }
  }
  if (status.state === 'failed') return { kind: 'unreal', ...status }
  const message = statusMessage(status, version)
  return { kind: 'unreal', state: status.state === 'uncompiled' || status.state === 'downloadable' ? 'missing' : status.state, message }
}
