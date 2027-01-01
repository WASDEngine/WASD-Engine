/**
 * `model_generate` as a Session's agent calls it: the real tool runtime and executor run each call against a fake WASD
 * Engine API with the account's token. A call makes a model of an image and saves it into the Session's working
 * directory, or starts it for a later call, which saves it by its task. The specs cover the arguments that are refused
 * before anything is sent, the failures that pass by themselves and those that end a call, with what each leaves for a
 * later one, and a cancelled call, which cancels only the task that it started.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ModelGeneration from '../src/index.ts'
import { compose, generate, text, TOKEN, type Composition } from './composition.ts'
import { cutout, modelFile, photo, taskId } from './fixtures.ts'

let composition: Composition | undefined

afterEach(async () => {
  await composition?.cleanup()
  composition = undefined
})

/** A composition with an image of a golem in its working directory. */
async function composed(config: Parameters<typeof compose>[0] = {}): Promise<Composition> {
  composition = await compose(config)
  await writeFile(join(composition.work, 'golem.png'), await cutout().png().toBuffer())
  return composition
}

/** The files of the working directory but for the image. */
async function files({ work }: Composition): Promise<string[]> {
  const entries = await readdir(work, { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(work.length + 1)).filter(name => name !== 'golem.png').sort()
}

/** The requests of a fake API, without what they carried. */
function lines({ api }: Composition): string[] {
  return api.requests.map(request => request.line)
}

const START = 'POST /v1/3d/generate'
const LOOK = `GET /v1/3d/tasks/${taskId(1)}`
const CANCEL = `DELETE /v1/3d/tasks/${taskId(1)}`
const FILE = `GET /files/${taskId(1)}.glb`

const GOLEM = { image: 'golem.png', path: 'models/golem.glb' }

/** What a result says about how to save the model of the first task at the golem's path. */
const RESUME = `The model is not lost: to save it without making or charging it again, call model_generate with task_id "${taskId(1)}" and path "models/golem.glb".`

/** The size of the fake's file as results give it. */
const SIZE = `${String(Math.max(1, Math.round(modelFile().byteLength / 1024)))} KB`

const SAVED = `Saved models/golem.glb (${SIZE}), a textured 3D model made by Kandinsky3D: 29,998 triangles, 0.8 m wide, 1.8 m high, and 0.45 m deep. `
  + 'It stands on the ground at its origin, faces +Z, and is one mesh without a skeleton. Look at it with asset_view before you use it.'

/** The API's answer to a start while the account has as many models in the making as it may. */
const BUSY = { status: 429, message: 'This account already has 2 3D models being made or waiting, the most at once. Wait for one to finish, then try again.' }

/** What a cancelled call's result carries in place of a value. */
const ABORTED = { name: 'AbortError', code: 'ABORTED' }

describe('model_generate with image and path', () => {
  it('makes a model of the image with the account\'s token, waits for it, and saves it under the working directory', async () => {
    const current = await composed()
    const { api, work } = current
    api.reports = [{ status: 'queued' }, { status: 'running', progress: 40 }, { status: 'success' }]
    const result = await generate(current, GOLEM)
    expect(text(result)).toBe(SAVED)
    expect(result.isError).toBe(false)
    expect(result.value).toEqual({
      status: 'saved', path: join(work, 'models', 'golem.glb'), file: 'models/golem.glb', bytes: api.file.byteLength, replaced: false, model: 'kandinsky3d',
      facts: { triangles: 29_998, width: 0.8, height: 1.8, depth: 0.45 },
    })
    expect(result.meta).toEqual({ models: ['kandinsky3d'] })
    expect(await readFile(join(work, 'models', 'golem.glb'))).toEqual(api.file)
    expect(await files(current)).toEqual(['models/golem.glb'])
    // The link of the file is a secret of its own, so the account's token never goes to it.
    expect(api.requests).toEqual([
      { line: START, token: TOKEN, body: { image: { mime_type: 'image/png', data: (await readFile(join(work, 'golem.png'))).toString('base64') }, faces: 30_000 } },
      { line: LOOK, token: TOKEN, body: undefined },
      { line: LOOK, token: TOKEN, body: undefined },
      { line: LOOK, token: TOKEN, body: undefined },
      { line: FILE, token: undefined, body: undefined },
    ])
  })

  it('passes on the most triangles and the height, up to their limits', async () => {
    const current = await composed()
    const limits = [{ faces: 1_000, height: 0.01 }, { faces: 100_000, height: 1_000 }, { faces: 5_000 }, { height: 2 }]
    for (const [index, more] of limits.entries()) {
      expect(text(await generate(current, { ...GOLEM, path: `golem_${String(index)}.glb`, ...more }))).toContain('Saved ')
    }
    const starts = current.api.requests.filter(request => request.line === START).map(request => request.body)
    expect(starts).toMatchObject([...limits.slice(0, 3), { faces: 30_000, height: 2 }])
    expect(starts[2]).not.toHaveProperty('height')
  })

  it('sends a PNG or WebP image as it is, and any other as one upright PNG image within the limits', async () => {
    const current = await composed()
    const { api, work } = current
    const webp = await cutout(300, 200).webp().toBuffer()
    // Orientation 6 turns the picture a quarter to the right, so it stands 200 wide and 300 high.
    const turned = await cutout(300, 200).png().withMetadata({ orientation: 6 }).toBuffer()
    const cases = [
      ['a.webp', webp, { mime: 'image/webp', width: 300, height: 200, same: true }],
      ['large.png', await cutout(4096, 1024).png().toBuffer(), { mime: 'image/png', width: 2048, height: 512, same: false }],
      ['turned.png', turned, { mime: 'image/png', width: 200, height: 300, same: false }],
      ['a.avif', await cutout(300, 200).avif({ lossless: true }).toBuffer(), { mime: 'image/png', width: 300, height: 200, same: false }],
    ] as const
    for (const [name, data, expected] of cases) {
      await writeFile(join(work, name), data)
      expect(text(await generate(current, { image: name, path: `${name}.glb` })), name).toContain('Saved ')
      const { image } = api.requests.findLast(request => request.line === START)?.body as { image: { mime_type: string; data: string } }
      const sent = Buffer.from(image.data, 'base64')
      const meta = await sharp(sent).metadata()
      expect({ mime: image.mime_type, width: meta.width, height: meta.height, same: sent.equals(data) }, name).toEqual(expected)
      expect(meta.hasAlpha, name).toBe(true)
    }
  })

  it('replaces an existing file only with replace: true, and leaves the old one while the new one is made or fails', async () => {
    const current = await composed()
    const { api, work } = current
    const path = join(work, 'golem.glb')
    await writeFile(path, 'the old model')
    const refused = await generate(current, { image: 'golem.png', path: 'golem.glb' })
    expect(text(refused)).toBe('Error: golem.glb already exists. Pass replace: true to overwrite it, or choose another path.')
    expect(api.requests).toEqual([])
    api.reports = [{ status: 'failed', error: 'The image shows no object.' }]
    await generate(current, { image: 'golem.png', path: 'golem.glb', replace: true })
    expect(await readFile(path, 'utf8')).toBe('the old model')
    api.reports = [{ status: 'success' }]
    const replaced = await generate(current, { image: 'golem.png', path: 'golem.glb', replace: true })
    expect(text(replaced)).toContain(`Saved golem.glb (${SIZE}, in place of the earlier file), a textured 3D model made by Kandinsky3D`)
    expect(replaced.value).toMatchObject({ replaced: true })
    expect(await readFile(path)).toEqual(api.file)
  })

  it('lets only one of two calls make a model for one path', async () => {
    const current = await composed()
    const { api } = current
    const held = Promise.withResolvers<undefined>()
    api.hold = held.promise
    const first = generate(current, GOLEM)
    await vi.waitFor(() => { expect(lines(current)).toEqual([START]) })
    const second = await generate(current, GOLEM)
    expect(text(second)).toBe('Error: models/golem.glb already exists as an empty file, which another model_generate call may still be making. '
      + 'Pass replace: true to overwrite it, or choose another path.')
    held.resolve(undefined)
    expect(text(await first)).toBe(SAVED)
    expect(lines(current).filter(line => line === START)).toHaveLength(1)
  })

  it('saves a file whose mesh it cannot read, without its triangles and size', async () => {
    const current = await composed()
    current.api.file = Buffer.from('a model in a format of the future')
    const result = await generate(current, GOLEM)
    expect(text(result)).toBe('Saved models/golem.glb (1 KB), a textured 3D model made by Kandinsky3D. It stands on the ground at its origin, faces +Z, and is one '
      + 'mesh without a skeleton. Look at it with asset_view before you use it.')
    expect(result.value).not.toHaveProperty('facts')
  })
})

describe('model_generate\'s refusals', () => {
  it('refuses arguments that do not fit together and files it cannot use, before anything is sent', async () => {
    const current = await composed()
    const { work, api } = current
    await writeFile(join(work, 'photo.png'), await photo())
    await writeFile(join(work, 'notes.txt'), 'a golem')
    await mkdir(join(work, 'folder.glb'))
    const task = { task_id: taskId(1), path: 'golem.glb' }
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ path: 'golem.glb' }, 'Pass image, a picture of the object on a transparent background, or the task_id of a model that an earlier call started.'],
      [{ ...task, image: 'golem.png' }, 'Pass image to start a new model, or task_id to go on with one, not both.'],
      [{ ...task, faces: 5_000 }, 'faces and height are for a new model; leave them out with task_id.'],
      [{ ...task, height: 2 }, 'faces and height are for a new model; leave them out with task_id.'],
      [{ ...task, task_id: '../../account' }, 'task_id must be one that a result of model_generate named.'],
      [{ image: 'golem.png' }, 'Pass path, the .glb file to save the model to, or wait: false to go on before it is finished.'],
      [{ task_id: taskId(1) }, 'Pass path, the .glb file to save the model to, or wait: false to go on before it is finished.'],
      [{ image: 'golem.png', path: 'golem.gltf' }, 'path must end in .glb, not "golem.gltf".'],
      [{ image: 'golem.png', path: 'golem', wait: false }, 'path must end in .glb, not "golem".'],
      [{ image: 'golem.png', path: 'folder.glb', replace: true }, 'folder.glb is a folder; pass the path of a file.'],
      [{ ...GOLEM, faces: 999 }, 'faces must be an integer from 1000 to 100000.'],
      [{ ...GOLEM, faces: 100_001 }, 'faces must be an integer from 1000 to 100000.'],
      [{ ...GOLEM, height: 0 }, 'height must be from 0.01 to 1000 meters.'],
      [{ ...GOLEM, height: 1_000.5 }, 'height must be from 0.01 to 1000 meters.'],
      [{ ...GOLEM, image: 'dragon.png' }, 'dragon.png does not exist.'],
      [{ ...GOLEM, image: 'folder.glb' }, 'folder.glb is not a file.'],
      [{ ...GOLEM, image: 'notes.txt' }, 'notes.txt is not an image file WASD Engine can read; use a PNG or WebP file.'],
      [{ ...GOLEM, image: 'photo.png' }, 'photo.png has no transparent background, so the model could not tell the object from what is around it. '
        + 'Make the image with image_generate and transparent: true, or cut the object out of it.'],
    ]
    for (const [args, message] of cases) {
      const result = await generate(current, args)
      expect(text(result), JSON.stringify(args)).toBe(`Error: ${message}`)
      expect(result.error?.info, JSON.stringify(args)).toEqual({ name: 'ModelGenerationError', code: 'MODEL3D_REFUSED' })
    }
    expect(api.requests).toEqual([])
    expect(await files(current)).toEqual(['notes.txt', 'photo.png'])
  })

  it('asks for a sign-in while signed out, before the image leaves the computer', async () => {
    const current = await composed()
    current.account.signedIn = false
    const result = await generate(current, GOLEM)
    expect(text(result)).toBe('Error: WASD Engine is signed out, and 3D models are made through the signed-in account. Ask the user to sign in to WASD Engine, then try again.')
    expect(result.error?.info).toMatchObject({ code: 'MODEL3D_ACCOUNT' })
    expect(current.api.requests).toEqual([])
    expect(await files(current)).toEqual([])
  })
})

describe('model_generate with wait: false and task_id', () => {
  it('starts a model and returns its task, which a later call saves without starting another', async () => {
    const current = await composed()
    current.api.reports = [{ status: 'running', progress: 10 }, { status: 'success' }]
    const started = await generate(current, { image: 'golem.png', wait: false })
    expect(text(started)).toBe('The model was started. It takes about 10 minutes, longer while others wait before it. Go on with other work, then call '
      + `model_generate with task_id "${taskId(1)}" and path: that call waits until the model is finished and saves it, without making or charging it again.`)
    expect(started.value).toEqual({ status: 'queued', taskId: taskId(1), started: true })
    expect(started.meta).toEqual({ models: [] })
    expect(lines(current)).toEqual([START])
    const saved = await generate(current, { task_id: ` ${taskId(1)} `, path: 'models/golem.glb' })
    expect(text(saved)).toBe(SAVED)
    expect(saved.meta).toEqual({ models: ['kandinsky3d'] })
    expect(lines(current)).toEqual([START, LOOK, LOOK, FILE])
  })

  it('checks and names the path that a start gives, without holding it', async () => {
    const current = await composed()
    const started = await generate(current, { ...GOLEM, wait: false })
    expect(text(started)).toContain(`then call model_generate with task_id "${taskId(1)}" and path "models/golem.glb": that call waits`)
    expect(started.value).toEqual({ status: 'queued', taskId: taskId(1), started: true, file: 'models/golem.glb' })
    expect(await files(current)).toEqual([])
    await mkdir(join(current.work, 'models'))
    await writeFile(join(current.work, 'models', 'golem.glb'), 'an old model')
    expect(text(await generate(current, { ...GOLEM, wait: false }))).toBe('Error: models/golem.glb already exists. Pass replace: true to overwrite it, or choose '
      + 'another path.')
  })

  it('says how far a model is, and saves it once it is finished when the call names a path', async () => {
    const current = await composed()
    current.api.reports = [{ status: 'queued' }, { status: 'running', progress: 55 }, { status: 'success' }]
    await generate(current, { image: 'golem.png', wait: false })
    const look = async (args: Record<string, unknown> = {}) => await generate(current, { task_id: taskId(1), wait: false, ...args })
    const queued = await look()
    expect(text(queued)).toBe(`It waits for its turn. Go on with other work, then call model_generate with task_id "${taskId(1)}" and path: `
      + 'that call waits until the model is finished and saves it, without making or charging it again.')
    const running = await look({ path: 'models/golem.glb' })
    expect(text(running)).toContain(`It is 55% done. Go on with other work, then call model_generate with task_id "${taskId(1)}" and path "models/golem.glb": `)
    expect(running.value).toEqual({ status: 'running', taskId: taskId(1), started: false, progress: 55, file: 'models/golem.glb' })
    const finished = await look()
    expect(text(finished)).toBe(`The model is finished. To save it, call model_generate with task_id "${taskId(1)}" and path.`)
    expect(finished.value).toEqual({ status: 'finished', taskId: taskId(1), started: false })
    expect(await files(current)).toEqual([])
    expect(text(await look({ path: 'models/golem.glb' }))).toBe(SAVED)
    expect(await files(current)).toEqual(['models/golem.glb'])
  })

  it('passes on what the API says of a task that it does not have', async () => {
    const current = await composed()
    const result = await generate(current, { task_id: taskId(7), path: 'golem.glb' })
    expect(text(result)).toBe(`Error: There is no 3D task ${taskId(7)} on this account. Tasks are deleted after a week.`)
    expect(result.error?.info).toMatchObject({ code: 'MODEL3D_REQUEST' })
    expect(await files(current)).toEqual([])
  })

  it('passes the API\'s busy answer on at once', async () => {
    const current = await composed()
    current.api.failures.start.push(BUSY)
    const result = await generate(current, { image: 'golem.png', wait: false })
    expect(text(result)).toBe(`Error: ${BUSY.message}`)
    expect(result.error?.info).toMatchObject({ code: 'MODEL3D_BUSY' })
    expect(lines(current)).toEqual([START])
  })
})

describe('model_generate\'s failures', () => {
  it('says why a model could not be made, which costs nothing, and gives its path up', async () => {
    const current = await composed()
    current.api.reports = [{ status: 'running', progress: 20 }, { status: 'failed', error: 'The image shows no object.' }]
    const result = await generate(current, GOLEM)
    expect(text(result)).toBe('Error: The 3D model could not be made, and cost nothing: The image shows no object.')
    expect(result.error?.info).toEqual({ name: 'ModelGenerationError', code: 'MODEL3D_FAILED' })
    expect(await readdir(current.work)).toEqual(['golem.png'])
  })

  it('leaves a model that takes longer than the longest wait to a later call', async () => {
    const current = await composed({ waitMs: 200 })
    current.api.reports = [{ status: 'running', progress: 30 }]
    const result = await generate(current, GOLEM)
    expect(text(result)).toBe(`Error: The model is not finished after 0 minutes, and is still being made. ${RESUME}`)
    expect(result.error?.info).toMatchObject({ code: 'MODEL3D_UNFINISHED' })
    expect(await readdir(current.work)).toEqual(['golem.png'])
    expect(lines(current)).not.toContain(CANCEL)
  })

  it('starts again while the API is busy', async () => {
    const current = await composed()
    current.api.failures.start.push(BUSY, BUSY)
    expect(text(await generate(current, GOLEM))).toBe(SAVED)
    expect(lines(current)).toEqual([START, START, START, LOOK, FILE])
  })

  it('gives the API\'s own words when it is busy until the longest wait ends', async () => {
    const current = await composed({ waitMs: 100 })
    current.api.failures.start.push(...Array.from({ length: 1_000 }, () => BUSY))
    const result = await generate(current, GOLEM)
    expect(text(result)).toBe(`Error: ${BUSY.message}`)
    expect(result.error?.info).toMatchObject({ code: 'MODEL3D_BUSY' })
    expect(await readdir(current.work)).toEqual(['golem.png'])
  })

  it('looks again after failures that pass, and after six in a row leaves the model to a later call', async () => {
    const current = await composed()
    const passing = [{ status: 502 }, { status: 503, message: 'Try again.' }, { status: 429, message: 'Busy.' }, { status: 500 }, { status: 504 }]
    current.api.failures.look.push(...passing)
    expect(text(await generate(current, GOLEM))).toBe(SAVED)
    current.api.failures.look.push(...passing, { status: 502 })
    const result = await generate(current, { ...GOLEM, path: 'other.glb' })
    expect(text(result)).toBe('Error: WASD Engine did not take the request (HTTP 502). Try again later. The model is not lost: to save it without making or '
      + `charging it again, call model_generate with task_id "${taskId(2)}" and path "other.glb".`)
    expect(result.error?.info).toMatchObject({ code: 'MODEL3D_UNAVAILABLE' })
    expect(await files(current)).toEqual(['models/golem.glb'])
  })

  it('downloads a file again that did not arrive whole, and after three times leaves the model to a later call', async () => {
    const current = await composed()
    const { api } = current
    api.damaged = 1
    api.failures.file.push({ status: 403 })
    expect(text(await generate(current, GOLEM))).toBe(SAVED)
    expect(lines(current)).toEqual([START, LOOK, FILE, LOOK, FILE, LOOK, FILE])
    api.damaged = 3
    const result = await generate(current, { ...GOLEM, path: 'other.glb' })
    expect(text(result)).toBe('Error: The download of the 3D model brought other bytes than WASD Engine made. The model is not lost: to save it without making or '
      + `charging it again, call model_generate with task_id "${taskId(2)}" and path "other.glb".`)
    expect(text(result)).not.toContain('signature')
    expect(await files(current)).toEqual(['models/golem.glb'])
  })

  it('says that a finished model could not be saved, and how to save it elsewhere', async () => {
    const current = await composed()
    current.api.reports = [{ status: 'running', progress: 90 }]
    const failing = generate(current, GOLEM)
    await vi.waitFor(() => { expect(lines(current)).toContain(LOOK) })
    // A file takes the place of the folder that the model goes into, which no write can go through.
    await rm(join(current.work, 'models'), { recursive: true })
    await writeFile(join(current.work, 'models'), '')
    current.api.failures.look.push({ status: 500 })
    current.api.finish(taskId(1))
    const result = await failing
    expect(text(result)).toMatch(/^Error: The model could not be saved as models\/golem\.glb: E[A-Z]+: .+\. The model is not lost: /su)
    expect(text(result)).toContain(RESUME)
    expect(result.error?.info).toMatchObject({ code: 'MODEL3D_NOT_SAVED' })
    expect(text(await generate(current, { task_id: taskId(1), path: 'golem.glb' }))).toContain('Saved golem.glb (')
  })

  it('passes on the API\'s own words for a start that it refuses', async () => {
    const current = await composed()
    const { api, account } = current
    const cases: Array<[{ readonly status: number; readonly message?: string }, string, string]> = [
      [{ status: 402, message: 'Usage limit reached: your AI usage refreshes on January 3 (UTC).' }, 'MODEL3D_USAGE_LIMIT',
        'Usage limit reached: your AI usage refreshes on January 3 (UTC). Pass this on to the user, then try again once they have more AI usage.'],
      [{ status: 400, message: 'image: the object in the image is too small: at least 32 pixels, and better 1,000, across.' }, 'MODEL3D_REQUEST',
        'image: the object in the image is too small: at least 32 pixels, and better 1,000, across.'],
      [{ status: 503, message: 'The 3D model service is not available now. Make the model another way, such as in Blender, instead of asking for it again.' },
        'MODEL3D_UNAVAILABLE', 'The 3D model service is not available now. Make the model another way, such as in Blender, instead of asking for it again.'],
      [{ status: 401, message: 'Sign in again.' }, 'MODEL3D_ACCOUNT', 'The WASD Engine sign-in has expired. Ask the user to sign in to WASD Engine again, then try again.'],
      [{ status: 403, message: 'Confirm your email address first.' }, 'MODEL3D_ACCOUNT', 'Confirm your email address first.'],
      // A server on the way answered, which may have passed the request on.
      [{ status: 504 }, 'MODEL3D_UNAVAILABLE', 'WASD Engine did not take the request (HTTP 504). Try again later. The model may be in the making all the same, and is '
        + 'charged once it is finished.'],
      [{ status: 413 }, 'MODEL3D_REQUEST', 'WASD Engine did not take the request (HTTP 413). Try again later.'],
    ]
    for (const [failure, code, message] of cases) {
      api.failures.start.push(failure)
      const result = await generate(current, GOLEM)
      expect(text(result), String(failure.status)).toBe(`Error: ${message}`)
      expect(result.error?.info, String(failure.status)).toEqual({ name: 'ModelGenerationError', code })
    }
    expect(account.rejected).toEqual([TOKEN])
    expect(lines(current)).toEqual(cases.map(() => START))
    expect(await readdir(current.work)).toEqual(['golem.png'])
  })
})

describe('a cancelled model_generate call', () => {
  it('cancels the task that it started and gives its path up', async () => {
    const current = await composed()
    current.api.reports = [{ status: 'running', progress: 10 }]
    const controller = new AbortController()
    const call = generate(current, GOLEM, controller.signal)
    await vi.waitFor(() => { expect(lines(current)).toContain(LOOK) })
    controller.abort()
    expect((await call).error?.info).toEqual(ABORTED)
    expect(lines(current).at(-1)).toBe(CANCEL)
    expect(await readdir(current.work)).toEqual(['golem.png'])
  })

  it('waits for the answer to a start under way, which names the task to cancel', async () => {
    const current = await composed()
    for (const args of [GOLEM, { image: 'golem.png', wait: false }]) {
      const held = Promise.withResolvers<undefined>()
      current.api.hold = held.promise
      current.api.requests.length = 0
      const controller = new AbortController()
      const call = generate(current, args, controller.signal)
      await vi.waitFor(() => { expect(lines(current)).toEqual([START]) })
      controller.abort()
      held.resolve(undefined)
      expect((await call).error?.info).toEqual(ABORTED)
      expect(lines(current)).toEqual([START, expect.stringMatching(/^DELETE /u)])
    }
    expect(await readdir(current.work)).toEqual(['golem.png'])
  })

  it('leaves a task that it only took up as it is, also when cancelling fails', async () => {
    const current = await composed()
    current.api.reports = [{ status: 'running', progress: 10 }]
    await generate(current, { image: 'golem.png', wait: false })
    const controller = new AbortController()
    const call = generate(current, { task_id: taskId(1), path: 'golem.glb' }, controller.signal)
    await vi.waitFor(() => { expect(lines(current)).toContain(LOOK) })
    controller.abort()
    expect((await call).error?.info).toEqual(ABORTED)
    expect(lines(current)).not.toContain(CANCEL)
    current.api.failures.cancel.push({ status: 500 })
    const other = new AbortController()
    const started = generate(current, GOLEM, other.signal)
    await vi.waitFor(() => { expect(lines(current)).toContain(`GET /v1/3d/tasks/${taskId(2)}`) })
    other.abort()
    expect((await started).error?.info).toEqual(ABORTED)
    expect(lines(current).at(-1)).toBe(`DELETE /v1/3d/tasks/${taskId(2)}`)
  })
})

describe('the plugin', () => {
  it('registers one tool, whose calls run beside each other, and removes it when it unloads', async () => {
    const current = await composed()
    const definition = current.ctx.tools.get('model_generate')
    expect(definition?.timeoutMs).toBe(3_600_000 + 330_000)
    expect(definition?.isConcurrencySafe?.({ image: 'golem.png' })).toBe(true)
    await current.unload()
    expect(current.ctx.tools.get('model_generate')).toBeUndefined()
  })

  it('refuses an API address that is not an origin', () => {
    expect(() => { ModelGeneration.apply(new Context(), ModelGeneration.Config({ apiOrigin: 'https://api.example.com/v1' })) })
      .toThrow('3D model generation plugin: apiOrigin must be an HTTP or HTTPS origin without a path, got "https://api.example.com/v1".')
  })
})
