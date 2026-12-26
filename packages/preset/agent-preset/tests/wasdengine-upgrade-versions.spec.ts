/**
 * WASDEngine fork guard: the upgrade reference of the `dsh-doc` skill names the upstream version that each WASD Engine
 * release contains, and the first directory of WASD Engine's own upgrade guides. Upstream files its guides by its own
 * versions, while an installation reports WASD Engine's, by which the fork files its guides.
 * The releases are the `v*` tags of the checkout. A shallow clone, such as the one of the fork's checks, has none, so
 * only the merged version is compared there; `wasdengine/FORK.md` runs this spec after every upstream merge.
 */

import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..')
const reference = readFileSync(join(repoRoot, 'packages/preset/agent-preset/skills/dsh-doc/references/upgrading.md'), 'utf8')

/** The version of the upstream merge that this checkout contains. */
const merged = readFileSync(join(repoRoot, 'wasdengine/upstream-version.txt'), 'utf8').trim()

/** The rows of the reference's table: WASD Engine releases, and the upstream version that they contain. */
const rows = [...reference.matchAll(/^\| (.*\d) \| (.*\d) \|$/gmu)].map(([, releases, version]) => [releases, version])

function git(...args: string[]): string | undefined {
  const { status, stdout } = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' })
  return status === 0 ? stdout.trim() : undefined
}

/** Each release of this checkout in version order, with the upstream version that it contains where Git can tell. */
const releases = (git('tag', '--list', '--merged', 'HEAD', '--sort=version:refname') ?? '').split('\n')
  .filter(tag => /^v[\d.]+$/u.test(tag)).map(tag => ({
    release: tag.slice('v'.length),
    // The releases up to 1.2.3 hold no record of the version; upstream's tag of it is the newest one in their history.
    version: git('show', `${tag}:wasdengine/upstream-version.txt`)
      ?? git('describe', '--tags', '--abbrev=0', '--match', 'dsh-v*', tag)?.slice('dsh-v'.length),
  }))

/** Whether the checkout has the tags of all releases, and each tells its upstream version. */
const complete = releases.some(({ release }) => release === '0.1.0') && releases.every(({ version }) => version !== undefined)

describe('the upstream versions in the upgrade reference', () => {
  it('end with the merged version, for every release after those of the row before', () => {
    const lastRelease = /\S+$/u.exec(rows.at(-2)?.[0] ?? '')?.[0]
    expect(rows.at(-1)).toEqual([`after ${lastRelease}`, merged])
  })

  it('stand beside the first directory of WASD Engine\'s own guides', () => {
    // Upstream numbers its releases below 1.0.0, and WASD Engine wrote its first guide for the upgrade from a later one.
    const own = readdirSync(join(repoRoot, 'docs/upgrade-guide')).filter(name => /^v[1-9]/u.test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    expect(reference).toContain(`the \`upgrade-guide/v<T>/\` directories from \`${own[0]}\` on`)
  })

  it.skipIf(!complete)('are those of the releases', () => {
    const contained = Map.groupBy(releases.filter(({ version }) => version !== merged), ({ version }) => version)
    expect(rows.slice(0, -1)).toEqual([...contained].map(([version, group]) => {
      const [first, last] = [group[0]!.release, group.at(-1)!.release]
      return [first === last ? last : `${first} to ${last}`, version]
    }))
  })
})
