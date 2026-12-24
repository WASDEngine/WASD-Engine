"""A single skeletal mesh for Unreal Interchange, with matching morph slots across material sections."""

import json
import struct


def _fill_colors(document, binary, primitives):
    """Use neutral vertex colors on unpainted sections of a partially painted mesh."""
    if not any('COLOR_0' in p['attributes'] for p in primitives):
        return binary
    # Interchange uses red where a section lacks the color stream present
    # on e.g. the teeth. Reuse one white RGBA buffer for every such section.
    colors = {}
    for primitive in primitives:
        attrs = primitive['attributes']
        if 'COLOR_0' in attrs:
            continue
        count = document['accessors'][attrs['POSITION']]['count']
        if count not in colors:
            colors[count] = len(document['accessors'])
            document['accessors'].append(dict(
                bufferView=len(document['bufferViews']), componentType=5121, normalized=True,
                count=count, type='VEC4',
            ))
        attrs['COLOR_0'] = colors[count]
    if not colors:
        return binary
    length = max(colors) * 4
    document['bufferViews'].append(dict(buffer=0, byteOffset=len(binary), byteLength=length, target=34962))
    binary += b'\xff' * length
    document['buffers'][0]['byteLength'] = len(binary)
    return binary


def combine(document, binary, name):
    # The exporter emits each piece in the same rig space with the same skin. Interchange
    # would otherwise import a separate skeletal mesh and physics asset for every piece.
    nodes = [node for node in document['nodes'] if 'mesh' in node]
    skins = {node.get('skin') for node in nodes}
    if len(skins) != 1 or None in skins or any(
        any(key in node for key in ('matrix', 'translation', 'rotation', 'scale')) for node in nodes
    ):
        raise ValueError('Unreal needs all parts bound in the same rig space. Apply object transforms first.')
    parts = document['meshes']
    if (any(c['target']['path'] == 'weights' for a in document.get('animations', []) for c in a['channels'])
            or any(any(part.get('weights', [])) for part in parts + nodes)):
        raise ValueError('Export the Unreal character in its rest expression. Import facial animation separately.')
    names = list(dict.fromkeys(key for part in parts for key in part.get('extras', {}).get('targetNames', [])))
    primitives = []
    zeros = {}
    for part in parts:
        keys = part.get('extras', {}).get('targetNames', [])
        for primitive in part['primitives']:
            primitives.append(primitive)
            if not names:
                continue
            targets = dict(zip(keys, primitive.get('targets', []), strict=True))
            count = document['accessors'][primitive['attributes']['POSITION']]['count']
            # Every section needs the same ordered list. Missing deltas can all read
            # the same zero buffer, even on importers without sparse accessor support.
            if count not in zeros:
                zeros[count] = len(document['accessors'])
                document['accessors'].append(dict(
                    bufferView=len(document['bufferViews']), componentType=5126, count=count,
                    type='VEC3', min=[0, 0, 0], max=[0, 0, 0],
                ))
            zero = {'POSITION': zeros[count], 'NORMAL': zeros[count]}
            primitive['targets'] = [targets.get(key, zero) for key in names]

    mesh = {'name': name, 'primitives': primitives}
    if names:
        length = max(zeros) * 12
        document['bufferViews'].append(dict(buffer=0, byteOffset=len(binary), byteLength=length, target=34962))
        binary += bytes(length)
        document['buffers'][0]['byteLength'] = len(binary)
        mesh.update(weights=[0.0] * len(names), extras={'targetNames': names})
    binary = _fill_colors(document, binary, primitives)
    document['meshes'] = [mesh]
    for node in nodes:
        del node['mesh'], node['skin']
    nodes[0].update(name=name, skin=skins.pop(), mesh=0)
    return binary


def prepare(path, engine, name, required):
    """Check the actual artifact, set cutout thresholds and count triangles before any merging."""
    with path.open('rb') as stream:
        magic, version, total, length, kind = struct.unpack('<4sIII4s', stream.read(20))
        if (magic, version, total, kind) != (b'glTF', 2, path.stat().st_size, b'JSON'):
            raise ValueError('Incomplete GLB export.')
        data = json.loads(stream.read(length))
        size, tag = struct.unpack('<I4s', stream.read(8))
        binary = stream.read()
        if len(binary) != size or tag != b'BIN\0':
            raise ValueError('Missing GLB geometry.')
    if len(data.get('skins', [])) != 1 or not data['skins'][0].get('joints'):
        raise ValueError('Export a single skinned character with its armature.')
    triangles = {}
    face_found = not required
    for node in data['nodes']:
        if 'mesh' in node:
            mesh = data['meshes'][node['mesh']]
            primitives = mesh['primitives']
            if node.get('skin') != 0 or any(
                not {'POSITION', 'JOINTS_0', 'WEIGHTS_0'}.issubset(p['attributes']) for p in primitives
            ):
                raise ValueError(f"Bind {node['name']} to the character's armature before exporting.")
            names = mesh.get('extras', {}).get('targetNames', [])
            if set(required).issubset(names) and all(len(p.get('targets', [])) == len(names) for p in primitives):
                face_found = True
            triangles[node['name']] = sum(data['accessors'][p['indices']]['count'] // 3 for p in primitives)
    if not face_found:
        raise ValueError('The exported face is missing shape keys. Keep the body and its shape keys enabled.')
    for mat in data.get('materials', []):
        label = mat['name'].lower()
        for token, threshold in (('.hair_', .34), ('.eyebrow', .27), ('.eyelash', .2)):
            if token in label:
                mat.update(alphaMode='MASK', alphaCutoff=threshold, doubleSided=True)
                break
        if 'hair_fibers' in label:
            mat['doubleSided'] = True
    if engine == 'unreal':
        binary = combine(data, binary, name)
    header = json.dumps(data, separators=(',', ':'), allow_nan=False).encode()
    header += b' ' * (-len(header) % 4)
    with path.open('wb') as stream:
        stream.write(struct.pack('<4sIII4s', magic, version, 28 + len(header) + len(binary), len(header), kind))
        stream.write(header)
        stream.write(struct.pack('<I4s', len(binary), tag))
        stream.write(binary)
    return triangles
