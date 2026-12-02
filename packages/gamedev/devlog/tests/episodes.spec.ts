/**
 * The devlog as the Create devlog dialog reads it, and the devlog videos it starts: entries and their linked files read
 * from `DEVLOG.md` as `devlog_add` writes it and as people edit it, which files exist, which entries a rendered devlog
 * video covers, and the folder, `episode.json`, and `.gitignore` of a new devlog video, with the requests it refuses.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { DEVLOG_HEADER, entryText } from '../src/devlog.ts'
import { EPISODE_FILE, EPISODES_GITIGNORE, parseEntries, projectView, startEpisode } from '../src/episodes.ts'

let base = ''
let project = ''
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'dsh-devlog-episodes-')))
  project = join(base, 'game')
  await mkdir(project)
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

async function file(path: string, content = 'x'): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true })
  await writeFile(join(project, path), content)
}

/** A devlog as `devlog_add` writes it: two days, three entries, one without media. */
const WRITTEN = `${DEVLOG_HEADER}\n## 2026-11-28\n\n`
  + entryText('Double jump', '- Second jump at 70% height\n- Coyote time: 0.12 s', ['videos/2026-11-28-double-jump.mp4', 'images/2026-11-28-double-jump.png'])
  + `\n## 2026-11-30\n\n${entryText('Boss: the Warden', 'Three phases, telegraphed slams.', ['videos/2026-11-30-boss-the-warden.mp4'])}`
  + `\n${entryText('Faster loading', 'Levels load in under a second.', [])}`

describe('parseEntries', () => {
  it('reads each entry under its date with its summary and its videos and images', () => {
    expect(parseEntries(WRITTEN)).toEqual([
      {
        date: '2026-11-28', title: 'Double jump', summary: 'Second jump at 70% height', media: [
          { path: 'devlog/videos/2026-11-28-double-jump.mp4', kind: 'video' },
          { path: 'devlog/images/2026-11-28-double-jump.png', kind: 'image' },
        ],
      },
      { date: '2026-11-30', title: 'Boss: the Warden', summary: 'Three phases, telegraphed slams.', media: [{ path: 'devlog/videos/2026-11-30-boss-the-warden.mp4', kind: 'video' }] },
      { date: '2026-11-30', title: 'Faster loading', summary: 'Levels load in under a second.', media: [] },
    ])
  })

  it('reads entries as people edit them and skips what is not an entry or one of its files', () => {
    const text = [
      '# Devlog', '', '### Before any date', '', '## 2026-12-01', '', '### Water   ', '',
      'See [the clip](videos/water%20test.mp4) and [again](videos/water%20test.mp4).',
      '```md', '### Not a title', '[code](videos/fenced.mp4)', '```',
      '[out](videos/../../secret.mp4) [doc](videos/notes.txt) [web](https://example.com/a.mp4) [bad](videos/%E0%A4%A.mp4)',
      '1. First numbered line that is long enough to be cut because it keeps going and going well past the length that a summary keeps in the dialog of the button',
      '', '## Notes', '', '### Not under a date', '',
      '## 2026-12-02', '### Lights', '[a](images/a.webp)',
    ].join('\r\n')
    const entries = parseEntries(text)
    expect(entries.map(entry => [entry.date, entry.title])).toEqual([['2026-12-01', 'Water'], ['2026-12-02', 'Lights']])
    expect(entries[0]?.media).toEqual([{ path: 'devlog/videos/water test.mp4', kind: 'video' }])
    // Lines that link the devlog's files are no summary, whatever else they hold; a list mark goes.
    expect(entries[0]?.summary).toMatch(/^First numbered line that is long enough/u)
    expect(entries[1]).toEqual({ date: '2026-12-02', title: 'Lights', summary: '', media: [{ path: 'devlog/images/a.webp', kind: 'image' }] })
    const long = parseEntries('## 2026-12-01\n### Long\n1. ' + 'word '.repeat(60))[0]?.summary ?? ''
    expect(long.length).toBe(160)
    expect(long.endsWith('…')).toBe(true)
  })
})

describe('projectView', () => {
  it('lists the entries with which of their files exist, and nothing for a project without a devlog', async () => {
    expect(await projectView(project)).toEqual({ projectDir: project, entries: [], episodes: [] })
    await file('devlog/DEVLOG.md', WRITTEN)
    await file('devlog/videos/2026-11-28-double-jump.mp4')
    const view = await projectView(project)
    expect(view.entries.map(entry => entry.media.map(media => media.exists))).toEqual([[true, false], [false], []])
    expect(view.entries.every(entry => entry.episode === undefined)).toBe(true)
  })

  it('refuses a linked file whose real path leaves the devlog folder', async () => {
    await file('devlog/DEVLOG.md', WRITTEN)
    await file('outside.mp4')
    await mkdir(join(project, 'devlog', 'videos'), { recursive: true })
    await symlink(join(project, 'outside.mp4'), join(project, 'devlog', 'videos', '2026-11-28-double-jump.mp4'))
    expect((await projectView(project)).entries[0]?.media[0]?.exists).toBe(false)
  })

  it('marks the entries a rendered devlog video covers and lists the videos', async () => {
    await file('devlog/DEVLOG.md', WRITTEN)
    const covered = { number: 1, created: '2026-11-29T10:00:00.000Z', format: 'landscape', notes: '', entries: [{ date: '2026-11-28', title: 'Double jump', media: [] }] }
    await file(`devlog/episodes/2026-11-29/${EPISODE_FILE}`, JSON.stringify(covered))
    await file('devlog/episodes/2026-11-29/game-devlog-1.mp4')
    await file('devlog/episodes/2026-11-29/.hidden.mp4')
    await file('devlog/episodes/2026-11-29/old-cut.mp4')
    await utimes(join(project, 'devlog/episodes/2026-11-29/old-cut.mp4'), new Date(2020, 0, 1), new Date(2020, 0, 1))
    const started = { ...covered, number: 2, created: '2026-12-01T09:00:00.000Z', entries: [{ date: '2026-11-30', title: 'Faster loading', media: [] }] }
    await file(`devlog/episodes/2026-12-01/${EPISODE_FILE}`, JSON.stringify(started))
    await file(`devlog/episodes/broken/${EPISODE_FILE}`, '{"number": 0}')
    await file(`devlog/episodes/garbled/${EPISODE_FILE}`, 'not json')
    await file('devlog/episodes/notes.txt')
    const view = await projectView(project)
    expect(view.entries.map(entry => entry.episode)).toEqual(['devlog/episodes/2026-11-29', undefined, undefined])
    expect(view.episodes).toEqual([
      { folder: 'devlog/episodes/2026-11-29', number: 1, created: '2026-11-29T10:00:00.000Z', video: 'devlog/episodes/2026-11-29/game-devlog-1.mp4' },
      { folder: 'devlog/episodes/2026-12-01', number: 2, created: '2026-12-01T09:00:00.000Z' },
    ])
  })
})

describe('startEpisode', () => {
  const NOW = new Date(2026, 11, 1, 18, 30)

  beforeEach(async () => {
    await file('devlog/DEVLOG.md', WRITTEN)
    await file('devlog/videos/2026-11-28-double-jump.mp4')
    await file('devlog/images/2026-11-28-double-jump.png')
  })

  it('makes the folder with what the video covers, in the devlog\'s order, and keeps rendered videos out of git', async () => {
    const started = await startEpisode(project, {
      entries: [
        { date: '2026-11-30', title: 'Faster loading', media: [] },
        { date: '2026-11-28', title: 'Double jump', media: ['devlog/images/2026-11-28-double-jump.png', 'devlog/videos/2026-11-28-double-jump.mp4'] },
      ],
      format: 'vertical',
      notes: 'Keep it upbeat.',
    }, NOW)
    const entries = [
      { date: '2026-11-28', title: 'Double jump', media: ['devlog/videos/2026-11-28-double-jump.mp4', 'devlog/images/2026-11-28-double-jump.png'] },
      { date: '2026-11-30', title: 'Faster loading', media: [] },
    ]
    expect(started).toEqual({ folder: 'devlog/episodes/2026-12-01', number: 1, entries })
    expect(JSON.parse(await readFile(join(project, 'devlog/episodes/2026-12-01', EPISODE_FILE), 'utf8'))).toEqual({
      number: 1, created: NOW.toISOString(), format: 'vertical', notes: 'Keep it upbeat.', entries,
    })
    expect(await readFile(join(project, 'devlog/episodes/.gitignore'), 'utf8')).toBe(EPISODES_GITIGNORE)
    expect(EPISODES_GITIGNORE.split('\n').filter(line => line !== '' && !line.startsWith('#'))).toEqual(['/*/*.mp4'])
    expect(await readFile(join(project, 'devlog/.gdignore'), 'utf8')).toBe('')
  })

  it('numbers a second video of the day after the videos rendered before it', async () => {
    const request = { entries: [{ date: '2026-11-30', title: 'Faster loading', media: [] }], format: 'landscape' as const, notes: '' }
    const first = await startEpisode(project, request, NOW)
    await file(`${first.folder}/game-devlog-1.mp4`)
    const second = await startEpisode(project, request, NOW)
    const third = await startEpisode(project, request, NOW)
    expect([first, second, third].map(started => [started.folder, started.number])).toEqual([
      ['devlog/episodes/2026-12-01', 1], ['devlog/episodes/2026-12-01-2', 2], ['devlog/episodes/2026-12-01-3', 2],
    ])
    expect((await readdir(join(project, 'devlog/episodes'))).sort()).toEqual(['.gitignore', '2026-12-01', '2026-12-01-2', '2026-12-01-3'])
  })

  it('starts a video of the game as it is when the devlog has no entries', async () => {
    await rm(join(project, 'devlog'), { recursive: true })
    expect(await startEpisode(project, { entries: [], format: 'landscape', notes: '' }, NOW)).toEqual({ folder: 'devlog/episodes/2026-12-01', number: 1, entries: [] })
  })

  it('refuses requests the devlog does not hold', async () => {
    const refused = async (request: Parameters<typeof startEpisode>[1]): Promise<RemoteError> => {
      const error = await startEpisode(project, request, NOW).then(() => undefined, (reason: unknown) => reason)
      if (!(error instanceof RemoteError)) throw new Error(`expected a RemoteError, got ${String(error)}`)
      return error
    }
    expect((await refused({ entries: [], format: 'landscape', notes: '' })).code).toBe('devlog/request')
    expect((await refused({ entries: [{ date: '2026-11-30', title: 'Faster loading', media: [] }], format: 'landscape', notes: 'x'.repeat(2001) })).code).toBe('devlog/request')
    const unknown = await refused({ entries: [{ date: '2026-11-29', title: 'Double jump', media: [] }], format: 'landscape', notes: '' })
    expect([unknown.code, unknown.message]).toEqual(['devlog/unknown-entry', 'The devlog has no entry "Double jump" under 2026-11-29.'])
    const gone = await refused({ entries: [{ date: '2026-11-30', title: 'Boss: the Warden', media: ['devlog/videos/2026-11-30-boss-the-warden.mp4'] }], format: 'landscape', notes: '' })
    expect(gone.code).toBe('devlog/unknown-media')
    const foreign = await refused({ entries: [{ date: '2026-11-28', title: 'Double jump', media: ['devlog/videos/other.mp4'] }], format: 'landscape', notes: '' })
    expect(foreign.code).toBe('devlog/unknown-media')
    expect(await readdir(join(project, 'devlog'))).not.toContain('episodes')
  })
})
