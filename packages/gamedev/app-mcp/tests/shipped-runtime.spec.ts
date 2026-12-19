/**
 * A runtime inside a plugin package: its folder, its record, and the real host's file reads; and one that a plugin
 * downloaded: its installation from the archive, and how it is found again.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import type { CommandArgv, CommandOptions, CommandResult } from '../src/setup-host.ts'
import {
  ShippedRuntimeFields, ShippedRuntimePath, findOnPath, findTar, installedRuntimeDirectory, installRuntimeArchive, moveIntoPlace,
  nodeRuntimeUnpackHost, nodeShippedRuntimeHost, readInstalledRuntime, readShippedRuntime, shippedRuntimeRoot,
} from '../src/shipped-runtime.ts'
import type { RuntimeKind, RuntimeUnpackHost, ShippedRuntimeHost } from '../src/shipped-runtime.ts'
import { temporaryDirectory } from './harness.ts'

const Record = z.object({ ...ShippedRuntimeFields, program: ShippedRuntimePath })
const invalid = (directory: string, reason: string): Error => new Error(`${directory}: ${reason}`)

/** A host on another machine that holds one file. */
function host(platform: NodeJS.Platform, arch: string, files: Readonly<Record<string, string>>): ShippedRuntimeHost {
  return {
    platform, arch, env: {}, homeDirectory: '/home/dev',
    isExecutable: async () => false, listDirectory: async () => [], makeDirectory: async () => {},
    readTextFile: async file => files[file],
  }
}

describe('shippedRuntimeRoot', () => {
  it('reads a package inside app.asar from app.asar.unpacked', () => {
    expect(shippedRuntimeRoot('/App/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-blender'))
      .toBe(join('/App/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-blender', 'runtime'))
    expect(shippedRuntimeRoot('/repo/packages/gamedev/blender')).toBe(join('/repo/packages/gamedev/blender', 'runtime'))
    expect(shippedRuntimeRoot('/repo/app.asarx/blender')).toBe(join('/repo/app.asarx/blender', 'runtime'))
  })
})

describe('readShippedRuntime', () => {
  const record = { format: 1, version: '5.2.3-wasd.1', platform: 'darwin', arch: 'arm64', program: 'python/bin/python3.13' }

  it('reads the record of this platform and resolves its paths', async () => {
    const files = { '/pkg/runtime/darwin-arm64/runtime.json': JSON.stringify(record) }
    const runtime = await readShippedRuntime('/pkg/runtime', host('darwin', 'arm64', files), Record, invalid)
    expect(runtime?.directory).toBe('/pkg/runtime/darwin-arm64')
    expect(runtime?.record).toEqual(record)
    expect(runtime?.resolve(record.program)).toBe('/pkg/runtime/darwin-arm64/python/bin/python3.13')
    const windows = { 'C:\\pkg\\runtime\\win32-x64\\runtime.json': JSON.stringify({ ...record, platform: 'win32', arch: 'x64', program: 'python/python.exe' }) }
    const shipped = await readShippedRuntime('C:\\pkg\\runtime', host('win32', 'x64', windows), Record, invalid)
    expect(shipped?.resolve('python/python.exe')).toBe('C:\\pkg\\runtime\\win32-x64\\python\\python.exe')
  })

  it('finds nothing without a record for this platform', async () => {
    const files = { '/pkg/runtime/darwin-arm64/runtime.json': JSON.stringify(record) }
    await expect(readShippedRuntime('/pkg/runtime', host('darwin', 'x64', files), Record, invalid)).resolves.toBeUndefined()
  })

  it('reports a record that is not JSON, does not match the schema, or describes another platform', async () => {
    const file = '/pkg/runtime/linux-x64/runtime.json'
    const cases: readonly (readonly [string, RegExp])[] = [
      ['{', /^\/pkg\/runtime\/linux-x64: \/pkg\/runtime\/linux-x64\/runtime\.json is not JSON$/u],
      [JSON.stringify({ ...record, platform: 'linux', arch: 'x64', format: 2 }), /is not a format 1 runtime record: .*format/su],
      [JSON.stringify({ ...record, platform: 'linux', arch: 'x64', program: '../python' }), /must be a relative path inside the runtime folder/u],
      [JSON.stringify({ ...record, platform: 'linux', arch: 'x64', program: 'python\\python.exe' }), /must be a relative path inside the runtime folder/u],
      [JSON.stringify(record), /its runtime\.json describes darwin-arm64$/u],
    ]
    for (const [text, message] of cases) {
      await expect(readShippedRuntime('/pkg/runtime', host('linux', 'x64', { [file]: text }), Record, invalid)).rejects.toThrow(message)
    }
  })
})

describe('nodeShippedRuntimeHost', () => {
  it('reads text files, and reads a missing one as undefined', async () => {
    const root = await temporaryDirectory('dsh-app-mcp-shipped-')
    const runtime = nodeShippedRuntimeHost()
    expect(runtime.arch).toBe(process.arch)
    expect(runtime.platform).toBe(process.platform)
    await mkdir(join(root, 'runtime'))
    await writeFile(join(root, 'runtime', 'runtime.json'), '{"format":1}')
    await expect(runtime.readTextFile(join(root, 'runtime', 'runtime.json'))).resolves.toBe('{"format":1}')
    await expect(runtime.readTextFile(join(root, 'missing.json'))).resolves.toBeUndefined()
    await expect(runtime.readTextFile(join(root, 'runtime'))).rejects.toMatchObject({ code: 'EISDIR' })
  })
})

describe('findOnPath and findTar', () => {
  it('finds a program on the absolute PATH entries, with .exe on Windows', async () => {
    const posix = { ...host('linux', 'x64', {}), env: { PATH: 'relative:/opt/a:/opt/b' }, isExecutable: async (file: string) => file === '/opt/b/tar' }
    await expect(findOnPath('tar', posix)).resolves.toBe('/opt/b/tar')
    await expect(findOnPath('uv', posix)).resolves.toBeUndefined()
    const windows = { ...host('win32', 'x64', {}), env: { Path: 'C:\\Tools;tools' }, isExecutable: async (file: string) => file === 'C:\\Tools\\uv.exe' }
    await expect(findOnPath('uv', windows)).resolves.toBe('C:\\Tools\\uv.exe')
    await expect(findOnPath('uv', { ...windows, env: {} })).resolves.toBeUndefined()
  })

  it('uses System32 tar.exe on Windows, and /usr/bin/tar then PATH elsewhere', async () => {
    const executables = new Set(['D:\\Win\\System32\\tar.exe', 'C:\\Windows\\System32\\tar.exe', '/usr/bin/tar', '/opt/tools/tar'])
    const isExecutable = async (file: string): Promise<boolean> => executables.has(file)
    await expect(findTar({ ...host('win32', 'x64', {}), env: { SystemRoot: 'D:\\Win' }, isExecutable })).resolves.toBe('D:\\Win\\System32\\tar.exe')
    await expect(findTar({ ...host('win32', 'x64', {}), env: { windir: 'C:\\Windows' }, isExecutable })).resolves.toBe('C:\\Windows\\System32\\tar.exe')
    await expect(findTar({ ...host('win32', 'x64', {}), env: {}, isExecutable })).resolves.toBe('C:\\Windows\\System32\\tar.exe')
    await expect(findTar({ ...host('win32', 'x64', {}), env: {}, isExecutable: async () => false })).resolves.toBeUndefined()
    await expect(findTar({ ...host('darwin', 'arm64', {}), env: { PATH: '/opt/tools' }, isExecutable })).resolves.toBe('/usr/bin/tar')
    executables.delete('/usr/bin/tar')
    await expect(findTar({ ...host('darwin', 'arm64', {}), env: { PATH: '/opt/tools' }, isExecutable })).resolves.toBe('/opt/tools/tar')
  })
})

/** The record of a runtime for Windows, its kind, and where it is installed. */
const RECORD = { format: 1, version: '5.3.1-wasd.1', platform: 'win32', arch: 'x64', program: 'bin/python3.13.exe' }
const KIND: RuntimeKind<z.infer<typeof Record>> = { version: '5.3.1-wasd.1', schema: Record, program: record => record.program }
const DATA = 'C:\\Users\\dev\\.wasdengine\\blender'
const ARCHIVE = `${DATA}\\downloads\\blender.tar.gz`
const RUNTIMES = `${DATA}\\runtime`
const INSTALLED = `${RUNTIMES}\\5.3.1-wasd.1`
const PROGRAM = `${INSTALLED}\\bin\\python3.13.exe`
const TAR = 'C:\\Windows\\System32\\tar.exe'
const FAILURES = {
  invalid: (archive: string, reason: string) => new Error(`invalid ${archive}: ${reason}`),
  moveFailed: (directory: string, cause: unknown) => new Error(`move ${directory}: ${(cause as Error).message}`),
}

/** A Windows host whose tar unpacks the given runtime.json and the program into its working folder. */
class FakeUnpackHost implements RuntimeUnpackHost {
  readonly platform: NodeJS.Platform = 'win32'
  readonly arch = 'x64'
  readonly env: NodeJS.ProcessEnv = { SystemRoot: 'C:\\Windows' }
  readonly homeDirectory = 'C:\\Users\\dev'
  readonly files = new Map<string, string>()
  readonly executables = new Set<string>([TAR])
  readonly commands: { argv: CommandArgv; options: CommandOptions }[] = []
  readonly made: string[] = []
  readonly renamed: [string, string][] = []
  readonly removed: string[] = []
  /** What the data root's runtime folder lists. */
  runtimeEntries: readonly string[] = []
  /** Paths whose removal fails, as Windows fails one that holds a file in use. */
  readonly busy = new Set<string>()

  constructor(
    private readonly unpack: (destination: string) => CommandResult = (destination) => {
      this.files.set(`${destination}\\runtime.json`, JSON.stringify({ ...RECORD, sha256: {} }))
      this.executables.add(`${destination}\\bin\\python3.13.exe`)
      return { exitCode: 0, signal: null, output: '' }
    },
    private readonly renaming: (from: string, to: string) => void = () => {},
  ) {}

  async isExecutable(file: string): Promise<boolean> { return this.executables.has(file) }
  async listDirectory(directory: string): Promise<readonly string[]> { return directory === RUNTIMES ? this.runtimeEntries : [] }

  async readTextFile(file: string): Promise<string | undefined> { return this.files.get(file) }
  async makeDirectory(directory: string): Promise<void> { this.made.push(directory) }
  async rename(from: string, to: string): Promise<void> {
    this.renaming(from, to)
    this.renamed.push([from, to])
    for (const [file, text] of [...this.files]) {
      if (!file.startsWith(`${from}\\`)) continue
      this.files.delete(file)
      this.files.set(to + file.slice(from.length), text)
    }
    for (const file of [...this.executables].filter(file => file.startsWith(`${from}\\`))) {
      this.executables.delete(file)
      this.executables.add(to + file.slice(from.length))
    }
  }

  async remove(target: string): Promise<void> {
    if (this.busy.has(target)) throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${target}'`), { code: 'EBUSY' })
    this.removed.push(target)
  }

  async run(argv: CommandArgv, options: CommandOptions): Promise<CommandResult> {
    this.commands.push({ argv, options })
    return this.unpack(options.cwd)
  }
}

describe('installRuntimeArchive and readInstalledRuntime', () => {
  const signal = new AbortController().signal

  it('names the folder under the data root by runtime version', () => {
    expect(installedRuntimeDirectory('/data/blender', '5.3.1-wasd.1', 'darwin')).toBe('/data/blender/runtime/5.3.1-wasd.1')
    expect(installedRuntimeDirectory(DATA, '5.3.1-wasd.1', 'win32')).toBe(INSTALLED)
  })

  it('unpacks the archive with Windows tar beside its final folder, where it is found again', async () => {
    const host = new FakeUnpackHost()
    await expect(readInstalledRuntime(KIND, DATA, host)).resolves.toBeUndefined()
    const runtime = await installRuntimeArchive(ARCHIVE, KIND, DATA, host, signal, FAILURES)
    expect(runtime).toMatchObject({ directory: INSTALLED, record: RECORD })
    expect(runtime.resolve(RECORD.program)).toBe(PROGRAM)
    const [command] = host.commands
    const partial = command!.options.cwd
    expect(partial).toMatch(/^C:\\Users\\dev\\\.wasdengine\\blender\\runtime\\5\.3\.1-wasd\.1\.partial-[0-9a-f]{8}$/u)
    expect(command!.argv).toEqual([TAR, '-xzf', '-'])
    expect(command!.options).toEqual({ cwd: partial, env: host.env, signal, stdinFile: ARCHIVE })
    expect(host.made).toEqual([RUNTIMES, partial])
    expect(host.renamed).toEqual([[partial, INSTALLED]])
    expect(host.removed).toEqual([partial])
    const found = await readInstalledRuntime(KIND, DATA, host)
    expect(found).toMatchObject({ directory: INSTALLED, record: RECORD })
    expect(found?.resolve(RECORD.program)).toBe(PROGRAM)
  })

  it('finds no runtime in a folder whose runtime.json is not JSON or describes another runtime, or whose program is missing', async () => {
    const texts = ['{', '[]', JSON.stringify({ ...RECORD, format: 2 }), JSON.stringify({ ...RECORD, version: '5.3.1-wasd.0' }),
      JSON.stringify({ ...RECORD, platform: 'darwin' }), JSON.stringify({ ...RECORD, arch: 'arm64' }), JSON.stringify({ ...RECORD, program: 'bin/other.exe' })]
    for (const text of texts) {
      const host = new FakeUnpackHost()
      host.files.set(`${INSTALLED}\\runtime.json`, text)
      host.executables.add(PROGRAM)
      await expect(readInstalledRuntime(KIND, DATA, host)).resolves.toBeUndefined()
      await expect(installRuntimeArchive(ARCHIVE, KIND, DATA, host, signal, FAILURES)).resolves.toMatchObject({ directory: INSTALLED })
      await expect(readInstalledRuntime(KIND, DATA, host)).resolves.toMatchObject({ record: RECORD })
    }
  })

  it('reports a missing tar, a failing tar, and an archive of another runtime, and leaves nothing behind', async () => {
    const other = (destination: string): CommandResult => {
      host.files.set(`${destination}\\runtime.json`, JSON.stringify({ ...RECORD, version: '5.3.1-wasd.0' }))
      return { exitCode: 0, signal: null, output: '' }
    }
    let host = new FakeUnpackHost()
    const cases: readonly (readonly [() => FakeUnpackHost, RegExp])[] = [
      [() => {
        const fake = new FakeUnpackHost()
        fake.executables.delete(TAR)
        return fake
      }, /blender\.tar\.gz: no tar program was found to unpack it; Windows 10 and later have one in System32$/u],
      [() => new FakeUnpackHost(() => ({ exitCode: 1, signal: null, output: ' tar: Truncated input file\n' })), /tar could not unpack it \(exit code 1\): tar: Truncated input file$/u],
      [() => new FakeUnpackHost(() => ({ exitCode: null, signal: 'SIGKILL', output: '' })), /\(signal SIGKILL\): $/u],
      [() => new FakeUnpackHost(other), /it does not hold the runtime 5\.3\.1-wasd\.1 for win32-x64$/u],
    ]
    for (const [make, message] of cases) {
      host = make()
      await expect(installRuntimeArchive(ARCHIVE, KIND, DATA, host, signal, FAILURES)).rejects.toThrow(message)
      expect(host.renamed).toEqual([])
      expect(host.removed).toEqual(host.commands.length === 0 ? [] : [host.commands[0]!.options.cwd])
    }
  })

  it('keeps its unpack folder while it holds a file in use, after a runtime another process moved into place or a failing tar', async () => {
    const raced: FakeUnpackHost = new FakeUnpackHost(undefined, (from) => {
      raced.busy.add(from)
      raced.executables.add(PROGRAM)
      throw new Error('directory not empty')
    })
    await expect(installRuntimeArchive(ARCHIVE, KIND, DATA, raced, signal, FAILURES)).resolves.toMatchObject({ directory: INSTALLED })
    expect(raced.removed).toEqual([])
    const failing: FakeUnpackHost = new FakeUnpackHost((destination) => {
      failing.busy.add(destination)
      return { exitCode: 1, signal: null, output: 'tar: Truncated input file' }
    })
    await expect(installRuntimeArchive(ARCHIVE, KIND, DATA, failing, signal, FAILURES))
      .rejects.toThrow(/tar could not unpack it \(exit code 1\): tar: Truncated input file$/u)
    expect(failing.removed).toEqual([])
  })

  it('reports a runtime it cannot move into place through moveFailed', async () => {
    const host = new FakeUnpackHost(undefined, () => { throw new Error('read-only file system') })
    await expect(installRuntimeArchive(ARCHIVE, KIND, DATA, host, signal, FAILURES))
      .rejects.toThrow(`move ${INSTALLED}: read-only file system`)
  })
})

describe('moveIntoPlace', () => {
  const target = { directory: INSTALLED, program: PROGRAM }
  const failure = (cause: unknown): Error => new Error(`failed: ${(cause as Error).message}`)

  it('accepts a working folder that another server moved into place first', async () => {
    const host: FakeUnpackHost = new FakeUnpackHost(undefined, () => {
      host.executables.add(PROGRAM)
      throw new Error('directory not empty')
    })
    await expect(moveIntoPlace(host, 'C:\\built', target, failure)).resolves.toBeUndefined()
    expect(host.removed).toEqual([])
  })

  it('moves a broken folder aside, replaces it, and deletes it', async () => {
    let renames = 0
    const host = new FakeUnpackHost(undefined, () => { if (renames++ === 0) throw new Error('directory not empty') })
    await moveIntoPlace(host, 'C:\\built', target, failure)
    const [[from, stale], [built, to]] = host.renamed as [[string, string], [string, string]]
    expect([from, built, to]).toEqual([INSTALLED, 'C:\\built', INSTALLED])
    expect(stale).toMatch(/\.stale-[0-9a-f-]{36}$/u)
    expect(host.removed).toEqual([stale])
  })

  it('keeps the folder it moved into place when the broken folder it moved aside holds a file in use', async () => {
    let renames = 0
    const host: FakeUnpackHost = new FakeUnpackHost(undefined, (from, to) => {
      if (from === INSTALLED) host.busy.add(to)
      if (renames++ === 0) throw new Error('directory not empty')
    })
    await expect(moveIntoPlace(host, 'C:\\built', target, failure)).resolves.toBeUndefined()
    expect(host.renamed).toEqual([[INSTALLED, expect.stringMatching(/\.stale-[0-9a-f-]{36}$/u) as string], ['C:\\built', INSTALLED]])
    expect(host.removed).toEqual([])
  })

  it('reports the first rename when nothing can be moved aside, and the retry when it fails', async () => {
    const stuck = new FakeUnpackHost(undefined, () => { throw new Error('busy') })
    await expect(moveIntoPlace(stuck, 'C:\\built', target, failure)).rejects.toThrow('failed: busy')
    let renames = 0
    const retry = new FakeUnpackHost(undefined, () => { if (renames++ !== 1) throw new Error(renames === 1 ? 'directory not empty' : 'disk full') })
    await expect(moveIntoPlace(retry, 'C:\\built', target, failure)).rejects.toThrow('failed: disk full')
    expect(retry.removed).toHaveLength(1)
    renames = 0
    const raced: FakeUnpackHost = new FakeUnpackHost(undefined, () => {
      renames++
      if (renames === 3) raced.executables.add(PROGRAM)
      if (renames !== 2) throw new Error('directory not empty')
    })
    await expect(moveIntoPlace(raced, 'C:\\built', target, failure)).resolves.toBeUndefined()
  })

  /** An error with the code that Node gives a failed rename. */
  const refused = (code: string): Error => Object.assign(new Error(`${code}: rename refused`), { code })

  it('tries a rename that Windows refuses while a program holds a file inside the folder again, sooner at first', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    let refusals = 0
    const host = new FakeUnpackHost(undefined, () => {
      refusals++
      if (refusals <= 3) throw refused(['EPERM', 'EACCES', 'EBUSY'][refusals - 1]!)
    })
    const moving = moveIntoPlace(host, 'C:\\built', target, failure)
    await vi.advanceTimersByTimeAsync(699)
    expect(refusals).toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    await expect(moving).resolves.toBeUndefined()
    expect(host.renamed).toEqual([['C:\\built', INSTALLED]])
  })

  it('gives up on a held folder after about 10 s and reports the refusal', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    let attempts = 0
    // Nothing is at the final path, so moving it aside fails as Windows fails a missing folder.
    const host = new FakeUnpackHost(undefined, (from) => {
      if (from === INSTALLED) throw refused('ENOENT')
      attempts++
      throw refused('EBUSY')
    })
    const moving = moveIntoPlace(host, 'C:\\built', target, failure)
    const failed = expect(moving).rejects.toThrow('failed: EBUSY: rename refused')
    await vi.advanceTimersByTimeAsync(9999)
    expect(attempts).toBe(8)
    await vi.advanceTimersByTimeAsync(1)
    await failed
    expect(attempts).toBe(9)
  })

  it('does not wait when a folder is at the destination, which Windows refuses with the same codes', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    let renames = 0
    const host = new FakeUnpackHost(undefined, () => { if (renames++ === 0) throw refused('EPERM') })
    host.runtimeEntries = ['5.3.1-wasd.1']
    await expect(moveIntoPlace(host, 'C:\\built', target, failure)).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    const [[from], [built, to]] = host.renamed as [[string, string], [string, string]]
    expect([from, built, to]).toEqual([INSTALLED, 'C:\\built', INSTALLED])
  })
})

describe('nodeRuntimeUnpackHost', () => {
  it('lists, creates, renames, and removes directories', async () => {
    const root = await temporaryDirectory('dsh-app-mcp-unpack-')
    const host = nodeRuntimeUnpackHost(1024)
    const made = join(root, 'a', 'b')
    await host.makeDirectory(made)
    await host.rename(made, join(root, 'a', 'c'))
    await expect(readdir(join(root, 'a'))).resolves.toEqual(['c'])
    await host.remove(join(root, 'a'))
    await host.remove(join(root, 'a'))
    await expect(host.listDirectory(join(root, 'a'))).resolves.toEqual([])
    await expect(host.run([process.execPath, '-e', 'process.stdout.write("0123456789")'], { cwd: root, env: process.env, signal: new AbortController().signal }))
      .resolves.toEqual({ exitCode: 0, signal: null, output: '0123456789' })
  })

  it.skipIf(process.platform === 'win32')('installs a runtime with the real tar, and replaces a broken one', async () => {
    const root = await temporaryDirectory('dsh-app-mcp-unpack-')
    const record = { ...RECORD, platform: process.platform, arch: process.arch, program: 'bin/python3.13' }
    const content = join(root, 'content')
    await mkdir(join(content, 'bin'), { recursive: true })
    await writeFile(join(content, 'bin', 'python3.13'), '#!/bin/sh\n', { mode: 0o755 })
    await writeFile(join(content, 'runtime.json'), JSON.stringify({ ...record, sha256: {} }))
    const archive = join(root, 'runtime.tar.gz')
    execFileSync('tar', ['-czf', archive, '-C', content, 'bin', 'runtime.json'])
    const host = nodeRuntimeUnpackHost(4096)
    const dataRoot = join(root, 'data ü')
    // A folder whose files were partly deleted, and a folder of the data root beside the runtimes.
    const directory = join(dataRoot, 'runtime', '5.3.1-wasd.1')
    await mkdir(join(directory, 'bin'), { recursive: true })
    await mkdir(join(dataRoot, 'workers'))
    await expect(readInstalledRuntime(KIND, dataRoot, host)).resolves.toBeUndefined()
    const installed = await installRuntimeArchive(archive, KIND, dataRoot, host, new AbortController().signal, FAILURES)
    expect(installed).toMatchObject({ directory, record })
    await expect(host.isExecutable(installed.resolve(record.program))).resolves.toBe(true)
    await expect(readInstalledRuntime(KIND, dataRoot, host)).resolves.toMatchObject({ directory, record })
    await expect(readdir(join(dataRoot, 'runtime'))).resolves.toEqual(['5.3.1-wasd.1'])
    await expect(readdir(dataRoot)).resolves.toEqual(['runtime', 'workers'])
  })
})
