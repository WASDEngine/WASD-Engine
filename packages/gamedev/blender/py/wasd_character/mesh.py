"""Triangle meshes as arrays: making an object of them, thinning it region by region, normals, and neighbors."""

import numpy as np


def new_mesh(name, points, faces):
    """A smooth-shaded mesh, from points in meters and faces that all have as many corners."""
    import bpy
    points, faces = np.asarray(points, np.float32), np.asarray(faces, np.int32)
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(points))
    mesh.vertices.foreach_set('co', points.ravel())
    mesh.loops.add(faces.size)
    mesh.loops.foreach_set('vertex_index', faces.ravel())
    mesh.polygons.add(len(faces))
    mesh.polygons.foreach_set('loop_start', np.arange(len(faces), dtype=np.int32) * faces.shape[1])
    mesh.update(calc_edges=True)
    mesh.validate()
    smooth(mesh)
    return mesh


def new_object(name, points, faces):
    """An object in the scene with the mesh that ``new_mesh`` makes."""
    import bpy
    ob = bpy.data.objects.new(name, new_mesh(name, points, faces))
    bpy.context.collection.objects.link(ob)
    return ob


def smooth(mesh):
    """Shade a mesh smoothly."""
    mesh.polygons.foreach_set('use_smooth', np.ones(len(mesh.polygons), bool))


def modified(ob, kind, **settings):
    """Apply a modifier to an object."""
    import bpy
    modifier = ob.modifiers.new(kind, kind)
    for name, value in settings.items():
        setattr(modifier, name, value)
    with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob]):
        bpy.ops.object.modifier_apply(modifier=modifier.name)


def _read(items, name, kind, width=1):
    values = np.empty(len(items) * width, kind)
    items.foreach_get(name, values)
    return values.reshape(-1, width) if width > 1 else values


def thin(ob, region, budgets):
    """Reduce an object to fewer triangles. ``region`` numbers each vertex, and ``budgets`` says how many triangles each
    number may keep. The regions are thinned one after another while the rest stays as it is, so that a hand keeps its
    fingers however large the body is."""
    mesh = ob.data
    mesh.attributes.new('region', 'INT', 'POINT').data.foreach_set('value', region.astype(np.int32))
    for number, most in budgets.items():
        mesh = ob.data
        regions = _read(mesh.attributes['region'].data, 'value', np.int32)
        first = _read(mesh.loops, 'vertex_index', np.int32)[_read(mesh.polygons, 'loop_start', np.int32)]
        size = _read(mesh.polygons, 'loop_total', np.int32) - 2
        have, total = int(size[regions[first] == number].sum()), int(size.sum())
        if have <= most:
            continue
        group = ob.vertex_groups.new(name='thinned')
        group.add(np.where(regions == number)[0].tolist(), 1.0, 'REPLACE')
        modified(ob, 'DECIMATE', ratio=(total - have + most) / total, vertex_group=group.name, vertex_group_factor=1.0,
                 use_collapse_triangulate=True)
        ob.vertex_groups.clear()
    mesh = ob.data
    mesh.attributes.remove(mesh.attributes['region'])
    modified(ob, 'TRIANGULATE')
    smooth(ob.data)
    _unfold(ob)


def _unfold(ob):
    """Take out pairs of triangles with the same corners, which thinning leaves back to back where a thin spot
    collapsed. They enclose nothing, and no mesh with such a pair is valid."""
    import bpy
    points, triangles, _ = arrays(ob.data)
    _, first, count = np.unique(np.sort(triangles, 1), axis=0, return_index=True, return_counts=True)
    if len(first) == len(triangles):
        return
    used, compact = np.unique(triangles[np.sort(first[count % 2 == 1])], return_inverse=True)
    folded, name = ob.data, ob.data.name
    ob.data = new_mesh(name, points[used], compact.reshape(-1, 3))
    bpy.data.meshes.remove(folded)
    ob.data.name = name


def arrays(mesh):
    """A triangle mesh's points, its triangles, and the loop at each of their corners."""
    mesh.calc_loop_triangles()
    return (_read(mesh.vertices, 'co', np.float32, 3), _read(mesh.loop_triangles, 'vertices', np.int32, 3),
            _read(mesh.loop_triangles, 'loops', np.int32, 3))


def unit(vectors):
    """Vectors at length 1."""
    return vectors / np.maximum(np.linalg.norm(vectors, axis=-1, keepdims=True), 1e-12)


def normals(points, triangles):
    """The normal of each point, and of each triangle."""
    a, b, c = (points[triangles[:, i]] for i in range(3))
    across = np.cross(b - a, c - a)
    total = np.zeros_like(points)
    for i in range(3):
        np.add.at(total, triangles[:, i], across)
    return unit(total), unit(across)


def beside(triangles, count):
    """For each side of each triangle the triangle across it, or -1."""
    sides = np.sort(np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]]), 1)
    key = sides[:, 0].astype(np.int64) * count + sides[:, 1]
    order = np.argsort(key, kind='stable')
    same = key[order][1:] == key[order][:-1]
    a, b = order[:-1][same], order[1:][same]
    across = -np.ones(len(key), np.int64)
    across[a], across[b] = b % len(triangles), a % len(triangles)
    return across.reshape(3, len(triangles)).T


def spread(triangles, values, turns):
    """Each point's values averaged with those of its neighbors, ``turns`` times."""
    count = len(values)
    edges = np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]])
    edges = np.concatenate([edges, edges[:, ::-1]])
    number = np.bincount(edges[:, 0], minlength=count)[:, None] + 1.0
    values = values.astype(np.float64)
    for _ in range(turns):
        near = [np.bincount(edges[:, 0], values[edges[:, 1], i], count) for i in range(values.shape[1])]
        values = (values + np.stack(near, 1)) / number
    return values
