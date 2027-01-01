"""Renders loops with ``py/wasd_animation_loop.py`` for ``test_wasd_animation_loop.py``, inside the Blender runtime, all
in one process. It gets an empty folder and the driver's path, and writes ``loops.json`` into the folder: for each loop
by its name, the seconds that the driver wrote and, for each frame, the box around what it shows as parts of its width
and height from its upper left corner, ``[left, top, right, bottom]``, or None for an empty one; or the driver's
error."""

import json
import math
import os
import runpy
import sys

import bpy
import numpy as np

FOLDER, DRIVER = sys.argv[1:]
EDGE = 64
FPS = 24


def cube(name, size=1.0):
    bpy.ops.mesh.primitive_cube_add(size=size)
    item = bpy.context.object
    item.name = name
    return item


def clip(item, name, keys, path='location'):
    """Give ``item`` a clip in which ``path`` goes from one to the next of ``keys``, pairs of a second and a value."""
    animation = item.id_data.animation_data_create()
    if animation.action:
        track = animation.nla_tracks.new()
        track.name = animation.action.name
        track.strips.new(track.name, 1, animation.action)
    animation.action = bpy.data.actions.new(name)
    for second, value in keys:
        setattr(item, path, value)
        item.keyframe_insert(path, frame=1 + second * FPS)


def hero():
    """A box that nods in one clip and jumps in another, with a floor that only a game's collisions use."""
    item = cube('Hero')
    clip(item, 'Nod', [(0, (0, 0, 0)), (1, (0, 0, 0.1)), (2, (0, 0, 0))])
    clip(item, 'Jump', [(0, (0, 0, 0)), (0.5, (0, 0, 2)), (1, (0, 0, 0))])
    cube('Floor-colonly', 20)


def door():
    """A box that rises for a second and stays there."""
    clip(cube('Door'), 'Open', [(0, (0, 0, 0)), (1, (0, 0, 2))])


def lift():
    """A box that rests for most of ten seconds and moves up and down in between."""
    clip(cube('Lift'), 'Ride', [(0, (0, 0, 0)), (6, (0, 0, 0)), (7, (0, 0, 2)), (8, (0, 0, 0)), (10, (0, 0, 0))])


def rocket():
    """A box that flies forty times its own height."""
    clip(cube('Rocket'), 'Fly', [(0, (0, 0, 0)), (2, (0, 0, 40))])


def bones():
    """Two bones without a mesh, of which the upper one bends."""
    data = bpy.data.armatures.new('Rig')
    rig = bpy.data.objects.new('Rig', data)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    lower, upper = data.edit_bones.new('lower'), data.edit_bones.new('upper')
    lower.head, lower.tail = (0, 0, 0), (0, 0, 1)
    upper.head, upper.tail, upper.parent = (0, 0, 1), (0, 0, 2), lower
    bpy.ops.object.mode_set(mode='POSE')
    bend = rig.pose.bones['upper']
    bend.rotation_mode = 'XYZ'
    clip(bend, 'Bend', [(0, (0, 0, 0)), (0.5, (0, 0, math.radians(80))), (1, (0, 0, 0))], 'rotation_euler')
    bpy.ops.object.mode_set(mode='OBJECT')


def statue():
    """A box without a clip."""
    cube('Statue')


def exported(build):
    path = os.path.join(FOLDER, build.__name__ + '.glb')
    if not os.path.exists(path):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        build()
        bpy.ops.export_scene.gltf(filepath=path)
    return path


def shown(path):
    """The box around what each frame of the strip at ``path`` shows."""
    image = bpy.data.images.load(path)
    width, height = image.size
    pixels = np.empty(width * height * 4, np.float32)
    image.pixels.foreach_get(pixels)
    solid = np.flipud(pixels.reshape(height, width, 4)[..., 3]) > 0.5
    assert (height, width % height) == (EDGE, 0), image.size[:]
    boxes = []
    for frame in np.split(solid, width // height, axis=1):
        down, across = np.flatnonzero(frame.any(axis=1)), np.flatnonzero(frame.any(axis=0))
        box = (across[0], down[0], across[-1] + 1, down[-1] + 1) if len(down) else ()
        boxes.append([round(float(side) / EDGE, 3) for side in box] or None)
    return boxes


def rendered(name, build, clips, frames=36, patience=None):
    driver = runpy.run_path(DRIVER)
    if patience is not None:
        driver['loop'].__globals__['PATIENCE'] = patience
    spec = {'glb': exported(build), 'clips': clips, 'edge': EDGE, 'frames': frames,
            'loop': os.path.join(FOLDER, name + '.webp'), 'timing': os.path.join(FOLDER, name + '.json')}
    try:
        driver['loop'](spec)
    except Exception as error:
        return {'error': f'{type(error).__name__}: {error}', 'files': [os.path.exists(spec[key]) for key in ('loop', 'timing')]}
    with open(spec['timing'], encoding='utf-8') as file:
        return {**json.load(file), 'frames': shown(spec['loop'])}


if __name__ == '__main__':
    sys.path.insert(0, os.path.dirname(DRIVER))
    LOOPS = {
        'liveliest': rendered('liveliest', hero, ['Nod', 'Jump']),
        'made here': rendered('made here', hero, ['Nod'], frames=5),
        'one way': rendered('one way', door, ['Open'], frames=5),
        'long': rendered('long', lift, ['Ride'], frames=13),
        'far': rendered('far', rocket, ['Fly'], frames=9),
        'bones': rendered('bones', bones, ['Bend'], frames=5),
        'slow': rendered('slow', door, ['Open'], patience=0),
        'still': rendered('still', statue, []),
    }
    with open(os.path.join(FOLDER, 'loops.json'), 'w', encoding='utf-8') as file:
        json.dump(LOOPS, file)
