/**
 * The Unreal tools against a real Unreal Engine, as the agent calls them, on a Mac or a Windows PC: the plugin compiled
 * for that engine, a project from a template, its level changed in the windowless editor, its game played with keys and
 * code, a level that scripts change in every way that Unreal does not notice by itself, a game that no one looks at and
 * that changes its level, a C++ project compiled, streamed as to a window without the Mac's layer, crashed without a report
 * to Epic Games, and packaged, and on a Mac a game with Epic's CommonUI played with a gamepad, the mouse, and a click, which
 * leaves the computer's cursor where it is. That case moves the cursor 40 points and back, and fails when the mouse moves
 * meanwhile. No runner of CI has Unreal Engine, so the suite skips unless `WASD_UNREAL_DIR` names the folder that holds
 * `Engine`.
 * `WASD_UNREAL_CACHE_DIR` keeps the compiled plugin and Unreal's shaders for the next run, which without it go to a
 * temporary folder; the user's own shader cache stays as it is either way. To exercise the MakeHuman importer, set
 * `WASD_UNREAL_HUMAN_GLB` to a game or hero MakeHuman GLB exported for Unreal. No process opens a window.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { callTool, compose, text, type Composition } from './composition.ts'
import { until } from './scratch.ts'

const engineRoot = process.env.WASD_UNREAL_DIR ?? ''
const cacheRoot = process.env.WASD_UNREAL_CACHE_DIR ?? ''
const humanGlb = process.env.WASD_UNREAL_HUMAN_GLB ?? ''

/** A first start compiles the shaders of everything that the template draws. */
const START_MS = 20 * 60_000

const LEVEL = '/Game/ThirdPerson/Lvl_ThirdPerson'

/**
 * The folder of the cases that make people, below the working directory. Their projects lie a folder deeper than the others,
 * since a call that names no project takes the nearest one, which has to be the case's own.
 */
const PEOPLE = 'people'

/** The location of the player's pawn, in whole centimeters. */
const PLAYER = '[round(v) for v in unreal.GameplayStatics.get_player_pawn(world, 0).get_actor_location().to_tuple()]'

/** Where the player looks: roll, pitch, and yaw, in whole degrees. */
const VIEW = '[round(v) for v in unreal.GameplayStatics.get_player_controller(world, 0).get_control_rotation().to_tuple()]'

/** The process that runs the code. */
const PROCESS = 'import os\nos.getpid()'

/**
 * C++ code with a console variable that shows it to be compiled in, commands that fail a check, crash the process, log a
 * line, and tick Unreal's core ticker, as Unreal does while it waits for a texture that a bake of a material needs, and an
 * option with which the game crashes before it connects.
 */
const COMMANDS = `
#include "Containers/Ticker.h"
#include "HAL/IConsoleManager.h"
#include "Misc/CommandLine.h"
#include "Misc/CoreDelegates.h"
#include "Misc/Parse.h"
static TAutoConsoleVariable<int32> CVarCodedAnswer(TEXT("coded.Answer"), 42, TEXT("An answer."));
static FAutoConsoleCommand CodedCheck(TEXT("coded.Check"), TEXT("Fail a check."), FConsoleCommandDelegate::CreateLambda([] { ensureMsgf(false, TEXT("The door has no key")); }));
static FAutoConsoleCommand CodedFall(TEXT("coded.Fall"), TEXT("Crash the game."), FConsoleCommandDelegate::CreateLambda([] { UE_LOG(LogTemp, Fatal, TEXT("The bridge fell")); }));
static FAutoConsoleCommand CodedRing(TEXT("coded.Ring"), TEXT("Log a line."), FConsoleCommandDelegate::CreateLambda([] { UE_LOG(LogTemp, Display, TEXT("The bell rang")); }));
static FAutoConsoleCommand CodedWait(TEXT("coded.Wait"), TEXT("Wait."), FConsoleCommandDelegate::CreateLambda([] { FTSTicker::GetCoreTicker().Tick(0.f); UE_LOG(LogTemp, Display, TEXT("The wait is over")); }));
static struct FCodedStart
{
	FCodedStart() { FCoreDelegates::OnPostEngineInit.AddLambda([] { UE_CLOG(FParse::Param(FCommandLine::Get(), TEXT("CodedFall")), LogTemp, Fatal, TEXT("The gate fell")); }); }
} CodedStart;
`

/**
 * Names for the editor's Python: its actors and levels, functions that place, find, and lift an actor, and one that gives
 * it a dynamic material that belongs to the world.
 */
const YARD = `
actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
levels = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
def place(name, shape, x, y):
    actor = actors.spawn_actor_from_object(unreal.load_asset('/Engine/BasicShapes/' + shape), unreal.Vector(x, y, 200))
    actor.set_actor_label(name)
    return actor
def find(name):
    return next((actor for actor in actors.get_all_level_actors() if actor.get_actor_label() == name), None)
def lift(actor, z):
    at = actor.get_actor_location()
    actor.set_actor_location(unreal.Vector(at.x, at.y, z), False, False)
def tint(actor):
    material = unreal.MaterialLibrary.create_dynamic_material_instance(world, unreal.load_asset('/Engine/BasicShapes/BasicShapeMaterial'))
    actor.static_mesh_component.set_material(0, material)
    return material
`

/** The code that `unreal_python` shows for importing a file, with another file and folder in it. */
function importCode({ ctx }: Composition, file: string, folder: string): string {
  const { properties } = ctx.tools.get('unreal_python')!.parameters as { properties: { code: { description: string } } }
  const code = properties.code.description.split('\n').slice(1).join('\n')
  return code.replace('\'/absolute/model.glb\'', () => JSON.stringify(file)).replace('/Game/Models', folder)
}

/** A model without a skeleton: two triangles, each a mesh of its own. */
function plainModel(): Buffer {
  const points = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)
  const scene = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'Door', mesh: 0 }, { name: 'Wall', mesh: 1, translation: [2, 0, 0] }],
    meshes: ['Door', 'Wall'].map(name => ({ name, primitives: [{ attributes: { POSITION: 0 } }] })),
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: points.length }], buffers: [{ byteLength: points.length }],
  })
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(data.length)
    head.write(type, 4)
    return Buffer.concat([head, data])
  }
  const chunks = [chunk('JSON', Buffer.from(scene.padEnd(Math.ceil(scene.length / 4) * 4))), chunk('BIN\0', points)]
  const head = Buffer.alloc(12)
  head.write('glTF')
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(head.length + chunks[0]!.length + chunks[1]!.length, 8)
  return Buffer.concat([head, ...chunks])
}

/** The value that a call's code returned. */
function returned(answer: string): unknown {
  return JSON.parse(/^Value: (.+)$/mu.exec(answer)?.[1] ?? 'null')
}

/** The packages that a call saved. */
function savedPackages(answer: string): string[] {
  return /^Saved (.+)\.$/mu.exec(answer)?.[1]?.split(', ') ?? []
}

/** The values of the steps that returned one, in order. */
function stepValues(played: string): (number | number[])[] {
  return [...played.matchAll(/^ {3}value (.+)$/gmu)].map(match => JSON.parse(match[1] as string) as number | number[])
}

/** Where the computer's cursor is on a Mac, in points from the top left corner of the main screen. */
async function macCursor(): Promise<[number, number]> {
  const script = 'ObjC.import("CoreGraphics"); var p = $.CGEventGetLocation($.CGEventCreate(null)); JSON.stringify([p.x, p.y])'
  const { stdout } = await promisify(execFile)('osascript', ['-l', 'JavaScript', '-e', script])
  return JSON.parse(stdout) as [number, number]
}

/** Put the computer's cursor somewhere on a Mac, as a person who moves the mouse would. */
async function moveMacCursor([x, y]: [number, number]): Promise<void> {
  await promisify(execFile)('osascript', ['-l', 'JavaScript', '-e', `ObjC.import("CoreGraphics"); $.CGWarpMouseCursorPosition({ x: ${x}, y: ${y} })`])
}

/** Whether a picture shows more than one color. */
async function showsSomething(image: Uint8Array): Promise<boolean> {
  const { channels } = await sharp(image).stats()
  return Math.max(...channels.map(channel => channel.stdev)) > 10
}

describe.skipIf(engineRoot === '')('Unreal tools with a real Unreal Engine', { timeout: START_MS, retry: 0 }, () => {
  let root = ''
  let cache = ''
  let composition: Composition

  /** Call a tool that must succeed, and return its text. */
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const result = await callTool(composition, name, args)
    expect(result.isError, text(result)).not.toBe(true)
    return text(result)
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-unreal-e2e-')))
    cache = cacheRoot === '' ? join(root, 'cache') : cacheRoot
    await mkdir(join(cache, 'zen'), { recursive: true })
    // Every Unreal process finds the suite's cache server by this variable, whose hyphen is an underscore on a Mac.
    vi.stubEnv(process.platform === 'win32' ? 'UE-ZenSubprocessDataPath' : 'UE_ZenSubprocessDataPath', join(cache, 'zen'))
    composition = await compose({ root, config: { engineRoot, dataRoot: join(cache, 'unreal') }, godot: { hiddenDelayMs: 2000 } })
  })

  afterAll(async () => {
    await composition.cleanup()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }, 60_000)

  it.skipIf(humanGlb === '')('imports the meshes of a MakeHuman person as one, also after a try that failed, and drives its face after restarting Unreal', async () => {
    const project = join(composition.work, PEOPLE, 'crew')
    const source = join(project, 'models', 'people', 'Aria.glb')
    await mkdir(dirname(source), { recursive: true })
    const file = join(project, 'Crew.uproject')
    const descriptor = '{"FileVersion":3,"EngineAssociation":"5.9"}'
    await writeFile(file, descriptor)
    const spec = { name: 'Aria', preset: 'lead', quality: 'game', seed: 17 } as const
    const run = () => composition.ctx.serial('game-mcp/unreal-human', project, spec, source, false, new AbortController().signal)
    // Unreal imports the person whose eye bone has another name, and the check refuses it. Nothing stays of it.
    const renamed = await readFile(humanGlb)
    expect(renamed.write('"eye_x"', renamed.indexOf('"eye_l"'))).toBe('"eye_l"'.length)
    await writeFile(source, renamed)
    expect(await run()).toMatchObject({ ok: false, reason: expect.stringContaining('It lacks eye_l.') as string })
    await expect(access(join(project, 'Content/People/Aria'))).rejects.toMatchObject({ code: 'ENOENT' })
    await copyFile(humanGlb, source)
    const result = await run()
    if (!result?.ok || !('mesh' in result)) throw new Error(JSON.stringify(result))
    expect(result.mesh).toMatch(/^\/Game\/People\/Aria\//u)
    await access(join(project, 'Content', result.mesh.slice('/Game/'.length) + '.uasset'))
    expect(await readdir(join(project, 'Content/People/Aria'))).not.toContain('.wasd-unfinished')
    await call('unreal_stop', { project: `${PEOPLE}/crew`, editor: true })
    const glb = await readFile(source)
    const scene = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as {
      meshes: { extras?: { targetNames?: string[] } }[]
      materials: { name: string; alphaMode?: string }[]
    }
    const targets = scene.meshes.flatMap(mesh => mesh.extras?.targetNames ?? []).toSorted()
    expect(targets).toEqual(expect.arrayContaining(['blink_l', 'smile', 'mouth_open', 'jawOpen', 'eyeBlinkLeft', 'mouthSmileRight']))
    expect(returned(await call('unreal_python', { project: `${PEOPLE}/crew`, save: false, code: `
mesh = unreal.load_asset(${JSON.stringify(result.mesh)})
comp = unreal.new_object(unreal.SkeletalMeshComponent)
comp.set_skeletal_mesh_asset(mesh)
targets = sorted(str(key) for key in mesh.get_all_morph_target_names())
pose = {'smile': 0.2, 'jawOpen': 0.5, 'eyeBlinkLeft': 1.0, 'mouthSmileRight': 0.8}
for key, value in pose.items():
    comp.set_morph_target(key, value)
weights = [round(comp.get_morph_target(key), 1) for key in pose]
[comp.get_num_bones(), comp.get_num_materials() > 0, targets, weights]` }))).toEqual([55, true, targets, [0.2, 0.5, 1, 0.8]])
    const blends = scene.materials.map(({ alphaMode }) => alphaMode === 'MASK' ? 'BLEND_MASKED' : 'BLEND_OPAQUE')
    expect(blends).toContain('BLEND_MASKED')
    // Without its mark for shapes, a part turns into Unreal's gray default material in a game once a shape moves it.
    expect(returned(await call('unreal_python', { project: `${PEOPLE}/crew`, save: false, code: `
mesh = unreal.load_asset(${JSON.stringify(result.mesh)})
parts = [slot.material_interface for slot in mesh.get_editor_property("materials")]
marked = unreal.MaterialEditingLibrary.has_material_usage
sorted([part.get_blend_mode().name, marked(part, unreal.MaterialUsage.MATUSAGE_MORPH_TARGETS)] for part in parts)` })))
      .toEqual(blends.toSorted().map(blend => [blend, true]))
    if (scene.materials.some(material => material.name.startsWith('WASD_hair_fibers_silk_'))) {
      expect(returned(await call('unreal_python', { project: `${PEOPLE}/crew`, save: false, code: `
mesh = unreal.load_asset(${JSON.stringify(result.mesh)})
hair = next(s.material_interface for s in mesh.get_editor_property("materials") if str(s.material_slot_name).startswith("WASD_hair_fibers_silk_"))
pin = unreal.MaterialProperty
edit = unreal.MaterialEditingLibrary
maps = [edit.get_material_property_input_node(hair, key) for key in (pin.MP_BASE_COLOR, pin.MP_NORMAL)]
stretch = edit.get_material_property_input_node(hair, pin.MP_ANISOTROPY)
[hair.get_name(), all(node.get_editor_property("texture") for node in maps), round(stretch.get_editor_property("r"), 2)]` }))).toEqual(['M_WASD_Fibers', true, 0.68])
    }
    // The code that agents are shown for it makes one mesh of the person too, with every part's materials.
    const imported = async (code: string) => returned(await call('unreal_python', { project: `${PEOPLE}/crew`, code: `${code}
sorted([type(item).__name__, item.get_name(), len(item.get_editor_property('materials')) if isinstance(item, unreal.SkeletalMesh) else 0] for item in task.get_objects() if 'Mesh' in type(item).__name__)` }))
    expect(await imported(importCode(composition, source, '/Game/Shown'))).toEqual([['SkeletalMesh', 'Aria', scene.materials.length]])
    // A model without a skeleton arrives as with Unreal's own settings.
    const model = join(project, 'models', 'House.glb')
    await writeFile(model, plainModel())
    const plain = await imported(`task = unreal.AssetImportTask(); task.filename = ${JSON.stringify(model)}; task.destination_path = '/Game/Plain'; task.automated = True; task.save = True
unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])`)
    expect(plain).toHaveLength(2)
    expect(await imported(importCode(composition, model, '/Game/House'))).toEqual(plain)
    expect(await run()).toMatchObject({ ok: false, fallback: false })
    expect(await readFile(file, 'utf8')).toBe(descriptor)
    await call('unreal_stop', { project: `${PEOPLE}/crew`, editor: true })
  }, 2 * START_MS)

  it.skipIf(process.env.WASD_UNREAL_TEST_CREATOR !== 'stock')('declines a stock preset without modifying the project', async () => {
    const project = join(composition.work, PEOPLE, 'stock')
    await mkdir(project, { recursive: true })
    const file = join(project, 'Stock.uproject')
    const descriptor = '{"FileVersion":3,"EngineAssociation":"5.9"}'
    await writeFile(file, descriptor)
    const spec = { name: 'Ari', preset: 'lead', quality: 'hero', seed: 17, metahuman_preset: 'Grace' } as const
    const ask = () => composition.ctx.serial('game-mcp/unreal-human', project, spec, undefined, false, new AbortController().signal)
    // An editor without Creator does not start again for it beside a change that only it holds.
    const draft = 'unreal.AssetToolsHelpers.get_asset_tools().create_asset("M_Draft", "/Game", unreal.Material, unreal.MaterialFactoryNew())'
    await call('unreal_python', { project: `${PEOPLE}/stock`, save: false, code: draft })
    expect(await ask()).toMatchObject({ ok: false, unsaved: true })
    expect(savedPackages(await call('unreal_python', { project: `${PEOPLE}/stock`, code: '1' }))).toEqual(['/Game/M_Draft'])
    expect(await ask()).toMatchObject({ ok: false, reason: expect.stringContaining('facial rig and high-resolution textures') as string })
    expect(await readFile(file, 'utf8')).toBe(descriptor)
    await expect(access(join(project, 'Content/MetaHumans/Ari'))).rejects.toMatchObject({ code: 'ENOENT' })
    await call('unreal_stop', { project: `${PEOPLE}/stock`, editor: true })
  })

  // Enable only with a locally rigged, fully textured Creator preset installed.
  it.skipIf(process.env.WASD_UNREAL_TEST_CREATOR !== '1')('assembles a MetaHuman and reloads its source and actor after restarting Unreal', async () => {
    const project = join(composition.work, PEOPLE, 'cast')
    await mkdir(project, { recursive: true })
    const file = join(project, 'Cast.uproject')
    await writeFile(file, '{"FileVersion":3,"EngineAssociation":"5.9"}')
    const spec = {
      name: 'Ari', preset: 'lead', quality: 'hero', seed: 1405058614,
      gender: 'female', age: 29, eyes: 'hazel', hair_color: 'brown', outfit: 'casual',
    } as const
    const result = await composition.ctx.serial('game-mcp/unreal-human', project, spec, undefined, false, new AbortController().signal)
    if (!result?.ok || !('blueprint' in result)) throw new Error(JSON.stringify(result))
    expect(result.preset).toBeTruthy()
    expect(await readFile(file, 'utf8')).toContain('MetaHumanCharacter')
    expect(await readdir(join(project, 'Content/MetaHumans/Ari'))).not.toContain('.wasd-unfinished')
    await call('unreal_stop', { project: `${PEOPLE}/cast`, editor: true })
    const code = `
source = unreal.load_asset(${JSON.stringify(result.character)})
actor = unreal.EditorAssetLibrary.load_blueprint_class(${JSON.stringify(result.blueprint)})
[isinstance(source, unreal.MetaHumanCharacter), bool(actor), source.has_high_resolution_textures]`
    expect(returned(await call('unreal_python', { project: `${PEOPLE}/cast`, save: false, code }))).toEqual([true, true, true])
    await call('unreal_stop', { project: `${PEOPLE}/cast`, editor: true })
  }, 2 * START_MS + 45 * 60_000)

  it('makes a game from a template, changes its level in the editor, and plays it', async () => {
    expect(await call('unreal_project', { name: 'Walker', template: 'third_person', project: 'walker' })).toContain(`Its game opens ${LEVEL}.`)

    // The editor's own tools place a shape in the level, whose actor then lies in a file of its own.
    expect(await call('unreal_tools', { search: 'add actor to scene from asset', limit: 3 })).toContain('EditorToolset.LevelToolset.AddToSceneFromAsset')
    const edited = await call('unreal_edit', {
      calls: [
        { tool: 'LevelToolset.LoadLevel', args: { levelPath: LEVEL } },
        { tool: 'LevelToolset.AddToSceneFromAsset', args: { assetPath: '/Engine/BasicShapes/Cone', name: 'Signpost', xform: { translation: { x: 600, y: 0, z: 200 } } } },
      ],
    })
    expect(edited).not.toContain(': failed: ')
    expect(edited).toContain('/Game/__ExternalActors__/ThirdPerson/Lvl_ThirdPerson/')
    // A script in the editor sees the same level and what the tools changed in it.
    expect(await call('unreal_python', {
      code: 'actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()\n[a.get_actor_label() for a in actors if a.get_actor_label() == "Signpost"]',
    })).toContain('["Signpost"]')
    const editor = returned(await call('unreal_python', { code: PROCESS }))
    // What a script saved itself is not saved again, which would restart a game that runs.
    const resaved = await call('unreal_python', {
      code: 'sign = next(a for a in unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors() if a.get_actor_label() == "Signpost")\n'
        + 'sign.set_actor_location(unreal.Vector(600, 0, 201), False, False)\nsign.modify()\nunreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)',
    })
    expect(resaved).toMatch(/^Value: true$/mu)
    expect(resaved).not.toContain('Saved ')
    // The editor answers with the first 400 lines that code printed and how many more there were.
    expect(await call('unreal_python', { code: 'for i in range(1000):\n    print(i)', save: false })).toContain('\n59\n… 940 more lines\nThe code ran.')

    // The game has the shape that the editor saved, and takes the keys of a player.
    const played = await callTool(composition, 'unreal_play', {
      steps: [
        { label: 'shape', python: '[a.static_mesh_component.static_mesh.get_name() for a in unreal.GameplayStatics.get_all_actors_of_class(world, unreal.StaticMeshActor) if a.static_mesh_component.static_mesh].count("Cone")' },
        { label: 'before', python: PLAYER, shot: true },
        { label: 'walk', events: [{ key: 'W', hold: 0.5 }], wait: 0.8, shot: true },
        { label: 'after', python: PLAYER },
        { label: 'gamepad', events: [{ stick: 'left_y', value: 1 }, { wait: 0.5 }, { stick: 'left_y', value: 0 }], wait: 0.8 },
        { label: 'let go', python: PLAYER, wait: 0.5 },
        { label: 'at rest', python: PLAYER },
        { label: 'console', console: 'r.ScreenPercentage' },
      ],
    })
    expect(played.isError, text(played)).not.toBe(true)
    const [cones, ...places] = stepValues(text(played))
    expect(cones).toBe(1)
    const [before, after, letGo, atRest] = places as [number[], number[], number[], number[]]
    const distance = (from: number[], to: number[]): number => Math.hypot(to[0]! - from[0]!, to[1]! - from[1]!)
    expect(distance(before, after)).toBeGreaterThan(50)
    expect(distance(after, letGo)).toBeGreaterThan(50)
    expect(distance(letGo, atRest)).toBeLessThan(1)
    expect(text(played)).toContain('r.ScreenPercentage')
    expect(text(played)).toContain('No new errors or warnings.')

    // Both shots are tiles of one picture, which shows more than one color.
    expect(await showsSomething(composition.images.at(-1)!.data)).toBe(true)

    // A movement along one axis turns the view along it alone, the console reaches the player's cheats, and a game that
    // its own code paused lets a wait pass in real time and shows its picture at once.
    const from = Date.now()
    const menu = await call('unreal_play', {
      steps: [
        { label: 'ahead', python: VIEW },
        { label: 'turn', events: [{ dx: 200 }], wait: 0.2 },
        { label: 'aside', python: VIEW },
        { label: 'slow', console: 'slomo 0.5' },
        { label: 'speed', python: 'unreal.GameplayStatics.get_global_time_dilation(world)' },
        { label: 'menu', python: 'unreal.GameplayStatics.set_game_paused(world, True)', wait: 0.5, shot: true },
      ],
    })
    expect(Date.now() - from).toBeLessThan(10_000)
    const [ahead, aside, speed] = stepValues(menu) as [number[], number[], number]
    expect(aside.slice(0, 2)).toEqual(ahead.slice(0, 2))
    expect(aside[2]).not.toBe(ahead[2])
    expect(speed).toBe(0.5)
    expect(menu).toMatch(/^6\. menu: done, shot 1\n {3}value true\n {3}Waited 0\.\d\d s of real time; the game is paused\.$/mu)

    // One frame of the paused game is a frame in which its time passes.
    const clock = async (): Promise<number> => Number(/^Value: (.+)$/mu.exec(await call('unreal_python', { where: 'game', code: 'unreal.GameplayStatics.get_time_seconds(world)' }))?.[1])
    const stood = await clock()
    const run = composition.ctx.godot.session(composition.agent).run!
    await run.step(1, new AbortController().signal)
    expect(await clock()).toBeGreaterThan(stood)

    // An answer larger than a message may be fails with how to ask for less, and the editor and the game go on.
    const tooLarge = /^Error: The answer takes \d+ bytes, more than the 67108863 bytes that a message to WASD Engine may hold\./u
    for (const where of ['editor', 'game']) {
      const large = await callTool(composition, 'unreal_python', { where, code: '"x" * (64 * 1024 * 1024)' })
      expect(large.isError).toBe(true)
      expect(text(large)).toMatch(tooLarge)
      expect(text(large)).toContain('The code ran: end it with a smaller value')
    }

    // A frame that logs as it goes stays one busy frame: WASD Engine warns of it once it ends, not each time it logs.
    const longFrame = /^Frame \d+ of the game took ([\d.]+) s,/u
    const longFrames = (): number[] => run.logs.filter(({ message }) => longFrame.test(message))
      .map(({ message }) => Number(longFrame.exec(message)![1]))
    const known = longFrames().length
    await call('unreal_python', { where: 'game', code: 'import time\nfor _ in range(17):\n    unreal.log_warning("Still at work")\n    time.sleep(1)' })
    const took = longFrames().slice(known)
    expect(took.length).toBeGreaterThan(0)
    expect(Math.min(...took)).toBeGreaterThanOrEqual(16.5)

    // The same editor serves every call until the user takes the shape back, which the next edit's save leaves out.
    expect(returned(await call('unreal_python', { code: PROCESS }))).toBe(editor)
    const signpost = join(composition.work, 'walker/Content', `${/\/Game\/(__ExternalActors__\/[\w/]+)/u.exec(edited)![1]!}.uasset`)
    await rm(signpost)
    const next = await call('unreal_edit', {
      calls: [
        { tool: 'LevelToolset.LoadLevel', args: { levelPath: LEVEL } },
        { tool: 'LevelToolset.AddToSceneFromAsset', args: { assetPath: '/Engine/BasicShapes/Cube', name: 'Milestone', xform: { translation: { x: 600, y: 0, z: 200 } } } },
      ],
    })
    expect(next).not.toContain(': failed: ')
    expect(next).toContain('/Game/__ExternalActors__/ThirdPerson/Lvl_ThirdPerson/')
    await expect(access(signpost)).rejects.toThrow('ENOENT')
    expect(await call('unreal_python', {
      code: 'actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()\nsorted(a.get_actor_label() for a in actors if a.get_actor_label() in ("Signpost", "Milestone"))',
    })).toContain('["Milestone"]')
    expect(returned(await call('unreal_python', { code: PROCESS }))).not.toBe(editor)

    expect(await call('unreal_stop', { editor: true })).toBe('Stopped the game and the editor.')
  })

  it('saves what a script changes in a level, and nothing that it only looks at', async () => {
    await call('unreal_project', { name: 'Yard', template: 'blank', project: 'yard' })
    const python = async (code: string): Promise<string> => await call('unreal_python', { project: 'yard', code })
    const lost = (names: string): RegExp => new RegExp(`warning: LogWasdEngine: What changed of these actors is lost, .*: ${names}$`, 'mu')
    const unkept = (name: string): RegExp => new RegExp(`warning: LogWasdEngine: The game does not get what these actors use here, .*: ${name} uses MID_BasicShapeMaterial_\\d+$`, 'mu')
    // Each actor of this level has a file of its own, so the files that a call saved say which actors it changed.
    const yard = await python(`${YARD}
levels.new_level('/Game/Yard', True)
place('Ball', 'Sphere', 0, 0).get_package().get_name()`)
    expect(yard).not.toContain('LogWasdEngine')
    const ball = returned(yard) as string
    expect(ball).toContain('/Game/__ExternalActors__/Yard/')
    expect(savedPackages(await python('[[actor.get_actor_label(), str(actor.get_actor_bounds(False))] for actor in actors.get_all_level_actors()]'))).toEqual([])

    // The script saves an actor that it made, and changes it after that.
    const made = await python(`crate = place('Crate', 'Cube', 300, 0)
unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)
lift(crate, 300)
crate.get_package().get_name()`)
    const crate = returned(made) as string
    expect(savedPackages(made)).toEqual([crate])

    // A dynamic material and the triangles of a dynamic mesh belong to a component of the actor.
    expect(savedPackages(await python('paint = find("Ball").static_mesh_component.create_dynamic_material_instance(0)'))).toEqual([ball])
    const red = 'paint.set_vector_parameter_value("Color", unreal.LinearColor(1, 0, 0, 1))'
    expect(savedPackages(await python(red))).toEqual([ball])
    expect(savedPackages(await python(red))).toEqual([])
    const shape = returned(await python('shape = actors.spawn_actor_from_class(unreal.DynamicMeshActor, unreal.Vector(900, 0, 200))\nshape.get_package().get_name()')) as string
    expect(savedPackages(await python('shape.dynamic_mesh_component.get_dynamic_mesh().reset_to_cube()'))).toEqual([shape])

    // Every game has the classes that Unreal itself brings, so an actor can name them.
    const area = await python(`area = actors.spawn_actor_from_class(unreal.NavModifierVolume, unreal.Vector(0, 1500, 200))
area.set_area_class(unreal.NavArea_Obstacle)
area.get_package().get_name()`)
    expect(area).not.toContain('LogWasdEngine')
    const cleared = await python('area.set_area_class(unreal.NavArea_Default)')
    expect(cleared).not.toContain('LogWasdEngine')
    expect(savedPackages(cleared)).toEqual([returned(area)])

    // For the regions below, two actors that Unreal itself changes while it loads and unloads them: the component of one
    // makes a child actor and takes it away, and the other, an effect, starts and stops listening to its component.
    const lights = await python(`lantern = actors.spawn_actor_from_class(unreal.Actor, unreal.Vector(0, 1200, 200))
lantern.set_actor_label('Lantern')
subobjects = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem)
root = subobjects.k2_gather_subobject_data_for_instance(lantern)[0]
subobjects.add_new_subobject(unreal.AddNewSubobjectParams(parent_handle=root, new_class=unreal.ChildActorComponent))
lantern.get_component_by_class(unreal.ChildActorComponent).set_child_actor_class(unreal.PointLight)
fire = actors.spawn_actor_from_class(unreal.NiagaraActor, unreal.Vector(300, 1200, 200))
[actor.get_package().get_name() for actor in (lantern, fire)]`)
    expect(lights).not.toContain('LogWasdEngine')
    const untouched = returned(lights) as [string, string]

    // Compiling a Blueprint puts new actors in the place of those that it made.
    const barrels = returned(await python(`factory = unreal.BlueprintFactory()
factory.set_editor_property('parent_class', unreal.StaticMeshActor)
barrel = unreal.AssetToolsHelpers.get_asset_tools().create_asset('BP_Barrel', '/Game', unreal.Blueprint, factory)
unreal.BlueprintEditorLibrary.compile_blueprint(barrel)
barrels = [actors.spawn_actor_from_class(barrel.generated_class(), unreal.Vector(600, y, 200)) for y in (0, 200)]
[actor.get_package().get_name() for actor in barrels]`)) as string[]
    expect(savedPackages(await python('lift(barrels[0], 400)\nunreal.BlueprintEditorLibrary.compile_blueprint(barrel)'))).toEqual([barrels[0]])
    expect(savedPackages(await python('unreal.BlueprintEditorLibrary.compile_blueprint(barrel)\nlift(barrels[1], 300)'))).toEqual([barrels[1]])

    // Unreal's own tool for scripts.
    const content = `import unreal\n${YARD}\nlift(find('Ball'), 500)`
    expect(savedPackages(await call('unreal_edit', { project: 'yard', calls: [{ tool: 'PythonScriptingTools.execute_python', args: { script: { content, language: 'Python' } } }] })))
      .toEqual([ball])

    // A level that the script makes, with the brush that Unreal puts into it. Its one file keeps a material that belongs to the world.
    expect(savedPackages(await python(`levels.new_level('/Game/Shed', False)
lift(unreal.GameplayStatics.get_all_actors_of_class(unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world(), unreal.Brush)[0], 100)`)))
      .toEqual(['/Game/Shed'])
    const varnished = await python('place("Stool", "Cube", 0, 0)\nvarnish = tint(find("Stool"))')
    expect(varnished).not.toContain('LogWasdEngine')
    expect(savedPackages(await python('varnish.set_vector_parameter_value("Color", unreal.LinearColor(0, 1, 0, 1))'))).toEqual(['/Game/Shed'])

    // A level that the script opens, and one that it leaves with changes, which the answer names.
    expect(savedPackages(await python('levels.load_level("/Game/Yard")\nlift(find("Ball"), 600)'))).toEqual([ball])
    const left = await python('lift(find("Crate"), 900)\nplace("Pole", "Cone", 0, 900)\nlevels.load_level("/Game/Shed")')
    expect(left).toMatch(lost('Crate, Pole'))
    expect(savedPackages(left)).toEqual([])

    // The same holds for a level that the script adds to the open one, and an instance of a level keeps no change at all.
    await python('levels.new_level("/Game/Hall", False)\nplace("Bench", "Cube", 0, 0)\nactors.spawn_actor_from_class(unreal.NiagaraActor, unreal.Vector(0, 300, 200))')
    await python('levels.load_level("/Game/Shed")')
    expect(savedPackages(await python('hall = unreal.EditorLevelUtils.add_level_to_world(world, "/Game/Hall", unreal.LevelStreamingDynamic)\nlift(find("Bench"), 400)')))
      .toContain('/Game/Hall')
    // Hiding and showing the level changes its effect too.
    for (const visible of ['False', 'True']) {
      expect(savedPackages(await python(`unreal.EditorLevelUtils.set_level_visibility(hall.get_loaded_level(), ${visible}, False, unreal.LevelVisibilityDirtyMode.DONT_MODIFY)`)))
        .toEqual([])
    }
    const removed = await python('lift(find("Bench"), 500)\nunreal.EditorLevelUtils.remove_level_from_world(hall.get_loaded_level())')
    expect(removed).toMatch(lost('Bench'))
    expect(savedPackages(removed)).not.toContain('/Game/Hall')
    await python('hall = actors.spawn_actor_from_class(unreal.LevelInstance, unreal.Vector(0, 0, 0))\nhall.set_world_asset(unreal.load_asset("/Game/Hall"))\nhall.load_level_instance()')
    // Unreal loads the instance in a later frame.
    await until(async () => returned(await python('hall.is_loaded()')) === true, 30_000)
    expect(await python('lift(next(actor for actor in unreal.GameplayStatics.get_all_actors_of_class(world, unreal.StaticMeshActor) if actor.get_level() == hall.get_loaded_level()), 500)'))
      .toMatch(/warning: LogWasdEngine: Unreal does not save what changed of these actors, .*: Bench$/mu)

    // No file of an actor keeps a material that belongs to the world, so another such one is no change that a save keeps.
    await python('levels.load_level("/Game/Yard")')
    expect(await python('tint(place("Pole", "Cone", 0, 900))')).toMatch(unkept('Pole'))
    const tinted = await python('tint(find("Crate"))')
    expect(tinted).toMatch(unkept('Crate'))
    expect(savedPackages(tinted)).toEqual([crate])
    const again = await python('tint(find("Crate"))')
    expect(again).toMatch(unkept('Crate'))
    expect(savedPackages(again)).toEqual([])
    expect(savedPackages(await python('find("Crate").static_mesh_component.set_material(0, unreal.load_asset("/Engine/BasicShapes/BasicShapeMaterial"))'))).toEqual([crate])

    // A bake of materials, during which Unreal ticks parts of itself.
    expect(savedPackages(await python(`boxes = [place('Box', 'Cube', 1200, y) for y in (0, 200)]
boxes[1].static_mesh_component.set_material(0, unreal.load_asset('/Engine/EngineMaterials/WorldGridMaterial'))
settings = unreal.MeshMergingSettings()
settings.set_editor_property('merge_materials', True)
options = unreal.MergeStaticMeshActorsOptions()
options.set_editor_property('base_package_name', '/Game/Wall')
options.set_editor_property('destroy_source_actors', True)
options.set_editor_property('mesh_merging_settings', settings)
unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem).merge_static_mesh_actors(boxes, options).get_name()`))).toContain('/Game/SM_Wall')

    // The game has all of it.
    expect(await call('unreal_run', { project: 'yard', map: '/Game/Yard' })).toContain('map /Game/Yard')
    const [heights, color, triangles] = returned(await call('unreal_python', { where: 'game', project: 'yard', code: `shapes = {}
for actor in unreal.GameplayStatics.get_all_actors_of_class(world, unreal.StaticMeshActor):
    mesh = actor.static_mesh_component.static_mesh
    shapes[mesh.get_name() if mesh else f'barrel at {round(actor.get_actor_location().y)}'] = actor
[
    {name: round(actor.get_actor_location().z) for name, actor in shapes.items()},
    shapes['Sphere'].static_mesh_component.get_material(0).get_vector_parameter_value('Color').to_tuple(),
    unreal.GameplayStatics.get_actor_of_class(world, unreal.DynamicMeshActor).dynamic_mesh_component.get_dynamic_mesh().get_triangle_count(),
]` })) as [Record<string, number>, number[], number]
    expect(heights).toEqual({ Sphere: 600, Cube: 300, Cone: 200, 'barrel at 0': 400, 'barrel at 200': 300, SM_Wall: expect.any(Number) as number })
    expect(color).toEqual([1, 0, 0, 1])
    expect(triangles).toBe(12)
    expect(await call('unreal_stop', { project: 'yard', editor: true })).toBe('Stopped the game and the editor.')

    // An editor that loads a world by its regions can unload one that holds a change. Unreal saves the change all the same,
    // unless it frees the actor within the call, as it does when it deletes an asset.
    const regions = await compose({ root, config: {
      engineRoot, dataRoot: join(cache, 'unreal'),
      engineArgs: ['-ini:EditorSettings:[/Script/WorldPartitionEditor.WorldPartitionEditorSettings]:bEnableLoadingInEditor=True'],
    } })
    const inRegions = async (code: string): Promise<string> => text(await callTool(regions, 'unreal_python', { project: 'yard', code }))
    const files = async (): Promise<unknown> => await Promise.all(untouched.map(async (name) => {
      const file = join(composition.work, 'yard/Content', `${name.slice('/Game/'.length)}.uasset`)
      return [createHash('sha256').update(await readFile(file)).digest('hex'), (await stat(file)).mtimeMs]
    }))
    const kept = await files()
    try {
      const freed = await inRegions(`${YARD}
levels.load_level('/Game/Yard')
unreal.EditorAssetLibrary.duplicate_asset('/Engine/BasicShapes/BasicShapeMaterial', '/Game/Spare')
library = unreal.WorldPartitionBlueprintLibrary
part = [actor.guid for actor in library.get_actor_descs() if str(actor.actor_package) in ${JSON.stringify([crate, ...untouched])}]
library.load_actors(part)
lift(find('Crate'), 900)
library.unload_actors(part)
unreal.EditorAssetLibrary.delete_asset('/Game/Spare')`)
      expect(freed).toMatch(lost('Crate'))
      expect(savedPackages(freed)).toEqual([])

      // What Unreal itself changes in an actor while it loads and unloads it is no change of the script.
      for (const code of ['library.load_actors(part)', 'library.unload_actors(part)\nlibrary.load_actors(part)', 'library.unload_actors(part)']) {
        const answer = await inRegions(code)
        expect(answer, code).not.toContain('LogWasdEngine')
        expect(savedPackages(answer), code).toEqual([])
      }

      const unloaded = await inRegions(`seen = [find('Crate') is not None]
library.load_actors(part)
seen.append(find('Crate') is not None)
lift(find('Crate'), 700)
library.unload_actors(part)
seen.append(find('Crate') is not None)
seen`)
      expect(returned(unloaded)).toEqual([false, true, false])
      expect(unloaded).not.toContain('LogWasdEngine')
      expect(savedPackages(unloaded)).toEqual([crate])
      expect(await files()).toEqual(kept)

      // The script's own changes are saved: of an actor that it still holds after unloading it, and of a child actor that
      // was made again meanwhile. Unreal keeps the actors that the call before saved loaded until the level opens again.
      const held = await inRegions(`levels.load_level('/Game/Yard')
library.load_actors(part)
crate = find('Crate')
library.unload_actors(part)
lift(crate, 800)
find('Crate') is None`)
      expect(returned(held)).toBe(true)
      expect(savedPackages(held)).toEqual([crate])
      const lamp = "find('Lantern').get_component_by_class(unreal.ChildActorComponent).child_actor.light_component"
      const relit = await inRegions(`library.load_actors(part)
library.unload_actors(part)
gone = find('Lantern') is None
library.load_actors(part)
${lamp}.set_intensity(50)
gone`)
      expect(returned(relit)).toBe(true)
      expect(savedPackages(relit)).toEqual([untouched[0]])
      expect(returned(await inRegions(`levels.load_level('/Game/Yard')
library.load_actors(part)
[find('Crate').get_actor_location().z, ${lamp}.intensity]`))).toEqual([800, 50])
    } finally {
      await regions.cleanup()
    }
  })

  it('slows a game that no one looks at beside the game\'s own limit, and lets go of a level that the game leaves', async () => {
    await call('unreal_project', { name: 'Lane', template: 'third_person', project: 'lane' })
    // In such a project, a name that code left for an object of the old level would keep the level in memory.
    await appendFile(join(composition.work, 'lane/Config/DefaultEngine.ini'), '\n[/Script/Engine.GarbageCollectionSettings]\ngc.GarbageEliminationEnabled=False\n')
    await call('unreal_run', { project: 'lane' })
    const game = async (code: string): Promise<unknown> => returned(await call('unreal_python', { where: 'game', project: 'lane', code }))
    await game(`import time
frames = []
def note(_):
    frames.append((time.time(), unreal.SystemLibrary.get_console_variable_float_value('t.MaxFPS')))
watch = unreal.register_slate_post_tick_callback(note)`)
    await new Promise(resolve => setTimeout(resolve, 6000))
    const [rate, limits] = await game(`unreal.unregister_slate_post_tick_callback(watch)
late = [limit for at, limit in frames if 4 < at - frames[0][0] < 5]
[len(late), sorted(set(late))]`) as [number, number[]]
    expect(rate).toBeGreaterThan(5)
    expect(rate).toBeLessThan(15)
    // What lowers the limit for a while, such as a sequence with a frame rate of its own, puts back the limit that it found.
    expect(limits).toEqual([60])

    const travelled = await call('unreal_play', {
      project: 'lane',
      steps: [
        { label: 'keep', python: 'player = unreal.GameplayStatics.get_player_pawn(world, 0)\nplayer.get_name()' },
        { label: 'leave', python: `unreal.GameplayStatics.open_level(world, '${LEVEL}')`, wait: 1.5 },
        { label: 'arrive', python: 'unreal.GameplayStatics.get_player_pawn(world, 0) is not None' },
      ],
    })
    expect(travelled).toContain('value true')
    expect(travelled).toContain('No new errors or warnings.')
    expect(await call('unreal_stop', {})).toBe('Stopped the game.')
  })

  it('compiles a C++ game, streams it, reports errors in its code, and packages it', async () => {
    await call('unreal_project', { name: 'Coded', template: 'third_person', project: 'coded', cpp: true })
    // Should a crash below reach Unreal's crash reporter after all, the report goes nowhere instead of to Epic Games.
    for (const config of ['DefaultEngine.ini', 'DefaultEditor.ini']) {
      await appendFile(join(composition.work, 'coded/Config', config), '\n[CrashReportClient]\nDataRouterUrl="http://127.0.0.1:9/"\n')
    }
    const file = join(composition.work, 'coded/Source/Coded/CodedCharacter.cpp')
    const code = await readFile(file, 'utf8') + COMMANDS
    await writeFile(file, code)
    const { ctx, agent } = composition
    // Without the layer that a Mac's app shows, a window gets encoded frames, as every window on Windows does.
    expect(await call('unreal_run', { project: 'coded', args: ['-WasdNoLayer'] })).toContain('Coded runs in Unreal Engine 5.9')
    const run = ctx.godot.session(agent).run!
    const answered = await call('unreal_play', {
      project: 'coded', steps: [{ label: 'answer', console: 'coded.Answer' }, { label: 'ring', console: 'coded.Ring' }, { label: 'wait', console: 'coded.Wait' }],
    })
    expect(answered).toContain('"42"')
    expect(answered).toContain('The wait is over')
    // A line of the game's own log category is printed once, from the game's log.
    expect(answered.match(/The bell rang/gu)).toEqual(['The bell rang'])
    // Compiling writes nothing into the project that counts as a change since the start.
    expect(ctx.godot.session(agent).run).toBe(run)
    const frames: { readonly width: number; readonly height: number; readonly image: Uint8Array }[] = []
    const leave = run.subscribeFrames({ frame: (frame) => { frames.push(frame) }, end: () => {} })
    await until(() => frames.length >= 30, 30_000)
    leave()
    expect(frames.at(-1)).toMatchObject({ width: 1280, height: 720 })
    expect(await showsSomething(frames.at(-1)!.image)).toBe(true)

    // Before Unreal starts its crash reporter, it writes a report into the user's folder on a Mac, and into the project's on Windows.
    const usersFolder = returned(await call('unreal_python', { where: 'game', project: 'coded', code: 'unreal.Paths.convert_relative_path_to_full(unreal.Paths.game_agnostic_saved_dir())' })) as string
    const reports = async (): Promise<string[]> => (await Promise.all([usersFolder, join(composition.work, 'coded/Saved')]
      .map(async saved => await readdir(join(saved, 'Crashes')).catch(() => [])))).flat()
    const known = await reports()
    // A failed check is one error, though Unreal logs each of its lines, and a crash names its reason, which is only in the printed log.
    const checked = await call('unreal_play', { project: 'coded', steps: [{ label: 'check', console: 'coded.Check', wait: 0.2 }] })
    expect(checked.match(/^- (?:error|warning): .*$/gmu)).toEqual([expect.stringMatching(/^- error: Ensure condition failed: /u)])
    expect(checked).toContain('\nThe door has no key\nStack: ')
    expect(checked).not.toContain('[Callstack]')
    const crashed = await call('unreal_play', { project: 'coded', steps: [{ label: 'crash', console: 'coded.Fall', wait: 1 }] })
    expect(crashed).toMatch(/^1\. crash: failed\n {3}The game crashed \(.+\)\.\n/u)
    expect(crashed).toMatch(/^ {3}Last output:\n {3}The process crashed: Fatal error: .* The bridge fell\n {5}in /mu)
    // So does a crash before the game connects, which ends its start at once.
    const unstarted = text(await callTool(composition, 'unreal_run', { project: 'coded', args: ['-CodedFall'] }))
    expect(unstarted).toMatch(/^Error: The game exited before it connected \(.+\)\.\n/u)
    expect(unstarted).toMatch(/^Last output:\nThe process crashed: Fatal error: .* The gate fell\n {2}in /mu)

    // So does a crash of the editor. Unreal wrote no report of these crashes, nor of the failed check.
    const fallen = await callTool(composition, 'unreal_python', { project: 'coded', code: 'unreal.SystemLibrary.execute_console_command(world, "coded.Fall")' })
    expect(fallen.isError).toBe(true)
    expect(text(fallen)).toContain('The bridge fell')
    expect(await reports()).toEqual(known)

    // The code is compiled while its editor runs, which ends first, since Windows locks the libraries of a running program.
    expect(await call('unreal_python', { project: 'coded', code: '1 + 1' })).toContain('Value: 2')
    await writeFile(file, `${code}\nint32 Broken = "text";\n`)
    const failed = await callTool(composition, 'unreal_run', { project: 'coded' })
    expect(failed.isError).toBe(true)
    expect(text(failed)).toMatch(/CodedCharacter\.cpp.*error/u)
    await writeFile(file, code)

    const packaged = /^Packaged the game: (.+)$/u.exec(await call('unreal_package', { project: 'coded', configuration: 'development' }))?.[1] ?? ''
    expect(basename(packaged)).toBe(process.platform === 'win32' ? 'Coded.exe' : 'Coded.app')
    const folder = process.platform === 'win32' ? dirname(packaged) : packaged
    const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(({ name }) => name)
    expect(files.some(name => name.endsWith('.pak') || name.endsWith('.ucas'))).toBe(true)
    // The game holds nothing of WASD Engine.
    expect(files.filter(name => /wasd/iu.test(name))).toEqual([])

    // The next game takes the place of the earlier one, which is known as a packaged game.
    expect(await call('unreal_package', { project: 'coded', configuration: 'development' })).toBe(`Packaged the game: ${packaged}`)
  }, 2 * START_MS)

  // On Windows, Unreal without a window runs on an application that has no pointer of the computer's.
  it.skipIf(process.platform !== 'darwin')('leaves the computer\'s cursor where it is while a game with Epic\'s CommonUI is played', async () => {
    await call('unreal_project', { name: 'Menu', template: 'blank', project: 'menu' })
    const file = join(composition.work, 'menu/Menu.uproject')
    const project = JSON.parse(await readFile(file, 'utf8')) as { Plugins?: unknown[] }
    await writeFile(file, JSON.stringify({ ...project, Plugins: [...project.Plugins ?? [], { Name: 'CommonUI', Enabled: true }] }, null, '\t'))
    const cursor = await macCursor()
    expect(await call('unreal_play', {
      project: 'menu',
      steps: [
        { label: 'menu', python: 'pc = unreal.GameplayStatics.get_player_controller(world, 0)\npc.show_mouse_cursor = True\npc.show_mouse_cursor' },
        { label: 'gamepad', events: [{ key: 'Gamepad_FaceButton_Bottom' }], wait: 0.2 },
        // Epic's CommonInput hands the game the computer's pointer as the player turns from the gamepad to the mouse.
        { label: 'mouse', events: [{ x: 120, y: 110 }, { x: 320, y: 210 }, { x: 520, y: 310 }], wait: 0.2 },
      ],
    })).toContain('value true')
    expect(await macCursor(), 'the cursor followed the game\'s pointer').toEqual(cursor)

    // A click captures the mouse with the cursor hidden, in Unreal's high-precision mouse mode. On a Mac, the mode's end
    // puts the computer's cursor, which CommonUI hid for the gamepad, back where Unreal last saw it.
    const moved = cursor.map(at => Math.round(at + (at > 100 ? -40 : 40))) as [number, number]
    await moveMacCursor(moved)
    try {
      await call('unreal_play', { project: 'menu', steps: [{ label: 'click', events: [{ button: 'left', x: 400, y: 300 }], wait: 0.5 }] })
      expect(await macCursor(), 'the click put the cursor back').toEqual(moved)
    } finally {
      // Back where it was, unless the person moved it meanwhile.
      if (JSON.stringify(await macCursor()) === JSON.stringify(moved)) {
        await moveMacCursor(cursor)
      }
    }
    expect(await call('unreal_stop', {})).toBe('Stopped the game.')
  })
})
