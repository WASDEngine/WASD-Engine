/**
 * The set-up through profiles that the Loader boots with the row that WASD Engine's bundle ships: in the Desktop app's
 * profile a missing tool installs once a window follows the set-up, in another profile it waits until a call needs it,
 * a plugin's tool leaves the window with its plugin, and the data folders of removed tools that the row names under the
 * home folder go at the start.
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { expect, it, onTestFinished, vi } from 'vitest'
import ToolSetup, { type ToolSetupView } from '../src/index.ts'
import { fakeInstallation } from './fixtures.ts'

const CALLS = [{ prefix: 'mcp__wasd_blender__' }]

/**
 * Boot a profile whose bundle holds the set-up and a plugin that installs Blender, and follow the set-up as a window does.
 * @param name - the profile's name.
 * @param prepare - readies the scratch home folder before the boot, and gives further lines of the set-up's config.
 */
async function booted(name: string, prepare: (home: string) => readonly string[] = () => []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-tool-setup-')))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const config = prepare(home)
  const dir = join(home, 'profiles', name)
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: typert',
    '      name: cordis:typert',
    '    - id: game-tool-setup',
    '      name: cordis:game-tool-setup',
    '      config:',
    '        background: !!js "ctx.get(\'profileContext\')?.name === \'desktop\'"',
    ...config,
    '    - id: blender',
    '      name: cordis:blender',
    '',
  ].join('\n'))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const context: ProfileContext = {
    name, startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths: [], telemetryDisabledEnv: undefined,
  }
  const blender = fakeInstallation()
  const ctx = await boot(name, join(dir, 'cordis.yml'), readProfilePatches(name, context), (root) => {
    root.provide('profileContext', context)
    Object.assign(root.loader.builtins, {
      typert: TypertRegistry,
      'game-tool-setup': ToolSetup,
      blender: {
        name: 'blender',
        inject: ['toolSetup'],
        apply(ctx: Context) { ctx.effect(() => ctx.toolSetup.provide({ id: 'blender', installation: blender, calls: CALLS }), 'blender') },
      },
    })
  })
  // The profile stops before its folder goes: what is registered last runs first.
  onTestFinished(() => ctx.fiber.dispose())
  const seen: ToolSetupView[] = []
  void (async () => { for await (const view of ctx.toolSetup.follow(new AbortController().signal)) seen.push(view) })()
  await vi.waitFor(() => { expect(seen.length).toBeGreaterThan(0) })
  return { ctx, home, blender, latest: () => seen.at(-1)?.items.map(({ id, state, calls }) => ({ id, state, calls })) }
}

it('installs missing tools in the background of the Desktop app, and shows a tool as long as its plugin runs', async () => {
  const { ctx, blender, latest } = await booted('desktop')
  await vi.waitFor(() => { expect(latest()).toEqual([{ id: 'blender', state: 'downloading', calls: CALLS }]) })
  await blender.end({ state: 'ready', totalBytes: 10 })
  await vi.waitFor(() => { expect(latest()).toEqual([{ id: 'blender', state: 'ready', calls: CALLS }]) })
  expect(blender.install).toHaveBeenCalledOnce()
  await [...ctx.loader.entries()].find(entry => entry.options.id === 'blender')!.fiber!.dispose()
  await vi.waitFor(() => { expect(latest()).toEqual([]) })
})

it('leaves a missing tool to the calls that need it in another profile', async () => {
  const { blender, latest } = await booted('web')
  expect(latest()).toEqual([])
  expect(blender.install).not.toHaveBeenCalled()
  // A call that needs Blender installs it, and a window shows how far it is.
  const called = blender.install(new AbortController().signal)
  await vi.waitFor(() => { expect(latest()).toEqual([{ id: 'blender', state: 'downloading', calls: CALLS }]) })
  await blender.end({ state: 'ready', totalBytes: 10 })
  await called
  await vi.waitFor(() => { expect(latest()).toEqual([{ id: 'blender', state: 'ready', calls: CALLS }]) })
})

it('deletes the data folders of removed tools that the row names under the home folder, in the background of the start', async () => {
  const { home } = await booted('web', (scratch) => {
    vi.stubEnv('DSH_HOME', scratch)
    onTestFinished(() => { vi.unstubAllEnvs() })
    for (const name of ['gimp', 'supercollider', 'blender']) {
      mkdirSync(join(scratch, name, 'payload'), { recursive: true })
      writeFileSync(join(scratch, name, 'payload', 'worker'), 'data\n')
    }
    return ['        removedToolData:', '          - !!js dshHomePath(\'gimp\')', '          - !!js dshHomePath(\'supercollider\')']
  })
  await vi.waitFor(() => { expect(readdirSync(home).sort()).toEqual(['blender', 'package.json', 'profiles']) })
})
