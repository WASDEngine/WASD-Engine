/**
 * Voice chat of the WASD Multiplayer add-on in real Godot sessions: a lobby host or a dedicated server and two or three
 * players run as LibGodot processes over the add-on's loopback test mode, and with WASD_TEST_VOICE each player talks
 * in turn with made-up packets. Peer 1 forwards each packet to the players allowed to hear it, so what each player
 * heard shows the voice modes at work: lobby (everyone), party (the same party only), proximity (within range), the
 * party radio of proximity mode, a player's mute, and a dedicated server, which forwards without being a player.
 *
 * Set WASD_LIBGODOT_DIR to a folder holding `godot_runner` and the LibGodot library under the name that
 * `wasdengine/libgodot/build.sh` installs: `libgodot.<macos|linuxbsd|windows>.editor.<arm64|x86_64>.<dylib|so|dll>`.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const GODOT_PLATFORMS: Partial<Record<NodeJS.Platform, { readonly name: string; readonly suffix: string }>> = {
  darwin: { name: 'macos', suffix: 'dylib' },
  linux: { name: 'linuxbsd', suffix: 'so' },
  win32: { name: 'windows', suffix: 'dll' },
}
const GODOT_ARCHES: Partial<Record<string, string>> = { arm64: 'arm64', x64: 'x86_64' }

const runtimeDir = process.env.WASD_LIBGODOT_DIR
const platform = GODOT_PLATFORMS[process.platform]
const arch = GODOT_ARCHES[process.arch]
const library = runtimeDir === undefined || platform === undefined || arch === undefined
  ? undefined
  : join(runtimeDir, `libgodot.${platform.name}.editor.${arch}.${platform.suffix}`)
const runner = runtimeDir === undefined ? undefined : join(runtimeDir, process.platform === 'win32' ? 'godot_runner.exe' : 'godot_runner')
const godot = runner !== undefined && library !== undefined && existsSync(runner) && existsSync(library) ? { runner, library } : undefined

const ADDON = fileURLToPath(new URL('../addon/wasd_multiplayer', import.meta.url))

// Each instance runs at 30 frames per second, so a scenario's four instances leave a runner's cores to the others.
const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="VoiceTest"\nrun/main_scene="res://main.tscn"\nrun/max_fps=30\nconfig/features=PackedStringArray("4.7")\n\n[autoload]\n\nWasdMultiplayer="*res://addons/wasd_multiplayer/wasd_multiplayer.gd"\n'
const SCENE = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node3D"]\nscript = ExtResource("1")\n'

// The game's side of each scenario (VOICE_SCENARIO): its voice mode, parties, and where each player stands, set on
// every game as players join, as a game sets them when it spawns players.
const MAIN_SCRIPT = [
  'extends Node3D',
  '',
  'const SPOTS := {"host": Vector3(0, 0, 0), "p2": Vector3(5, 0, 0), "p3": Vector3(100, 0, 0)}',
  'const PARTIES := {"party": {"host": "red", "p2": "red", "p3": "blue"}, "radio": {"host": "red", "p3": "red"}}',
  '',
  'var scenario := OS.get_environment("VOICE_SCENARIO")',
  '',
  '',
  'func _ready() -> void:',
  '\tif scenario == "party":',
  '\t\tWasdMultiplayer.set_voice_mode("party")',
  '\telif scenario == "proximity" or scenario == "radio":',
  '\t\tWasdMultiplayer.set_voice_mode("proximity")',
  '\t\tWasdMultiplayer.set_voice_party_radio(scenario == "radio")',
  '\tWasdMultiplayer.player_joined.connect(_on_player_joined)',
  '',
  '',
  'func _on_player_joined(peer_id: int, player: Dictionary) -> void:',
  '\tvar player_name := str(player.get("name", ""))',
  '\tvar parties: Dictionary = PARTIES.get(scenario, {})',
  '\tif parties.has(player_name):',
  '\t\tWasdMultiplayer.set_voice_party(peer_id, parties[player_name])',
  '\tif scenario == "proximity" or scenario == "radio":',
  '\t\tvar body := Node3D.new()',
  '\t\tadd_child(body)',
  '\t\tbody.position = SPOTS.get(player_name, Vector3.ZERO)',
  '\t\tWasdMultiplayer.set_voice_emitter(peer_id, body)',
  '\tif scenario == "mute" and OS.get_environment("WASD_TEST_NAME") == "p2" and player_name == "host":',
  '\t\tWasdMultiplayer.mute_player(peer_id)',
  '',
].join('\n')

interface Instance {
  readonly name: string
  readonly env: Readonly<Record<string, string>>
  readonly delayMs: number
}

interface Heard {
  readonly role: string
  readonly heard: Readonly<Record<string, number>>
}

/** A free loopback TCP port. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}

/** Run one Godot instance of the project with `env` added; resolves with its output once it quits or is killed. */
function runInstance(
  tools: { readonly runner: string; readonly library: string }, dir: string, instance: Instance, timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('WASD_')))
    const start = (): void => {
      const child = spawn(tools.runner, ['--libgodot', tools.library, '--', '--headless', '--path', dir], {
        env: { ...inherited, ...instance.env }, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = ''
      child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', () => {
        clearTimeout(timer)
        resolve(output)
      })
    }
    setTimeout(start, instance.delayMs)
  })
}

/**
 * Run one scenario: a project of the add-on with `cfg`, peer 1 and the players, each talking in turn.
 * @returns what each instance heard, by its name.
 */
async function scenario(
  tools: { readonly runner: string; readonly library: string }, folders: string[], name: string, cfg: string, dedicated: boolean,
): Promise<Record<string, Heard>> {
  const dir = await mkdtemp(join(tmpdir(), `dsh-wasd-voice-${name}-`))
  folders.push(dir)
  await cp(ADDON, join(dir, 'addons', 'wasd_multiplayer'), { recursive: true })
  await writeFile(join(dir, 'project.godot'), PROJECT)
  await writeFile(join(dir, 'main.tscn'), SCENE)
  await writeFile(join(dir, 'main.gd'), MAIN_SCRIPT)
  await writeFile(join(dir, 'wasd_multiplayer.cfg'), cfg)
  const port = String(await freePort())
  const shared = { WASD_TEST_PORT: port, WASD_TEST_VOICE: '1', VOICE_SCENARIO: name }
  // Every player gets at least one four-second turn while all are connected: turns rotate by the wall clock.
  const instances: Instance[] = dedicated
    ? [
      { name: 'server', delayMs: 0, env: { ...shared, WASD_MULTIPLAYER_TEST: 'server', WASD_SERVER: '1', WASD_TEST_NAME: 'server', WASD_TEST_SECONDS: '24' } },
      ...['host', 'p2', 'p3'].map((player, index) => ({
        name: player, delayMs: 4000 + index * 250, env: { ...shared, WASD_MULTIPLAYER_TEST: 'client', WASD_TEST_NAME: player, WASD_TEST_SECONDS: '18' },
      })),
    ]
    : [
      { name: 'host', delayMs: 0, env: { ...shared, WASD_MULTIPLAYER_TEST: 'host', WASD_TEST_NAME: 'host', WASD_TEST_SECONDS: '22' } },
      ...['p2', 'p3'].map((player, index) => ({
        name: player, delayMs: 3000 + index * 250, env: { ...shared, WASD_MULTIPLAYER_TEST: 'client', WASD_TEST_NAME: player, WASD_TEST_SECONDS: '18' },
      })),
    ]
  const outputs = await Promise.all(instances.map(instance => runInstance(tools, dir, instance, 60_000)))
  const result: Record<string, Heard> = {}
  instances.forEach((instance, index) => {
    const output = outputs[index] ?? ''
    const line = output.split('\n').find(entry => entry.startsWith('WASD_TEST_STATS '))
    if (line === undefined) throw new Error(`${name}/${instance.name} printed no stats:\n${output.slice(-2000)}`)
    const stats = JSON.parse(line.slice('WASD_TEST_STATS '.length)) as { role: string; voice_heard?: Record<string, number> }
    result[instance.name] = { role: stats.role, heard: stats.voice_heard ?? {} }
  })
  return result
}

/** The speakers an instance heard, sorted. */
function speakers(heard: Heard | undefined): string[] {
  return Object.entries(heard?.heard ?? {}).filter(([, packets]) => packets > 0).map(([speaker]) => speaker).sort()
}

describe.skipIf(godot === undefined)('voice chat of the WASD Multiplayer add-on on the real LibGodot runner', () => {
  const folders: string[] = []
  afterAll(async () => { await Promise.all(folders.map(folder => rm(folder, { recursive: true, force: true }))) })

  it('forwards each voice to the players its mode lets hear it, and to nobody who muted the speaker', async () => {
    if (godot === undefined) return
    const hosted = '[wasd]\n\nmode="player_hosted"\nvoice="lobby"\n'
    // Three scenarios at a time; the game's script sets each one's mode.
    const [lobby, party, proximity] = await Promise.all([
      scenario(godot, folders, 'lobby', hosted, false),
      scenario(godot, folders, 'party', hosted, false),
      scenario(godot, folders, 'proximity', hosted, false),
    ])
    const [radio, mute, server] = await Promise.all([
      scenario(godot, folders, 'radio', hosted, false),
      scenario(godot, folders, 'mute', hosted, false),
      scenario(godot, folders, 'server', '[wasd]\n\nmode="dedicated"\nvoice="lobby"\n', true),
    ])
    const heard = (result: Record<string, Heard>): Record<string, string[]> =>
      Object.fromEntries(Object.entries(result).map(([name, entry]) => [name, speakers(entry)]))
    // Everyone hears everyone else in a lobby.
    expect(heard(lobby)).toEqual({ host: ['p2', 'p3'], p2: ['host', 'p3'], p3: ['host', 'p2'] })
    // The host and p2 share the red party; p3 is alone in blue.
    expect(heard(party)).toEqual({ host: ['p2'], p2: ['host'], p3: [] })
    // p2 stands 5 units from the host, within the default 20; p3 stands 100 away.
    expect(heard(proximity)).toEqual({ host: ['p2'], p2: ['host'], p3: [] })
    // The party radio carries the red party's voices, the host's and p3's, at any distance.
    expect(heard(radio)).toEqual({ host: ['p2', 'p3'], p2: ['host'], p3: ['host'] })
    // p2 muted the host; the host's voice still reaches p3.
    expect(heard(mute)).toEqual({ host: ['p2', 'p3'], p2: ['p3'], p3: ['host', 'p2'] })
    // A dedicated server forwards between its players and hears nothing itself.
    expect(heard(server)).toEqual({ server: [], host: ['p2', 'p3'], p2: ['host', 'p3'], p3: ['host', 'p2'] })
  }, 180_000)
})
