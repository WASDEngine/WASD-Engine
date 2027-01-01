/**
 * The switches of Settings › General for voices, sound effects, and music: whichever of them are on, Sessions and
 * connected agents have exactly those tools, no text that an agent reads names a tool it lacks, and a change while the
 * plugin runs loses nothing of the calls that are running.
 */
import { join } from 'node:path'
import GameMcpServer from '@deepseek-ai/dsh-game-mcp'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it } from 'vitest'
import { CONSENT_STATEMENT } from '../src/consent.ts'
import { mcpDescription, mcpInstructions } from '../src/guide.ts'
import { elevenLabsMcpProvider } from '../src/mcp.ts'
import { AUDIO_SWITCHES, type AudioSwitch } from '../src/switches.ts'
import type { ElevenLabsToolHost } from '../src/tools.ts'
import { callTool, compose, text, type Composition } from './composition.ts'

/** The tools of each switch. */
const TOOLS: Readonly<Record<AudioSwitch, readonly string[]>> = {
  voice: ['elevenlabs_voices', 'elevenlabs_speech', 'elevenlabs_clone_voice', 'elevenlabs_delete_voice'],
  soundEffects: ['elevenlabs_sound_effect'],
  music: ['elevenlabs_music'],
}
const ALL_TOOLS = AUDIO_SWITCHES.flatMap(name => TOOLS[name])

/** Every combination of the switches, from none on to all on. */
const COMBINATIONS: ReadonlyArray<readonly AudioSwitch[]> = Array.from(
  { length: 2 ** AUDIO_SWITCHES.length }, (_, bits) => AUDIO_SWITCHES.filter((_name, index) => (bits >> index) % 2 === 1),
)

let composition: Composition | undefined

afterEach(async () => {
  await composition?.cleanup()
  composition = undefined
})

/** Whether each switch is on, as the Settings page saves them. */
function saved(on: readonly AudioSwitch[]): Record<AudioSwitch, boolean> {
  return { voice: on.includes('voice'), soundEffects: on.includes('soundEffects'), music: on.includes('music') }
}

describe('the audio switches', () => {
  it('give Sessions and connected agents the tools of the switches that are on, and no other', async () => {
    const current = composition = await compose()
    const { ctx, work } = current
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(GameMcpServer, GameMcpServer.Config({ dataRoot: join(work, '.game-mcp'), port: 0 }))
    for (const on of [...COMBINATIONS, AUDIO_SWITCHES, []]) {
      await current.save(saved(on))
      const expected = ALL_TOOLS.filter(name => on.some(audio => TOOLS[audio].includes(name)))
      expect(ALL_TOOLS.filter(name => ctx.tools.get(name) !== undefined), `Sessions with ${on.join(', ')}`).toEqual(expected)
      expect(ALL_TOOLS.filter(name => ctx.gameMcp.toolOwner(name)?.provider === 'elevenlabs'), `connected agents with ${on.join(', ')}`).toEqual(expected)
    }
  })

  it('refuse a call of a tool that is off before any request', async () => {
    const current = composition = await compose({ music: false })
    const result = await callTool(current, 'elevenlabs_music', { prompt: 'calm piano', path: 'audio/theme.mp3' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('unknown tool "elevenlabs_music"')
    expect(current.api.requests).toEqual([])
  })

  it('leave no text that names a tool an agent lacks, or speaks of what it cannot make', () => {
    const host = { generationTimeoutMs: 1000, musicTimeoutMs: 1000, defaultLoudness: -20 } as ElevenLabsToolHost
    for (const on of COMBINATIONS.filter(switches => switches.length > 0)) {
      const provider = elevenLabsMcpProvider(host, new Set(on))
      const offered = provider.tools().map(tool => tool.name)
      const named = [provider.description, provider.instructions, JSON.stringify(provider.tools().map(tool => tool.definition))]
        .flatMap(words => words?.match(/elevenlabs_[a-z_]*[a-z]/gu) ?? [])
      expect(offered, on.join(', ')).toEqual(expect.arrayContaining([...new Set(named)]))
      const guide = `${provider.description} ${provider.instructions}`
      expect([/voice|speech|clone/iu.test(guide), /sound effect|\.wav/iu.test(guide), /music|piece/iu.test(guide)], on.join(', '))
        .toEqual([on.includes('voice'), on.includes('soundEffects'), on.includes('music')])
    }
  })

  it('pin what connected agents read with one switch on, and with two', () => {
    const texts = (...on: AudioSwitch[]) => [mcpDescription(new Set(on)), mcpInstructions(-20, new Set(on))]
    expect(texts('voice')).toEqual([
      'Make voices, and clone the user\'s own voices.',
      'ElevenLabs makes voices for the user\'s game. '
      + 'elevenlabs_voices finds voices for characters in ElevenLabs\' Voice Library by description, gender, age, accent, and use case, or lists ElevenLabs\' default voices, '
      + 'and elevenlabs_speech speaks one line in a voice with Eleven v4 Turbo. '
      + 'Every file is named by an absolute path, such as <game project>/audio/voices/guard_halt.mp3, and no tool overwrites a file unless replace is true. '
      + 'Prefer .mp3 for speech, and give each character one voice. '
      + 'elevenlabs_clone_voice clones a voice from 1 to 5 recordings of one speaker for the user\'s account alone; Pro and Max accounts keep up to 3, and elevenlabs_delete_voice frees one. '
      + `Before a clone, show your user this statement and pass consent: true only if they confirm it: "${CONSENT_STATEMENT}"`,
    ])
    expect(texts('soundEffects')).toEqual([
      'Make sound effects, many sounds in one call.',
      'ElevenLabs makes sound effects for the user\'s game. '
      + 'All of a game\'s sound effects are one elevenlabs_sound_effect call: items, each with duration_seconds, and style. '
      + 'The tool cuts the silence at both ends, sets every .wav to one loudness, -20 LUFS unless you pass loudness, and returns one table and one picture of the waveforms. '
      + 'Judge the set from them: do not call audio_review for each file, and do not make a sound again for its level or a late start, which the tool has fixed. '
      + 'Make a sound again only when it is the wrong sound, such as 1 hit where you asked for 2, a hit that comes late in the file, or a loop whose seam clicks. '
      + 'Give each item the loudness it should play at beside the others, such as -28 for footsteps and -14 for an explosion, '
      + 'so the game\'s code plays every .wav at full volume; when another agent writes the code, name in your reply the files that loop. '
      + 'Every file is named by an absolute path, such as <game project>/audio/sfx/door_open.wav, or by a path relative to a set\'s absolute folder, '
      + 'and no tool overwrites a file unless replace is true. '
      + 'Prefer .wav for sound effects.',
    ])
    expect(texts('music')).toEqual([
      'Make music.',
      'ElevenLabs makes music for the user\'s game. '
      + 'elevenlabs_music composes one piece per call as .mp3, with ACE Music v1 Flash (credit: ACE Music, https://acemusic.ai), Stable Audio 3 Medium, '
      + 'or Music v2.5, and names the model; measure the pieces in one audio_review call with paths. '
      + 'When another agent writes the game\'s code, name in your reply the loudness audio_review measured for each piece. '
      + 'Every file is named by an absolute path, such as <game project>/audio/music/theme.mp3, and no tool overwrites a file unless replace is true. '
      + 'Prefer .mp3 for music.',
    ])
    expect(texts('voice', 'music')[0]).toBe('Make voices and music, and clone the user\'s own voices.')
    expect(texts('soundEffects', 'music')[0]).toBe('Make sound effects and music, many sounds in one call.')
  })

  it('keep the files of running calls taken when a switch changes, so no second call pays to overwrite one', async () => {
    const current = composition = await compose()
    const answered = Promise.withResolvers<undefined>()
    const arrived = new Promise<void>((resolve) => {
      current.api.hold = () => {
        resolve()
        return answered.promise
      }
    })
    const first = callTool(current, 'elevenlabs_sound_effect', { prompt: 'rain', path: 'audio/rain.wav', duration_seconds: 1 })
    await arrived
    await current.save({ music: false })
    const second = await callTool(current, 'elevenlabs_sound_effect', { prompt: 'rain', path: 'audio/rain.wav', duration_seconds: 1 })
    expect(text(second)).toContain('Another call is making audio/rain.wav now; wait for it, or choose another path.')
    answered.resolve(undefined)
    expect((await first).isError).toBe(false)
    expect(current.api.requests).toHaveLength(1)
  })
})
