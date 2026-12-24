# Customize a human

Pass overrides to `m.create`. Keep the seed and change one feature at a time.

- `gender` accepts `female`, `male` or a number between them, from 0 to 1. Set `age` in years from 12 to 90. For MakeHuman's body targets, use `ethnicity="african"`, `"asian"`, `"caucasian"` or shares like `{"asian": 3, "african": 1}`. Skin follows the largest share, age and gender. Override with a textured system skin such as `young_asian_female`. Hair that you don't name follows the largest share too, such as `afro01` for African people, except the plaits, bun and curls of `runner`, `director` and `mentor`.
- Use `build={"height": .6, "weight": .4, "muscle": .7, "proportions": .5}` with sliders from 0 to 1. Pick `face` from `oval`, `heart`, `square`, `angular`, `round`. Set `makeup` from 0 to 1. Choose `eyes` from `brown`, `dark`, `hazel`, `green`, `blue`, `gray`.
- Leave `brows` and `lashes` unset for individual hairs that follow expressions at `hero` and `game` quality. Pass a MakeHuman asset name to use its cards instead, or `False` to omit that feature.
- Choose `hair_color` from `black`, `dark`, `brown`, `auburn`, `red`, `blonde`, `gray`, `white`. For adult portraits, `hair` takes strand styles `cascade`, `crop`, `curls`, `plaits` or cards `daisy`, `sweep`, `braided_bun`. Set `scan` to `"soft"`, `"defined"` or `False`. Keep the returned credit.
- `cc0=True` uses only system assets. Crowd and under-18 characters always use these, and a preset then wears the system cut nearest to its own. Try `hair="bob01"`, `"ponytail01"`, `"afro01"`, `"short02"` or `False`.
- Use `outfit="casual"`, `"formal"`, `"sport"`, `"work"` or an exact list such as `["male_worksuit01", "shoes02"]`. Inspect custom fits in motion. List asset folders with `os.listdir(os.path.join(wasd_addons.assets("mpfb"), "clothes"))`.
- The geometry adds about 80 to 110 MB of memory at `hero` and 25 to 30 MB at `game` to the texture memory of each quality, half of that without a strand style.
- A `cinematic` GLB can be larger than 100 MiB. The project's history and backups leave out such a file, so keep the script that makes it.

For custom animation, keep an editable body with `body = m.human("male", age=36, quality="game")`. The armature is `body.parent`. Call `m.add_face(body)` once before animating, except for crowds. Use `m.export(body, path)` to write the rig, its clips and props parented to a bone such as `hand_r`, with the meshes parented to them. Set `hide_viewport` on a part to leave it out. It applies modifiers of yours, such as Decimate, to parts without shape keys, as all parts of a crowd person are. `texture_size=1024` caps the maps. For Unreal, pass `engine="unreal"` to `human`, export at rest and animate facial morphs in Unreal. That GLB holds one mesh for each set of morphs, all on one skeleton. The default import of a glTF file makes a skeletal mesh of each, so set `combine_skeletal_meshes_behavior` of its mesh pipeline to `BY_SKELETON`.

## Animate the face

Hero and game characters have 52 capture controls with ARKit-style names, plus 15 expressions including `smile`, `grin` and `mouth_open`. Inspect `m.FACE_SHAPES` for every name. Weights run from 0 to 1. Left and right belong to the character. For a Web or phone game with many people, `capture=False` leaves out the 52. A game character then takes 14 MB of a Web build instead of 20. For an editable body, call `m.add_face(body, m.EXPRESSIONS)`.

- In Godot, call `WasdFace3D.add_to(model)` once with WASD Face and WASD Materials installed. Send the returned face a complete frame such as `face.apply_capture({"mouthSmileLeft": 0.7, "browOuterUpRight": 0.5})`. Missing channels reset. Call `face.apply_capture({})` to resume automatic motion.
- In Unreal, set the same names on the Skeletal Mesh Component with `Set Morph Target`. Reset unused weights to zero. The single mesh carries the fitted lashes, eyes and mouth.
- Combine `jawOpen` with up to the same weight of `mouthClose` to bring the lips together while the jaw stays lowered. Use `tongueOut` on its own for an open mouth with extended tongue. Use either directional `eyeLook` controls or the two eye bones for gaze. Avoid doubling a motion such as `blink_l` and `eyeBlinkLeft`.
