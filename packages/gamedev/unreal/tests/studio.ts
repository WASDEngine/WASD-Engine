/** A composition whose computer has a stand-in Unreal Engine, for the specs of the tools. */
import { join } from 'node:path'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import sharp from 'sharp'
import { onTestFinished, vi } from 'vitest'
import { callTool, compose, type Composition, type CompositionOptions } from './composition.ts'
import { fakeToolsRuntime, installFakeUnreal, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { scratch } from './scratch.ts'

/** The composition and its stand-in engine. */
export interface Studio extends FakeUnreal, Composition {
  /** Call a tool as the Session's Agent. */
  call(name: string, args?: Record<string, unknown>): Promise<ToolExecutionResult>
  /** The requests of a kind that games or editors received, in order. */
  requests(type: string): Promise<readonly Readonly<Record<string, unknown>>[]>
}

/** A studio's options besides its folder. */
export interface StudioOptions extends Partial<CompositionOptions> {
  /** The computer's processor. Default: Apple silicon, the only one that the plugin supports. */
  readonly arch?: 'arm64' | 'x64'
  /** The folder in which the plugin looks for the engine, beside the stand-in's. Default: the stand-in's own. */
  readonly engineFolder?: string
}

/**
 * Let the plugin see a Mac for the running test.
 * @param arch - the processor.
 */
export function onMac(arch: string): void {
  for (const [name, value] of [['platform', 'darwin'], ['arch', arch]] as const) {
    const own = vi.spyOn(process, name, 'get').mockReturnValue(value as never)
    onTestFinished(() => { own.mockRestore() })
  }
}

/**
 * Compose the services, the plugins, and a stand-in engine in a folder of the running test.
 * @param fake - how the stand-in behaves.
 * @param options - the computer and the composition's options.
 * @returns the composition, which the test's end disposes.
 */
export async function studio(fake: FakeUnrealConfig = {}, { arch = 'arm64', engineFolder, ...options }: StudioOptions = {}): Promise<Studio> {
  onMac(arch)
  const folder = await scratch()
  const unreal = await installFakeUnreal(folder, fake)
  await sharp({ create: { width: 64, height: 36, channels: 3, background: '#ff0000' } }).jpeg().toFile(join(folder, 'picture.jpg'))
  const composition = await compose({
    ...options,
    root: folder,
    runtime: fakeToolsRuntime(folder),
    config: {
      engineRoot: engineFolder === undefined ? unreal.engine.root : join(folder, engineFolder),
      stopGraceMs: 1000,
      ...options.config,
    },
  })
  onTestFinished(() => composition.cleanup())
  return {
    ...unreal,
    ...composition,
    call: (name, args) => callTool(composition, name, args),
    requests: async type => (await unreal.records()).flatMap(({ request }) => request?.type === type ? [request] : []),
  }
}
