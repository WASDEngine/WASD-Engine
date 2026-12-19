/**
 * The prompts of a game project's tile. Start developing's choices: the cameras and art styles follow the dimension, a
 * new dimension keeps only the choices it offers too, and the prompt is the locale's sentence with the game's engine and
 * the chosen basics in it, without the gaps of what is left out, cut off where the user goes on. Keep developing's prompt
 * continues the game by its name and is cut off where the user says what to make next.
 */
import { expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import {
  cameraOption, camerasOf, chooseDimension, keepPrompt, promptText, START_DIMENSIONS, startPrompt, stylesOf, type StartChoice,
} from '../src/client/develop-prompt.ts'

const t = makeTranslate(en)

const project = { title: 'Dungeon Crawler Demo', projectDir: '/Users/me/Documents/WASD Engine/Dungeon Crawler Demo' }

/**
 * The sentence of the prompt for a choice, as the user copies it.
 * @param choice - the choice, or `advanced`.
 * @param engine - the engine that the user picked for the game.
 * @returns the sentence.
 */
function sentence(choice: StartChoice | 'advanced', engine?: string): string {
  return startPrompt(t, project, engine, choice).sentence.map(part => part.text).join('')
}

it('offers first-person and third-person only in 3D, isometric only in 2.5D, and each dimension\'s art styles', () => {
  expect(START_DIMENSIONS).toEqual(['2d', '25d', '3d'])
  expect(START_DIMENSIONS.map(camerasOf)).toEqual([
    ['side', 'topDown'],
    ['isometric', 'side'],
    ['firstPerson', 'thirdPerson', 'topDown'],
  ])
  expect(START_DIMENSIONS.map(stylesOf)).toEqual([
    ['pixel', 'handDrawn', 'vector'],
    ['pixel', 'lowPoly', 'voxel', 'toon'],
    ['lowPoly', 'toon', 'voxel', 'realistic'],
  ])
  expect(cameraOption('3d', 'firstPerson')).toBe('3d.firstPerson')
  expect(cameraOption('25d', 'side')).toBe('25d.side')
  expect(cameraOption('2d', 'firstPerson')).toBeUndefined()
  expect(cameraOption('2d', 'isometric')).toBeUndefined()
})

it('keeps the camera and art style that a new dimension offers too, and clears the others', () => {
  expect(chooseDimension({}, '3d')).toEqual({ dimension: '3d' })
  const chosen: StartChoice = { dimension: '3d', camera: 'topDown', style: 'voxel' }
  expect(chooseDimension(chosen, '2d')).toEqual({ dimension: '2d', camera: 'topDown' })
  expect(chooseDimension(chosen, '25d')).toEqual({ dimension: '25d', style: 'voxel' })
  expect(chooseDimension({ dimension: '3d', camera: 'firstPerson', style: 'lowPoly' }, '2d')).toEqual({ dimension: '2d' })
  expect(chooseDimension({ dimension: '2d', camera: 'side', style: 'pixel' }, '25d')).toEqual({ dimension: '25d', camera: 'side', style: 'pixel' })
})

it('writes the chosen basics into the sentence, leaving out the ones not chosen, and stops where the user goes on', () => {
  expect(sentence({})).toBe('Create my Dungeon Crawler Demo as a game, where the player ')
  expect(sentence({ dimension: '3d' })).toBe('Create my Dungeon Crawler Demo as a 3D game, where the player ')
  expect(sentence({ dimension: '3d', camera: 'firstPerson' })).toBe('Create my Dungeon Crawler Demo as a 3D first-person game, where the player ')
  expect(sentence({ dimension: '3d', camera: 'firstPerson', style: 'lowPoly' }))
    .toBe('Create my Dungeon Crawler Demo as a 3D first-person game in a low-poly style, where the player ')
  expect(sentence({ dimension: '2d', style: 'pixel' })).toBe('Create my Dungeon Crawler Demo as a 2D game in a pixel art style, where the player ')
  expect(sentence({ dimension: '25d', camera: 'side', style: 'toon' }))
    .toBe('Create my Dungeon Crawler Demo as a 2.5D side-scrolling game in a cel-shaded toon style, where the player ')
  // A camera that the dimension does not offer is not written.
  expect(sentence({ dimension: '2d', camera: 'firstPerson' })).toBe('Create my Dungeon Crawler Demo as a 2D game, where the player ')
})

it('names the engine that the user picked for the game, and none that the copy does not know', () => {
  expect(sentence({}, 'godot')).toBe('Create my Dungeon Crawler Demo in Godot as a game, where the player ')
  expect(sentence({ dimension: '3d', style: 'realistic' }, 'unreal'))
    .toBe('Create my Dungeon Crawler Demo in Unreal Engine as a 3D game in a realistic style, where the player ')
  expect(sentence('advanced', 'unreal')).toBe('Create my Dungeon Crawler Demo in Unreal Engine as a ')
  expect(sentence({}, 'unity')).toBe('Create my Dungeon Crawler Demo as a game, where the player ')
})

it('marks the game\'s name, its engine, and each run of chosen basics, between the locale\'s own words', () => {
  const prompt = startPrompt(t, project, 'unreal', { dimension: '3d', camera: 'thirdPerson', style: 'realistic' })
  expect(prompt.sentence).toEqual([
    { kind: 'text', text: 'Create my ' },
    { kind: 'name', text: 'Dungeon Crawler Demo' },
    { kind: 'choice', text: ' in Unreal Engine' },
    { kind: 'text', text: ' as a ' },
    { kind: 'choice', text: '3D third-person' },
    { kind: 'text', text: ' game' },
    { kind: 'choice', text: ' in a realistic style' },
    { kind: 'text', text: ', where the player ' },
  ])
  expect(prompt.tools).toBe('Use WASD Engine’s MCP tools on the game project in /Users/me/Documents/WASD Engine/Dungeon Crawler Demo, '
    + 'and pass that folder as project to each tool that takes one.')
})

it('leaves the whole game to the user in Advanced', () => {
  const prompt = startPrompt(t, project, undefined, 'advanced')
  expect(prompt.sentence).toEqual([
    { kind: 'text', text: 'Create my ' },
    { kind: 'name', text: 'Dungeon Crawler Demo' },
    { kind: 'text', text: ' as a ' },
  ])
  expect(promptText(prompt)).toBe(`${prompt.tools}\n\nCreate my Dungeon Crawler Demo as a `)
})

/** The engines that a prompt can name, and what it calls them in every language; undefined for a game without a pick. */
const ENGINES = [[undefined, ''], ['godot', 'Godot'], ['unreal', 'Unreal Engine']] as const

it('writes every locale\'s sentence with the name, the engine, each basic, and no doubled spaces', () => {
  for (const dictionary of [zh, ja, es, fr, de, ru, pt]) {
    const translate = makeTranslate(dictionary)
    for (const [engine, title] of ENGINES) {
      for (const dimension of START_DIMENSIONS) {
        for (const camera of [undefined, ...camerasOf(dimension)]) {
          for (const style of [undefined, ...stylesOf(dimension)]) {
            const choice: StartChoice = { dimension, ...camera === undefined ? {} : { camera }, ...style === undefined ? {} : { style } }
            const prompt = startPrompt(translate, project, engine, choice)
            const text = prompt.sentence.map(part => part.text).join('')
            expect(text).toContain(project.title)
            expect(text).not.toMatch(/ {2}|\u0001|\u0002|\{|\}/u)
            const choices = prompt.sentence.filter(part => part.kind === 'choice').map(part => part.text).join('')
            expect(choices).toContain(translate(`start.prompt.dimension.${dimension}`).trim())
            expect(choices).toContain(title)
            expect(prompt.tools).toContain(project.projectDir)
          }
        }
      }
      const advanced = startPrompt(translate, project, engine, 'advanced').sentence.map(part => part.text).join('')
      expect(advanced).toContain(project.title)
      expect(advanced).toContain(title)
      expect(advanced).not.toMatch(/ {2}|\u0001|\u0002|\{|\}/u)
    }
  }
})

it('continues the game by its name in Keep developing, and stops where the user says what to make next', () => {
  const prompt = keepPrompt(t, project)
  expect(prompt.sentence).toEqual([
    { kind: 'text', text: 'Keep developing my ' },
    { kind: 'name', text: 'Dungeon Crawler Demo' },
    { kind: 'text', text: '. Look at what the game has so far and keep to its style, then ' },
  ])
  expect(promptText(prompt)).toBe(`${startPrompt(t, project, undefined, {}).tools}\n\n`
    + 'Keep developing my Dungeon Crawler Demo. Look at what the game has so far and keep to its style, then ')
  for (const dictionary of [zh, ja, es, fr, de, ru, pt]) {
    const translated = keepPrompt(makeTranslate(dictionary), project)
    expect(translated.sentence.filter(part => part.kind === 'name').map(part => part.text)).toEqual([project.title])
    expect(translated.sentence.map(part => part.text).join('')).not.toMatch(/ {2}|\u0001|\u0002|\{|\}/u)
    expect(translated.tools).toContain(project.projectDir)
  }
})
