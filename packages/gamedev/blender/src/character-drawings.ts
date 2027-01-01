/**
 * The drawings that a character is built from: what the image service is asked to draw, and the folder that keeps the
 * drawings until the character is finished. `py/wasd_character/drawings.py` reads them, so a change of what a sheet
 * shows needs one there too.
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { CharacterSpec, DrawImageRequest, DrawImageResult } from '@deepseek-ai/dsh-game-mcp'

/** The code of the failures that the agent can do something about, which `game_create_character` gives all others too. */
export const CREATOR_FAILED = 'GAME_CHARACTER_CREATOR_FAILED'

/** The sheets of drawings, by the names that the reader gives them. */
export const SHEETS = ['body', 'sides', 'relief', 'body_parts', 'sides_parts'] as const

/** One of {@link SHEETS}. */
export type Sheet = typeof SHEETS[number]

/** Folder under `dataRoot` that holds the drawings of each character that is not finished. */
export const DRAWINGS_FOLDER = 'characters'

/** The sheet that each one is drawn from; the first is drawn from the description, and from the picture if there is one. */
const SOURCES: Readonly<Record<Sheet, Sheet | undefined>> = {
  body: undefined, sides: 'body', relief: 'body', body_parts: 'body', sides_parts: 'sides',
}

/** The sheets that only refine the model, which can do without them. */
const OPTIONAL: ReadonlySet<Sheet> = new Set(['relief', 'body_parts', 'sides_parts'])

/** What a drawing's file is called: its sheet, the id of the model that drew it, and its type. */
const DRAWING = /^(?<sheet>[a-z_]+)@(?<model>.+)\.(?:png|jpeg|webp)$/u

type Look = Pick<CharacterSpec, 'description' | 'picture' | 'tail' | 'cape'>

const EVEN_LIGHT = 'Flat even light from all sides, no cast shadow, no gloss, no ground.'
const SAME_PLACES = 'Keep both figures in exactly the same place, size, pose and outline, pixel for pixel.'

function partsPrompt({ tail, cape }: Look): string {
  return [
    'The sheet shows a character twice. Repaint this sheet as a flat color map of its parts, for a computer to read.',
    SAME_PLACES,
    ...cape ? ['Every pixel of the cape that hangs behind the body, its outside and its lining, wherever it shows, is pure red.'] : [],
    ...tail ? ['Every pixel of the tail, from where it leaves the body to its tip, is pure blue.'] : [],
    `All the rest of the figure, with its skin, hair, clothes and gear, is pure white${cape
      ? ', and so is cloth that hangs in front of the body, such as a tabard, an apron or a sash'
      : ''}.`,
    'The backdrop is pure black. Three flat colors only: no shading, no texture, no outlines, no gradients.',
  ].join(' ')
}

/** What the image service is asked to draw. An image model reads these texts, so their words decide what the sheets show. */
const PROMPTS: Readonly<Record<Sheet, (look: Look) => string>> = {
  body: ({ description, picture, tail }) => [
    'Character model sheet for 3D modelling: the same character twice, side by side in two equal halves, at the same size and the same foot level.',
    'Left half: seen exactly from the front. Right half: seen exactly from the back. Orthographic, no perspective, camera at mid-height.',
    'Pose, the same in both: standing straight, legs apart with a clear gap between them, feet pointing forward, both arms stretched straight '
    + 'out to the sides at shoulder height, elbows straight, palms turned to face the front with the thumbs up, all fingers straight and spread '
    + 'wide apart with clear gaps between every two fingers. Empty hands, nothing held.',
    // A tail that is only mentioned would grow on every character.
    ...tail
      ? ['The tail points straight back, away from the front: the body hides it completely in the front view, and the back view sees it end-on in the middle.']
      : [],
    EVEN_LIGHT,
    'Each figure complete with a clear margin around it, nothing cut off, nothing touching the edges or the other figure. No text, no lines, no borders.',
    picture === undefined
      ? 'The character:'
      : 'The character: the one in the attached picture, with the same face, build, clothes, colors and art style, but without its surroundings and '
        + 'with nothing in its hands. In words:',
    description,
  ].join(' '),
  sides: ({ tail }) => [
    'Side views of the exact character in the attached model sheet: same build, clothes, colors and proportions, drawn at the same size and the '
    + 'same foot level as there. Two figures side by side in two equal halves. Left half: exact profile, facing left. Right half: exact profile, '
    + 'facing right. The body stands straight, both feet flat and side by side, pointing the way the body faces, so the near leg covers the far leg.',
    ...tail ? ['The tail reaches straight back, clear of the legs.'] : [],
    'This sheet leaves the arms out, as on a tailor\'s dummy: each shoulder ends in a smooth rounded cap in the colors of the shoulder, and the '
    + 'whole side of the chest, waist and hip is visible with nothing in front of it. Orthographic, no perspective, camera at mid-height.',
    EVEN_LIGHT,
    'Each figure complete with a clear margin around it. No text, no lines, no borders.',
  ].join(' '),
  relief: () => [
    'The sheet shows a character from the front and from the back. Repaint this sheet as a grayscale depth map rendered from the 3D model.',
    SAME_PLACES,
    'Every pixel\'s brightness shows only its distance to the camera: the parts nearest to the camera are white, parts further back are darker '
    + 'gray, the backdrop is pure black. Smooth continuous gradients over the rounded forms, no color, no texture, no paint, no light and shadow, '
    + 'no outlines.',
  ].join(' '),
  body_parts: partsPrompt,
  sides_parts: partsPrompt,
}

/** A figure that the builder can use, for an agent whose character none of the drawings made one of. */
const WHAT_WORKS = 'Describe a figure that stands upright on two legs and has two arms and nothing in its hands.'

/** Makes one drawing, through `ctx.gameImages`. */
export type Draw = (request: DrawImageRequest) => Promise<DrawImageResult>

interface Drawing {
  readonly path: string
  /** Id of the image model that drew it. */
  readonly model: string
}

/**
 * Delete the drawings of characters that were not finished within a time.
 * @param dataRoot - Blender's data folder.
 * @param keepMs - how long they are kept.
 */
export async function sweepDrawings(dataRoot: string, keepMs: number): Promise<void> {
  const root = join(dataRoot, DRAWINGS_FOLDER)
  const folders = await readdir(root).catch((): string[] => [])
  await Promise.all(folders.map(async (name) => {
    const folder = join(root, name)
    try {
      if (Date.now() - (await stat(folder)).mtimeMs > keepMs) await rm(folder, { recursive: true, force: true })
    } catch (_kept) {
      // EACCES, EPERM, or EBUSY: the next start tries again.
    }
  }))
}

/**
 * The drawings for one character. They are kept under the request that they were made for, so that the same call again,
 * as after a failure, goes on with those that are there.
 */
export class CharacterDrawings {
  /** How often this call may still have each sheet drawn. */
  private readonly left = new Map<Sheet, number>()
  /** What was wrong with a sheet's last drawing. */
  private readonly faults = new Map<Sheet, string>()

  private constructor(
    private readonly folder: string, private readonly drawings: Map<Sheet, Drawing>, private readonly look: Look,
    private readonly most: number, private readonly make: Draw,
  ) {}

  /**
   * Open the folder of a character's drawings.
   * @param dataRoot - Blender's data folder.
   * @param path - the GLB that the character is made for.
   * @param look - what the character looks like.
   * @param most - how often a call may have one sheet drawn.
   * @param draw - makes a drawing.
   * @returns the drawings that are there.
   * @throws the file system's error when the picture cannot be read.
   */
  static async open(dataRoot: string, path: string, look: Look, most: number, draw: Draw): Promise<CharacterDrawings> {
    const picture = look.picture === undefined ? undefined : createHash('sha256').update(await readFile(look.picture)).digest('hex')
    const request = JSON.stringify([path, picture, ...SHEETS.map(sheet => PROMPTS[sheet](look))])
    const folder = join(dataRoot, DRAWINGS_FOLDER, createHash('sha256').update(request).digest('hex').slice(0, 32))
    await mkdir(folder, { recursive: true })
    const drawings = new Map<Sheet, Drawing>()
    for (const file of await readdir(folder)) {
      const { sheet: name, model } = DRAWING.exec(file)?.groups ?? {}
      const sheet = SHEETS.find(known => known === name)
      if (sheet !== undefined && model !== undefined) drawings.set(sheet, { path: join(folder, file), model })
    }
    return new CharacterDrawings(folder, drawings, look, most, draw)
  }

  /**
   * The drawings that are there.
   * @returns the path of each, by its sheet.
   */
  files(): Partial<Record<Sheet, string>> {
    return Object.fromEntries([...this.drawings].map(([sheet, { path }]) => [sheet, path]))
  }

  /**
   * Who drew them.
   * @returns the ids of the image models, each once.
   */
  models(): string[] {
    return [...new Set([...this.drawings.values()].map(({ model }) => model))].sort()
  }

  /**
   * What the builder may send back.
   * @returns the sheets that this call may have drawn again.
   */
  redrawable(): Sheet[] {
    return SHEETS.filter(sheet => this.remaining(sheet) > 0)
  }

  /**
   * Draw those of some sheets that are missing, at once, but each after the one that it is drawn from. One that the
   * character can do without stays missing when the service declined every try that this call has for it.
   * @param sheets - the sheets.
   * @throws {HarnessError} when the service did so for another one; the image tools' own error for any other failure.
   *   The drawings that were made by then are kept.
   */
  async draw(sheets: readonly Sheet[]): Promise<void> {
    const ends = new Map<Sheet, Promise<void>>()
    for (const sheet of SHEETS) {
      if (!sheets.includes(sheet) || this.drawings.has(sheet)) continue
      const source = SOURCES[sheet]
      ends.set(sheet, (async () => {
        if (source !== undefined) await ends.get(source)
        const declined = await this.drawOne(sheet)
        if (declined === undefined || OPTIONAL.has(sheet)) return
        throw new HarnessError(`The image service declined to draw the character. ${declined} Describe the character in other words.`, CREATOR_FAILED)
      })())
    }
    const failed = (await Promise.allSettled(ends.values())).find(end => end.status === 'rejected')
    if (failed !== undefined) throw failed.reason
  }

  /**
   * Give up drawings that the builder could not use, and those that were drawn from them.
   * @param problems - what is wrong with each.
   * @throws {HarnessError} when this call may not have one of them drawn again.
   */
  async reject(problems: Readonly<Partial<Record<Sheet, string>>>): Promise<void> {
    for (const sheet of SHEETS) {
      const problem = problems[sheet]
      const source = SOURCES[sheet]
      if (problem === undefined && (source === undefined || this.drawings.has(source))) continue
      const drawing = this.drawings.get(sheet)
      if (drawing === undefined) continue
      this.drawings.delete(sheet)
      await rm(drawing.path, { force: true })
      if (problem === undefined) continue
      this.faults.set(sheet, problem)
      if (this.remaining(sheet) > 0) continue
      throw new HarnessError(`None of the drawings of the character could be used: in the last one, ${problem}. ${WHAT_WORKS}`, CREATOR_FAILED)
    }
  }

  /** Delete the drawings once the character is finished. */
  async finish(): Promise<void> {
    // A folder that stays is deleted once its time is over.
    await rm(this.folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }

  private remaining(sheet: Sheet): number {
    return this.left.get(sheet) ?? this.most
  }

  /** Have a sheet drawn until it is there or this call has no try left for it. Returns why the service declined the last one. */
  private async drawOne(sheet: Sheet): Promise<string | undefined> {
    const source = SOURCES[sheet]
    const from = source === undefined ? this.look.picture : this.drawings.get(source)?.path
    const fault = this.faults.get(sheet)
    const prompt = `${PROMPTS[sheet](this.look)}${fault === undefined ? '' : ` An earlier drawing could not be used: ${fault}.`}`
    let declined = ''
    while (this.remaining(sheet) > 0) {
      this.left.set(sheet, this.remaining(sheet) - 1)
      const drawn = await this.make({
        prompt, images: from === undefined ? [] : [from], aspectRatio: '16:9', size: '2K', transparent: sheet === 'body' || sheet === 'sides',
      })
      if (drawn.ok) {
        const path = join(this.folder, `${sheet}@${drawn.model}.${drawn.format}`)
        const part = join(this.folder, `.${randomUUID()}`)
        await writeFile(part, drawn.data)
        await rename(part, path)
        this.drawings.set(sheet, { path, model: drawn.model })
        return undefined
      }
      declined = drawn.reason
    }
    return declined
  }
}
