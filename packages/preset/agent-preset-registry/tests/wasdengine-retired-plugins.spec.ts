/**
 * WASDEngine fork: modes that a person made or changed in an earlier release and whose rows name plugins that this
 * version does not have. App-boot decides about each row; these cases show what becomes of the mode and its tasks.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { composeEntries, loadOverlayPatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { PresetDefinition } from '../src/index.ts'
import { agentOn, declare, harness, plugin } from './harness.ts'

const webApp = fileURLToPath(new URL('../../../bundle/web-app/', import.meta.url))
const PRESET = '@deepseek-ai/dsh-agent-preset'

/** The rows of a mode made in 1.2.3: its tool, a copy of the shipped delegation group, and a tool that it added. */
const plugins: PresetDefinition['plugins'] = [
  { id: 'review', name: plugin('contribute'), config: { tool: 'review' } },
  { id: 'delegation', name: 'cordis:group', group: true, isolate: { workflowEngine: true }, config: [
    { id: 'tool-subagent', name: plugin('contribute'), config: { tool: 'subagent' } },
    { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc', config: { provider: 'spawn' } },
    { id: 'tool-workflow', name: '@deepseek-ai/dsh-tool-workflow' },
  ] },
  { name: '@deepseek-ai/dsh-gimp' },
]

/** A registry inside a profile, whose folder `dir` also is the resolution base of the modes. */
async function profile() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-retired-preset-plugins-')))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  onTestFinished(() => { stderr.mockRestore() })
  const ctx = await harness()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(join(dir, 'package.json')).href
  ctx.provide('profileContext', {
    name: 'web', dir, patchPath: join(dir, 'cordis.patch.yml'), home: dir, cwd: dir, installAnchor: join(dir, 'package.json'),
    startedBundles: [], overlayPaths: [], telemetryDisabledEnv: undefined,
  } satisfies ProfileContext)
  return { ctx, dir, stderr }
}

/** The modes that the shipped patches and then the person's bundle declare, by the ids of their rows. */
function composed(...patches: PatchOptions[]): Record<string, PresetDefinition> {
  const shipped = ['presets/cordis.patch.yml', 'wasdengine/gamedev.cordis.patch.yml']
    .flatMap(file => loadOverlayPatches('dsh', join(webApp, file)))
  return Object.fromEntries(composeEntries([shipped, patches], () => {})
    .filter(row => row.name === PRESET).map(row => [row.id, row.config as PresetDefinition]))
}

it.each<[string, string, boolean]>([
  ['a mode of their own', 'preset-code-review', false],
  ['their changed Game developer mode', 'preset-gamedev', true],
  ['their changed Customize mode', 'preset-cordis', true],
])('runs new and stored tasks in %s without the tools of retired plugins', async (_mode, row, shipped) => {
  const { ctx } = await profile()
  // A changed shipped mode replaces the shipped row and keeps the mode's id.
  const id = shipped ? composed()[row]!.id : 'code-review'
  const declaration = { id: row, name: PRESET, config: { id, plugins } }
  const definition = composed(shipped ? declaration : { insert: [declaration] })[row]!
  expect(definition.plugins).toEqual(plugins)
  await declare(ctx, definition)
  expect(await ctx.agentPresets.resolve(id)).toEqual({ id })
  const agent = await agentOn(ctx, 'new-task', id)
  expect(ctx.tools.getAll(agent).map(tool => tool.name)).toEqual(['review', 'subagent'])

  // A stored task records only the mode's id, which its Agent mounts again.
  const stored = await createLiveSession(ctx, { id: brandString<SessionId>('stored-task'), meta: { agentPreset: id } })
  const scope = createScope(ctx, {})
  expect(await ctx.agentPresets.mount(scope.ctx, ctx.agentPresets.presetForSession(stored)!)).toEqual({ id })
})

it('names the rows it left out, with the reasons, in comments above the configuration that Settings shows', async () => {
  const { ctx, dir } = await profile()
  // The reason for this row quotes the manifest, line breaks included.
  mkdirSync(join(dir, 'node_modules', 'damaged'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'damaged', 'package.json'), '{\n  damaged\n}\n')
  const declared = [...plugins, { id: 'damaged', name: 'damaged' }]
  await declare(ctx, { id: 'code-review', plugins: declared })
  const { content } = await ctx.agentPresets.readDocument('code-review')
  expect(content.split('\n').slice(0, 4)).toEqual([
    '# These rows are off, and the rest runs without them:',
    '# workflow-ptc: @deepseek-ai/dsh-workflow-ptc is no longer part of this version',
    '# tool-workflow: @deepseek-ai/dsh-tool-workflow is no longer part of this version',
    '# @deepseek-ai/dsh-gimp: @deepseek-ai/dsh-gimp is no longer part of this version',
  ])
  expect(content).toContain('\n# damaged: its declared dsh requirements cannot be validated: ')
  expect(parseEntryYaml(content)).toEqual(declared)
})

it('mounts the successor of a renamed plugin with the configuration of the row', async () => {
  const { ctx, dir, stderr } = await profile()
  const successor = join(dir, 'node_modules', '@deepseek-ai', 'dsh-tool-document')
  mkdirSync(successor, { recursive: true })
  writeFileSync(join(successor, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-tool-document', version: '1.0.0', type: 'module', exports: './index.mjs',
  }))
  writeFileSync(join(successor, 'index.mjs'), `export { name, inject, apply } from ${JSON.stringify(plugin('contribute'))}\n`)
  const declared = [{ id: 'tool-office', name: '@deepseek-ai/dsh-tool-office', config: { tool: 'office' } }]
  await declare(ctx, { id: 'standard', plugins: declared })
  expect(await ctx.agentPresets.resolve()).toEqual({ id: 'standard' })
  expect(ctx.tools.getAll(await agentOn(ctx, 'office')).map(tool => tool.name)).toEqual(['office'])
  // Nothing is lost, so nothing is reported, and the declaration stays as its author wrote it.
  expect(parseEntryYaml((await ctx.agentPresets.readDocument('standard')).content)).toEqual(declared)
  expect(stderr).not.toHaveBeenCalled()
})

it('still refuses a mode whose plugin is missing for another reason', async () => {
  const { ctx } = await profile()
  await declare(ctx, { id: 'standard', plugins: [...plugins, { id: 'mistyped', name: '@deepseek-ai/dsh-tool-documents' }] })
  const { broken } = await ctx.agentPresets.resolve()
  expect(broken).toMatch(/^mistyped \(@deepseek-ai\/dsh-tool-documents\): /)
  expect(broken).not.toContain('workflow')
  await expect(ctx.agentPresets.mount(createScope(ctx, {}).ctx)).rejects.toMatchObject({ code: 'agent-preset/invalid' })
  // None of its rows runs, so its configuration starts with them and names none as off.
  expect((await ctx.agentPresets.readDocument('standard')).content).toMatch(/^- id: review\n/)
})
