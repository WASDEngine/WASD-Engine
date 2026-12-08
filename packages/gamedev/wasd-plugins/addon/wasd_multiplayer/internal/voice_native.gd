# SPDX-License-Identifier: CC0-1.0
# The voice backend of desktop builds: Godot's own microphone input (AudioServer.get_input_frames, which needs the
# project setting audio/driver/enable_input), WebRTC's echo cancellation, noise suppression, and gain control, and
# Opus, through the TwoVoip extension (MIT), which WASD Engine's multiplayer setup adds to games with voice chat. The
# echo canceller hears what the game plays through an AudioEffectCapture this backend adds to the Master bus while it
# runs. TwoVoip's classes are reached by name, so this script loads in builds without the extension, such as the Web
# and server builds. Each speaker plays through an AudioStreamPlayer, or in proximity mode through an
# AudioStreamPlayer2D or 3D under the node their voice comes from, which pans the voice by where the camera has that
# node; how loud it plays follows voice.gd's mix, by the distance from the listener's own node, as in Web builds.
extends RefCounted

const RATE := 48000
## Encoded frames last 40 ms, as in Web builds.
const FRAME_MS := 40
## Frame flags (the low two bits of a packet's flags): how long each Opus frame of the packet lasts.
const FLAGS_BY_MS := {20: 0, 40: 1, 60: 2, 10: 3}
const MS_BY_FLAGS := {0: 20, 1: 40, 2: 60, 3: 10}
const BITRATE := 24000
## Open mic sends while the microphone's level (RMS) stays above this, and for VAD_HOLD seconds after.
const VAD_LEVEL := 0.012
const VAD_HOLD := 0.4
## Input chunks kept at most; older input is skipped, so a slow frame never builds up delay.
const MAX_CHUNKS := 8
## TwoVoipOpusEncoder.SIGNAL_VOICE.
const SIGNAL_VOICE := 1
## TwoVoipWebRTCConditioner.DENOISING_MODERATE.
const DENOISING_MODERATE := 2
## A speaker's playback holds up to BUFFER_SECONDS of voice and ends a talk spurt after STALE_SECONDS without packets,
## after which it takes no packets: the next spurt plays through a new playback of the same player. Past MAX_QUEUE
## seconds of queued voice it plays faster, up to RECOVERY_SPEED, until TARGET_QUEUE seconds remain, so a burst of late
## packets never leaves a speaker behind.
const BUFFER_SECONDS := 1.0
const STALE_SECONDS := 1.0
const TARGET_QUEUE := 0.1
const MAX_QUEUE := 0.3
const RECOVERY_SPEED := 1.5

var _host: Node
var _conditioner: Object
var _encoder: Object
## What the game plays, which the echo canceller removes from the microphone's signal.
var _render: AudioEffectCapture
## The microphone's sample rate, at which the conditioner takes both the microphone's and the game's sound.
var _input_rate := 0.0
## Microphone input that makes no whole chunk yet. Godot's input buffer holds only a few audio callbacks, 2048 frames
## (43 ms) with CoreAudio's usual 512, less than a chunk, and counts what it holds modulo its size, so each frame takes
## all of it.
var _input := PackedVector2Array()
var _echo := "none"
var _capture := "off"
var _sending := false
var _vad_until := 0.0
var _level := 0.0
var _packets: Array[PackedByteArray] = []
var _speakers := {}
var _volume := 1.0
var _problem := {}
var _running := false


static func supported() -> bool:
	return not OS.has_feature("web") and ClassDB.class_exists("TwoVoipOpusEncoder") \
			and ClassDB.class_exists("TwoVoipConditioner") and ClassDB.class_exists("AudioStreamOpus")


func _init(host: Node) -> void:
	_host = host


func start() -> Dictionary:
	_running = true
	var failure := _open_microphone()
	if failure.is_empty():
		return {"ok": true, "talk": true}
	failure.merge({"ok": true, "talk": false})
	return failure


func _open_microphone() -> Dictionary:
	if not bool(ProjectSettings.get_setting("audio/driver/enable_input", false)):
		return {"error": "microphone_off", "message": "This game can't use the microphone.",
				"advice": "Turn on the project setting audio/driver/enable_input; WASD Engine's multiplayer setup " \
						+ "does so for games with voice chat."}
	if AudioServer.set_input_device_active(true) != OK:
		return {"error": "no_microphone", "message": "No microphone was found."}
	var input_rate := int(AudioServer.get_input_mix_rate())
	_input_rate = input_rate
	_input.clear()
	_echo = "none"
	if ClassDB.class_exists("TwoVoipWebRTCConditioner"):
		_conditioner = ClassDB.instantiate("TwoVoipWebRTCConditioner")
		if _conditioner.call("initialize", FRAME_MS, input_rate, RATE, 1) == OK:
			_conditioner.call("set_echo_cancel_enabled", true)
			_conditioner.call("set_denoising_level", DENOISING_MODERATE)
			_conditioner.call("set_agc_enabled", true)
			_render = AudioEffectCapture.new()
			_render.buffer_length = 0.5
			AudioServer.add_bus_effect(0, _render)
			_echo = "webrtc"
		else:
			_conditioner = null
	if _conditioner == null:
		_conditioner = ClassDB.instantiate("TwoVoipConditioner")
		if _conditioner.call("initialize", FRAME_MS, input_rate, RATE, 1) != OK:
			_conditioner = null
	_encoder = ClassDB.instantiate("TwoVoipOpusEncoder")
	if _conditioner == null or _encoder.call("initialize", RATE, 1, int(_conditioner.call("get_output_chunk_size"))) != OK:
		_close_microphone()
		return {"error": "microphone_failed", "message": "The microphone could not start."}
	_encoder.call("set_bitrate", BITRATE)
	_encoder.call("set_complexity", 5)
	_encoder.call("set_signal_type", SIGNAL_VOICE)
	# Lets a listener rebuild one lost packet from the next one (voice.gd passes the gap on).
	_encoder.call("set_inband_perc", 10)
	return {}


func stop() -> void:
	_close_microphone()
	_running = false
	_packets.clear()
	_sending = false
	for speaker in _speakers.keys():
		remove(int(speaker))


func _close_microphone() -> void:
	if _conditioner != null or _encoder != null:
		AudioServer.set_input_device_active(false)
	if _render != null:
		for index in AudioServer.get_bus_effect_count(0):
			if AudioServer.get_bus_effect(0, index) == _render:
				AudioServer.remove_bus_effect(0, index)
				break
	_render = null
	_conditioner = null
	_encoder = null
	_input.clear()
	_echo = "none"


func tick(now: float) -> void:
	if not _running or _conditioner == null:
		return
	var waiting := AudioServer.get_input_frames_available()
	if waiting > 0:
		_input.append_array(AudioServer.get_input_frames(waiting))
	_encode_input(now)


## Conditions and encodes each whole chunk of the microphone input taken so far, and keeps the rest for the next frame.
## Input beyond MAX_CHUNKS chunks goes, oldest first, with the game's sound of the same time.
func _encode_input(now: float) -> void:
	var chunk := int(_conditioner.call("get_input_chunk_size"))
	if chunk <= 0:
		return
	var excess := _input.size() - chunk * MAX_CHUNKS
	if excess > 0:
		_input = _input.slice(excess)
		if _render != null:
			_render.get_buffer(_played_frames(excess))
	var sent := false
	var used := 0
	while _input.size() - used >= chunk:
		var frames := _input.slice(used, used + chunk)
		used += chunk
		var clean: PackedVector2Array = _conditioner.call("condition", frames, _take_played(chunk))
		var level := float(_conditioner.call("get_rms"))
		_level = maxf(level, _level * 0.8)
		if _capture == "vad" and level > VAD_LEVEL:
			_vad_until = now + VAD_HOLD
		var send := _capture == "on" or (_capture == "vad" and now < _vad_until)
		if not send:
			continue
		var packet: PackedByteArray = _encoder.call("encode_chunk", clean, PackedByteArray())
		if not packet.is_empty():
			_packets.append(packet)
			sent = true
	_input = _input.slice(used)
	_sending = sent or (_sending and (_capture == "on" or now < _vad_until))


## The game's sound over the time of [param frames] microphone frames, as far as the capture holds it, at the
## microphone's rate, for the echo canceller.
func _take_played(frames: int) -> PackedVector2Array:
	if _render == null:
		return PackedVector2Array()
	return _resample(_render.get_buffer(_played_frames(frames)), AudioServer.get_mix_rate(), _input_rate, frames)


## How many frames of the capture, as far as it holds them, cover the time of [param frames] microphone frames: the
## capture runs at Godot's mix rate, the output device's, which on macOS can differ from the microphone's.
func _played_frames(frames: int) -> int:
	return mini(roundi(frames * AudioServer.get_mix_rate() / _input_rate), _render.get_frames_available())


## [param frames] at [param from] Hz as [param to] Hz, by linear interpolation, and at most [param limit] frames.
static func _resample(frames: PackedVector2Array, from: float, to: float, limit: int) -> PackedVector2Array:
	if from == to or frames.is_empty():
		return frames.slice(0, limit)
	var count := mini(roundi(frames.size() * to / from), limit)
	var resampled := PackedVector2Array()
	resampled.resize(count)
	var step := from / to
	var last := frames.size() - 1
	for i in count:
		var at := i * step
		var index := mini(int(at), last)
		resampled[i] = frames[index].lerp(frames[mini(index + 1, last)], at - index)
	return resampled


func take_problem() -> Dictionary:
	var problem := _problem
	_problem = {}
	return problem


func set_capture(mode: String) -> void:
	_capture = mode
	if mode == "off":
		_sending = false


func take_packets() -> Array[PackedByteArray]:
	var taken := _packets
	_packets = []
	return taken


func sending() -> bool:
	return _sending


func frame_flags() -> int:
	return int(FLAGS_BY_MS[FRAME_MS])


## Plays one packet of [param speaker]: their Opus frame starts at [param offset] in [param data].
func play(speaker: int, seq: int, flags: int, data: PackedByteArray, offset: int) -> void:
	var milliseconds := int(MS_BY_FLAGS.get(flags & 3, FRAME_MS))
	var entry: Dictionary = _speakers.get(speaker, {})
	# A speaker's player goes with the node it plays under, such as an emitter that the game freed.
	if entry.is_empty() or int(entry.get("ms", 0)) != milliseconds or _node(entry.get("player")) == null:
		entry = _open_speaker(speaker, _node(entry.get("target")), milliseconds)
		if entry.is_empty():
			return
	var playback: Object = entry.get("playback")
	# A playback takes packets from initialize() until its talk spurt ends; push_silence(0) adds nothing and fails
	# only once it no longer takes them.
	if playback == null or int(playback.call("push_silence", 0)) != 0:
		playback = _start_playback(speaker, entry)
		if playback == null:
			return
	var last := int(entry.get("seq", -1))
	if last >= 0 and seq == ((last + 2) & 0xFFFF):
		# One packet went missing: this packet carries a copy of it for Opus to rebuild.
		playback.call("push_opus_packet", data, offset, 1)
	playback.call("push_opus_packet", data, offset, 0)
	entry["seq"] = seq
	var queued := int(playback.call("queue_length_frames"))
	if queued > int(RATE * MAX_QUEUE) and int(playback.call("get_playout_recovery_remaining_frames")) <= 0:
		playback.call("request_playout_recovery", queued - int(RATE * TARGET_QUEUE))


## Moves one speaker's voice under [param target], unless its player is there already. The range changes nothing here:
## set_mix() gives the volume.
func place(speaker: int, target: Node, _reach: float) -> void:
	var entry: Dictionary = _speakers.get(speaker, {})
	if entry.is_empty():
		_speakers[speaker] = {"target": weakref(target) if target != null else null}
		return
	if _node(entry.get("player")) != null and _node(entry.get("target")) == target:
		return
	_open_speaker(speaker, target, int(entry.get("ms", 0)))


## Creates the player of one speaker, under [param target] for proximity or under the add-on otherwise, at the gain of
## the speaker's former player.
func _open_speaker(speaker: int, target: Node, milliseconds: int) -> Dictionary:
	var gain := float((_speakers.get(speaker, {}) as Dictionary).get("gain", 1.0))
	remove(speaker)
	var entry := {"target": weakref(target) if target != null else null, "ms": milliseconds, "seq": -1, "gain": gain}
	if milliseconds <= 0:
		_speakers[speaker] = entry
		return entry
	var player := _new_player(target)
	player.name = "WasdVoice%d" % speaker
	player.set("stream", ClassDB.instantiate("AudioStreamOpus"))
	_set_player_volume(player, gain)
	(target if target != null else _host).add_child(player)
	entry["player"] = weakref(player)
	_speakers[speaker] = entry
	if _start_playback(speaker, entry) == null:
		return {}
	return entry


## Starts a new playback on the speaker's player for the next talk spurt, as each play() of an AudioStreamOpus makes
## one; on failure the speaker's player goes, so that the next packet starts over. A player out of the scene tree, under
## an emitter that left it, starts none until voice.gd places the speaker anew.
func _start_playback(speaker: int, entry: Dictionary) -> Object:
	var player := _node(entry.get("player"))
	if player == null or not player.is_inside_tree():
		return null
	player.call("play")
	var playback: Object = player.call("get_stream_playback")
	var frame_size := RATE * int(entry.get("ms", FRAME_MS)) / 1000
	if playback == null or playback.call("initialize", RATE, 1, frame_size, BUFFER_SECONDS, STALE_SECONDS) != OK \
			or playback.call("configure_playout_recovery", int(RATE * TARGET_QUEUE), RECOVERY_SPEED) != OK:
		remove(speaker)
		_problem = {"error": "playback_failed", "message": "Voice chat could not play.", "talk": _conditioner != null}
		return null
	entry["playback"] = playback
	return playback


## A player for one speaker's voice: an AudioStreamPlayer3D or 2D under a [param target] in the world, which pans the
## voice by where the camera has the target, or else an AudioStreamPlayer. The 3D and 2D players attenuate nothing, as
## Godot would measure the distance from the camera or the screen's center rather than from the listener's emitter;
## set_mix() gives the volume.
static func _new_player(target: Node) -> Node:
	if target is Node3D:
		var player_3d := AudioStreamPlayer3D.new()
		player_3d.attenuation_model = AudioStreamPlayer3D.ATTENUATION_DISABLED
		player_3d.max_distance = 0.0
		player_3d.attenuation_filter_db = 0.0
		# Room for the loudest voice volume, 2 (6 dB).
		player_3d.max_db = 6.0
		return player_3d
	if target is Node2D:
		var player_2d := AudioStreamPlayer2D.new()
		player_2d.attenuation = 0.0
		player_2d.max_distance = INF
		return player_2d
	return AudioStreamPlayer.new()


## Sets how loud one speaker plays: [param gain] is voice.gd's mix, which in proximity mode fades a voice out with the
## distance between the speaker's emitter and the listener's, as in Web builds. Godot's AudioStreamPlayer2D and 3D pan
## the voice themselves.
func set_mix(speaker: int, gain: float, _pan: float) -> void:
	var entry: Dictionary = _speakers.get(speaker, {})
	if entry.is_empty() or float(entry.get("gain", 1.0)) == gain:
		return
	entry["gain"] = gain
	_set_player_volume(_node(entry.get("player")), gain)


## Plays [param player] at the voice volume times [param gain]; a gain of 0 silences it (-80 dB).
func _set_player_volume(player: Node, gain: float) -> void:
	if player != null:
		player.set("volume_db", linear_to_db(maxf(_volume * gain, 0.0001)))


func remove(speaker: int) -> void:
	var entry: Dictionary = _speakers.get(speaker, {})
	_speakers.erase(speaker)
	var player := _node(entry.get("player"))
	if player != null:
		player.queue_free()


func set_volume(volume: float) -> void:
	_volume = volume
	for entry in _speakers.values():
		_set_player_volume(_node((entry as Dictionary).get("player")), float((entry as Dictionary).get("gain", 1.0)))


func status() -> Dictionary:
	return {"echo_cancellation": _echo, "level": _level}


## The node a WeakRef still holds, or null.
static func _node(ref: Variant) -> Node:
	return (ref as WeakRef).get_ref() as Node if ref is WeakRef else null
