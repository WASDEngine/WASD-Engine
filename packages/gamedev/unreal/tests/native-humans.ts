/** Character tests shared by the suites of an installed build and of a release under test, with Epic services off. */
import { access, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import type { Composition } from './composition.ts'

const humanGlb = process.env.WASD_UNREAL_HUMAN_GLB ?? ''

/**
 * The folder of the cases that make people, below the working directory. Their projects lie a folder deeper than the others,
 * since a call that names no project takes the nearest one, which has to be the case's own.
 */
const PEOPLE = 'people'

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
export function returned(answer: string): unknown {
  return JSON.parse(/^Value: (.+)$/mu.exec(answer)?.[1] ?? 'null')
}

/** The packages that a call saved. */
export function savedPackages(answer: string): string[] {
  return /^Saved (.+)\.$/mu.exec(answer)?.[1]?.split(', ') ?? []
}

/**
 * Register the native tests for an Unreal-exported MakeHuman GLB and a local Creator preset.
 * @param current - the running suite's composition, available after setup.
 * @param call - call a tool and check that it succeeded.
 * @param startMs - time allowed for one cold Unreal start.
 */
export function nativeHumans(
  current: () => Composition,
  call: (name: string, args: Record<string, unknown>) => Promise<string>,
  startMs: number,
): void {
  it.skipIf(humanGlb === '')('imports the meshes of a MakeHuman person as one, also after a try that failed, and drives its face after restarting Unreal', async () => {
    const composition = current()
    expect(composition.ctx.gameEngines.usesMetaHumanCloud()).toBe(false)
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
  }, 2 * startMs)

  it.skipIf(process.env.WASD_UNREAL_TEST_CREATOR !== 'stock')('declines a stock preset without modifying the project', async () => {
    const composition = current()
    expect(composition.ctx.gameEngines.usesMetaHumanCloud()).toBe(false)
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
    const composition = current()
    expect(composition.ctx.gameEngines.usesMetaHumanCloud()).toBe(false)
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
  }, 2 * startMs + 45 * 60_000)
}
