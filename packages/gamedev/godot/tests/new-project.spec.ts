/**
 * The `project.godot` that starts a new game for another plugin: it holds the settings that the MCP server's
 * instructions name for a new game, takes the folder's name for the game's, and never replaces a file that is there.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { godotMcpProvider } from '../src/mcp.ts'
import { createGodotProject, newGodotProject } from '../src/new-project.ts'
import { parseProjectSettings } from '../src/project.ts'

let root: string

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'dsh-godot-new-project-')) })

afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it.each([
  { release: '4.8', features: '"4.8", "Forward Plus"', settings: 'Godot 4.8, Forward+ rendering, Jolt Physics, and a 1280 x 720 window' },
  { release: undefined, features: '"Forward Plus"', settings: 'Forward+ rendering, Jolt Physics, and a 1280 x 720 window' },
])('sets a new game up as the instructions for connected agents say, for the release $release', ({ release, features, settings }) => {
  const project = newGodotProject('Space "Frogs" \\ 2', release)
  expect(project.settings).toBe(settings)
  const lines = project.text.split('\n')
  expect(lines[0]).toBe('config_version=5')
  expect(lines).toContain(`config/features=PackedStringArray(${features})`)
  expect(parseProjectSettings(project.text)).toEqual({ name: 'Space "Frogs" \\ 2' })
  const { engine } = godotMcpProvider({ startLimitMs: 0 } as never, () => Promise.resolve({ kind: 'libgodot', state: 'ready' }), release)
  const named = [...String(engine?.newProject).matchAll(/[a-z0-9_/]+\/[a-z_]+=(?:"[^"]*"|\d+)/gu)].map(([setting]) => setting)
  expect(named).toHaveLength(7)
  for (const setting of named) expect(lines).toContain(setting)
})

it('names the game for its folder, and leaves a project.godot that is there as it is', async () => {
  const dir = join(root, 'Space Frogs')
  await mkdir(dir)
  const started = await createGodotProject(dir, '4.8')
  expect(started).toEqual(newGodotProject('Space Frogs', '4.8'))
  expect(await readFile(join(dir, 'project.godot'), 'utf8')).toBe(started?.text)
  await writeFile(join(dir, 'project.godot'), 'config_version=5\n')
  expect(await createGodotProject(dir, '4.8')).toBeUndefined()
  expect(await readFile(join(dir, 'project.godot'), 'utf8')).toBe('config_version=5\n')
  await expect(createGodotProject(join(root, 'absent'), '4.8')).rejects.toMatchObject({ code: 'ENOENT' })
})
