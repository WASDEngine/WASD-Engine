extends CanvasLayer

## Only the standalone benchmark copy autoloads this script. F8 restarts the measurement
## after the player has reached the scene they want to compare.
const WARMUP_US := 5_000_000
const SAMPLE_US := 10_000_000
const PASSES := 3
const PREVIEW := {}
const LIMIT := 100_000
const REPORT_DIR := "user://wasd-benchmarks"

var _label := Label.new()
var _begin := 0
var _last := 0
var _frames := PackedInt64Array()
var _passes: Array[Dictionary] = []
var _context: Dictionary
var _report := ""
var _status_second := -1


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	layer = 127
	_label.position = Vector2(16, 16)
	_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_label.add_theme_color_override("font_color", Color.WHITE)
	_label.add_theme_constant_override("outline_size", 5)
	_label.add_theme_color_override("font_outline_color", Color.BLACK)
	add_child(_label)
	_restart()


func _input(event: InputEvent) -> void:
	if event is InputEventKey and event.keycode == KEY_F8 and event.pressed and not event.echo:
		get_viewport().set_input_as_handled()
		_restart()


func _restart() -> void:
	_frames.clear()
	_passes.clear()
	_report = ""
	_status_second = -1
	_begin = Time.get_ticks_usec() + WARMUP_US
	_last = 0
	set_process(true)


func _settings() -> Dictionary:
	var window := get_tree().root
	var size := DisplayServer.window_get_size()
	var viewport := window.get_texture().get_size()
	var scene := get_tree().current_scene
	return {
		"scene": scene.scene_file_path if scene else "",
		"width": size.x, "height": size.y,
		"viewportWidth": int(viewport.x), "viewportHeight": int(viewport.y),
		"scale3D": window.scaling_3d_scale,
		"windowMode": DisplayServer.window_get_mode(),
		"adapter": RenderingServer.get_video_adapter_name(),
		"renderer": "%s / %s" % [RenderingServer.get_current_rendering_driver_name(), RenderingServer.get_current_rendering_method()],
		"renderingMethod": RenderingServer.get_current_rendering_method(),
		"renderingDriver": RenderingServer.get_current_rendering_driver_name(),
		"vsyncMode": DisplayServer.window_get_vsync_mode(),
		"frameCap": Engine.max_fps, "timeScale": Engine.time_scale,
		"physicsTicksPerSecond": Engine.physics_ticks_per_second,
		"paused": get_tree().paused,
		"focused": DisplayServer.window_is_focused(),
	}


func _process(_delta: float) -> void:
	var now := Time.get_ticks_usec()
	if now < _begin:
		var left := ceili((_begin - now) / 1_000_000.0)
		if left != _status_second:
			_label.text = "Benchmark   ·   starting in %ds   ·   F8 to restart" % left
			_status_second = left
		return
	if _last == 0:
		_begin = now
		_last = now
		_context = _settings()
		_label.text = "Benchmark   ·   pass %d/%d   ·   %d×%d   ·   F8 to restart" % [_passes.size() + 1, PASSES, _context.width, _context.height]
		return
	_frames.append(now - _last)
	_last = now
	if now - _begin < SAMPLE_US and _frames.size() < LIMIT:
		return
	var elapsed := (now - _begin) / 1_000_000.0
	_frames.sort()
	var count := _frames.size()
	var settings_end := _settings()
	var mismatches := PackedStringArray()
	for key in PREVIEW:
		if PREVIEW[key] != _context.get(key) or PREVIEW[key] != settings_end.get(key):
			mismatches.append(key)
	_passes.append({
		"previewDifferences": mismatches,
		"context": _context, "contextEnd": settings_end, "settingsChanged": settings_end != _context,
		"seconds": elapsed, "frames": count, "fps": count / elapsed,
		"frameMs": {
			"median": _frames[ceili(count * 0.50) - 1] / 1000.0,
			"p95": _frames[ceili(count * 0.95) - 1] / 1000.0,
			"p99": _frames[ceili(count * 0.99) - 1] / 1000.0,
			"max": _frames[count - 1] / 1000.0,
		},
		"drawCalls": Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
		"nodes": get_tree().get_node_count(),
		"videoBytes": Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED),
	})
	_frames.clear()
	_last = 0
	if _passes.size() == PASSES:
		set_process(false)
		_finish()


func _finish() -> void:
	var lines := PackedStringArray(["Benchmark   ·   F8 to restart"])
	for sample in _passes:
		var changed: bool = sample.settingsChanged or sample.context != _passes[0].context
		var warning := "  (settings changed)" if changed else ""
		if not sample.previewDifferences.is_empty():
			warning += "  (preview differs)"
		lines.append("%.1f FPS   ·   p95 %.2f ms   ·   p99 %.2f ms%s" % [sample.fps, sample.frameMs.p95, sample.frameMs.p99, warning])
	if PREVIEW.is_empty():
		lines.append("No live preview to compare at export.")
	elif not _passes[0].previewDifferences.is_empty():
		lines.append("Check against preview: " + ", ".join(_passes[0].previewDifferences))
	var path := "%s/run-%d-%d.json" % [REPORT_DIR, int(Time.get_unix_time_from_system() * 1000.0), OS.get_process_id()]
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(REPORT_DIR))
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file != null:
		var saved := file.store_string(JSON.stringify({"format": 1, "preview": PREVIEW, "passes": _passes}, "  "))
		file.flush()
		if saved and file.get_error() == OK:
			_report = ProjectSettings.globalize_path(path)
		file.close()
	lines.append(_report if not _report.is_empty() else "Could not save the benchmark report.")
	_label.text = "\n".join(lines)
	print(_label.text)
