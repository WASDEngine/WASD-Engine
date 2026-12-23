/**
 * The Game tab's credit of ACE Music: which music records name a piece it composed, and that the view of every run says
 * so, of a Godot game as of another engine's.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it } from 'vitest'
import { creditsAceMusic } from '../src/music-record.ts'
import { compose } from './composition.ts'
import { scratch } from './helpers.ts'
import { FakeEngine, writeEngineProject } from './other-engine.ts'

const posix = process.platform === 'win32' ? describe.skip : describe
const signal = new AbortController().signal
const OWNER = SessionId('owner')

const cleanups: (() => unknown)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** Write a project's music record, as the ElevenLabs plugin does with each piece of music it saves. */
async function record(projectDir: string, text: string): Promise<void> {
  await mkdir(join(projectDir, '.wasdengine'), { recursive: true })
  await writeFile(join(projectDir, '.wasdengine', 'music.json'), text)
}

const piece = (model: string) => ({ path: 'audio/music/menu.mp3', model })
const ACE = JSON.stringify({ format: 1, pieces: [piece('music-v2.5'), piece('ace-music-v1-flash')] })

describe('creditsAceMusic', () => {
  it('finds a piece that ACE Music composed, and none in a record that names none or cannot be read', async () => {
    const dir = await scratch('music')
    cleanups.push(() => dir.cleanup())
    expect(await creditsAceMusic(dir.root)).toBe(false)
    await record(dir.root, ACE)
    expect(await creditsAceMusic(dir.root)).toBe(true)
    for (const text of [
      JSON.stringify({ format: 1, pieces: [piece('music-v2.5')] }), JSON.stringify({ format: 2, pieces: [piece('ace-music-v1-flash')] }),
      JSON.stringify({ format: 1, pieces: 'ace-music-v1-flash' }), 'null', '{',
    ]) {
      await record(dir.root, text)
      expect([text, await creditsAceMusic(dir.root)]).toEqual([text, false])
    }
  })
})

posix('the view of a run', () => {
  it('says that ACE Music composed music of the project, for each run as the record is when it starts', async () => {
    const c = await compose({})
    cleanups.push(() => c.cleanup())
    expect(await c.godot.run(OWNER, {}, signal)).not.toHaveProperty('aceMusic')
    await record(c.project, ACE)
    expect(await c.godot.run(OWNER, {}, signal)).toMatchObject({ projectDir: c.project, aceMusic: true })
  })

  it('says so for another engine\'s game too', async () => {
    const c = await compose({})
    cleanups.push(() => c.cleanup())
    const work = join(c.dir.root, 'work')
    const world = await writeEngineProject(join(work, 'world'))
    await record(world, ACE)
    c.godot.registerEngine(new FakeEngine(c.dir.fakeGodot, work))
    expect(await c.godot.run(OWNER, { project: 'world' }, signal)).toMatchObject({ runtime: 'unreal', projectDir: world, aceMusic: true })
  })
})
