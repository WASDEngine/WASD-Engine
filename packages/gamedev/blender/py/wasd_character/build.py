"""Build a character from its sheets: the solid, its triangles, its painted skin, and its skeleton, then the GLB file,
the settings that a Godot project imports it with, and a picture of it."""

import json
import os
import struct
import time

import numpy as np

from . import skeleton
from .carve import PARTS, Figure, Volume, cloth, surface, without_crumbs
from .drawings import check_body, read_drawings
from .field import bleed
from .mesh import arrays, beside, modified, new_mesh, new_object, normals, spread, thin, unit
from .skin import Skin, cover, filled, pack, patches

LINING = 1.5
"""Cells from the outside of a cape to its lining."""


class Quality:
    """How fine a character is: how many triangles its hands, its head, the rest of its body, a cape, and a tail are
    thinned to, and the edges of its color and of its normal texture."""

    def __init__(self, hands, head, rest, cape, tail, color, normal):
        self.triangles = {'hands': hands, 'head': head, 'rest': rest, 'cape': cape, 'tail': tail}
        self.color, self.normal = color, normal


QUALITIES = {
    'crowd': Quality(hands=600, head=900, rest=1600, cape=300, tail=150, color=1024, normal=512),
    'game': Quality(hands=5600, head=6000, rest=12500, cape=2400, tail=1200, color=2048, normal=1024),
}
"""By the names that ``game_create_human`` gives them."""


class Character:
    """A character in the scene: a mesh ``body`` and its skeleton ``rig``, ``height`` meters tall, looking to -Y."""

    def __init__(self, name, views, height, quality):
        self.name, self.height = name, height
        self.figure = Figure(views)
        self.volume = Volume(self.figure)
        self.scale = height / self.figure.rows
        cells, faces = without_crumbs(*surface(self.volume.field))
        self.body = new_object(name, self._meters(cells), faces)
        modified(self.body, 'SMOOTH', factor=0.5, iterations=4)
        self._thin(quality.triangles)
        self.cape = None
        """Which of the mesh's points are the outside of a cape, and which its lining, in the same order."""
        if self.figure.cape:
            self._wear_cape(quality.triangles['cape'])
        self._skin(views, quality)
        self._rig()

    def _meters(self, cells):
        """Points in meters from points in cells of the carved solid."""
        return np.stack([cells[:, 1] + 0.5 - self.figure.columns / 2, -(self.volume.low + cells[:, 2] + 0.5),
                         self.figure.rows - cells[:, 0] - 0.5], 1) * self.scale

    def _cells(self, points):
        """Points in cells of the carved solid from points in meters."""
        x, y, z = (points / self.scale).T
        return np.stack([self.figure.rows - z - 0.5, x - 0.5 + self.figure.columns / 2, -y - 0.5 - self.volume.low], 1)

    def _thin(self, budgets):
        points = arrays(self.body.data)[0]
        part = self.volume.part_at(self._cells(points))
        figure, across = self.figure, np.abs(points[:, 0]) / self.scale
        wrist = min(abs(arm.palm[1] + 0.5 - figure.columns / 2) - 1.3 * arm.radius for arm in figure.arms.values())
        shoulder = (figure.rows - figure.axis + 0.09 * figure.rows) * self.scale
        region = np.where(across > wrist, 1, np.where((points[:, 2] > shoulder) & (across < 1.4 * figure.pit), 2, 0))
        region = np.where(part > 0, 2 + part, region)
        thin(self.body, region, dict(enumerate(budgets[name] for name in ('rest', 'hands', 'head', *PARTS[1:]))))
        self.part = self.volume.part_at(self._cells(arrays(self.body.data)[0]))

    def _wear_cape(self, budget):
        """Put the cape on. Its lining is its outside once more, a little further in and with the same triangles, so
        that the two never cross."""
        import bpy
        cells, faces = without_crumbs(*cloth(self.figure.cape, self.volume.low))
        sheet = new_object('cape', self._meters(cells), faces)
        thin(sheet, np.zeros(len(cells)), {0: budget // 2})
        outside, faces, _ = arrays(sheet.data)
        bpy.data.meshes.remove(sheet.data)
        points, triangles, _ = arrays(self.body.data)
        points = self._tucked(points, triangles, outside, faces)
        within = np.ones(len(outside), bool)
        open_sides = beside(faces, len(outside)) < 0
        for i in range(3):
            within[faces[open_sides[:, i]][:, [i, (i + 1) % 3]]] = False
        lining = outside - np.outer(within * LINING * self.scale, (0, 1, 0)).astype(np.float32)
        first, second = len(points), len(points) + len(outside)
        bare = self.body.data
        self.body.data = new_mesh(self.name, np.concatenate([points, outside, lining]),
                                  np.concatenate([triangles, faces + first, faces[:, ::-1] + second]))
        bpy.data.meshes.remove(bare)
        self.body.data.name = self.name
        self.part = np.concatenate([self.part, np.full(2 * len(outside), PARTS.index('cape'), self.part.dtype)])
        self.cape = slice(first, second), slice(second, second + len(outside))

    def _tucked(self, points, triangles, outside, faces, least=1.5, most=6):
        """The body's points, of which those under a cape moved in where its back, now of fewer triangles, comes closer
        than ``least`` cells to the cape's outside or through it."""
        edge = self.figure.cape.edge
        size = max(edge.shape)
        under = np.zeros((size, size), bool)
        under[:edge.shape[0], :edge.shape[1]] = edge > 1
        behind = triangles[(normals(points, triangles)[1][:, 1] > 0.05) & (self.part[triangles].max(1) == 0)]
        heights = []
        for corners in (self._cells(outside)[faces], self._cells(points)[behind]):
            face, weight = cover((corners[..., [1, 0]] + 0.5) / size, size)
            under &= face >= 0
            heights.append((corners[face, :, 2] * weight).sum(-1))
        short = np.where(under, np.minimum(heights[0] + least - heights[1], most), 0)
        move = np.zeros(len(points), np.float32)
        np.maximum.at(move, behind[face[short > 0]], short[short > 0][:, None].astype(np.float32))
        return points - np.outer(move * self.scale, (0, 1, 0)).astype(np.float32)

    def _skin(self, views, quality):
        """Lay the surface out flat and paint its color and its fine relief, which become the textures."""
        mesh = self.body.data
        points, triangles, loops = arrays(mesh)
        self.cells = self._cells(points)
        part = self.part
        of_face = part[triangles].max(1)
        corners = pack(points, triangles, *patches(points, triangles, of_face, self.figure.pit * self.scale))
        layer = mesh.uv_layers.new(name='UV')
        flat = np.zeros((len(mesh.loops), 2), np.float32)
        flat[loops.ravel()] = corners.reshape(-1, 2)
        layer.data.foreach_set('uv', flat.ravel())
        broad = unit(spread(triangles, normals(points, triangles)[0], 14)).astype(np.float32)
        skin = Skin(self.figure, self.volume, views, self.height)
        skin.prepare(points, triangles, broad, part)
        own, hidden = skin.paint(points, broad, part, skin.seen, skin.gains)
        if self.cape and hidden[self.cape[1]].all():
            for values in (own, hidden):
                values[self.cape[1]] = values[self.cape[0]]
        own = filled(triangles, own, hidden)

        def texels(size):
            """The covered texels of a texture, and a function that gives a value at the mesh's points to them."""
            face, weight = cover(corners, size)
            on = face >= 0
            face, weight = face[on], weight[on]

            def at(values, corner=triangles):
                shape = -1, *[1] * (values.ndim - 1)
                return sum(values[corner[face, i]] * weight[:, i].reshape(shape) for i in range(3))

            return on, face, at

        on, face, at = texels(quality.color)
        color, hidden = skin.paint(at(points), unit(at(broad)), of_face[face], at(skin.seen), at(skin.gains))
        color[hidden] = at(own)[hidden]
        self.color = _spread_out(color, on)
        on, face, at = texels(quality.normal)
        lean = skin.lean(at(points), unit(at(broad)), of_face[face], at(skin.seen))
        self.normal = _spread_out(_tangent(mesh, loops, at, lean), on)
        self.normal = unit(self.normal) * 0.5 + 0.5

    def _rig(self):
        joints = skeleton.Joints(self.figure, self.scale)
        points = joints.turn_hands(arrays(self.body.data)[0], self.part == 0)
        self.body.data.vertices.foreach_set('co', points.astype(np.float32).ravel())
        self.body.data.update()
        self.rig = skeleton.armature(joints, self.height)
        places = self.cells[:, [0, 2]] + (0, self.volume.low + 0.5)
        self.lost = skeleton.bind(self.body, self.rig, joints, self.part, places, self.cape)
        self.points = skeleton.straighten(self.body, self.rig)
        self.joints = joints

    def dress(self, folder, drawing):
        """Save the textures in a folder and give the body its material. The color keeps the label of the drawing that
        it was painted from. Returns the files."""
        import bpy
        from wasd_model.sheet import save_picture
        files = [os.path.join(folder, f'{self.name}_color.jpg'), os.path.join(folder, f'{self.name}_normal.png')]
        for path, values in zip(files, (self.color, self.normal)):
            save_picture(np.dstack([values, np.ones(values.shape[:2], np.float32)]), path)
        _label(files[0], drawing)
        material = bpy.data.materials.new(self.name)
        nodes, links = material.node_tree.nodes, material.node_tree.links
        surface_node = next(node for node in nodes if node.type == 'BSDF_PRINCIPLED')
        surface_node.inputs['Roughness'].default_value = 0.8
        color, normal = (nodes.new('ShaderNodeTexImage') for _ in files)
        color.image, normal.image = (bpy.data.images.load(path) for path in files)
        for node, kind in ((color, 'color'), (normal, 'normal')):
            node.image.name = f'{self.name}_{kind}'
        normal.image.colorspace_settings.name = 'Non-Color'
        bend = nodes.new('ShaderNodeNormalMap')
        bend.uv_map = 'UV'
        links.new(color.outputs['Color'], surface_node.inputs['Base Color'])
        links.new(normal.outputs['Color'], bend.inputs['Color'])
        links.new(bend.outputs['Normal'], surface_node.inputs['Normal'])
        self.body.data.materials.clear()
        self.body.data.materials.append(material)
        return files

    def export(self, path):
        """Write the GLB file."""
        import bpy
        bpy.ops.object.select_all(action='DESELECT')
        self.body.select_set(True)
        self.rig.select_set(True)
        bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True,
                                  export_apply=False, export_animations=False, export_skins=True,
                                  export_def_bones=False, export_image_format='AUTO')


def _label(path, drawing):
    """Give a JPEG file the XMP metadata of a drawing, in which image models say that AI made it."""
    with open(drawing, 'rb') as f:
        data = f.read()
    start, end = data.find(b'<x:xmpmeta'), data.find(b'</x:xmpmeta>')
    if not 0 <= start < end:
        return
    label = b'http://ns.adobe.com/xap/1.0/\0' + data[start:end + len(b'</x:xmpmeta>')]
    if len(label) > 0xfffd:
        return
    with open(path, 'rb') as f:
        data = f.read()
    # The start of the file, and the JFIF segment that has to follow it.
    at = 4 + struct.unpack('>H', data[4:6])[0] if data[2:4] == b'\xff\xe0' else 2
    with open(path, 'wb') as f:
        f.write(data[:at] + b'\xff\xe1' + struct.pack('>H', len(label) + 2) + label + data[at:])


def _spread_out(values, on):
    """A texture from the values of its covered texels, which go on past the patches' edges."""
    out = np.zeros((*on.shape, 3), np.float32)
    out[on] = values
    return bleed(out, on.astype(np.float32))


def _tangent(mesh, loops, at, lean):
    """Normals in the mesh's tangent space at the texels of ``at`` after the surface leans."""
    mesh.calc_tangents()
    fields = {}
    for name, width in (('normal', 3), ('tangent', 3), ('bitangent_sign', 1)):
        fields[name] = np.empty(len(mesh.loops) * width, np.float32)
        mesh.loops.foreach_get(name, fields[name])
    normal = unit(at(fields['normal'].reshape(-1, 3), loops))
    tangent = at(fields['tangent'].reshape(-1, 3), loops)
    sign = np.sign(at(fields['bitangent_sign'], loops))[:, None]
    mesh.free_tangents()
    tangent = unit(tangent - normal * (tangent * normal).sum(1, keepdims=True))
    across = np.cross(normal, tangent) * sign
    wanted = unit(normal - lean)
    out = np.stack([(wanted * axis).sum(1) for axis in (tangent, across, normal)], 1)
    out[:, 2] = np.maximum(out[:, 2], 0.15)
    return unit(out)


POSES = (
    (('upperarm_l', 'Y', 68), ('upperarm_r', 'Y', -68), ('lowerarm_l', 'X', -25), ('lowerarm_r', 'X', -25),
     ('thigh_l', 'X', -28), ('calf_l', 'X', 18), ('thigh_r', 'X', 22), ('calf_r', 'X', 30), ('spine_02', 'Z', 8)),
    (('upperarm_l', 'Z', -75), ('lowerarm_l', 'Z', -20), ('upperarm_r', 'Y', 35), ('lowerarm_r', 'Y', 70),
     ('thigh_l', 'X', -45), ('calf_l', 'X', 50), ('thigh_r', 'X', 18), ('calf_r', 'X', 8), ('spine_02', 'Z', -18),
     *((f'{finger}_0{i}_r', 'Y', 50) for finger in skeleton.FINGERS for i in (1, 2, 3))),
)
"""A step and a blow: turns of bones about axes of the world, in degrees."""


def picture(character, path, edge=384):
    """A picture of the character: at rest from the front, from its left, and from the back, its face, and two poses
    from in front and from behind."""
    import bpy
    from wasd_model.sheet import Rig, save_picture, studio
    scene = bpy.context.scene
    studio(scene)
    camera = Rig(scene)
    character.rig.hide_render = True
    low, high = character.points.min(0), character.points.max(0)
    head = np.array(character.rig.data.bones['head'].head_local)
    face_low = np.array([head[0], low[1], head[2] - 0.02 * character.height])
    face_half = (high[2] - face_low[2]) / 2
    face = (face_low + (-face_half * 1.1, 0, 0), face_low + (face_half * 1.1, high[1] - low[1], 2 * face_half))
    front, ahead, side, behind = (0, -1, 0.05), (0.75, -1, 0.25), (1, 0, 0.05), (-0.75, 1, 0.3)
    rows = []
    for pose, shots in ((None, ((front, None), (side, None), ((0, 1, 0.05), None), ((0.35, -1, 0.05), face))),
                        (POSES, (ahead, behind))):
        row = []
        for turns in pose or (None,):
            if turns:
                for bone in character.rig.pose.bones:
                    bone.matrix_basis.identity()
                for name, axis, degrees in turns:
                    skeleton.turn(character.rig, name, axis, degrees)
                bpy.context.view_layer.update()
            for shot in shots:
                direction, box = (shot, None) if turns else shot
                camera.aim(*(box or (low, high)), direction, edge, edge)
                row.append(camera.render())
        rows.append(np.concatenate(row, 1))
    for bone in character.rig.pose.bones:
        bone.matrix_basis.identity()
    camera.remove()
    save_picture(np.concatenate(rows[::-1], 0), path)


PROFILE = {
    'Root': 'Root', 'Hips': 'pelvis', 'Spine': 'spine_01', 'Chest': 'spine_02', 'UpperChest': 'spine_03',
    'Neck': 'neck_01', 'Head': 'head',
    **{f'{side}{name}': f'{bone}_{end}' for side, end in (('Left', 'l'), ('Right', 'r')) for name, bone in (
        ('Shoulder', 'clavicle'), ('UpperArm', 'upperarm'), ('LowerArm', 'lowerarm'), ('Hand', 'hand'),
        *((f'{finger}{joint}', f'{bone}_0{i}') for finger, bone in (
            ('Thumb', 'thumb'), ('Index', 'index'), ('Middle', 'middle'), ('Ring', 'ring'), ('Little', 'pinky'))
          for i, joint in enumerate(('Metacarpal', 'Proximal', 'Distal') if finger == 'Thumb' else
                                    ('Proximal', 'Intermediate', 'Distal'), 1)),
        ('UpperLeg', 'thigh'), ('LowerLeg', 'calf'), ('Foot', 'foot'), ('Toes', 'ball'))},
}
"""The bones of Godot's SkeletonProfileHumanoid and their names here."""


def godot_settings(character, folder, resource):
    """Write what a Godot project imports the character with, so that its skeleton has the profile's bones from the
    first import on: the import settings beside the GLB and the bone map that they name. ``resource`` is the GLB's
    res:// path without its ending."""
    bones = character.rig.data.bones
    map_path, settings = (os.path.join(folder, f'{character.name}{end}') for end in ('.bone_map.tres', '.glb.import'))
    lines = [f'bone_map/{name} = &"{bone if bone in bones else ""}"' for name, bone in PROFILE.items()]
    with open(map_path, 'w', encoding='utf-8') as f:
        f.write('[gd_resource type="BoneMap" format=3]\n\n'
                '[sub_resource type="SkeletonProfileHumanoid" id="SkeletonProfileHumanoid_wasd"]\n\n'
                '[resource]\nprofile = SubResource("SkeletonProfileHumanoid_wasd")\n' + '\n'.join(lines) + '\n')
    options = {
        'retarget/bone_map': f'Resource("{resource}.bone_map.tres")',
        'retarget/bone_renamer/rename_bones': 'true',
        'retarget/bone_renamer/unique_node/make_unique': 'true',
        'retarget/bone_renamer/unique_node/skeleton_name': '"GeneralSkeleton"',
        'retarget/rest_fixer/fix_silhouette/enable': 'true',
    }
    with open(settings, 'w', encoding='utf-8') as f:
        f.write('[remap]\n\nimporter="scene"\n\n[params]\n\ngltf/embedded_image_handling=2\n'
                '_subresources={\n"nodes": {\n"PATH:Armature/Skeleton3D": {\n'
                + ',\n'.join(f'"{key}": {value}' for key, value in options.items()) + '\n}\n}\n}\n')


def check(spec):
    """Look at the ``body`` sheet of a spec alone. Returns ``{'problems': {...}}`` with the reason to draw it again, or
    with none."""
    reason = check_body(spec['sheets']['body'], 'body' in spec['redraw'])
    return {'problems': {} if reason is None else {'body': reason}}


def build(spec, folder):
    """Build the character of a spec into ``folder`` and return its report. Raises ``drawings.DrawingProblems`` when
    sheets have to be drawn again.

    The spec has the character's ``name``, its ``height`` in meters, its ``quality``, the files of its ``sheets`` by
    their names, and the names of those that can be drawn again as ``redraw``. ``resource``, the res:// path of the GLB
    without its ending, asks for the settings of a Godot project, and ``blend`` for a .blend file at that path."""
    import bpy
    started = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    views, left_out = read_drawings(spec['sheets'], spec['redraw'])
    character = Character(spec['name'], views, float(spec['height']), QUALITIES[spec['quality']])
    textures = character.dress(folder, spec['sheets']['body'])
    glb = os.path.join(folder, f"{spec['name']}.glb")
    character.export(glb)
    if spec.get('resource'):
        godot_settings(character, folder, spec['resource'])
    picture(character, os.path.join(folder, 'picture.jpg'))
    if spec.get('blend'):
        for image in bpy.data.images:
            if image.filepath:
                image.pack()
        bpy.ops.wm.save_as_mainfile(filepath=spec['blend'], compress=True, copy=True)
    for path in textures:
        os.remove(path)
    size = character.points.max(0) - character.points.min(0)
    measured, bones = character.joints.notes, [bone.name for bone in character.rig.data.bones]
    return {
        'problems': {},
        'left_out': left_out,
        'size': [round(float(value), 3) for value in size],
        'triangles': len(character.body.data.polygons),
        'bones': len(bones),
        'fingers': measured['fingers'],
        'legs': measured['legs'],
        'parts': [part for part, chain in skeleton.CHAINS.items() if chain[0] in bones],
        'apart': character.figure.apart,
        'unreached': round(character.lost, 4),
        'bytes': os.path.getsize(glb),
        'textures': [len(character.color), len(character.normal)],
        'blender': bpy.app.version_string,
        'seconds': round(time.time() - started, 1),
    }


def write_json(path, data):
    """Write a JSON file in one step."""
    part = f'{path}.part'
    with open(part, 'w', encoding='utf-8') as f:
        json.dump(data, f, allow_nan=False)
    os.replace(part, path)
