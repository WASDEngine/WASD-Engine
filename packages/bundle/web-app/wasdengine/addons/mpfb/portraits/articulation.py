"""Fit the 52 facial capture channels to a baked HM08 character, in metres."""

import numpy as np

from . import gaze


_SINGLE = (
    "browInnerUp", "cheekPuff", "jawForward", "jawOpen", "mouthClose", "mouthFunnel",
    "mouthPucker", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
    "tongueOut",
)
_PAIRED = (
    "browDown", "browOuterUp", "cheekSquint", "eyeBlink", "eyeLookDown", "eyeLookIn",
    "eyeLookOut", "eyeLookUp", "eyeSquint", "eyeWide", "jaw", "mouth", "mouthDimple",
    "mouthFrown", "mouthLowerDown", "mouthPress", "mouthSmile", "mouthStretch",
    "mouthUpperUp", "noseSneer",
)
CHANNELS = _SINGLE + tuple(action + side for action in _PAIRED for side in ("Left", "Right"))
_UNITS = {
    "browDown": "eyebrows-*-down", "browOuterUp": "eyebrows-*-extern-up",
    "eyeBlink": "eye-*-closure", "eyeSquint": "eye-*-slit", "eyeWide": "eye-*-opened-up",
}
_OPEN = .26  # Rotation in radians about joint-mouth.


def _ramp(x):
    t = np.clip(x, 0, 1)
    return t * t * (3 - 2 * t)


class Face:
    """Keep the lips, teeth, tongue and chin in the same fitted jaw frame."""

    def __init__(self, points, unit, scale):
        self.points, self.unit, self.scale = points, unit, scale
        self.hinge = points[14590:14598].mean(axis=0)
        # Dimensionless coordinates in a reference head with a 40 mm mouth.
        width = (points[10374, 0] - points[3706, 0]) / 40
        height = (points[1, 2] - points[520, 2]) / 64
        self.x, self.y, self.z = ((points - points[520]) / (width, .001 * scale, height)).T
        self.slides = {
            "jawLeft": np.array([6, 0, 0]) * width,
            "jawRight": np.array([-6, 0, 0]) * width,
            "jawForward": np.array([0, -.006, 0]) * scale,
        }

    def jaw(self, vertices, name, angle):
        if name in self.slides:
            return vertices + self.slides[name]
        c, s = np.cos(angle), np.sin(angle)
        return (vertices - self.hinge) @ np.array([[1, 0, 0], [0, c, s], [0, -s, c]]) + self.hinge

    def tongue(self, rest, name, angle):
        moved = self.jaw(rest, name, angle)
        if name == "tongueOut":
            # Reach past the lower lip, flattening the blade as it passes
            # between the incisors. Keep the root attached to the mandible.
            depth = rest[:, 1] - rest[:, 1].min()
            blade = _ramp(1 - depth / (.052 * self.scale))
            lip = self.points[520]
            moved[:, 1] -= blade * (moved[:, 1].min() - lip[1] + .015 * self.scale)
            moved[:, 2] += blade * (.65 * (lip[2] - moved[:, 2]) - .0017 * self.scale)
            moved[:, 0] *= 1 - .14 * blade
        return moved

    def _open(self):
        # The sculpt distinguishes the two lip rims even where they touch.
        # Infer mandible influence from its projection along the opening arc.
        sculpt = self.unit("mouth-open")
        weight = np.clip((.4 * sculpt[:, 1] - sculpt[:, 2]) / (.035 * self.scale), 0, 1)
        arc = self.jaw(self.points, "jawOpen", _OPEN) - self.points
        return .40 * sculpt + .37 * weight[:, None] * arc, weight[:, None]

    def _field(self, weight, dx=0, dy=0, dz=0):
        return np.column_stack([weight * a for a in (dx, dy, dz)]) * (.001 * self.scale)

    def action(self, name, lift_cheeks):
        """Return a jaw angle and skin displacement. Positive X is character left."""
        x, y, z = self.x, self.y, self.z
        unit = self.unit
        side = 1 if name.endswith("Left") else -1
        half = "left" if side == 1 else "right"
        action = name.removesuffix("Left").removesuffix("Right")
        if action in _UNITS:
            delta = unit(_UNITS[action].replace("*", half)).copy()
            if action == "eyeBlink":
                gaze.close_lid(self.points, delta, side)
            return 0, delta
        if name == "browInnerUp":
            return 0, unit("eyebrows-left-inner-up") + unit("eyebrows-right-inner-up")
        if name in self.slides:
            return 0, self._open()[1] * self.slides[name]
        if name == "jawOpen":
            return _OPEN, self._open()[0]
        if name == "tongueOut":
            return .14, (.14 / _OPEN) * self._open()[0] + .19 * unit("mouth-part-later")

        def region(cx, cy, cz, rx, ry, rz):
            return np.exp(-(((x - cx) / rx)**2 + ((y - cy) / ry)**2 + ((z - cz) / rz)**2))

        if name == "mouthClose":
            # Paired corrective. With equal jawOpen the two rims travel
            # together, while the jaw and teeth remain fully articulated.
            seal = _ramp((31 - abs(x)) / 12) * _ramp((18 - abs(z)) / 15) * _ramp((22 - abs(y)) / 13)
            target = self._open()[0]
            contact = .64 * target[474] + .36 * target[493]
            return 0, seal[:, None] * (contact - target)
        if name == "cheekPuff":
            air = region(32 * np.sign(x), 13, 12, 17, 22, 21) * _ramp(abs(x) / 24)
            return 0, self._field(air, 6 * np.sign(x), -5, .6)
        if name == "mouthFunnel":
            return .045, .51 * unit("mouth-protusion") + .24 * unit("mouth-pursing")
        if name == "mouthPucker":
            return 0, .86 * unit("mouth-pursing")

        # Split the mouth by the sculpted opening, not by a horizontal
        # plane. The line between the lips curves differently on each head.
        part = unit("mouth-part-later")
        lips = _ramp((17 - abs(z)) / 11) * _ramp((19 - abs(y)) / 10)
        upper = lips * np.clip(part[:, 2] / (.007 * self.scale), 0, 1)
        lower = lips * np.clip(-part[:, 2] / (.011 * self.scale), 0, 1)
        if name.startswith("mouthRoll"):
            rim = upper if name.endswith("Upper") else lower
            return 0, self._field(rim, dy=4, dz=-.45 * z)
        if name == "mouthShrugLower":
            return 0, .83 * unit("mouth-eversion") + self._field(region(0, 3, -17, 17, 11, 10), dy=-2, dz=3)
        if name == "mouthShrugUpper":
            return 0, self._field(upper, dy=-2.6, dz=3.3) + .22 * unit("nose-compression")
        if action == "mouth":
            return 0, self._field(region(0, 2, 0, 31, 18, 17), dx=side * 7)
        if action == "cheekSquint":
            lift = region(side * 32, 9, 41, 17, 18, 16)
            return 0, self._field(lift, dy=-1.6, dz=3.6) + .31 * unit(f"eye-{half}-slit")
        if action == "noseSneer":
            return 0, .9 * unit(f"nose-{half}-elevation") + .42 * unit(f"nose-{half}-dilatation")

        if action == "mouthSmile":
            delta = .72 * unit("mouth-corner-puller") + .18 * unit("mouth-retraction")
            lift_cheeks(delta)
        elif action == "mouthFrown":
            delta = .87 * unit("mouth-depression")
        elif action == "mouthLowerDown":
            delta = .66 * lower[:, None] * part
        elif action == "mouthUpperUp":
            delta = .93 * unit("mouth-elevation")
        elif action == "mouthStretch":
            delta = .67 * unit("mouth-retraction") + self._field(region(side * 19, 7, 0, 14, 12, 12), side * 4, 0, -2)
        elif action == "mouthDimple":
            delta = self._field(region(side * 23, 8, 2, 9, 12, 10), side * 2, 3.5, .7)
        elif action == "mouthPress":
            delta = self._field(region(0, 2, 0, 23, 8, 9), dy=.85, dz=-.42 * z)
        else:
            raise ValueError(f"Unknown facial action {name}")
        return 0, delta * (.5 + .5 * np.tanh(side * x / 6))[:, None]
