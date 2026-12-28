/** A composition whose computer has a stand-in for WASD Engine's own build of Unreal Engine, for the specs of the tools. */
import { join } from 'node:path'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import sharp from 'sharp'
import { onTestFinished } from 'vitest'
import { callTool, compose, type Composition, type CompositionOptions } from './composition.ts'
import { acceptLicense, COMPUTERS, type FakeSystem } from './fake-build.ts'
import { fakeToolsRuntime, installFakeUnreal, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { scratch } from './scratch.ts'
import { installFrom, network } from './test-release.ts'

/** The composition and its stand-in engine. */
export interface Studio extends FakeUnreal, Composition {
  /** Call a tool as the Session's Agent. */
  call(name: string, args?: Record<string, unknown>): Promise<ToolExecutionResult>
  /** The requests of a kind that games or editors received, in order. */
  requests(type: string): Promise<readonly Readonly<Record<string, unknown>>[]>
}

/** A studio's options besides its folder. */
export interface StudioOptions extends Partial<CompositionOptions> {
  /** The system of the stand-ins, and of the computer unless `computer` is another one. Default: a Mac. */
  readonly system?: FakeSystem
  /** Whether the user accepted Epic's license, without which WASD Engine runs no build. Default: true. */
  readonly accepted?: boolean
}

/**
 * Compose the services, the plugins, and a stand-in engine in a folder of the running test. Nothing reaches the network.
 * @param fake - how the stand-in behaves.
 * @param options - the computer, the license, and the composition's options.
 * @returns the composition, which the test's end disposes.
 */
export async function studio(fake: FakeUnrealConfig = {}, { system = 'mac', accepted = true, ...options }: StudioOptions = {}): Promise<Studio> {
  const folder = await scratch()
  const { dataRoot = join(folder, 'unreal') } = options.config ?? {}
  const unreal = await installFakeUnreal(folder, fake, system, dataRoot)
  if (accepted) await acceptLicense(dataRoot)
  installFrom(network(new Map()))
  await sharp({ create: { width: 64, height: 36, channels: 3, background: '#ff0000' } }).jpeg().toFile(join(folder, 'picture.jpg'))
  const composition = await compose({
    computer: COMPUTERS[system],
    ...options,
    root: folder,
    runtime: fakeToolsRuntime(folder),
    config: { stopGraceMs: 1000, ...options.config },
  })
  onTestFinished(() => composition.cleanup())
  return {
    ...unreal,
    ...composition,
    call: (name, args) => callTool(composition, name, args),
    requests: async type => (await unreal.records()).flatMap(({ request }) => request?.type === type ? [request] : []),
  }
}
