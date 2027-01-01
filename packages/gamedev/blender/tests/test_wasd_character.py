"""``py/wasd_character/`` in the Blender runtime, on sheets of a figure made of balls (``fixtures/character_sheets.py``),
whose every view and depth is known: which drawings the reader refuses and why, that it lays drawings that differ a little
over each other, and that the finished character has the figure's size, joints, tail, and cape, moves with its bones, and
comes with the files that Godot imports it with. It runs only where the runtime is, in ``runtime/<platform>-<arch>/``
beside this folder or at the path in ``WASD_BLENDER_PYTHON``, and is skipped elsewhere:
``python3 -B -m unittest discover --start-directory packages/gamedev/blender/tests --pattern 'test_*.py'``."""

import glob
import json
import os
import shutil
import struct
import subprocess
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
LIBRARY = os.path.normpath(os.path.join(HERE, '..', 'py'))


def runtime():
    configured = os.environ.get('WASD_BLENDER_PYTHON')
    if configured:
        return configured if os.path.exists(configured) else None
    found = sorted(glob.glob(os.path.join(HERE, '..', 'runtime', '*', 'python', 'bin', 'python3.*')))
    found += sorted(glob.glob(os.path.join(HERE, '..', 'runtime', '*', 'python', 'python.exe')))
    found = [path for path in found if os.access(path, os.X_OK) and not path.endswith('-config')]
    return found[0] if found else None


PYTHON = runtime()


def at_once():
    """How many of the runs below, which take up to 3 GB each, the computer's memory holds: CI's Macs have 7 GB."""
    if not hasattr(os, 'sysconf'):
        return 1
    return max(1, os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES') // 4_000_000_000)


RESULT = 'wasd-character-result '
"""The start of the line on which a script below prints its result as JSON, among Blender's own output."""

START = r'''
import json
import os
import sys

library, fixtures, folder = sys.argv[1:]
sys.path[:0] = [library, fixtures]

import numpy as np

import character_sheets as drawn


def finish(result):
    print('wasd-character-result ' + json.dumps(result), flush=True)
'''
"""How each script begins: it gets the folder of the package, that of the drawn figure, and an empty one."""

READER = START + r'''
import bpy
from wasd_character import field, mesh
from wasd_character.drawings import DrawingProblems, check_body, read_drawings

front, back = (drawn.view(drawn.figure(), side, 660) for side in ('front', 'back'))


def sheet(*views, **places):
    return drawn.pair(*(np.dstack(view[:2]) for view in views), **places)


def looked(name, image, strict=True):
    return check_body(drawn.save(os.path.join(folder, name + '.png'), image), strict)


good = sheet(front, back)
fat = drawn.view(drawn.figure() + [(0, 0.45, 0, 0.24, drawn.RED, 'body')], 'back', 660)
down = [drawn.view(drawn.figure(arms='down'), side, 660) for side in ('front', 'back')]
green = good.copy()
green[..., :3] = green[..., :3] * green[..., 3:] + (1 - green[..., 3:]) * (0.1, 0.9, 0.1)
bodies = {
    'good': looked('good', good),
    'on a flat color': looked('flat-color', green[..., :3]),
    'one figure': looked('one', sheet(front, tuple(np.zeros_like(part) for part in back[:2]))),
    'touching': looked('touching', sheet(front, back, apart=0.21)),
    'sizes': looked('sizes', sheet(front, drawn.view(drawn.figure(), 'back', 520))),
    'cut off': looked('cut', good[:805]),
    'cut off, and the last': looked('cut', good[:805], strict=False),
    'arms down': looked('down', sheet(*down)),
    'two characters': looked('two', sheet(front, fat)),
}

sheets = drawn.sheets()
files = {name: drawn.save(os.path.join(folder, name + '.png'), image) for name, image in sheets.items()}
gray = np.repeat(sheets['body'][..., :3].mean(2, keepdims=True) * sheets['body'][..., 3:], 3, 2)
on = sheets['relief'].max(2, keepdims=True) > 0.1
others = {
    'flat': np.where(on, 0.6, 0) * np.ones(3), 'gray': gray, 'dark': np.where(on, 1.15 - sheets['relief'], 0),
    'outline': np.repeat(sheet(*down)[..., 3:], 3, 2) * 0.7,
}


def read(name, redraw, **changed):
    """Why sheets cannot be used, or the overlap of the views and which relief was left out."""
    try:
        views, left_out = read_drawings({**files, **changed}, redraw)
    except DrawingProblems as found:
        return found.reasons
    covers = [view.cover > 0.5 for view in views.values()]
    same = [float((a & b).sum() / (a | b).sum()) for a, b in (covers[:2], covers[2:])]
    return {'left out': left_out, 'overlap': same, 'relief': views['front'].relief is not None}


reliefs = {name: read(name, ['relief'], relief=drawn.save(os.path.join(folder, name + '.png'), image)) for name, image in others.items()}

# The back a little smaller, lower, and further out than the front, and both profiles looking the same way.
loose = drawn.pair(np.dstack(front[:2]), np.dstack(drawn.view(drawn.figure(), 'back', 636)[:2]), apart=0.243)
bare = [np.dstack(drawn.view(drawn.figure(arms='none'), side, 660)[:2]) for side in ('left', 'left')]
laid = read('loose', [], body=drawn.save(os.path.join(folder, 'loose.png'), loose),
            sides=drawn.save(os.path.join(folder, 'left.png'), drawn.pair(*bare)), relief=os.path.join(folder, 'flat.png'))

chance = np.random.default_rng(5)
mask = chance.random((23, 31)) > 0.3
there = np.argwhere(~mask)
exact = np.array([[np.hypot(*(there - (y, x)).T).min() if mask[y, x] else 0 for x in range(31)] for y in range(23)])
noise = chance.random((40, 60)).astype(np.float32)
snake = np.zeros((9, 9), bool)
snake[1, 1:8] = snake[1:8, 7] = snake[7, 3:8] = snake[3:8, 3] = True
snake[4, 5] = True
numbers, count = field.label(snake)
rows, columns = np.indices((40, 60))

# A solid with four sides and, on one of its edges, two triangles back to back.
folded = bpy.data.meshes.new('folded')
folded.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 1, 1)], [],
                   [(0, 2, 1), (0, 1, 3), (1, 2, 3), (2, 0, 3), (0, 1, 4), (1, 0, 4)])
ob = bpy.data.objects.new('folded', folded)
bpy.context.collection.objects.link(ob)
mesh.thin(ob, np.zeros(5), {0: 100})
finish({
    'unfolded': [*(len(part) for part in mesh.arrays(ob.data)[:2]), ob.data.name, ob.data.validate()],
    'bodies': bodies, 'reliefs': reliefs, 'laid': laid,
    'distance': float(np.abs(field.distance(mask) - exact).max()),
    'label': [count, int((numbers == numbers[1, 1]).sum()), int(numbers[0, 0]), bool(numbers[4, 5] != numbers[1, 1])],
    'resize': [float(abs(field.resize(noise, *shape).mean() - noise.mean())) for shape in ((20, 30), (13, 17))],
    'sample': float(np.abs(field.sample(noise, rows, columns) - noise).max()),
    'bleed': float(np.abs(field.bleed(np.full((40, 60, 3), 0.25, np.float32), (noise > 0.9).astype(np.float32)) - 0.25).max()),
})
'''

BUILDER = START + r'''
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from wasd_character import build as builder
from wasd_character.carve import PARTS
from wasd_character.mesh import arrays

made = []


class Kept(builder.Character):
    def __init__(self, *args):
        super().__init__(*args)
        made.append(self)
        self.repaired = self.body.data.copy().validate()


builder.Character = Kept
files = {name: drawn.save(os.path.join(folder, name + '.png'), image) for name, image in drawn.sheets(tail=True, cape=True).items()}
out = os.path.join(folder, 'out')
os.mkdir(out)
report = builder.build({
    'name': 'Ball', 'height': 2, 'quality': 'game', 'redraw': ['relief'], 'sheets': files,
    'resource': 'res://models/Ball', 'blend': os.path.join(folder, 'Ball.blend'),
}, out)

character = made[0]
joints = {name: [[float(x) / 2 for x in end] for end in (bone.head_local, bone.tail_local)]
          for name, bone in ((bone.name, bone) for bone in character.rig.data.bones)}
points, triangles, _ = arrays(character.body.data)
outside, lining = character.cape
part = np.asarray(character.part)
of_face = part[triangles].max(1)
tree = BVHTree.FromPolygons(points.tolist(), triangles.tolist())


def first_hits(direction):
    """Which part each ray hits first that runs along y through the middle of the cape, but for the slit that the tail
    comes out of."""
    hits = []
    for x in np.linspace(-0.2, 0.2, 21):
        for z in np.linspace(0.6, 1.45, 41):
            if abs(x) < 0.1 and 0.7 < z < 1:
                continue
            _, _, face, _ = tree.ray_cast(Vector((x, -5 * direction, z)), Vector((0, direction, 0)))
            hits.append(PARTS[of_face[face]] if face is not None else None)
    return {str(name): hits.count(name) for name in set(hits)}


weights = np.zeros((len(points), len(character.body.vertex_groups)))
for vertex in character.body.data.vertices:
    for group in vertex.groups:
        weights[vertex.index, group.group] = group.weight
names = [group.name for group in character.body.vertex_groups]
of_outside = [triangle for triangle in triangles.tolist() if all(outside.start <= i < outside.stop for i in triangle)]
of_lining = {tuple(sorted(i - lining.start + outside.start for i in triangle))
             for triangle in triangles.tolist() if all(lining.start <= i < lining.stop for i in triangle)}
finish({
    'report': report, 'files': sorted(os.listdir(out)), 'joints': joints, 'names': names, 'repaired': character.repaired,
    'sums': [float(weights.sum(1).min()), float(weights.sum(1).max())],
    'moved': {name: int((weights[:, i] > 0.3).sum()) for i, name in enumerate(names)},
    'wrong side': float(max(weights[points[:, 0] * sign > 0.2][:, [i for i, name in enumerate(names) if name.endswith(end)]].max()
                            for sign, end in ((1, '_r'), (-1, '_l')))),
    'cape': {
        'same triangles': sorted(tuple(sorted(triangle)) for triangle in of_outside) == sorted(of_lining),
        'same weights': float(np.abs(weights[outside] - weights[lining]).max()),
        'between': [float((points[outside] - points[lining])[:, 1].min()), float((points[outside] - points[lining])[:, 1].max())],
        'seen from behind': first_hits(-1), 'seen from the front': first_hits(1),
    },
    'feet': [float((points[points[:, 2] < 0.08][:, 1]).min()) / 2, float((points[points[:, 2] < 0.08][:, 1]).max()) / 2],
    'blend': os.path.getsize(os.path.join(folder, 'Ball.blend')),
})
'''

TRUNK = ('Root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head')


def glb(path):
    """The JSON part and the binary part of a GLB file."""
    with open(path, 'rb') as f:
        data = f.read()
    size = struct.unpack('<I', data[12:16])[0]
    return json.loads(data[20:20 + size]), data[28 + size:]


@unittest.skipUnless(PYTHON, 'the Blender runtime is not here')
class CharacterTest(unittest.TestCase):
    maxDiff = None

    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.mkdtemp(prefix='wasd-character-')
        folders = {name: os.path.join(cls.folder, name) for name in ('reader', 'builder', 'driver')}
        for folder in folders.values():
            os.mkdir(folder)
        fixtures = os.path.join(HERE, 'fixtures')
        # The driver builds the plain figure, without a relief, as its run_script does.
        sheets = START + r'''
for name, image in drawn.sheets().items():
    drawn.save(os.path.join(folder, name + '.png'), image)
'''
        subprocess.run([PYTHON, '-I', '-B', '-c', sheets, LIBRARY, fixtures, folders['driver']], check=True)
        cls.specs = {}
        for mode, body in (('check', 'relief'), ('build', 'body')):
            folder = os.path.join(folders['driver'], mode)
            os.mkdir(folder)
            cls.specs[mode] = os.path.join(folder, 'spec.json')
            files = {name: os.path.join(folders['driver'], f'{file}.png') for name, file in (('body', body), ('sides', 'sides'))}
            with open(cls.specs[mode], 'w', encoding='utf-8') as f:
                json.dump({'mode': mode, 'library': LIBRARY, 'name': 'Plain', 'height': 0.5, 'quality': 'crowd', 'redraw': ['body'],
                           'sheets': files}, f)
        driver = os.path.join(LIBRARY, 'wasd_make_character.py')
        commands = {
            'reader': ['-c', READER, LIBRARY, fixtures, folders['reader']],
            'builder': ['-c', BUILDER, LIBRARY, fixtures, folders['builder']],
            **{mode: [driver, '--', spec] for mode, spec in cls.specs.items()},
        }

        def run(command):
            return subprocess.run([PYTHON, '-I', '-B', *command], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                  timeout=600)

        with ThreadPoolExecutor(min(len(commands), at_once())) as pool:
            finished = dict(zip(commands, pool.map(run, commands.values())))
        cls.result = {}
        failed = []
        for name, process in finished.items():
            line = next((line for line in process.stdout.splitlines() if line.startswith(RESULT)), None)
            if process.returncode or line is None and name in ('reader', 'builder'):
                failed.append(f'{name}: {process.stdout[-4000:]}')
            elif line is not None:
                cls.result[name] = json.loads(line[len(RESULT):])
        if failed:
            raise AssertionError('\n'.join(failed))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.folder, ignore_errors=True)

    def close(self, found, wanted, by):
        self.assertEqual(len(found), len(wanted))
        for a, b in zip(found, wanted):
            self.assertAlmostEqual(a, b, delta=by)

    def test_says_why_a_first_sheet_cannot_be_used(self):
        self.assertEqual(self.result['reader']['bodies'], {
            'good': None,
            'on a flat color': None,
            'one figure': 'it does not show two figures side by side',
            'touching': 'its two figures touch each other',
            'sizes': 'its two figures have different sizes',
            'cut off': 'a figure is cut off at the edge',
            'cut off, and the last': None,
            'arms down': 'the arms are not stretched out to the sides',
            'two characters': 'the front and the back do not have the same outline',
        })

    def test_says_why_a_depth_drawing_cannot_be_used(self):
        self.assertEqual(self.result['reader']['reliefs'], {
            'flat': {'relief': 'it is flat'},
            'gray': {'relief': 'it is the drawing in gray, not its depth'},
            'dark': {'relief': 'its near parts are dark'},
            'outline': {'relief': 'its figures have another outline'},
        })

    def test_lays_drawings_that_differ_a_little_over_each_other_and_does_without_one_that_cannot_be_drawn_again(self):
        laid = self.result['reader']['laid']
        self.assertEqual((laid['left out'], laid['relief']), ({'relief': 'it is flat'}, False))
        self.assertGreater(min(laid['overlap']), 0.97)

    def test_measures_and_resamples_arrays(self):
        reader = self.result['reader']
        self.assertLess(reader['distance'], 1e-3)
        self.assertEqual(reader['label'], [2, 21, 0, True])
        self.assertLess(max(reader['resize']), 1e-3)
        self.assertEqual(reader['sample'], 0)
        self.assertLess(reader['bleed'], 1e-5)

    def test_takes_out_triangles_that_lie_back_to_back(self):
        self.assertEqual(self.result['reader']['unfolded'], [4, 4, 'folded', False])

    def test_builds_the_figure_in_its_size_with_every_finger_a_tail_and_a_cape(self):
        report = self.result['builder']['report']
        self.assertEqual({key: report[key] for key in ('problems', 'left_out', 'bones', 'fingers', 'legs', 'parts', 'apart', 'textures')}, {
            'problems': {}, 'left_out': {}, 'bones': 62, 'fingers': [5, 5], 'legs': 'measured', 'parts': ['tail', 'cape'], 'apart': False,
            'textures': [2048, 1024],
        })
        # Across the arms, from the toes to the tail's tip, and from the soles to the crown.
        self.close(report['size'], (2 * 1.074, 2 * (0.115 + 0.454), 2), 0.04)
        self.assertLess(report['triangles'], 29_000)
        self.assertLess(report['unreached'], 0.02)
        self.assertFalse(self.result['builder']['repaired'])
        self.assertGreater(self.result['builder']['blend'], 100_000)

    def test_puts_the_joints_where_the_figure_has_them(self):
        joints = self.result['builder']['joints']
        # The hips are over the origin, although the tail reaches far behind them.
        self.close(joints['pelvis'][0][:2], (0, 0), 1e-4)
        depth = joints['calf_l'][0][1]
        self.assertAlmostEqual(depth, 0, delta=0.01)
        for name, (x, height) in {'upperarm': (0.1, 0.775), 'hand': (0.41, 0.775), 'thigh': (0.066, 0.48), 'foot': (0.075, 0.06)}.items():
            for side, sign in (('l', 1), ('r', -1)):
                place = joints[f'{name}_{side}'][0]
                self.close((place[0] * sign, place[2], place[1]), (x, height, depth), 0.035)
        self.assertAlmostEqual(joints['head'][0][2], 0.84, delta=0.03)
        # The tail's bones follow it from the body to its tip.
        ends = [joints[f'tail_0{i}'][1] for i in range(1, 6)]
        self.close((ends[-1][1] - depth, ends[-1][2]), (0.44, 0.46), 0.02)
        for _, y, z in ends:
            self.assertLess(min(abs(z - height) for place, height in self.tail_places() if abs(place - (y - depth)) < 0.01), 0.015)
        hem = joints['cloth_cape_0_3'][1]
        self.assertAlmostEqual(hem[2], 0.185, delta=0.02)

    @staticmethod
    def tail_places():
        """Places along the figure's tail: how far behind the body, and how high."""
        places = ((0.06, 0.50), (0.2, 0.42), (0.33, 0.40), (0.44, 0.46))
        for (a, b), (c, d) in zip(places, places[1:]):
            for i in range(101):
                yield a + (c - a) * i / 100, b + (d - b) * i / 100

    def test_moves_every_point_with_its_bones_and_every_bone_some_points(self):
        result = self.result['builder']
        self.close(result['sums'], (1, 1), 1e-3)
        self.assertEqual({name for name, count in result['moved'].items() if count < 3}, set())
        self.assertLess(result['wrong side'], 0.02)
        # The toes point to the front, which is -Y in Blender.
        front, back = (abs(end - result['joints']['calf_l'][0][1]) for end in result['feet'])
        self.assertGreater(front, 2 * back)

    def test_gives_the_cape_two_sides_that_never_cross_and_hides_the_body_behind_it(self):
        cape = self.result['builder']['cape']
        self.assertTrue(cape['same triangles'])
        self.assertLess(cape['same weights'], 1e-6)
        self.assertGreaterEqual(cape['between'][0], -1e-6)
        self.assertLess(cape['between'][1], 0.02)
        self.assertEqual(set(cape['seen from behind']), {'cape'})
        front = cape['seen from the front']
        self.assertGreater(front['body'], 0.6 * sum(front.values()))

    def test_writes_a_file_that_godot_imports_with_the_bones_of_its_profile(self):
        result, folder = self.result['builder'], os.path.join(self.folder, 'builder', 'out')
        self.assertEqual(result['files'], ['Ball.bone_map.tres', 'Ball.glb', 'Ball.glb.import', 'picture.jpg'])
        model, data = glb(os.path.join(folder, 'Ball.glb'))
        self.assertEqual(os.path.getsize(os.path.join(folder, 'Ball.glb')), result['report']['bytes'])
        bones = [model['nodes'][joint]['name'] for joint in model['skins'][0]['joints']]
        self.assertEqual(sorted(bones), sorted(result['joints']))
        self.assertEqual(bones[:2], ['Root', 'pelvis'])
        self.assertLessEqual(set(TRUNK), set(bones))
        self.assertEqual(sorted(image['mimeType'] for image in model['images']), ['image/jpeg', 'image/png'])
        self.assertEqual(data.count(b'made by an image model'), 1)
        position = model['accessors'][model['meshes'][0]['primitives'][0]['attributes']['POSITION']]
        # Up is +Y there, and the front +Z, where the toes end far before the tail's tip does on the other side.
        self.close((position['min'][1], position['max'][1]), (0, 2), 0.01)
        self.assertGreater(-position['min'][2], 3 * position['max'][2])
        with open(os.path.join(folder, 'Ball.glb.import'), encoding='utf-8') as f:
            settings = f.read()
        for line in ('"retarget/bone_map": Resource("res://models/Ball.bone_map.tres")', 'gltf/embedded_image_handling=2',
                     '"retarget/bone_renamer/unique_node/skeleton_name": "GeneralSkeleton"'):
            self.assertIn(line, settings)
        with open(os.path.join(folder, 'Ball.bone_map.tres'), encoding='utf-8') as f:
            named = dict(line.removeprefix('bone_map/').split(' = ') for line in f.read().splitlines() if line.startswith('bone_map/'))
        self.assertEqual(named['LeftHand'], '&"hand_l"')
        # The profile's eyes and jaw have no bones here.
        self.assertFalse({'LeftEye', 'RightEye', 'Jaw'} & set(named))
        of_body = {bone for bone in bones if not bone.startswith(('tail_', 'cloth_'))}
        self.assertEqual({bone.strip('&"') for bone in named.values()}, of_body)

    def test_runs_as_run_script_runs_it(self):
        reports = {}
        for mode, spec in self.specs.items():
            with open(os.path.join(os.path.dirname(spec), 'report.json'), encoding='utf-8') as f:
                reports[mode] = json.load(f)
        # Its first sheet was a depth drawing, whose background is black instead of transparent.
        self.assertEqual(reports['check'], {'problems': {}})
        plain = reports['build']
        self.assertEqual((plain['problems'], plain['parts'], plain['bones'], plain['left_out']), ({}, [], 53, {}))
        self.close(plain['size'], (0.5 * 1.074, 0.5 * 0.21, 0.5), 0.01)
        self.assertLess(plain['triangles'], 4_000)
        self.assertEqual(sorted(os.listdir(os.path.dirname(self.specs['build']))), ['Plain.glb', 'picture.jpg', 'report.json', 'spec.json'])


if __name__ == '__main__':
    unittest.main()
