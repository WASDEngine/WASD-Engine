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
	var base := pos - direction * radius * 0.32
	var cross_axis := direction.cross(Vector3.UP).normalized()
	var roll := rng.randf_range(-0.55,0.55)
	for j in 2:
		var tile := Vector2(rng.randi_range(0,1),rng.randi_range(0,1))
		var side := cross_axis.rotated(direction, roll+j*1.49)
		var bow := side.cross(direction)*rng.randf_range(-0.17,0.17)
		for i in 4:
			var t := i/3.0
			var center := base + radius*(direction*t*1.31 + bow*sin(PI*t) + Vector3.UP*t*t*0.15)
			var reach := side.rotated(direction,t*0.31) * radius * 0.56
			var norm := (Vector3.UP*0.95 + direction*(0.16+t*0.69)).normalized()
			var tint := color * (0.32+t*0.76)
			tint.a = t*t
			var k := verts.size()
			for edge in 2:
				var sign_x := 2.0*edge-1.0
				var uv := (tile+Vector2(edge,1.0-t))*0.5
				_vertex(center+reach*sign_x, (norm+side*sign_x*0.46).normalized(),uv.x,uv.y,tint)
			if i:
				_quad(k-2,k-1,k,k+1)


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
			_branch(root, tuft, 0.046, 0.009, 5, 2)
			var hue := Color("5d753a").lerp(Color("304d29"), rng.randf()).srgb_to_linear()
			for k in 10:
				var dir := (_axis(k*2.4) + axis * 0.62 + Vector3.UP * rng.randf_range(0.05, 1.8)).normalized()
				var tint := hue * rng.randf_range(0.83, 1.77)
				tint.a = 1.0
				crown._spray(tuft + dir * rng.randf() * 0.16, rng.randf_range(0.38, 0.74), dir, tint)
	return [mesh(), crown.mesh()]


func meadow(variant: int, flowers: bool) -> ArrayMesh:
	var base := Color("244c22").lerp(Color("7c8d36"), variant/5.0).srgb_to_linear()
	var blossom: Color = [Color("9665eb"), Color("ffcf45"), Color("fff9d8")][variant % 3].srgb_to_linear()
	for i in (5 if flowers else 25):
		var out := _axis(rng.randf() * TAU)
		var start := out * 0.26 * sqrt(rng.randf()) - Vector3.UP * 0.05
		var width := rng.randf_range(0.005, 0.015)
		var extent := rng.randf_range(0.15, 0.416) * (1.0+variant*0.065)
		if flowers:
			extent += 0.18
			width = 0.0062
		var lean := out * extent * (0.12 if flowers else rng.randf_range(0.29, 0.97))
		var side := out.cross(Vector3.UP)
		var twist := rng.randf_range(-1.1, 1.1)
		var hue := rng.randf_range(0.66,1.44)
		var origin := verts.size()
		for j in 4:
			var s := j/3.0
			var pt := start + lean*s*s + Vector3.UP*extent*s
			var color := base * (0.21 + s*hue)
			color.a = s
			var axis := side.rotated(Vector3.UP,s*twist) * width * (1.0-s*s*(0.53 if flowers else 0.98))
			var norm := (Vector3.UP*(0.38+s) + out).normalized()
			_vertex(pt-axis, (norm-side*0.42).normalized(), 0, s, color)
			_vertex(pt+axis, (norm+side*0.42).normalized(), 1, s, color)
			var k := origin + j*2
			if j:
				_quad(k-2, k-1, k, k+1)
		if flowers:
			var tip := start + lean + Vector3.UP*extent
			# A second side holds the stem together when the first is edge-on.
			var k := verts.size()
			var stem := base*0.79
			stem.a = 0.0
			_vertex(start-out*width,Vector3.UP,0,0,stem)
			_vertex(start+out*width,Vector3.UP,1,0,stem)
			stem.a = 1.0
			_vertex(tip-out*width*0.54,Vector3.UP,0,1,stem)
			_vertex(tip+out*width*0.54,Vector3.UP,1,1,stem)
			_quad(k,k+1,k+2,k+3)
			_bloom(tip,blossom,variant == 0)
	return mesh()


## Low, spreading rosettes with curved leaves and a raised midrib.
func rosette() -> ArrayMesh:
	for i in 14:
		var out := _axis(i*2.4)
		var side := out.cross(Vector3.UP)
		var size := rng.randf_range(0.22,0.44)
		var slope := 0.27 + 0.81*i/14.0
		var green := Color("25441d").lerp(Color("657d31"),rng.randf()).srgb_to_linear()
		for j in 5:
			var t := j*0.25
			var width := size*(0.017 + 0.093*sin(PI*t))
			var pt := out*t*size + Vector3.UP*(size*(slope*t+0.35*sin(PI*t))-0.045)
			var normal := (Vector3.UP-out*(slope+0.92*cos(PI*t))).normalized()
			var k := verts.size()
			for edge in 3:
				var v := float(edge)-1.0
				var tint := green*(0.31+0.88*t)
				if edge==1:
					tint *= 1.34
				tint.a = t*t
				_vertex(pt + side*v*width - Vector3.UP*width*0.28*absf(v), (normal+side*v*0.45).normalized(), edge*0.5,t,tint)
			if j:
				_quad(k-3,k-2,k,k+1)
				_quad(k-2,k-1,k+1,k+2)
	return mesh()


func _bloom(tip: Vector3, blossom: Color, spike: bool) -> void:
	var tilt := _axis(rng.randf()*TAU)
	var count := 21 if spike else 9
	for j in count:
		var t := float(j)/count
		var axis := _axis(j*2.4 if spike else t*TAU)
		var radial := axis*(0.031*(1.0-0.58*t) if spike else 0.039)
		var side := radial.cross(Vector3.UP)*0.34
		var petal := tip + Vector3.UP*(t*0.156 if spike else 0.0)
		var lift := Vector3.UP*(0.014+0.014*axis.dot(tilt))
		var center := Color(0.43,0.23,0.04) if not spike else blossom*0.46
		center.a = 1.0
		var k := verts.size()
		_vertex(petal,Vector3.UP,0,0,center)
		_vertex(petal+radial*0.64+lift*0.37-side,Vector3.UP,0,1,blossom)
		_vertex(petal+radial*0.64+lift*0.37+side,Vector3.UP,1,1,blossom)
		_vertex(petal+radial+lift,Vector3.UP,1,0,blossom)
		_quad(k,k+1,k+2,k+3)
		if spike and j< count-1:
			_vertex(petal+Vector3.UP*(0.156/count),Vector3.UP,0,1,center)
			faces.append_array(PackedInt32Array([k,k+2,k+4]))


# Crossed, shaded silhouettes keep the distant forest inexpensive.
func conifer() -> ArrayMesh:
	for j in 2:
		var side := _axis(j*PI*0.5)
		var k := verts.size()
		for end in 2:
			for edge in 2:
				var radial := side*(2.0*edge-1.0)
				var tint := Color("3b5942").srgb_to_linear()*(0.56+end*1.04)
				tint.a = end
				_vertex(Vector3.UP*(end*9.6-0.82)+radial*2.3, (Vector3.UP+radial).normalized(), (edge+j)*0.5, (1.0-end)*0.5, tint)
		_quad(k,k+1,k+2,k+3)
	return mesh()
