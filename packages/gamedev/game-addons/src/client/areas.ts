/**
 * The parts of a game that WASD Engine improves, as the add-ons' pages show them, one page for each part: what each
 * page's frame shows and which add-ons, or tools, do the part's work. Most frames show one scene made twice from one
 * brief, without and with WASD Engine, from the same camera, and the user drags the divider between them; Gameplay
 * shows one picture, made with WASD Engine, with a note on each thing its add-ons make happen; Audio has sounds to play,
 * each made both ways, over the tavern scene they come from. Every add-on of the catalog belongs to exactly one part,
 * so the pages together list the whole catalog. The copy of each part is in the `gameAddons` dictionaries under
 * `areas.<key>`.
 */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import audioBackdrop from './assets/areas/audio.webp'
import effectsWaveWith from './assets/areas/audio-effects-with.svg'
import effectsWaveWithout from './assets/areas/audio-effects-without.svg'
import effectsWith from './assets/areas/audio-effects-with.mp3'
import effectsWithout from './assets/areas/audio-effects-without.mp3'
import musicWaveWith from './assets/areas/audio-music-with.svg'
import musicWaveWithout from './assets/areas/audio-music-without.svg'
import musicWith from './assets/areas/audio-music-with.mp3'
import musicWithout from './assets/areas/audio-music-without.mp3'
import sceneWaveWith from './assets/areas/audio-scene-with.svg'
import sceneWaveWithout from './assets/areas/audio-scene-without.svg'
import sceneWith from './assets/areas/audio-scene-with.mp3'
import sceneWithout from './assets/areas/audio-scene-without.mp3'
import voiceWaveWith from './assets/areas/audio-voice-with.svg'
import voiceWaveWithout from './assets/areas/audio-voice-without.svg'
import voiceWith from './assets/areas/audio-voice-with.mp3'
import voiceWithout from './assets/areas/audio-voice-without.mp3'
import charactersWith from './assets/areas/characters-with.webp'
import charactersWithout from './assets/areas/characters-without.webp'
import environmentsWith from './assets/areas/environments-with.webp'
import environmentsWithout from './assets/areas/environments-without.webp'
import gameplay from './assets/areas/gameplay.webp'
import interfaceWith from './assets/areas/interface-with.webp'
import interfaceWithout from './assets/areas/interface-without.webp'
import physicsWith from './assets/areas/physics-with.webp'
import physicsWithout from './assets/areas/physics-without.webp'
import elevenLabsLogo from './assets/areas/tool-elevenlabs.svg'
import superColliderLogo from './assets/areas/tool-supercollider.svg'

/** A version of a scene or a sound: made without WASD Engine, or with it. */
export type AreaSide = 'without' | 'with'

/** Both versions, in the order the frames show them. */
export const AREA_SIDES: readonly AreaSide[] = ['without', 'with']

/** Pixel size of every picture: 16:9, as the frame that shows them. */
export const AREA_PICTURE_SIZE = { width: 1600, height: 900 } as const

/** How long each version of a sound plays until its file says so: the tavern scene they come from lasts 8 seconds. */
export const AREA_SOUND_SECONDS = 8

/** Key of a part whose frame shows one scene made twice. */
export type CompareAreaKey = 'environments' | 'characters' | 'physics' | 'interface'

/** Key of a part of a game. */
export type AreaKey = CompareAreaKey | 'gameplay' | 'audio'

/** Key of a note on the Gameplay picture. */
export type AreaCalloutKey = 'quests' | 'people' | 'items' | 'conversations'

/** Key of a sound on the Audio page. */
export type AreaSoundKey = 'voice' | 'effects' | 'music' | 'scene'

/** Slug of a tool that WASD Engine comes with for a part that no add-on does. */
export type AreaToolSlug = 'elevenlabs' | 'supercollider'

/**
 * A note on the Gameplay picture: what the player sees happen, beside the thing that does it, and the catalog ids of
 * the add-ons that make it happen, which are among the part's. `x` and `y` place the note's top left corner, in
 * percent of the picture's width and height.
 */
export interface AreaCallout {
  readonly key: AreaCalloutKey
  readonly x: number
  readonly y: number
  readonly addons: readonly string[]
}

/** A sound on the Audio page: both versions' clips and their waveforms. */
export interface AreaSound {
  readonly key: AreaSoundKey
  readonly clips: Readonly<Record<AreaSide, string>>
  readonly waves: Readonly<Record<AreaSide, string>>
}

/** A tool that WASD Engine comes with, listed where other pages list their add-ons; its blurb is copy. */
export interface AreaTool {
  readonly slug: AreaToolSlug
  /** The product's name, which no language translates. */
  readonly name: string
  readonly homepage: string
  readonly logo: string
}

/**
 * What every part has: `addons` are catalog ids in the order the page lists them, the ones that show the part best
 * first; a part that no add-on does lists `tools` in their place.
 */
interface AreaWork {
  readonly addons: readonly string[]
  readonly tools: readonly AreaTool[]
}

/** A part whose frame shows one scene made twice, both pictures from the same camera, with the divider between them. */
export interface CompareArea extends AreaWork {
  readonly kind: 'compare'
  readonly key: CompareAreaKey
  readonly pictures: Readonly<Record<AreaSide, string>>
}

/** The part whose frame shows one picture, made with WASD Engine, with a note on each thing its add-ons make happen. */
export interface CalloutArea extends AreaWork {
  readonly kind: 'callouts'
  readonly key: 'gameplay'
  readonly picture: string
  readonly callouts: readonly AreaCallout[]
}

/** The part whose frame holds sounds to play, each made both ways, over the scene they come from. */
export interface ListenArea extends AreaWork {
  readonly kind: 'listen'
  readonly key: 'audio'
  readonly backdrop: string
  readonly sounds: readonly AreaSound[]
}

/** One part of a game. */
export type Area = CompareArea | CalloutArea | ListenArea

function sound(key: AreaSoundKey, without: string, withClip: string, waveWithout: string, waveWith: string): AreaSound {
  return { key, clips: { without, with: withClip }, waves: { without: waveWithout, with: waveWith } }
}

/** The parts, in the order of the pages; there is at least one. */
export const AREAS: readonly [Area, ...Area[]] = [
  {
    kind: 'compare',
    key: 'environments',
    pictures: { without: environmentsWithout, with: environmentsWith },
    addons: [
      'lite-terrain', 'wasd-water', 'wasd-weather', 'wasd-look', 'wasd-light', 'wasd-materials', 'sky3d',
      'simple-grass-textured', 'protonscatter', 'sapling-tree-gen', 'wasd-decals', 'mirror3d', 'wasd-bake-blender',
      'ant-landscape', 'road-generator', 'simple-dungeons', 'gaea', 'better-terrain', 'smartshape2d', 'ldtk-importer',
      'yati',
    ],
    tools: [],
  },
  {
    kind: 'compare',
    key: 'characters',
    pictures: { without: charactersWithout, with: charactersWith },
    addons: [
      'mpfb', 'rigify', 'universal-animation-library', 'universal-animation-library-2', 'wasd-character', 'wasd-face',
      'wasd-crowd', 'sofluffy', 'vrm', 'importality',
    ],
    tools: [],
  },
  {
    kind: 'compare',
    key: 'physics',
    pictures: { without: physicsWithout, with: physicsWith },
    addons: [
      'easy-vehicle-physics', 'active-ragdoll', 'drop-in-ragdoll', 'voronoi-shatter', 'wasd-cloth', 'wasd-cloth-blender',
      'extra-import-hints',
    ],
    tools: [],
  },
  {
    kind: 'callouts',
    key: 'gameplay',
    picture: gameplay,
    // Each note was made to happen in the scene: the guard chases the thief once he steps into the view cone, and
    // buying from the merchant takes the price from the gold.
    callouts: [
      { key: 'quests', x: 2.6, y: 22.5, addons: ['godot-state-charts'] },
      { key: 'people', x: 27, y: 46, addons: ['beehave'] },
      { key: 'items', x: 76.5, y: 60, addons: ['gloot'] },
      { key: 'conversations', x: 74.5, y: 77.5, addons: ['dialogue-manager'] },
    ],
    addons: [
      'beehave', 'godot-state-charts', 'dialogue-manager', 'gloot', 'starter-kit-3d-platformer', 'starter-kit-fps',
      'starter-kit-racing', 'gut', 'gdunit4',
    ],
    tools: [],
  },
  {
    kind: 'compare',
    key: 'interface',
    pictures: { without: interfaceWithout, with: interfaceWith },
    addons: [
      'wasd-ui', 'wasd-fx', 'phantom-camera', 'shaker', 'trail-renderer', 'wasd-post', 'controller-icons',
      'maaacks-menus-template', 'wasd-loading',
    ],
    tools: [],
  },
  {
    kind: 'listen',
    key: 'audio',
    backdrop: audioBackdrop,
    sounds: [
      sound('voice', voiceWithout, voiceWith, voiceWaveWithout, voiceWaveWith),
      sound('effects', effectsWithout, effectsWith, effectsWaveWithout, effectsWaveWith),
      sound('music', musicWithout, musicWith, musicWaveWithout, musicWaveWith),
      sound('scene', sceneWithout, sceneWith, sceneWaveWithout, sceneWaveWith),
    ],
    addons: [],
    tools: [
      { slug: 'elevenlabs', name: 'ElevenLabs', homepage: 'https://elevenlabs.io', logo: elevenLabsLogo },
      { slug: 'supercollider', name: 'SuperCollider', homepage: 'https://supercollider.github.io', logo: superColliderLogo },
    ],
  },
]

/**
 * The pictures of a part's frame, which a page may load ahead of showing it.
 * @param area - the part.
 * @returns the URLs of its pictures.
 */
export function areaPictures(area: Area): readonly string[] {
  switch (area.kind) {
    case 'compare': return [area.pictures.without, area.pictures.with]
    case 'callouts': return [area.picture]
    case 'listen': return [area.backdrop]
    default: return assertNever(area, 'Area.kind')
  }
}

/** How many add-ons the pages list: the whole catalog, as each add-on belongs to one part. */
export const AREA_ADDON_COUNT = AREAS.reduce((count, area) => count + area.addons.length, 0)
