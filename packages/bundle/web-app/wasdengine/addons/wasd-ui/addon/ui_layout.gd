# SPDX-License-Identifier: CC0-1.0
# The places of a HUD: a stack in each corner, one in the middle of each side, and one in the middle of the screen.
# What stands in one place is kept clear of what stands in the next: the top's middle sits between the top's
# corners, messages come in under it, and the prompt stands over the bottom's middle. A phone's notch and rounded
# corners are left free.
extends Container

const PLACES: PackedStringArray = ["top_left", "top", "top_right", "left", "center", "right", "bottom_left", "bottom", "bottom_right"]

## The room between the screen's edge and the HUD, and between two places, in pixels.
var edge := 20.0: set = _set_edge
var gap := 12.0: set = _set_gap
## The stack of each place, by its name.
var stacks: Dictionary[String, BoxContainer] = {}
## What comes in under the top's middle and what stands over the bottom's middle, if the HUD has them.
var under_top: Control
var over_bottom: Control
## How far the prompt stands over the bottom's edge when nothing is under it.
var lift := 44.0: set = _set_lift


func _init() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	for place: String in PLACES:
		# The middles of the top and the bottom fill along the screen's edge, and every other place stacks.
		var stack: BoxContainer = HBoxContainer.new() if place == "top" or place == "bottom" else VBoxContainer.new()
		stack.name = place
		stack.mouse_filter = Control.MOUSE_FILTER_IGNORE
		stack.alignment = BoxContainer.ALIGNMENT_CENTER
		if place.begins_with("top_"):
			stack.alignment = BoxContainer.ALIGNMENT_BEGIN
		elif place.begins_with("bottom_"):
			stack.alignment = BoxContainer.ALIGNMENT_END
		stack.minimum_size_changed.connect(queue_sort)
		stacks[place] = stack
		add_child(stack)


## How a control stands across its stack: against the screen's edge on the left and the right, and in the middle
## elsewhere.
static func flags(place: String) -> Control.SizeFlags:
	if place.ends_with("left"):
		return Control.SIZE_SHRINK_BEGIN
	if place.ends_with("right"):
		return Control.SIZE_SHRINK_END
	return Control.SIZE_SHRINK_CENTER


func _notification(what: int) -> void:
	if what == NOTIFICATION_SORT_CHILDREN:
		_lay_out()


func _lay_out() -> void:
	var free := _free_area()
	var sizes: Dictionary[String, Vector2] = {}
	for place: String in PLACES:
		sizes[place] = stacks[place].get_combined_minimum_size()
	var tl := sizes["top_left"]
	var tr := sizes["top_right"]
	var bl := sizes["bottom_left"]
	var br := sizes["bottom_right"]
	_put("top_left", free.position, tl)
	_put("top_right", Vector2(free.end.x - tr.x, free.position.y), tr)
	_put("bottom_left", Vector2(free.position.x, free.end.y - bl.y), bl)
	_put("bottom_right", free.end - br, br)
	var top := sizes["top"]
	var bottom := sizes["bottom"]
	_put("top", Vector2(_between(free, top.x, tl.x, tr.x), free.position.y), top)
	_put("bottom", Vector2(_between(free, bottom.x, bl.x, br.x), free.end.y - bottom.y), bottom)
	# The sides, between the corners over and under them.
	for side: String in ["left", "right"]:
		var own := sizes[side]
		var over := tl.y if side == "left" else tr.y
		var under := bl.y if side == "left" else br.y
		var from := free.position.y + (over + gap if over > 0.0 else 0.0)
		var to := free.end.y - (under + gap if under > 0.0 else 0.0) - own.y
		var y := clampf(free.get_center().y - own.y * 0.5, minf(from, to), maxf(from, to)) if to >= from else free.get_center().y - own.y * 0.5
		_put(side, Vector2(free.position.x if side == "left" else free.end.x - own.x, y), own)
	var middle := sizes["center"]
	_put("center", (size - middle) * 0.5, middle)
	if under_top != null:
		var own := under_top.get_combined_minimum_size()
		fit_child_in_rect(under_top, Rect2(Vector2(free.get_center().x - own.x * 0.5, free.position.y + (top.y + gap if top.y > 0.0 else 0.0)), own))
	if over_bottom != null:
		var own := over_bottom.get_combined_minimum_size()
		var floor_y := free.end.y - (bottom.y + gap if bottom.y > 0.0 else lift)
		fit_child_in_rect(over_bottom, Rect2(Vector2(free.get_center().x - own.x * 0.5, floor_y - own.y), own))


## Where along the screen a middle stack of a width starts: in the middle, or as near to it as the corners on its
## left and its right, of the widths given, leave room.
func _between(free: Rect2, wide: float, left: float, right: float) -> float:
	var centered := free.get_center().x - wide * 0.5
	var from := free.position.x + (left + gap if left > 0.0 else 0.0)
	var to := free.end.x - (right + gap if right > 0.0 else 0.0) - wide
	return clampf(centered, from, to) if to >= from else centered


func _put(place: String, at: Vector2, wanted: Vector2) -> void:
	fit_child_in_rect(stacks[place], Rect2(at.round(), wanted))


## The part of the screen that a HUD may stand in: all of it but `edge`, and on a phone all but its notch.
func _free_area() -> Rect2:
	var free := Rect2(Vector2.ZERO, size).grow(-edge)
	if OS.has_feature("mobile") and is_inside_tree():
		var window := get_window()
		var safe := Rect2(DisplayServer.get_display_safe_area())
		var whole := Rect2(Vector2(window.position), Vector2(window.size))
		if safe.size.x > 0.0 and whole.size.x > 0.0 and whole.size.y > 0.0:
			# From the screen's pixels to the canvas's.
			var per := size / whole.size
			var left := maxf(safe.position.x - whole.position.x, 0.0) * per.x
			var top := maxf(safe.position.y - whole.position.y, 0.0) * per.y
			var right := maxf(whole.end.x - safe.end.x, 0.0) * per.x
			var bottom := maxf(whole.end.y - safe.end.y, 0.0) * per.y
			free = Rect2(Vector2.ZERO, size).grow_individual(-maxf(left, edge), -maxf(top, edge), -maxf(right, edge), -maxf(bottom, edge))
	return free


func _set_edge(to: float) -> void:
	edge = to
	queue_sort()


func _set_gap(to: float) -> void:
	gap = to
	queue_sort()


func _set_lift(to: float) -> void:
	lift = to
	queue_sort()
