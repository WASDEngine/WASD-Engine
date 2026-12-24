"""WASD's headless MPFB human creator."""

from contextlib import contextmanager, redirect_stdout
from io import StringIO
from pathlib import Path

import bpy

from . import complexion, design, expressions, hair as styling, wardrobe, delivery

PRESETS = tuple(design.PRESETS)
EXPRESSIONS = expressions.EXPRESSIONS
FACE_SHAPES = expressions.SHAPES
EYE_COLORS = tuple(complexion.IRISES)
HAIR_COLORS = tuple(design.COLORS)
PARTS = {"eyes": "Eyes", "brows": "Eyebrows", "lashes": "Eyelashes", "teeth": "Teeth",
         "tongue": "Tongue", "proxy": "Proxymeshes", "hair": "Hair"}


def configure(services, assets):
    global _services, _assets
    _services, _assets = services, assets


@contextmanager
def _scene(*, temporary=False):
    """Undo failed builds and release the entire temporary cast after a file-only call."""
    groups = ("objects", "meshes", "armatures", "materials", "images", "textures", "node_groups", "actions", "collections")
    stores = [getattr(bpy.data, name) for name in groups]
    existing = {item for store in stores for item in store}
    selected = list(bpy.context.selected_objects)
    active = bpy.context.view_layer.objects.active
    if bpy.context.mode != "OBJECT":
        raise ValueError("Create a human in Object mode.")
    # MPFB's MaterialService purges every unused material in the file when
    # replacing a skin. Keep the caller's unassigned swatches alive during it.
    swatches = [mat for mat in bpy.data.materials if not mat.users and not mat.library]
    done = False
    try:
        for mat in swatches:
            mat.use_fake_user = True
        yield
        done = True
    finally:
        for mat in swatches:
            mat.use_fake_user = False
        if temporary or not done:
            created = [item for store in stores for item in store if item not in existing]
            if created:
                bpy.data.batch_remove(ids=created)
            for obj in selected:
                obj.select_set(True)
            bpy.context.view_layer.objects.active = active


def _make(spec, engine):
    body = design.body_mesh(_services, spec)
    people = _services.HumanService
    paths = spec["paths"]
    quality = spec["quality"]
    # A cinematic actor is a hero with larger skin maps and clothes at their full size.
    look = "hero" if quality == "cinematic" else quality
    body["wasd_quality"] = quality
    body["wasd_engine"] = engine
    body["wasd_credit"] = delivery.credits(spec)
    complexion.sculpt(body, spec["scan"])
    people.add_builtin_rig(body, spec["rig"])

    def attach(kind, path):
        return people.add_mhclo_asset(path, body, asset_type=kind, subdiv_levels=0)

    proxy = attach("Proxymeshes", paths["proxy"]) if "proxy" in paths else None
    people.set_character_skin(paths["skin"], body, skin_type="GAMEENGINE", material_instances=False)
    parts = {key: attach(kind, paths[key]) for key, kind in PARTS.items() if key != "proxy" and key in paths}
    contacts = styling.features(body, parts.get("brows"), parts.get("lashes"), color=spec["color"],
                                seed=spec["seed"], male=spec["male"], groom_brows=spec["groom_brows"],
                                groom_lashes=spec["groom_lashes"])
    complexion.finish(body, parts["eyes"], scan=spec["scan"], iris=spec["eyes"], size=design.MAPS[quality],
                      seed=spec["seed"], age=spec["age"], makeup=spec["makeup"], contacts=contacts)
    if proxy:
        proxy.data.materials.clear()
        proxy.data.materials.append(body.active_material)
    if spec["adult"]:
        visible = proxy or body
        visible.data.name = "WASD_Adult_" + visible.data.name
    if spec["hair"]:
        styling.style(body, parts.get("hair"), cut=spec["hair"], color=spec["color"], seed=spec["seed"],
                      quality=look, engine=engine)
    for name, path in spec["clothes"]:
        wardrobe.dress(attach("Clothes", path), name, look)
    return body


def human(gender="female", age=27, ethnicity="caucasian", *, engine="godot", **options):
    """Make an editable human. Its parent is the rig. Call add_face before export."""
    design.choice("engine", engine, ("godot", "unreal"))
    spec = design.recipe(_assets, EYE_COLORS, gender, age, ethnicity, **options)
    with _scene():
        return _make(spec, engine)


def _parts(body):
    if body.type != "MESH" or not body.parent or body.parent.type != "ARMATURE":
        raise ValueError("Expected a rigged MPFB body from human().")
    return {_services.ObjectService.get_object_type(obj): obj for obj in body.parent.children
            if obj.type == "MESH" and obj != body}


def add_face(body, shapes=None, eye_bones=True):
    """Bind gaze bones and fitted expressions once, while the joint helpers are still present."""
    family = _parts(body)
    if "Proxymeshes" in family:
        raise ValueError("Crowd proxies have no face controls. Use quality='game' or 'hero'.")
    parts = {key: family[kind] for key, kind in PARTS.items() if kind in family}
    return expressions.animate(_services, body, parts, shapes, eye_bones)


def export(body, path, texture_size=None, *, refine=None):
    """Write this rig, its parts, props on its bones, and its own animation clips without altering the working meshes.

    Set hide_viewport on a part to leave it out.
    """
    return delivery.write(body, _parts(body), path, texture_size, refine)


@contextmanager
def _progress():
    """Keep execute_python replies small. Pass through unexpected warnings and failures."""
    output = StringIO()
    done = False
    try:
        with redirect_stdout(output):
            yield
        done = True
    finally:
        # The pinned system assets always trigger MPFB's bump map alias and the
        # exporter's four-weight normalization and shared image sampler notices.
        routine = ("| INFO:", "[INFO ]", "INFO Draco is available", "INFO MeshOptimizer is available",
                   "Creating game engine skin material",
                   "Patching input material line to cater for non-normalized key",
                   "More than one shader node tex image used for a texture",
                   "There are more than 4 joint vertex influences")
        for line in output.getvalue().splitlines():
            if line and (not done or not any(message in line for message in routine)):
                print(line)


def create(path, preset="lead", *, engine="godot", quality="hero", cc0=False, capture=None, **overrides):
    """Produce a complete GLB in one call and leave the worker ready for another character.

    capture=False leaves out the 52 facial capture controls that a hero or game character has.
    """
    if capture is not None and type(capture) is not bool:
        raise ValueError("capture must be True or False.")
    design.choice("engine", engine, ("godot", "unreal"))
    design.choice("preset", preset, PRESETS)
    delivery.destination(path)
    params = dict(design.PRESETS[preset])
    ancestry = design.blend(overrides.get("ethnicity", params.get("ethnicity", "caucasian")))
    # The strands of a crop are straight. For an African actor it counts as hair that nobody named.
    if params.get("hair") == "crop" and max(ancestry, key=ancestry.get) == "african":
        params["hair"] = None
    # Changing tier or license must never accidentally select a credited portrait style.
    # The nearest system cut keeps the actor recognizable.
    if (cc0 or quality == "crowd" or overrides.get("detail") == "low" or
            overrides.get("anatomy") == "legacy" or design.number("age", overrides.get("age", 27), 12, 90) < 18):
        params["hair"] = design.SYSTEM.get(params.get("hair"))
    params.update(overrides)
    spec = design.recipe(_assets, EYE_COLORS, quality=quality, cc0=cc0, **params)
    if capture and spec["quality"] == "crowd":
        raise ValueError("Crowd proxies have no face controls. Use quality='game' or 'hero'.")
    with _progress(), _scene(temporary=True):
        body = _make(spec, engine)
        chosen = EXPRESSIONS if capture is False else None
        shapes = [] if spec["quality"] == "crowd" else add_face(body, chosen)["shapes"]
        report = export(body, path)
        result = dict(path=str(Path(path)), bones=report["bones"], expressions=len(shapes),
                      triangles=sum(report["triangles"].values()), bytes=report["bytes"])
        result.update({key: report[key] for key in ("credit", "note") if key in report})
        return result
