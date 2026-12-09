# SPDX-License-Identifier: CC0-1.0
# A whole screen of the game made from a few words: a title screen, a pause, the result of a level. It sets a
# title, what there is to say under it, stars and numbers for a result, and the choices as buttons of one width, over
# a backdrop or over the game. A value of a result too long for a number stands on a line of its own and wraps. A
# screen needs the room of what it says, so on a small screen it scrolls. `WasdUi.title_screen()`, `pause_screen()`,
# and `results_screen()` make one and show it.
class_name WasdScreen
extends Control

## The player chose an item: its id, which for an item given as its words alone is those words in small letters
## with `_` for spaces ("New game" gives "new_game").
signal chosen(id: String)

## What the screen is made of: see `WasdUi.title_screen()`.
var options := {}

var _paused_before := false
var _did_pause := false
var _done := false
var _buttons: Array[Button] = []
## What the screen says, without what stands behind it: it hides while the settings stand over the screen.
var _content: Array[Control] = []
## What holds what the screen says, inside its margins.
var _margin: MarginContainer
## The room over and under what the screen says: as much as the screen can spare, from `_tight` up to `_roomy`.
var _roomy := 0
var _tight := 0


func _ready() -> void:
	set_meta(&"wasd_where", "fill")
	mouse_filter = Control.MOUSE_FILTER_STOP
	if options.get("pause", false) and not _did_pause:
		_did_pause = true
		_paused_before = get_tree().paused
		get_tree().paused = true
	_build()
	var kit := WasdUiKit.of(self)
	if kit != null:
		kit.look_changed.connect(_build)


func _exit_tree() -> void:
	if _did_pause and is_inside_tree():
		get_tree().paused = _paused_before
		_did_pause = false


func _input(event: InputEvent) -> void:
	var back: String = options.get("back", "")
	if back != "" and not _done and event.is_action_pressed(&"ui_cancel") and _on_top():
		get_viewport().set_input_as_handled()
		choose(back)


## Chooses an item as the player would: emits `chosen` and, unless the screen was made with `keep`, closes it.
func choose(id: String) -> void:
	var kit := WasdUiKit.of(self)
	if _done or kit == null:
		return
	if id == "options" or id == "settings":
		var panel := kit.settings(options.get("settings", []))
		for part: Control in _content:
			part.visible = false
		if not panel.tree_exited.is_connected(_show_content):
			panel.tree_exited.connect(_show_content, CONNECT_ONE_SHOT)
		return
	var heard := not chosen.get_connections().is_empty()
	# The game's tree, also once the screen has closed and left it.
	var tree := kit.get_tree()
	if not options.get("keep", false):
		_done = true
		if _did_pause:
			tree.paused = _paused_before
			_did_pause = false
		kit.close(self)
	chosen.emit(id)
	if id == "quit" or id == "exit":
		tree.quit()
	elif (id == "restart" or id == "retry") and not heard:
		tree.reload_current_scene()


func _show_content() -> void:
	for part: Control in _content:
		if is_instance_valid(part):
			part.visible = true


## Whether no other menu stands over this one. WasdUi holds a menu that it shows in a frame of its own, the uppermost
## last.
func _on_top() -> bool:
	var frame := get_parent()
	if frame == null:
		return true
	var stage := frame.get_parent() if frame is ScrollContainer else null
	if stage == null:
		return frame.get_child(frame.get_child_count() - 1) == self
	return stage.get_child(stage.get_child_count() - 1) == frame


## What the screen says and the least room around it: a screen too small for that scrolls.
func _get_minimum_size() -> Vector2:
	if not is_instance_valid(_margin) or _margin.get_child_count() == 0:
		return Vector2.ZERO
	var page := (_margin.get_child(0) as Control).get_combined_minimum_size()
	return Vector2(page.x + _margin.get_theme_constant(&"margin_left") + _margin.get_theme_constant(&"margin_right"), page.y + 2.0 * _tight)


func _notification(what: int) -> void:
	if what == NOTIFICATION_RESIZED:
		_fit()


## Gives what the screen says as much room over and under it as the screen can spare.
func _fit() -> void:
	if not is_instance_valid(_margin) or _margin.get_child_count() == 0:
		return
	var page := (_margin.get_child(0) as Control).get_combined_minimum_size()
	var room := clampi(floori((size.y - page.y) * 0.5), _tight, _roomy)
	for side: StringName in [&"margin_top", &"margin_bottom"]:
		if _margin.get_theme_constant(side) != room:
			_margin.add_theme_constant_override(side, room)
	update_minimum_size()


func _build() -> void:
	var kit := WasdUiKit.of(self)
	if kit == null:
		return
	for child: Node in get_children():
		remove_child(child)
		child.queue_free()
	_buttons.clear()
	_content.clear()
	var scale := kit.get_ui_scale()
	var v := kit.values()
	var background: Variant = options.get("background")
	var boxed: bool = options.get("panel", false)
	var left: bool = options.get("side", "center") == "left"
	# What the words stand on decides their color: the look's own on a panel, dark or light on a color of the game's,
	# and white with a dark outline over a picture or over the game itself.
	var ink: Color = v["text"]
	var outlined := false
	if background is Color:
		var sheet := TextureRect.new()
		var shade := Gradient.new()
		shade.set_color(0, (background as Color).lightened(0.06))
		shade.set_color(1, (background as Color).darkened(0.28))
		var fall := GradientTexture2D.new()
		fall.gradient = shade
		fall.fill_from = Vector2(0.5, 0.0)
		fall.fill_to = Vector2(0.5, 1.0)
		fall.width = 8
		fall.height = 64
		sheet.texture = fall
		sheet.stretch_mode = TextureRect.STRETCH_SCALE
		_cover(sheet)
		if not boxed:
			ink = WasdUiLooks.on(background)
	elif background is Texture2D:
		var art := TextureRect.new()
		art.texture = background
		art.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
		art.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_COVERED
		_cover(art)
	if not boxed and not background is Color:
		ink = Color.WHITE
		outlined = true
		# A shade behind the words, so that they read over whatever is there.
		var shade := Gradient.new()
		shade.set_color(0, Color(0, 0, 0, 0.62 if left else 0.0))
		shade.set_color(1, Color(0, 0, 0, 0.0 if left else 0.5))
		var fall := GradientTexture2D.new()
		fall.gradient = shade
		fall.fill_from = Vector2(0.0, 0.5) if left else Vector2(0.5, 0.25)
		fall.fill_to = Vector2(0.7, 0.5) if left else Vector2(0.5, 1.0)
		fall.width = 64
		fall.height = 64
		var scrim := TextureRect.new()
		scrim.texture = fall
		scrim.stretch_mode = TextureRect.STRETCH_SCALE
		_cover(scrim)

	var margin := MarginContainer.new()
	margin.mouse_filter = Control.MOUSE_FILTER_IGNORE
	margin.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var whole := get_viewport_rect().size
	var side_room := roundi(maxf(whole.x * (0.07 if left else 0.04), 24.0 * scale))
	for side: String in ["margin_left", "margin_right"]:
		margin.add_theme_constant_override(side, side_room)
	_roomy = roundi(maxf(whole.y * 0.06, 24.0 * scale))
	_tight = roundi(8.0 * scale)
	for side: String in ["margin_top", "margin_bottom"]:
		margin.add_theme_constant_override(side, _roomy)
	add_child(margin)
	_content.append(margin)
	_margin = margin
	# What the screen says, in the middle of what the footer leaves, and the footer under it.
	var page := VBoxContainer.new()
	page.mouse_filter = Control.MOUSE_FILTER_IGNORE
	page.add_theme_constant_override(&"separation", roundi(12.0 * scale))
	margin.add_child(page)
	margin.minimum_size_changed.connect(_fit)
	var column := VBoxContainer.new()
	column.mouse_filter = Control.MOUSE_FILTER_IGNORE
	column.alignment = BoxContainer.ALIGNMENT_CENTER
	column.size_flags_horizontal = Control.SIZE_SHRINK_BEGIN if left else Control.SIZE_SHRINK_CENTER
	column.size_flags_vertical = Control.SIZE_EXPAND | Control.SIZE_SHRINK_CENTER
	column.add_theme_constant_override(&"separation", roundi(10.0 * scale))
	var across := HORIZONTAL_ALIGNMENT_LEFT if left else HORIZONTAL_ALIGNMENT_CENTER
	if boxed:
		var box := PanelContainer.new()
		box.size_flags_horizontal = column.size_flags_horizontal
		box.size_flags_vertical = column.size_flags_vertical
		column.size_flags_vertical = Control.SIZE_FILL
		page.add_child(box)
		box.add_child(column)
	else:
		page.add_child(column)

	var kicker: String = options.get("kicker", "")
	if kicker != "":
		var small := _words(column, kit.cased(kicker), &"Caption", across)
		# As large as body text, so that it reads over a picture.
		small.add_theme_font_size_override(&"font_size", kit.size_of("body"))
		small.add_theme_color_override(&"font_color", kit.color("accent") if outlined or boxed else Color(ink, 0.8))
		if outlined:
			_outline(small, scale)
	var title: String = options.get("title", "")
	if title != "":
		var big := _words(column, kit.cased(title), &"HeaderLarge" if boxed else &"Display", across)
		if not boxed:
			big.add_theme_color_override(&"font_color", ink)
		if outlined:
			_outline(big, scale)
	var subtitle: String = options.get("subtitle", "")
	if subtitle != "":
		var under := _words(column, subtitle, &"MutedLabel" if boxed else &"", across)
		under.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		under.custom_minimum_size.x = roundf(320.0 * scale)
		if not boxed:
			under.add_theme_color_override(&"font_color", Color(ink, 0.86))
			under.add_theme_font_size_override(&"font_size", kit.size_of("small"))
		if outlined:
			_outline(under, scale)
	_gap(column, 8.0 * scale)

	if options.has("stars"):
		var row := HBoxContainer.new()
		row.alignment = BoxContainer.ALIGNMENT_BEGIN if left else BoxContainer.ALIGNMENT_CENTER
		row.add_theme_constant_override(&"separation", roundi(8.0 * scale))
		var earned := int(options["stars"])
		var side := roundf(54.0 * scale)
		for index: int in int(options.get("stars_of", 3)):
			var star := TextureRect.new()
			star.custom_minimum_size = Vector2(side, side)
			star.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
			star.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
			star.texture = kit.icon("star", kit.color("warn") if index < earned else Color(ink, 0.28), side / scale, outlined and index < earned, index < earned)
			row.add_child(star)
		column.add_child(row)
		_gap(column, 4.0 * scale)
	var stats: Array = options.get("stats", [])
	if not stats.is_empty():
		var card := PanelContainer.new()
		card.theme_type_variation = &"WellPanel" if boxed else &"CardPanel"
		var wide := roundf(340.0 * scale)
		card.custom_minimum_size.x = wide
		var rows := VBoxContainer.new()
		rows.add_theme_constant_override(&"separation", roundi(8.0 * scale))
		card.add_child(rows)
		# In the tree before the rows, so that a value can be measured in the look's fonts.
		column.add_child(card)
		for stat: Variant in stats:
			var pair: Array = stat if stat is Array else [stat.get("text", ""), stat.get("value", "")]
			var row := HBoxContainer.new()
			rows.add_child(row)
			var name := Label.new()
			name.text = str(pair[0])
			name.theme_type_variation = &"MutedLabel"
			name.size_flags_horizontal = Control.SIZE_EXPAND_FILL
			row.add_child(name)
			var value := Label.new()
			value.text = WasdStat._grouped(pair[1]) if pair[1] is int else str(pair[1])
			value.theme_type_variation = &"Number"
			row.add_child(value)
			if pair[1] is String and value.get_minimum_size().x > wide * 0.45:
				# Words, not a number: on a line of their own under the name, in body text that wraps.
				row.remove_child(value)
				value.theme_type_variation = &""
				value.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
				value.size_flags_horizontal = Control.SIZE_EXPAND_FILL
				rows.add_child(value)
				rows.move_child(value, row.get_index() + 1)
		_gap(column, 8.0 * scale)

	var items: Array = options.get("items", [])
	# The buttons take the width of the widest of them, not that of the title over them; on a panel, its width.
	var choices := VBoxContainer.new()
	choices.mouse_filter = Control.MOUSE_FILTER_IGNORE
	choices.add_theme_constant_override(&"separation", roundi(10.0 * scale))
	choices.size_flags_horizontal = Control.SIZE_FILL if boxed else column.size_flags_horizontal
	column.add_child(choices)
	var first := true
	for item: Variant in items:
		var entry: Dictionary = item if item is Dictionary else {"text": str(item)}
		var id: String = entry.get("id", str(entry.get("text", "")).to_snake_case())
		if (id == "quit" or id == "exit") and OS.has_feature("web"):
			# A page cannot close itself.
			continue
		var kind: String = entry.get("kind", "accent" if first else "")
		var made := kit.button(str(entry.get("text", id.capitalize())), entry.get("icon", ""), kind)
		made.custom_minimum_size.x = roundf(float(options.get("width", 300.0)) * scale)
		if left:
			# Words and icons at one line down the column, under the title's.
			made.alignment = HORIZONTAL_ALIGNMENT_LEFT
		made.disabled = entry.get("disabled", false)
		made.pressed.connect(choose.bind(id))
		choices.add_child(made)
		_buttons.append(made)
		first = false
	var footer: String = options.get("footer", "")
	if footer != "":
		var last := Label.new()
		last.text = footer
		last.mouse_filter = Control.MOUSE_FILTER_IGNORE
		last.theme_type_variation = &"Caption"
		# Under the panel, if there is one: on the color of the game's backdrop, or white with an outline over a
		# picture or over the game, as large as body text.
		last.add_theme_font_size_override(&"font_size", kit.size_of("body"))
		last.add_theme_color_override(&"font_color", Color(WasdUiLooks.on(background) if background is Color else Color.WHITE, 0.86))
		if not background is Color:
			_outline(last, scale)
		last.size_flags_horizontal = Control.SIZE_SHRINK_BEGIN if left else Control.SIZE_SHRINK_CENTER
		page.add_child(last)
	if kit.motion and is_inside_tree():
		# The lines come in one after another.
		var wait := 0.0
		var lines: Array[Node] = column.get_children()
		lines.remove_at(lines.find(choices))
		lines.append_array(choices.get_children())
		for child: Node in lines:
			var line := child as Control
			line.modulate.a = 0.0
			create_tween().tween_property(line, ^"modulate:a", 1.0, 0.22).set_delay(wait)
			wait += 0.045


func _cover(sheet: Control) -> void:
	sheet.mouse_filter = Control.MOUSE_FILTER_IGNORE
	sheet.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	add_child(sheet)


func _words(column: VBoxContainer, text: String, variation: StringName, across: HorizontalAlignment) -> Label:
	var made := Label.new()
	made.text = text
	made.mouse_filter = Control.MOUSE_FILTER_IGNORE
	made.theme_type_variation = variation
	made.horizontal_alignment = across
	column.add_child(made)
	return made


func _gap(column: VBoxContainer, high: float) -> void:
	var room := Control.new()
	room.mouse_filter = Control.MOUSE_FILTER_IGNORE
	room.custom_minimum_size.y = roundf(high)
	column.add_child(room)


## A dark outline and a shadow for words that stand over a picture or over the game.
func _outline(words: Label, scale: float) -> void:
	var high := words.get_theme_font_size(&"font_size")
	var around := clampi(roundi(high * 0.1), 3, roundi(7.0 * scale))
	words.add_theme_color_override(&"font_outline_color", Color(0.02, 0.02, 0.04, 0.75))
	words.add_theme_constant_override(&"outline_size", around)
	words.add_theme_color_override(&"font_shadow_color", Color(0, 0, 0, 0.4))
	words.add_theme_constant_override(&"shadow_offset_y", maxi(roundi(high * 0.05), 1))
	words.add_theme_constant_override(&"shadow_outline_size", around)
