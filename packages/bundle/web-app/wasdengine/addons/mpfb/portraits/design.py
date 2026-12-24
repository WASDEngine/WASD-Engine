"""Resolve a short casting brief into a reproducible body, face, wardrobe and export budget."""

import random
from collections.abc import Mapping
from numbers import Integral, Real
from pathlib import Path

import numpy as np

GROOMS = ("cascade", "crop", "curls", "plaits")
CARDS = {"daisy": "elvs_daisy_hair", "sweep": "elvs_grump_hair", "braided_bun": "elvs_braid_bun"}
# The MakeHuman cut that a preset wears where its own hair's license or detail has no place.
SYSTEM = {"crop": "short01", "curls": "short01", "plaits": "bob02", "braided_bun": "ponytail01"}
COLORS = {
    "black": (.105, .077, .071), "dark": (.18, .12, .095), "brown": (.33, .207, .143),
    "auburn": (.43, .202, .12), "red": (.64, .29, .14), "blonde": (.74, .57, .39),
    "gray": (.48, .46, .43), "white": (.85, .82, .75),
}
MAPS = {"cinematic": 8192, "hero": 4096, "game": 1024, "crowd": 512}
# Pores, nails and folds are drawn in texels of this map. A hero keeps every one of them at half the size.
BAKE = 8192
RIGS = ("game_engine", "game_engine_with_breast")
ANCESTRY = ("african", "asian", "caucasian")
BUILD = ("height", "weight", "muscle", "proportions", "cupsize", "firmness")

# Independent controls let a change of clothes or hair leave the actor recognizable.
PRESETS = {
    "lead": dict(gender="female", age=29, eyes="hazel", hair_color="brown", face="oval", seed=17),
    "runner": dict(gender="female", age=24, ethnicity="african", hair="plaits", hair_color="black",
                   outfit="sport", build={"muscle": .74, "weight": .45}, face="heart", seed=41),
    "detective": dict(gender="male", age=43, hair="crop", hair_color="dark", eyes="green",
                      outfit="formal", face="angular", seed=31),
    "mechanic": dict(gender="male", age=35, ethnicity={"asian": 3, "caucasian": 1}, hair="crop",
                     hair_color="black", outfit="work", face="square", build={"muscle": .72}, seed=67),
    "director": dict(gender="female", age=51, ethnicity="asian", hair="braided_bun", hair_color="dark",
                     eyes="dark", outfit="formal", face="angular", seed=13),
    "mentor": dict(gender="male", age=68, ethnicity="african", hair="curls", hair_color="gray",
                   face="oval", outfit="formal", seed=23),
}

# Breadth, jaw, cheekbone relief, chin width, mouth width, nasal bridge.
FACES = {
    "oval": (-.12, -.12, .27, -.08, .12, -.05),
    "heart": (0, -.22, .37, -.24, .16, -.14),
    "square": (.13, .30, .16, .19, .23, .08),
    "angular": (-.09, .10, .43, .02, .09, .18),
    "round": (.17, -.08, .14, -.04, .06, -.11),
}


def choice(field, value, choices):
    if not isinstance(value, str) or value not in choices:
        raise ValueError(f"{field} must be one of {', '.join(choices)}.")
    return value


def number(field, value, low=0, high=1):
    if not isinstance(value, Real) or isinstance(value, bool) or not low <= value <= high:
        raise ValueError(f"{field} must be a number in [{low}, {high}].")
    return float(value)


def color(value):
    """The sRGB color of a name, or of three numbers that an alpha may follow."""
    if not isinstance(value, str) and hasattr(value, "__len__") and len(value) in (3, 4):
        return tuple(number("hair_color", v) for v in tuple(value)[:3])
    return COLORS[choice("hair_color", value, COLORS)]


def blend(value):
    if not isinstance(value, Mapping):
        value = {choice("ethnicity", value, ANCESTRY): 1}
    if any(key not in ANCESTRY for key in value):
        raise ValueError(f"ethnicity shares use {', '.join(ANCESTRY)}.")
    shares = {key: number(key, value.get(key, 0), 0, 1e10) for key in ANCESTRY}
    total = sum(shares.values())
    if total == 0:
        raise ValueError("Give at least one ethnicity a positive share.")
    return {key: share / total for key, share in shares.items()}


def asset(root, folder, name, extension="mhclo"):
    """Allow names from this pack only. Resolve every path before creating Blender objects."""
    directory = root / folder
    if isinstance(name, str) and name and all(c.isalnum() or c in "_-" for c in name):
        path = directory / name / f"{name}.{extension}"
        if path.is_file():
            return str(path)
    available = sorted(p.stem for p in directory.glob(f"*/*.{extension}"))
    raise ValueError(f"Unknown {folder} asset {name!r}. Choose from {', '.join(available)}.")


def wardrobe(gender, outfit):
    styles = {
        "casual": (gender + "_casualsuit01", "shoes02"),
        "formal": (gender + "_elegantsuit01", "shoes01" if gender == "female" else "shoes04"),
        "work": ("male_worksuit01", "shoes02"),
        "sport": ("female_sportsuit01" if gender == "female" else "male_casualsuit04", "shoes05"),
    }
    if outfit is None:
        return styles["casual"]
    if isinstance(outfit, str):
        return styles.get(outfit, (outfit,))
    if isinstance(outfit, (list, tuple)) and all(isinstance(item, str) for item in outfit):
        return tuple(dict.fromkeys(outfit))
    raise ValueError("outfit must name a style, a garment, or a list of garments.")


def recipe(assets, irises, gender="female", age=27, ethnicity="caucasian", *, quality="hero",
           face=None, seed=0, build=None, eyes="brown", hair=None, hair_color=None, skin=None,
           outfit=None, brows=None, lashes=None, scan=None, makeup=None, looks=1.0,
           rig="game_engine", anatomy="natural", detail=None, cc0=False):
    # MakeHuman's own scale runs from 0 for female to 1 for male.
    if isinstance(gender, Real) and not isinstance(gender, bool):
        share = number("gender", gender)
    else:
        share = float(choice("gender", gender, ("female", "male")) == "male")
    male = share >= .5
    gender = "male" if male else "female"
    age = number("age", age, 12, 90)
    looks = number("looks", looks)
    makeup = number("makeup", (.08 if male else .27) if makeup is None else makeup)
    choice("eyes", eyes, irises)
    choice("rig", rig, RIGS)
    choice("anatomy", anatomy, ("natural", "legacy"))
    choice("quality", quality, MAPS)
    if detail is not None:
        if choice("detail", detail, ("high", "low")) == "low":
            quality = "crowd"
        elif quality == "crowd":
            raise ValueError("Choose detail='low' or omit detail for a crowd.")
    if seed is None:
        seed = 0
    if not isinstance(seed, Integral) or isinstance(seed, bool):
        raise ValueError("seed must be an integer, such as 7 or zlib.crc32(name.encode()).")
    if type(cc0) is not bool:
        raise ValueError("cc0 must be True or False.")
    frame = {}
    if build is not None:
        if not isinstance(build, Mapping):
            raise ValueError("build takes a dictionary of sliders.")
        frame = {choice("build", name, BUILD): number(name, value) for name, value in build.items()}
    ancestry = blend(ethnicity)
    group = max(ancestry, key=ancestry.get)
    if skin == "toon01":
        raise ValueError("Choose a textured skin such as young_asian_female.")
    if skin is None:
        stage = "young" if age < 40 else "middleage" if age < 62 else "old"
        skin = f"{stage}_{group}_{gender}"
    adult = age >= 18 and anatomy == "natural"
    crowd = quality == "crowd"
    if scan is None:
        scan = ("defined" if male else "soft") if adult and not crowd and not cc0 else False
    if scan is not False:
        choice("scan", scan, ("soft", "defined"))
        if crowd or not adult or cc0:
            raise ValueError("scan requires an adult, hero or game quality, and cc0=False.")
    if hair is None:
        # Hair follows the largest share of the ancestry, as the skin does.
        if group == "african":
            hair = "afro01"
        elif adult and not crowd and not cc0:
            hair = "crop" if male else "cascade"
        else:
            hair = "short02" if male else "long01"
    if hair_color is None:
        hair_color = "gray" if age >= 62 else "dark" if male or group == "african" else "brown"
    paths = {
        "skin": asset(assets, "skins", skin, "mhmat"),
        "eyes": asset(assets, "eyes", "low-poly" if crowd else "high-poly"),
    }
    if hair is not False:
        if not isinstance(hair, str):
            raise ValueError("hair takes a style name or False.")
        if hair in GROOMS or hair in CARDS:
            if cc0 or crowd or not adult:
                raise ValueError("Portrait hair requires a natural adult with hero or game quality and cc0=False.")
            if hair in CARDS:
                paths["hair"] = asset(Path(__file__).parent, ".", CARDS[hair])
        else:
            paths["hair"] = asset(assets, "hair", hair)
    if crowd:
        paths["proxy"] = asset(assets, "proxymeshes", "proxy741", "proxy")
    else:
        paths["teeth"] = asset(assets, "teeth", "teeth_base")
        paths["tongue"] = asset(assets, "tongue", "tongue01")
        if brows is not False:
            paths["brows"] = asset(assets, "eyebrows", brows or "eyebrow012")
        if lashes is not False:
            paths["lashes"] = asset(assets, "eyelashes", lashes or ("eyelashes01" if male else "eyelashes02"))
    clothes = [(name, asset(assets, "clothes", name)) for name in wardrobe(gender, outfit)]
    if face is None:
        face = "angular" if male else "oval"
    return dict(paths=paths, clothes=clothes, face=choice("face", face, FACES), adult=adult,
                age=age, ancestry=ancestry, male=male, gender=share, frame=frame, seed=int(seed), looks=looks, rig=rig,
                eyes=eyes, groom_lashes=lashes is None, groom_brows=brows is None,
                hair=hair, color=color(hair_color), quality=quality, scan=scan, makeup=makeup)


def _resting_lips(xyz):
    # Close the sliver of daylight at the inner lip rims while keeping
    # the Cupid's bow and the jaw in the original fitted positions.
    middle = (xyz[474] + xyz[493]) * .5
    delta = xyz[:13380] - middle
    zone = np.exp(-np.sum((delta / [.018, .005, .003]) ** 2, axis=1))
    xyz[:13380, 2] -= .00055 * np.tanh(delta[:, 2] / .0005) * zone
    # The outside of a resting lip can meet while its inner edge still
    # exposes the teeth on either side of the cupid's bow. Seat the lower
    # rim against the upper, blending the lift out before the chin.
    upper = [522, 515, 516, 7268, 7262, 7263]
    inner = [517, 518, 519, 7264, 7265, 7266]
    edge = [487, 481, 475, 7242, 7236, 7230]
    pad = [488, 482, 476, 7243, 7237, 7231]
    gap = xyz[upper, 2] - np.maximum(xyz[inner, 2], xyz[edge, 2])
    seal = np.clip(gap + .0008, 0., .00145)
    xyz[inner, 2] += seal
    xyz[edge, 2] += .84 * seal
    xyz[pad, 2] += .36 * seal
    # Finish the seam at the corners where it turns back into the mouth.
    corners = [437, 444, 7197, 7204]
    above = [420, 433, 7180, 7193]
    lift = np.clip(xyz[above, 2] - xyz[corners, 2] + .00084, 0, .00255)
    xyz[corners, 2] += .66 * lift
    xyz[[438, 443, 7198, 7203], 2] += .51 * lift
    xyz[above, 2] -= .48 * lift
    xyz[[418, 436, 7178, 7196], 2] -= .26 * lift
    xyz[[3732, 10400], 2] -= .23 * lift[1::2]
    xyz[[429, 7189], 2] += .09 * lift[1::2]
    xyz[[3706, 10374], 2] += .29 * lift[1::2]
    xyz[[3707, 10375], 2] += .32 * lift[1::2]


def body_mesh(services, spec):
    """Fit the whole HM08 cage, including joint centers, before attaching any wearables or bones."""
    targets = services.TargetService
    age = spec["age"]
    male = spec["male"]
    seed = spec["seed"]
    rng = random.Random(f"build/{seed}")
    macro = targets.get_default_macro_info_dict()
    macro.update(gender=spec["gender"], race=spec["ancestry"],
                 age=(age - 1) / 48 if age < 25 else .5 + (age - 25) / 130)
    if spec["adult"]:
        macro.update(height=.53 + rng.uniform(-.065, .065), muscle=.57 + .06 * male + rng.uniform(-.08, .08),
                     weight=.5 + rng.uniform(-.065, .065), proportions=.60 + rng.uniform(-.06, .06))
    macro.update(spec["frame"])
    body = services.HumanService.create_human(macro_detail_dict=macro)
    if len(body.data.vertices) != 19158:
        raise ValueError("Expected the MPFB HM08 base mesh with helpers.")
    targets.bake_targets(body)

    # Correlated features prevent contradictory sliders. Use separate random streams
    # for proportions and asymmetry so an alternate outfit cannot reroll the face.
    rng = random.Random(f"face/{seed}")
    breadth, jaw, cheek, chin, mouth, nose = FACES[spec["face"]]
    strength = spec["looks"]
    stack = []
    def target(stem, value, directions=("decr", "incr")):
        suffix = directions[int(value > 0)]
        for side in ("l", "r") if "@" in stem else ("",):
            key = stem.replace("@", side) + "-" + suffix
            if abs(value) > .001:
                stack.append({"target": key, "value": min(abs(value), 1.)})

    target("head/head-scale-horiz", breadth + rng.uniform(-.13, .13))
    target("head/head-scale-vert", (.04 if spec["face"] != "round" else -.15) + rng.uniform(-.12, .12))
    target("chin/chin-bones", jaw + rng.uniform(-.16, .16))
    target("chin/chin-width", chin + rng.uniform(-.18, .18))
    target("chin/chin-prominent", .12 + rng.uniform(-.13, .13))
    target("cheek/@-cheek-bones", cheek * strength + rng.uniform(-.12, .12))
    target("cheek/@-cheek-volume", -.14 * strength + rng.uniform(-.22, .22))
    target("nose/nose-hump", nose + rng.uniform(-.16, .16))
    target("nose/nose-scale-horiz", rng.uniform(-.16, .16) - .08 * strength)
    target("nose/nose-scale-vert", rng.uniform(-.16, .16))
    target("nose/nose-point", rng.uniform(-.12, .22), ("down", "up"))
    target("mouth/mouth-scale-horiz", mouth + rng.uniform(-.12, .12))
    target("mouth/mouth-cupidsbow", .23 * strength)
    target("mouth/mouth-angles", .13 * strength + rng.uniform(-.09, .09), ("down", "up"))
    target("mouth/mouth-lowerlip-volume", rng.uniform(-.06, .23))
    target("mouth/mouth-upperlip-volume", rng.uniform(-.07, .22))
    target("eyes/@-eye-corner1", .16 * strength + rng.uniform(-.14, .14), ("down", "up"))
    target("eyes/@-eye-bag", -.56 * strength * min(1, (90 - age) / 50))
    target("eyes/@-eye-trans", rng.uniform(-.12, .15), ("in", "out"))
    for area in ("mouth-1", "nose-1", "cheek-1", "eye-5", "jaw-1"):
        target("asym/asym-" + area, rng.uniform(-.14, .14), ("l", "r"))
    if spec["adult"]:
        arms = rng.uniform(.03, .22)
        legs = rng.uniform(-.12, .13)
        for section in ("upper", "lower"):
            target(f"arms/measure-{section}arm-length", arms)
            target(f"legs/measure-{section}leg-height", legs)
    root = Path(services.LocationService.get_mpfb_data("targets"))
    for item in stack:
        targets.load_target(body, str(root / (item["target"] + ".target.gz")), weight=item["value"])
    targets.bake_targets(body)
    if spec["adult"]:
        # Widen the eye aperture with the eyeball and its fitting vertices together.
        # Blend smoothly through the socket and leave the nasal ridge in place.
        mesh = body.data
        xyz = np.empty((len(mesh.vertices), 3), np.float32)
        mesh.vertices.foreach_get("co", xyz.ravel())
        center = (xyz[6850] + xyz[6805]) * .5
        offset = xyz.copy()
        offset[:, 0] = abs(offset[:, 0])
        offset -= center
        side = np.sign(xyz[:, 0])
        weight = np.exp(-np.sum((offset / [.027, .038, .021]) ** 2, axis=1) ** 2)
        weight *= np.clip(abs(xyz[:, 0]) / .012, 0, 1) * strength
        xyz[:, 0] += side * weight * (.0013 + .08 * offset[:, 0])
        # Relax the upper eyelid only on a wide-open eye. Keep the corners
        # fixed and move neither the eyeball nor the gaze pivot.
        opening = xyz[6785, 2] - xyz[6828, 2]
        drop = np.clip((opening - .0077) * .61, 0, .00165)
        distance = offset[:13380] - (0, -.002, .0055)
        lid = np.exp(-np.sum((distance / [.011, .008, .005]) ** 2, axis=1))
        xyz[:13380, 2] -= lid * drop
        # Carry the lid forward over the corneal dome. Recess the fold just
        # above it, while leaving the lash roots and inner corner on the rim.
        fold = np.exp(-np.sum(((distance - (0, 0, .0018)) / (.012, .007, .0016)) ** 2, axis=1))
        xyz[:13380, 1] += (.00065 * fold - .00055 * lid) * strength
        _resting_lips(xyz)
        # MPFB stood the body on the ground before the leg targets changed its height. Carry the
        # helpers along, since the bones, clothes and proxy are fitted to them.
        xyz[:, 2] -= xyz[:13380, 2].min()
        mesh.vertices.foreach_set("co", xyz.ravel())
        mesh.update()
    return body
