/** The tools that make a project and run, test, and stop its game, against a stand-in engine. */
import { rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { statusMessage, UnrealInstallation } from '../src/installation.ts'
import { callTool, text } from './composition.ts'
import { going, until, writeFiles } from './scratch.ts'
import { studio, type Studio } from './studio.ts'

/** The name that tells users which engine a game runs in. */
const ENGINE = 'Unreal Engine 5.9.0 in WASD Engine\'s own build, a fork of Unreal Engine maintained independently of Epic Games'

/** Make a project in the working directory. */
async function withProject(...options: Parameters<typeof studio>): Promise<Studio> {
  const made = await studio(...options)
  expect((await made.call('unreal_project', { name: 'Race', template: 'third_person' })).isError).toBe(false)
  return made
}

/** Wait until a game that says hello only later has connected. */
async function connected(made: Studio): Promise<void> {
  await until(async () => (await made.records()).some(({ game, connected }) => game !== undefined && connected === true))
}

/** What a call that must fail says. */
async function failure(made: Studio, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await made.call(name, args)
  expect(result.isError).toBe(true)
  return text(result)
}

describe('unreal_project', () => {
  it('makes a project in the working directory or in a folder of it', async () => {
    const made = await studio()
    expect(text(await made.call('unreal_project', { name: 'Race', template: 'third_person', variant: 'Combat' }))).toBe(
      `Created ${made.work}/Race.uproject. Its game opens /Game/Variant_Combat/Lvl_Combat. Its other maps: /Game/ThirdPerson/Lvl_ThirdPerson. Run it with unreal_run.`)
    await writeFiles(join(made.engine.root, 'Templates'), { 'TP_BlankBP/Config/DefaultEngine.ini': '' })
    expect(text(await made.call('unreal_project', { name: 'Blank', template: 'blank', project: 'more/blank' }))).toBe(
      `Created ${made.work}/more/blank/Blank.uproject. Run it with unreal_run.`)
  })

  it('says that the user has to accept Epic\'s license first', async () => {
    const made = await studio({}, { accepted: false })
    expect(await failure(made, 'unreal_project', { name: 'Race', template: 'blank' })).toBe(`Error: ${statusMessage({ state: 'missing', needs: 'agreement' })}`)
  })
})

describe('unreal_run', () => {
  it('can be stopped from the tray while waiting for the engine', async () => {
    const made = await withProject()
    const { godot } = made.ctx
    let stopping: Promise<void> | undefined
    const requireEngine = vi.spyOn(UnrealInstallation.prototype, 'require').mockImplementationOnce(async (signal) => {
      stopping = godot.stopAgentPlaytests()
      signal.throwIfAborted()
      throw new Error('The start escaped the tray stop.')
    })
    try {
      expect(await failure(made, 'unreal_run')).toContain('stopped')
      expect(godot.session(made.agent).run).toBeUndefined()
    } finally {
      requireEngine.mockRestore()
      await stopping
    }
  })

  it('starts the game as asked, and shows it', async () => {
    const made = await withProject({ game: { scene: '/Game/Maps/Two', logs: [{ level: 'warning', message: 'careful' }, { level: 'stdout', message: 'hello' }] } })
    const result = await made.call('unreal_run', {
      map: '/Game/Maps/Two', width: 640, height: 360, muted: false, args: ['-ExecCmds=stat fps'], wait: 2, shot: true,
    })
    expect(text(result)).toBe(`Race runs in ${ENGINE}, map /Game/Maps/Two, at 640x360.\n\nThe game logged:\n- warning: careful`)
    expect(result.content[1]).toMatchObject({ type: 'image', attachment: { attachmentId: 'image-1', mediaType: 'image/jpeg', name: 'unreal-game.jpg' } })
    expect(await made.requests('wait')).toMatchObject([{ frames: 1 }, { frames: 1 }, { seconds: 2 }])
    expect(await made.requests('screenshot')).toMatchObject([{ maxWidth: 640, format: 'jpeg' }])
    const { args } = (await made.records()).findLast(({ program }) => program === 'UnrealEditor-Cmd')!
    expect(args).toEqual(expect.arrayContaining([join(made.work, 'Race.uproject'), '/Game/Maps/Two', '-game', '-ResX=640', '-ResY=360', '-ExecCmds=stat fps']))
  })

  it('opens a map whose name is in another language', async () => {
    const made = await withProject({ game: { scene: '/Game/マップ/レベル1' } })
    expect(text(await made.call('unreal_run', { map: '/Game/マップ/レベル1' }))).toContain(', map /Game/マップ/レベル1, ')
    expect((await made.records()).findLast(({ program }) => program === 'UnrealEditor-Cmd')?.args?.[1]).toBe('/Game/マップ/レベル1')
  })

  it('takes the project\'s own map, the default size, and no picture unless asked', async () => {
    const made = await withProject({ game: { scene: '' } })
    const result = await made.call('unreal_run')
    expect(text(result)).toBe(`Race runs in ${ENGINE}, at 1280x720, muted.`)
    expect(result.content).toHaveLength(1)
    expect(await made.requests('screenshot')).toEqual([])
    const blind = await withProject({}, { vision: false })
    expect((await blind.call('unreal_run', { shot: true })).content).toHaveLength(1)
  })

  it('refuses arguments that cannot work', async () => {
    const made = await withProject()
    expect(await failure(made, 'unreal_run', { width: 640 })).toBe('Error: Give width and height together.')
    for (const [width, height] of [[20_000, 100], [0, 720], [640, -1], [16_384, 4096]]) {
      expect(await failure(made, 'unreal_run', { width, height })).toBe('Error: width and height must be integers from 1 to 16384, with at most the pixels of 7680x4320.')
    }
    expect(await failure(made, 'unreal_run', { wait: 121 })).toBe('Error: wait must be from 0 to 120 seconds.')
    expect(await failure(made, 'unreal_run', { map: 'Maps/Two' })).toContain('/Game/')
    expect(await failure(made, 'unreal_run', { project: 'nowhere' })).toContain('nowhere')
    expect(await made.programs()).not.toContain('UnrealEditor-Cmd')
  })

  it('refuses args that open a window before it starts anything, and passes on others', async () => {
    const made = await withProject()
    const started = await made.programs()
    for (const [refused, ...others] of [
      ['-log', '-x'], ['-NoAgentMode'], ['/LOG'], ['--noagentmode'], ['-LiveCoding'], ['-run=Cook'], ['CookCommandlet'], ['/CookCommandlet'],
    ] as const) {
      expect(await failure(made, 'unreal_run', { args: [...others, refused] })).toBe(`Error: args may not hold ${refused}: it opens a window, and Unreal runs without one.`)
    }
    // Unreal also reads an option from the middle of an argument, and the console commands in one.
    expect(await failure(made, 'unreal_run', { args: ['-Name=a -log b'] })).toContain('args may not hold -log: ')
    expect(await failure(made, 'unreal_run', { args: ['-ExecCmds="stat fps, showlog"'] })).toContain('args may not hold showlog: ')
    // A file's console commands or options, which no check sees, and a path on another computer.
    for (const [args, refused] of [[['-EXEC=cmds.txt'], 'EXEC='], [['-Name=x,exec=cmds.txt'], 'exec='], [['-cmdlinefile=more.txt'], '-cmdlinefile=']] as const) {
      expect(await failure(made, 'unreal_run', { args })).toBe(
        `Error: args may not hold ${refused}: it runs what a file holds, which no check sees and which may open a window, and Unreal runs without one.`)
    }
    expect(await failure(made, 'unreal_run', { args: ['-ExecCmds=stat fps,exec cmds.txt'] })).toBe(
      'Error: args may not hold exec: it runs console commands that no check sees, which may open a window, and Unreal runs without one.')
    expect(await failure(made, 'unreal_run', { args: ['-abslog=\\\\host\\share\\race.log'] })).toBe(
      'Error: args may not hold -abslog=\\\\host\\share\\race.log: it names a path on another computer; pass one on this computer.')
    expect(await made.programs()).toEqual(started)
    const args = ['-log=race.txt', '-LogCmds=LogRace Verbose', '-windowed', '-prologue', '/Game/Maps/Log', '-ExecCmds=stat fps,ke * Help']
    expect((await made.call('unreal_run', { args })).isError).toBe(false)
    expect((await made.records()).findLast(({ program }) => program === 'UnrealEditor-Cmd')!.args).toEqual(expect.arrayContaining(args))
  })

  it('says why the game did not start or ended', async () => {
    const made = await withProject({ game: { exitBeforeHello: 1, stdout: 'LogInit: Error: no such plugin\n' } })
    expect(await failure(made, 'unreal_run')).toContain('no such plugin')
    await made.configure({ game: { exitOn: 'wait', logs: [{ level: 'error', message: 'Accessed None' }] } })
    const ended = await failure(made, 'unreal_run')
    expect(ended).toContain('the game fell over')
    expect(ended).toContain('The game logged:\n- error: Accessed None')
  })

  it('says why a game ended during the wait or the picture, with what it logged until then', async () => {
    const made = await withProject()
    for (const [exitOn, args] of [['seconds', { wait: 1 }], ['screenshot', { shot: true }]] as const) {
      await made.configure({ game: { exitOn, logs: [{ level: 'error', message: 'Accessed None' }] } })
      const ended = await failure(made, 'unreal_run', args)
      expect(ended).toContain('the game fell over')
      expect(ended).toContain('The game logged:\n- error: Accessed None')
    }
  })

  it('lets the wait pass in real time while the game is paused, and says so', async () => {
    const made = await withProject({ game: { paused: true } })
    expect(text(await made.call('unreal_run', { wait: 2 }))).toBe(
      `Race runs in ${ENGINE}, map /Game/Map, at 1280x720, muted.\n\nWaited 2.00 s of real time; the game is paused.`)
    expect(await made.requests('input')).toMatchObject([{ events: [{ wait: 2 }] }])
  })

  it('reports a game that refuses a request, and one that the user stops meanwhile', async () => {
    const made = await withProject({ game: { refuses: { wait: 'no frames' } } })
    expect(await failure(made, 'unreal_run')).toBe('Error: no frames')
    // What the game logged goes with any failure, which keeps its code.
    await made.configure({ game: { refuses: { wait: 'no frames' }, logs: [{ level: 'error', message: 'Accessed None' }] } })
    const refused = await made.call('unreal_run')
    expect(text(refused)).toBe('Error: no frames\n\nThe game logged:\n- error: Accessed None')
    expect(refused.error?.info).toMatchObject({ code: 'GODOT_REQUEST_REFUSED' })
    await made.configure({ game: { logs: [{ level: 'error', message: 'Accessed None' }] } })
    vi.spyOn(made.ctx.attachments, 'saveImage').mockRejectedValue(new Error('the disk is full'))
    expect(await failure(made, 'unreal_run', { shot: true })).toBe('Error: the disk is full\n\nThe game logged:\n- error: Accessed None')
    await made.configure({ game: { silentOn: 'wait' } })
    const starting = failure(made, 'unreal_run')
    await vi.waitFor(async () => { expect(await made.requests('wait')).toHaveLength(4) })
    await made.ctx.godot.stop(made.agent.id, going)
    expect(await starting).toBe('Error: The game ended.')
  })
})

describe('unreal_play', () => {
  it('runs steps in order and shows all shots as one sheet', async () => {
    const made = await withProject({ game: {
      code: { speed: { value: { x: 1 }, output: ['hi'] }, 'stat unit': { output: ['Frame: 8 ms'] } },
      logsOn: { eval: [{ level: 'stdout', message: 'said' }, { level: 'error', message: 'Accessed None' }] },
    } })
    const result = await made.call('unreal_play', { steps: [
      { label: 'drive', events: [{ key: 'W', hold: 1 }, { wait: 1 }], shot: true },
      { python: 'speed', wait: 0.5, shot: true },
      { console: 'stat unit' },
    ] })
    expect(text(result)).toBe([
      'Started the game.',
      '1. drive: done, shot 1',
      '2. Step: done, shot 2', '   value {"x":1}', '   | hi', '   | said',
      '3. Step: done', '   | Frame: 8 ms', '   | said',
      '',
      'The game logged:', '- error (2 times): Accessed None',
    ].join('\n'))
    expect(made.images).toHaveLength(1)
    expect(made.images[0]).toMatchObject({ mediaType: 'image/jpeg', name: 'unreal-shots.jpg' })
    // The stand-in's two pictures of 64x36 lie above each other.
    const { width, height } = await sharp(made.images[0]!.data).metadata()
    expect([width, height]).toEqual([64, 72])
    expect(await made.requests('input')).toMatchObject([{ events: [{ kind: 'key', key: 'W', pressed: true, hold: 1 }, { wait: 1 }] }])
    expect(await made.requests('wait')).toMatchObject([{ frames: 1 }, { frames: 2 }, { frames: 1 }, { seconds: 0.5 }, { frames: 2 }])
  })

  it('takes steps under another name, one step and one event without a list, and numbers and labels in another form', async () => {
    const made = await withProject()
    const result = await made.call('unreal_play', { actions: { label: 3, events: { key: 'W', hold: '1' }, wait: '0.5', shot: 'true' } })
    expect(text(result)).toBe(['Started the game.', '1. 3: done, shot 1', '', 'No new errors or warnings.'].join('\n'))
    expect(await made.requests('input')).toMatchObject([{ events: [{ kind: 'key', key: 'W', pressed: true, hold: 1 }] }])
  })

  it('shows each line that a console command printed once, those of the game\'s own categories from its log', async () => {
    const made = await withProject({ game: { code: { 'ke * Jump': {
      output: ['Ran Jump'], logged: [['LogBlueprintUserMessages', '[BP_Hero_C_0] Jumped'], ['LogConsoleResponse', 'Jump: 1 actor']],
    } } } })
    expect(text(await made.call('unreal_play', { steps: [{ console: 'ke * Jump' }] }))).toBe([
      'Started the game.', '1. Step: done', '   | Ran Jump', '   | Jump: 1 actor', '   | LogBlueprintUserMessages: [BP_Hero_C_0] Jumped', '', 'No new errors or warnings.',
    ].join('\n'))
  })

  it('goes on with the running game, and starts it again when it should', async () => {
    const made = await withProject()
    const step = { steps: [{ console: 'stat unit' }] }
    const run = { map: '/Game/Maps/Two', width: 640, height: 360, muted: false, args: ['-x'] }
    await made.call('unreal_run', run)
    expect(text(await made.call('unreal_play', step))).toBe('1. Step: done\n\nNo new errors or warnings.')
    expect(text(await made.call('unreal_play', { ...step, restart: true }))).toContain('Restarted the game.\n')
    const files = Object.fromEntries(Array.from({ length: 7 }, (_, index) => [`Config/More${index}.ini`, '']))
    await writeFiles(made.work, files)
    expect(text(await made.call('unreal_play', { ...step, restart: false }))).toContain(
      'The game still runs without the changes to Config/More0.ini, Config/More1.ini, Config/More2.ini, Config/More3.ini, Config/More4.ini, and 2 more.\n')
    expect(text(await made.call('unreal_play', step))).toContain('Restarted the game: Config/More0.ini, ')
    expect(text(await made.call('unreal_play', step))).not.toContain('tarted the game')
    await writeFiles(made.work, { 'Config/One.ini': '' })
    expect(text(await made.call('unreal_play', step))).toContain('Restarted the game: Config/One.ini changed since it started.\n')
    await rm(join(made.work, 'Config/One.ini'))
    expect(text(await made.call('unreal_play', step))).toContain('Restarted the game: Config/One.ini changed since it started.\n')
    const ahead = new Date(Date.now() + 3_600_000)
    await utimes(join(made.work, 'Config/More0.ini'), ahead, ahead)
    expect(text(await made.call('unreal_play', step))).toContain('Restarted the game: Config/More0.ini changed since it started.\n')
    expect(text(await made.call('unreal_play', step))).not.toContain('tarted the game')
    await made.call('unreal_stop')
    expect(text(await made.call('unreal_play', step))).toContain('Started the game again, since it had ended.')
    // Each start keeps what the first one asked for.
    const starts = (await made.records()).filter(({ program }) => program === 'UnrealEditor-Cmd')
    expect(starts).toHaveLength(7)
    for (const { args } of starts) expect(args).toEqual(expect.arrayContaining(['/Game/Maps/Two', '-ResX=640', '-ResY=360', '-x']))
    await writeFiles(made.work, { 'other/Other.uproject': '{}' })
    expect(text(await made.call('unreal_play', { ...step, project: 'other' }))).toContain('Started the game.\n')
  })

  it('waits for a game that is still starting, such as after a call that the client gave up', async () => {
    const made = await withProject({ game: { helloWaits: true } })
    const client = new AbortController()
    const given = callTool(made, 'unreal_run', {}, client.signal)
    await connected(made)
    client.abort()
    expect((await given).isError).toBe(true)
    const played = made.call('unreal_play', { steps: [{}] })
    await made.sayHello()
    expect(text(await played)).toBe('1. Step: done\n\nNo new errors or warnings.')
    expect((await made.programs()).filter(program => program === 'UnrealEditor-Cmd')).toHaveLength(1)
  })

  it('starts the game again for a file that changed while it started', async () => {
    const made = await withProject({ game: { helloWaits: true } })
    const starting = made.call('unreal_run')
    await connected(made)
    await writeFiles(made.work, { 'Config/Race.ini': '' })
    await made.sayHello()
    expect((await starting).isError).toBe(false)
    expect(text(await made.call('unreal_play', { steps: [{}] }))).toContain('Restarted the game: Config/Race.ini changed since it started.\n')
    expect(text(await made.call('unreal_play', { steps: [{}] }))).toBe('1. Step: done\n\nNo new errors or warnings.')
  })

  it('ends at a failed step, says what it did, and shortens what is too long', async () => {
    const made = await withProject({ game: { code: {
      long: { value: 'v'.repeat(2000), output: Array.from({ length: 1000 }, (_, index) => `${index} ${'p'.repeat(400)}`) },
      bad: { error: 'Traceback:\n  boom' },
    } } })
    const result = text(await made.call('unreal_play', { steps: [{ python: 'long' }, { python: 'bad', wait: 5, shot: true }, { wait: 1 }, { wait: 1 }] }))
    expect(result).toContain(`   value "${'v'.repeat(1499)}… (502 more characters)\n   | 0 ${'p'.repeat(298)}… (102 more characters)`)
    // The game answers with the first 400 lines and how many more there were.
    expect(result).toContain('   | … 990 more lines\n2. Step: failed\n   Traceback:\n     boom\n2 steps did not run.')
    expect(text(await made.call('unreal_play', { steps: [{ python: 'bad' }, { wait: 1 }] }))).toContain('\n1 step did not run.')
    expect(await made.requests('screenshot')).toEqual([])
  })

  it('reports what an earlier game logged apart from the new game\'s errors', async () => {
    const made = await withProject({ game: { logsOn: { quit: [{ level: 'error', message: 'too late' }] } } })
    await made.call('unreal_run')
    expect(text(await made.call('unreal_play', { steps: [{ wait: 1 }], restart: true }))).toBe(
      'Restarted the game.\n1. Step: done\n\nAn earlier game, which has ended, logged:\n- error: too late')
  })

  it('reports a game that ends during a step, and steps that take too long', async () => {
    const made = await withProject({ game: { exitOn: 'input' } })
    expect(text(await made.call('unreal_play', { steps: [{ events: [{ key: 'W' }] }] }))).toMatch(/1\. Step: failed\n {3}.*the game fell over/su)
    await made.configure({ game: { silentOn: 'input' } })
    const late = text(await made.call('unreal_play', { steps: [{ events: [{ key: 'W' }] }], timeout_seconds: 5 }))
    expect(late).toContain('1. Step: failed\n   The time for the steps is over.')
  }, 20_000)

  it('says why a game crashed that hangs afterwards, once WASD Engine ended it', async () => {
    const made = await withProject({ game: { hangOn: 'input' } }, { godot: { requestTimeoutMs: 300 } })
    const hung = text(await made.call('unreal_play', { steps: [{ events: [{ key: 'W' }] }] }))
    expect(hung).toContain('1. Step: failed\n   The game stopped responding: ')
    expect(hung).toContain('\n   Last output:\n   The process crashed: Fatal error: the bridge fell\n     in ARacer::Drive()\n')
  })

  it('lets a wait pass in real time while the game is paused, and says when waits or input reached their limit', async () => {
    const made = await withProject({ game: { paused: true } })
    expect(text(await made.call('unreal_play', { steps: [{ label: 'menu', wait: 1.5, shot: true }] }))).toContain(
      '1. menu: done, shot 1\n   Waited 1.50 s of real time; the game is paused.\n')
    expect(await made.requests('input')).toMatchObject([{ events: [{ wait: 1.5 }] }])
    await made.call('unreal_stop')
    await made.configure({ game: { late: true } })
    expect(text(await made.call('unreal_play', { steps: [{ wait: 3 }, { events: [{ key: 'W' }, { key: 'A' }] }, {}] }))).toContain([
      '1. Step: timed out', '   The wait ended at its real-time limit after 3.00 s of game time.',
      '2. Step: failed', '   The input reached its real-time limit after 1 of its 2 events; the keys and buttons it held were released.',
      '1 step did not run.',
    ].join('\n'))
  })

  it('runs several actions of one step in the order given, and leaves out fields that no step has', async () => {
    const made = await withProject({ game: { code: { one: { value: 1, output: ['first'] }, two: { value: 2 }, 'stat unit': { output: ['Frame: 8 ms'] } } } })
    const result = await made.call('unreal_play', { steps: [
      { console: 'stat unit', python: 'one', wait: 0.5, events: [{ key: 'W' }], shot: 'after the key' },
      { shot: true, wait: 0.25, code: 'two', events: [], note: 'reads the speed' },
      { label: 'hidden', shot: '' },
    ] })
    expect(text(result)).toBe([
      'Started the game.',
      '1. after the key: done, shot 1', '   value 1', '   | Frame: 8 ms', '   | first',
      '2. Step: done, shot 2', '   value 2',
      '3. hidden: done',
      'Left out, since no step has such a field: "note".',
      '',
      'No new errors or warnings.',
    ].join('\n'))
    // A single action comes before the wait wherever the step gives it.
    const requests = (await made.records()).flatMap(({ request }) => request === undefined || !['eval', 'input', 'wait', 'screenshot'].includes(String(request.type)) ? [] : [request])
    expect(requests.map(({ type, seconds, frames }) => type === 'wait' ? { seconds, frames } : type)).toEqual([
      // The call waits a frame for the game that it started.
      { frames: 1 }, 'eval', 'eval', { frames: 1 }, { seconds: 0.5 }, 'input', { frames: 2 }, 'screenshot', 'eval', { frames: 1 }, { seconds: 0.25 }, { frames: 2 }, 'screenshot',
    ])
  })

  it('takes no pictures for a model that sees none, and none without a store for them', async () => {
    for (const options of [{ vision: false }, { attachments: false }]) {
      const made = await withProject({}, options)
      const result = await made.call('unreal_play', { steps: [{ shot: true }] })
      expect(text(result)).toContain('1. Step: done\n')
      expect(result.content).toHaveLength(1)
      expect(await made.requests('screenshot')).toEqual([])
    }
  })

  it('refuses steps that cannot run before it starts anything', async () => {
    const made = await withProject()
    const refused = async (args: Record<string, unknown>): Promise<string> => await failure(made, 'unreal_play', args)
    expect(await refused({ steps: [] })).toBe('Error: steps needs 1 to 128 steps.')
    expect(await refused({ steps: Array.from({ length: 129 }, () => ({})) })).toBe('Error: steps needs 1 to 128 steps.')
    expect(await refused({ steps: Array.from({ length: 17 }, () => ({ shot: true })) })).toBe('Error: A call takes at most 16 shots.')
    expect(await refused({ steps: [{ wait: 601 }] })).toBe('Error: Step 1: wait must be from 0 to 600 seconds.')
    expect(await refused({ steps: [{}, { wait: 1, key: 'W' }] })).toBe('Error: Step 2: a step has no field "key"; it takes label, events, python, console, wait, shot.')
    expect(await refused({ steps: [{ code: 5 }] })).toBe('Error: Step 1: python must be a string.')
    for (const [console, name] of [
      ['ShowLog', 'ShowLog'], ['stat fps |showLOG ', 'showLOG'], ['stat fps\nhelp me', 'help'], ['LiveCoding.Compile', 'LiveCoding.Compile'],
      ['DumpShaderStats 1', 'DumpShaderStats'], ['DumpMaterialStats', 'DumpMaterialStats'], ['dumpshaderpipelinestats', 'dumpshaderpipelinestats'],
    ]) {
      expect(await refused({ steps: [{}, { console }] })).toBe(`Error: Step 2: the console command ${name} opens a window, and Unreal runs without one.`)
    }
    const unseen = /^Error: Step 1: the console command \w+ runs console commands that no check sees, which may open a window/u
    for (const console of ['exec cmds.txt', 'stat fps | CheatScript Win']) {
      expect(await refused({ steps: [{ console }] })).toMatch(unseen)
    }
    // A step's events are checked before the first step runs, except where in the picture they are.
    expect(await refused({ steps: [{ python: 'x = 1' }, { events: [{ key: 'W', hold: 0 }] }] })).toBe('Error: Step 2: hold must be more than 0 and at most 60 seconds.')
    expect(await refused({ steps: [{ events: [{ pressed: true }] }] })).toContain('Error: Step 1: Each event needs one of')
    expect(await made.programs()).not.toContain('UnrealEditor-Cmd')
  })
})

describe('unreal_logs', () => {
  it('reads on where the last read ended, by severity', async () => {
    const made = await withProject({ game: { logs: [
      { level: 'stdout', message: 'p'.repeat(1001) }, { level: 'warning', message: 'careful' }, { level: 'error', message: 'Accessed None' }, { level: 'script_error', message: 'Blueprint' },
    ] } })
    expect(text(await made.call('unreal_logs'))).toBe('No Unreal game has run in this Session yet, so there is no log.')
    await made.call('unreal_run')
    expect(text(await made.call('unreal_logs', { since: 0 }))).toBe([
      `printed: ${'p'.repeat(1000)}… (1 more characters)`, 'warning: careful', 'error: Accessed None', 'script_error: Blueprint', '', 'The game is running. Read on with since 4.',
    ].join('\n'))
    expect(text(await made.call('unreal_logs', { since: 0, level: 'warning' }))).toContain('warning: careful\nerror: Accessed None\nscript_error: Blueprint\n')
    expect(text(await made.call('unreal_logs', { since: 0, level: 'error', limit: 1 }))).toContain('error: Accessed None\n\n')
    await made.call('unreal_logs', { since: 0 })
    expect(text(await made.call('unreal_logs'))).toBe('No new entries.\n\nThe game is running. Read on with since 4.')
    // A limit beyond the range means its end.
    expect(text(await made.call('unreal_logs', { since: 0, limit: 0 }))).toContain('Read on with since 1.')
    expect(text(await made.call('unreal_logs', { since: 0, limit: 9999 }))).toContain('Read on with since 4.')
    await made.call('unreal_stop')
    expect(text(await made.call('unreal_logs'))).toContain('The game has ended.')
  })
})

describe('unreal_stop', () => {
  it('stops the game, and the editor when asked', async () => {
    const made = await withProject()
    expect(text(await made.call('unreal_stop', { editor: true }))).toBe('Nothing was running.')
    await made.call('unreal_run')
    await made.call('unreal_python', { code: '1' })
    expect(text(await made.call('unreal_stop'))).toBe('Stopped the game.')
    expect(text(await made.call('unreal_stop', { editor: true }))).toBe('Stopped the editor.')
    await made.call('unreal_run')
    await made.call('unreal_python', { code: '1' })
    expect(text(await made.call('unreal_stop', { editor: true }))).toBe('Stopped the game and the editor.')
  })

  it('stops nothing when the project of the editor cannot be found', async () => {
    const made = await withProject()
    await made.call('unreal_run')
    expect(await failure(made, 'unreal_stop', { editor: true, project: 'missing' })).toContain(`No .uproject file in ${join(made.work, 'missing')}`)
    expect(text(await made.call('unreal_stop'))).toBe('Stopped the game.')
  })
})

describe('a call without a Session', () => {
  it('is refused', async () => {
    const made = await studio()
    const tool = made.ctx.tools.get('unreal_stop')!
    await expect(tool.execute({}, { signal: new AbortController().signal } as never)).rejects.toThrow('The Unreal tools need a Session.')
  })
})
