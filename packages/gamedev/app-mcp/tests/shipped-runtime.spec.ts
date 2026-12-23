/**
 * A runtime inside a plugin package: its folder, its record, and the real host's file reads; and one that a plugin
 * downloaded: its installation from the archive, and how it is found again.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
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

/** The files of a whole runtime, by their paths inside its folder. */
const RUNTIME_FILES = {
  'runtime.json': JSON.stringify({ ...RECORD, sha256: {} }), 'bin\\python3.13.exe': 'program', 'bin\\python313.dll': 'library', 'lib\\site.py': 'module',
}

/** An error with the code that Node gives a rename or a removal that the system refuses. */
const refused = (code: string): Error => Object.assign(new Error(`${code}: refused`), { code })

/**
 * A Windows host with its disk in memory, whose tar unpacks {@link RUNTIME_FILES} into its working folder. As on
 * Windows, a folder replaces no other folder, not even an empty one; a folder with a file that a program uses neither
 * moves nor goes away; and the used file itself moves.
 */
class FakeUnpackHost implements RuntimeUnpackHost {
  readonly platform: NodeJS.Platform = 'win32'
  readonly arch = 'x64'
  readonly env: NodeJS.ProcessEnv = { SystemRoot: 'C:\\Windows' }
  readonly homeDirectory = 'C:\\Users\\dev'
  /** What each path holds: the text of a file, programs included, and null for a folder. */
  private readonly disk = new Map<string, string | null>()
  /** The files that a program runs from or holds open. */
  readonly inUse = new Set<string>()
  readonly commands: { argv: CommandArgv; options: CommandOptions }[] = []
  readonly made: string[] = []
  readonly renamed: [string, string][] = []
  readonly removed: string[] = []

  constructor(
    private readonly unpack: (destination: string) => CommandResult = (destination) => {
      this.put(destination, RUNTIME_FILES)
      return { exitCode: 0, signal: null, output: '' }
    },
    /** Called before each rename; what it throws refuses the rename. */
    private readonly renaming: (from: string, to: string) => void = () => {},
  ) {
    this.put('C:\\Windows\\System32', { 'tar.exe': 'program' })
    this.addFolder(RUNTIMES)
  }

  /** Put files into a folder, by their paths inside it, and make the folders that they need. */
  put(folder: string, texts: Readonly<Record<string, string>>): void {
    for (const [name, text] of Object.entries(texts)) {
      this.addFolder(win32.dirname(win32.join(folder, name)))
      this.disk.set(win32.join(folder, name), text)
    }
  }

  private addFolder(folder: string): void {
    if (this.disk.has(folder)) return
    this.disk.set(folder, null)
    this.addFolder(win32.dirname(folder))
  }

  /** The files below a folder, by their paths inside it. */
  contents(folder: string): Readonly<Record<string, string>> {
    return Object.fromEntries(this.at(folder).flatMap((entry) => {
      const text = this.disk.get(entry)
      return typeof text === 'string' ? [[win32.relative(folder, entry), text]] : []
    }))
  }

  /** The file or folder at a path, and everything below it. */
  private at(target: string): string[] {
    return [...this.disk.keys()].filter(entry => entry === target || entry.startsWith(`${target}\\`))
  }

  private busy(target: string): boolean {
    return this.at(target).some(entry => this.inUse.has(entry))
  }

  async isExecutable(file: string): Promise<boolean> { return typeof this.disk.get(file) === 'string' }

  async listDirectory(directory: string): Promise<readonly string[]> {
    return this.at(directory).filter(entry => entry !== directory && win32.dirname(entry) === directory).map(entry => win32.basename(entry))
  }

  async readTextFile(file: string): Promise<string | undefined> { return this.disk.get(file) ?? undefined }

  async makeDirectory(directory: string): Promise<void> {
    this.made.push(directory)
    this.addFolder(directory)
  }

  async rename(from: string, to: string): Promise<void> {
    this.renaming(from, to)
    if (!this.disk.has(from) || !this.disk.has(win32.dirname(to))) throw refused('ENOENT')
    const folder = this.disk.get(from) === null
    if (folder ? this.disk.has(to) || this.busy(from) : this.disk.get(to) === null || this.busy(to)) throw refused('EPERM')
    this.renamed.push([from, to])
    for (const entry of this.at(from)) {
      const moved = to + entry.slice(from.length)
      this.disk.set(moved, this.disk.get(entry) ?? null)
      this.disk.delete(entry)
      if (this.inUse.delete(entry)) this.inUse.add(moved)
    }
  }

  async remove(target: string): Promise<void> {
    if (this.busy(target)) throw refused('EBUSY')
    this.removed.push(target)
    for (const entry of this.at(target)) this.disk.delete(entry)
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

  it('finds no runtime in a folder with a missing, empty, or damaged runtime.json, with another runtime, or without the program, and replaces it', async () => {
    const program = { 'bin\\python3.13.exe': 'program of a broken runtime' }
    const texts = ['', '\0'.repeat(300), '{', '[]', JSON.stringify({ ...RECORD, format: 2 }), JSON.stringify({ ...RECORD, version: '5.3.1-wasd.0' }),
      JSON.stringify({ ...RECORD, platform: 'darwin' }), JSON.stringify({ ...RECORD, arch: 'arm64' }), JSON.stringify({ ...RECORD, program: 'bin/other.exe' })]
    const broken = [program, { 'runtime.json': RUNTIME_FILES['runtime.json'] }, ...texts.map(text => ({ ...program, 'runtime.json': text }))]
    for (const files of broken) {
      const host = new FakeUnpackHost()
      host.put(INSTALLED, files)
      await expect(readInstalledRuntime(KIND, DATA, host)).resolves.toBeUndefined()
      await expect(installRuntimeArchive(ARCHIVE, KIND, DATA, host, signal, FAILURES)).resolves.toMatchObject({ directory: INSTALLED })
      await expect(readInstalledRuntime(KIND, DATA, host)).resolves.toMatchObject({ record: RECORD })
      expect(host.contents(INSTALLED)).toEqual(RUNTIME_FILES)
      await expect(host.listDirectory(RUNTIMES)).resolves.toEqual(['5.3.1-wasd.1'])
    }
  })

  it('reports a missing tar, a failing tar, and an archive of another runtime, and leaves nothing behind', async () => {
    const other = (destination: string): CommandResult => {
      host.put(destination, { ...RUNTIME_FILES, 'runtime.json': JSON.stringify({ ...RECORD, version: '5.3.1-wasd.0' }) })
      return { exitCode: 0, signal: null, output: '' }
    }
    let host = new FakeUnpackHost()
    const cases: readonly (readonly [() => FakeUnpackHost, RegExp])[] = [
      [() => {
        const fake = new FakeUnpackHost()
        fake.env.SystemRoot = 'C:\\Missing'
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
      raced.inUse.add(`${from}\\runtime.json`)
      raced.put(INSTALLED, RUNTIME_FILES)
    })
    await expect(installRuntimeArchive(ARCHIVE, KIND, DATA, raced, signal, FAILURES)).resolves.toMatchObject({ directory: INSTALLED })
    expect(raced.removed).toEqual([])
    const failing: FakeUnpackHost = new FakeUnpackHost((destination) => {
      failing.put(destination, RUNTIME_FILES)
      failing.inUse.add(`${destination}\\runtime.json`)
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
  const BUILT = 'C:\\built'
  /** A runtime that does not work, since its record is empty. */
  const BROKEN_FILES = { 'runtime.json': '', 'bin\\python3.13.exe': 'old program', 'bin\\python313.dll': 'old library', 'lib\\site.py': 'old module' }
  const STALE = expect.stringMatching(/\\5\.3\.1-wasd\.1\.stale-[0-9a-f-]{36}$/u) as string
  const failure = (cause: unknown): Error => new Error(`failed: ${(cause as Error).message}`)

  /** A host with a built runtime, and what is at its final path, whose renames the given function may refuse. */
  function hostWith(installed: Readonly<Record<string, string>>, renaming?: (from: string, to: string) => void): FakeUnpackHost {
    const host = new FakeUnpackHost(undefined, renaming)
    host.put(BUILT, RUNTIME_FILES)
    host.put(INSTALLED, installed)
    return host
  }

  /** Move the built runtime of a host to its final path. */
  async function move(host: FakeUnpackHost): Promise<void> {
    const works = async (): Promise<boolean> => await readInstalledRuntime(KIND, DATA, host) !== undefined
    await moveIntoPlace(host, BUILT, { directory: INSTALLED, program: PROGRAM, works }, failure)
  }

  it('accepts a working folder that another server moved into place first', async () => {
    const others = { ...RUNTIME_FILES, 'lib\\site.py': 'module of the other server' }
    const host = hostWith(others)
    await expect(move(host)).resolves.toBeUndefined()
    expect(host.contents(INSTALLED)).toEqual(others)
    expect(host.renamed).toEqual([])
    expect(host.removed).toEqual([])
  })

  it('moves a broken folder aside, replaces it, and deletes it, also when its program is there', async () => {
    const host = hostWith(BROKEN_FILES)
    await move(host)
    expect(host.contents(INSTALLED)).toEqual(RUNTIME_FILES)
    expect(host.renamed).toEqual([[INSTALLED, STALE], [BUILT, INSTALLED]])
    expect(host.removed).toEqual([STALE])
  })

  it('keeps the folder it moved into place when the broken folder it moved aside holds a file in use', async () => {
    // A malware scanner opens a file of the folder once it is aside.
    const host = hostWith(BROKEN_FILES, (from, to) => { if (from === INSTALLED) host.inUse.add(`${to}\\lib\\site.py`) })
    await expect(move(host)).resolves.toBeUndefined()
    expect(host.renamed).toEqual([[INSTALLED, STALE], [BUILT, INSTALLED]])
    expect(host.removed).toEqual([])
  })

  it('replaces a broken folder that a program runs from where it is, its program last, and leaves the used files aside', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const host = hostWith({ ...BROKEN_FILES, 'lib\\cache.pyc': 'old cache' })
    host.inUse.add(PROGRAM).add(`${INSTALLED}\\bin\\python313.dll`)
    const moving = move(host)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(moving).resolves.toBeUndefined()
    expect(host.contents(INSTALLED)).toEqual(RUNTIME_FILES)
    expect(host.renamed.at(0)?.[0]).toBe(PROGRAM)
    expect(host.renamed.at(-1)?.[1]).toBe(PROGRAM)
    expect([...host.inUse]).toEqual([
      expect.stringMatching(/\.stale-[0-9a-f-]{36}\\[0-9a-f-]{36}$/u), expect.stringMatching(/\.stale-[0-9a-f-]{36}\\[0-9a-f-]{36}$/u),
    ])
    expect(host.removed).toEqual([])
  })

  it('reports a file that its program does not let move, and leaves a folder that the next installation replaces', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const library = `${INSTALLED}\\bin\\python313.dll`
    const host = hostWith(BROKEN_FILES, (from) => { if (from === library && host.inUse.has(library)) throw refused('EBUSY') })
    host.inUse.add(library)
    const failed = expect(move(host)).rejects.toThrow('failed: EBUSY: refused')
    await vi.advanceTimersByTimeAsync(10_000)
    await failed
    await expect(readInstalledRuntime(KIND, DATA, host)).resolves.toBeUndefined()
    host.inUse.clear()
    host.put(BUILT, RUNTIME_FILES)
    await move(host)
    expect(host.contents(INSTALLED)).toEqual(RUNTIME_FILES)
  })

  it('reports the first rename when nothing can be moved aside, and the retry when it fails', async () => {
    const stuck = hostWith(BROKEN_FILES, () => { throw new Error('read-only file system') })
    await expect(move(stuck)).rejects.toThrow('failed: read-only file system')
    const full = hostWith(BROKEN_FILES, () => { if (full.renamed.length > 0) throw new Error('disk full') })
    await expect(move(full)).rejects.toThrow('failed: disk full')
    expect(full.removed).toEqual([STALE])
    const raced = hostWith(BROKEN_FILES, () => { if (raced.renamed.length > 0) raced.put(INSTALLED, RUNTIME_FILES) })
    await expect(move(raced)).resolves.toBeUndefined()
    expect(raced.renamed).toEqual([[INSTALLED, STALE]])
  })

  it('tries a rename that Windows refuses while a program holds a file inside the folder again, sooner at first', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    let refusals = 0
    const host = hostWith({}, () => {
      refusals++
      if (refusals <= 3) throw refused(['EPERM', 'EACCES', 'EBUSY'][refusals - 1]!)
    })
    const moving = move(host)
    await vi.advanceTimersByTimeAsync(699)
    expect(refusals).toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    await expect(moving).resolves.toBeUndefined()
    expect(host.renamed).toEqual([[BUILT, INSTALLED]])
  })

  it('gives up on a held folder after about 10 s and reports the refusal', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    let attempts = 0
    // Nothing is at the final path, so nothing can be moved aside either.
    const host = hostWith({}, (from) => {
      if (from !== BUILT) return
      attempts++
      throw refused('EBUSY')
    })
    const failed = expect(move(host)).rejects.toThrow('failed: EBUSY: refused')
    await vi.advanceTimersByTimeAsync(9999)
    expect(attempts).toBe(8)
    await vi.advanceTimersByTimeAsync(1)
    await failed
    expect(attempts).toBe(9)
  })

  it('does not wait when a folder is at the destination, which Windows refuses with the same codes', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const host = hostWith(BROKEN_FILES)
    await expect(move(host)).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    expect(host.renamed).toEqual([[INSTALLED, STALE], [BUILT, INSTALLED]])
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

  it.skipIf(process.platform === 'win32')('installs a runtime with the real tar, and replaces a broken one, also with its program there', async () => {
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
    // What a power cut leaves of a file whose content was not on the disk yet.
    await writeFile(join(directory, 'runtime.json'), '')
    await expect(readInstalledRuntime(KIND, dataRoot, host)).resolves.toBeUndefined()
    await installRuntimeArchive(archive, KIND, dataRoot, host, new AbortController().signal, FAILURES)
    await expect(readInstalledRuntime(KIND, dataRoot, host)).resolves.toMatchObject({ directory, record })
    await expect(readdir(join(dataRoot, 'runtime'))).resolves.toEqual(['5.3.1-wasd.1'])
  })
})
