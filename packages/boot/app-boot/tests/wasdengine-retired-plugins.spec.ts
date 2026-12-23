/**
 * WASDEngine fork: rows that name a plugin which an earlier release shipped and this one does not, wherever a person
 * can have written them. Each case boots a profile whose installation carries stand-ins for the current plugins.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  PROFILE_PATCH_FILENAME, PluginPackages, boot, createRuntimeResolution, loadProfileDirectory, prepareProfileEntries,
  readProfilePatches, recomposeProfile, type ProfileContext,
} from '../src/index.ts'

const TOOL_DOCUMENT = '@deepseek-ai/dsh-tool-document'

/** A profile of an installation whose base bundle inserts a `shipped` row, and which carries the document tools too. */
function installation() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-retired-plugins-')))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  onTestFinished(() => { stderr.mockRestore() })
  const install = join(dir, 'install')
  const home = join(dir, 'home')
  const profileDir = join(home, 'profiles', 'web')
  const effects = join(dir, 'effects')
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const modules = (root: string, name: string): string => join(root, 'node_modules', name)
  /** Install a plugin that records its start with its configuration. */
  const plugin = (root: string, name: string, engines?: { dsh: string }): void => {
    write(join(modules(root, name), 'package.json'), JSON.stringify({
      name, version: '1.0.0', type: 'module', exports: './index.mjs', engines,
    }))
    write(join(modules(root, name), 'index.mjs'), `import { appendFileSync } from 'node:fs'
export function apply(ctx, config) { appendFileSync(${JSON.stringify(effects)}, JSON.stringify({ name: '${name}', config }) + '\\n') }
`)
  }
  const bundle = (root: string, name: string, rows: EntryOptions[], dependencies: Record<string, string> = {}): void => {
    write(join(modules(root, name), 'package.json'), JSON.stringify({
      name, version: '1.0.0', dependencies, dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    write(join(modules(root, name), 'cordis.patch.yml'), JSON.stringify([{ insert: rows }]))
  }
  const select = (...bundles: string[]): void => {
    write(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true, dsh: { profile: { bundles } } }))
  }
  write(join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0', dependencies: { base: '*' } }))
  bundle(install, 'base', [{ id: 'shipped', name: 'shipped' }], { shipped: '*', sibling: '*', [TOOL_DOCUMENT]: '*' })
  for (const name of ['shipped', 'sibling', TOOL_DOCUMENT]) plugin(install, name)
  write(join(profileDir, 'cordis.yml'), '[]\n')
  select('base')

  const context: ProfileContext = {
    name: 'web', dir: profileDir, patchPath: join(profileDir, PROFILE_PATCH_FILENAME), installAnchor: join(install, 'package.json'),
    cwd: dir, home, startedBundles: ['base'], overlayPaths: [], telemetryDisabledEnv: undefined,
  }
  /** Launch the profile from its files, with every patch layer that the launcher reads. */
  async function launch(overlayPaths: string[] = []): Promise<Context> {
    const { installAnchor } = context
    const profile = loadProfileDirectory('dsh', profileDir, installAnchor)
    const resolution = await createRuntimeResolution({ installAnchor, profile, home })
    const ctx = await boot('dsh', join(profileDir, 'cordis.yml'), readProfilePatches('dsh', { ...context, overlayPaths }), async (host) => {
      host.provide('profileContext', { ...context, overlayPaths })
      await host.plugin(PluginPackages, { resolution })
    })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    return ctx
  }
  /** The plugins that started, with their configurations, in the order of their names. */
  const started = (): { name: string; config: unknown }[] => {
    if (!existsSync(effects)) return []
    return readFileSync(effects, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { name: string; config: unknown })
      .sort((left, right) => left.name.localeCompare(right.name))
  }
  const reports = (): string => stderr.mock.calls.map(([chunk]) => String(chunk)).join('')
  return { dir, install, home, profileDir, context, write, plugin, bundle, select, launch, started, reports }
}

type Installation = ReturnType<typeof installation>

/** What a person's file inserts: two retired plugins, a renamed one with its settings, and two that this version has. */
const rows: EntryOptions[] = [
  { id: 'gimp', name: '@deepseek-ai/dsh-gimp', config: { dataRoot: 'gimp' } },
  { id: 'office', name: '@deepseek-ai/dsh-tool-office', config: { activationSkills: ['docx'] } },
  { id: 'mine', name: 'sibling' },
  { id: 'tools', name: 'cordis:group', group: true, config: [
    { id: 'ralph', name: '@deepseek-ai/dsh-tool-ralph' },
    { id: 'grouped', name: 'sibling', config: { grouped: true } },
  ] },
]
const patch = JSON.stringify([{ insert: rows }])

it.each<[string, (f: Installation) => string[] | undefined]>([
  ['a bundle of their own', (f) => {
    f.bundle(f.profileDir, 'my-tools', rows)
    f.select('base', 'my-tools')
    return undefined
  }],
  ['the patch of their profile', (f) => { f.write(f.context.patchPath, patch); return undefined }],
  ['the patch of their home folder', (f) => { f.write(join(f.home, PROFILE_PATCH_FILENAME), patch); return undefined }],
  ['an overlay named on the command line', (f) => {
    const overlay = join(f.dir, 'overlay.yml')
    f.write(overlay, patch)
    return [overlay]
  }],
])('switches retired plugins off and mounts the successor of a renamed one in %s', async (_place, arrange) => {
  const f = installation()
  const ctx = await f.launch(arrange(f))
  expect(f.started()).toEqual([
    { name: TOOL_DOCUMENT, config: { activationSkills: ['docx'] } },
    { name: 'shipped' }, { name: 'sibling' }, { name: 'sibling', config: { grouped: true } },
  ])
  // Startup reports no plugin that failed to load, only the two that it left out.
  expect(f.reports()).toBe([
    'dsh: disabling profile plugin row "gimp": @deepseek-ai/dsh-gimp is no longer part of this version\n',
    'dsh: disabling profile plugin row "ralph": @deepseek-ai/dsh-tool-ralph is no longer part of this version\n',
  ].join(''))
  expect([...ctx.loader.entries()].filter(entry => entry.disabled).map(entry => entry.options.id)).toEqual(['gimp', 'ralph'])
})

it('applies a composition that gains such rows while the profile runs', async () => {
  const f = installation()
  const ctx = await f.launch()
  f.write(f.context.patchPath, patch)
  await expect(recomposeProfile(ctx, readProfilePatches('dsh', f.context), 'dsh')).resolves.toEqual({ warnings: [] })
  expect(f.started().map(row => row.name)).toEqual([TOOL_DOCUMENT, 'shipped', 'sibling', 'sibling'])
  // The person's file keeps what they wrote.
  expect(readFileSync(f.context.patchPath, 'utf8')).toBe(patch)
})

it('runs a copy of such a package that the person installed themselves', async () => {
  const f = installation()
  for (const name of ['@deepseek-ai/dsh-gimp', '@deepseek-ai/dsh-tool-office']) f.plugin(f.profileDir, name)
  f.write(f.context.patchPath, JSON.stringify([{ insert: rows.slice(0, 2) }]))
  await f.launch()
  expect(f.started().map(row => row.name)).toEqual(['@deepseek-ai/dsh-gimp', '@deepseek-ai/dsh-tool-office', 'shipped'])
  expect(f.reports()).toBe('')
})

it('checks the DSH requirement of a successor', async () => {
  const f = installation()
  f.plugin(f.install, TOOL_DOCUMENT, { dsh: '<0.0.0' })
  f.write(f.context.patchPath, JSON.stringify([{ insert: [rows[1]] }]))
  await f.launch()
  expect(f.started().map(row => row.name)).toEqual(['shipped'])
  expect(f.reports()).toContain(`disabling profile plugin row "office": Plugin ${TOOL_DOCUMENT}@1.0.0 is incompatible with `)
})

it('leaves every other missing package to the Loader, and the rows of an included file', async () => {
  const f = installation()
  const included = join(f.profileDir, 'included.cordis.yml')
  f.write(included, JSON.stringify([{ id: 'gimp', name: '@deepseek-ai/dsh-gimp' }, { id: 'nested', name: 'sibling' }]))
  f.write(f.context.patchPath, JSON.stringify([{ insert: [
    { id: 'misspelled', name: '@deepseek-ai/dsh-tool-documents' },
    // The successor of this one is not part of the installation.
    { id: 'hosts', name: '@deepseek-ai/dsh-environment' },
    { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(included).href } },
  ] }]))
  await f.launch()
  // The included file's other row loads: such a row does not switch the whole Include off.
  expect(f.started().map(row => row.name)).toEqual(['shipped', 'sibling'])
  expect(f.reports()).not.toContain('disabling profile plugin')
  for (const name of ['@deepseek-ai/dsh-tool-documents', '@deepseek-ai/dsh-exec-host', '@deepseek-ai/dsh-gimp']) {
    expect(f.reports()).toContain(`Cannot find package '${name}'`)
  }
})

it('changes only the copy of the rows that it returns, and tells its caller what it switched off', () => {
  const f = installation()
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('profileContext', f.context)
  const before = structuredClone(rows)
  const onDenied = vi.fn<(row: EntryOptions, reason: string) => void>()
  const prepared = prepareProfileEntries(ctx, rows, pathToFileURL(f.context.installAnchor).href, 'dsh', onDenied)
  expect(rows).toEqual(before)
  expect(prepared.map(row => [row.id, row.name, row.disabled])).toEqual([
    ['gimp', '@deepseek-ai/dsh-gimp', true], ['office', TOOL_DOCUMENT, undefined],
    ['mine', 'sibling', undefined], ['tools', 'cordis:group', undefined],
  ])
  expect(onDenied.mock.calls.map(([row, reason]) => [row.id, reason])).toEqual([
    ['gimp', '@deepseek-ai/dsh-gimp is no longer part of this version'],
    ['ralph', '@deepseek-ai/dsh-tool-ralph is no longer part of this version'],
  ])
})
