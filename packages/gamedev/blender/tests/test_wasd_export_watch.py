"""What ``py/wasd_export_watch.py`` hands over for an upload, what it says of the parts, and which files it lists as made
here. It runs the file against a stand-in for Blender whose scene holds clips and pictures, so any Python 3 runs it:
``python3 -B -m unittest discover --start-directory packages/gamedev/blender/tests --pattern 'test_*.py'``. The end-to-end
tests run the watch in Blender."""

import hashlib
import itertools
import json
import os
import runpy
import shutil
import struct
import sys
import tempfile
import time
import types
import unittest
import unittest.mock

try:
    import _winapi
except ImportError:  # Only Windows' Python has it.
    _winapi = None

WATCH = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'py', 'wasd_export_watch.py'))
SERIAL = itertools.count(1)
"""Gives each exported file a content of its own."""

FOLLOWED = [(os, 'rename'), (os, 'replace'), (shutil, 'copyfile')]
if hasattr(_winapi, 'CopyFile2'):
    FOLLOWED.append((_winapi, 'CopyFile2'))
"""The functions in whose place the watch puts stand-ins."""


def glb(document):
    """The bytes of a ``.glb`` file with the JSON ``document``."""
    text = json.dumps(document).encode()
    text += b' ' * (-len(text) % 4)
    return struct.pack('<4sIIII', b'glTF', 2, 20 + len(text), len(text), 0x4E4F534A) + text


def document(path):
    """The JSON of the ``.glb`` file at ``path``."""
    with open(path, 'rb') as file:
        return json.loads(file.read()[20:])


def write(path, content):
    with open(path, 'wb') as file:
        file.write(content)


def digest(path):
    with open(path, 'rb') as file:
        return hashlib.sha256(file.read()).hexdigest()


def real(path):
    """The path as the watch names a file: without links, on Windows in one case."""
    return os.path.normcase(os.path.realpath(path))


class Item(dict):
    """An object of the scene, with its custom properties."""

    animation_data = None


class Picture(types.SimpleNamespace):
    """A picture of the scene, which is as Blender describes a loaded one unless ``given`` says otherwise."""

    def __init__(self, **given):
        super().__init__(**{
            'source': 'FILE', 'filepath': '', 'generated_type': 'UV_GRID', 'generated_width': 1024, 'packed_files': [], 'tiles': [],
            'library': None, 'id_type': 'IMAGE', **given,
        })


DRAWN = {'generated_type': 'BLANK', 'generated_width': 256}
"""What Blender says of a picture that began empty."""


def packed(content, path=''):
    """What Blender says of a picture of which it holds the file itself, with the bytes ``content``, read from ``path``."""
    return [types.SimpleNamespace(packed_file=types.SimpleNamespace(data=content), filepath=path)]


class Data:
    """Something in the scene that reads files."""

    library = None

    def __init__(self, id_type):
        self.id_type = id_type


def node(bl_idname, linked=False):
    return types.SimpleNamespace(bl_idname=bl_idname, inputs=[types.SimpleNamespace(is_linked=linked)])


class Blender(types.ModuleType):
    """A stand-in for ``bpy``: a scene of clips and pictures, the operators that read and write it, and the handlers they
    call. ``brings`` holds the pictures that come with each file, by its path, and ``reads`` the files that other data of
    the scene reads."""

    def __init__(self):
        super().__init__('bpy')
        self.uids = itertools.count(1)
        self.brings = {}
        self.reads = {}
        self.data = self.scene()
        self.app = types.SimpleNamespace(version=(5, 3, 1), handlers=types.SimpleNamespace(
            load_post=[], save_post=[], blend_import_post=[], persistent=lambda handler: handler))
        self.path = types.SimpleNamespace(abspath=lambda path, library=None: path)
        self.utils = types.SimpleNamespace(resource_path=lambda _kind: os.path.join(os.sep, 'blender'))
        operators = {
            'import_anim': {}, 'import_curve': {}, 'import_mesh': {}, 'export_anim': {}, 'export_mesh': {}, 'collection': {},
            'import_scene': {'gltf': self.import_gltf}, 'export_scene': {'gltf': self.export_gltf},
            'object': {'bake': self.bake},
            'wm': {'open_mainfile': self.open, 'save_as_mainfile': self.save, 'append': self.append,
                   'read_factory_settings': self.begin, 'redraw_timer': self.redraw},
        }
        self.ops = types.SimpleNamespace()
        for name, given in operators.items():
            module = types.ModuleType(name)
            vars(module).update(given)
            setattr(self.ops, name, module)

    def scene(self):
        return types.SimpleNamespace(actions=[], objects=[], shape_keys=[], images=[], node_groups=[], file_path_map=lambda: self.reads)

    def clip(self, *names):
        """Make clips in the scene."""
        self.data.actions += [types.SimpleNamespace(name=name, session_uid=next(self.uids)) for name in names]

    def show(self, *pictures):
        """Put pictures into the scene, as a script does that loads or makes them; return the first."""
        for picture in pictures:
            picture.session_uid = next(self.uids)
        self.data.images += pictures
        return pictures[0] if pictures else None

    def bake(self):
        """Bake the scene into a picture, after which its script removes every other."""
        self.data.images = []
        self.show(Picture(source='GENERATED', generated_type='BLANK', generated_width=256))
        return {'FINISHED'}

    def names(self):
        return [action.name for action in self.data.actions]

    def export_gltf(self, filepath, **_options):
        """Export the scene."""
        write(filepath, glb({
            'asset': {'generator': 'Blender', 'extras': next(SERIAL)}, 'animations': [{'name': name} for name in self.names()],
        }))
        return {'FINISHED'}

    def import_gltf(self, filepath):
        self.clip(*(clip['name'] for clip in document(filepath)['animations']))
        self.show(*self.brings.get(filepath, ()))
        return {'FINISHED'}

    def replace(self, names, path):
        self.data = self.scene()
        self.clip(*names)
        self.show(*self.brings.get(path, ()))
        for handler in self.app.handlers.load_post:
            handler(path, None)

    def begin(self):
        self.replace((), '')

    def open(self, filepath):
        with open(filepath, encoding='utf-8') as file:
            self.replace(json.load(file)['clips'], filepath)

    def save(self, filepath):
        write(filepath, json.dumps({'clips': self.names(), 'serial': next(SERIAL)}).encode())
        for handler in self.app.handlers.save_post:
            handler(filepath, None)

    def append(self, filepath):
        pictures = self.brings.get(filepath, ())
        self.show(*pictures)
        items = [types.SimpleNamespace(source_library=types.SimpleNamespace(filepath=filepath), id_type=given.id_type, id=given)
                 for given in (types.SimpleNamespace(id_type='OBJECT'), *pictures)]
        for handler in self.app.handlers.blend_import_post:
            handler(types.SimpleNamespace(import_items=items), None)

    def redraw(self):
        return {'FINISHED'}


class ExportWatch(unittest.TestCase):
    def setUp(self):
        kept = [(owner, name, getattr(owner, name)) for owner, name in FOLLOWED]
        self.addCleanup(lambda: [setattr(*each) for each in kept])
        self.addCleanup(sys.modules.pop, 'bpy', None)
        self.addCleanup(sys.modules.pop, 'wasd_export_watch', None)
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = os.path.realpath(root.name)
        self.made = os.path.join(self.root, 'data', 'files-made-here.txt')
        self.folder = os.path.join(self.root, 'data', 'exports')
        # The process's own folder for temporary files, which the server names for each.
        temporary = os.path.join(self.root, 'tmp')
        os.mkdir(temporary)
        kept_temporary, tempfile.tempdir = tempfile.tempdir, temporary
        self.addCleanup(setattr, tempfile, 'tempdir', kept_temporary)

    def process(self, **options):
        """A new Blender process with a watch of its own, as another call or run has one."""
        for owner, name in FOLLOWED:
            setattr(owner, name, getattr(getattr(owner, name), '__wrapped__', getattr(owner, name)))
        bpy = sys.modules['bpy'] = Blender()
        given = {'made': self.made, 'folder': self.folder, 'session': 'rigger', 'maxBytes': 1024, **options}
        watch = runpy.run_path(WATCH, run_name='wasd_export_watch')['Watch'](given)
        watch.install()
        return bpy, watch

    def file(self, name):
        return os.path.join(self.root, name)

    def foreign(self, name, *clips):
        """A file that another program wrote."""
        path = self.file(name)
        content = {'asset': {'generator': 'Another program'}, 'animations': [{'name': clip} for clip in clips]}
        write(path, glb(content) if name.endswith('.glb') else json.dumps({'clips': clips}).encode())
        return path

    def handed(self):
        """What was handed over, by the exported file's name: its record, and its content under ``glb``."""
        found = {}
        for name in sorted(os.listdir(self.folder)) if os.path.isdir(self.folder) else ():
            folder = os.path.join(self.folder, name)
            with open(os.path.join(folder, 'export.json'), encoding='utf-8') as file:
                record = json.load(file)
            self.assertRegex(name, rf'^[0-9a-f]{{32}}-{record["exportedAt"]}$')
            self.assertEqual(sorted(os.listdir(folder)), ['export.json', 'model.glb'])
            found[record['name']] = {**record, 'glb': document(os.path.join(folder, 'model.glb'))}
        return found

    def listed(self):
        with open(self.made, encoding='ascii') as file:
            return dict(line.split() for line in file)

    def picture(self, name, since=None, content=None):
        """A picture file of an hour ago with bytes of its own, listed as made here at ``since`` unless that is None."""
        path = self.file(name)
        write(path, content or name.encode())
        os.utime(path, (time.time() - 3600,) * 2)
        if since is not None:
            os.makedirs(os.path.dirname(self.made), exist_ok=True)
            with open(self.made, 'a', encoding='ascii') as file:
                file.write(f'{digest(path)} {since}\n')
        return path

    def since(self, bpy, name='model.glb'):
        """When the oldest part of the scene was made, as the list tells of it once it is exported; None when it is not
        listed, since something in it is from outside."""
        bpy.ops.export_scene.gltf(filepath=self.file(name))
        found = self.listed().get(digest(self.file(name))) if os.path.exists(self.made) else None
        return None if found is None else int(found)

    def test_an_exported_clip_is_handed_over_with_what_the_server_needs_to_know_of_it(self):
        began = int(time.time() * 1000)
        bpy, watch = self.process()
        bpy.clip('Walk', 'Run')
        self.assertEqual(bpy.ops.export_scene.gltf(filepath=self.file('hero.glb')), {'FINISHED'})
        # It goes at the end of the call, once the call's own code is done with the file.
        self.assertEqual(self.handed(), {})
        watch.finish()
        hero = self.handed()['hero.glb']
        self.assertEqual({key: hero[key] for key in ('path', 'session', 'clips', 'blender', 'glb')}, {
            'path': real(self.file('hero.glb')), 'session': 'rigger', 'clips': ['Walk', 'Run'], 'blender': '5.3.1',
            'glb': document(self.file('hero.glb')),
        })
        self.assertTrue(began <= hero['madeSince'] <= hero['exportedAt'] <= time.time() * 1000)
        # The plugins read the list too, which has a line feed alone at the end of a line, also on Windows.
        with open(self.made, 'rb') as file:
            self.assertEqual(file.read(), f'{digest(self.file("hero.glb"))} {hero["madeSince"]}\n'.encode())
        # Nothing goes twice: the next call exported nothing.
        shutil.rmtree(self.folder)
        watch.finish()
        self.assertEqual(self.handed(), {})

    def test_a_still_model_a_large_file_and_one_that_goes_with_the_process_are_not_handed_over(self):
        bpy, watch = self.process()
        bpy.ops.export_scene.gltf(filepath=self.file('still.glb'))
        bpy.clip('Walk')
        bpy.ops.export_scene.gltf(filepath=os.path.join(tempfile.gettempdir(), 'check.glb'))
        bpy.ops.export_scene.gltf(filepath=self.file('gone.glb'))
        os.remove(self.file('gone.glb'))
        bpy.clip('x' * 1024)
        bpy.ops.export_scene.gltf(filepath=self.file('large.glb'))
        watch.finish()
        self.assertEqual(self.handed(), {})
        # Each was made here all the same.
        self.assertIn(digest(self.file('still.glb')), self.listed())
        self.assertIn(digest(self.file('large.glb')), self.listed())

    def test_a_process_of_the_servers_own_only_lists_what_it_makes(self):
        bpy, watch = self.process(folder=None)
        bpy.clip('Walk')
        bpy.ops.export_scene.gltf(filepath=self.file('hero.glb'))
        bpy.ops.wm.save_as_mainfile(filepath=self.file('hero.blend'))
        watch.finish()
        self.assertEqual(self.handed(), {})
        self.assertEqual(set(self.listed()), {digest(self.file('hero.glb')), digest(self.file('hero.blend'))})

    def test_a_scene_with_a_part_from_elsewhere_says_so_until_another_file_replaces_it(self):
        bpy, watch = self.process()
        bring = {
            'imported': lambda: bpy.ops.import_scene.gltf(filepath=self.foreign('a.glb')),
            'opened': lambda: bpy.ops.wm.open_mainfile(filepath=self.foreign('b.blend')),
            'appended': lambda: bpy.ops.wm.append(filepath=self.foreign('c.blend')),
            'credited': lambda: bpy.data.objects.append(Item(wasd_credit='Hair by somebody')),
        }
        for name, bring_in in bring.items():
            bpy.ops.wm.read_factory_settings()
            bring_in()
            bpy.clip('Walk')
            bpy.ops.export_scene.gltf(filepath=self.file(f'{name}.glb'))
        bpy.ops.wm.read_factory_settings()
        bpy.data.objects.append(Item(wasd_credit=''))
        bpy.clip('Walk')
        bpy.ops.export_scene.gltf(filepath=self.file('own.glb'))
        watch.finish()
        handed = self.handed()
        self.assertEqual({name for name, record in handed.items() if record['madeSince'] is None}, {f'{name}.glb' for name in bring})
        self.assertIsNotNone(handed['own.glb']['madeSince'])
        self.assertEqual(set(self.listed()), {digest(self.file('own.glb'))})

    def test_code_that_takes_the_watchs_handlers_away_leaves_nothing_known_to_be_made_here(self):
        bpy, watch = self.process()
        bpy.app.handlers.load_post.clear()
        bpy.clip('Walk')
        bpy.ops.export_scene.gltf(filepath=self.file('hero.glb'))
        watch.finish()
        self.assertIsNone(self.handed()['hero.glb']['madeSince'])

    def test_a_picture_from_outside_leaves_the_scene_out_of_the_list_and_one_made_here_dates_it(self):
        listed, stranger = self.picture('listed.png', since=1000), self.picture('photo.png')
        free = self.picture('free.jpg', since=9_999_999_999_999)
        linked = types.SimpleNamespace(filepath=self.file('chair.blend'))
        with open(stranger, 'rb') as file:
            photo = file.read()
        tiles = [types.SimpleNamespace(number=number) for number in (1001, 1002)]
        for tile in tiles:
            self.picture(f'wall.{tile.number}.png', since=3000 - tile.number)
        cases = {
            'a loaded one that is listed': ([Picture(filepath=listed)], 1000),
            'a loaded one from outside': ([Picture(filepath=stranger)], None),
            'both': ([Picture(filepath=listed), Picture(filepath=stranger)], None),
            'one that Blender holds': ([Picture(filepath=listed, packed_files=packed(b'listed.png', listed))], 1000),
            'one from outside that Blender holds': ([Picture(filepath=stranger, packed_files=packed(photo, stranger))], None),
            'one of several files': ([Picture(source='TILED', filepath=self.file('wall.<UDIM>.png'), tiles=tiles)], 1998),
            'one of several files, not all of them listed': (
                [Picture(source='TILED', filepath=self.file('wall.<UDIM>.png'), tiles=[*tiles, types.SimpleNamespace(number=1003)])], None),
            'a movie': ([Picture(source='MOVIE', filepath=listed)], None),
            'one that names no file': ([Picture()], None),
            'one whose file is gone': ([Picture(filepath=self.file('gone.png'))], None),
            'one that began empty and shows a file from outside': ([Picture(filepath=stranger, **DRAWN)], None),
            'the same once Blender holds the file': ([Picture(filepath=stranger, packed_files=packed(photo, stranger), **DRAWN)], None),
            'one that began empty and shows a file that is listed': ([Picture(filepath=listed, **DRAWN)], 1000),
            'one that began empty and is a movie now': ([Picture(source='MOVIE', filepath=stranger, **DRAWN)], None),
            'a linked one with a file from outside': ([Picture(library=linked, filepath=stranger)], None),
            'a linked one with a file that is listed': ([Picture(library=linked, filepath=listed)], 1000),
        }
        for name, (pictures, since) in cases.items():
            with self.subTest(name):
                bpy, _watch = self.process()
                bpy.show(*pictures)
                self.assertEqual(self.since(bpy), since)
        # What was drawn or baked in Blender is as old as its scene, and so is what is free for everyone. What Blender holds of
        # a linked picture counts with the file that it is linked from.
        for pictures in ([Picture(source='GENERATED', **DRAWN), Picture(source='VIEWER'), Picture(packed_files=packed(b'baked'), **DRAWN)],
                         [Picture(filepath=free)], [Picture(library=linked, packed_files=packed(photo))]):
            began = int(time.time() * 1000)
            bpy, _watch = self.process()
            bpy.show(*pictures)
            self.assertTrue(began <= self.since(bpy) <= time.time() * 1000)

    def test_a_picture_that_blender_drew_is_known_by_its_file_until_another_takes_its_place(self):
        photo, drawn = self.picture('photo.png'), self.file('drawn.png')
        bpy, watch = self.process()

        def shown(**given):
            """Whether a new scene that shows the file is made here."""
            bpy.ops.wm.read_factory_settings()
            bpy.show(Picture(filepath=drawn, **given))
            return self.since(bpy) is not None

        # Blender saves it during the request, before the scene shows it a second time as a loaded one.
        began = int(time.time() * 1000)
        write(drawn, b'drawn')
        bpy.show(Picture(filepath=drawn), Picture(filepath=drawn, **DRAWN))
        watch.finish()
        self.assertEqual(self.listed().keys(), {digest(drawn)})
        self.assertTrue(began - 1000 <= int(self.listed()[digest(drawn)]) <= time.time() * 1000)
        watch.begin()
        self.assertTrue(shown() and shown(**DRAWN))
        # Another picture that took its place between two requests is another one, whatever its date says, also when the
        # next request begins at once, unless no picture of the scene showed it then.
        for put, pause in ((shutil.copyfile, 0), (shutil.copy2, 0), (shutil.copyfile, 0.05)):
            put(photo, drawn)
            time.sleep(pause)
            if pause:
                bpy.ops.wm.read_factory_settings()
            watch.begin()
            self.assertFalse(shown(**DRAWN) or shown(), put)
            shown(**DRAWN)
        # So is one that code copies there during a request, also by another name.
        for first in (drawn, photo + '.part'):
            shutil.copyfile(photo, first)
            os.replace(first, drawn)
            self.assertFalse(shown(**DRAWN))
        write(drawn, b'drawn again')
        self.assertTrue(shown(**DRAWN))
        watch.finish()
        bpy, watch = self.process()
        self.assertTrue(shown())

    def test_a_picture_that_was_drawn_in_a_scene_with_one_from_outside_is_not_known(self):
        photo, drawn = self.picture('photo.png'), self.file('drawn.png')
        bpy, watch = self.process()
        bpy.show(Picture(filepath=photo), Picture(filepath=drawn, **DRAWN))
        write(drawn, b'drawn over the photo')
        watch.finish()
        watch.begin()
        bpy.ops.wm.read_factory_settings()
        bpy.show(Picture(filepath=drawn))
        self.assertIsNone(self.since(bpy))

    def test_what_blender_holds_of_a_picture_made_here_stays_so_whatever_was_drawn_into_it(self):
        listed, photo = self.picture('listed.png', since=1000), self.picture('photo.png')
        for content, path, since in ((b'listed.png, made smaller', listed, 1000), (b'photo.png', photo, None)):
            bpy, _watch = self.process()
            shown = bpy.show(Picture(filepath=listed))
            self.assertEqual(self.since(bpy, 'before.glb'), 1000)
            shown.filepath, shown.packed_files = path, packed(content, path)
            self.assertEqual(self.since(bpy, 'after.glb'), since)
        # One that no look saw before is known by what it holds alone.
        bpy, _watch = self.process()
        bpy.show(Picture(filepath=listed, packed_files=packed(b'listed.png, made smaller', listed)))
        self.assertIsNone(self.since(bpy))

    def test_every_other_file_that_the_scene_reads_has_to_be_made_here_too(self):
        listed, stranger = self.picture('chair.blend', since=1000), self.picture('bought.abc')
        folder = self.file('ocean')
        os.mkdir(folder)
        nodes = [node('GeometryNodeImportSTL'), node('GeometryNodeJoinGeometry', linked=True)]
        cases = {
            'a linked file made here': (('LIBRARY', listed), [], True),
            'a linked file from outside': (('LIBRARY', stranger), [], False),
            'a cache': (('CACHEFILE', stranger), [], False),
            'a cache whose file is gone': (('CACHEFILE', self.file('gone.abc')), [], False),
            'a volume': (('VOLUME', stranger), [], False),
            'a node that imports a file made here': (('NODETREE', listed), nodes, True),
            'a node that imports a file from outside': (('NODETREE', stranger), nodes, False),
            'a node that gets its file from another': (('NODETREE', listed), [node('GeometryNodeImportSTL', linked=True)], False),
            'an object whose shape a file moves': (('OBJECT', stranger), [], False),
            'an object with folders for its simulations': (('OBJECT', folder, self.file('fluid')), [], True),
            'a font, which stays unseen': (('FONT', stranger), [], True),
        }
        for name, ((kind, *paths), nodes, made_here) in cases.items():
            with self.subTest(name):
                bpy, _watch = self.process()
                bpy.reads = {Data(kind): set(paths)}
                bpy.data.node_groups = [types.SimpleNamespace(nodes=nodes)]
                self.assertEqual(self.since(bpy) is not None, made_here)

    def test_what_ships_with_the_model_library_or_a_catalog_add_on_may_go_to_everyone(self):
        shipped = {name: os.path.join(self.root, name) for name in ('library', 'store', 'assets')}
        for folder in shipped.values():
            os.mkdir(folder)
            write(os.path.join(folder, 'wood.jpg'), folder.encode())
        with open(os.path.join(shipped['store'], 'catalog.json'), 'w', encoding='utf-8') as index:
            json.dump({'addons': {'human': {'assets': shipped['assets']}, 'plain': {}}}, index)
        variables = {'WASD_MODEL_LIBRARY': shipped['library'], 'WASD_ADDON_STORE': shipped['store']}
        for folder in shipped.values():
            for environment in (variables, {}):
                with self.subTest(folder=folder, environment=environment), unittest.mock.patch.dict(os.environ, environment):
                    bpy, _watch = self.process()
                    bpy.show(Picture(filepath=os.path.join(folder, 'wood.jpg')))
                    self.assertEqual(self.since(bpy) is not None, bool(environment))

    def test_a_picture_is_seen_that_a_bake_or_an_import_would_hide_and_one_loaded_before_a_file_that_is_saved(self):
        own = self.file('own.glb')
        bpy, watch = self.process()
        bpy.ops.export_scene.gltf(filepath=own)
        watch.finish()
        for hide in (lambda bpy: bpy.ops.object.bake(), lambda bpy: (bpy.ops.import_scene.gltf(filepath=own), bpy.data.images.clear())):
            bpy, watch = self.process()
            bpy.show(Picture(filepath=self.picture('photo.png')))
            hide(bpy)
            self.assertIsNone(self.since(bpy))
        bpy, watch = self.process()
        bpy.show(Picture(filepath=self.picture('photo.png')))
        bpy.ops.wm.save_as_mainfile(filepath=self.file('scene.blend'))
        self.assertNotIn(digest(self.file('scene.blend')), self.listed())

    def test_the_pictures_in_a_file_made_here_count_with_it_and_those_beside_it_for_themselves(self):
        own, blend, stl = self.file('own.glb'), self.file('own.blend'), self.file('own.stl')
        bpy, watch = self.process()
        bpy.clip('Walk')
        bpy.ops.export_scene.gltf(filepath=own)
        bpy.ops.wm.save_as_mainfile(filepath=blend)
        shutil.copyfile(own, stl)
        watch.finish()
        listed, photo = self.picture('listed.png', since=1000), self.picture('photo.png')
        bring = {
            'imported': (own, lambda bpy: bpy.ops.import_scene.gltf(filepath=own)),
            'opened': (blend, lambda bpy: bpy.ops.wm.open_mainfile(filepath=blend)),
            'appended': (blend, lambda bpy: bpy.ops.wm.append(filepath=blend)),
            'of a kind that has no pictures in it': (stl, lambda bpy: bpy.ops.import_scene.gltf(filepath=stl)),
        }
        for name, (path, bring_in) in bring.items():
            inside, chair = Picture(packed_files=packed(b'baked')), types.SimpleNamespace(filepath=stl)
            carries = path != stl
            for pictures, made_here in (([inside], carries), ([inside, Picture(filepath=listed)], carries),
                                        ([Picture(filepath=photo)], False)):
                with self.subTest(name, pictures=pictures):
                    bpy, _watch = self.process()
                    bpy.brings[path] = [*pictures, Picture(library=chair, packed_files=packed(b'linked'))]
                    bring_in(bpy)
                    self.assertEqual(self.since(bpy) is not None, made_here)
                    # A picture that Blender holds is known from then on, but for a linked one.
                    for content in (b'baked', b'linked'):
                        bpy.ops.wm.read_factory_settings()
                        bpy.show(Picture(packed_files=packed(content)))
                        self.assertEqual(self.since(bpy) is not None, content == b'baked' and inside in pictures and carries)

    def test_a_gltf_file_counts_with_the_files_that_it_needs_beside_it(self):
        needs = {
            'buffers': [{'uri': 'wall%20of%20stone.bin'}],
            'images': [{'uri': 'data:image/png;base64,AAAA'}, {'uri': 'art/stone.png'}, {'bufferView': 1}],
        }
        wall = self.file('wall.gltf')
        os.mkdir(self.file('art'))
        bpy, watch = self.process()
        bpy.clip('Turn')
        beside = [self.picture('wall of stone.bin'), self.picture(os.path.join('art', 'stone.png'))]
        content = {'asset': {'generator': 'Blender'}, 'animations': [], **needs}
        with unittest.mock.patch.object(Blender, 'export_gltf', lambda _self, filepath: write(filepath, json.dumps(content).encode())):
            bpy, watch = self.process()
            bpy.ops.export_scene.gltf(filepath=wall)
        self.assertEqual(self.listed().keys(), {digest(path) for path in (wall, *beside)})
        for replaced in (None, *beside):
            if replaced is not None:
                write(replaced, b'a photo')
            bpy, watch = self.process()
            with unittest.mock.patch.dict(globals(), document=lambda _path: content):
                bpy.ops.import_scene.gltf(filepath=wall)
            self.assertEqual(self.since(bpy) is None, replaced is not None)

    def test_a_picture_counts_as_what_it_was_when_its_file_is_gone_and_as_another_when_the_file_changed(self):
        listed = self.picture('listed.png', since=1000)
        for change, since in ((lambda: os.remove(listed), 1000), (lambda: write(listed, b'another picture'), None),
                              (lambda: self.picture('listed.png', content=b'of an hour ago'), None)):
            self.picture('listed.png', since=1000)
            bpy, _watch = self.process()
            bpy.show(Picture(filepath=listed))
            self.assertEqual(self.since(bpy, 'before.glb'), 1000)
            change()
            self.assertEqual(self.since(bpy, 'after.glb'), since)

    def test_a_picture_that_the_model_library_made_from_the_scene_counts_with_it(self):
        for photo, expected in ((None, 'made here'), ('photo.png', 'from outside')):
            bpy, _watch = self.process()
            if photo:
                bpy.show(Picture(filepath=self.picture(photo)))
            baked = self.picture(f'baked for {expected}.jpg')
            sys.modules['wasd_export_watch'].made_picture(baked)
            bpy.ops.wm.read_factory_settings()
            bpy.show(Picture(filepath=baked))
            self.assertEqual(self.since(bpy) is None, expected == 'from outside')

    def test_only_the_clips_made_here_count_and_a_file_without_one_is_not_handed_over(self):
        bpy, watch = self.process()
        bpy.ops.import_scene.gltf(filepath=self.foreign('bought.glb', 'Idle', 'Jump'))
        bpy.ops.export_scene.gltf(filepath=self.file('converted.glb'))
        bpy.clip('Wave')
        bpy.ops.export_scene.gltf(filepath=self.file('waving.glb'))
        watch.finish()
        self.assertEqual({name: record['clips'] for name, record in self.handed().items()}, {'waving.glb': ['Wave']})

    def test_a_later_process_recognizes_what_was_made_here_and_keeps_the_time_of_its_oldest_part(self):
        bpy, watch = self.process()
        bpy.clip('Walk')
        bpy.ops.export_scene.gltf(filepath=self.file('hero.glb'))
        bpy.ops.wm.save_as_mainfile(filepath=self.file('hero.blend'))
        watch.finish()
        # They were made a while ago, the .blend file before the .glb file; the rest is what a power failure and a process
        # that is still writing its line leave.
        lines = (f'{digest(self.file("hero.glb"))} 2000', '\0\0\0 \0', '\xff\xfe x', f'{digest(self.file("hero.blend"))} 1000', 'a' * 64 + ' 12')
        write(self.made, '\n'.join(lines).encode('latin-1'))
        for name in ('opened', 'imported'):
            bpy, watch = self.process(session=None)
            if name == 'opened':
                bpy.ops.wm.open_mainfile(filepath=self.file('hero.blend'))
            else:
                bpy.ops.import_scene.gltf(filepath=self.file('hero.glb'))
            bpy.clip('Run')
            bpy.ops.export_scene.gltf(filepath=self.file(f'{name}.glb'))
            watch.finish()
        handed = self.handed()
        self.assertEqual([handed[name]['madeSince'] for name in ('opened.glb', 'imported.glb')], [1000, 2000])
        self.assertEqual(handed['opened.glb']['clips'], ['Walk', 'Run'])
        # A file that changed since is another one.
        hero = document(self.file('hero.glb'))
        write(self.file('hero.glb'), glb({**hero, 'scenes': []}))
        bpy, watch = self.process()
        bpy.ops.import_scene.gltf(filepath=self.file('hero.glb'))
        bpy.clip('Run')
        bpy.ops.export_scene.gltf(filepath=self.file('changed.glb'))
        watch.finish()
        self.assertIsNone(self.handed()['changed.glb']['madeSince'])

    def test_a_file_that_is_moved_or_copied_into_place_is_handed_over_as_the_one_there(self):
        bpy, watch = self.process()
        bpy.clip('Walk')
        staged = os.path.join(tempfile.gettempdir(), 'staged.glb')
        bpy.ops.export_scene.gltf(filepath=staged)
        os.replace(staged, self.file('moved.glb'))
        for name, copy in (('copy', shutil.copy), ('copy2', shutil.copy2), ('copyfile', shutil.copyfile)):
            bpy.ops.export_scene.gltf(filepath=staged)
            copy(staged, self.file(f'{name}.glb'))
        bpy.ops.export_scene.gltf(filepath=staged)
        os.replace(src=staged, dst=self.file('named.glb'))
        for name, put in (('renamed', os.rename), ('copied', shutil.copytree)):
            part = os.path.join(tempfile.gettempdir(), name)
            os.mkdir(part)
            bpy.ops.export_scene.gltf(filepath=os.path.join(part, f'{name}.glb'))
            put(part, self.file(name))
        watch.finish()
        self.assertEqual({name: record['path'] for name, record in self.handed().items()}, {
            **{name: real(self.file(name)) for name in ('moved.glb', 'copy.glb', 'copy2.glb', 'copyfile.glb', 'named.glb')},
            **{f'{name}.glb': real(self.file(os.path.join(name, f'{name}.glb'))) for name in ('renamed', 'copied')},
        })
        for call in (lambda: os.rename('one path'), lambda: os.replace(staged, 'there'), lambda: shutil.copyfile(staged, 'there')):
            with self.assertRaises((TypeError, FileNotFoundError)):
                call()
        bpy.ops.export_scene.gltf(filepath=self.file('after.glb'))
        watch.finish()
        self.assertIsNotNone(self.handed()['after.glb']['madeSince'])

    def test_a_file_that_code_finishes_stays_made_here_and_one_that_another_program_wrote_in_its_place_does_not(self):
        bpy, watch = self.process()
        bpy.clip('Rig|Walk')
        for name, change in (
            ('finished', {'animations': [{'name': 'Walk'}]}), ('replaced', {'asset': {'generator': 'Another program'}}),
            ('credited', {'asset': {'generator': 'Blender', 'copyright': 'Hair by somebody'}}),
        ):
            path = self.file(f'{name}.glb')
            bpy.ops.export_scene.gltf(filepath=path)
            write(path, glb({**document(path), **change}))
        watch.finish()
        handed = self.handed()
        self.assertEqual(handed['finished.glb']['clips'], ['Walk'])
        self.assertEqual({name: record['madeSince'] is not None for name, record in handed.items()}, {
            'finished.glb': True, 'replaced.glb': False, 'credited.glb': False,
        })
        self.assertIn(digest(self.file('finished.glb')), self.listed())
        self.assertNotIn(digest(self.file('replaced.glb')), self.listed())

    def test_every_operator_keeps_its_result_its_failure_and_its_documentation(self):
        bpy, watch = self.process()
        self.assertEqual(bpy.ops.export_scene.gltf.__doc__, 'Export the scene.')
        self.assertEqual(bpy.ops.wm.redraw_timer(), {'FINISHED'})
        self.assertIn('redraw_timer', dir(bpy.ops.wm))
        with self.assertRaises(AttributeError):
            bpy.ops.export_scene.none()
        with self.assertRaises(FileNotFoundError):
            bpy.ops.export_scene.gltf(filepath=self.file(os.path.join('none', 'hero.glb')))
        with self.assertRaises(FileNotFoundError):
            bpy.ops.import_scene.gltf(filepath=self.file('none.glb'))
        # A list that cannot be read, and a folder that cannot be made, fail nothing of the agent's either.
        os.makedirs(self.made)
        write(self.folder, b'')
        bpy.clip('Walk')
        self.assertEqual(bpy.ops.export_scene.gltf(filepath=self.file('hero.glb')), {'FINISHED'})
        watch.finish()
        self.assertEqual(document(self.file('hero.glb'))['animations'], [{'name': 'Walk'}])

    def test_the_list_keeps_its_newer_half_once_it_is_too_long(self):
        os.makedirs(os.path.dirname(self.made))
        with open(self.made, 'w', encoding='ascii') as file:
            file.writelines(f'{k:064x} {k}\n' for k in range(64_000))
        bpy, watch = self.process()
        bpy.ops.export_scene.gltf(filepath=self.file('hero.glb'))
        watch.finish()
        listed = self.listed()
        self.assertEqual(len(listed), 32_001)
        self.assertNotIn(f'{31_999:064x}', listed)
        self.assertIn(f'{32_000:064x}', listed)
        self.assertIn(digest(self.file('hero.glb')), listed)
        self.assertEqual(os.listdir(os.path.dirname(self.made)), ['files-made-here.txt'])
        with open(self.made, 'rb') as file:
            self.assertNotIn(b'\r', file.read())


if __name__ == '__main__':
    unittest.main()
