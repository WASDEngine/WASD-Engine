"""Arguments of ``py/wasd_model/`` given in another form than the one they stand for, in the Blender runtime: a seed
given as a string or a numpy integer builds the ``blocks`` and ``planks`` of the whole number it gives; an ``options``
size becomes the nearest one there is, as a whole number, with a note for the report when it is another number, while a
bool or a number that is not above 0 is refused; shapes take None as no turn and the origin, and their arguments by the
names that Blender and other functions of the library have for them, but no ``rotation`` that may be in radians;
``material`` takes other names of its kinds, a
metalness, and whole numbers up to 255 as sRGB, and still makes materials once a script gave its name to one; ``pbr``
takes a tint above 1; and ``_commit`` of ``finish.py``, which moves a finished model's files into place, as
``finish`` calls it with a ``report`` path given twice, by the same path or by its name in another case, writes that
file once, with no temporary or old copy left beside it. It runs only where the runtime is, in
``runtime/<platform>-<arch>/`` beside this folder or at the path in ``WASD_BLENDER_PYTHON``, and is skipped elsewhere:
``python3 -B -m unittest discover --start-directory packages/gamedev/blender/tests --pattern 'test_*.py'``."""

import glob
import json
import os
import shutil
import subprocess
import tempfile
import unittest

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

RESULT = 'wasd-arguments-result '
"""The start of the line on which the script below prints its result as JSON, among Blender's own output."""

# Run in the runtime's Python with the library folder and an empty folder as its arguments. It builds blocks and planks
# with each form of a seed, sets options to sizes that there are and to others, makes shapes, materials, and colors from
# arguments in other forms, and commits files to a report path given twice.
SCRIPT = r'''
import importlib
import json
import os
import sys

library, folder = sys.argv[1], sys.argv[2]
sys.path.insert(0, library)

import bpy
import mathutils
import numpy as np

from wasd_model import *
from wasd_model import common

finish = importlib.import_module('wasd_model.finish')


def built(make, seed):
    """The rounded vertices of what ``make`` builds with ``seed`` in an empty scene, or the error that it raised."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    common.reset()
    try:
        ob = make(seed)
    except Exception as error:
        return {'error': [type(error).__name__, str(error)]}
    return {'points': [[round(c, 6) for c in v.co] for v in ob.data.vertices]}


seeds = {}
for shape, make in (('planks', lambda seed: planks('Deck', (1.0, 0.5, 0.05), seed=seed)),
                    ('blocks', lambda seed: blocks('Wall', (2.0, 0.3, 1.2), seed=seed))):
    three = built(make, 3)
    seeds[shape] = {'int': three.get('error') or 'built'}
    for form, seed in (('string', '3'), ('numpy', np.int64(3)), ('another', 4)):
        made = built(make, seed)
        seeds[shape][form] = made.get('error') or ('same' if made['points'] == three.get('points') else 'different')

bpy.ops.wm.read_factory_settings(use_empty=True)
common.reset()


def raised(make):
    """What ``make`` raised, as its type and message, or None."""
    try:
        make()
    except Exception as error:
        return [type(error).__name__, str(error)]


sizes = []
for asked in ({'atlas': 1024.0, 'max_atlas': np.int64(2048), 'glow_size': '128'}, {'atlas': 1000, 'max_atlas': 4096},
              {'atlas': 300, 'max_atlas': 2048}, {'atlas': None}):
    given = options(**asked)
    sizes.append([{key: [given[key], type(given[key]).__name__] for key in asked}, dict(common.NOTES)])
options(atlas=100)
common.reset()
sizes.append(dict(common.NOTES))
refused = [raised(lambda: options(**value)) for value in ({'atlas': 0}, {'glow_size': True}, {'max_atlas': 'big'})]


def points(ob):
    return [[round(c, 6) for c in v.co] for v in ob.data.vertices]


rise = [(0, 0, 0), (0, 0.1, 1)]
same = {name: points(near) == points(exact) for name, near, exact in (
    ('no turn', box('A', (1, 2, 3), at=None, rot=None), box('A', (1, 2, 3))),
    ('zero', sphere('A', 1, rot=0), sphere('A', 1)),
    ('tube', tube('A', rise, radius=0.1, segments=6), tube('A', rise, 0.1, sides=6)),
    ('sphere', sphere('A', radius=0.5, location=(1, 0, 0), segs=12), sphere('A', 0.5, (1, 0, 0), sides=12)),
    ('cylinder', cylinder('A', radius=0.2, height=1, rotation=(0, 90, 0), segments=8), cylinder('A', 0.2, 1, rot=(0, 90, 0), sides=8)),
    ('box', box('A', (1, 1, 1), segs=2, bevel=0.1), box('A', (1, 1, 1), segments=2, bevel=0.1)),
    ('blob', blob('A', [ball((0, 0, 0), radius=0.2, rot=0), *limb(rise, radius=0.1)], res=0.05),
     blob('A', [ball((0, 0, 0), 0.2, rot=(0, 0, 0)), *limb(rise, 0.1)], res=0.05)))}
unknown = [raised(make) for make in (
    lambda: limb(rise, 0.1, res=0.02), lambda: sphere('A', r=1, radius=1), lambda: box('A', (1, 1, 1), rot=45),
    lambda: box('A', (1, 1, 1), rotation=(0, 0, PI / 2)), lambda: ball((0, 0, 0), 0.2, rotation=mathutils.Euler((0, 0, 1))),
    lambda: box('A', (1, 1, 1), rotation=45))]


def made(m):
    """A material's kind, the arguments that made it, and what its Principled BSDF has for the metalness."""
    shader = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    return [m['wasd_kind'], json.loads(m['wasd_args'])['metal'], shader.inputs['Metallic'].default_value]


plain = material
material = material('Painted-Metal', wear=0)
kinds = {name: made(material(name, wear=0, dirt=0)) for name in ('rock', 'stone_blocks', 'polymer', 'Fabric')}
kinds['first'] = made(material)
kinds['plain'] = made(plain('plain', metallic=1, wear=0, dirt=0))
colors = {
    'bytes': json.loads(plain('plain', color=(200, 100, 50))['wasd_asked']), 'hex': json.loads(plain('plain', color='#c86432')['wasd_asked']),
    'channels': [round(c, 6) for c in Color(0.5, 0.25, 0.125)], 'one': [round(c, 6) for c in Color((0.5, 0.25, 0.125))],
    'none': list(Color()), 'constants': [PI == math.pi, TAU == math.tau]}
textures = os.path.join(folder, 'panel')
os.makedirs(textures)
image = bpy.data.images.new('Panel', 4, 4)
image.filepath_raw = os.path.join(textures, 'panel_color.png')
image.file_format = 'PNG'
image.save()
tinted = pbr(textures, tint=(1.5, 1.25, 1))
colors['tint'] = [[round(c, 6) for c in n.inputs[7].default_value] for n in tinted.node_tree.nodes
                  if n.type == 'MIX' and n.blend_type == 'MULTIPLY' and not n.inputs[7].is_linked][:1]
colors['bright'] = raised(lambda: pbr(textures, tint=(5, 1, 1)))


def write(path, text):
    with open(path, 'w', encoding='utf-8') as handle:
        handle.write(text)


def read(path):
    with open(path, encoding='utf-8') as handle:
        return handle.read()


game, work = os.path.join(folder, 'game'), os.path.join(folder, 'work')
os.makedirs(game)
os.makedirs(work)
write(os.path.join(work, 'model.glb'), 'new model')
write(os.path.join(work, 'model.json'), 'new report')
glb, report = os.path.join(game, 'model.glb'), os.path.join(game, 'model.json')
commits = {}
for case, again in (('same path', report), ('other case', os.path.join(game, 'MODEL.json'))):
    for name in os.listdir(game):
        os.remove(os.path.join(game, name))
    write(glb, 'old model')
    write(report, 'old report')
    try:
        finish._commit([(os.path.join(work, 'model.glb'), glb), (os.path.join(work, 'model.json'), report),
                        (os.path.join(work, 'model.json'), again)])
        error = None
    except Exception as failure:
        error = [type(failure).__name__, str(failure)]
    files = {name: read(os.path.join(game, name)) for name in sorted(os.listdir(game))}
    commits[case] = {'error': error, 'files': files}
ignores_case = os.path.exists(os.path.join(game, 'MODEL.glb'))
print('wasd-arguments-result ' + json.dumps({'seeds': seeds, 'sizes': sizes, 'refused': refused, 'same': same,
                                             'unknown': unknown, 'kinds': kinds, 'colors': colors, 'commits': commits,
                                             'ignores_case': ignores_case}), flush=True)
'''


@unittest.skipUnless(PYTHON, 'the Blender runtime is not here')
class ArgumentsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.mkdtemp(prefix='wasd_model_arguments_test_')
        cls.addClassCleanup(shutil.rmtree, folder, True)
        done = subprocess.run([PYTHON, '-I', '-B', '-c', SCRIPT, LIBRARY, folder], cwd=folder, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, timeout=600)
        log = done.stdout.decode('utf-8', 'replace')
        lines = [line for line in log.splitlines() if line.startswith(RESULT)]
        if done.returncode or not lines:
            raise AssertionError(f'the script failed with exit code {done.returncode}:\n{log[-3000:]}')
        cls.result = json.loads(lines[-1][len(RESULT):])

    def test_a_seed_given_as_a_string_or_a_numpy_integer_builds_what_its_whole_number_builds(self):
        for shape in ('planks', 'blocks'):
            with self.subTest(shape):
                self.assertEqual(self.result['seeds'][shape],
                                 {'int': 'built', 'string': 'same', 'numpy': 'same', 'another': 'different'})

    def test_an_option_size_becomes_the_nearest_one_with_a_note_when_it_is_another_number(self):
        sizes = 'is one of 256, 512, 1024, 2048'
        self.assertEqual(self.result['sizes'], [
            [{'atlas': [1024, 'int'], 'max_atlas': [2048, 'int'], 'glow_size': [128, 'int']}, {}],
            [{'atlas': [1024, 'int'], 'max_atlas': [2048, 'int']},
             {'atlas': f'options: atlas {sizes}: took 1024 for 1000.', 'max_atlas': f'options: max_atlas {sizes}: took 2048 for 4096.'}],
            [{'atlas': [256, 'int'], 'max_atlas': [2048, 'int']}, {'atlas': f'options: atlas {sizes}: took 256 for 300.'}],
            [{'atlas': [None, 'NoneType']}, {}], {}])
        self.assertEqual(self.result['refused'], [
            ['ValueError', f'options: atlas {sizes}; got 0'],
            ['ValueError', 'options: glow_size is one of 64, 128, 256, 512, 1024; got True'],
            ['ValueError', f"options: max_atlas {sizes}; got 'big'"]])

    def test_shapes_take_their_arguments_in_other_forms_and_by_other_names(self):
        self.assertEqual(self.result['same'], dict.fromkeys(self.result['same'], True))
        self.assertEqual(self.result['unknown'], [
            ['TypeError', "limb() got an unexpected keyword argument 'res'"],
            ['TypeError', "sphere() got an unexpected keyword argument 'radius'"],
            ['ValueError', 'box: rot must be 3 numbers; got 45'],
            ['ValueError', 'box: rotation=(0, 0, 1.5707963267948966) may be in radians: pass rot=(x, y, z) in degrees'],
            ['ValueError', "ball: rotation=Euler((0.0, 0.0, 1.0), 'XYZ') may be in radians: pass rot=(x, y, z) in degrees"],
            ['ValueError', 'box: rot must be 3 numbers; got 45']])

    def test_material_takes_other_names_and_a_metalness_and_is_made_again_by_a_material_that_took_its_name(self):
        self.assertEqual(self.result['kinds'], {
            'rock': ['stone', None, 0], 'stone_blocks': ['stone', None, 0], 'polymer': ['plastic', None, 0],
            'Fabric': ['cloth', None, 0], 'first': ['painted_metal', None, 0], 'plain': ['plain', 1, 1]})

    def test_colors_in_other_forms(self):
        self.assertEqual(self.result['colors'], {
            'bytes': ['#c86432'], 'hex': ['#c86432'], 'channels': [0.5, 0.25, 0.125], 'one': [0.5, 0.25, 0.125],
            'none': [0, 0, 0], 'constants': [True, True], 'tint': [[1.5, 1.25, 1, 1]],
            'bright': ['ValueError', 'pbr: tint: color channels go from 0 to 4; got (5, 1, 1): divide 0-255 values by 255 (that gives '
                                     "sRGB, which is lighter than linear), or give the hex string '#rrggbb'"]})

    def test_a_report_path_given_twice_gets_the_new_report_once(self):
        new = {'model.glb': 'new model', 'model.json': 'new report'}
        self.assertEqual(self.result['commits']['same path'], {'error': None, 'files': new})
        # Where the file system tells the cases apart, the other case names another file.
        other = new if self.result['ignores_case'] else dict(new, **{'MODEL.json': 'new report'})
        self.assertEqual(self.result['commits']['other case'], {'error': None, 'files': other})


if __name__ == '__main__':
    unittest.main()
