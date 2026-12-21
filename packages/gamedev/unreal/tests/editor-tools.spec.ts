/** The tools that change a project through its windowless editor, or package it, against a stand-in engine. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { callTool, text } from './composition.ts'
import type { FakeUnrealConfig } from './fake-unreal.ts'
import { writeFiles } from './scratch.ts'
import { studio, type Studio } from './studio.ts'

const tool = (name: string, description = 'Does it.'): object => ({ name, description, inputSchema: { type: 'object', properties: { path: { type: 'string' } } } })

const TOOLSETS = [
  { name: 'Levels.LevelToolset', tools: [tool('Levels.LevelToolset.LoadLevel', 'Opens a level.'), tool('Levels.LevelToolset.SaveLevel', 'Saves the level.')] },
  { name: 'Looks.CaptureToolset', tools: ['One', 'Many', 'Plain', 'Done', 'List'].map(name => tool(`Looks.CaptureToolset.${name}`)) },
]

/** What the script that saves the project's changes returns; a part of its text names it. */
const SAVES = '_wasd_save()'

/** A project with an editor that has some tools; what the editor changed is saved unless `code` says otherwise. */
async function withEditor(editor: FakeUnrealConfig['editor'] = {}, ...options: [Parameters<typeof studio>[1]?]): Promise<Studio> {
  const code = { [SAVES]: { value: { saved: [], unsaved: [] } }, ...editor.code }
  const made = await studio({ editor: { toolsets: TOOLSETS, ...editor, code } }, ...options)
  await writeFiles(made.work, { 'Race.uproject': '{}' })
  return made
}

/** A picture as the editor's tools return it. */
const picture = async (width: number, height: number): Promise<object> => ({
  mimeType: 'image/png', data: (await sharp({ create: { width, height, channels: 3, background: '#00ff00' } }).png().toBuffer()).toString('base64'),
})

async function failure(made: Studio, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await made.call(name, args)
  expect(result.isError).toBe(true)
  return text(result)
}

describe('unreal_tools', () => {
  it('lists the groups, searches, and describes', async () => {
    const made = await withEditor()
    expect(text(await made.call('unreal_tools'))).toBe(
      'The editor has 7 tools in these groups, each with its number of tools:\nLevels: LevelToolset (2)\nLooks: CaptureToolset (5)')
    expect(text(await made.call('unreal_tools', { search: 'level', limit: 1 }))).toBe(
      'Levels.LevelToolset.LoadLevel(path?: string)\n  Opens a level.\n1 more match; add words to narrow the search.')
    expect(text(await made.call('unreal_tools', { describe: ['LevelToolset.LoadLevel'], search: 'saves' }))).toBe(
      'Levels.LevelToolset.LoadLevel\nOpens a level.\n- path?: string\n\nLevels.LevelToolset.SaveLevel(path?: string)\n  Saves the level.')
    expect(text(await made.call('unreal_tools', { describe: [] }))).toContain('The editor has 7 tools')
    expect(await failure(made, 'unreal_tools', { limit: 61 })).toBe('Error: limit must be from 1 to 60.')
    // The editor lists its tools once.
    expect(await made.requests('tools')).toHaveLength(1)
  })
})

describe('unreal_edit', () => {
  it('runs calls in order, saves, and reports what the editor logged', async () => {
    const made = await withEditor({
      tools: { 'Levels.LevelToolset.LoadLevel': { value: { refPath: '/Game/A.A' } }, 'Looks.CaptureToolset.Plain': { value: 'plain words' }, 'Looks.CaptureToolset.Done': {} },
      code: { [SAVES]: { value: { saved: ['/Game/A'], unsaved: ['/Temp/Untitled_1'] } } },
      logs: [{ level: 'warning', message: 'careful' }, { level: 'stdout', message: 'noise' }],
    })
    const result = await made.call('unreal_edit', { calls: [{ tool: 'LevelToolset.LoadLevel', args: { path: '/Game/A' } }, { tool: 'CaptureToolset.Plain' }, { tool: 'CaptureToolset.Done' }] })
    expect(text(result)).toBe([
      '1. Levels.LevelToolset.LoadLevel: {"refPath":"/Game/A.A"}', '2. Looks.CaptureToolset.Plain: plain words', '3. Looks.CaptureToolset.Done: done', '',
      'Saved /Game/A.',
      'Not saved: /Temp/Untitled_1. A level that was never saved needs a path first, such as with EditorToolset.LevelToolset.CreateLevel.', '',
      'The editor logged:', '- warning: careful',
    ].join('\n'))
    expect((await made.requests('tool')).map(({ tool: name, input }) => [name, input])).toEqual([
      ['Levels.LevelToolset.LoadLevel', '{"path":"/Game/A"}'], ['Looks.CaptureToolset.Plain', '{}'], ['Looks.CaptureToolset.Done', '{}'],
    ])
  })

  it('stops at the first call that fails, keeps what came before, and quotes its reason once', async () => {
    const made = await withEditor({
      tools: { 'Levels.LevelToolset.LoadLevel': { error: 'no such level' }, 'Looks.CaptureToolset.Done': {} },
      code: { [SAVES]: { value: { saved: ['/Game/B'], unsaved: [] } } },
      logs: [{ level: 'error', message: 'Tool failed: no such level' }, { level: 'error', message: 'another' }],
    })
    const calls = [{ tool: 'CaptureToolset.Done' }, { tool: 'LevelToolset.LoadLevel' }, { tool: 'CaptureToolset.Done' }]
    expect(text(await made.call('unreal_edit', { calls }))).toBe([
      '1. Looks.CaptureToolset.Done: done', '2. Levels.LevelToolset.LoadLevel: failed: no such level', '1 call did not run.', '', 'Saved /Game/B.', '',
      'The editor logged:', '- error: another',
    ].join('\n'))
    expect(text(await made.call('unreal_edit', { calls: [calls[1], ...calls], save: false }))).toBe('1. Levels.LevelToolset.LoadLevel: failed: no such level\n3 calls did not run.')
    expect(await made.requests('eval')).toHaveLength(1)
  })

  it('leaves out the log of a failure that its result shows clipped, and keeps the log of a failure without words', async () => {
    const long = `${'no such level '.repeat(300)}at all`
    const clipped = await withEditor({ tools: { 'Levels.LevelToolset.LoadLevel': { error: long } }, logs: [{ level: 'error', message: `Tool failed: ${long}` }] })
    const reply = text(await clipped.call('unreal_edit', { calls: [{ tool: 'LevelToolset.LoadLevel' }], save: false }))
    expect(reply).toContain('more characters)')
    expect(reply).not.toContain('The editor logged:')
    const wordless = await withEditor({ tools: { 'Looks.CaptureToolset.Done': { error: '' } }, logs: [{ level: 'error', message: 'another' }] })
    expect(text(await wordless.call('unreal_edit', { calls: [{ tool: 'CaptureToolset.Done' }], save: false }))).toContain('The editor logged:\n- error: another')
  })

  it('checks every call before the first one runs', async () => {
    const made = await withEditor()
    expect(await failure(made, 'unreal_edit', { calls: [] })).toBe('Error: calls needs 1 to 40 calls.')
    expect(await failure(made, 'unreal_edit', { calls: Array.from({ length: 41 }, () => ({ tool: 'x' })) })).toBe('Error: calls needs 1 to 40 calls.')
    expect(await failure(made, 'unreal_edit', { calls: [{ tool: 'LevelToolset.LoadLevel' }, { tool: 'LevelToolset.Load' }] })).toContain('The editor has no tool "LevelToolset.Load". Did you mean ')
    expect(await made.requests('tool')).toEqual([])
  })

  it('shows the first pictures of an edit, numbered as it attaches them and shrunk to what agents see', async () => {
    const small = await picture(8, 4)
    const tools = {
      'Looks.CaptureToolset.One': { value: { image: await picture(3000, 1500), label: 'wide' } },
      'Looks.CaptureToolset.Many': { value: [small, small] },
      'Looks.CaptureToolset.List': { value: [null, 5, { mimeType: 'text/plain', data: 'x' }] },
      // JSON without the editor's usual wrapper.
      'Looks.CaptureToolset.Plain': { value: '["bare"]' },
    }
    const calls = ['One', 'Many', 'List', 'Plain', 'Many', 'One'].map(name => ({ tool: `CaptureToolset.${name}` }))
    const made = await withEditor({ tools })
    const result = await made.call('unreal_edit', { calls })
    expect(text(result)).toBe([
      '1. Looks.CaptureToolset.One: {"image":"picture 1","label":"wide"}',
      '2. Looks.CaptureToolset.Many: ["picture 2","picture 3"]',
      '3. Looks.CaptureToolset.List: [null,5,{"mimeType":"text/plain","data":"x"}]',
      '4. Looks.CaptureToolset.Plain: ["bare"]',
      '5. Looks.CaptureToolset.Many: ["picture 4","picture not shown"] An edit shows 4 pictures at most.',
      '6. Looks.CaptureToolset.One: {"image":"picture not shown","label":"wide"} An edit shows 4 pictures at most.',
    ].join('\n'))
    expect(result.content).toHaveLength(5)
    const sizes = await Promise.all(made.images.map(async ({ data }) => await sharp(data).metadata()))
    expect(sizes.map(({ width, height }) => [width, height])).toEqual([[1516, 758], [8, 4], [8, 4], [8, 4]])
    const blind = await withEditor({ tools }, { vision: false })
    expect(text(await blind.call('unreal_edit', { calls: calls.slice(0, 2) }))).toBe([
      '1. Looks.CaptureToolset.One: {"image":"picture not shown","label":"wide"}', '2. Looks.CaptureToolset.Many: ["picture not shown","picture not shown"]',
    ].join('\n'))
  })

  it('sends the editor nothing more once the caller is gone, also while it stores a picture', async () => {
    const made = await withEditor({ tools: { 'Looks.CaptureToolset.One': { value: await picture(8, 4) }, 'Looks.CaptureToolset.Done': {} } })
    const caller = new AbortController()
    const { attachments } = made.ctx
    const store = attachments.saveImage.bind(attachments)
    vi.spyOn(attachments, 'saveImage').mockImplementation(async (input) => {
      caller.abort(new Error('never mind'))
      return await store(input)
    })
    const edit = await callTool(made, 'unreal_edit', { calls: [{ tool: 'CaptureToolset.One' }, { tool: 'CaptureToolset.Done' }] }, caller.signal)
    expect(edit.error?.info?.code).toBe('ABORTED')
    // The editor answers in order, so it has seen everything that was sent before this.
    await made.call('unreal_python', { code: '1', save: false })
    const asked = (await made.records()).flatMap(({ request }) => request === undefined ? [] : [request])
    expect(asked.map(({ type, tool: name }) => name ?? type)).toEqual(['tools', 'Looks.CaptureToolset.One', 'eval'])
  })

  it('saves what ran before a picture that it cannot keep, then reports why', async () => {
    const made = await withEditor({ tools: { 'Looks.CaptureToolset.One': { value: await picture(8, 4) }, 'Looks.CaptureToolset.Done': {} } })
    vi.spyOn(made.ctx.attachments, 'saveImage').mockRejectedValue(new Error('The disk is full.'))
    const calls = [{ tool: 'CaptureToolset.Done' }, { tool: 'CaptureToolset.One' }, { tool: 'CaptureToolset.Done' }]
    expect(await failure(made, 'unreal_edit', { calls })).toBe('Error: The disk is full.')
    expect((await made.requests('tool')).map(({ tool: name }) => name)).toEqual(['Looks.CaptureToolset.Done', 'Looks.CaptureToolset.One'])
    expect((await made.requests('eval')).map(({ code }) => (code as string).includes(SAVES))).toEqual([true])
  })

  it('reports an editor that ends, and changes that it cannot save', async () => {
    const made = await withEditor({ closeOn: 'tool' })
    expect(await failure(made, 'unreal_edit', { calls: [{ tool: 'LevelToolset.LoadLevel' }] })).toContain('The Unreal editor closed its connection.')
    await made.configure({ editor: { toolsets: TOOLSETS, tools: { 'Looks.CaptureToolset.Done': {} }, code: { [SAVES]: { error: 'disk full' } } } })
    expect(await failure(made, 'unreal_edit', { calls: [{ tool: 'CaptureToolset.Done' }] })).toBe('Error: The editor could not save the changes:\ndisk full')
  })
})

describe('unreal_python', () => {
  it('runs code in the editor and saves what it changed', async () => {
    // The editor answers with the first 400 lines and how many more there were.
    const lines = Array.from({ length: 10_000 }, (_, index) => `line ${index}`)
    const made = await withEditor({ code: {
      [SAVES]: { value: { saved: ['/Game/A'], unsaved: [] } }, many: { value: [1, 2], output: lines }, bad: { error: 'Traceback:\nboom' }, quiet: {},
    } })
    expect(text(await made.call('unreal_python', { code: 'many' }))).toBe([...lines.slice(0, 60), '… 9940 more lines', 'Value: [1,2]', '', 'Saved /Game/A.'].join('\n'))
    expect(text(await made.call('unreal_python', { code: 'bad' }))).toBe('The code failed:\nTraceback:\nboom\n\nSaved /Game/A.')
    expect(text(await made.call('unreal_python', { code: 'quiet', save: false }))).toBe('The code ran.')
    expect((await made.requests('eval')).map(({ code }) => (code as string).includes(SAVES))).toEqual([false, true, false, true, false])
    // Only the save skips the editor's look for the actors that the code changed.
    expect((await made.requests('eval')).map(({ levelChanges }) => levelChanges)).toEqual([undefined, false, undefined, false, undefined])
  })

  it('runs code in the running game', async () => {
    const made = await withEditor()
    await made.configure({ game: { code: { where: { value: 'here' } }, logsOn: { eval: [{ level: 'error', message: 'Accessed None' }] } } })
    expect(await failure(made, 'unreal_python', { code: 'where', where: 'game' })).toContain('unreal_run')
    await made.call('unreal_run')
    expect(text(await made.call('unreal_python', { code: 'where', where: 'game' }))).toBe('Value: "here"\n\nThe game logged:\n- error: Accessed None')
  })
})

describe('unreal_package', () => {
  it('packages the game beside the project or where the call says', async () => {
    const made = await withEditor()
    const beside = `${made.work} builds/Race.app`
    expect(text(await made.call('unreal_package'))).toBe(`Packaged the game: ${beside}`)
    expect(await readFile(join(beside, 'Contents', 'game'), 'utf8')).toBe('Shipping')
    expect(text(await made.call('unreal_package', { configuration: 'development', folder: 'out' }))).toBe(`Packaged the game: ${made.work}/out/Race.app`)
    expect(await readFile(join(made.work, 'out', 'Race.app', 'Contents', 'game'), 'utf8')).toBe('Development')
    await made.configure({ package: { exitCode: 25, stdout: 'ERROR: Cook failed.\n' } })
    expect(await failure(made, 'unreal_package', { folder: 'failed' })).toBe('Error: Packaging Race failed:\nERROR: Cook failed.')
  })

  it('refuses a folder or a project on another computer, which Windows would sign in to with the user\'s name', async () => {
    const made = await withEditor()
    const builds = (await made.records()).length
    for (const folder of ['\\\\host\\share\\out', '//host/share/out']) {
      expect(await failure(made, 'unreal_package', { folder })).toBe(`Error: folder must be a path on this computer, not the network path ${JSON.stringify(folder)}.`)
      expect(await failure(made, 'unreal_package', { project: folder })).toBe(`Error: project must be a path on this computer, not the network path ${JSON.stringify(folder)}.`)
    }
    expect(await made.records()).toHaveLength(builds)
  })
})
