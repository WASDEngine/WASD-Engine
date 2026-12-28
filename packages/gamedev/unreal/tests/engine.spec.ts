import { describe, expect, it } from 'vitest'
import { engineRelease, releaseOf } from '../src/engine.ts'
import { fakeEngine } from './fake-build.ts'

describe('the release that projects name an engine by', () => {
  it('leaves the patch out of an engine\'s version', () => {
    expect(engineRelease({ ...fakeEngine('mac', '/build'), version: '5.10.3' })).toBe('5.10')
  })

  it.each([['5.9.0-wasd.2', '5.9'], ['5.10.1-wasd.12', '5.10']])('of WASD Engine\'s own build %s is %s', (version, release) => {
    expect(releaseOf(version)).toBe(release)
  })
})
