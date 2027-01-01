// @vitest-environment jsdom
/**
 * Playing the Asset Library's sounds: a sound is asked for as it is first played and goes on from where it was paused,
 * another one takes its place, a link that arrives after the reader moved on starts nothing, and a sound that cannot be
 * played says so.
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { LibraryPlayer } from '../src/client/library/player.ts'
import { pending, ScriptedAudio } from './library-fixtures.client.ts'

afterEach(() => { vi.unstubAllGlobals() })

function bench(linkOf: (id: string) => Promise<string | undefined> = async id => `https://files.test/${id}`) {
  ScriptedAudio.made.length = 0
  ScriptedAudio.refuses = false
  vi.stubGlobal('Audio', ScriptedAudio)
  const links = vi.fn(linkOf)
  const player = new LibraryPlayer(links)
  onTestFinished(() => { player.close() })
  const audio = (): ScriptedAudio => {
    const [made] = ScriptedAudio.made
    if (made === undefined) throw new Error('nothing was played')
    return made
  }
  return { player, links, audio, state: () => player.state.getSnapshot() }
}

describe('the library’s player', () => {
  it('asks for a sound as it is first played, and goes on from where it was paused', async () => {
    const { player, links, audio, state } = bench()
    expect(state()).toEqual({ id: undefined, status: 'paused', position: 0, length: 0 })
    const playing = player.play('drop', true)
    expect(state()).toMatchObject({ id: 'drop', status: 'loading' })
    await playing
    audio().tell('durationchange', { duration: 4 })
    audio().tell('timeupdate', { currentTime: 1.5 })
    expect(state()).toEqual({ id: 'drop', status: 'playing', position: 1.5, length: 4 })
    expect(audio()).toMatchObject({ src: 'https://files.test/drop', loop: true })
    player.pause()
    expect(state()).toEqual({ id: 'drop', status: 'paused', position: 1.5, length: 4 })
    await player.play('drop', true)
    expect(state().status).toBe('playing')
    expect(links).toHaveBeenCalledTimes(1)
    audio().tell('ended')
    expect(state()).toMatchObject({ status: 'paused', position: 0 })
    expect(ScriptedAudio.made).toHaveLength(1)
  })

  it('plays one sound at a time, each from its own link', async () => {
    const { player, audio, state } = bench()
    await player.play('drop', true)
    audio().tell('timeupdate', { currentTime: 1 })
    await player.play('theme', false)
    expect(audio()).toMatchObject({ src: 'https://files.test/theme', loop: false })
    expect(state()).toEqual({ id: 'theme', status: 'playing', position: 0, length: 0 })
  })

  it('moves to another place of what plays, and to none before something played', async () => {
    const { player, audio, state } = bench()
    player.seek(3)
    expect(state().position).toBe(0)
    await player.play('theme', false)
    player.seek(12.5)
    expect(audio().currentTime).toBe(12.5)
    expect(state().position).toBe(12.5)
  })

  it('starts nothing with a link that arrives after it was paused or something else was played', async () => {
    const slow = pending<string | undefined>()
    const { player, audio, state } = bench(async id => id === 'slow' ? await slow.promise : `https://files.test/${id}`)
    const first = player.play('slow', false)
    player.pause()
    expect(state()).toEqual({ id: undefined, status: 'paused', position: 0, length: 0 })
    const second = player.play('slow', false)
    await player.play('drop', false)
    slow.resolve('https://files.test/slow')
    await Promise.all([first, second])
    expect(audio().src).toBe('https://files.test/drop')
    expect(state()).toMatchObject({ id: 'drop', status: 'playing' })
  })

  it('says when a sound has no link, is refused, or breaks off, and asks for it again', async () => {
    const { player, links, audio, state } = bench()
    links.mockResolvedValueOnce(undefined)
    await player.play('drop', false)
    expect(state()).toMatchObject({ id: 'drop', status: 'failed' })
    ScriptedAudio.refuses = true
    await player.play('drop', false)
    expect(state().status).toBe('failed')
    ScriptedAudio.refuses = false
    await player.play('drop', false)
    expect(state().status).toBe('playing')
    audio().tell('error')
    expect(state().status).toBe('failed')
    expect(links).toHaveBeenCalledTimes(3)
  })

  it('lets go of its file as it closes, and hears nothing of it any more', async () => {
    const { player, audio, state } = bench()
    await player.play('drop', false)
    const played = audio()
    player.close()
    expect(played).toMatchObject({ src: '', loads: 1 })
    played.tell('timeupdate', { currentTime: 3 })
    expect(state()).toEqual({ id: undefined, status: 'paused', position: 0, length: 0 })
  })
})
