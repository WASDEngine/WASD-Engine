"""The report of a finished model, ``py/wasd_model/report.py``: its fields in Godot's axes, the notes it adds when a
measurement looks wrong, and the error.json of a model script that fails, with the frame it points at. It needs no
Blender, so any Python 3 runs it:
``python3 -B -m unittest discover --start-directory packages/gamedev/blender/tests --pattern 'test_*.py'``."""

import os
import runpy
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'py'))

from wasd_model import report  # noqa: E402

SCRIPTS = os.path.join(HERE, 'fixtures', 'model_scripts')


class FieldsTest(unittest.TestCase):
    def test_points_turn_into_godot_axes(self):
        self.assertEqual(report.godot((1.0, 2.0, 3.0)), [1.0, 3.0, -2.0])
        self.assertEqual(report.godot((0.12345, -0.5, 0.0004)), [0.123, 0.0, 0.5])
        self.assertEqual(str(report.godot((-0.0001, 0.0002, -0.0))), '[0.0, 0.0, 0.0]')
        self.assertEqual(report.size_of((-0.2, -0.75, 0.0), (0.2, 0.75, 0.5)), [0.4, 0.5, 1.5])

    def test_model_report_fields(self):
        parts = [{'name': 'Body', 'parent': None, 'pivot': (0.0, 0.05, 0.28), 'triangles': 3120},
                 {'name': 'Head', 'parent': 'Body', 'pivot': (0.0, -0.4, 0.3), 'triangles': 1800}]
        empties = [{'name': 'Bite', 'parent': 'Head', 'position': (0.0, -0.56, 0.28)}]
        textures = [{'name': 'rat', 'size': 2048, 'maps': ['color', 'normal', 'roughness+metallic'],
                     'pixels_per_meter': 913}]
        data = report.model_report('rat', 13.44, '5.2.3', (-0.205, -0.765, 0.0), (0.205, 0.765, 0.5), 4920,
                                   12478003, textures, parts, empties, [], [None, 'Simplified from 19,303 to 7,131 '
                                                                                  'triangles.', None])
        self.assertEqual(list(data), ['name', 'seconds', 'blender', 'size', 'lowest', 'triangles', 'glb_bytes',
                                      'textures', 'materials', 'colors', 'parts', 'empties', 'collisions', 'tile',
                                      'animations', 'notes'])
        self.assertEqual(data['seconds'], 13.4)
        self.assertEqual(data['size'], [0.41, 0.5, 1.53])
        self.assertEqual(data['lowest'], 0.0)
        self.assertEqual(data['parts'], [{'name': 'Body', 'parent': None, 'pivot': [0.0, 0.28, -0.05], 'triangles': 3120},
                                         {'name': 'Head', 'parent': 'Body', 'pivot': [0.0, 0.3, 0.4], 'triangles': 1800}])
        self.assertEqual(data['empties'], [{'name': 'Bite', 'parent': 'Head', 'position': [0.0, 0.28, 0.56]}])
        self.assertEqual(data['textures'], textures)
        self.assertEqual(data['notes'], ['Simplified from 19,303 to 7,131 triangles.'])


class NotesTest(unittest.TestCase):
    def test_ground(self):
        self.assertIsNone(report.ground_note(0.004))
        self.assertIsNone(report.ground_note(-0.01))
        self.assertEqual(report.ground_note(0.2), 'The lowest point is 0.20 m above the ground (y = 0): lower the '
                                                  'shapes by 0.20 m if the model stands on the floor.')
        self.assertIn('0.05 m below the ground (y = 0): raise the shapes by 0.05 m', report.ground_note(-0.05))

    def test_size(self):
        self.assertIsNone(report.size_note([0.4, 0.5, 1.5]))
        self.assertEqual(report.size_note([60.0, 2.0, 1.0]), 'The model is 60.0 m across, more than 50 m: sizes are '
                                                              'in meters.')
        self.assertEqual(report.size_note([0.004, 0.002, 0.001]), 'The model is 4.0 mm across, less than 1 cm: sizes '
                                                                   'are in meters.')

    def test_pivot(self):
        self.assertIsNone(report.pivot_note('Lid', 0.2, 0.5))
        self.assertIsNone(report.pivot_note('Gem', 0.005, 0.001))
        self.assertEqual(report.pivot_note('Lid', 1.5, 0.5), 'The pivot of Lid is 1.50 m outside the part: a part '
                                                             'turns about its pivot, so put it at the joint, hinge, '
                                                             'or base.')

    def test_repeated_names(self):
        notes = report.name_notes(['Leg', 'Leg.001', 'Leg.002', 'Arm', 'Tail.12'])
        self.assertEqual(notes, ['Two objects were named Leg, so Blender renamed one with a number: give each part '
                                 'and empty its own name.'])

    def test_triangles(self):
        self.assertEqual(report.triangle_note(19303, 7131, 7000), 'Simplified from 19,303 to 7,131 triangles.')
        self.assertIsNone(report.triangle_note(5000, 5000, 7000))
        self.assertIsNone(report.triangle_note(12000, 12000, None))
        self.assertIn('The model has 25,000 triangles: set options(tris=...)', report.triangle_note(25000, 25000, None))

    def test_texture_detail(self):
        self.assertEqual(report.detail_note(194.4, 1024, 2048, 2048), 'Texture detail is 194 px/m, under the 1024 '
                         'asked, because the atlas is at its largest (2048 px). That suits a piece seen from a few '
                         'meters; for more, build large plain parts as models of their own.')
        self.assertIsNone(report.detail_note(600, 1024, 1024, 2048))
        self.assertIsNone(report.detail_note(1000, 1024, 2048, 2048))
        # A crate of 0.66 m reaches 677 px/m at 2048: more than half the density asked, so no note.
        self.assertIsNone(report.detail_note(677, 1024, 2048, 2048))
        self.assertIn('Texture detail is 500 px/m', report.detail_note(500, 1024, 2048, 2048))
        self.assertIn('under the 2048 asked', report.detail_note(900, 2048, 2048, 2048))

    def test_tiles(self):
        self.assertEqual(report.tile_notes([4.0, 3.0, 0.6], (4.0, 0.0)), [])
        self.assertEqual(report.tile_notes([4.003, 3.0, 0.6], (4.0, 0.0)), [])
        self.assertEqual(report.tile_notes([4.2, 3.0, 0.6], (4.0, 0.0)),
                         ['The model is 4.20 m wide but repeats every 4 m: what reaches past the tile overlaps the '
                          'next copy.'])
        self.assertEqual(len(report.tile_notes([2.1, 0.1, 2.1], (2.0, 2.0))), 2)
        self.assertEqual(report.tile_notes([9.0, 1.0, 9.0], None), [])

    def test_blend_files_inside_a_godot_project(self):
        with tempfile.TemporaryDirectory() as game:
            open(os.path.join(game, 'project.godot'), 'w').close()
            source = os.path.join(game, 'assets', 'blend', 'props')
            os.makedirs(source)
            blend = os.path.join(source, 'crate.blend')
            self.assertEqual(report.gdignore_note(blend), 'crate.blend is in the Godot project in a folder without a '
                                                          '.gdignore file, so Godot imports it too: put an empty '
                                                          f'.gdignore file in {source}.')
            open(os.path.join(game, 'assets', 'blend', '.gdignore'), 'w').close()
            self.assertIsNone(report.gdignore_note(blend))
        with tempfile.TemporaryDirectory() as outside:
            self.assertIsNone(report.gdignore_note(os.path.join(outside, 'crate.blend')))


def failure(script, argv=None):
    """Run a fixture script as the driver does and return what it raised."""
    folder = os.path.dirname(script)
    sys.path.insert(0, folder)
    try:
        runpy.run_path(script, run_name='__main__')
    except BaseException as error:  # noqa: BLE001 - SystemExit too, as the driver catches it
        return error
    finally:
        sys.path.remove(folder)
        sys.modules.pop('style_helper', None)
    raise AssertionError(f'{script} did not fail')


class ErrorRecordTest(unittest.TestCase):
    def test_the_deepest_frame_in_the_scripts_folder(self):
        script = os.path.join(SCRIPTS, 'failing_model.py')
        record = report.error_record('board', failure(script), script)
        self.assertEqual(record, {'name': 'board', 'type': 'ValueError', 'message': 'trim: width must be above 0; got -1',
                                  'file': os.path.join(SCRIPTS, 'style_helper.py'), 'line': 6,
                                  'code': "raise ValueError(f'trim: width must be above 0; got {width}')"})

    def test_a_failure_in_python_itself_points_at_the_script_line(self):
        script = os.path.join(SCRIPTS, 'failing_in_library.py')
        record = report.error_record('data', failure(script), script)
        self.assertEqual(record['type'], 'JSONDecodeError')
        self.assertEqual((record['file'], record['line'], record['code']),
                         (script, 4, "data = json.loads('{not json')"))

    @unittest.skipUnless(sys.version_info >= (3, 10), 'the "never closed" wording of a SyntaxError came in Python 3.10')
    def test_a_syntax_error(self):
        script = os.path.join(SCRIPTS, 'broken_syntax.py')
        record = report.error_record('broken', failure(script), script)
        self.assertEqual(record['type'], 'SyntaxError')
        self.assertEqual(record['file'], script)
        self.assertEqual(record['line'], 1)
        self.assertEqual(record['code'], 'size = (1, 2, 3')
        self.assertIn('never closed', record['message'])

    def test_sys_exit(self):
        script = os.path.join(SCRIPTS, 'exits.py')
        record = report.error_record('exits', failure(script), script)
        self.assertEqual((record['type'], record['message'], record['line']), ('SystemExit', 'the script called sys.exit(3)', 3))

    def test_a_failure_outside_any_script_has_no_place(self):
        def finishing():
            raise RuntimeError('Baking failed: out of memory')
        try:
            finishing()
        except RuntimeError as error:
            record = report.error_record('crate', error, os.path.join(SCRIPTS, 'failing_model.py'))
        self.assertEqual(record, {'name': 'crate', 'type': 'RuntimeError', 'message': 'Baking failed: out of memory',
                                  'file': None, 'line': None, 'code': None})


class NewFieldsTest(unittest.TestCase):
    def test_materials_colors_collisions_and_tile(self):
        data = report.model_report('wall', 3.0, '5.2.3', (-2, 0, 0), (2, 0.8, 3), 900, 1000, [], [], [], [], [],
                                   materials=[{'name': 'wall', 'kind': 'atlas'}, {'name': 'Glass', 'kind': 'flat'}],
                                   colors=[{'material': 'wall', 'kind': 'stone', 'asked': ['#5b6470'],
                                            'baked': '#56575e'}],
                                   collisions=[{'name': 'Wall-colonly', 'low': (-2, 0, 0), 'high': (2, 0.8, 3)}],
                                   tile=(4.0, 0))
        self.assertEqual(data['materials'][1], {'name': 'Glass', 'kind': 'flat'})
        self.assertEqual(data['colors'][0]['baked'], '#56575e')
        self.assertEqual(data['collisions'], [{'name': 'Wall-colonly', 'size': [4.0, 3.0, 0.8],
                                               'position': [0.0, 1.5, -0.4]}])
        self.assertEqual(data['tile'], [4.0, 0.0])
        self.assertIsNone(report.model_report('a', 1, '5', (0, 0, 0), (1, 1, 1), 1, 1, [], [], [], [], [])['tile'])

    def test_overlap_note_names_the_shapes(self):
        self.assertEqual(report.overlap_note(6, ['Hand', 'Hand', '']), '6 faces still overlapped in the atlas after '
                         'three projections and got one island each, which costs texture detail. They are on Hand. '
                         'Split long thin shapes into shorter ones.')
        self.assertIn('on A, B, C, D and 2 more.', report.overlap_note(9, list('ABCDEF')))

    def test_glb_note_only_for_large_files(self):
        self.assertIsNone(report.glb_note(report.BIG_GLB, 2048, 512))
        self.assertEqual(report.glb_note(12 * 1048576, 2048, 512), 'The .glb is 12.0 MiB, most of it the 2048 px '
                         'textures: options(density=256) or options(max_atlas=1024) makes it about a quarter as large.')

    def test_tuft_note_only_when_tufts_were_left_out(self):
        self.assertIsNone(report.tuft_note(300, 300, 6000))
        self.assertEqual(report.tuft_note(900, 304, 5000), 'Kept 304 of 900 tufts, as many as fit in half of the 5,000 '
                         'triangles (9 each): raise options(tris=...) or lower count to keep them all.')


if __name__ == '__main__':
    unittest.main()
