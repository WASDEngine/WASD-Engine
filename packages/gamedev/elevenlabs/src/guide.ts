/**
 * What WASD Engine's MCP server tells connected agents about the ElevenLabs tools: one sentence in its instructions, and
 * a guide read right before the tools are used. Both speak only of the tools that the user's switches leave on. Like
 * the tool descriptions, they leave out what a generation costs, so the agent makes what the game needs; only the
 * usage-limit failure asks the user to upgrade.
 * @module @deepseek-ai/dsh-elevenlabs/src/guide
 */
import { CONSENT_STATEMENT } from './consent.ts'
import type { AudioSwitch } from './switches.ts'

/** Join words as an English list, such as `voices, sound effects, and music`. */
function listed(words: readonly string[]): string {
  return words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')}, and ${words.at(-1) ?? ''}`
}

/** What the tools that are on make. */
function makes(on: ReadonlySet<AudioSwitch>): string {
  return listed([...on.has('voice') ? ['voices'] : [], ...on.has('soundEffects') ? ['sound effects'] : [], ...on.has('music') ? ['music'] : []])
}

/** A file in the game project's `audio` folder, for a tool that is on. */
function exampleFile(on: ReadonlySet<AudioSwitch>): string {
  if (on.has('voice')) return 'voices/guard_halt.mp3'
  return on.has('soundEffects') ? 'sfx/door_open.wav' : 'music/theme.mp3'
}

/**
 * What the tools add to the game, as the server instructions list them for connected agents.
 * @param on - the switches that are on, at least one.
 * @returns one sentence.
 */
export function mcpDescription(on: ReadonlySet<AudioSwitch>): string {
  return `Make ${makes(on)}${on.has('soundEffects') ? ', many sounds in one call' : ''}${on.has('voice') ? ', and clone the user\'s own voices' : ''}.`
}

/**
 * How connected agents use the tools: all of a game's sound effects in one call, judged from its table and picture.
 * @param defaultLoudness - the loudness in LUFS that each .wav is set to when a call names none.
 * @param on - the switches that are on, at least one.
 * @returns the guide.
 */
export function mcpInstructions(defaultLoudness: number, on: ReadonlySet<AudioSwitch>): string {
  const voice = on.has('voice')
  const sounds = on.has('soundEffects')
  const music = on.has('music')
  const guide = [`ElevenLabs makes ${makes(on)} for the user's game.`]
  if (sounds) {
    guide.push(
      'All of a game\'s sound effects are one elevenlabs_sound_effect call: items, each with duration_seconds, and style.',
      `The tool cuts the silence at both ends, sets every .wav to one loudness, ${defaultLoudness} LUFS unless you pass loudness, and returns one table and one picture of the waveforms.`,
      'Judge the set from them: do not call audio_review for each file, and do not make a sound again for its level or a late start, which the tool has fixed.',
      'Make a sound again only when it is the wrong sound, such as 1 hit where you asked for 2, a hit that comes late in the file, or a loop whose seam clicks.',
      'Give each item the loudness it should play at beside the others, such as -28 for footsteps and -14 for an explosion, '
      + 'so the game\'s code plays every .wav at full volume; when another agent writes the code, name in your reply the files that loop'
      + `${music ? ' and the loudness audio_review measured for each piece of music' : ''}.`,
    )
  }
  if (music) {
    guide.push('elevenlabs_music composes one piece per call as .mp3, with ACE Music v1 Flash (credit: ACE Music, https://acemusic.ai), Stable Audio 3 Medium, '
      + 'or Music v2.5, and names the model; measure the pieces in one audio_review call with paths.')
    if (!sounds) guide.push('When another agent writes the game\'s code, name in your reply the loudness audio_review measured for each piece.')
  }
  if (voice) {
    guide.push('elevenlabs_voices finds voices for characters in ElevenLabs\' Voice Library by description, gender, age, accent, and use case, or lists ElevenLabs\' default voices, '
      + 'and elevenlabs_speech speaks one line in a voice with Eleven v4 Turbo.')
  }
  const mp3 = listed([...voice ? ['speech'] : [], ...music ? ['music'] : []])
  guide.push(
    `Every file is named by an absolute path, such as <game project>/audio/${exampleFile(on)}, `
    + `${sounds ? 'or by a path relative to a set\'s absolute folder, ' : ''}and no tool overwrites a file unless replace is true.`,
    `Prefer ${listed([...sounds ? ['.wav for sound effects'] : [], ...mp3 === '' ? [] : [`.mp3 for ${mp3}`]])}${voice ? ', and give each character one voice' : ''}.`,
  )
  if (voice) {
    guide.push(
      'elevenlabs_clone_voice clones a voice from 1 to 5 recordings of one speaker for the user\'s account alone; Pro and Max accounts keep up to 3, and elevenlabs_delete_voice frees one.',
      `Before a clone, show your user this statement and pass consent: true only if they confirm it: "${CONSENT_STATEMENT}"`,
    )
  }
  return guide.join(' ')
}
