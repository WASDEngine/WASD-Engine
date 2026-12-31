/**
 * A Mac or a Windows PC with a stand-in for WASD Engine's own build of Unreal Engine, for the specs that start programs.
 * Its programs are shell scripts, so both run on macOS and Linux.
 */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { onTestFinished, vi } from 'vitest'
import type { CommandHost } from '../src/command.ts'
import type { ReadyUnreal } from '../src/installation.ts'
import { writeBuild, type FakeSystem } from './fake-build.ts'
import { writeFiles } from './scratch.ts'
import { VERSION } from './test-release.ts'

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-unreal.mjs', import.meta.url))

/**
 * What Unreal's packaging tool logs of the exception that ends it, as `Log.WriteException` in Unreal's source writes it.
 * @param message - the message of the outermost exception, which the tool also prints.
 * @param details - the exceptions with their stack traces, the innermost first.
 * @returns the lines.
 */
export function loggedException(message: string, details: string): string {
  const line = '='.repeat(78)
  return [line, message, '(see /logs/Log.txt for full exception trace)', '', details, line].join('\n')
}

/** One log entry, as the plugin in an Unreal process sends it. */
export interface FakeLogEntry {
  readonly level: string
  readonly message: string
}

/** What a command that makes files does. */
export interface FakeWork {
  readonly stdout?: string
  /** What the packaging tool leaves in the folder for its logs, by the files' names. */
  readonly logs?: Readonly<Record<string, string>>
  readonly delayMs?: number
  readonly exitCode?: number
  /** Whether a command that succeeds writes its files. */
  readonly makes?: boolean
}

/** The replies to Python code and console commands, by a part of their text, with what each printed and logged. */
export type FakeCode = Readonly<Record<string, {
  /** The files that an editor writes as it begins, by their paths in the project, such as `Content/Rock.uasset`. */
  readonly writes?: Readonly<Record<string, string>>
  /** What an editor logs as it begins. */
  readonly logs?: readonly FakeLogEntry[]
  /** Whether an editor goes on with the code until {@link FakeUnreal.finishCode}. */
  readonly goesOn?: boolean
  readonly value?: unknown
  readonly output?: readonly string[]
  readonly logged?: readonly (readonly [category: string, line: string])[]
  readonly error?: string
}>>

/** How the stand-ins behave; tests/fixtures/fake-unreal.mjs describes each section. */
export interface FakeUnrealConfig {
  readonly package?: FakeWork
  readonly codesign?: FakeWork
  readonly signIn?: FakeWork
  readonly game?: {
    readonly stdout?: string
    readonly exitBeforeHello?: number
    /** Whether it says hello only at {@link FakeUnreal.sayHello}, as one whose project is large. */
    readonly helloWaits?: boolean
    readonly scene?: string
    readonly logs?: readonly FakeLogEntry[]
    readonly logsOn?: Readonly<Record<string, readonly FakeLogEntry[]>>
    readonly refuses?: Readonly<Record<string, string>>
    /** The type of the request at which it crashes, or a field that only such a request has. */
    readonly exitOn?: string
    /** The type of the request at which it logs a crash and then hangs, also once it is asked to end. */
    readonly hangOn?: string
    readonly silentOn?: string
    readonly paused?: boolean
    /** Whether waits and input reach their real-time limit, input before its last event. */
    readonly late?: boolean
    readonly code?: FakeCode
  }
  readonly editor?: {
    readonly stdout?: string
    readonly exitBeforeHello?: number
    readonly neverReady?: boolean
    /** Whether it says hello only at {@link FakeUnreal.sayHello}, as one that loads a large project for minutes. */
    readonly helloWaits?: boolean
    /** The project file that it opens in place of its own; '' for none. */
    readonly opens?: string
    /** Whether its hello names the project alone, without the project's file. */
    readonly namesOnly?: boolean
    readonly ignoresQuit?: boolean
    /** Whether it goes on after the signal to end (SIGTERM), as a busy editor may, until {@link FakeUnreal.endEditors}. */
    readonly ignoresTerm?: boolean
    readonly closeOn?: string
    readonly silentOn?: string
    readonly logs?: readonly FakeLogEntry[]
    readonly toolsets?: readonly object[]
    readonly tools?: Readonly<Record<string, { readonly value?: unknown; readonly error?: string; readonly delayMs?: number }>>
    readonly code?: FakeCode
  }
}

/** What a stand-in recorded: a start, a request to a game or an editor, or one of them that connected and waits to say hello. */
export interface FakeRecord {
  readonly program?: string
  readonly args?: readonly string[]
  /** What the packaging tool got from the environment that its own scripts would set. */
  readonly env?: Readonly<Record<string, string>>
  readonly game?: string
  readonly editor?: string
  readonly request?: Readonly<Record<string, unknown>>
  readonly connected?: boolean
}

/** The stand-ins of one spec: the installed build, WASD Engine's plugin in it, and how their programs behave. */
export interface FakeUnreal extends ReadyUnreal {
  /** The folder that holds everything of the spec. */
  readonly folder: string
  /** Change how the stand-ins behave. */
  readonly configure: (config: FakeUnrealConfig) => Promise<void>
  /** Everything they recorded. */
  readonly records: () => Promise<readonly FakeRecord[]>
  /** The programs that started, in order. */
  readonly programs: () => Promise<readonly string[]>
  /** End the editors that ignore the signal to end. */
  readonly endEditors: () => Promise<void>
  /** Let the games and editors that wait with it say hello. */
  readonly sayHello: () => Promise<void>
  /** Let the editors finish the code that they go on with. */
  readonly finishCode: () => Promise<void>
}

async function writeProgram(path: string, folder: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `#!/bin/sh\nexec '${process.execPath}' '${FIXTURE}' '${basename(path)}' '${folder}' "$@"\n`)
  await chmod(path, 0o755)
}

/** A computer that the plugin sees in place of the real one. */
export interface SeenComputer {
  readonly platform: string
  readonly arch: string
}

/**
 * Let the plugin see another computer until the running test ends, or until the result is called.
 * @param computer - the computer.
 * @returns a function that shows the real one again.
 */
export function onComputer({ platform, arch }: SeenComputer): () => void {
  const seen = [vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as never), vi.spyOn(process, 'arch', 'get').mockReturnValue(arch as never)]
  const leave = (): void => { for (const property of seen) property.mockRestore() }
  onTestFinished(leave)
  return leave
}

/**
 * Install the stand-ins.
 * @param folder - the spec's own folder.
 * @param config - how they behave.
 * @param system - the computer's system.
 * @param dataRoot - the plugin's data folder, below which the build lies where the plugin installs it.
 * @returns the stand-ins.
 */
export async function installFakeUnreal(
  folder: string, config: FakeUnrealConfig = {}, system: FakeSystem = 'mac', dataRoot = join(folder, 'unreal'),
): Promise<FakeUnreal> {
  const root = join(dataRoot, 'engine', VERSION)
  const ready = await writeBuild(system, root)
  const { name, editor, dotnet } = ready.engine.platform
  const binaries = join(root, 'Engine', 'Binaries')
  for (const path of [join(name, editor), join('ThirdParty', 'DotNet', '10.0.1', dotnet)]) await writeProgram(join(binaries, path), folder)
  // The folder of another release, which holds no .NET for this system.
  await writeFiles(binaries, { 'ThirdParty/DotNet/10.0.0/notes.txt': '' })
  if (system === 'mac') await writeProgram(join(folder, 'bin', 'codesign'), folder)
  const configure = async (next: FakeUnrealConfig): Promise<void> => { await writeFile(join(folder, 'fake.json'), JSON.stringify(next)) }
  await configure(config)
  const records = async (): Promise<readonly FakeRecord[]> => {
    const text = await readFile(join(folder, 'fake.log'), 'utf8').catch(() => '')
    return text.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as FakeRecord)
  }
  return {
    folder,
    ...ready,
    configure,
    records,
    programs: async () => (await records()).flatMap(({ program }) => program === undefined ? [] : [program]),
    endEditors: async () => { await writeFile(join(folder, 'fake.end'), '') },
    sayHello: async () => { await writeFile(join(folder, 'fake.hello'), '') },
    finishCode: async () => { await writeFile(join(folder, 'fake.finished'), '') },
  }
}

/**
 * The local subprocess service of a computer whose `codesign` is a stand-in.
 * @param folder - the spec's folder, whose `bin` holds it.
 * @returns the service's class.
 */
export function fakeToolsRuntime(folder: string): typeof LocalSubprocessRuntime {
  return class extends LocalSubprocessRuntime {
    override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const [program, ...args] = spec.argv
      return super.spawn(program === '/usr/bin/codesign' ? { ...spec, argv: [join(folder, 'bin', 'codesign'), ...args] } : spec)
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
