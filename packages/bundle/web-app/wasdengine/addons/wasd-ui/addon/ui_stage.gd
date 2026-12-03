# SPDX-License-Identifier: CC0-1.0
# Where menus stand while WasdUi shows them: each in the middle of the screen at the size it needs, or where its
# "wasd_where" says: over the whole screen ("fill"), along the top or the bottom, or down the left or the right.
# Unlike Godot's own containers it leaves a menu's scale alone, so that a menu can grow into place.
extends Container

## The room between the screen's edge and a menu that stands at one, in pixels.
var edge := 24.0: set = _set_edge
## The shade under the uppermost menu, which WasdUi keeps there: it covers the whole screen.
var shade: ColorRect


func _init() -> void:
	mouse_filter = Control.MOUSE_FILTER_STOP


func _notification(what: int) -> void:
	if what == NOTIFICATION_SORT_CHILDREN:
		for child: Node in get_children():
			if child == shade:
				shade.position = Vector2.ZERO
				shade.size = size
			elif child is Control and (child as Control).visible:
				_place(child as Control)


## The menus that stand here, the lowest first.
func menus() -> Array[Control]:
	var found: Array[Control] = []
	for child: Node in get_children():
		if child is Control and child != shade:
			found.append(child as Control)
	return found


func _place(menu: Control) -> void:
	var where: String = menu.get_meta(&"wasd_where", "center")
	var own := menu.get_combined_minimum_size()
	var inside := Rect2(Vector2.ZERO, size).grow(-edge)
	var to := Rect2((size - own) * 0.5, own)
	match where:
		"fill":
			to = Rect2(Vector2.ZERO, size)
		"top", "bottom":
			# A band as wide as reads well, and no wider than the screen.
			var wide := minf(maxf(own.x, minf(inside.size.x, maxf(inside.size.y * 1.25, 560.0))), inside.size.x)
			to = Rect2(Vector2((size.x - wide) * 0.5, inside.position.y if where == "top" else inside.end.y - own.y), Vector2(wide, own.y))
		"left", "right":
			to = Rect2(Vector2(inside.position.x if where == "left" else inside.end.x - own.x, (size.y - own.y) * 0.5), own)
	menu.rotation = 0.0
	menu.position = to.position.round()
	menu.size = to.size
	menu.pivot_offset = to.size * 0.5


func _set_edge(to: float) -> void:
	edge = to
	queue_sort()
