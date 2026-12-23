/**
 * WASDEngine fork guard: every plugin that a row could name in a WASD Engine release is still one that a row can name,
 * or is in one of the two lists that app-boot applies to the modes and profiles that go on naming it. The releases are
 * the `v*` tags of the checkout. A shallow clone, such as the one of the fork's checks, has none, so the comparison
 * skips there; `wasdengine/FORK.md` runs this spec after every upstream merge.
 */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { RENAMED_PLUGINS, RETIRED_PLUGINS } from '../src/index.ts'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..')

/** The generated list of the packages that a row can name, which every release since 0.1.2 ships in a skill. */
const PLUGIN_LIST = 'packages/preset/agent-preset/skills/dsh-doc/references/packages.md'

/**
 * Plugins that moved to another package while theirs stays installed as a library, so neither list can apply. Only the
 * shipped compositions ever named the Session store, now `@deepseek-ai/dsh-session-store`: a Host runs one of it.
 */
const MOVED_PLUGINS: readonly string[] = ['@deepseek-ai/dsh-session']

function git(...args: string[]): string | undefined {
  const { status, stdout } = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  return status === 0 ? stdout : undefined
}

/** The package names of one plugin list. */
function pluginNames(list: string): string[] {
  return [...list.matchAll(/^\| `(@deepseek-ai\/[^`]+)` \|/gmu)].map(match => match[1]!)
}

const current = new Set(pluginNames(readFileSync(join(repoRoot, PLUGIN_LIST), 'utf8')))

/** The plugins of each release that ships the list, by tag, oldest first. */
const releases = (git('tag', '--list', 'v[0-9]*', '--merged', 'HEAD', '--sort=creatordate') ?? '').split('\n').flatMap((tag) => {
  const list = tag === '' ? undefined : git('show', `${tag}:${PLUGIN_LIST}`)
  return list === undefined ? [] : [{ tag, plugins: pluginNames(list) }]
})

describe('plugins of earlier releases', () => {
  it('are listed once, and only while no row can name them, with a successor that a row can name', () => {
    // Fewer names than a release has means that the list moved or changed its format, and the comparison reads nothing.
    expect(current.size).toBeGreaterThan(300)
    const listed = [...RENAMED_PLUGINS.keys(), ...RETIRED_PLUGINS]
    expect(new Set(listed).size).toBe(listed.length)
    expect(listed.filter(name => current.has(name))).toEqual([])
    expect([...RENAMED_PLUGINS.values()].filter(name => !current.has(name))).toEqual([])
  })

  it.skipIf(releases.length === 0)('are all still plugins of this version, renamed, or retired', () => {
    const unknown = releases.flatMap(({ tag, plugins }) => plugins
      .filter(name => !current.has(name) && !RENAMED_PLUGINS.has(name) && !RETIRED_PLUGINS.has(name) && !MOVED_PLUGINS.includes(name))
      .map(name => `${name} (${tag})`))
    expect(unknown).toEqual([])
    expect(releases.at(-1)!.plugins.length).toBeGreaterThan(300)
  })
})
