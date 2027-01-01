"""The character's joints, read off its outlines, the skeleton that goes there, and what each bone moves.

The bones have the names of MakeHuman's game rig, the one of ``game_create_human``, so that the add-ons that play clips
on those people play them on these characters too. A tail and a cape hang from chains of bones of their own, which no
clip moves: they follow the body, and a game can let them swing."""

import numpy as np

from .drawings import STEP
from .field import blur_line, label, runs
from .mesh import arrays

FINGERS = ('index', 'middle', 'ring', 'pinky')

LEAN = 0.325
"""How far the neck leans forward for its length, as in the reference pose of the clips: 18 degrees."""

CHAINS = {'tail': tuple(f'tail_0{i}' for i in range(1, 6)), 'cape': tuple(f'cloth_cape_0_{i}' for i in range(4))}
"""The bones of each hanging part, from the body outward. Those of the cape have the names by which the WASD Cloth
add-on finds the cloth of a skeleton."""

CARRIERS = {'tail': 'pelvis', 'cape': 'spine_03'}
"""The bone that carries each hanging part."""

ARMS = ('upperarm_', 'lowerarm_', 'hand_', 'thumb_', *(f'{finger}_' for finger in FINGERS))
"""How the names of an arm's bones begin."""

PULL = 0.3
"""Share of an arm's movement that the cape on the shoulder above it follows."""


def _parents():
    """Each bone's parent, parents first."""
    trunk = ('Root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head')
    parents = dict(zip(trunk[1:], trunk))
    for side in 'lr':
        for bones in (('spine_03', 'clavicle', 'upperarm', 'lowerarm', 'hand'),
                      ('pelvis', 'thigh', 'calf', 'foot', 'ball')):
            names = [bones[0], *(f'{bone}_{side}' for bone in bones[1:])]
            parents.update(zip(names[1:], names))
        for finger in ('thumb', *FINGERS):
            names = [f'hand_{side}', *(f'{finger}_0{i}_{side}' for i in (1, 2, 3))]
            parents.update(zip(names[1:], names))
    for part, chain in CHAINS.items():
        parents.update(zip(chain, (CARRIERS[part], *chain)))
    return parents


PARENTS = _parents()


def _fingers(cover, arm):
    """The fingers of one hand in the front outline: the thumb, or None, and the others from the top down, each as its
    root and its tip in cells."""
    (y, x), radius, sign = arm.palm, arm.radius, arm.sign
    top, bottom = int(max(0, (y - 5.5 * radius) * STEP)), int(min(cover.shape[0], (y + 4.5 * radius) * STEP))
    left, right = sorted(((x - sign * 1.6 * radius) * STEP, (x + sign * 6.5 * radius) * STEP))
    left, right = int(max(0, left)), int(min(cover.shape[1], right))
    mask = cover[top:bottom, left:right] > 0.5
    rows, columns = np.indices(mask.shape)
    down, out = rows - ((y + 0.5) * STEP - top), (columns - ((x + 0.5) * STEP - left)) * sign
    away = np.hypot(down, out) / (radius * STEP)
    ahead = out > -0.9 * radius * STEP
    best = []
    # Around the palm a circle that grows until it cuts the fingers apart.
    for cut in (1.15, 1.25, 1.35, 1.5, 1.65, 1.8, 2.0):
        parts, count = label(mask & (away > cut) & ahead)
        found = []
        for number in range(1, count + 1):
            finger = parts == number
            far = away[finger].max()
            near = finger & (away < cut + 0.22)
            if finger.sum() < 6 * (0.10 * radius * STEP) ** 2 or far < cut + 0.45 or not near.any():
                continue
            end = finger & (away > far - 0.18)
            found.append([np.array([rows[part].mean() + top, columns[part].mean() + left]) / STEP - 0.5
                          for part in (near, end)])
        if len(found) > len(best):
            best = found
        if len(found) >= 5:
            break

    def rises(finger):
        along = finger[1] - finger[0]
        return np.degrees(np.arctan2(-along[0], along[1] * sign))

    thumb = max(best, key=rises, default=None)
    if thumb is not None and rises(thumb) <= 32:
        thumb = None
    others = sorted((finger for finger in best if finger is not thumb), key=lambda finger: finger[0][0])
    return thumb, others[:4]


class Joints:
    """The bones' ends in meters, the character looking to -Y with its left at +X, and what was measured."""

    def __init__(self, figure, scale):
        self.figure, self.scale = figure, scale
        self.bones = {}
        """Head and tail of each bone by its name."""
        self.notes = {}
        self.chains = {}
        """For each hanging part how far along its bones a point at (row, z) is, counted in bones."""
        self._legs()
        self._trunk()
        self._arms()
        if figure.marks['tail']:
            self._tail()
        if figure.marks['cape']:
            self._cape()

    def _at(self, x, row, z):
        """A point in meters from cells: columns from the middle, a row, and z to the front."""
        return np.array([x, -z, self.figure.rows - row - 0.5]) * self.scale

    def _middle(self, row):
        return float(self.figure.middle[int(np.clip(row, 0, self.figure.rows - 1))])

    def _legs(self):
        """The hips, the knees, the ankles, and the feet, from where the outline of the legs parts."""
        figure = self.figure
        rows, half = figure.rows, figure.columns / 2
        mask = figure.front > 0.5
        trunk = mask & ~figure.limb
        pit, shoulder = figure.pit, self._shoulder()
        inner = np.abs(figure.across) < 0.35 * pit
        parted = [y for y in range(int(shoulder + 0.2 * rows), rows - 2)
                  if (~mask[y] & inner).any() and len(runs(trunk[y], 3)) >= 2
                  and any(run[1] <= half + 0.35 * pit for run in runs(mask[y]))]
        crotch = None
        if parted:
            parted = np.array(parted)
            breaks = np.where(np.diff(parted) > 3)[0]
            crotch = float(parted[breaks[-1] + 1] if len(breaks) else parted[0])
        tall = rows - shoulder
        measured = crotch is not None and 0.36 < (rows - crotch) / tall < 0.74
        if not measured:
            # A robe hides where the legs part.
            crotch = rows - 0.555 * tall
        leg = rows - crotch
        hip = crotch - 0.075 * leg - 0.01 * rows

        def middles(row):
            """The middle of the character's left and of its right leg in a row."""
            line = runs(trunk[int(np.clip(row, 0, rows - 1))], 2)
            sides = [[run for run in line if (sum(run) / 2 > half) == left] for left in (True, False)]
            if all(sides):
                return [sum(max(side, key=lambda run: run[1] - run[0])) / 2 - half for side in sides]
            if line:
                a, b = line[0][0] - half, line[-1][1] - half
                return [(a + 3 * b) / 4, (3 * a + b) / 4]
            return [0.4 * pit, -0.4 * pit]

        def mean(a, b):
            return np.mean([middles(row) for row in range(int(a), int(b))], 0)

        solid = figure.side > 0.5
        ankle = rows - 0.10 * leg
        if measured and leg > 0.3 * rows:
            low = int(rows - 0.16 * leg - 0.02 * rows)
            ankle = low + int(np.argmin(blur_line(solid[low:int(rows - 0.045 * leg)].sum(1), 1.5)))
        ankle = float(np.clip(ankle, rows - 0.17 * leg, rows - 0.07 * leg))
        knee = ankle + (hip - ankle) * 0.51
        foot = mean(0.955 * rows, rows - 1)
        thighs = knees = ankles = foot
        if measured:
            thighs = mean(crotch + 0.12 * leg, crotch + 0.3 * leg)
            knees = mean(knee - 0.03 * leg, int(knee + 0.03 * leg) + 1)
            ankles = mean(ankle - 2, ankle + 3)
        sole = [np.where(row)[0] for row in solid[int(rows - 0.05 * leg - 3):rows - 1] if row.any()]
        toe = np.mean([row[-1] for row in sole]) + 0.5 - figure.depth / 2
        heel = np.mean([row[0] for row in sole]) + 0.5 - figure.depth / 2
        z = float(np.clip(self._middle(ankle), heel + 0.15 * (toe - heel), heel + 0.5 * (toe - heel)))
        wide = (abs(thighs[0]) + abs(thighs[1])) / 2 * 0.86
        for i, (sign, side) in enumerate(((1, 'l'), (-1, 'r'))):
            top = self._at(sign * wide, hip, self._middle(hip))
            bend = self._at(sign * (0.35 * wide + 0.65 * abs(knees[i])), knee, self._middle(knee) + 0.006 * rows)
            joint = self._at(sign * abs(ankles[i]), ankle, z)
            ball = self._at(sign * abs(foot[i]), rows - 0.022 * leg - 1, z + 0.62 * (toe - z))
            tip = self._at(sign * abs(foot[i]), rows - 0.02 * leg - 1, toe - 0.06 * (toe - z))
            for bone, ends in (('thigh', (top, bend)), ('calf', (bend, joint)), ('foot', (joint, ball)),
                               ('ball', (ball, tip))):
                self.bones[f'{bone}_{side}'] = ends
        self.hip = hip
        self.notes['legs'] = 'measured' if measured else 'proportions'

    def _shoulder_of(self, arm):
        """The row of the joint that an arm hangs from."""
        line = np.clip((arm.top + arm.bottom) / 2, arm.palm[0] - 0.03 * self.figure.rows,
                       arm.palm[0] + 0.03 * self.figure.rows)
        return 0.5 * line + 0.5 * arm.palm[0]

    def _shoulder(self):
        return sum(self._shoulder_of(arm) for arm in self.figure.arms.values()) / 2

    def _trunk(self):
        """The pelvis, the spine, the neck, and the head, whose lower end is where the outline is narrowest."""
        figure = self.figure
        rows, half, shoulder, hip = figure.rows, figure.columns / 2, self._shoulder(), self.hip
        mask = figure.front > 0.5
        crown = int(np.where(mask.any(1))[0][0])
        above = shoulder - crown
        inner = mask & ~figure.limb & (np.abs(figure.across) < 1.6 * figure.pit)[None]
        high, low = int(shoulder - 0.45 * above), int(min(shoulder - 1, shoulder - 0.02 * rows))
        wide = [max((b - a for a, b in runs(line) if a < half + 4 and b > half - 4), default=999)
                for line in inner[high:low]]
        narrow = high + int(np.argmin(blur_line(wide, 2.0))) if wide else high
        chin = float(np.clip(narrow, crown + 0.55 * above, shoulder - 0.16 * above))
        neck = float(np.clip((shoulder + chin) / 2, shoulder - 0.10 * rows, shoulder - 0.02 * rows))
        pelvis = hip - 0.02 * rows
        span = pelvis - neck
        low_z = float(np.mean(figure.middle[int(hip - 0.05 * rows):int(hip + 0.03 * rows)]))
        top_z = float(np.mean(figure.middle[int(min(chin, neck)):int(max(chin, neck)) + 1]))
        top_z = low_z + float(np.clip(top_z - low_z, -0.17 * span, 0.17 * span))
        joints = [self._at(0, pelvis - span * share, low_z + (top_z - low_z) * share)
                  for share in (0, 0.22, 0.46, 0.72, 1)]
        for name, ends in zip(('pelvis', 'spine_01', 'spine_02', 'spine_03'), zip(joints, joints[1:])):
            self.bones[name] = ends
        skull = top_z + LEAN * (neck - chin)
        nod = self._at(0, chin, skull)
        self.bones['neck_01'] = joints[-1], nod
        self.bones['head'] = nod, self._at(0, max(crown + 2, chin - 0.5 * (chin - crown)), skull)

    def _arms(self):
        """The shoulders, the elbows, the wrists, and the fingers."""
        figure = self.figure
        rows, half, z = figure.rows, figure.columns / 2, figure.arm_z
        self.notes['fingers'] = []
        for sign, side in ((1, 'l'), (-1, 'r')):
            arm = figure.arms[sign]
            row, palm = self._shoulder_of(arm), arm.palm[0]
            pit, out = abs(arm.pit + 0.5 - half), abs(arm.palm[1] + 0.5 - half)
            shoulder = self._at(sign * pit, row, z)
            wrist = self._at(sign * (out - 1.12 * arm.radius), 0.75 * palm + 0.25 * row, z)
            elbow = shoulder + (wrist - shoulder) * 0.52
            elbow[1] += 0.006 * rows * self.scale
            self.bones[f'clavicle_{side}'] = self._at(sign * 0.18 * pit, row, z), shoulder
            self.bones[f'upperarm_{side}'] = shoulder, elbow
            self.bones[f'lowerarm_{side}'] = elbow, wrist
            self.bones[f'hand_{side}'] = wrist, self._at(sign * (out + 0.95 * arm.radius), palm, z)
            thumb, others = _fingers(figure.cover, arm)
            self.notes['fingers'].append(len(others) + (thumb is not None))
            named = [('thumb', thumb)] if thumb is not None else []
            for name, (root, tip) in named + list(zip(FINGERS, others)):
                is_thumb = name == 'thumb'
                root = root + (root - tip) * (0.30 if is_thumb else 0.12)
                ends = [self._at(*(root + (tip - root) * share)[::-1] + (0.5 - half, 0), z)
                        for share in ((0, 0.42, 0.72, 0.97) if is_thumb else (0, 0.46, 0.74, 0.97))]
                for i in range(3):
                    self.bones[f'{name}_0{i + 1}_{side}'] = ends[i], ends[i + 1]

    def _tail(self):
        """Joints at even steps along the tail, from the body to its tip."""
        figure = self.figure
        mask, body = figure.tail > 0.5, figure.side > 0.5
        rows, depth = np.indices(mask.shape)
        inside = mask & body
        if not inside.any() or not (mask & ~body).any():
            return
        # The root is the place inside the body that is furthest from the tail's outside.
        start = np.unravel_index(int(np.where(inside, depth, -1).argmax()), mask.shape)
        steps = _steps(mask, start)
        first, last = int(steps[mask & ~body & (steps >= 0)].min()), int(steps.max())
        if last - first < 10:
            return
        count = len(CHAINS['tail'])
        joints = []
        for share in np.linspace(0, 1, count + 1):
            near = np.abs(steps - (first + (last - first) * min(share, 0.985))) < 2
            near &= steps >= 0
            joints.append(self._at(0, rows[near].mean(), depth[near].mean() + 0.5 - figure.depth / 2))
        self.bones.update(zip(CHAINS['tail'], zip(joints, joints[1:])))
        cells = np.argwhere(steps >= 0)
        along = (steps[steps >= 0] - first) / (last - first) * count

        def reached(points):
            """Steps of the cell of the tail nearest to each point."""
            places = points + (0, figure.depth / 2 - 0.5)
            out = np.empty(len(places))
            for a in range(0, len(places), 512):
                gap = ((places[a:a + 512, None] - cells[None]) ** 2).sum(-1)
                out[a:a + 512] = along[gap.argmin(1)]
            return out

        self.chains['tail'] = reached

    def _cape(self):
        """Joints down the middle of the cape, from under the shoulders to its hem."""
        figure = self.figure
        covered = figure.cape.edge > 0
        levels = np.where(covered.any(1))[0]
        first, last = figure.axis + 0.04 * figure.rows, float(levels[-1])
        if last - first < 0.08 * figure.rows:
            return
        count = len(CHAINS['cape'])
        joints = []
        for share in np.linspace(0, 1, count + 1):
            row = int(np.clip(first + (last - first) * share, levels[0], levels[-1]))
            columns = np.where(covered[row])[0]
            column = columns[np.abs(columns - columns.mean()).argmin()]
            joints.append(self._at(columns.mean() + 0.5 - figure.columns / 2, row, figure.cape.back[row, column]))
        self.bones.update(zip(CHAINS['cape'], zip(joints, joints[1:])))
        self.chains['cape'] = lambda points: (points[:, 0] - first) / (last - first) * count

    def turn_hands(self, points, movable):
        """The hands were drawn with their palms to the front. A quarter turn about the arm puts the palms down, and the
        forearm shares it. Returns the points with those that are ``movable`` turned, and turns the joints."""
        points = points.copy()
        for side, sign in (('l', 1), ('r', -1)):
            elbow, wrist = self.bones[f'lowerarm_{side}']
            axis = wrist - elbow
            radius = np.linalg.norm(self.bones[f'hand_{side}'][1] - wrist) * 0.75

            def turned(places, whole):
                along = (places - elbow) @ axis / (axis @ axis)
                center = elbow + np.maximum(along, 0)[:, None] * axis
                center[:, 0] = places[:, 0]
                offset = places - center
                share = np.clip((along - 0.08) / 0.88, 0, 1)
                share = share * share * (3 - 2 * share)
                if not whole:
                    # A wide sleeve hangs on as it is.
                    loose = np.clip((np.hypot(offset[:, 1], offset[:, 2]) - 1.5 * radius) / radius, 0, 1)
                    share = np.where(along < 1.02, share * (1 - loose), share)
                cos, sin = np.cos(share * np.pi / 2), np.sin(share * np.pi / 2)
                out = places.copy()
                out[:, 1] = center[:, 1] + offset[:, 1] * cos - offset[:, 2] * sin
                out[:, 2] = center[:, 2] + offset[:, 1] * sin + offset[:, 2] * cos
                return out

            far = movable & (points[:, 0] * sign > elbow[0] * sign)
            points[far] = turned(points[far], False)
            for name, ends in self.bones.items():
                if name.endswith(f'_{side}') and name.split('_')[0] in ('hand', 'thumb', *FINGERS):
                    self.bones[name] = tuple(turned(np.array(ends), True))
        return points


def _steps(mask, start):
    """Steps from a cell to each other cell of a mask without leaving it, or -1. Diagonal steps count every other time,
    which comes close to a round front."""
    steps = np.full(mask.shape, -1)
    front = np.zeros(mask.shape, bool)
    front[start] = True
    seen = front.copy()
    number = 0
    while front.any():
        steps[front] = number
        grown = front.copy()
        grown[1:] |= front[:-1]
        grown[:-1] |= front[1:]
        beside = (grown if number % 2 else front).copy()
        grown[:, 1:] |= beside[:, :-1]
        grown[:, :-1] |= beside[:, 1:]
        front = grown & mask & ~seen
        seen |= front
        number += 1
    return steps


def armature(joints, height):
    """The skeleton as an object in the scene."""
    import bpy
    from mathutils import Vector
    data = bpy.data.armatures.new('Armature')
    rig = bpy.data.objects.new('Armature', data)
    bpy.context.collection.objects.link(rig)
    _select(rig)
    bpy.ops.object.mode_set(mode='EDIT')
    bones = data.edit_bones
    root = bones.new('Root')
    root.head, root.tail, root.use_deform = (0, 0, 0), (0, 0, 0.12 * height), False
    for name, parent in PARENTS.items():
        if name not in joints.bones:
            continue
        bone = bones.new(name)
        bone.head, bone.tail = ([float(x) for x in end] for end in joints.bones[name])
        if (bone.tail - bone.head).length < 1e-3:
            bone.tail = bone.head + Vector((0, 0, 0.02 * height))
        bone.parent = bones[parent]
    for bone in bones:
        bone.align_roll(Vector((0, -1, 0)) if abs(bone.vector.normalized().y) < 0.8 else Vector((0, 0, 1)))
    bpy.ops.object.mode_set(mode='OBJECT')
    return rig


def _select(active, *others):
    import bpy
    bpy.ops.object.select_all(action='DESELECT')
    for ob in (active, *others):
        ob.select_set(True)
    bpy.context.view_layer.objects.active = active


def bind(ob, rig, joints, part, places, cape):
    """Give each point of the mesh its weights: by heat from the bones, and along its chain for the points of a tail. A
    cape moves with the body under it at its top and with its chain below, and its lining as its outside does. ``part``
    numbers each point's part, ``places`` is where it was carved, as its row and its z, and ``cape`` has the points of
    the cape's outside and those of its lining, or is None. Returns the share of the body's points that the heat did not
    reach, which follow the bones nearest to them."""
    import bpy
    chained = [name for hanging in joints.chains for name in CHAINS[hanging]]
    for name in chained:
        rig.data.bones[name].use_deform = False
    _select(rig, ob)
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')
    for name in chained:
        rig.data.bones[name].use_deform = True
        ob.vertex_groups.new(name=name)
    weights, names = _weights(ob)
    points = arrays(ob.data)[0]
    body = part == 0
    lost = body & (weights.sum(1) < 0.01)
    if lost.any():
        bones = [name for name in names if name in joints.bones and name not in chained]
        ends = np.array([joints.bones[name] for name in bones])
        along = ends[:, 1] - ends[:, 0]
        for a in range(0, int(lost.sum()), 2048):
            some = np.where(lost)[0][a:a + 2048]
            offset = points[some][:, None] - ends[None, :, 0]
            share = np.clip((offset * along).sum(-1) / np.maximum((along ** 2).sum(-1), 1e-9), 0, 1)
            away = np.linalg.norm(offset - share[..., None] * along, axis=-1)
            near = (np.maximum(away.min(1, keepdims=True), 1e-4) / np.maximum(away, 1e-4)) ** 6
            weights[some[:, None], [names.index(name) for name in bones]] = near

    def hang(hanging, mine):
        """Hand points over from what carries them to the bones of their chain, each to the next further along."""
        if hanging in joints.chains:
            chain = CHAINS[hanging]
            along = np.clip(joints.chains[hanging](places[mine]) + 0.5, 0, len(chain))
            weights[mine] *= np.clip(1 - along, 0, 1)[:, None]
            for i, name in enumerate(chain, 1):
                weights[mine, names.index(name)] += np.clip(1 - np.abs(along - i), 0, 1)

    tail = np.where(part == 2)[0]
    if len(tail):
        weights[tail] = 0
        weights[tail, names.index(CARRIERS['tail'])] = 1
        hang('tail', tail)
    if cape:
        outside, lining = (np.arange(side.start, side.stop) for side in cape)
        weights[outside] = _from_nearest(points[outside], points[body], weights[body])
        # Cloth slides on an arm that comes down, and follows it a little.
        arms = [i for i, name in enumerate(names) if name.startswith(ARMS)]
        weights[outside, names.index(CARRIERS['cape'])] += weights[outside][:, arms].sum(1) * (1 - PULL)
        weights[np.ix_(outside, arms)] *= PULL
        hang('cape', outside)
        weights[lining] = weights[outside]
    _write_weights(ob, weights)
    return float(lost[body].mean())


def _from_nearest(points, others, values, count=4):
    """For each point the values of the ``count`` other points that are nearest to it, the nearer the more."""
    out = np.empty((len(points), values.shape[1]), np.float32)
    for a in range(0, len(points), 256):
        gap = ((points[a:a + 256, None] - others[None]) ** 2).sum(-1)
        near = np.argpartition(gap, count, 1)[:, :count]
        share = 1 / np.maximum(np.take_along_axis(gap, near, 1), 1e-8)
        out[a:a + 256] = (values[near] * (share / share.sum(1, keepdims=True))[..., None]).sum(1)
    return out


def _weights(ob):
    """A mesh's weights as an array, a row per point and a column per vertex group, and the groups' names."""
    names = [group.name for group in ob.vertex_groups]
    weights = np.zeros((len(ob.data.vertices), len(names)), np.float32)
    for vertex in ob.data.vertices:
        for group in vertex.groups:
            weights[vertex.index, group.group] = group.weight
    return weights, names


def _write_weights(ob, weights, most=4):
    """Give a mesh its weights, each point those of its ``most`` heaviest bones, which add up to 1."""
    order = np.argsort(-weights, 1)[:, :most]
    heavy = np.take_along_axis(weights, order, 1)
    heavy = np.where(heavy > 0.01, heavy, 0)
    heavy /= np.maximum(heavy.sum(1, keepdims=True), 1e-6)
    everything = list(range(len(weights)))
    for number, group in enumerate(ob.vertex_groups):
        group.remove(everything)
        points, places = np.where((order == number) & (heavy > 0))
        for point, weight in zip(points.tolist(), heavy[points, places].tolist()):
            group.add((point,), weight, 'REPLACE')


def straighten(ob, rig):
    """Stand the legs upright and hold the arms level, as in the reference pose of the clips, and make that the rest
    pose. The feet and the hands keep their own directions. The soles come to the ground and the hips over the origin,
    where the clips have them, however far a tail or a cape reaches behind."""
    import bpy
    from mathutils import Matrix, Vector
    pose = rig.pose.bones

    def about(bone, matrix):
        bone.matrix = Matrix.Translation(bone.head) @ matrix.to_4x4()
        bpy.context.view_layer.update()

    def aim(name, direction, most):
        bone = pose[name]
        turn = (bone.tail - bone.head).normalized().rotation_difference(Vector(direction))
        if turn.angle <= np.radians(most):
            about(bone, turn.to_matrix() @ bone.matrix.to_3x3())

    for side, sign in (('l', 1), ('r', -1)):
        ends = {name: pose[name].matrix.to_3x3().copy() for name in (f'foot_{side}', f'hand_{side}')}
        for name in ('thigh', 'calf'):
            aim(f'{name}_{side}', (0, 0, -1), 40)
        for name in ('upperarm', 'lowerarm'):
            aim(f'{name}_{side}', (sign, 0, 0), 35)
        for name, matrix in ends.items():
            about(pose[name], matrix)
    moved = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    points = np.empty(len(moved.vertices) * 3, np.float32)
    moved.vertices.foreach_get('co', points)
    points = points.reshape(-1, 3)
    place = Vector((0, pose['pelvis'].head.y, float(points[:, 2].min())))
    modifier = next(modifier for modifier in ob.modifiers if modifier.type == 'ARMATURE')
    modifier.object = None
    points -= np.array(place, np.float32)
    ob.data.vertices.foreach_set('co', points.ravel())
    ob.data.update()
    _select(rig)
    bpy.ops.object.mode_set(mode='POSE')
    bpy.ops.pose.select_all(action='SELECT')
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode='EDIT')
    for bone in rig.data.edit_bones:
        if bone.name != 'Root':
            bone.head -= place
            bone.tail -= place
    bpy.ops.object.mode_set(mode='OBJECT')
    modifier.object = rig
    return points


def turn(rig, name, axis, degrees):
    """Turn a posed bone about an axis of the world through its joint."""
    from math import radians

    from mathutils import Matrix
    bone = rig.pose.bones.get(name)
    if bone is None:
        return
    rest = bone.bone.matrix_local.to_3x3()
    bone.rotation_mode = 'QUATERNION'
    about = (rest.inverted() @ Matrix.Rotation(radians(degrees), 3, axis) @ rest).to_quaternion()
    bone.rotation_quaternion = about @ bone.rotation_quaternion
