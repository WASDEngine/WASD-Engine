"""The driver of an animation's loop: the frames of one clip of a ``.glb`` file, side by side in one picture.

It runs inside Blender in a process of its own once an agent exported the file (``src/animation-exports.ts``) and gets
one argument after ``--``: the absolute path of a spec JSON, ``{"glb", "clips", "loop", "timing", "edge", "frames"}``.
It shows the clip that moves the most among ``clips``, the names of those that were made here, and of a long clip the
part in which the most moves. It writes the WebP file ``loop``, whose frames are ``edge`` pixels wide and high, at most
``frames`` of them, the earliest on the left, and the JSON file ``timing``, ``{"seconds"}``, the time from the first to
the last. The last frame shows the end of what the loop shows, which in a clip that repeats looks like the first. Each
shows the model from the front left in the light of a model's picture, with nothing behind it, and a file without a mesh
shows its bones instead. A file that shows neither, or that Blender cannot import, fails with an exception."""

import json
import os
import sys
import time

MOMENTS = (0.125, 0.375, 0.625, 0.875)
"""The moments of a clip, as parts of its length, that are compared to tell how much it moves."""

COMPARED = 16
"""The most clips, the longest first, that are compared by how much they move."""

LONGEST = 3.0
"""The most seconds of a clip that the loop shows."""

STEPS = 4
"""The moments a second at which the part of a long clip is looked for in which the most moves."""

MOST_STEPS = 120
"""The most moments at which it is looked for."""

RATE = 20
"""The most frames of a second of the clip."""

FEWEST = 6
"""The fewest frames of a loop that lasts for more, on a computer that takes long for each."""

PATIENCE = 120.0
"""The seconds that the frames may take, as the second one tells it, before the loop gets fewer of them. The first also
sets the renderer up."""

SAMPLES = 8
"""Samples of a frame, half those of a model's picture: a frame is small, and shows for a moment."""

FAR = 4.0
"""How many times its own size the room may be in which a model moves before the frames follow it, instead of all showing
that room: a model that jumps or bounces is seen doing so, and one that flies away stays large."""

EVENED = 0.3
"""The seconds on either side over which the way of what the frames follow is evened out."""

BONE = 0.09
"""Half the width of a drawn bone, as a part of its length."""


def _library():
    """Put the wasd_model package on sys.path: the folder named by WASD_MODEL_LIBRARY, else this file's folder."""
    for folder in (os.path.dirname(os.path.abspath(__file__)), os.environ.get('WASD_MODEL_LIBRARY')):
        if folder and os.path.isdir(folder):
            sys.path.insert(0, folder)


def _animated():
    """Everything the importer gave an animation: objects, and shape keys for morph targets."""
    import bpy
    return [owner for owner in (*bpy.data.objects, *bpy.data.shape_keys) if owner.animation_data is not None]


def _clips():
    """The first and the last frame of each clip, by name. The importer keeps a clip as a track of its name on
    everything that the clip moves."""
    found = {}
    for owner in _animated():
        for track in owner.animation_data.nla_tracks:
            for strip in track.strips:
                start, end = found.get(track.name, (strip.frame_start, strip.frame_end))
                found[track.name] = min(start, strip.frame_start), max(end, strip.frame_end)
    return found


def _play(name):
    """Let the clip ``name`` move everything, and nothing else."""
    for owner in _animated():
        animation = owner.animation_data
        strip = next((track.strips[0] for track in animation.nla_tracks if track.name == name and track.strips), None)
        animation.action = strip.action if strip else None
        if strip and getattr(strip, 'action_slot', None) is not None:
            animation.action_slot = strip.action_slot


def _go(scene, frames, part):
    """Move the scene to a part of the clip whose first and last frame are ``frames``."""
    at = frames[0] + (frames[1] - frames[0]) * part
    scene.frame_set(int(at), subframe=at - int(at))


def _places(scene, frames, parts):
    """Where the joints and the corners of what the file holds are at each of ``parts`` of the clip that plays."""
    import numpy as np
    from mathutils import Vector
    places = []
    for part in parts:
        _go(scene, frames, part)
        there = []
        for item in scene.objects:
            if item.type == 'ARMATURE':
                points = [point for bone in item.pose.bones for point in (bone.head, bone.tail)]
            else:
                points = [Vector(corner) for corner in item.bound_box]
            there += [item.matrix_world @ point for point in points]
        places.append(np.array(there).reshape(-1, 3))
    return np.array(places)


def _movement(scene, name, frames):
    """How far the clip ``name`` moves the joints and the corners of what the file holds from their middle places."""
    import numpy as np
    _play(name)
    places = _places(scene, frames, MOMENTS)
    return float(np.linalg.norm(places - places.mean(axis=0), axis=2).sum())


def _liveliest(scene, frames, seconds):
    """The first and the last frame of the part of the clip that plays, ``seconds`` long, in which the most moves. What
    moves for a shorter time is in the middle of that part."""
    import numpy as np
    share = LONGEST / seconds
    steps = min(MOST_STEPS, round(seconds * STEPS))
    moved = np.linalg.norm(np.diff(_places(scene, frames, np.linspace(0, 1, steps + 1)), axis=0), axis=2).sum(axis=1)
    held = np.convolve(moved, np.ones(max(1, round(steps * share))), 'valid')
    most = np.flatnonzero(held >= 0.999 * held.max())
    start = min(float(most[len(most) // 2]) / steps, 1 - share)
    length = frames[1] - frames[0]
    return frames[0] + length * start, frames[0] + length * (start + share)


def _bones(armatures):
    """One mesh object that shows every bone of ``armatures`` in its present pose, as a long octahedron."""
    import bpy
    from mathutils import Vector
    corners, faces = [], []
    for armature in armatures:
        for bone in armature.pose.bones:
            head, tail = armature.matrix_world @ bone.head, armature.matrix_world @ bone.tail
            along = tail - head
            if along.length < 1e-6:
                continue
            side = along.cross(Vector((0, 0, 1)) if abs(along.normalized().z) < 0.9 else Vector((1, 0, 0))).normalized()
            other = along.cross(side).normalized()
            wide, thick = head + along * 0.15, along.length * BONE
            at = len(corners)
            ring = [wide + side * thick, wide + other * thick, wide - side * thick, wide - other * thick]
            corners += [head, *ring, tail]
            faces += [(at + end, at + 1 + k, at + 1 + (k + 1) % 4) for end in (0, 5) for k in range(4)]
    mesh = bpy.data.meshes.new('wasd_bones')
    mesh.from_pydata(corners, [], faces)
    mesh.validate()
    return bpy.data.objects.new('wasd_bones', mesh)


def _bounds(objects):
    """The box around ``objects`` as their armatures and shape keys move them at this moment."""
    import bpy
    import numpy as np
    graph = bpy.context.evaluated_depsgraph_get()
    low, high = np.full(3, np.inf), np.full(3, -np.inf)
    for item in objects:
        moved = item.evaluated_get(graph)
        mesh = moved.to_mesh()
        points = np.empty(len(mesh.vertices) * 3)
        mesh.vertices.foreach_get('co', points)
        matrix = np.array(moved.matrix_world)
        points = points.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
        moved.to_mesh_clear()
        if len(points):
            low, high = np.minimum(low, points.min(axis=0)), np.maximum(high, points.max(axis=0))
    if not np.isfinite(low).all() or not np.isfinite(high).all():
        raise ValueError('the file shows nothing')
    return low, high


def _frames(boxes, seconds):
    """The box that each frame shows: one around all of ``boxes``, or, for a model that moves far in the ``seconds`` of
    the loop, one of the same size for each frame, which goes along with the model. Its way is evened out over a moment,
    so that the model's steps and swings show instead of shaking what is seen."""
    import numpy as np
    low, high = np.min([box[0] for box in boxes], axis=0), np.max([box[1] for box in boxes], axis=0)
    sizes = np.array([box[1] - box[0] for box in boxes])
    if (high - low).max() <= FAR * sizes.max():
        return [(low, high)] * len(boxes)
    times = np.linspace(0, seconds, len(boxes))
    middles = np.array([(box[0] + box[1]) / 2 for box in boxes])
    way = []
    for now in times:
        # The parabola that fits the middles best around this moment, which follows a model exactly that keeps its speed
        # or gains speed evenly.
        near = np.exp(-((times - now) / EVENED) ** 2)[:, None]
        powers = np.stack([np.ones(len(times)), times - now, (times - now) ** 2], axis=1)
        way.append(np.linalg.lstsq(powers * near, middles * near, rcond=None)[0][0])
    half = np.max([np.maximum(box[1] - at, at - box[0]) for box, at in zip(boxes, way)], axis=0)
    return [(at - half, at + half) for at in way]


def loop(spec):
    """Render the loop that ``spec`` describes."""
    import bpy
    import numpy as np
    from wasd_model import sheet
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=spec['glb'])
    scene, edge = bpy.context.scene, int(spec['edge'])
    clips = _clips()
    if not clips:
        raise ValueError('the file holds no animation')
    names = sorted([name for name in clips if name in spec['clips']] or clips, key=lambda n: clips[n][0] - clips[n][1])
    shown = names[0]
    if len(names) > 1:
        shown = max(names[:COMPARED], key=lambda name: _movement(scene, name, clips[name]))
    _play(shown)
    frames = clips[shown]
    seconds = (frames[1] - frames[0]) * scene.render.fps_base / scene.render.fps
    if seconds > LONGEST:
        frames, seconds = _liveliest(scene, frames, seconds), LONGEST
    meshes = [item for item in scene.objects if item.type == 'MESH' and item.visible_get()]
    for item in [item for item in meshes if item.name.split('.')[0].endswith(('-colonly', '-convcolonly'))]:
        item.hide_render = True
        meshes.remove(item)
    armatures = [item for item in scene.objects if item.type == 'ARMATURE']

    def stand(part):
        """What the loop shows of the scene at a part of its time."""
        _go(scene, frames, part)
        if meshes:
            return meshes
        bones = _bones(armatures)
        scene.collection.objects.link(bones)
        bpy.context.view_layer.update()
        return [bones]

    def leave(there):
        if there is not meshes:
            bpy.data.objects.remove(there[0], do_unlink=True)

    def framed(count):
        """``count`` moments of the loop, from its start to its end, and the box that each shows."""
        parts, boxes = np.linspace(0, 1, count), []
        for part in parts:
            there = stand(part)
            boxes.append(_bounds(there))
            leave(there)
        return list(zip(parts, _frames(boxes, seconds)))

    sheet._setup(scene, SAMPLES)
    sheet._studio(scene)
    scene.render.film_transparent = True
    # What does not change from one frame to the next, such as the textures, stays in the renderer.
    scene.render.use_persistent_data = True
    rig = sheet.Rig(scene)

    def view(part, box):
        there = stand(part)
        rig.aim(*box, sheet.FRONT_LEFT, edge, edge)
        seen = rig.render()
        leave(there)
        return seen

    try:
        count = max(2, min(int(spec['frames']), round(seconds * RATE) + 1))
        moments = framed(count)
        views = [view(*moments[0])]
        began = time.monotonic()
        views.append(view(*moments[1]))
        most = int(PATIENCE / (time.monotonic() - began))
        if most < count:
            moments, views = framed(max(min(FEWEST, count), most)), []
        views += [view(*moment) for moment in moments[len(views):]]
    finally:
        rig.remove()
    sheet.save_picture(np.concatenate(views, axis=1), spec['loop'])
    with open(spec['timing'], 'w', encoding='utf-8') as file:
        json.dump({'seconds': seconds}, file)


if __name__ == '__main__':
    _library()
    with open(sys.argv[sys.argv.index('--') + 1], encoding='utf-8') as file:
        loop(json.load(file))
