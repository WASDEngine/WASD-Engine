extends "res://addons/wasd_crowd/bake_crowd.gd"
## The smoke test's prepare step: saves the smoke test's waving pole as a scene file, painted with a picture that is kept
## as Basis Universal, as in a model that Godot imported so, then bakes that file with bake_crowd.gd the way godot_script
## runs it, before any scene tree runs.


func _initialize() -> void:
	var maker: Node3D = preload("res://wasd_smoke/smoke.gd").new()
	var pole: Node3D = maker.call(&"_pole")
	maker.free()
	for part: Node in pole.find_children("*", "", true, false):
		part.owner = pole
	var painted := pole.find_children("*", "MeshInstance3D", true, false)[0] as MeshInstance3D
	var picture := PortableCompressedTexture2D.new()
	picture.keep_compressed_buffer = true
	picture.create_from_image(Image.create_empty(16, 16, false, Image.FORMAT_RGB8), PortableCompressedTexture2D.COMPRESSION_MODE_BASIS_UNIVERSAL)
	(painted.get_active_material(0) as BaseMaterial3D).albedo_texture = picture
	var scene := PackedScene.new()
	scene.pack(pole)
	pole.free()
	if ResourceSaver.save(scene, OS.get_cmdline_user_args()[0]) != OK:
		_done("CROWD_FAILED: the pole's scene did not save.", 1)
		return
	super._initialize()
