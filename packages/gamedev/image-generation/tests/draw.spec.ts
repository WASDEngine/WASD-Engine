/**
 * The drawings of other game tools: the plugin offers `ctx.gameImages` while the user has images on, sends the prompt as
 * the tool gave it, shares its places and its waits with the image tool's own calls, says apart from every other failure
 * that the service declined an image, and hands over an image that arrived just as the call was stopped.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DrawImageRequest } from '@deepseek-ai/dsh-game-mcp'
import { afterEach, expect, it, vi } from 'vitest'
import { callTool, compose, TOKEN, type Composition } from './composition.ts'
import { solidImage } from './fixtures.ts'

let current: Composition | undefined

afterEach(async () => {
  await current?.cleanup()
  current = undefined
})

const KNIGHT: DrawImageRequest = { prompt: 'A knight, from the front and from behind.', images: [], aspectRatio: '16:9', size: '2K', transparent: true }

/** Ask for a drawing as another game tool does. */
async function draw({ ctx }: Composition, request: Partial<DrawImageRequest> = {}, signal = new AbortController().signal) {
  return await ctx.get('gameImages')!.draw({ ...KNIGHT, ...request }, signal)
}

it('has the service draw exactly what the prompt says, from the images that go with it, and names the model that did', async () => {
  const { api, work } = current = await compose()
  api.image = { ...api.image, model: 'drawer-1' }
  const references = [join(work, 'concept.jpg'), join(work, 'sheet.png')]
  const files = [await solidImage(64, 64, 'jpeg'), await solidImage(32, 32)]
  for (const [index, path] of references.entries()) await writeFile(path, files[index]!)
  expect(await draw(current, { images: references })).toEqual({ ok: true, data: api.image.data, format: 'png', model: 'drawer-1' })
  await draw(current, { transparent: false })
  expect(api.requests).toEqual([
    {
      method: 'POST', path: '/v1/images/generate', token: TOKEN,
      body: {
        prompt: KNIGHT.prompt, aspect_ratio: '16:9', size: '2K', transparent: true,
        images: [{ mime_type: 'image/jpeg', data: files[0]!.toString('base64') }, { mime_type: 'image/png', data: files[1]!.toString('base64') }],
      },
    },
    { method: 'POST', path: '/v1/images/generate', token: TOKEN, body: { prompt: KNIGHT.prompt, aspect_ratio: '16:9', size: '2K', images: [] } },
  ])
})

it('says why the service declined a drawing, and fails as the image tool does for everything else', async () => {
  const { api, account, work } = current = await compose({ busyRetries: 0 })
  api.answer = () => ({ failure: { status: 422, message: 'The image was blocked by the safety filters.' } })
  expect(await draw(current)).toEqual({ ok: false, reason: 'The image was blocked by the safety filters.' })
  expect(api.requests).toHaveLength(1)
  api.answer = () => ({ failure: { status: 402, message: 'Usage limit reached' } })
  await expect(draw(current)).rejects.toMatchObject({ code: 'IMAGE_USAGE_LIMIT' })
  api.answer = () => ({ failure: { status: 429, message: 'Too many requests', retryAfter: '0' } })
  await expect(draw(current)).rejects.toMatchObject({ code: 'IMAGE_BUSY', message: expect.stringContaining('Wait a minute') as string })
  const asked = api.requests.length
  await expect(draw(current, { images: [join(work, 'missing.png')] })).rejects.toMatchObject({ code: 'IMAGE_REFUSED' })
  account.signedIn = false
  await expect(draw(current)).rejects.toMatchObject({ code: 'IMAGE_ACCOUNT' })
  expect(api.requests).toHaveLength(asked)
})

it('waits for a busy service, and shares its places with the calls of the image tool', async () => {
  const { api } = current = await compose({ maxConcurrent: 2 })
  let release = () => {}
  api.hold = new Promise((resolve) => { release = resolve })
  const coin = callTool(current, 'image_generate', { prompt: 'a coin', path: 'coin.png' })
  const drawings = [0, 1, 2].map(async () => await draw(current!))
  await vi.waitFor(() => { expect(api.inFlight).toBe(2) })
  let busy = 1
  api.answer = () => busy-- > 0 ? { failure: { status: 429, message: 'Too many requests', retryAfter: '0' } } : undefined
  release()
  await expect(coin).resolves.toMatchObject({ isError: false })
  expect((await Promise.all(drawings)).map(({ ok }) => ok)).toEqual([true, true, true])
  expect([api.maxInFlight, api.requests.length]).toEqual([2, 5])
})

it('ends with its signal, but for a drawing that is there by then, which is paid for', async () => {
  const { api } = current = await compose()
  const stop = new AbortController()
  api.answer = () => ({ stalled: 'headers' })
  const waiting = draw(current, {}, stop.signal)
  await vi.waitFor(() => { expect(api.requests).toHaveLength(1) })
  stop.abort(new Error('stopped'))
  await expect(waiting).rejects.toThrow('stopped')
  await expect(draw(current, {}, stop.signal)).rejects.toThrow('stopped')
  expect(api.requests).toHaveLength(1)
})

it('makes drawings only while the user has images on, and goes on for a call that began before', async () => {
  const { ctx, api, save } = current = await compose()
  const began = ctx.get('gameImages')!
  await save({ enabled: false })
  expect(ctx.get('gameImages')).toBeUndefined()
  await expect(began.draw(KNIGHT, new AbortController().signal)).resolves.toMatchObject({ ok: true })
  await save({ enabled: true })
  await expect(draw(current)).resolves.toMatchObject({ ok: true })
  expect(api.requests).toHaveLength(2)
  await current.unload()
  expect(ctx.get('gameImages')).toBeUndefined()
})
