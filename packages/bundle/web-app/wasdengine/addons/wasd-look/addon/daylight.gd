# SPDX-License-Identifier: CC0-1.0
## Calibrate outdoor light to the distance to the skyline, independent of the shadow budget.
extends RefCounted


static func distance(scene: Node, camera: Camera3D) -> float:
	var view := camera.get_viewport()
	var extent := 0.0
	for site in scene.get_tree().get_nodes_in_group(&"wasd_landscape"):
		if site is Node3D and site.get_viewport() == view and (site == scene or scene.is_ancestor_of(site)):
			if site.has_meta(&"skyline_metres"):
				return clampf(float(site.get_meta(&"skyline_metres")), 1.0, camera.far)
	for mesh: MeshInstance3D in scene.find_children("*", "MeshInstance3D", true, false):
		if mesh.mesh == null or mesh.get_viewport() != view or not mesh.is_visible_in_tree():
			continue
		var box: AABB = mesh.global_transform * mesh.get_aabb()
		if box.size.y > 12.0 and maxf(box.size.x, box.size.z) > 180.0:
			extent = maxf(extent, minf(camera.far, box.size.length() * 0.26))
	return extent


static func apply(rig: WasdLook3D, angle: float, metres: float, cinematic: bool) -> void:
	var wide := smoothstep(80.0, 820.0, metres)
	var light := {
		"sun_elevation": 32.0 if cinematic else 41.0,
		"sun_azimuth": angle + 121.0,
		"sun_energy": 2.52 if cinematic else 2.15,
		"sun_color": Color("ffe7c6") if cinematic else Color("fff2dd"),
		"ambient": 1.11, "exposure": lerpf(1.02, 0.94, wide),
		"sky_top": Color("245188"), "sky_horizon": Color("c5def0"),
		"clouds": 0.24, "contrast": 1.075, "saturation": 1.085,
		"fog": 0.48 / metres, "bounce": 0.0
	}
	rig.set_values(light)
	var env := rig.environment
	env.fog_light_color = Color("86a9d5")
	env.fog_light_energy = 0.59
	rig.sun.directional_shadow_max_distance = clampf(metres * 0.18, 65.0, 114.0) if rig.quality >= 2 else 72.0
	var fill := DirectionalLight3D.new()
	fill.name = "SkyFill"
	fill.sky_mode = DirectionalLight3D.SKY_MODE_LIGHT_ONLY
	fill.shadow_enabled = false
	fill.rotation_degrees = Vector3(-53.0, -angle + 39.0, 0)
	fill.light_energy = lerpf(0.29, 0.40, wide)
	fill.light_color = Color("c9dfff")
	rig.add_child(fill)
