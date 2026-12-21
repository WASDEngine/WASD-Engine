/**
 * The clean-up of the data folders of tools that WASD Engine no longer has: it deletes them and what an earlier deletion
 * left, and nothing beside them or behind a link, keeps a folder that a running server of an earlier release may use or
 * that cannot be moved, and stops before its next step when the plugin stops, without ever rejecting.
 */
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { removeToolData } from '../src/removed-tools.ts'

const live = new AbortController().signal

/** A process id that no system gives a process. */
const EXITED_PID = 2 ** 30

/** A scratch folder that stands in for WASD Engine's data folder, and one outside it. */
async function scratch(): Promise<{ readonly home: string; readonly outside: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-tool-setup-removed-')))
  onTestFinished(async () => {
    await chmod(root, 0o755)
    await rm(root, { recursive: true, force: true })
  })
  const home = join(root, 'home')
  const outside = join(root, 'outside')
  await mkdir(home)
  await mkdir(outside)
  return { home, outside }
}

/** Write files, making their folders. */
async function files(root: string, paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), 'data\n')
  }
}

/** The names in a folder and in each of its folders, sorted. */
async function tree(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true })
  return entries.map(entry => entry.replaceAll('\\', '/')).sort()
}

describe('removeToolData', () => {
  it('deletes the folders, and what an earlier deletion left, but nothing beside them or behind a link', async () => {
    const { home, outside } = await scratch()
    await files(home, [
      'gimp/payload/gimp_worker.py', `gimp/workers/${String(EXITED_PID)}/1/profile/gimprc`, 'gimp/runtime/3.0.4/bin/gimp-console.exe',
      'supercollider/payload/WasdWorker.sc', '.supercollider.removed/workers/7/1/scratch/render.wav', 'blender/runtime/5.3.1/bpy.so',
    ])
    await files(outside, ['kept.png'])
    // A junction on Windows, a symbolic link elsewhere.
    await symlink(outside, join(home, 'gimp', 'profile-link'), 'junction')
    await removeToolData([join(home, 'gimp'), join(home, 'supercollider'), join(home, 'missing')], live)
    expect(await tree(home)).toEqual(['blender', 'blender/runtime', 'blender/runtime/5.3.1', 'blender/runtime/5.3.1/bpy.so'])
    expect(await tree(outside)).toEqual(['kept.png'])
  })

  it('keeps a folder while a server process of an earlier release that may use it runs, and deletes one of this process\'s id', async () => {
    const { home } = await scratch()
    // The parent of this test's process stands in for a running server.
    await files(home, [`gimp/workers/${String(process.ppid)}/1/profile/gimprc`, `supercollider/workers/${String(process.pid)}/1/sclang_conf.yaml`])
    await removeToolData([join(home, 'gimp'), join(home, 'supercollider')], live)
    expect(await readdir(home)).toEqual(['gimp'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps a folder that it cannot move, and goes on with the next one', async () => {
    const { home } = await scratch()
    await files(home, ['locked/gimp/payload/gimp_worker.py', 'supercollider/payload/WasdWorker.sc'])
    await chmod(join(home, 'locked'), 0o555)
    await expect(removeToolData([join(home, 'locked', 'gimp'), join(home, 'supercollider')], live)).resolves.toBeUndefined()
    await chmod(join(home, 'locked'), 0o755)
    expect(await tree(home)).toEqual(['locked', 'locked/gimp', 'locked/gimp/payload', 'locked/gimp/payload/gimp_worker.py'])
  })

  it('deletes nothing once the plugin stopped', async () => {
    const { home } = await scratch()
    await files(home, ['gimp/payload/gimp_worker.py'])
    const stopped = new AbortController()
    stopped.abort(new Error('The tool set-up plugin stopped.'))
    await removeToolData([join(home, 'gimp')], stopped.signal)
    expect(await tree(home)).toEqual(['gimp', 'gimp/payload', 'gimp/payload/gimp_worker.py'])
  })
})
