# SPDX-License-Identifier: CC0-1.0
## Build reusable plants and weathered stone in local space. Vertex colors are linear.
extends RefCounted

var rng := RandomNumberGenerator.new()
var verts := PackedVector3Array()
var tangents := PackedFloat32Array()
var normals := PackedVector3Array()
var uvs := PackedVector2Array()
var colors := PackedColorArray()
var faces := PackedInt32Array()


func _init(value: int) -> void:
	rng.seed = value


func _vertex(v: Vector3, norm: Vector3, x: float, y: float, color: Color) -> void:
	verts.append(v)
	normals.append(norm)
	uvs.append(Vector2(x, y))
	colors.append(color)


func _quad(a: int, b: int, c: int, d: int) -> void:
	faces.append_array(PackedInt32Array([a, b, c, c, b, d]))


func mesh() -> ArrayMesh:
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = normals
	if not tangents.is_empty():
		arrays[Mesh.ARRAY_TANGENT] = tangents
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_COLOR] = colors
	arrays[Mesh.ARRAY_INDEX] = faces
	var result := ArrayMesh.new()
	result.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return result


func _axis(turn: float) -> Vector3:
	return Vector3(cos(turn), 0, sin(turn))


func stone(cuts: int) -> ArrayMesh:
	var rough := FastNoiseLite.new()
	rough.seed = rng.randi()
	rough.frequency = 1.45
	var shear := rng.randf_range(-0.22, 0.22)
	for side in [Vector3.LEFT, Vector3.RIGHT, Vector3.UP, Vector3.DOWN, Vector3.FORWARD, Vector3.BACK]:
		var a: Vector3 = Vector3.RIGHT if absf(side.y) > 0.5 else Vector3.UP
		var b: Vector3 = a.cross(side)
		for j in cuts + 1:
			for i in cuts + 1:
				var cube: Vector3 = side + a * (2.0*i/cuts - 1.0) + b * (2.0*j/cuts - 1.0)
				var p := cube.lerp(cube.normalized(), 0.61)
				var normal := (cube * cube * cube * cube * cube).normalized()
				var grain := rough.get_noise_3dv(p)
				p *= 0.88 + 0.23 * grain + 0.08 * p.x
				p.y += p.z * shear
				p.y *= 0.79
				var k := verts.size()
				_vertex(p, (normal + Vector3(0, 0.1, -shear) * normal.y + cube * grain * 0.2).normalized(), 0, 0, Color.WHITE)
				if i and j:
					_quad(k - cuts - 2, k - cuts - 1, k - 1, k)
	return mesh()


func _branch(start: Vector3, end: Vector3, radius: float, tip: float, sides: int, bends: int) -> void:
	var direction := end - start
	var u := direction.cross(Vector3.BACK).normalized()
	var v := direction.normalized().cross(u)
	var offset := rng.randf_range(-0.17, 0.17) * direction.length()
	for step in bends + 1:
		var t := float(step) / bends
		var center := start + t * direction + u * offset * sin(PI*t) + v * radius * 0.26 * sin(TAU*t)
		for i in sides + 1:
			var angle := TAU * i / sides + t * 1.09
			var norm := cos(angle) * u + sin(angle) * v
			var tangent := -sin(angle) * u + cos(angle) * v
			tangents.append_array(PackedFloat32Array([tangent.x, tangent.y, tangent.z, 1.0]))
			var r := lerpf(radius, tip, t) * (1.0 + 0.12 * sin(angle * 5.0 - t * 5.45))
			var k := verts.size()
			_vertex(center + norm*r, norm, float(i)/sides * maxf(0.22, radius*4.0) + t*0.14, t * direction.length() * 0.64, Color.WHITE)
			if step and i:
				_quad(k - sides - 2, k - 1, k - sides - 1, k)


func _spray(pos: Vector3, radius: float, direction: Vector3, color: Color) -> void:
	var base := pos - direction * radius * 0.23
	var cross_axis := direction.cross(Vector3.UP).normalized()
	for j in 2:
		var side := cross_axis.rotated(direction, j * 1.44) * radius * 0.56
		var end := base + direction * radius * 1.43
		var k := verts.size()
		var norm := (direction * 0.45 + Vector3.UP).normalized()
		var shade := color * 0.59
		shade.a = 0.18
		_vertex(base - side, norm, 0, 1, shade)
		_vertex(base + side, norm, 1, 1, shade)
		_vertex(end - side, norm, 0, 0, color)
		_vertex(end + side, norm, 1, 0, color)
		_quad(k, k+1, k+2, k+3)


func juniper(crown: RefCounted) -> Array:
	var crotch := Vector3(rng.randf_range(-0.55, 0.55), 1.25, rng.randf_range(-0.35, 0.35))
	_branch(Vector3.DOWN*0.35, crotch, 0.56, 0.34, 18, 7)
	for i in 8:
		_branch(Vector3.UP*0.38, _axis(i*2.4)*rng.randf_range(0.66, 1.44) - Vector3.UP*0.15, 0.23, 0.035, 8, 3)
	for i in 10:
		var radial := _axis(i * 2.4 + rng.randf_range(-0.36, 0.36))
		var t := i / 10.0
		var elbow := crotch + radial * rng.randf_range(0.38, 1.16) * (1.15-t) + Vector3.UP * (0.15 + 1.52*t)
		var end := elbow + radial * (1.08 - t) + Vector3.UP * rng.randf_range(0.76, 1.46) * (1.0 + t*0.75)
		_branch(crotch*0.77, elbow, 0.23, 0.15, 11, 5)
		_branch(elbow, end, 0.16, 0.032, 9, 5)
		for j in 8:
			var axis := _axis(rng.randf() * TAU)
			var root := elbow.lerp(end, j * 0.137)
			var tuft := root + axis * rng.randf_range(0.36, 1.0) + radial * 0.24 + Vector3.UP * rng.randf_range(0.17, 0.73)
			_branch(root, tuft, 0.054, 0.012, 5, 2)
			var hue := Color("688442").lerp(Color("285235"), rng.randf()).srgb_to_linear()
			for k in 9:
				var dir := (_axis(k*2.4) + axis * 0.62 + Vector3.UP * rng.randf_range(0.05, 1.8)).normalized()
				var tint := hue * rng.randf_range(0.83, 1.77)
				tint.a = 1.0
				crown._spray(tuft + dir * rng.randf() * 0.35, rng.randf_range(0.38, 0.74), dir, tint)
	return [mesh(), crown.mesh()]


## A feathery shoot. Secondary stems share the primary spine and taper to the tips.
func needles() -> Texture2D:
	var img := Image.create(512, 512, false, Image.FORMAT_RGBA8)
	for i in 27:
		var t := i / 27.0
		var begin := Vector2(128, 255.0 - t * 241.0)
		var sign_x := -1.0 if i % 2 else 1.0
		var end := begin + Vector2(sign_x * (1.0 - t * 0.82) * rng.randf_range(76.0, 133.0), -minf(begin.y, rng.randf_range(34.0, 85.0)))
		if i == 0:
			end = Vector2(128, 4)
		for step in ceili(begin.distance_to(end)):
			var axis := (end-begin).normalized()
			var start := begin + axis * step
			var sprout := axis.rotated(rng.randf_range(-1.2, 1.2))
			var tint := Color.WHITE * rng.randf_range(0.78, 1.0)
			tint.a = 1.0
			for h in rng.randi_range(7, 27):
				var pixel := Vector2i(2.0*start + sprout*h)
				if pixel.x >= 0 and pixel.x < 510 and pixel.y >= 0 and pixel.y < 510:
					img.fill_rect(Rect2i(pixel, Vector2i(3, 3)), tint)
	img.generate_mipmaps()
	return ImageTexture.create_from_image(img)


func meadow(variant: int, flowers: bool) -> ArrayMesh:
	var base := Color("24501c").lerp(Color("819637"), variant/5.0).srgb_to_linear()
	var blossom: Color = [Color("9665eb"), Color("ffcf45"), Color("fff9d8")][variant % 3].srgb_to_linear()
	for i in (7 if flowers else 21):
		var out := _axis(rng.randf() * TAU)
		var start := out * 0.26 * sqrt(rng.randf()) - Vector3.UP * 0.05
		var width := rng.randf_range(0.008, 0.023)
		var extent := rng.randf_range(0.14, 0.39) * (1.0+variant*0.065)
		if flowers:
			extent += 0.18
			width = 0.006
		var lean := out * extent * (0.26 if flowers else rng.randf_range(0.29, 0.97))
		var side := out.cross(Vector3.UP)
		var origin := verts.size()
		for j in 4:
			var s := j/3.0
			var pt := start + lean*s*s + Vector3.UP*extent*s
			var color := base * (0.14 + s * rng.randf_range(0.72, 1.52))
			color.a = s
			var axis := side * width * (1.0-s*s*0.97)
			var norm := (Vector3.UP*0.85 + out).normalized()
			_vertex(pt-axis, norm, 0, s, color)
			_vertex(pt+axis, norm, 1, s, color)
			var k := origin + j*2
			if j:
				_quad(k-2, k-1, k, k+1)
		if flowers:
			var tip := start + lean + Vector3.UP*extent
			for j in 10:
				var radial := _axis(j*2.4) * 0.038
				var petal := tip + Vector3.UP * (j * 0.014 if variant == 0 else 0.0)
				var k := verts.size()
				_vertex(petal+radial*0.02, Vector3.UP, 0, 0, Color(0.92, 0.48, 0.05))
				_vertex(petal+radial.rotated(Vector3.UP, 0.4)+Vector3.UP*0.023, Vector3.UP, 1, 1, blossom)
				_vertex(petal+radial.rotated(Vector3.UP, -0.4)+Vector3.UP*0.023, Vector3.UP, 0, 1, blossom)
				faces.append_array(PackedInt32Array([k, k+1, k+2]))
	return mesh()


func conifer() -> ArrayMesh:
	for tier in 3:
		var root := Vector3.UP * (tier*1.92-0.83)
		var radius := 1.82 - 0.37*tier
		for k in 7:
			var radial := _axis(k*TAU/7 + tier)
			var next := _axis((k+1)*TAU/7 + tier)
			var index := verts.size()
			var tint := Color("29492e").srgb_to_linear() * rng.randf_range(0.5, 1.55)
			tint.a = 0
			_vertex(root + radial*radius, radial, 0, 0, tint)
			_vertex(root + next*radius, next, 1, 0, tint)
			_vertex(root + Vector3.UP*5.65, Vector3.UP, 0, 1, tint*1.55)
			faces.append_array(PackedInt32Array([index, index+1, index+2]))
	return mesh()
