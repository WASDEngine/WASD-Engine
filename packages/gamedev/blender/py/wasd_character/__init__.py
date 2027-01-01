"""Build a rigged character from drawings of it.

``drawings`` reads the sheets and lays their figures over each other, ``carve`` makes the solid from them, ``mesh``
and ``skin`` its triangles and its textures, ``skeleton`` its bones, and ``build`` the files. All but ``build`` and the
parts of ``mesh`` and ``skeleton`` that touch the scene need numpy alone."""
