"""What Godot and Unreal need of an exported GLB beyond what Blender writes."""

import json
import struct

import numpy as np
from mathutils import Matrix, Quaternion

_KINDS = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
_SIZES = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def _view(document, binary, index):
    view = document['bufferViews'][index]
    return binary[view['byteOffset']:view['byteOffset'] + view['byteLength']]


def _read(document, binary, index):
    """The rows of an accessor. Blender gives each its own tight view and writes a small shape as its nonzero rows."""
    accessor = document['accessors'][index]
    kind, size = _KINDS[accessor['componentType']], _SIZES[accessor['type']]
    if 'sparse' not in accessor:
        return np.frombuffer(_view(document, binary, accessor['bufferView']), kind).reshape(-1, size)
    rows = np.zeros((accessor['count'], size), kind)
    at, values = accessor['sparse']['indices'], accessor['sparse']['values']
    at = np.frombuffer(_view(document, binary, at['bufferView']), _KINDS[at['componentType']])
    rows[at] = np.frombuffer(_view(document, binary, values['bufferView']), kind).reshape(-1, size)
    return rows


def _store(document, binary, rows, like):
    """Append rows to the buffer as an accessor of the same kind as another one, and return its index."""
    def view(data, **extra):
        binary.extend(bytes(-len(binary) % 4))
        document['bufferViews'].append(dict(buffer=0, byteOffset=len(binary), byteLength=data.nbytes, **extra))
        binary.extend(data.tobytes())
        return len(document['bufferViews']) - 1

    accessor = {key: like[key] for key in ('componentType', 'normalized', 'type') if key in like}
    accessor['count'] = len(rows)
    if 'min' in like:
        accessor.update(min=rows.min(0).tolist(), max=rows.max(0).tolist())
    at = np.flatnonzero(rows.any(1))
    if 'sparse' in like and 0 < len(at) < .75 * len(rows):
        accessor['sparse'] = dict(count=len(at), indices=dict(bufferView=view(at.astype('<u4')), componentType=5125),
                                  values=dict(bufferView=view(rows[at])))
    else:
        accessor['bufferView'] = view(rows, target=34963 if like['type'] == 'SCALAR' else 34962)
    document['accessors'].append(accessor)
    return len(document['accessors']) - 1


def _moved(document, binary, target):
    """The vertices that a shape shifts by .01 mm or turns by a tenth of a degree. Less shows on no screen."""
    shift, turn = (abs(_read(document, binary, target[key])) for key in ('POSITION', 'NORMAL'))
    return (shift > 1e-5).any(1) | (turn > .002).any(1)


def _piece(document, binary, section, corners):
    """The section with only these triangles, and the points that they use."""
    used, order = np.unique(corners, return_inverse=True)

    def keep(accessors):
        return {key: _store(document, binary, _read(document, binary, index)[used], document['accessors'][index])
                for key, index in accessors.items()}

    order = order.reshape(-1, 1).astype('<u4')
    piece = dict(section, attributes=keep(section['attributes']),
                 indices=_store(document, binary, order, {'type': 'SCALAR', 'componentType': 5125}))
    if 'targets' in section:
        piece['targets'] = [keep(target) for target in section['targets']]
    return piece


def _part_face(document, binary, body):
    """Give the skin that no expression moves a mesh of its own, named after the body.

    Engines store every shape for all vertices of its mesh, and most of a body's never move with the face. Both
    meshes keep the points, normals and weights of the one that Blender exported, so no seam shows between them. An
    expression still parts their edges by a rounding error, so the face goes on beneath the other for a row of
    triangles, which cover what lies behind. Return how many triangles both have.
    """
    nodes = document['nodes']
    index = next(i for i, node in enumerate(nodes) if node['name'] == body and 'mesh' in node)
    mesh = document['meshes'][nodes[index]['mesh']]
    face, still, shared = [], [], 0
    for skin in mesh['primitives']:
        corners = _read(document, binary, skin['indices']).reshape(-1, 3)
        moving = np.any([_moved(document, binary, target) for target in skin['targets']], axis=0)[corners].any(1)
        if moving.any():
            used = skin['attributes']
            points, normals = (_read(document, binary, used[key]) for key in ('POSITION', 'NORMAL'))
            place = np.unique(points, axis=0, return_inverse=True)[1].ravel()
            inside = np.isin(place, place[corners[moving]])
            sunk = np.where(inside[:, None], points, points - .0002 * normals).astype('<f4')
            sunk = _store(document, binary, sunk, document['accessors'][used['POSITION']])
            reached = inside[corners].any(1)
            shared += int(np.count_nonzero(reached & ~moving))
            face.append(_piece(document, binary, dict(skin, attributes=dict(used, POSITION=sunk)), corners[reached]))
        if not moving.all():
            plain = {key: value for key, value in skin.items() if key != 'targets'}
            still.append(_piece(document, binary, plain, corners[~moving]))
    if not face or not still:
        return 0
    mesh['primitives'] = face
    parent = next(node for node in nodes if index in node.get('children', []))
    parent['children'].append(len(nodes))
    nodes.append(dict(name=nodes[index]['name'] + '.body', mesh=len(document['meshes']), skin=nodes[index]['skin']))
    document['meshes'].append(dict(name=mesh['name'] + '.body', primitives=still))
    return shared


def _renumber(references, entries):
    """Return the entries that are still referred to, each at its new index."""
    places = {}
    for owner, key in references:
        owner[key] = places.setdefault(owner[key], len(places))
    return [entries[index] for index in places]


def _compact(document, binary):
    """Leave out the numbers that no mesh, skin or clip reads after the parts were rearranged."""
    sections = [section for mesh in document['meshes'] for section in mesh['primitives']]
    references = [(section, 'indices') for section in sections]
    references += [(group, key) for section in sections
                   for group in (section['attributes'], *section.get('targets', [])) for key in group]
    references += [(skin, 'inverseBindMatrices') for skin in document['skins']]
    references += [(sampler, key) for clip in document.get('animations', [])
                   for sampler in clip['samplers'] for key in ('input', 'output')]
    document['accessors'] = _renumber(references, document['accessors'])
    readers = [part for accessor in document['accessors'] for part in
               (accessor, *(accessor['sparse'][key] for key in ('indices', 'values') if 'sparse' in accessor))]
    document['bufferViews'] = _renumber(
        [(reader, 'bufferView') for reader in (*readers, *document.get('images', [])) if 'bufferView' in reader],
        document['bufferViews'])
    output = bytearray()
    for index, view in enumerate(document['bufferViews']):
        start = len(output)
        output.extend(_view(document, binary, index))
        view['byteOffset'] = start
        # Each view starts on a multiple of four bytes, and the last one ends the chunk on one, as a GLB must.
        output.extend(bytes(-len(output) % 4))
    document['buffers'][0]['byteLength'] = len(output)
    return output


def _props(document):
    """The nodes on a bone, also through others, each with its parent, the bone's number and its place from there."""
    nodes, joints = document['nodes'], document['skins'][0]['joints']
    found = [(joint, None, bone, Matrix()) for bone, joint in enumerate(joints)]
    for parent, _, bone, place in found:
        for index in nodes[parent].get('children', []):
            if index not in joints:
                node = nodes[index]
                x, y, z, w = node.get('rotation', (0, 0, 0, 1))
                found.append((index, parent, bone, place @ Matrix.LocRotScale(
                    node.get('translation', (0, 0, 0)), Quaternion((w, x, y, z)), node.get('scale', (1, 1, 1)))))
    return found[len(joints):]


def _hold(document, binary, prop, parent, bone, place):
    """Bind a prop to the bone that carries it, where it is in the bind pose. Unreal takes one skinned character."""
    nodes = document['nodes']
    node = nodes[prop]
    for key in ('translation', 'rotation', 'scale'):
        node.pop(key, None)
    rig = next(other for other in nodes if any('skin' in nodes[i] for i in other.get('children', [])))
    nodes[parent]['children'].remove(prop)
    if not nodes[parent]['children']:
        del nodes[parent]['children']
    rig['children'].append(prop)
    if 'mesh' not in node:
        return
    bind = _read(document, binary, document['skins'][0]['inverseBindMatrices'])[bone].reshape(4, 4).T
    place = np.array(Matrix(bind).inverted() @ place, 'f8')
    linear, turn = place[:3, :3], np.linalg.inv(place[:3, :3])

    def lit(normals):
        turned = normals @ turn
        return turned / np.maximum(np.linalg.norm(turned, axis=1, keepdims=True), 1e-9)

    def store(rows, like):
        return _store(document, binary, rows.astype('<f4'), document['accessors'][like])

    # Two props may share a mesh.
    mesh = dict(document['meshes'][node['mesh']], primitives=[])
    for section in document['meshes'][node['mesh']]['primitives']:
        used = section['attributes']
        points, normals = (_read(document, binary, used[key]) for key in ('POSITION', 'NORMAL'))
        still = lit(normals)
        joint, weight = np.zeros((len(points), 4), '<u2'), np.zeros((len(points), 4), '<f4')
        joint[:, 0], weight[:, 0] = bone, 1
        piece = dict(section, attributes=dict(
            used, POSITION=store(points @ linear.T + place[:3, 3], used['POSITION']), NORMAL=store(still, used['NORMAL']),
            JOINTS_0=_store(document, binary, joint, {'type': 'VEC4', 'componentType': 5123}),
            WEIGHTS_0=_store(document, binary, weight, {'type': 'VEC4', 'componentType': 5126})))
        if 'targets' in section:
            shifts = [[_read(document, binary, target[key]) for key in ('POSITION', 'NORMAL')] for target in section['targets']]
            piece['targets'] = [dict(POSITION=store(shift @ linear.T, target['POSITION']),
                                     NORMAL=store(lit(normals + tilt) - still, target['NORMAL']))
                                for target, (shift, tilt) in zip(section['targets'], shifts, strict=True)]
        # A mirrored prop shows its other side.
        if np.linalg.det(linear) < 0:
            corners = _read(document, binary, section['indices']).reshape(-1, 3)[:, ::-1].reshape(-1, 1)
            piece['indices'] = _store(document, binary, corners, document['accessors'][section['indices']])
        mesh['primitives'].append(piece)
    node.update(mesh=len(document['meshes']), skin=0)
    document['meshes'].append(mesh)


def _fill_colors(document, binary, sections):
    """Paint the plain sections of a partly painted mesh white. Interchange would paint them red."""
    if not any('COLOR_0' in section['attributes'] for section in sections):
        return
    for section in sections:
        attributes = section['attributes']
        if 'COLOR_0' not in attributes:
            white = np.full((document['accessors'][attributes['POSITION']]['count'], 4), 255, 'u1')
            like = {'type': 'VEC4', 'componentType': 5121, 'normalized': True}
            attributes['COLOR_0'] = _store(document, binary, white, like)


def combine(document, binary, name):
    """Join the parts into one mesh for each set of shapes, the first of them named after the file.

    While Interchange imports, it holds copies of a whole mesh for each of its shapes, and in a single mesh every
    expression would copy the strands of the hair. Two meshes of a file must not share the name of a shape, or
    Interchange replaces the names of all shapes, so parts that share one stay together. The import joins the
    meshes again by their skeleton.
    """
    nodes = [node for node in document['nodes'] if 'mesh' in node]
    skins = {node.get('skin') for node in nodes}
    if len(skins) != 1 or None in skins or any(
        any(key in node for key in ('matrix', 'translation', 'rotation', 'scale')) for node in nodes
    ):
        raise ValueError('Unreal needs all parts bound in the same rig space. Apply object transforms first.')
    parts = [document['meshes'][node['mesh']] for node in nodes]
    if (any(c['target']['path'] == 'weights' for a in document.get('animations', []) for c in a['channels'])
            or any(any(part.get('weights', [])) for part in parts + nodes)):
        raise ValueError('Export the Unreal character in its rest expression. Import facial animation separately.')
    names = list(dict.fromkeys(key for part in parts for key in part.get('extras', {}).get('targetNames', [])))
    sections = []
    for part in parts:
        keys = part.get('extras', {}).get('targetNames', [])
        for section in part['primitives']:
            targets = dict(zip(keys, section.pop('targets', []), strict=True))
            targets = {key: t for key, t in targets.items() if _moved(document, binary, t).any()}
            # The sway of the hair turns its strands too little to see, and their normals would be a sixth of the file.
            for key in targets:
                if key.startswith('WASD_Hair_'):
                    del targets[key]['NORMAL']
            sections.append((section, targets))
    # Sections that share a shape, also through others, get the number of the first of them, and so do those that
    # nothing moves.
    group = list(range(len(sections)))
    for key in [*names, None]:
        joined = {group[i] for i, (_, targets) in enumerate(sections) if (key in targets if key else not targets)}
        group = [min(joined) if i in joined else i for i in group]

    # Unreal keeps a weight in 16 bits, so more in the file would be lost.
    for section, _ in sections:
        weights = np.rint(_read(document, binary, section['attributes']['WEIGHTS_0']) * 65535).astype('<u2')
        section['attributes']['WEIGHTS_0'] = _store(
            document, binary, weights, {'type': 'VEC4', 'componentType': 5123, 'normalized': True})

    document['meshes'] = []
    for number in sorted(set(group)):
        members = [section for section, i in zip(sections, group) if i == number]
        count = len(document['meshes'])
        mesh = dict(name=f'{name}_{count + 1}' if count else name, primitives=[section for section, _ in members])
        document['meshes'].append(mesh)
        _fill_colors(document, binary, mesh['primitives'])
        keys = [key for key in names if any(key in targets for _, targets in members)]
        if not keys:
            continue
        mesh.update(weights=[0.0] * len(keys), extras={'targetNames': keys})
        for section, targets in members:
            # Every section of a mesh needs the same ordered list. One buffer of zeros serves for all missing shapes.
            if len(targets) < len(keys):
                zeros = np.zeros((document['accessors'][section['attributes']['POSITION']]['count'], 3), '<f4')
                still = _store(document, binary, zeros, {'type': 'VEC3', 'componentType': 5126, 'min': [0, 0, 0]})
            section['targets'] = [targets.get(key) or {'POSITION': still, 'NORMAL': still} for key in keys]

    first = document['nodes'].index(nodes[0])
    rig = next(node for node in document['nodes'] if first in node.get('children', []))
    for node in nodes:
        del node['mesh'], node['skin']
    added = range(len(document['nodes']), len(document['nodes']) + len(document['meshes']) - 1)
    document['nodes'] += [{} for _ in added]
    rig['children'] += added
    # Unreal names the skeletal mesh after the node whose index comes first as text.
    for i, place in enumerate(sorted([first, *added], key=str)):
        document['nodes'][place].update(name=document['meshes'][i]['name'], mesh=i, skin=0)


def prepare(path, engine, name, body, required, solid):
    """Check the actual artifact, set cutout thresholds and count triangles before any merging."""
    with path.open('rb') as stream:
        magic, version, total, length, kind = struct.unpack('<4sIII4s', stream.read(20))
        if (magic, version, total, kind) != (b'glTF', 2, path.stat().st_size, b'JSON'):
            raise ValueError('Incomplete GLB export.')
        data = json.loads(stream.read(length))
        size, tag = struct.unpack('<I4s', stream.read(8))
        binary = bytearray(stream.read())
        if len(binary) != size or tag != b'BIN\0':
            raise ValueError('Missing GLB geometry.')
    if len(data.get('skins', [])) != 1 or not data['skins'][0].get('joints'):
        raise ValueError('Export a single skinned character with its armature.')
    triangles = {}
    opaque = set()
    face_found = not required
    props = _props(data)
    held = {prop for prop, *_ in props}
    for i, node in enumerate(data['nodes']):
        if 'mesh' in node:
            mesh = data['meshes'][node['mesh']]
            primitives = mesh['primitives']
            if i not in held and (node.get('skin') != 0 or any(
                not {'POSITION', 'JOINTS_0', 'WEIGHTS_0'}.issubset(p['attributes']) for p in primitives
            )):
                raise ValueError(f"Bind {node['name']} to the character's armature before exporting.")
            if node['name'] in solid:
                opaque |= {p['material'] for p in primitives if 'material' in p}
            names = mesh.get('extras', {}).get('targetNames', [])
            if set(required).issubset(names) and all(len(p.get('targets', [])) == len(names) for p in primitives):
                face_found = True
            triangles[node['name']] = sum(data['accessors'][p['indices']]['count'] // 3 for p in primitives)
    if not face_found:
        raise ValueError('The exported face is missing shape keys. Keep the body and its shape keys enabled.')
    # MPFB's own materials are see-through, and a game would draw the inside of the head through the face.
    for index in opaque:
        for key in ('alphaMode', 'alphaCutoff'):
            data['materials'][index].pop(key, None)
    for mat in data.get('materials', []):
        label = mat['name'].lower()
        for token, threshold in (('.hair_', .34), ('.eyebrow', .27), ('.eyelash', .2)):
            if token in label:
                mat.update(alphaMode='MASK', alphaCutoff=threshold, doubleSided=True)
                break
        if 'hair_fibers' in label:
            mat['doubleSided'] = True
    if required:
        triangles[body] += _part_face(data, binary, body)
    if engine == 'unreal':
        for prop in props:
            _hold(data, binary, *prop)
        combine(data, binary, name)
    binary = _compact(data, binary)
    header = json.dumps(data, separators=(',', ':'), allow_nan=False).encode()
    header += b' ' * (-len(header) % 4)
    with path.open('wb') as stream:
        stream.write(struct.pack('<4sIII4s', magic, version, 28 + len(header) + len(binary), len(header), kind))
        stream.write(header)
        stream.write(struct.pack('<I4s', len(binary), tag))
        stream.write(binary)
    return triangles
