/** The time a call has for its model's download, which no spec can wait out against a real server. */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ModelApi, modelTaskId } from '../src/api.ts'
import { makeModel } from '../src/run.ts'
import type { ModelTaskId } from '../src/types.ts'
import { taskId } from './fixtures.ts'

let work = ''

beforeEach(async () => { work = await mkdtemp(join(tmpdir(), 'dsh-model-generation-run-')) })

afterEach(async () => {
  vi.useRealTimers()
  await rm(work, { recursive: true, force: true })
})

it('leaves a model whose download does not end within 5 minutes to a later call', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const downloading = Promise.withResolvers<undefined>()
  const finished = {
    task_id: taskId(1), model: 'kandinsky3d', status: 'success', progress: 100,
    file: { url: 'https://files.example/model.glb', bytes: 5, sha256: 'a'.repeat(64) },
  }
  const api = new ModelApi({
    apiOrigin: 'https://api.example',
    access: () => Promise.resolve({ token: 'token', reject: () => Promise.resolve() }),
    fetch: async (input, init) => {
      if (new Request(input).url.startsWith('https://api.example/')) return new Response(JSON.stringify(finished))
      // As fetch does, the request's signal errors the body of its answer.
      return new Response(new ReadableStream<Uint8Array>({
        start(stream) {
          const signal = init?.signal
          signal?.addEventListener('abort', () => { stream.error(signal.reason) })
          downloading.resolve(undefined)
        },
      }))
    },
  })
  const target = { path: join(work, 'golem.glb'), file: 'golem.glb', replace: false }
  const call = makeModel(
    { source: { taskId: modelTaskId(taskId(1)) as ModelTaskId }, wait: true, target },
    { api, waitMs: 3_600_000, pollIntervalMs: 5_000, busyPauseMs: 20_000 }, new AbortController().signal,
  )
  const failure = expect(call).rejects.toMatchObject({
    code: 'MODEL3D_UNAVAILABLE',
    message: 'The download of the 3D model did not end within 5 minutes. The model is not lost: to save it without making or charging it again, '
      + `call model_generate with task_id "${taskId(1)}" and path "golem.glb".`,
  })
  await downloading.promise
  expect(await readdir(work)).toEqual(['golem.glb'])
  await vi.advanceTimersByTimeAsync(300_000)
  await failure
  expect(await readdir(work)).toEqual([])
})
