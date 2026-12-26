/** Packaging ends with a run of the Git that the finished application ships, found by the application's own lookup. */
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { smokePackagedGit, type GitSmokeOptions } from '../scripts/wasdengine-git-smoke.ts'

const posix = process.platform === 'win32' ? describe.skip : describe
const TARGET = { platform: process.platform, arch: process.arch }
const KEY = `${TARGET.platform}-${TARGET.arch}`
const PACKAGE = join('node_modules', '@deepseek-ai', 'dsh-git-runtime')

let root: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'wasd-git-smoke-spec-')))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

async function write(path: string, data: string, mode = 0o644): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data)
  await chmod(path, mode)
}

/** Write a Git runtime in miniature into a copy of the lookup's package. */
async function writeRuntime(packageRoot: string): Promise<void> {
  const folder = join(packageRoot, 'runtime', KEY)
  await write(join(folder, 'bin', 'git'), '#!/bin/sh\n', 0o755)
  const record = { format: 1, version: '9.9-test', git: '2.56.1', executable: 'bin/git', ...TARGET }
  await write(join(folder, 'runtime.json'), JSON.stringify(record))
}

/**
 * Write a packaged application whose `app.asar` is a folder, which holds the real lookup, and which Node runs in
 * Electron's place. Its Python stands in for `smoke.py`: it writes its arguments to a file and exits with `status`.
 */
async function application(options: { readonly git: 'unpacked' | 'archived' | 'none'; readonly status?: number }): Promise<{
  readonly app: GitSmokeOptions
  readonly unpacked: string
  readonly calls: string
}> {
  const app: GitSmokeOptions = { dsh: join(root, 'dsh'), executable: process.execPath, resources: join(root, 'resources'), target: TARGET }
  const archived = join(app.resources, 'app.asar', 'dsh', PACKAGE)
  const unpacked = join(app.resources, 'app.asar.unpacked', 'dsh', PACKAGE)
  const lookup = await readFile(new URL('../../../packages/gamedev/git-runtime/src/index.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(lookup, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  await write(join(archived, 'package.json'), '{"type":"module"}')
  await write(join(archived, 'lib', 'index.js'), outputText)
  if (options.git !== 'none') {
    await writeRuntime(join(app.dsh, PACKAGE))
    await writeRuntime(options.git === 'unpacked' ? unpacked : archived)
  }
  const payload = join(app.resources, 'runtime', 'primary-runtime')
  await write(join(payload, 'runtime.json'), JSON.stringify({ desktopVersion: '1.0.0', python: '3.13.0', pythonPackages: {}, ...TARGET }))
  const calls = join(root, 'calls.json')
  await write(join(payload, 'dependencies', 'python', 'bin', 'python3'), [
    '#!/usr/bin/env node',
    `require('node:fs').writeFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)))`,
    `process.stderr.write(${JSON.stringify(options.status === undefined ? 'smoke.py: passed\n' : 'smoke.py: error: no transport\n')})`,
    `process.exitCode = ${String(options.status ?? 0)}`,
    '',
  ].join('\n'), 0o755)
  return { app, unpacked, calls }
}

posix('smokePackagedGit', () => {
  it('finds the Git outside app.asar with the packaged lookup and tests it with the application\'s Python', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const { app, unpacked, calls } = await application({ git: 'unpacked' })
    expect(await smokePackagedGit(app)).toBe(join(unpacked, 'runtime', KEY, 'bin', 'git'))
    expect(write).toHaveBeenCalledExactlyOnceWith('smoke.py: passed\n')
    const [isolated, cacheless, script = '', ...rest] = JSON.parse(await readFile(calls, 'utf8')) as string[]
    const work = rest.pop() ?? ''
    expect([isolated, cacheless, ...rest]).toEqual(['-I', '-B', '--runtime', join(unpacked, 'runtime', KEY), '--work'])
    expect(await readFile(script, 'utf8')).toContain('Smoke-test a WASD Engine Git runtime')
    expect(work).toContain('wasd-git-smoke-')
    expect(existsSync(work)).toBe(false)
  })

  it('fails when packaging left Git inside app.asar, where no process can start it', async () => {
    const { app, unpacked, calls } = await application({ git: 'archived' })
    await expect(smokePackagedGit(app)).rejects.toThrow(`Git smoke: the packaged application finds no Git in ${join(unpacked, 'runtime')}`)
    expect(existsSync(calls)).toBe(false)
  })

  it('fails with what the test printed when the Git does not work', async () => {
    const { app } = await application({ git: 'unpacked', status: 1 })
    await expect(smokePackagedGit(app)).rejects
      .toThrow(/Git smoke: the Git of the packaged application does not work: [^]*smoke\.py: error: no transport/u)
  })

  it('passes a build that was packaged without Git', async () => {
    const { app, calls } = await application({ git: 'none' })
    expect(await smokePackagedGit(app)).toBeUndefined()
    expect(existsSync(calls)).toBe(false)
  })
})
