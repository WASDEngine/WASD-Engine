/** DLL discovery is local, bounded and read-only. The native query is a Windows-only part of the release path. */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { dllCandidates, RESTART_MANAGER } from '../src/restart-manager.ts'

const signal = new AbortController().signal

it('visits binary folders and skips links, unrelated files, dependency caches, and deep subtrees', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'wasd-dll-'))
  try {
    const project = join(folder, 'my game')
    const binary = join(project, 'addons', '星', 'bin')
    const dependency = join(project, 'node_modules')
    const outside = join(folder, 'outside')
    const deep = join(project, '1', '2', '3', '4', '5', '6', '7', '8', '9')
    for (const directory of [binary, dependency, outside, deep]) {
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'plugin.DLL'), '')
    }
    await symlink(outside, join(project, 'link'), 'junction')
    await writeFile(join(binary, 'notes.txt'), '')
    expect(await dllCandidates(project, signal)).toEqual([join(binary, 'plugin.DLL')])
    await expect(dllCandidates(project, AbortSignal.abort(new Error('stopped')))).rejects.toThrow('stopped')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('bounds the number of files sent to Restart Manager, even for a flat project', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'wasd-dll-'))
  try {
    await Promise.all(Array.from({ length: 75 }, (_, id) => writeFile(join(folder, String(id) + '.dll'), '')))
    expect(await dllCandidates(folder, signal)).toHaveLength(64)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('only imports query and cleanup operations from the system copy of Restart Manager', () => {
  expect([...RESTART_MANAGER.matchAll(/extern int (Rm\w+)\(/gu)].map(match => match[1])).toEqual([
    'RmStartSession', 'RmRegisterResources', 'RmGetList', 'RmEndSession',
  ])
  expect(RESTART_MANAGER.match(/DllImportSearchPath\.System32/gu)).toHaveLength(4)
  expect(RESTART_MANAGER).toMatch(/finally \{\s+RmEndSession\(session\)/u)
  expect(RESTART_MANAGER).not.toMatch(/RmShutdown|RmRestart|Process\.Kill/u)
})
