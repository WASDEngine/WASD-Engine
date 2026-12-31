// Stand-in for the programs that the Unreal plugin runs; tests/fake-unreal.ts puts a shell script with this Node in the
// place of each. The command line is `<program> <folder> <the program's own arguments>`, where the folder holds
// `fake.json`, how the programs behave, and `fake.log`, what they were asked: one JSON line for each start and request.
// - `dotnet` runs Unreal's packaging tool, which goes by the name of its library, `AutomationTool.dll`, as the `package`
//   section says, and `codesign` signs a game's app as the `codesign` section says: each prints its `stdout`, waits
//   `delayMs`, writes what the real one would unless `makes` is false, and exits with `exitCode`. The packaging tool first
//   writes its `logs`, texts by their files' names, into the folder that it logs to, which `<logs>` in them and in its
//   `stdout` stands for.
// - `UnrealEditor-Cmd` is a game with `-game` and the editor without: each prints its `stdout`, with `-stdout` as Unreal
//   prints its log, then either exits with `exitBeforeHello` or connects, says hello, and answers requests as its section
//   says. An editor opens the project file `opens` ("" for none) in place of the one that it was given, and its hello names
//   that file unless it `namesOnly` the project. A game or an editor whose `helloWaits` says hello once the folder holds
//   `fake.hello`, and `fake.log` tells that it connected. An editor that `ignoresTerm` goes on after SIGTERM until the
//   folder holds `fake.end`. The `code` that says so `writes` files into its project and `logs` first, and goes on
//   (`goesOn`) until the folder holds `fake.finished`.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { basename, join } from 'node:path'

const [started, folder, ...given] = process.argv.slice(2)
const dotnet = started === 'dotnet' || started === 'dotnet.exe'
const [program, ...args] = dotnet ? [basename(given[0]), ...given.slice(1)] : [started, ...given]
const config = JSON.parse(readFileSync(join(folder, 'fake.json'), 'utf8'))
const record = entry => appendFileSync(join(folder, 'fake.log'), `${JSON.stringify(entry)}\n`)
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const print = text => new Promise(resolve => process.stdout.write(text, resolve))
const option = name => args.find(arg => arg.startsWith(`-${name}=`))?.slice(name.length + 2)
const log = async (text) => { if (text !== undefined && args.includes('-stdout')) await print(text) }

const ENV = /^(?:DOTNET_(?:ROOT|ROLL_FORWARD|gcServer)|UBT_EXTRA_ARGS|UE_AGENT_MODE(?:_PARENT)?|WASM_EMSDK_ROOT|DEVELOPER_DIR|uebp_\w+)$/u
record({ program, args, ...dotnet ? { env: Object.fromEntries(Object.entries(process.env).filter(([name]) => ENV.test(name))) } : {} })

/** Print, wait, and end as a section of the config says; `make` writes the files of a program that succeeded. */
async function work(section = {}, make) {
  const named = text => text.replaceAll('<logs>', process.env.uebp_LogFolder)
  for (const [name, text] of Object.entries(section.logs ?? {})) write(join(process.env.uebp_LogFolder, name), named(text))
  if (section.stdout !== undefined) await print(named(section.stdout))
  if (section.delayMs !== undefined) await sleep(section.delayMs)
  if (section.makes !== false && (section.exitCode ?? 0) === 0) make()
  process.exit(section.exitCode ?? 0)
}

function write(path, text) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/** A connection to the Host that sends and receives frames of one JSON message each, and frames of bytes. */
async function connect() {
  const socket = net.connect(Number(option('WasdPort')), '127.0.0.1')
  socket.on('error', () => {})
  await once(socket, 'connect')
  const send = (kind, payload) => {
    const header = Buffer.alloc(5)
    header.writeUInt32LE(payload.length + 1, 0)
    header[4] = kind
    socket.write(Buffer.concat([header, payload]))
  }
  const listen = (handle) => {
    let waiting = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      waiting = Buffer.concat([waiting, chunk])
      while (waiting.length >= 5 && waiting.length >= waiting.readUInt32LE(0) + 4) {
        const length = waiting.readUInt32LE(0)
        void handle(JSON.parse(waiting.subarray(5, length + 4).toString('utf8')))
        waiting = waiting.subarray(length + 4)
      }
    })
  }
  return { socket, send, listen, json: message => send(1, Buffer.from(JSON.stringify(message), 'utf8')) }
}

/** Wait to say hello, for a section whose `helloWaits`; `what` is a game or an editor, by its port. */
async function waitForHello(section, what) {
  if (section.helloWaits !== true) return
  record({ ...what, connected: true })
  while (!existsSync(join(folder, 'fake.hello'))) await sleep(10)
}

/** The log categories of the game's own, as the plugin knows them: Print String's and LogTemp. */
const OWN = ['LogBlueprintUserMessages', 'LogTemp']

/** What the section's `code` says of Python code or a console command, which it names by a part of its text. */
function knownCode(section, message) {
  const text = message.code ?? message.expression
  return Object.entries(section.code ?? {}).find(([name]) => text.includes(name))?.[1] ?? {}
}

/**
 * The reply to Python code or a console command, which the section's `code` names by its text, with what it printed
 * (`output`) and logged (`logged`, pairs of a category and a line) as the plugin answers: the lines of the game's own
 * categories go out first as entries of the log, and the others after the output, of which the answer holds the first
 * 400 lines.
 */
function codeReply(section, message, json) {
  const { output = [], logged = [], goesOn: _goesOn, writes: _writes, logs: _logs, ...known } = knownCode(section, message)
  const own = logged.filter(([category]) => OWN.includes(category))
  if (own.length > 0) json({ type: 'logs', entries: own.map(([category, line]) => ({ level: 'stdout', message: `${category}: ${line}` })) })
  const lines = [...output, ...logged.filter(([category]) => !OWN.includes(category)).map(([, line]) => line)]
  const dropped = lines.length > 400 ? { droppedOutput: lines.length - 400 } : {}
  return { value: { value: null, ...known, output: lines.slice(0, 400), ...dropped }, valueType: 'result' }
}

async function runEditor(section = {}) {
  if (section.ignoresTerm === true) {
    process.on('SIGTERM', () => {})
    setInterval(() => { if (existsSync(join(folder, 'fake.end'))) process.exit(0) }, 10)
  }
  await log(section.stdout)
  if (section.exitBeforeHello !== undefined) process.exit(section.exitBeforeHello)
  const { socket, json, listen } = await connect()
  if (section.ignoresQuit !== true) socket.on('close', () => process.exit(0))
  else setInterval(() => {}, 1000)
  await waitForHello(section, { editor: option('WasdPort') })
  const file = section.opens ?? args[0]
  const named = section.namesOnly === true || file === '' ? {} : { projectFile: file }
  json({ type: 'hello', protocol: 3, token: option('WasdToken'), role: 'editor', project: basename(file, '.uproject'), ...named })
  json({ type: 'status', ready: false, level: '' })
  if (section.neverReady === true) return
  json({ type: 'busy', frame: 1, ms: 1200 })
  json({ type: 'status', ready: true, level: '/Game/Map' })
  if (section.logs !== undefined) json({ type: 'logs', entries: section.logs })
  listen(async (message) => {
    record({ editor: option('WasdPort'), request: message })
    const answer = fields => json({ type: 'result', id: message.id, ok: true, ...fields })
    if (section.closeOn === message.type) return socket.end()
    if (section.silentOn === message.type) return
    switch (message.type) {
      case 'quit':
        json({ type: 'exit', cause: 'host' })
        if (section.ignoresQuit !== true) process.exit(0)
        return
      case 'tools': return answer({ toolsets: section.toolsets ?? [] })
      case 'tool': {
        const reply = section.tools?.[message.tool]
        if (reply?.delayMs !== undefined) await sleep(reply.delayMs)
        if (reply === undefined) return json({ type: 'result', id: message.id, ok: false })
        if (reply.error !== undefined) return json({ type: 'result', id: message.id, ok: false, error: reply.error })
        return answer({ value: typeof reply.value === 'string' ? reply.value : JSON.stringify({ returnValue: reply.value ?? null }) })
      }
      case 'eval': {
        // A spec can change how the running editor answers.
        const { code } = JSON.parse(readFileSync(join(folder, 'fake.json'), 'utf8')).editor ?? {}
        const { goesOn, writes = {}, logs = [] } = knownCode({ code }, message)
        for (const [path, text] of Object.entries(writes)) write(join(args[0], '..', path), text)
        if (logs.length > 0) json({ type: 'logs', entries: logs })
        while (goesOn === true && !existsSync(join(folder, 'fake.finished'))) await sleep(10)
        return answer(codeReply({ code }, message, json))
      }
    }
  })
}

async function runGame(section = {}) {
  await log(section.stdout)
  if (section.exitBeforeHello !== undefined) process.exit(section.exitBeforeHello)
  const { socket, send, json, listen } = await connect()
  await waitForHello(section, { game: option('WasdPort') })
  const size = { width: Number(option('ResX')), height: Number(option('ResY')) }
  const { paused = false, late = false } = section
  const status = () => json({ type: 'status', frame: 1, fps: 60, paused, scene: section.scene ?? '/Game/Map', mouseMode: 2, ...size, droppedLogs: 0 })
  json({
    type: 'hello', protocol: 3, token: option('WasdToken'), pid: process.pid, godot: 'Unreal Engine 5.9.0', project: 'Fake', mainScene: '',
    displayServer: 'embedded', renderingDriver: 'Metal', renderingMethod: 'SM6', ...size, layer: { context: 7, scale: 1 },
  })
  status()
  if (section.logs !== undefined) json({ type: 'logs', entries: section.logs })
  listen(async (message) => {
    record({ game: option('WasdPort'), request: message })
    const answer = fields => json({ type: 'result', id: message.id, ok: true, ...fields })
    if (section.exitOn === message.type || message[section.exitOn] !== undefined) {
      await log('LogGame: Error: the game fell over\n')
      process.exit(3)
    }
    if (section.hangOn === message.type) {
      process.on('SIGTERM', () => {})
      return await log('LogMac: Error: appError called: Fatal error: the bridge fell\nLogMac: === Critical error: ===\nSIGSEGV\nLogMac: 0x1 Race.dylib!ARacer::Drive()\n')
    }
    if (section.silentOn === message.type) return
    if (section.refuses?.[message.type] !== undefined) return json({ type: 'result', id: message.id, ok: false, error: section.refuses[message.type] })
    if (section.logsOn?.[message.type] !== undefined) json({ type: 'logs', entries: section.logsOn[message.type] })
    switch (message.type) {
      case 'quit':
        json({ type: 'exit', cause: 'host' })
        socket.end()
        return process.exit(0)
      case 'input': return answer({ events: message.events.length - (late ? 1 : 0), frames: 6, seconds: message.events[0].wait ?? 0.1, frame: 7, timedOut: late, cancelled: false })
      case 'wait': return answer({ frames: message.frames ?? 6, seconds: message.seconds ?? 0.1, frame: 13, paused, timedOut: late, cancelled: false })
      case 'eval': return answer(codeReply(section, message, json))
      case 'screenshot': {
        const picture = readFileSync(join(folder, 'picture.jpg'))
        const id = Buffer.alloc(4)
        id.writeUInt32LE(message.id, 0)
        answer({ format: message.format, width: 64, height: 36, windowWidth: size.width, windowHeight: size.height, frame: 14, paused: false })
        return send(3, Buffer.concat([id, picture]))
      }
      default: return answer({})
    }
  })
}

/** Write what Unreal's packaging leaves of a game in the staging folder. */
function writeGame() {
  const staged = option('stagingdirectory')
  const name = basename(option('project'), '.uproject')
  const configuration = option('clientconfig')
  write(join(staged, 'notes.txt'), '')
  write(join(staged, 'Empty', 'notes.txt'), '')
  if (option('platform') === 'Wasm') {
    const url = `${name}/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm`
    write(join(staged, 'Wasm', url), configuration)
    write(join(staged, 'Wasm', `${url}.br`), 'quickly packed')
    write(join(staged, 'Wasm', 'NOTICES.txt'), 'notice')
    write(join(staged, 'Wasm', 'sw.js'), 'worker')
    write(join(staged, 'Wasm', 'wasm-cache.json'), JSON.stringify([
      { url, size: configuration.length, sha1: createHash('sha1').update(configuration).digest('hex'), br: 14 },
    ]))
    return write(join(staged, 'Wasm', 'index.html'), `<title>${name}</title>`)
  }
  if (option('platform') === 'Mac') {
    write(join(staged, 'Mac', name, 'Content', 'Paks', 'game.pak'), configuration)
    write(join(staged, 'Mac', 'Manifest_UFSFiles_Mac.txt'), '')
    return write(join(staged, 'Mac', `${name}-Mac-${configuration}.app`, 'Contents', 'game'), configuration)
  }
  // On Windows and on a Mac, a Windows game takes the program that its receipt names, a launcher, and two installers.
  const root = process.env.uebp_LOCAL_ROOT
  readFileSync(option('project'))
  const executable = configuration === 'Shipping' ? 'UnrealGame-Win64-Shipping' : 'UnrealGame'
  const binaries = 'Engine/Binaries/Win64'
  const redist = 'Engine/Extras/Redist/en-us'
  const stage = (source, destination = source) => {
    const path = join(root, source)
    if (existsSync(path)) write(join(staged, 'Windows', destination), readFileSync(path))
  }
  readFileSync(join(root, binaries, `${executable}.target`))
  stage(`${binaries}/${executable}.exe`)
  stage(`${binaries}/BootstrapPackagedGame-Win64-Shipping.exe`, `${name}.exe`)
  stage(`${redist}/vc_redist.x64.exe`)
  stage(`${redist}/vc_redist.arm64.exe`)
  write(join(staged, 'Windows', 'Manifest_UFSFiles_Win64.txt'), '')
  write(join(staged, 'Windows', name, 'Content', 'Paks', 'game.pak'), configuration)
}

switch (program) {
  case 'AutomationTool.dll': await work(config.package, writeGame); break
  case 'codesign': await work(config.codesign, () => {}); break
  case 'UnrealEditor-Cmd':
  case 'UnrealEditor-Cmd.exe':
    if (args.includes('-WasdMetaHumanSignIn')) await work(config.signIn, () => write('Saved/WasdMetaHuman.result', 'connected'))
    else await (args.includes('-game') ? runGame(config.game) : runEditor(config.editor))
    break
}
