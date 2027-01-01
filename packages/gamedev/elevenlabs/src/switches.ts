/**
 * What the user turns on and off in Settings › General: voices, sound effects, and music, each with its tools. A switch
 * that is off leaves its tools out of what agents get.
 * @module @deepseek-ai/dsh-elevenlabs/src/switches
 */

/** One switch, by the field of the plugin's configuration that holds it. */
export type AudioSwitch = 'voice' | 'soundEffects' | 'music'

/** Every switch. */
export const AUDIO_SWITCHES: readonly AudioSwitch[] = ['voice', 'soundEffects', 'music']
