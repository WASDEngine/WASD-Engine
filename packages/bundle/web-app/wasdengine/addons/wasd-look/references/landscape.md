# Outdoor scenes

For a mountain lake, woodland or hiking route, generate the ground, eroded ridges, junipers, grass, wildflowers and shore rocks together. Build once at load time. Set options before adding the node. No downloaded assets are required.

```gdscript
var land := WasdLandscape3D.new()
land.world_seed = 395
land.lake_span = 540.0
land.relief = 0.39
add_child(land)
land.fill_lake(WasdWater3D.new()) # Requires wasd-water
var spawn := land.trail(0.0)
var facing := land.compose(0.0, 4.0)
```

Keep the landscape level and unscaled. Local +X faces the water and -Z follows the trail. Adjust ground_cover and woodland between 0 and 2, or snow_line as a fraction of relief height. Set maps to a texture dictionary keyed by granite, strata (a second rock pattern), granite_normal, bark, bark_normal, meadow, soil, soil_normal and gravel. Use seamless color maps and OpenGL normals. WasdOutdoorMaterials also makes individual terrain(), terrain(true) for wet stone, foliage(), bark() and lake() materials or settings.

trail(metres) and compose(metres, boom) return a world point and forward direction. Use local coordinates for height_at(x,z), walk(position, motion) and camera_position(target, desired). The latter two avoid solid scenery along the trail. Use separate colliders for rigid bodies. To omit grass, pebbles and flowers from the mirror pass, set land.detail_layer to 2 and water.reflection_layers to 1 in a project that reserves layer 2 for these details. Set the camera far plane beyond the skyline. Call generate() to rebuild this node's scenery after changing parameters, then fill_lake again with the same water node.

Natural and Cinematic estimate outdoor scale from large terrain meshes or a Node3D in group wasd_landscape with float metadata skyline_metres. This tunes sun, sky fill, exposure, shadows and haze when the rig starts. Use visuals/adaptive=false to opt out, or WasdVisuals.refresh() after a layout change.

In a godot_play code step use `return await WasdShotReview.capture(root.get_camera_3d())`. Optionally pass a second argument mapping subject names to world positions. Check the returned issues alongside the shot. It measures clipping, brightness, contrast and frame margins. Inspect obstructions and art direction in the image.
