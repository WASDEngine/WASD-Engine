/** The tools that change a project through its windowless editor, or package it, against a stand-in engine. */
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { statusMessage } from '../src/installation.ts'
import { callTool, text } from './composition.ts'
import type { FakeUnrealConfig } from './fake-unreal.ts'
import { scratch, utf16, writeFiles } from './scratch.ts'
import { studio, type Studio } from './studio.ts'

const tool = (name: string, description = 'Does it.'): object => ({ name, description, inputSchema: { type: 'object', properties: { path: { type: 'string' } } } })

const TOOLSETS = [
  { name: 'Levels.LevelToolset', tools: [tool('Levels.LevelToolset.LoadLevel', 'Opens a level.'), tool('Levels.LevelToolset.SaveLevel', 'Saves the level.')] },
  { name: 'Looks.CaptureToolset', tools: ['One', 'Many', 'Plain', 'Done', 'List'].map(name => tool(`Looks.CaptureToolset.${name}`)) },
]

/** The script that saves the project's changes, and the one that only looks at them, by a part of their text. */
const SAVES = '_wasd_save(True)'
const LOOKS = '_wasd_save(False)'

/** What these scripts return. */
const saves = (saved: string[], unsaved: string[] = [], lacking: object[] = []): object => ({ value: { saved, unsaved, lacking } })

/** A project with an editor that has some tools; what the editor changed is saved unless `code` says otherwise. */
async function withEditor(editor: FakeUnrealConfig['editor'] = {}, ...options: [Parameters<typeof studio>[1]?]): Promise<Studio> {
  const code = { [SAVES]: saves([]), ...editor.code }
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
      code: { [SAVES]: saves(['/Game/A'], ['/Temp/Untitled_1']) },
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
      code: { [SAVES]: saves(['/Game/B']) },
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
      [SAVES]: saves(['/Game/A']), many: { value: [1, 2], output: lines }, bad: { error: 'Traceback:\nboom' }, quiet: {},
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

/** An editor for the script that saves its changes: what changed, what is there, and what the files of assets refer to. */
interface ChangedEditor {
  /** The changed packages, in the order in which the editor lists them. */
  readonly changed: readonly string[]
  /** The hard references in the files of assets; one that was never saved has no file. */
  readonly uses?: Readonly<Record<string, readonly string[]>>
  /** The content folders that hold assets. */
  readonly folders?: readonly string[]
  /** The C++ modules that are loaded. */
  readonly modules?: readonly string[]
  /** The folder of the engine, the project, and the plugin Extra, with their configuration. */
  readonly root?: string
}

/** Stands in for Unreal's Python module, and runs a script as the editor does. */
const FAKE_UNREAL = `
import ast, json, os, sys, types
given = json.loads(sys.argv[1])
calls = []

class Package:
    def __init__(self, name):
        self.name = name
    def get_name(self):
        return self.name

packages = {name: Package(name) for name in given['changed']}

def write(names):
    for name in names:
        # Asking where to save a level takes a window; the changed files of a level's actors are saved with the level.
        root, _, path = name[1:].partition('/')
        for saved in [other for other in packages if other == name or other.startswith(f'/{root}/__ExternalActors__/{path}/')]:
            if root != 'Temp':
                del packages[saved]

class Files:
    def get_dirty_map_packages():
        return [package for name, package in packages.items() if 'Maps' in name and '__External' not in name]
    def get_dirty_content_packages():
        return [package for package in packages.values() if package not in Files.get_dirty_map_packages()]
    def save_dirty_packages(maps, content):
        calls.append('everything')
        write([*packages])
    def save_packages(chosen, only_dirty):
        calls.append(sorted(package.name for package in chosen))
        write([package.name for package in chosen])

class Registry:
    def get_dependencies(self, name, options):
        return given['uses'].get(name)
    def has_assets(self, path, recursive):
        return recursive and path in given['folders']

def options(*, include_soft_package_references):
    assert not include_soft_package_references

unreal = types.SimpleNamespace(
    EditorLoadingAndSavingUtils=Files,
    AssetRegistryHelpers=types.SimpleNamespace(get_asset_registry=Registry),
    AssetRegistryDependencyOptions=options,
    find_package=lambda name: Package(name) if name in given['modules'] else None,
    Paths=types.SimpleNamespace(
        engine_config_dir=lambda: 'Engine/Config/', project_config_dir=lambda: 'Race/Config/',
        convert_relative_path_to_full=lambda path: os.path.join(given['root'], path)),
    PluginBlueprintLibrary=types.SimpleNamespace(
        get_enabled_plugin_names=lambda: ['Extra'], get_plugin_base_dir=lambda name: 'Plugins/' + name))
tree, scope = ast.parse(sys.stdin.read()), {'unreal': unreal}
value = ast.Expression(tree.body.pop().value)
exec(compile(tree, 'script', 'exec'), scope)
print(json.dumps({**eval(compile(value, 'script', 'eval'), scope), 'calls': calls}))
`

/** What the script that saves an editor's changes, or only looks at them, does, and what it returns. */
async function savesOf(
  { changed, uses = {}, folders = ['/Niagara'], modules = ['/Script/Niagara', '/Script/UMG'], root = '' }: ChangedEditor, call = SAVES,
): Promise<object> {
  const made = await withEditor()
  await made.call('unreal_python', { code: '1' })
  const script = (await made.requests('eval')).map(({ code }) => code as string).find(code => code.includes(SAVES))
  const editor = JSON.stringify({ changed, uses, folders, modules, root: root || await scratch() })
  return JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-B', '-c', FAKE_UNREAL, editor], {
    input: script?.replace(SAVES, call), encoding: 'utf8', windowsHide: true,
  })) as object
}

describe('saving what the editor changed', () => {
  it('saves everything but a level that has no path yet', async () => {
    const changed = ['/Game/Maps/Yard', '/Game/Rock', '/Temp/Maps/Untitled_1']
    expect(await savesOf({ changed, uses: { '/Game/Rock': ['/Engine/Rock', '/Game/Gone', '/Script/Niagara', '/Niagara/Spark'] } })).toEqual({
      calls: ['everything'], saved: ['/Game/Maps/Yard', '/Game/Rock'], unsaved: ['/Temp/Maps/Untitled_1'], lacking: [],
    })
    expect(await savesOf({ changed: ['/Temp/Maps/Untitled_1'] })).toEqual({ calls: [], saved: [], unsaved: ['/Temp/Maps/Untitled_1'], lacking: [] })
  })

  it('leaves an asset unsaved that uses content or classes of a plugin that is not there, and saves the others', async () => {
    const changed = ['/Game/Chair', '/Game/Maps/Yard', '/Game/New', '/Game/Rock', '/Game/Water', '/Temp/Maps/Untitled_1']
    const uses = {
      '/Game/Chair': ['/DatasmithContent/Materials/Glass', '/DatasmithContent/Materials/Wood', '/Niagara/Spark', '/Script/DatasmithContent'],
      '/Game/Rock': ['/Game/Moss', '/Script/UMG'],
      '/Game/Water': ['/ControlRigModules/Arm', '/Script/WaterCore'],
    }
    const unsaved = ['/Game/Chair', '/Game/Water', '/Temp/Maps/Untitled_1']
    const lacking = [{ asset: '/Game/Chair', names: ['DatasmithContent'] }, { asset: '/Game/Water', names: ['ControlRigModules', 'WaterCore'] }]
    const others = ['/Game/Maps/Yard', '/Game/New', '/Game/Rock']
    expect(await savesOf({ changed, uses })).toEqual({ calls: [others], saved: others, unsaved, lacking })
    expect(await savesOf({ changed: unsaved, uses })).toEqual({ calls: [], saved: [], unsaved, lacking })
    expect(await savesOf({ changed, uses }, LOOKS)).toEqual({ calls: [], saved: [], unsaved: changed, lacking })
  })

  it('saves an asset whose module moved to one that is there, as the configuration of the engine, a plugin, or the project says', async () => {
    const root = await scratch()
    await writeFiles(root, {
      'Engine/Config/BaseEngine.ini': '[CoreRedirects]\n+ClassRedirects=(OldName="/Script/OldFx.Spark",NewName="/Script/Niagara.Spark")\n'
        + '+ClassRedirects=(OldName="/Script/WaterCore.Lake",NewName="/Script/WaterCore.Pond")\n+ClassRedirects=(OldName="/Script/Movie.Old", NewName="/Script/Film.New")\n',
      'Plugins/Extra/Config/DefaultExtra.ini': '[CoreRedirects]\n+StructRedirects=(OldName="/Script/OldExtra.Row", NewName="/Script/UMG.Row")\n',
      'Race/Config/DefaultEngine.ini': utf16('[CoreRedirects]\r\n+ClassRedirects=(OldName="/Script/Rennen.Zoë",NewName="/Script/UMG.Zoë")\r\n'),
      'Off/Config/DefaultOff.ini': '[CoreRedirects]\n+ClassRedirects=(OldName="/Script/Gone.Thing",NewName="/Script/UMG.Thing")\n',
    })
    const modules = { Fx: 'OldFx', Row: 'OldExtra', Racer: 'Rennen', Lake: 'WaterCore', Movie: 'Movie', Thing: 'Gone' }
    const assets = Object.entries(modules).map(([name, module]) => [`/Game/${name}`, [`/Script/${module}`]] as const)
    expect(await savesOf({ root, changed: assets.map(([asset]) => asset), uses: Object.fromEntries(assets) })).toMatchObject({
      saved: ['/Game/Fx', '/Game/Racer', '/Game/Row'],
      lacking: [{ asset: '/Game/Lake', names: ['WaterCore'] }, { asset: '/Game/Movie', names: ['Movie'] }, { asset: '/Game/Thing', names: ['Gone'] }],
    })
  })

  it('leaves the level of such an actor unsaved, which would save the actor\'s own file too', async () => {
    const actor = '/Game/__ExternalActors__/Maps/Yard/0/AB/XYZ'
    const lawn = '/Game/__ExternalActors__/Maps/Yard2/0/CD/XYZ'
    const uses = { [actor]: ['/Script/WaterCore'], '/Game/Maps/Yard': ['/DatasmithContent/Materials/Glass'] }
    const changed = [actor, lawn, '/Game/Maps/Yard', '/Game/Maps/Yard2']
    expect(await savesOf({ changed, uses })).toEqual({
      calls: [['/Game/Maps/Yard2', lawn]], saved: ['/Game/Maps/Yard2', lawn], unsaved: ['/Game/Maps/Yard', actor],
      lacking: [{ asset: '/Game/Maps/Yard', names: ['DatasmithContent', 'WaterCore'] }, { asset: actor, names: ['WaterCore'] }],
    })
    // The actor's own file can be saved while its level, which another plugin holds back, cannot.
    expect(await savesOf({ changed: [lawn, '/Game/Maps/Yard2'], uses: { '/Game/Maps/Yard2': ['/Script/WaterCore'] } })).toMatchObject({
      calls: [[lawn]], saved: [lawn], unsaved: ['/Game/Maps/Yard2'],
    })
  })

  it('says what stayed unsaved, what it uses, and what the user can do', async () => {
    const lacking = [{ asset: '/Game/Chair', names: ['DatasmithContent'] }, { asset: '/Game/Maps/Yard', names: ['DatasmithContent', 'WaterCore'] }]
    const code = { [SAVES]: saves(['/Game/Rock'], ['/Game/Chair', '/Game/Maps/Yard', '/Temp/Untitled_1'], lacking) }
    const made = await withEditor({ tools: { 'Looks.CaptureToolset.Done': {} }, code })
    const said = [
      'Saved /Game/Rock.',
      'Not saved: /Temp/Untitled_1. A level that was never saved needs a path first, such as with EditorToolset.LevelToolset.CreateLevel.',
      'Not saved: /Game/Chair (uses DatasmithContent), /Game/Maps/Yard (uses DatasmithContent and WaterCore). The editor has no plugin or C++ module of these names, '
      + 'and saving an asset would remove for good what it uses of them. Its changes last until the editor ends; unreal_stop with editor: true drops them. '
      + 'Tell the user, who can bring back a plugin that holds only content by copying its folder into the project\'s Plugins folder. Once the user agreed to lose '
      + 'what is missing, save an asset with unreal_python: unreal.EditorLoadingAndSavingUtils.save_packages([unreal.find_package("/Game/Chair")], True)',
    ].join('\n')
    expect(text(await made.call('unreal_edit', { calls: [{ tool: 'CaptureToolset.Done' }] }))).toBe(`1. Looks.CaptureToolset.Done: done\n\n${said}`)
    expect(text(await made.call('unreal_python', { code: '1' }))).toBe(`The code ran.\n\n${said}`)
  })

  it('runs no tool of the editor that saves by itself while an asset must stay unsaved', async () => {
    const groups = { AssetToolset: ['SaveAsset'], EditorAppToolset: ['CloseEditorForAsset'], LevelToolset: ['CommitLevelInstance', 'LoadLevel', 'SaveActor', 'SaveCurrentLevel'] }
    const names = Object.entries(groups).flatMap(([group, tools]) => tools.map(name => `EditorToolset.${group}.${name}`))
    const toolsets = Object.keys(groups).map(group => ({ name: `EditorToolset.${group}`, tools: names.filter(name => name.includes(`.${group}.`)).map(name => tool(name)) }))
    const tools = Object.fromEntries(names.map(name => [name, {}]))
    const held = { toolsets, tools, code: { [LOOKS]: saves([], ['/Game/Chair'], [{ asset: '/Game/Chair', names: ['DatasmithContent'] }]) } }
    const made = await withEditor(held)
    const run = async (name: string, args: object = {}): Promise<string> => text(await made.call('unreal_edit', { calls: [{ tool: name, args }], save: false }))
    const saving: [string, object?][] = [
      ['AssetToolset.SaveAsset', { assetPath: '/Game/Rock' }], ['LevelToolset.SaveActor'], ['LevelToolset.SaveCurrentLevel'], ['LevelToolset.CommitLevelInstance', { bDiscard: false }],
      ['LevelToolset.LoadLevel', { levelPath: '/Game/Yard', unsavedChangesPolicy: 'Save' }], ['EditorAppToolset.CloseEditorForAsset', { assetPath: '/Game/Rock', unsavedChanges: 'Save' }],
    ]
    for (const [name, args] of saving) {
      expect(await run(name, args)).toBe(
        `1. EditorToolset.${name}: failed: The editor changed assets that would lose for good what they use of missing plugins if they were saved: /Game/Chair (uses `
        + 'DatasmithContent). This tool saves by itself, so leave it out: the edit saves the other assets afterwards.')
    }
    expect(await made.requests('tool')).toEqual([])
    // Without such an argument these save nothing.
    const others: [string, object][] = [
      ['LevelToolset.CommitLevelInstance', { bDiscard: true }], ['LevelToolset.LoadLevel', { levelPath: '/Game/Save' }], ['EditorAppToolset.CloseEditorForAsset', { unsavedChanges: 'Discard' }],
    ]
    for (const [name, args] of others) expect(await run(name, args)).toBe(`1. EditorToolset.${name}: done`)
    await made.configure({ editor: { ...held, code: { [LOOKS]: saves([], ['/Game/Rock']) } } })
    for (const [name, args] of saving) expect(await run(name, args)).toBe(`1. EditorToolset.${name}: done`)
  })
})

describe('a project of another Unreal Engine', () => {
  const naming = (release: string): string => `{"EngineAssociation": "${release}"}`
  const file = (made: Studio): Promise<string> => readFile(join(made.work, 'Race.uproject'), 'utf8')
  const editors = async (made: Studio): Promise<number> => (await made.programs()).filter(program => program === 'UnrealEditor-Cmd').length

  it.each<[string, Record<string, unknown>]>([
    ['unreal_edit', { calls: [{ tool: 'CaptureToolset.Done' }] }],
    ['unreal_python', { code: '1' }],
  ])('is changed by %s only after the user agreed to convert it, once, when that one is older', async (name, args) => {
    const made = await withEditor({ tools: { 'Looks.CaptureToolset.Done': {} } })
    await writeFiles(made.work, { 'Race.uproject': naming('5.3') })
    const refusal = 'Error: Race was made with Unreal Engine 5.3, and WASD Engine runs Unreal Engine 5.9: every asset that this call changes would be saved for 5.9, and '
      + '5.3 cannot open it any more. Ask the user whether to convert this project, or to work on a copy of it. To convert it, call again with convert: true. For a copy, '
      + 'copy its folder, and pass the copy as project with convert: true.'
    // Also when the call saves nothing, since the editor keeps the change for the next call that does.
    for (const more of [{}, { convert: false }, { save: false }]) expect(await failure(made, name, { ...args, ...more })).toBe(refusal)
    expect(await editors(made)).toBe(0)
    expect(await file(made)).toBe(naming('5.3'))
    expect((await made.call(name, { ...args, convert: true })).isError).toBe(false)
    expect(await file(made)).toBe(naming('5.9'))
    expect((await made.call(name, args)).isError).toBe(false)
    expect(await editors(made)).toBe(1)
  })

  it('lists its editor\'s tools without asking, and starts that editor again for the converted project', async () => {
    const made = await withEditor({ tools: { 'Looks.CaptureToolset.Done': {} } })
    await writeFiles(made.work, { 'Race.uproject': naming('5.3') })
    expect(text(await made.call('unreal_tools'))).toContain('The editor has 7 tools')
    expect(await file(made)).toBe(naming('5.3'))
    expect((await made.call('unreal_edit', { calls: [{ tool: 'CaptureToolset.Done' }], convert: true })).isError).toBe(false)
    expect(await editors(made)).toBe(2)
  })

  it('runs its game, and code in it, without asking', async () => {
    const made = await withEditor()
    await writeFiles(made.work, { 'Race.uproject': naming('5.3') })
    expect((await made.call('unreal_run')).isError).toBe(false)
    expect((await made.call('unreal_python', { code: '1', where: 'game' })).isError).toBe(false)
    expect(await file(made)).toBe(naming('5.3'))
  })

  it('stays as it is until the user accepted Epic\'s license, and when that one is newer', async () => {
    const without = await studio({}, { accepted: false })
    await writeFiles(without.work, { 'Race.uproject': naming('5.3') })
    expect(await failure(without, 'unreal_python', { code: '1', convert: true })).toBe(`Error: ${statusMessage({ state: 'missing', needs: 'agreement' })}`)
    expect(await file(without)).toBe(naming('5.3'))
    const made = await withEditor()
    await writeFiles(made.work, { 'Race.uproject': naming('6.0') })
    expect(await failure(made, 'unreal_python', { code: '1', convert: true })).toContain('Race was made with Unreal Engine 6.0, and WASD Engine runs Unreal Engine 5.9,')
    expect(await file(made)).toBe(naming('6.0'))
    expect(await editors(made)).toBe(0)
  })

  it('stays as it is when no editor can start with it, also after the user agreed', async () => {
    const made = await withEditor()
    await writeFiles(made.work, { 'Race.uproject': naming('5.3'), 'Config/CommandLineAliases.ini': '[CommandLineAliases]\nLook=-log\n' })
    expect(await failure(made, 'unreal_python', { code: '1', convert: true })).toContain('CommandLineAliases.ini')
    expect(await file(made)).toBe(naming('5.3'))
  })

  it('needs a plugin that the build lacks before anyone is asked to convert it', async () => {
    const made = await withEditor()
    const older = '{"EngineAssociation": "5.3", "Plugins": [{"Name": "Water", "Enabled": true}]}'
    await writeFiles(made.work, { 'Race.uproject': older })
    for (const convert of [false, true]) {
      expect(await failure(made, 'unreal_python', { code: '1', convert })).toContain('Race uses the plugin Water, which WASD Engine\'s build of Unreal Engine does not have.')
    }
    expect(await file(made)).toBe(older)
  })
})

describe('unreal_package', () => {
  it('packages the game beside the project or where the call says', async () => {
    const made = await withEditor()
    const beside = `${made.work} builds/Race.app`
    expect(text(await made.call('unreal_package'))).toBe(`Packaged the game: ${beside}`)
    expect(await readFile(join(beside, 'Contents', 'MacOS', 'Race'), 'utf8')).toBe('Shipping')
    expect(text(await made.call('unreal_package', { configuration: 'development', folder: 'out' }))).toBe(`Packaged the game: ${made.work}/out/Race.app`)
    expect(await readFile(join(made.work, 'out', 'Race.app', 'Contents', 'MacOS', 'Race'), 'utf8')).toBe('Development')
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
