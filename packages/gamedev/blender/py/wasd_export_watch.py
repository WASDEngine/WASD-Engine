"""Watches what a Blender process imports, opens, loads, saves, and exports, for the uploads of the 3D models and the
animations that agents make.

The worker script starts one ``Watch`` when the server asks for it in ``WASD_EXPORT_WATCH``, in a Session's worker and
in a script run alike, and calls ``begin`` at the beginning and ``finish`` at the end of each request or run. The watch
sees an export wherever it comes from: a tool, the code of ``execute_python``, or a script. Two things come of it:

- A ``.glb`` file with a clip that was made here is copied into a folder of its own in ``folder``, with
  ``export.json``, which says what the server needs to know of it (``src/animation-exports.ts``).
- The SHA-256 of each file that was written from a scene made here goes into the list ``made``, with the time when the
  oldest part of it was made. By it a later process recognizes the file when it opens or imports it, and the server the
  ``.glb`` file of a model that ``build_models`` built (``src/model-uploads.ts``). The plugins that make or download
  pictures add theirs to the same list (``game-mcp/src/made-here.ts``).

Other people may get a model or an animation only when every part of it was made here with WASD Engine's tools or is
free for everyone. So a scene counts as brought in once it gets something from a file that is neither in that list nor a
part of Blender, of the model library, or of a catalog add-on, until another file replaces the scene: a file that is
opened, imported, appended, or linked, a picture, a cache of moving shapes, a volume, or a file that a node imports. It
also counts so when the watch cannot tell, such as after a failure of its own, and while a person is in it whose hair or
skin needs a credit.

Blender tells nobody when a picture is loaded, so the watch looks at what the scene shows and reads before what may hide
some of it, a bake or an import, and before the scene is written to a file. It judges each file anew at every look, and
by what it holds alone: another file may have taken its place, whatever its date says. Only of a file into which Blender
just saved a picture that was drawn or baked in it does the watch go by the time, which has to lie in the request or the
run that it looks in; from then on it knows that file by what it holds too. A picture that a script loads and removes
between two looks, one that Python reads by itself, a font, and a file that code writes itself in the place of a picture
that Blender saved in the same request stay unseen.

The watch prints nothing, raises nothing, and leaves the result of every operator as it is. The file uses only the
standard library and Blender's own modules."""

import functools
import hashlib
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import time
import types
import urllib.parse
import uuid

import bpy

try:
    import _winapi
except ImportError:  # Only Windows' Python has it.
    _winapi = None

IMPORTS = ('import_anim', 'import_curve', 'import_mesh', 'import_scene')
EXPORTS = ('export_anim', 'export_mesh', 'export_scene')
MIXED = ('collection', 'wm')
"""The operator modules that hold only importers, only exporters, and both beside other operators."""

EXTENSIONS = ('.glb', '.gltf', '.fbx')
"""The extensions that an exporter may add to the path it was given."""

GLB_HEADER = struct.Struct('<4sIIII')
"""The magic, the version, and the length of a ``.glb`` file, then the length and the type of its first chunk, its
JSON."""

JSON_CHUNK = 0x4E4F534A
MAX_JSON_BYTES = 64 * 1024 * 1024

MAX_HASHED_BYTES = 256 * 1024 * 1024
"""The largest file that the list takes, which takes about a second to read; a larger one counts as brought in."""

MAX_LIST_BYTES = 4 * 1024 * 1024
"""The most bytes of the list, about 50,000 files, beyond which its older half goes."""

LISTED = re.compile(r'(?P<digest>[0-9a-f]{64}) (?P<since>[0-9]{1,15})\n')
"""A whole line of the list: another process may be writing the last one, and one that a computer wrote as its power
failed may hold anything."""

CREDIT = 'wasd_credit'
"""The property in which the character add-on keeps the credit that a person needs; empty for one that needs none."""

MODULE = 'wasd_export_watch'
"""The module under which a running watch is found (``wasd_model/common.py``)."""

TILE = '<UDIM>'
"""What stands for the number of a tile in the path of a picture of several files."""

CARRIERS = ('.blend', '.fbx', '.glb', '.gltf', '.usdz')
"""The extensions of the files that can have pictures in them, which Blender then holds itself."""

UNREAD = ('FONT', 'IMAGE', 'MESH', 'SOUND', 'TEXT')
"""The kinds of data whose files the watch does not take for files that the scene reads: pictures, which it judges by
themselves, the finer detail of a mesh, which comes with the mesh, and fonts, sounds, and scripts, which stay unseen."""

IMPORT_NODES = 'GeometryNodeImport'
"""How the types of the nodes begin that import a file, each of which gets its path through the first input."""

TICK_NS = 20_000_000
"""How far the time of a new file may lie behind the clock: Linux and Windows take that of their last tick."""

ADDON_STORE_VARIABLE = 'WASD_ADDON_STORE'
ADDON_STORE_INDEX = 'catalog.json'
"""The folder of the catalog's add-ons, as the worker script finds it, and its index, which names their asset packs."""

MODEL_LIBRARY_VARIABLE = 'WASD_MODEL_LIBRARY'
"""The folder of the ``wasd_model`` library, whose materials show CC0 photos that ship with it."""


def _now():
    """The time in milliseconds since 1970, as JavaScript counts it."""
    return int(time.time() * 1000)


def _real(path):
    """One name for each file: its absolute path without links, on Windows in one case."""
    return os.path.normcase(os.path.realpath(os.fsdecode(path)))


def _inside(path, folder):
    """Whether ``path`` is ``folder`` or lies in it, both as ``_real`` gives them."""
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)


def _is_temporary(path):
    """Whether ``path`` lies in this process's own folder for temporary files, which goes with the process."""
    return _inside(path, _real(tempfile.gettempdir()))


def _stamp(path):
    """When the file at ``path`` was changed and how large it is, or None without a file there."""
    try:
        found = os.stat(path)
    except OSError:
        return None
    return found.st_mtime_ns, found.st_size


def _sum(data):
    return hashlib.sha256(data).hexdigest()


def _digest(path):
    """The SHA-256 of the file at ``path``, or None for one that is too large for the list."""
    if os.path.getsize(path) > MAX_HASHED_BYTES:
        return None
    digest = hashlib.sha256()
    with open(path, 'rb') as file:
        while part := file.read(1024 * 1024):
            digest.update(part)
    return digest.hexdigest()


def _began_blank(image):
    """Whether ``image`` began as an empty picture in Blender, as the targets of bakes do, whatever it shows now. A
    loaded one keeps the pattern that Blender would generate in its place."""
    return image.generated_type == 'BLANK' and image.generated_width > 0


def _picture_files(image):
    """The files that ``image`` shows, as ``_real`` gives them; none without one, and none for a movie or a sequence,
    whose files Blender does not name."""
    if not image.filepath or image.source not in ('FILE', 'TILED'):
        return []
    path = bpy.path.abspath(image.filepath, library=image.library)
    paths = [path.replace(TILE, str(tile.number)) for tile in image.tiles] if image.source == 'TILED' else [path]
    return [_real(path) for path in paths]


def _read_files():
    """The files that the scene reads beside its pictures; None for one whose path a node gets from others."""
    found = []
    for item, paths in bpy.data.file_path_map().items():
        if item.id_type not in UNREAD:
            paths = [bpy.path.abspath(path, library=item.library) for path in paths if path]
            # An object also names the folders for what its simulations compute, which hold nothing until they have.
            found += [path for path in paths if item.id_type != 'OBJECT' or os.path.isfile(path)]
    nodes = [node for group in bpy.data.node_groups for node in group.nodes if node.bl_idname.startswith(IMPORT_NODES)]
    return found + [None for node in nodes if node.inputs[0].is_linked]


def _document(path):
    """The JSON of the glTF file at ``path``."""
    with open(path, 'rb') as file:
        if path.lower().endswith('.gltf'):
            return json.loads(file.read(MAX_JSON_BYTES))
        head = file.read(GLB_HEADER.size)
        if len(head) == GLB_HEADER.size:
            magic, _version, _length, size, kind = GLB_HEADER.unpack(head)
            if magic == b'glTF' and kind == JSON_CHUNK and size <= MAX_JSON_BYTES:
                return json.loads(file.read(size))
    raise ValueError(f'{path} is not a .glb file')


def _beside(path, document):
    """The files that the glTF file at ``path`` with the JSON ``document`` needs beside it: its data and its
    pictures."""
    uris = [part.get('uri', '') for kind in ('buffers', 'images') for part in document.get(kind, ())]
    return [_real(os.path.join(os.path.dirname(path), urllib.parse.unquote(uri))) for uri in uris
            if uri and not uri.startswith('data:')]


def _clip_names(document):
    return [str(clip.get('name', '')) for clip in document.get('animations', ())]


def _generator(document):
    return document.get('asset', {}).get('generator')


def _credited(document):
    """Whether a glTF file says that somebody has to be credited for it."""
    return bool(document.get('asset', {}).get('copyright'))


def _ships(path):
    """Whether the file at ``path`` came with Blender, the model library, or a catalog add-on, and so may go to
    others."""
    store = os.environ.get(ADDON_STORE_VARIABLE)
    index = os.path.join(store, ADDON_STORE_INDEX) if store else ''
    folders = [bpy.utils.resource_path('LOCAL'), os.environ.get(MODEL_LIBRARY_VARIABLE), store]
    folders += _asset_packs(index, _stamp(index))
    return any(_inside(path, _real(folder)) for folder in folders if folder)


@functools.lru_cache(maxsize=1)
def _asset_packs(index, stamp):
    """The folders of the asset packs that the store's ``index`` names, as it was at ``stamp``, None without one."""
    if stamp is None:
        return ()
    with open(index, encoding='utf-8') as file:
        return tuple(addon.get('assets') for addon in json.load(file)['addons'].values())


def _careful(method):
    """Keep a failure of one of the watch's methods from everyone: the scene then counts as brought in."""
    @functools.wraps(method)
    def run(self, *args, **options):
        try:
            return method(self, *args, **options)
        except Exception:  # noqa: BLE001 - whatever the watch cannot do, the agent's own work goes on.
            self.brought_in = True
            return None
    return run


class _Operator:
    """An operator whose calls go through ``run``; for everything else it is the operator itself."""

    def __init__(self, operator, run):
        self.__doc__ = operator.__doc__
        self._operator = operator
        self._run = run

    def __call__(self, *args, **kwargs):
        return self._run(self._operator, args, kwargs)

    def __getattr__(self, name):
        return getattr(self._operator, name)

    def __repr__(self):
        return repr(self._operator)


def _operators(real, run):
    """A stand-in for the operator module ``real``, whose operators go through what ``run`` gives for their names."""
    module = types.ModuleType(real.__name__)

    def find(name):
        operator = getattr(real, name)
        around = run(name)
        return operator if around is None else _Operator(operator, around)

    module.__getattr__ = find
    module.__dir__ = lambda: dir(real)
    return module


class Watch:
    """The watch of one Blender process. ``options`` come from the server: ``made``, the path of the list; ``folder``,
    where exports wait for their upload, absent when this process hands none over; ``session``, the id of the Session
    whose calls the process runs, or None; and ``maxBytes``, the largest file that is uploaded."""

    def __init__(self, options):
        self.made = options['made']
        self.folder = options.get('folder')
        self.session = options.get('session')
        self.max_bytes = options['maxBytes']
        self._new_scene()
        self.begin()
        # The handlers and the lists of Blender that hold them, from which an agent's code may take them.
        self.handlers = []
        # What this request or run wrote, by path.
        self.written = {}
        # The pictures that are known to be made here, by their SHA-256, with when their oldest part was made: those
        # that were drawn in this process, and those that Blender holds from a file made here.
        self.known = {}
        # The SHA-256 of each file that was judged, with its stamp then, by path.
        self.sums = {}
        # The list as it was last read, and the stamp of its file then.
        self.listed = {}
        self.listed_stamp = None

    def install(self):
        """Start watching: put stand-ins in the place of the operators that import and export and of the functions that
        move and copy files, and add handlers for .blend files, which stay when another file is opened."""
        for name in IMPORTS:
            setattr(bpy.ops, name, _operators(getattr(bpy.ops, name), lambda _name: self._import))
        for name in EXPORTS:
            setattr(bpy.ops, name, _operators(getattr(bpy.ops, name), lambda _name: self._export))
        for name in MIXED:
            setattr(bpy.ops, name, _operators(getattr(bpy.ops, name), self._either))
        # Blender calls its handler for bakes only for one that a person starts in its window.
        bpy.ops.object = _operators(bpy.ops.object, lambda name: self._bake if name == 'bake' else None)
        os.rename = self._followed(os.rename, self._moved)
        os.replace = self._followed(os.replace, self._moved)
        shutil.copyfile = self._followed(shutil.copyfile, self._copied)
        # On Windows, shutil.copy2, with which shutil.move copies a file to another drive, has the system make the copy.
        if hasattr(_winapi, 'CopyFile2'):
            _winapi.CopyFile2 = self._followed(_winapi.CopyFile2, self._copied)
        handlers = bpy.app.handlers

        @handlers.persistent
        def wasd_opened(path='', *_args):
            self._opened(path)

        @handlers.persistent
        def wasd_saved(path='', *_args):
            self._saved(path)

        @handlers.persistent
        def wasd_appended(context, *_args):
            self._appended(context)

        handlers.load_post.append(wasd_opened)
        handlers.save_post.append(wasd_saved)
        # An older Blender cannot tell when data is appended or linked, or which files a scene reads, so no scene there
        # is known to be made here.
        appended = getattr(handlers, 'blend_import_post', None)
        if appended is not None:
            appended.append(wasd_appended)
        self.handlers = [(handlers.load_post, wasd_opened), (appended or (), wasd_appended)]
        module = types.ModuleType(MODULE)
        module.made_picture = self.made_picture
        sys.modules[MODULE] = module

    # ---------------------------------------------------------------- what comes into the scene

    def _new_scene(self):
        """Forget the scene before: a new one is made here, from now on."""
        self.brought_in = False
        # When the oldest part of the scene was made.
        self.since = _now()
        # The actions, by session_uid, that came in with an imported file that was not made here.
        self.brought_clips = set()
        # The pictures, by session_uid, that a look found to be made here.
        self.own = set()
        # The SHA-256 of the files into which Blender saved pictures that were drawn in the scene.
        self.drawn = set()

    def _either(self, name):
        if name == 'read_homefile':
            return self._read_home
        if 'import' in name:
            return self._import
        return self._export if 'export' in name else None

    def _read_home(self, operator, args, kwargs):
        """Without a path this begins a new scene, as the handler for opened files notes; with one it opens that file,
        of which the handler is not told."""
        return self._import(operator, args, kwargs) if kwargs.get('filepath') else operator(*args, **kwargs)

    def _import(self, operator, args, kwargs):
        self._look()
        before = self._held()
        try:
            return operator(*args, **kwargs)
        finally:
            self._imported(kwargs, before)

    @_careful
    def _held(self):
        """The actions and the pictures in the scene, by session_uid."""
        return {item.session_uid for items in (bpy.data.actions, bpy.data.images) for item in items}

    @_careful
    def _imported(self, kwargs, before):
        path = os.fsdecode(kwargs.get('filepath') or '')
        folder = os.fsdecode(kwargs.get('directory') or os.path.dirname(path))
        paths = [os.path.join(folder, file['name']) for file in kwargs.get('files') or ()] or [path]
        if self._take_in(paths):
            self._came_in([image for image in bpy.data.images if image.session_uid not in before], paths)
        else:
            self.brought_clips.update({action.session_uid for action in bpy.data.actions} - before)

    @_careful
    def _opened(self, path):
        """Another scene replaced the one before: that of the file at ``path``, or a new one when it is empty."""
        self._new_scene()
        if path and self._take_in([path]):
            self._came_in(bpy.data.images, [path])

    @_careful
    def _appended(self, context):
        paths = {item.source_library.filepath for item in context.import_items}
        if self._take_in(paths):
            self._came_in([item.id for item in context.import_items if item.id_type == 'IMAGE'], paths)

    def _take_in(self, paths):
        """Note that the files at ``paths`` came into the scene; return whether all of them were made here."""
        return self._take([self._made_since(bpy.path.abspath(path)) if path else None for path in paths])

    def _take(self, known):
        """Note parts of the scene, of each of which ``known`` holds when the oldest part of it was made, None for one
        that was not made here; return whether all of them were."""
        if None in known:
            self.brought_in = True
            return False
        self.since = min([self.since, *known])
        return True

    def _came_in(self, images, paths):
        """Know what Blender holds of ``images``, which came with the files at ``paths``, as made here, as those files
        were. A picture beside them is judged by itself at the next look, and one that they link with the file that has
        it."""
        if all(path.lower().endswith(CARRIERS) for path in paths):
            for file in [file for image in images if not image.library for file in image.packed_files]:
                self.known.setdefault(_sum(file.packed_file.data), self.since)

    def _made_since(self, path):
        """When the oldest part of the file at ``path`` was made, if all of it was made here, a glTF file with what lies
        beside it; the present for a file that came with Blender or a catalog add-on, and None for any other."""
        path = _real(path)
        if _ships(path):
            return _now()
        known = [self._known(self._sum_of(path))]
        if path.lower().endswith('.gltf') and None not in known:
            known += [self._made_since(part) for part in _beside(path, _document(path))]
        return None if None in known else min(known)

    def _sum_of(self, path):
        """The SHA-256 of the file at ``path``, or for one that is gone of what a look found there last, since Blender
        may still show that; None for one that no look found and one that is too large for the list."""
        stamp = _stamp(path)
        seen, digest = self.sums.get(path, (None, None))
        if stamp not in (None, seen):
            digest = _digest(path)
            self.sums[path] = stamp, digest
        return digest

    def _known(self, digest):
        """When the oldest part of a file with this SHA-256 was made, or None for one that is not known to be made
        here."""
        since = self._list().get(digest, self.known.get(digest))
        return self.since if since is None and digest in self.drawn else since

    # ---------------------------------------------------------------- what it shows and reads

    @_careful
    def made_picture(self, path):
        """Note that the code of the caller made the picture file at ``path`` from the scene: loaded again, it counts as
        made when the oldest part of the scene was."""
        self._look()
        digest = self._sum_of(_real(path))
        if digest is not None and not self.brought_in:
            self.known.setdefault(digest, self.since)

    def _bake(self, operator, args, kwargs):
        self._look()
        return operator(*args, **kwargs)

    @_careful
    def _look(self):
        """Take in what the scene shows and reads now."""
        if self.brought_in:
            return
        self.drawn |= self._just_drawn()
        known = [self._picture_since(image) for image in bpy.data.images]
        known += [path and self._made_since(path) for path in _read_files()]
        if self._take(known):
            self.own = {image.session_uid for image in bpy.data.images}
            for digest in self.drawn:
                self.known.setdefault(digest, self.since)

    def _just_drawn(self):
        """The SHA-256 of the files into which Blender saved pictures of the scene since the request or run began."""
        drawn = [image for image in bpy.data.images if _began_blank(image) and not image.library]
        files = [path for image in drawn for path in _picture_files(image)]
        return {self._sum_of(path) for path in files if self._is_new(path)} - {None}

    def _is_new(self, path):
        """Whether the file at ``path`` was written since the request or run began, and is no copy of an older one."""
        stamp = _stamp(path)
        return stamp is not None and stamp[0] >= self.began and stamp != self.older.get(path)

    def _picture_since(self, image):
        """When the oldest part of what ``image`` shows was made, if all of it was made here, else None."""
        if image.packed_files:
            # What Blender holds of a linked picture is in the linked file, which is judged as one that the scene reads.
            known = [self.since if image.library else self._held_since(image, file) for file in image.packed_files]
        elif image.source in ('GENERATED', 'VIEWER') or (not image.filepath and _began_blank(image)):
            return self.since
        else:
            known = [self._made_since(path) for path in _picture_files(image)]
        return None if None in known else min(known, default=None)

    def _held_since(self, image, file):
        """The same of ``file``, one of those that Blender holds for ``image``. What it holds of a picture that is made
        here is as old as the scene, whatever was drawn or baked into it, unless it is what a file holds that is not
        known."""
        digest = _sum(file.packed_file.data)
        since = self._known(digest)
        if since is None and (image.session_uid in self.own or _began_blank(image)):
            path = file.filepath and _real(bpy.path.abspath(file.filepath))
            return None if path and self._sum_of(path) == digest else self.since
        return since

    def _made_here(self):
        """Whether everything in the scene was made here and needs no credit."""
        watching = all(handler in handlers for handlers, handler in self.handlers)
        return watching and not self.brought_in and not any(item.get(CREDIT) for item in bpy.data.objects)

    # ---------------------------------------------------------------- what goes out of it

    def _export(self, operator, args, kwargs):
        self._look()
        before = self._stamps(kwargs)
        result = operator(*args, **kwargs)
        self._exported(before)
        return result

    @_careful
    def _stamps(self, kwargs):
        """The files that an exporter may write for its ``filepath``, each with its stamp now."""
        if not kwargs.get('filepath'):
            return {}
        path = os.path.abspath(bpy.path.abspath(os.fsdecode(kwargs['filepath'])))
        return {name: _stamp(name) for name in (path, *(path + extension for extension in EXTENSIONS))}

    @_careful
    def _exported(self, before):
        for path, stamp in (before or {}).items():
            if _stamp(path) not in (None, stamp):
                self._write_down(path, _document(path) if path.lower().endswith(('.glb', '.gltf')) else {})

    @_careful
    def _saved(self, path):
        self._look()
        self._write_down(path, {})

    def _write_down(self, path, document):
        """Note the file at ``path``, which was written from the scene, and what a glTF file's JSON says of it."""
        real = _real(path)
        self.written[real] = file = {
            'name': os.path.basename(path), 'at': _now(), 'since': self.since, 'stamp': _stamp(real),
            'made_here': self._made_here() and not _credited(document), 'clips': self._own(_clip_names(document)),
            'generator': _generator(document),
        }
        if file['made_here']:
            self._add({self._sum_of(name): self.since for name in (real, *_beside(real, document))})

    def _own(self, names):
        """The clips among ``names`` that did not come in with an imported file. The exporter names a clip after its
        action or its NLA track."""
        brought = {action.name for action in bpy.data.actions if action.session_uid in self.brought_clips}
        if not brought:
            return names
        if len(brought) == len(bpy.data.actions):
            return []
        for owner in (*bpy.data.objects, *bpy.data.shape_keys):
            for track in owner.animation_data.nla_tracks if owner.animation_data else ():
                actions = {strip.action.session_uid for strip in track.strips if strip.action}
                if actions and actions <= self.brought_clips:
                    brought.add(track.name)
        return [name for name in names if name not in brought]

    def _followed(self, function, note):
        """``function``, which moves or copies a file, with ``note`` told of each call that worked: tools write a file
        under a temporary name or in a temporary folder and put it into place when it is whole."""
        @functools.wraps(function)
        def followed(*args, **options):
            result = function(*args, **options)
            if options.get('src_dir_fd') is None and options.get('dst_dir_fd') is None:
                note(*args, **options)
            return result
        return followed

    @_careful
    def _moved(self, src, dst, **_options):
        source, target = _real(src), _real(dst)
        for path in [path for path in self.written if _inside(path, source)]:
            file = self.written.pop(path)
            if path == source:
                file['name'] = os.path.basename(os.fsdecode(dst))
            self.written[target + path[len(source):]] = file
        if source in self.older:
            self.older[target] = self.older[source]

    @_careful
    def _copied(self, src, dst, *_flags, **_options):
        source, target = _real(src), _real(dst)
        file = self.written.get(source)
        if file is not None:
            self.written[target] = {**file, 'name': os.path.basename(os.fsdecode(dst))}
        if not self._is_new(source):
            self.older[target] = _stamp(target)

    # ---------------------------------------------------------------- the beginning and the end of a request or run

    @_careful
    def begin(self):
        """Note that a request or run begins: between two of them, files are written by others than Blender."""
        self.began = time.time_ns() - TICK_NS
        # The stamps of files that may be as young as that and are older all the same: those that drawn pictures of the
        # scene show now, and those that code copies to where they are.
        drawn = [image for image in bpy.data.images if _began_blank(image)]
        self.older = {path: _stamp(path) for image in drawn for path in _picture_files(image)}

    def finish(self):
        """Hand over what the request or run exported, as its files are now, and list the pictures that were drawn in
        it."""
        self._keep_drawn()
        self._hand_over_all()

    @_careful
    def _keep_drawn(self):
        if self._just_drawn() - self.known.keys():
            self._look()
        self._add(self.known)

    @_careful
    def _hand_over_all(self):
        written, self.written = self.written, {}
        for path, file in written.items():
            try:
                self._settle(path, file)
            except Exception:  # noqa: BLE001 - a file that is gone was an intermediate result, and others may be there.
                continue

    def _settle(self, path, file):
        changed = _stamp(path) != file['stamp']
        if not file['clips'] and not changed:
            return
        document = _document(path)
        # Code that finishes an exported file, as the character add-on's does, keeps the exporter's name in it; another
        # program's file that took its place has another.
        made_here = file['made_here'] and _generator(document) == file['generator'] and not _credited(document)
        if made_here and changed:
            self._add({self._sum_of(path): file['since']})
        names = _clip_names(document)
        if self.folder and names and file['clips'] and path.lower().endswith('.glb') and not _is_temporary(path):
            self._hand_over(path, {
                'name': file['name'], 'path': path, 'exportedAt': file['at'],
                'madeSince': file['since'] if made_here else None, 'session': self.session,
                'clips': [name for name in names if name in file['clips']] or names,
                'blender': '.'.join(str(part) for part in bpy.app.version),
            })

    def _hand_over(self, path, record):
        """Copy the file at ``path`` into a folder of its own, unless it is too large. The folder's name tells the
        server which of two exports of one Session to one path is the newer, and ``export.json``, which comes last, that
        the folder is whole: a folder that got its name only then could not be renamed on Windows while a virus scanner
        reads the new files."""
        if os.path.getsize(path) > self.max_bytes:
            return
        key = hashlib.sha256(json.dumps([self.session, path]).encode()).hexdigest()[:32]
        folder = os.path.join(self.folder, f'{key}-{record["exportedAt"]}')
        os.makedirs(folder, exist_ok=True)
        try:
            shutil.copyfile(path, os.path.join(folder, 'model.glb'))
            with open(os.path.join(folder, 'export.json'), 'w', encoding='utf-8') as file:
                json.dump(record, file)
        except OSError:
            shutil.rmtree(folder, ignore_errors=True)

    # ---------------------------------------------------------------- the list of files made here

    def _list(self):
        """The time when the oldest part was made of each file in the list, by its SHA-256."""
        stamp = _stamp(self.made)
        if stamp is None:
            return {}
        if stamp != self.listed_stamp:
            with open(self.made, encoding='ascii', errors='replace') as file:
                lines = [LISTED.fullmatch(line) for line in file]
            self.listed = {line['digest']: int(line['since']) for line in lines if line}
            self.listed_stamp = stamp
        return self.listed

    def _add(self, files):
        """Put files on the list that are not there yet, by their SHA-256, each with when its oldest part was made."""
        listed = self._list()
        added = [(digest, since) for digest, since in files.items() if digest is not None and digest not in listed]
        if not added:
            return
        os.makedirs(os.path.dirname(self.made), exist_ok=True)
        # The plugins read each line up to its line feed, so none may end as Windows ends one.
        with open(self.made, 'a', encoding='ascii', newline='\n') as file:
            file.write(''.join(f'{digest} {since}\n' for digest, since in added))
        if os.path.getsize(self.made) > MAX_LIST_BYTES:
            self._shorten([*listed.items(), *added])

    def _shorten(self, listed):
        """Leave the older half out of the list. On Windows this fails while another process reads it, and the next file
        that is added then tries again."""
        shorter = f'{self.made}.{uuid.uuid4()}'
        try:
            with open(shorter, 'w', encoding='ascii', newline='\n') as file:
                file.writelines(f'{digest} {since}\n' for digest, since in listed[len(listed) // 2:])
            os.replace(shorter, self.made)
        except OSError:
            if os.path.exists(shorter):
                os.remove(shorter)
