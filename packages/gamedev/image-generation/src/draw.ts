/**
 * Images that another game tool works from, such as the drawings that a character is made from. They reach it through
 * `ctx.gameImages`, with the prompt as it gives it, and share the image tool's places, waits, and retries, so a character
 * and a set of icons never ask for more images at once than the account may.
 * @module @deepseek-ai/dsh-image-generation/src/draw
 */
import type { DrawImageRequest, DrawImageResult } from '@deepseek-ai/dsh-game-mcp'
import { runSet } from '@deepseek-ai/dsh-game-mcp/kit'
import { classifyFailure, ImageRequestError } from './api.ts'
import { IMAGE_ERROR, imageError } from './errors.ts'
import { notStarted, type RunHost } from './run.ts'
import { readImage } from './spec.ts'

/**
 * Make one image for another game tool.
 * @param host - the image tool's API, limits, and places.
 * @param request - the image.
 * @param signal - cancels the request.
 * @returns the image as the API returned it, also when the signal aborted once it was there, since it is paid for; or
 *   why the service declined it.
 * @throws the failure of the image tool for everything else, such as a signed-out app; the signal's reason.
 */
export async function drawImage(host: RunHost, request: DrawImageRequest, signal: AbortSignal): Promise<DrawImageResult> {
  const images = await Promise.all(request.images.map(async path => await readImage(path, path)))
  let failure: unknown
  const { outcomes: [outcome] } = await runSet([request], async ({ prompt, aspectRatio, size, transparent }, _index, attempt) => {
    return await host.api.generate({ prompt, images, aspectRatio, size, transparent, exact: undefined, format: 'png' }, attempt)
  }, {
    limiter: host.limiter,
    classify: (error) => {
      failure = error
      return classifyFailure(error)
    },
    busyRetries: host.busyRetries,
    busyWaitMs: host.busyWaitMs,
    deadline: performance.now() + host.batchTimeoutMs - host.generationTimeoutMs,
    signal,
  })
  if (outcome?.status === 'made') return { ok: true, data: outcome.value.data, format: outcome.value.format, model: outcome.value.model }
  signal.throwIfAborted()
  if (outcome?.status === 'not_started' && outcome.reason !== 'cancelled') throw notStarted(outcome.reason)
  if (failure instanceof ImageRequestError && failure.code === IMAGE_ERROR.declined) {
    return { ok: false, reason: failure.apiMessage ?? failure.message }
  }
  throw imageError(failure, IMAGE_ERROR.notMade)
}
