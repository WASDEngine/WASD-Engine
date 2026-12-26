import { once } from 'node:events'
import { readFile, rm, symlink, utimes } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CommandHost } from '../src/command.ts'
import { MAX_PENDING } from '../src/connection.ts'
import { UnrealEditor, UnrealEditors, type EditorCommand, type EditorsOptions } from '../src/editor.ts'
import type { ReadyUnreal } from '../src/installation.ts'
import { editorArgv, UNREAL_ENV, unrealEnv } from '../src/launch.ts'
import { editorFiles, readProject, type UnrealProject } from '../src/project.ts'
import { fakeCommands, fakePlatform, installFakeUnreal, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'

vi.mock('../src/project.ts', { spy: true })

interface Studio extends FakeUnreal {
  readonly editors: UnrealEditors
  /** Create a project and return its file. */
  readonly project: (name: string) => Promise<string>
  /** How often each project was prepared. */
  readonly prepared: string[]
}

interface StudioOptions extends Partial<Omit<EditorsOptions, 'ready'>> {
  /** The grace between asking a process to end and ending it, in milliseconds. Default: the stand-ins'. */
  readonly graceMs?: number
  /** Runs while a project is prepared, as its code compiles. */
  readonly meanwhile?: (project: UnrealProject, signal: AbortSignal) => Promise<unknown>
  /** The plugin of the engine that is ready, or undefined while none is. Default: `READY`'s. */
  readonly plugin?: () => string | undefined
}

/** An engine for the commands that a spec writes itself. */
const READY: ReadyUnreal = {
  engine: { platform: fakePlatform('mac', '/'), root: '/UE_5.9', version: '5.9.0', build: '61469031' }, plugin: '/data/WasdEngine.uplugin',
}

async function studio(
  config: FakeUnrealConfig, { meanwhile, graceMs, plugin = () => READY.plugin, ...options }: StudioOptions = {},
): Promise<Studio> {
  const folder = await scratch()
  const unreal = await installFakeUnreal(folder, config)
  const prepared: string[] = []
  const commands = await fakeCommands(folder)
  const ready = (): ReadyUnreal | undefined => {
    const compiled = plugin()
    return compiled === undefined ? undefined : { engine: unreal.engine, plugin: compiled }
  }
  const editors = new UnrealEditors({
    commands: { ...commands, graceMs: graceMs ?? commands.graceMs },
    startTimeoutMs: 20_000,
    callTimeoutMs: 20_000,
    idleMs: 60_000,
    maxEditors: 2,
    prepare: async (project, signal) => {
      prepared.push(project.name)
      await meanwhile?.(project, signal)
      const start = { ready: ready()!, project, engineArgs: [], longestMs: 60_000 }
      return { ...start.ready, argv: (port, token) => editorArgv(start, port, token), env: unrealEnv(start.ready.engine, 'run') }
    },
    ready,
    ...options,
  })
  onTestFinished(() => editors.dispose())
  return {
    ...unreal,
    editors,
    prepared,
    project: async (name) => {
      await writeFiles(join(folder, name), { [`${name}.uproject`]: '{}', 'Config/DefaultEngine.ini': '' })
      const old = new Date('2026-12-01T00:00:00Z')
      for (const file of [`${name}.uproject`, 'Config/DefaultEngine.ini']) await utimes(join(folder, name, file), old, old)
      return join(folder, name, `${name}.uproject`)
    },
  }
}

const run = (code: string) => (editor: UnrealEditor): Promise<unknown> => editor.python(code, going)
const keep = (editor: UnrealEditor): Promise<UnrealEditor> => Promise.resolve(editor)

/** Let the clock move on, so that a file written next is later than what came before. */
const moment = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 10))

/** Commands that tell of each start how many of their other processes ran then. */
async function countingCommands(): Promise<{ readonly commands: CommandHost; readonly others: readonly number[] }> {
  const commands = await fakeCommands('/')
  const { subprocess } = commands
  const spawn = subprocess.spawn.bind(subprocess)
  let alive = 0
  const others: number[] = []
  vi.spyOn(subprocess, 'spawn').mockImplementation((spec) => {
    const handle = spawn(spec)
    others.push(alive++)
    void handle.done.finally(() => { alive-- })
    return handle
  })
  return { commands, others }
}

/** What became of a promise within a while: `waits` when it has not settled. */
async function soon(work: Promise<unknown>, milliseconds = 300): Promise<string> {
  const waits = new Promise<string>((resolve) => { setTimeout(() => { resolve('waits') }, milliseconds) })
  return await Promise.race([waits, work.then(() => 'done', (error: unknown) => (error as Error).message)])
}

describe('a project\'s editor', () => {
  it('starts once, lists its tools once, and answers calls one after another', async () => {
    const tools = [{ name: 'A.B.C', description: 'Does.', inputSchema: { type: 'object' } }]
    const { editors, project, programs, records, prepared } = await studio({ editor: {
      toolsets: [{ name: 'A.B', tools }, { name: 'Empty' }],
      tools: { 'A.B.C': { value: 7, delayMs: 50 } },
      code: { 'print(1)': { value: [1], output: ['1'] }, boom: { error: 'Traceback' } },
      logs: [{ level: 'warning', message: 'careful' }],
    } })
    const file = await project('Race')
    const [list, again, value, reply, failed] = await Promise.all([
      editors.use(file, going, editor => editor.listTools(going)),
      editors.use(file, going, editor => editor.listTools(going)),
      editors.use(file, going, editor => editor.callTool('A.B.C', { x: 1 }, going)),
      editors.use(file, going, editor => editor.python('print(1)', going)),
      editors.use(file, going, editor => editor.python('boom', going)),
    ])
    expect(list).toEqual([{ name: 'A.B', description: '', tools }, { name: 'Empty', description: '', tools: [] }])
    expect(again).toBe(list)
    expect(value).toBe('{"returnValue":7}')
    expect(reply).toEqual({ value: [1], output: ['1'] })
    expect(failed).toEqual({ value: null, output: [], error: 'Traceback' })
    expect(await programs()).toEqual(['UnrealEditor-Cmd'])
    expect(prepared).toEqual(['Race'])
    const requests = (await records()).flatMap(({ request }) => request === undefined ? [] : [request])
    expect(requests.map(({ type }) => type)).toEqual(['tools', 'tool', 'eval', 'eval'])
    expect(requests[1]).toEqual({ type: 'tool', id: 2, tool: 'A.B.C', input: '{"x":1}' })
    await editors.use(file, going, (editor) => {
      expect(editor.takeLog()).toEqual([{ level: 'warning', message: 'careful' }])
      expect(editor.takeLog()).toEqual([])
      return Promise.resolve()
    })
  })

  it('reports a tool\'s own failure and goes on', async () => {
    const { editors, project, programs } = await studio({ editor: { tools: { known: { error: 'no such level' } } } })
    const file = await project('Race')
    await expect(editors.use(file, going, editor => editor.callTool('known', {}, going))).rejects.toMatchObject({ code: 'UNREAL_EDITOR', message: 'no such level' })
    await expect(editors.use(file, going, editor => editor.callTool('unknown', {}, going))).rejects.toThrow('The Unreal editor refused the call.')
    expect(await programs()).toEqual(['UnrealEditor-Cmd'])
  })

  it('says why it could not start, and starts again on the next call', async () => {
    const { editors, project, configure, programs } = await studio({ editor: { exitBeforeHello: 3, stdout: 'LogInit: Error: no such plugin\n' } })
    const file = await project('Race')
    await expect(editors.use(file, going, run('1'))).rejects.toMatchObject({
      code: 'UNREAL_EDITOR', message: 'The Unreal editor of Race ended with exit code 3. Its log ends with:\nno such plugin',
    })
    await configure({})
    expect(await editors.use(file, going, run('1'))).toMatchObject({ value: null })
    expect(await programs()).toHaveLength(2)
  })

  it('reports a start that takes too long, and one whose program is missing', async () => {
    const slow = await studio({ editor: { neverReady: true } }, { startTimeoutMs: 400 })
    await expect(slow.editors.use(await slow.project('Race'), going, run('1'))).rejects.toThrow('The Unreal editor of Race did not get ready within 0 seconds.')
    const missing = await studio({}, { prepare: () => Promise.resolve({ ...READY, argv: () => ['/nowhere/UnrealEditor-Cmd'], env: UNREAL_ENV }) })
    await expect(missing.editors.use(await missing.project('Race'), going, run('1'))).rejects.toThrow('The Unreal editor could not start: ')
  })

  it('may load a large project for minutes before it says hello', async () => {
    const { editors, project, records, sayHello } = await studio({ editor: { helloWaits: true } }, { startTimeoutMs: 600_000 })
    const file = await project('Race')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    const call = editors.use(file, going, run('1'))
    await vi.waitFor(async () => { expect((await records()).at(-1)).toMatchObject({ connected: true }) }, { timeout: 5000 })
    vi.advanceTimersByTime(580_000)
    vi.useRealTimers()
    await sayHello()
    expect(await call).toMatchObject({ value: null })
  })

  it.each<[string, NonNullable<FakeUnrealConfig['editor']>, Partial<EditorsOptions>, string]>([
    ['quits', {}, {}, 'ended with exit code 0.'],
    ['goes on', { ignoresQuit: true }, { startTimeoutMs: 1000 }, 'did not get ready within 1 seconds.'],
  ])('says that its connection may have found no room among those of other programs when it %s', async (_what, config, options, failure) => {
    const commands = await fakeCommands('/')
    const { editors, project } = await studio({ editor: config }, { commands, ...options })
    const spawn = commands.subprocess.spawn.bind(commands.subprocess)
    vi.spyOn(commands.subprocess, 'spawn').mockImplementationOnce((spec) => {
      const port = Number(/-WasdPort=(\d+)/u.exec(spec.argv.join(' '))?.[1])
      // One more than may wait, so that one finds no room before the editor connects.
      for (let count = 0; count <= MAX_PENDING; count++) {
        const stranger = createConnection(port, '127.0.0.1').on('error', () => {})
        onTestFinished(() => { stranger.destroy() })
      }
      return spawn(spec)
    })
    await expect(editors.use(await project('Race'), going, run('1'))).rejects.toThrow(`The Unreal editor of Race ${failure} Other programs on this computer held every `
      + 'connection that may wait for the editor, so WASD Engine may have refused the editor\'s own. Try again.')
  })

  it.each<[string, NonNullable<FakeUnrealConfig['editor']>, string]>([
    ['another project of the same name', { opens: '/elsewhere/Race.uproject' }, '/elsewhere/Race.uproject'],
    ['no project', { opens: '' }, 'no project'],
    ['another project, of which its plugin knows only the name', { opens: '/elsewhere/Rally.uproject', namesOnly: true }, 'Rally'],
  ])('is not asked for anything when it opened %s', async (_what, config, opened) => {
    const { editors, project, records } = await studio({ editor: config })
    const file = await project('Race')
    await expect(editors.use(file, going, run('1'))).rejects.toMatchObject({
      code: 'UNREAL_EDITOR',
      message: `The Unreal editor opened ${opened} instead of ${file}, so WASD Engine ended it before it changed anything. Unreal may misread the path: `
        + 'ask the user to give the project\'s folders plain names, and try again.',
    })
    const requests = async (): Promise<unknown[]> => (await records()).flatMap(({ request }) => request?.type ?? [])
    await until(async () => (await requests()).length > 0)
    expect(await requests()).toEqual(['quit'])
  })

  it('takes calls when it names its project by a link to it, or by its name alone', async () => {
    const { editors, project, folder, configure } = await studio({})
    const [file, long] = await Promise.all([project('Race'), project('R'.repeat(70))])
    await symlink(dirname(file), join(folder, 'link'), 'junction')
    await configure({ editor: { opens: join(folder, 'link', 'Race.uproject') } })
    expect(await editors.use(file, going, run('1'))).toMatchObject({ value: null })
    await configure({ editor: { opens: `/elsewhere/${'R'.repeat(63)}.uproject`, namesOnly: true } })
    expect(await editors.use(long, going, run('1'))).toMatchObject({ value: null })
  })

  it('quotes what it printed as errors when it logged nothing', async () => {
    const argv = (): string[] => ['/bin/sh', '-c', 'echo "dyld: Library not loaded" >&2; exit 134']
    const { editors, project } = await studio({}, { prepare: () => Promise.resolve({ ...READY, argv, env: UNREAL_ENV }) })
    await expect(editors.use(await project('Race'), going, run('1'))).rejects.toThrow('ended with exit code 134. Its log ends with:\ndyld: Library not loaded')
  })

  it('reports an editor that closes its connection or stops answering', async () => {
    const closing = await studio({ editor: { closeOn: 'eval' } })
    await expect(closing.editors.use(await closing.project('Race'), going, run('1'))).rejects.toThrow('The Unreal editor closed its connection.')
    const silent = await studio({ editor: { silentOn: 'eval', stdout: 'LogPython: Display: thinking\n' } }, { callTimeoutMs: 400 })
    const file = await silent.project('Race')
    await expect(silent.editors.use(file, going, run('1'))).rejects.toThrow('did not answer within 0 seconds, so WASD Engine ended it. The next call starts it again. Its log ends with:\nLogPython: Display: thinking')
    await silent.configure({})
    expect(await silent.editors.use(file, going, run('1'))).toMatchObject({ value: null })
  })

  it('fails a call to an editor that ended', async () => {
    const { editors, project } = await studio({})
    const file = await project('Race')
    const editor = await editors.use(file, going, editor => Promise.resolve(editor))
    expect(editor.over).toBe(false)
    await editor.stop()
    expect(editor.over).toBe(true)
    await expect(editor.python('1', going)).rejects.toThrow('The Unreal editor was stopped.')
  })

  it('starts no process when it is stopped before there is one', async () => {
    const { folder, project, programs } = await studio({})
    const command: EditorCommand = { ...READY, argv: () => { throw new Error('asked for a command') }, env: {} }
    const editor = new UnrealEditor(
      await readProject(await project('Race')), command, await fakeCommands(folder), { startTimeoutMs: 1000, callTimeoutMs: 1000, idleMs: 1000, maxEditors: 1 },
    )
    const starting = editor.start()
    await editor.stop()
    await expect(starting).rejects.toThrow('The Unreal editor was stopped.')
    expect(await programs()).toEqual([])
  })

  it('ends one at once that has no connection yet over which to ask it', async () => {
    const { folder, project } = await studio({})
    const commands = { ...await fakeCommands(folder), graceMs: 10_000 }
    const asked = Promise.withResolvers<undefined>()
    const argv = (): string[] => {
      asked.resolve(undefined)
      return [process.execPath, '-e', 'setInterval(() => {}, 1000)']
    }
    const editor = new UnrealEditor(
      await readProject(await project('Race')), { ...READY, argv, env: {} }, commands,
      { startTimeoutMs: 20_000, callTimeoutMs: 1000, idleMs: 1000, maxEditors: 1 },
    )
    const starting = expect(editor.start()).rejects.toThrow('The Unreal editor was stopped.')
    await asked.promise
    expect(await soon(editor.stop(), 2000)).toBe('done')
    await starting
  })

  // On Windows nothing lets a program quit by itself but the request, which waits until the editor is done.
  it.skipIf(process.platform === 'win32')('does not first ask one that is busy with a call, which would not read it', async () => {
    const { editors, project, records } = await studio({ editor: { silentOn: 'eval', ignoresQuit: true } }, { graceMs: 10_000 })
    const file = await project('Race')
    const editor = await editors.use(file, going, keep)
    const call = expect(editors.use(file, going, run('1'))).rejects.toThrow('The Unreal editor was stopped.')
    await until(async () => (await records()).some(({ request }) => request?.type === 'eval'))
    expect(await soon(editor.stop(), 2000)).toBe('done')
    await call
  })

  it('gives one that closes its connection a while to end by itself', async () => {
    const { editors, project } = await studio({ editor: { closeOn: 'eval', ignoresQuit: true } })
    const file = await project('Race')
    const editor = await editors.use(file, going, keep)
    await expect(editors.use(file, going, run('1'))).rejects.toThrow('The Unreal editor closed its connection.')
    const ended = editor.stop()
    expect(await soon(ended, 200)).toBe('waits')
    await ended
  })

  it('ends one that ignores the request to quit', async () => {
    const { editors, project } = await studio({ editor: { ignoresQuit: true } })
    const file = await project('Race')
    await editors.use(file, going, run('1'))
    expect(await editors.stop(file)).toBe(true)
    expect(await editors.stop(file)).toBe(false)
    expect(await editors.stop('/no/Other.uproject')).toBe(false)
  })

  it('has its project open until its process is gone, for which a stop waits also when it is ending already', async () => {
    // Its process outlives the request to quit and the signal, until the test ends it.
    const { editors, project, endEditors } = await studio(
      { editor: { ignoresQuit: true, ignoresTerm: true, silentOn: 'eval' } }, { callTimeoutMs: 200, graceMs: 10_000 },
    )
    onTestFinished(endEditors)
    const file = await project('Race')
    await expect(editors.use(file, going, run('1'))).rejects.toThrow('did not answer')
    const stopped = editors.stop(file)
    expect(await soon(stopped)).toBe('waits')
    await endEditors()
    expect(await stopped).toBe(true)
    expect(await editors.stop(file)).toBe(false)
  })

  it('is gone after a stop while it loads its project, whose call fails before that', async () => {
    const { editors, project, records, endEditors } = await studio(
      { editor: { ignoresQuit: true, ignoresTerm: true, helloWaits: true } }, { graceMs: 10_000 },
    )
    onTestFinished(endEditors)
    const file = await project('Race')
    const call = expect(editors.use(file, going, run('1'))).rejects.toThrow('The Unreal editor was stopped before it started.')
    await until(async () => (await records()).some(({ connected }) => connected === true))
    const stopped = editors.stop(file)
    await call
    expect(await soon(stopped)).toBe('waits')
    await endEditors()
    expect(await stopped).toBe(true)
  })

  it('starts none when it is stopped while the project compiles, and starts on the next call', async () => {
    const compiling = Promise.withResolvers<AbortSignal>()
    let builds = 0
    const { editors, project, programs } = await studio({}, {
      meanwhile: async (_project, signal) => {
        if (builds++ > 0) return
        compiling.resolve(signal)
        // A build that ends when asked.
        await new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true }) })
      },
    })
    const file = await project('Race')
    const call = editors.use(file, going, run('1'))
    const signal = await compiling.promise
    expect(await editors.stop(file)).toBe(true)
    expect(signal.aborted).toBe(true)
    await expect(call).rejects.toMatchObject({ code: 'UNREAL_EDITOR', message: 'The Unreal editor was stopped before it started.' })
    expect(await programs()).toEqual([])
    expect(await editors.stop(file)).toBe(false)
    expect(await editors.use(file, going, run('1'))).toMatchObject({ value: null })
    expect(await programs()).toEqual(['UnrealEditor-Cmd'])
  })

  it('starts none when it is stopped before its call has done what comes first', async () => {
    const { editors, project, programs } = await studio({})
    const file = await project('Race')
    const waits = Promise.withResolvers<undefined>()
    // Such as while the call waits for WASD Engine's plugin to compile before it converts an older project.
    const call = editors.use(file, going, run('1'), async (signal) => {
      const stopped = once(signal, 'abort')
      waits.resolve(undefined)
      await stopped
      signal.throwIfAborted()
    })
    await waits.promise
    expect(await editors.stop(file)).toBe(true)
    await expect(call).rejects.toMatchObject({ code: 'UNREAL_EDITOR', message: 'The Unreal editor was stopped before it started.' })
    expect(await editors.stop(file)).toBe(false)
    expect(await programs()).toEqual([])
  })

  it('starts none when it is stopped while its call waits until the editor of another project is gone', async () => {
    const { editors, project, programs, records, endEditors } = await studio(
      { editor: { ignoresQuit: true, ignoresTerm: true } }, { maxEditors: 1, graceMs: 10_000 },
    )
    onTestFinished(endEditors)
    await editors.use(await project('Other'), going, run('1'))
    const file = await project('Race')
    const call = expect(editors.use(file, going, run('1'))).rejects.toThrow('The Unreal editor was stopped before it started.')
    await until(async () => (await records()).some(({ request }) => request?.type === 'quit'))
    const stopped = editors.stop(file)
    await endEditors()
    expect(await stopped).toBe(true)
    await call
    expect(await programs()).toEqual(['UnrealEditor-Cmd'])
  })

  it('says why it has no process, closes its port, and starts on the next call', async () => {
    const commands = await fakeCommands('/')
    const { editors, project, programs } = await studio({}, { commands })
    const file = await project('Race')
    // The next call finds the project as this one left it.
    await editors.use(file, going, keep)
    await editors.stop(file)
    let port = 0
    vi.spyOn(commands.subprocess, 'spawn').mockImplementationOnce((spec) => {
      port = Number(/-WasdPort=(\d+)/u.exec(spec.argv.join(' '))?.[1])
      throw new Error('spawn EMFILE')
    })
    await expect(editors.use(file, going, run('1'))).rejects.toMatchObject({ code: 'UNREAL_EDITOR', message: 'The Unreal editor could not start: spawn EMFILE' })
    const socket = createConnection(port, '127.0.0.1')
    await expect(once(socket, 'connect')).rejects.toThrow('ECONNREFUSED')
    expect(await editors.use(file, going, run('1'))).toMatchObject({ value: null })
    expect(await programs()).toHaveLength(2)
  })

  it('is one for a project, whatever links lead to it', async () => {
    const { editors, project } = await studio({})
    const file = await project('Race')
    const link = `${dirname(file)} link`
    await symlink(dirname(file), link, 'junction')
    const linked = join(link, 'Race.uproject')
    const [first, second] = await Promise.all([editors.use(file, going, keep), editors.use(linked, going, keep)])
    expect(second).toBe(first)
    await writeFiles(dirname(file), { 'Source/Race/Race.cpp': '' })
    await editors.endOutdated(await readProject(linked), going)
    expect(first.over).toBe(true)
    await editors.use(file, going, keep)
    expect(await editors.stop(linked)).toBe(true)
  })

  it('leaves no half-started editor behind a cancelled call, and skips a call cancelled while it waits', async () => {
    const { editors, project, programs, configure } = await studio({ editor: { neverReady: true } })
    const file = await project('Race')
    const controller = new AbortController()
    const starting = editors.use(file, controller.signal, run('1'))
    const waiting = editors.use(file, controller.signal, run('2'))
    await until(async () => (await programs()).length === 1)
    controller.abort(new Error('never mind'))
    await expect(starting).rejects.toThrow('never mind')
    await expect(waiting).rejects.toThrow('never mind')
    await configure({})
    expect(await editors.use(file, going, run('1'))).toMatchObject({ value: null })
    expect(await programs()).toHaveLength(2)
  })
})

describe('the editors', () => {
  it.each(['Source/Race/Race.cpp', 'Plugins/Tool/Source/Tool/Tool.cpp'])('start again when %s changed while it compiled or while a call ran', async (path) => {
    const change = async (folder: string): Promise<void> => {
      await moment()
      await writeFiles(folder, { [path]: '' })
    }
    const { editors, project, prepared } = await studio({}, {
      meanwhile: async ({ dir }) => { if (prepared.length === 1) await change(dir) },
    })
    const file = await project('Race')
    await editors.use(file, going, keep)
    await editors.use(file, going, () => change(dirname(file)))
    expect(prepared).toHaveLength(2)
    await editors.use(file, going, keep)
    expect(prepared).toHaveLength(3)
    await editors.use(file, going, keep)
    expect(prepared).toHaveLength(3)
  })

  it('start again for a change before a call that was cancelled while it waited', async () => {
    const { editors, project, prepared } = await studio({})
    const file = await project('Race')
    await editors.use(file, going, keep)
    await moment()
    await writeFiles(dirname(file), { 'Config/DefaultGame.ini': '' })
    await moment()
    await expect(editors.use(file, AbortSignal.abort(new Error('cancelled')), keep)).rejects.toThrow('cancelled')
    await editors.use(file, going, keep)
    expect(prepared).toHaveLength(2)
  })

  it('let a call act on the project at its turn, before its editor starts or answers it', async () => {
    const { editors, project, prepared } = await studio({})
    const file = await project('Race')
    const refuse = (): Promise<void> => Promise.reject(new Error('not this project'))
    await expect(editors.use(file, going, keep, refuse)).rejects.toThrow('not this project')
    expect(prepared).toEqual([])
    const release = Promise.withResolvers<undefined>()
    const order: string[] = []
    const first = editors.use(file, going, async (editor) => {
      await release.promise
      order.push('first call')
      return editor
    })
    const refused = expect(editors.use(file, going, keep, refuse)).rejects.toThrow('not this project')
    const second = editors.use(file, going, keep, async () => {
      order.push('before the third')
      expect((await first).over).toBe(false)
      await writeFiles(dirname(file), { 'Race.uproject': '{ "changed": true }' })
    })
    release.resolve(undefined)
    await refused
    expect([(await second).over, (await first).over]).toEqual([false, true])
    expect(order).toEqual(['first call', 'before the third'])
    expect(prepared).toHaveLength(2)
  })

  const LEVEL = 'Content/Maps/Level.umap'

  it.each([
    LEVEL, 'Config/DefaultGame.ini', 'Source/Race/Door.cpp', 'Plugins/Tool/Tool.uplugin', 'Plugins/Tool/Content/Tool.uasset', 'Plugins/Tool/Source/Tool.cpp',
  ])('start again when %s came, changed, or went on disk, as a turn and its undo do it', async (path) => {
    const { editors, project, prepared } = await studio({})
    const file = await project('Race')
    const calls = async (): Promise<number> => {
      for (const _call of [1, 2]) await editors.use(file, going, keep)
      return prepared.length
    }
    expect(await calls()).toBe(1)
    await writeFiles(dirname(file), { [path]: 'new' })
    expect(await calls()).toBe(2)
    await writeFiles(dirname(file), { [path]: 'another version' })
    expect(await calls()).toBe(3)
    await rm(join(dirname(file), path))
    expect(await calls()).toBe(4)
  })

  it.each<[string, number, (folder: string, caller: AbortController) => Promise<void>]>([
    ['start again when an asset changed before they could look at how a cancelled call left it', 2, async (folder, caller) => {
      caller.abort(new Error('never mind'))
      await writeFiles(folder, { [LEVEL]: 'level' })
    }],
    ['start again when an asset could not be looked at after a call', 2, () => Promise.reject(new Error('no permission'))],
    // As where the clock of a network drive is ahead by less than the look takes.
    ['go on when an asset that a call saved is dated after it', 1, folder => writeFiles(folder, { [LEVEL]: 'level' })],
  ])('%s', async (_what, starts, meanwhile) => {
    const { editors, project, prepared } = await studio({})
    const file = await project('Race')
    await writeFiles(dirname(file), { [LEVEL]: 'level' })
    const actual = await vi.importActual<typeof import('../src/project.ts')>('../src/project.ts')
    const caller = new AbortController()
    const call = editors.use(file, caller.signal, () => {
      vi.mocked(editorFiles).mockImplementationOnce(async (...args) => {
        await moment()
        await meanwhile(dirname(file), caller)
        return await actual.editorFiles(...args)
      })
      return Promise.resolve('done')
    })
    expect(await soon(call, 5000)).toBe(caller.signal.aborted ? 'never mind' : 'done')
    await editors.use(file, going, keep)
    expect(prepared).toHaveLength(starts)
  })

  it('go on after a call that wrote settings and assets itself, and with files that are dated ahead of the clock', async () => {
    const { editors, project, prepared } = await studio({})
    const file = await project('Race')
    const ahead = new Date(Date.now() + 3_600_000)
    await writeFiles(dirname(file), { [LEVEL]: 'level' })
    for (const path of ['Config/DefaultEngine.ini', 'Content/Ahead.uasset', 'Source/Race/Ahead.cpp']) {
      await writeFiles(dirname(file), { [path]: '' })
      await utimes(join(dirname(file), path), ahead, ahead)
    }
    for (const text of ['one', 'another', 'a third']) {
      await editors.use(file, going, () => writeFiles(dirname(file), { [LEVEL]: text, 'Config/DefaultGame.ini': text, 'Plugins/Tool/Content/Tool.uasset': text }))
    }
    expect(prepared).toHaveLength(1)
  })

  it('start again with the engine that takes the place of theirs, once their changes are saved', async () => {
    let plugin: string | undefined = '/epic/WasdEngine.uplugin'
    const { editors, project, prepared, records } = await studio({}, { plugin: () => plugin })
    const file = await project('Race')
    const first = await editors.use(file, going, keep)
    const unsaved = vi.spyOn(first, 'unsaved').mockResolvedValue(true)
    // While no engine is ready, such as after a look that failed, nothing takes the place of the editor's own.
    plugin = undefined
    expect(await editors.use(file, going, keep)).toBe(first)
    expect(unsaved).not.toHaveBeenCalled()
    plugin = '/own/WasdEngine.uplugin'
    expect(await editors.use(file, going, keep)).toBe(first)
    unsaved.mockResolvedValue(false)
    const second = await editors.use(file, going, keep)
    expect([first.over, second.over]).toEqual([true, false])
    expect(await editors.use(file, going, keep)).toBe(second)
    expect(prepared).toEqual(['Race', 'Race'])
    const plugins = (await records()).flatMap(({ args = [] }) => args.filter(arg => arg.startsWith('-PLUGIN=')))
    expect(plugins).toEqual(['-PLUGIN=/epic/WasdEngine.uplugin', '-PLUGIN=/own/WasdEngine.uplugin'])
  })

  it('end one before a build only when its project changed, after the calls that wait for it', async () => {
    const { editors, project } = await studio({})
    const file = await project('Race')
    const race = await readProject(file)
    // No editor was ever asked for.
    await editors.endOutdated(race, going)
    const editor = await editors.use(file, going, editor => Promise.resolve(editor))
    await editors.endOutdated(race, going)
    expect(editor.over).toBe(false)
    const began = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const call = editors.use(file, going, () => {
      began.resolve(undefined)
      return release.promise
    })
    await began.promise
    const given = new AbortController()
    const abandoned = editors.endOutdated(race, given.signal)
    const waiting = editors.endOutdated(race, going)
    expect(await soon(abandoned, 50)).toBe('waits')
    given.abort(new Error('enough'))
    await expect(abandoned).rejects.toThrow('enough')
    // No call of the editor changes its own code.
    await writeFiles(dirname(file), { 'Source/Race/Race.cpp': '' })
    expect(editor.over).toBe(false)
    release.resolve(undefined)
    await call
    await waiting
    expect(editor.over).toBe(true)
    // An ended editor has nothing to end.
    await editors.endOutdated(race, going)
    expect(await editors.use(file, going, run('1'))).toMatchObject({ value: null })
  })

  it('end an unused one after a while', async () => {
    const { editors, project } = await studio({}, { idleMs: 100 })
    const file = await project('Race')
    const editor = await editors.use(file, going, editor => Promise.resolve(editor))
    await until(() => editor.over)
  })

  it('let a cancelled call go at once, keep the order of the others, and still end an unused one', async () => {
    const { editors, project } = await studio({}, { idleMs: 100 })
    const file = await project('Race')
    const release = Promise.withResolvers<undefined>()
    const order: string[] = []
    const first = editors.use(file, going, async (editor) => {
      await release.promise
      order.push('first')
      return editor
    })
    const caller = new AbortController()
    const [second, fourth] = ['second', 'fourth'].map(name => editors.use(file, caller.signal, () => Promise.resolve(order.push(name))))
    const third = editors.use(file, going, () => Promise.resolve(order.push('third')))
    expect(await soon(second!, 50)).toBe('waits')
    caller.abort(new Error('never mind'))
    expect(await soon(second!)).toBe('never mind')
    expect(await soon(fourth!)).toBe('never mind')
    release.resolve(undefined)
    await third
    expect(order).toEqual(['first', 'third'])
    const editor = await first
    await until(() => editor.over)
  })

  it('stay at work until they finished what a cancelled call began', async () => {
    const { editors, project, records } = await studio({ editor: { tools: { slow: { delayMs: 500 } } } }, { maxEditors: 1 })
    const [file, other] = await Promise.all([project('Race'), project('Other')])
    const caller = new AbortController()
    const call = editors.use(file, caller.signal, editor => editor.callTool('slow', {}, caller.signal))
    await until(async () => (await records()).some(({ request }) => request?.type === 'tool'))
    caller.abort(new Error('never mind'))
    expect(await soon(call)).toBe('never mind')
    expect(await soon(editors.use(other, going, keep))).toContain('at work for other projects')
    const next = editors.use(file, going, keep)
    expect(await soon(next, 100)).toBe('waits')
    const editor = await next
    expect(editor.over).toBe(false)
    await editors.use(other, going, keep)
    expect(editor.over).toBe(true)
  })

  it.each([
    ['go on with the changes of other calls once work that a stopped call left is done', 1, {}],
    ['start again after such work when something else changed meanwhile', 2, { 'Content/Maps/Level.umap': 'undone' }],
  ])('%s, and make no call wait for it without a word', async (_what, starts, meanwhile) => {
    const { editors, project, records, prepared, finishCode } = await studio({ editor: { code: { import: { goesOn: true } } } })
    const file = await project('Race')
    await writeFiles(dirname(file), { [LEVEL]: 'level' })
    await editors.use(file, going, keep)
    const caller = new AbortController()
    const call = editors.use(file, caller.signal, async (editor, leave) => {
      try {
        return await editor.python('import', caller.signal)
      } catch (error) {
        leave({ work: 'importing Ari', folder: 'Content/People/Ari' })
        throw error
      }
    })
    await until(async () => (await records()).some(({ request }) => request?.type === 'eval'))
    const operation = vi.fn(keep)
    const race = await readProject(file)
    const told = {
      code: 'UNREAL_EDITOR',
      message: 'The Unreal editor of Race is still importing Ari for a call that was stopped, and holds changes of other calls that are not saved. '
        + 'Try again once it is done. An agent can end it with unreal_stop and editor: true, which loses them.',
    }
    const refused = (): Promise<void>[] => [editors.use(file, going, operation), editors.endOutdated(race, going)]
      .map(wait => expect(wait).rejects.toMatchObject(told))
    const waited = refused()
    expect(await soon(Promise.race(waited), 50)).toBe('waits')
    // The editor saves a file of the work just as the editors look at what the call leaves. The disk may have another
    // letter case for a folder on the way.
    const { editorFiles: look } = await vi.importActual<typeof import('../src/project.ts')>('../src/project.ts')
    vi.mocked(editorFiles).mockImplementationOnce(async (...args) => {
      await delay(5)
      await writeFiles(dirname(file), { 'Content/people/Ari/Skin.uasset': 'skin' })
      return await look(...args)
    })
    const { mock } = vi.mocked(editorFiles)
    const earlier = mock.calls.length
    caller.abort(new Error('never mind'))
    await expect(call).rejects.toThrow('never mind')
    await Promise.all([...waited, ...refused()])
    // The editors have seen what the call left, so what changes from now on is another program's or the work's.
    await until(() => mock.settledResults.slice(earlier).every(({ type }) => type === 'fulfilled'))
    await writeFiles(dirname(file), { 'Content/people/Ari/Ari.uasset': 'mesh', ...meanwhile })
    await finishCode()
    await vi.waitFor(async () => { await editors.use(file, going, keep) }, { timeout: 5000 })
    expect(prepared).toHaveLength(starts)
    expect(operation).not.toHaveBeenCalled()
  })

  it('start again when an asset went while they still finished what a cancelled call began', async () => {
    const { editors, project, records, prepared } = await studio({ editor: { tools: { slow: { delayMs: 500 } } } })
    const file = await project('Race')
    await writeFiles(dirname(file), { [LEVEL]: 'level' })
    const caller = new AbortController()
    const used = Promise.withResolvers<UnrealEditor>()
    const call = editors.use(file, caller.signal, (editor) => {
      used.resolve(editor)
      return editor.callTool('slow', {}, caller.signal)
    })
    await until(async () => (await records()).some(({ request }) => request?.type === 'tool'))
    caller.abort(new Error('never mind'))
    await expect(call).rejects.toThrow('never mind')
    // The editors look at how the call left the project's files while the editor goes on.
    await until(() => vi.mocked(editorFiles).mock.settledResults.at(-1)?.type === 'fulfilled')
    expect(await soon((await used.promise).finished(), 50)).toBe('waits')
    await rm(join(dirname(file), LEVEL))
    await editors.use(file, going, keep)
    expect(prepared).toHaveLength(2)
  })

  it('start a project\'s next one only once the last one ended', async () => {
    const { commands, others } = await countingCommands()
    const { editors, project } = await studio({ editor: { ignoresQuit: true, silentOn: 'eval' } }, { commands, callTimeoutMs: 200 })
    const file = await project('Race')
    await expect(editors.use(file, going, run('1'))).rejects.toThrow('did not answer')
    await editors.use(file, going, keep)
    expect(others).toEqual([0, 0])
  })

  it.each<[string, FakeUnrealConfig['editor'], Partial<EditorsOptions>, (editors: UnrealEditors, file: string) => unknown]>([
    ['nobody used for a while', {}, { idleMs: 50 }, () => {}],
    ['the user stopped', {}, {}, (editors, file) => { void editors.stop(file) }],
    ['did not answer', { silentOn: 'eval' }, { callTimeoutMs: 200 }, (editors, file) => editors.use(file, going, run('1')).catch(() => {})],
  ])('count one that %s until its process is gone', async (_why, config, options, leave) => {
    const { commands, others } = await countingCommands()
    // Its process outlives the request to quit, the signal, and the grace, until the test ends it.
    const { editors, project, configure, endEditors } = await studio(
      { editor: { ignoresQuit: true, ignoresTerm: true, ...config } },
      { commands: { ...commands, graceMs: 10_000 }, maxEditors: 1, ...options },
    )
    onTestFinished(endEditors)
    const [file, other] = await Promise.all([project('Race'), project('Other')])
    const editor = await editors.use(file, going, keep)
    await leave(editors, file)
    await until(() => editor.over)
    expect(editor.running).toBe(true)
    await configure({})
    const next = editors.use(other, going, keep)
    expect(await soon(next)).toBe('waits')
    await endEditors()
    await next
    expect(editor.running).toBe(false)
    expect(others).toEqual([0, 0])
  })

  it('start none for a call that was cancelled while it waited for a place', async () => {
    const { editors, project, prepared } = await studio({ editor: { ignoresQuit: true } }, { maxEditors: 1 })
    const [file, other] = await Promise.all([project('Race'), project('Other')])
    const editor = await editors.use(file, going, keep)
    const caller = new AbortController()
    const call = editors.use(other, caller.signal, keep)
    await until(() => editor.over)
    caller.abort(new Error('never mind'))
    await expect(call).rejects.toThrow('never mind')
    await editors.use(file, going, keep)
    expect(prepared).toEqual(['Race', 'Race'])
  })

  it('count those that start, so that calls for many projects at once run no more than fit', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { commands, others } = await countingCommands()
    const { editors, project, prepared, programs } = await studio({}, { commands, meanwhile: () => gate.promise })
    const files = await Promise.all(['A', 'B', 'C', 'D'].map(project))
    const refused: string[] = []
    const calls = files.map(async (file) => {
      try {
        return [await editors.use(file, going, keep)]
      } catch (error) {
        refused.push((error as Error).message)
        return []
      }
    })
    await until(() => prepared.length + refused.length === 4)
    gate.resolve(undefined)
    const unused = (await Promise.all(calls)).flat()
    expect(refused).toEqual(Array.from({ length: 2 }, () => expect.stringContaining('2 Unreal editors are at work for other projects') as string))
    expect(await programs()).toHaveLength(2)
    // Each of the others takes the place of one that is unused now.
    const rest = files.filter(file => !unused.some(editor => editor.project.file === file))
    const next = await Promise.all(rest.map(file => editors.use(file, going, keep)))
    expect([...unused, ...next].map(({ over }) => over)).toEqual([true, true, false, false])
    expect(Math.max(...others)).toBe(1)
  })

  it('make room by ending the one unused for longest, and refuse more than fit', async () => {
    const { editors, project, configure } = await studio({})
    const files = await Promise.all(['A', 'B', 'C'].map(project))
    const a = await editors.use(files[0] as string, going, keep)
    const b = await editors.use(files[1] as string, going, keep)
    const c = await editors.use(files[2] as string, going, keep)
    expect([a.over, b.over, c.over]).toEqual([true, false, false])
    await configure({})
    const release = Promise.withResolvers<undefined>()
    const busy = [files[1] as string, files[2] as string].map(file => editors.use(file, going, () => release.promise))
    await expect(editors.use(files[0] as string, going, keep)).rejects.toThrow('2 Unreal editors are at work for other projects')
    release.resolve(undefined)
    await Promise.all(busy)
  })

  it('end with the plugin, and start no other', async () => {
    const { editors, project, programs } = await studio({})
    const file = await project('Race')
    const editor = await editors.use(file, going, editor => Promise.resolve(editor))
    // A call that was cancelled while it waited started no editor.
    await expect(editors.use(await project('Other'), AbortSignal.abort(new Error('cancelled')), run('1'))).rejects.toThrow('cancelled')
    await editors.dispose()
    expect(editor.over).toBe(true)
    await expect(editors.use(file, going, run('1'))).rejects.toThrow('WASD Engine is closing')
    expect(await programs()).toHaveLength(1)
  })

  it('end the compilation of a project\'s code with the plugin', async () => {
    let compiles = true
    const { editors, project, prepared } = await studio({}, { meanwhile: async (_project, signal) => {
      await once(signal, 'abort')
      // The compiler takes a moment to end.
      await moment()
      compiles = false
    } })
    const call = expect(editors.use(await project('Race'), going, run('1'))).rejects.toThrow('WASD Engine is closing, so no Unreal editor starts.')
    await until(() => prepared.length === 1)
    await editors.dispose()
    expect(compiles).toBe(false)
    await call
  })

  it('never write compiled Python files into the engine', async () => {
    const { editors, project, folder } = await studio({}, {
      prepare: () => Promise.resolve({ ...READY, argv: () => ['/bin/sh', '-c', 'printf %s "$PYTHONDONTWRITEBYTECODE" > out.txt'], env: UNREAL_ENV }),
    })
    await expect(editors.use(await project('Race'), going, run('1'))).rejects.toThrow('ended with exit code 0')
    expect(await readFile(join(folder, 'Race', 'out.txt'), 'utf8')).toBe('1')
  })
})
