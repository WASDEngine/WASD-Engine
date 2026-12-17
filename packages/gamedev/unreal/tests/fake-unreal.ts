/** A computer with stand-ins for Unreal Engine and Apple's developer tools, for the specs that start programs. */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { onTestFinished } from 'vitest'
import type { CommandHost } from '../src/command.ts'
import type { UnrealEngine } from '../src/engine.ts'
import { writeTemplates } from './fake-templates.ts'
import { writeFiles } from './scratch.ts'

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-unreal.mjs', import.meta.url))

/** One log entry, as the plugin in an Unreal process sends it. */
export interface FakeLogEntry {
  readonly level: string
  readonly message: string
}

/** What a command that builds something does. */
export interface FakeBuild {
  readonly stdout?: string
  readonly delayMs?: number
  readonly exitCode?: number
  /** Whether a build that succeeds writes its files. */
  readonly makes?: boolean
}

/** The replies to Python code and console commands, by a part of their text. */
export type FakeCode = Readonly<Record<string, { readonly value?: unknown; readonly output?: readonly string[]; readonly error?: string }>>

/** How the stand-ins behave; tests/fixtures/fake-unreal.mjs describes each section. */
export interface FakeUnrealConfig {
  readonly xcode?: string
  readonly metal?: 'there' | 'downloads' | 'missing'
  readonly plugin?: FakeBuild
  readonly build?: FakeBuild
  readonly package?: FakeBuild
  readonly game?: {
    readonly stdout?: string
    readonly exitBeforeHello?: number
    readonly scene?: string
    readonly logs?: readonly FakeLogEntry[]
    readonly logsOn?: Readonly<Record<string, readonly FakeLogEntry[]>>
    readonly refuses?: Readonly<Record<string, string>>
    readonly exitOn?: string
    readonly silentOn?: string
    readonly late?: boolean
    readonly code?: FakeCode
  }
  readonly editor?: {
    readonly stdout?: string
    readonly exitBeforeHello?: number
    readonly neverReady?: boolean
    readonly ignoresQuit?: boolean
    readonly closeOn?: string
    readonly silentOn?: string
    readonly logs?: readonly FakeLogEntry[]
    readonly toolsets?: readonly object[]
    readonly tools?: Readonly<Record<string, { readonly value?: unknown; readonly error?: string; readonly delayMs?: number }>>
    readonly code?: FakeCode
  }
}

/** What a stand-in recorded: a start, or a request to a game or an editor. */
export interface FakeRecord {
  readonly program?: string
  readonly args?: readonly string[]
  readonly game?: string
  readonly editor?: string
  readonly request?: Readonly<Record<string, unknown>>
}

/** The stand-ins of one spec. */
export interface FakeUnreal {
  /** The folder that holds everything of the spec. */
  readonly folder: string
  /** The installed engine. */
  readonly engine: UnrealEngine
  /** Change how the stand-ins behave. */
  readonly configure: (config: FakeUnrealConfig) => Promise<void>
  /** Everything they recorded. */
  readonly records: () => Promise<readonly FakeRecord[]>
  /** The programs that started, in order. */
  readonly programs: () => Promise<readonly string[]>
}

async function writeProgram(path: string, folder: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `#!/bin/sh\nexec '${process.execPath}' '${FIXTURE}' '${basename(path)}' '${folder}' "$@"\n`)
  await chmod(path, 0o755)
}

/**
 * Install the stand-ins.
 * @param folder - the spec's own folder.
 * @param config - how they behave.
 * @returns the stand-ins; `<folder>/UE_5.9` is the engine.
 */
export async function installFakeUnreal(folder: string, config: FakeUnrealConfig = {}): Promise<FakeUnreal> {
  const root = join(folder, 'UE_5.9')
  const programs = join(root, 'Engine')
  for (const path of ['Binaries/Mac/UnrealEditor-Cmd', 'Build/BatchFiles/RunUAT.sh', 'Build/BatchFiles/Mac/Build.sh']) await writeProgram(join(programs, path), folder)
  for (const name of ['xcode-select', 'xcrun', 'xcodebuild']) await writeProgram(join(folder, 'bin', name), folder)
  await writeFiles(programs, { 'Binaries/Mac/UnrealEditor.version': JSON.stringify({ MajorVersion: 5, MinorVersion: 9, PatchVersion: 0, BuildId: '61469031' }) })
  await writeTemplates(root)
  const xcode = join(folder, 'Xcode.app', 'Contents', 'Developer')
  await mkdir(xcode, { recursive: true })
  const configure = async (next: FakeUnrealConfig): Promise<void> => { await writeFile(join(folder, 'fake.json'), JSON.stringify({ xcode, ...next })) }
  await configure(config)
  const records = async (): Promise<readonly FakeRecord[]> => {
    const text = await readFile(join(folder, 'fake.log'), 'utf8').catch(() => '')
    return text.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as FakeRecord)
  }
  return {
    folder,
    engine: { root, version: '5.9.0', build: '61469031' },
    configure,
    records,
    programs: async () => (await records()).flatMap(({ program }) => program === undefined ? [] : [program]),
  }
}

/**
 * The local subprocess service of a computer whose developer tools are stand-ins.
 * @param folder - the spec's folder, whose `bin` holds them.
 * @returns the service's class.
 */
export function fakeToolsRuntime(folder: string): typeof LocalSubprocessRuntime {
  return class extends LocalSubprocessRuntime {
    override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const [program = '', ...args] = spec.argv
      return super.spawn(program.startsWith('/usr/bin/x') ? { ...spec, argv: [join(folder, 'bin', basename(program)), ...args] } : spec)
    }
  }
}

/**
 * Start the subprocess service of such a computer for the running test.
 * @param folder - the spec's folder.
 * @returns the service with limits for a spec.
 */
export async function fakeCommands(folder: string): Promise<CommandHost> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(fakeToolsRuntime(folder))
  return { subprocess: ctx.subprocess, graceMs: 500, outputBytes: 64 * 1024 }
}
