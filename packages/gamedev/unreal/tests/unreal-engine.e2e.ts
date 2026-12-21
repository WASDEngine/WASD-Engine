/**
 * The Unreal tools against a real Unreal Engine, as the agent calls them, on a Mac or a Windows PC: the plugin compiled
 * for that engine, a project from a template, its level changed in the windowless editor, its game played with keys and
 * code, a C++ project compiled, streamed as to a window without the Mac's layer, crashed, and packaged, and on a Mac a game
 * with Epic's CommonUI played with a gamepad, the mouse, and a click, which leaves the computer's cursor where it is. That
 * case moves the cursor 40 points and back, and fails when the mouse moves meanwhile. No runner of CI has Unreal Engine,
 * so the suite skips unless `WASD_UNREAL_DIR` names the folder that holds `Engine`.
 * `WASD_UNREAL_CACHE_DIR` keeps the compiled plugin and Unreal's shaders for the next run, which without it go to a
 * temporary folder; the user's own shader cache stays as it is either way. No process opens a window.
 */
import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { callTool, compose, text, type Composition } from './composition.ts'
import { until } from './scratch.ts'

const engineRoot = process.env.WASD_UNREAL_DIR ?? ''
const cacheRoot = process.env.WASD_UNREAL_CACHE_DIR ?? ''

/** A first start compiles the shaders of everything that the template draws. */
const START_MS = 20 * 60_000

const LEVEL = '/Game/ThirdPerson/Lvl_ThirdPerson'

/** The location of the player's pawn, in whole centimeters. */
const PLAYER = '[round(v) for v in unreal.GameplayStatics.get_player_pawn(world, 0).get_actor_location().to_tuple()]'

/** Where the player looks: roll, pitch, and yaw, in whole degrees. */
const VIEW = '[round(v) for v in unreal.GameplayStatics.get_player_controller(world, 0).get_control_rotation().to_tuple()]'

/** The process that runs the code. */
const PROCESS = 'import os\nos.getpid()'

/**
 * C++ code with a console variable that shows it to be compiled in, commands that fail a check, crash the game, and log a
 * line, and an option with which the game crashes before it connects.
 */
const COMMANDS = `
#include "HAL/IConsoleManager.h"
#include "Misc/CommandLine.h"
#include "Misc/CoreDelegates.h"
#include "Misc/Parse.h"
static TAutoConsoleVariable<int32> CVarCodedAnswer(TEXT("coded.Answer"), 42, TEXT("An answer."));
static FAutoConsoleCommand CodedCheck(TEXT("coded.Check"), TEXT("Fail a check."), FConsoleCommandDelegate::CreateLambda([] { ensureMsgf(false, TEXT("The door has no key")); }));
static FAutoConsoleCommand CodedFall(TEXT("coded.Fall"), TEXT("Crash the game."), FConsoleCommandDelegate::CreateLambda([] { UE_LOG(LogTemp, Fatal, TEXT("The bridge fell")); }));
static FAutoConsoleCommand CodedRing(TEXT("coded.Ring"), TEXT("Log a line."), FConsoleCommandDelegate::CreateLambda([] { UE_LOG(LogTemp, Display, TEXT("The bell rang")); }));
static struct FCodedStart
{
	FCodedStart() { FCoreDelegates::OnPostEngineInit.AddLambda([] { UE_CLOG(FParse::Param(FCommandLine::Get(), TEXT("CodedFall")), LogTemp, Fatal, TEXT("The gate fell")); }); }
} CodedStart;
`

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
  let composition: Composition

  /** Call a tool that must succeed, and return its text. */
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const result = await callTool(composition, name, args)
    expect(result.isError, text(result)).not.toBe(true)
    return text(result)
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-unreal-e2e-')))
    const cache = cacheRoot === '' ? join(root, 'cache') : cacheRoot
    await mkdir(join(cache, 'zen'), { recursive: true })
    // Every Unreal process finds the suite's cache server by this variable, whose hyphen is an underscore on a Mac.
    vi.stubEnv(process.platform === 'win32' ? 'UE-ZenSubprocessDataPath' : 'UE_ZenSubprocessDataPath', join(cache, 'zen'))
    composition = await compose({ root, config: {
      engineRoot, dataRoot: join(cache, 'unreal'),
      // Epic Games gets no report of the crash below. The cache server that this option restarts is the suite's own.
      engineArgs: ['-ini:EditorSettings:[/Script/UnrealEd.CrashReportsPrivacySettings]:bSendUnattendedBugReports=False'],
    } })
  })

  afterAll(async () => {
    await composition.cleanup()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }, 60_000)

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
    expect(edited).not.toContain('failed')
    expect(edited).toContain('/Game/__ExternalActors__/ThirdPerson/Lvl_ThirdPerson/')
    // A script in the editor sees the same level and what the tools changed in it.
    expect(await call('unreal_python', {
      code: 'actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()\n[a.get_actor_label() for a in actors if a.get_actor_label() == "Signpost"]',
    })).toContain('["Signpost"]')
    const editor = await call('unreal_python', { code: PROCESS })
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
    expect(await call('unreal_python', { code: PROCESS })).toBe(editor)
    const signpost = join(composition.work, 'walker/Content', `${/\/Game\/(__ExternalActors__\/[\w/]+)/u.exec(edited)![1]!}.uasset`)
    await rm(signpost)
    const next = await call('unreal_edit', {
      calls: [
        { tool: 'LevelToolset.LoadLevel', args: { levelPath: LEVEL } },
        { tool: 'LevelToolset.AddToSceneFromAsset', args: { assetPath: '/Engine/BasicShapes/Cube', name: 'Milestone', xform: { translation: { x: 600, y: 0, z: 200 } } } },
      ],
    })
    expect(next).not.toContain('failed')
    expect(next).toContain('/Game/__ExternalActors__/ThirdPerson/Lvl_ThirdPerson/')
    await expect(access(signpost)).rejects.toThrow('ENOENT')
    expect(await call('unreal_python', {
      code: 'actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()\nsorted(a.get_actor_label() for a in actors if a.get_actor_label() in ("Signpost", "Milestone"))',
    })).toContain('["Milestone"]')
    expect(await call('unreal_python', { code: PROCESS })).not.toBe(editor)

    expect(await call('unreal_stop', { editor: true })).toBe('Stopped the game and the editor.')
  })

  it('compiles a C++ game, streams it, reports errors in its code, and packages it', async () => {
    await call('unreal_project', { name: 'Coded', template: 'third_person', project: 'coded', cpp: true })
    const file = join(composition.work, 'coded/Source/Coded/CodedCharacter.cpp')
    const code = await readFile(file, 'utf8') + COMMANDS
    await writeFile(file, code)
    const { ctx, agent } = composition
    // Without the layer that a Mac's app shows, a window gets encoded frames, as every window on Windows does.
    expect(await call('unreal_run', { project: 'coded', args: ['-WasdNoLayer'] })).toContain('Coded runs in Unreal Engine 5.9')
    const run = ctx.godot.session(agent).run!
    const answered = await call('unreal_play', { project: 'coded', steps: [{ label: 'answer', console: 'coded.Answer' }, { label: 'ring', console: 'coded.Ring' }] })
    expect(answered).toContain('"42"')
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
