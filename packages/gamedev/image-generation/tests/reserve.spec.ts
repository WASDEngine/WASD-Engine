/** The numbered files that hold the pictures of sets: the first free number of a folder, given up with the folder. */
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { releaseAll } from '@deepseek-ai/dsh-game-mcp/kit'
import { reserveNumbered } from '../src/reserve.ts'

it('takes the first free number of a picture in a folder', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-image-reserve-'))
  onTestFinished(() => rm(work, { recursive: true, force: true }))
  const first = await reserveNumbered(join(work, 'sheets'), 'icons')
  const second = await reserveNumbered(join(work, 'sheets'), 'icons')
  expect([first.path, second.path]).toEqual([join(work, 'sheets', 'icons-1.jpg'), join(work, 'sheets', 'icons-2.jpg')])
  await releaseAll([first, second])
  expect(existsSync(join(work, 'sheets'))).toBe(false)
})
