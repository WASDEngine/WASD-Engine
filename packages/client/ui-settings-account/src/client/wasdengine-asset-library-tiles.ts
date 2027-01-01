/**
 * The app's own pictures for the Asset Library's preview (fork-owned; `wasdengine/FORK.md` lists the fork changes),
 * which show in place of shared assets while accounts share too few (wasdengine-asset-library-pictures.ts): what a
 * game's assets look like, 3D models, 2D art, textures, sounds, and music. The models were built with the Blender tools'
 * `wasd_model` library, the 2D art is cut from the pictures of the project dialog (`ui-game-mcp`), and the wood and brick
 * textures come from the CC0 sets of the Blender tools.
 */
import artCoins from './assets/wasdengine-library/art-coins.webp'
import artHero from './assets/wasdengine-library/art-hero.webp'
import artInk from './assets/wasdengine-library/art-ink.webp'
import artIsland from './assets/wasdengine-library/art-island.webp'
import artMap from './assets/wasdengine-library/art-map.webp'
import artPixel from './assets/wasdengine-library/art-pixel.webp'
import barrel from './assets/wasdengine-library/model-barrel.webp'
import boat from './assets/wasdengine-library/model-boat.webp'
import burger from './assets/wasdengine-library/model-burger.webp'
import cactus from './assets/wasdengine-library/model-cactus.webp'
import campfire from './assets/wasdengine-library/model-campfire.webp'
import car from './assets/wasdengine-library/model-car.webp'
import chest from './assets/wasdengine-library/model-chest.webp'
import cottage from './assets/wasdengine-library/model-cottage.webp'
import crystals from './assets/wasdengine-library/model-crystals.webp'
import helmet from './assets/wasdengine-library/model-helmet.webp'
import lantern from './assets/wasdengine-library/model-lantern.webp'
import mushrooms from './assets/wasdengine-library/model-mushrooms.webp'
import pine from './assets/wasdengine-library/model-pine.webp'
import potion from './assets/wasdengine-library/model-potion.webp'
import robot from './assets/wasdengine-library/model-robot.webp'
import rocket from './assets/wasdengine-library/model-rocket.webp'
import shield from './assets/wasdengine-library/model-shield.webp'
import slime from './assets/wasdengine-library/model-slime.webp'
import sword from './assets/wasdengine-library/model-sword.webp'
import musicTheme from './assets/wasdengine-library/music-theme.svg'
import soundLaser from './assets/wasdengine-library/sound-laser.svg'
import soundSteps from './assets/wasdengine-library/sound-steps.svg'
import soundVoice from './assets/wasdengine-library/sound-voice.svg'
import textureBrick from './assets/wasdengine-library/texture-brick.webp'
import textureLava from './assets/wasdengine-library/texture-lava.webp'
import textureWater from './assets/wasdengine-library/texture-water.webp'
import textureWood from './assets/wasdengine-library/texture-wood.webp'

/** The rows of the preview from the top, each with its square pictures from the left. */
export const ASSET_LIBRARY_ROWS: readonly (readonly string[])[] = [
  [chest, artIsland, robot, soundLaser, cottage, potion, textureLava, car, pine, artHero, textureWood],
  [slime, sword, artMap, crystals, musicTheme, burger, textureBrick, rocket, helmet, artCoins, lantern],
  [mushrooms, artPixel, shield, soundSteps, campfire, boat, textureWater, barrel, artInk, soundVoice, cactus],
]
