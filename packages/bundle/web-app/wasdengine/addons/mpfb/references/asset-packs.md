# Customize a human

Pass overrides to `m.create`. Keep the seed and change one feature at a time.

- `gender` accepts `female` or `male`. Set `age` in years from 12 to 90. For MakeHuman's body targets, use `ethnicity="african"`, `"asian"`, `"caucasian"` or shares like `{"asian": 3, "african": 1}`. Skin follows the largest share, age and gender. Override with a textured system skin such as `young_asian_female`.
- Use `build={"height": .6, "weight": .4, "muscle": .7, "proportions": .5}` with sliders from 0 to 1. Pick `face` from `oval`, `heart`, `square`, `angular`, `round`. Set `makeup` from 0 to 1. Choose `eyes` from `brown`, `dark`, `hazel`, `green`, `blue`, `gray`.
- Leave `brows` and `lashes` unset for individual hairs that follow expressions at `hero` and `game` quality. Pass a MakeHuman asset name to use its cards instead, or `False` to omit that feature.
- Choose `hair_color` from `black`, `dark`, `brown`, `auburn`, `red`, `blonde`, `gray`, `white`. For adult portraits, `hair` takes strand styles `cascade`, `crop`, `curls`, `plaits` or cards `daisy`, `sweep`, `braided_bun`. Set `scan` to `"soft"`, `"defined"` or `False`. Keep the returned credit.
- `cc0=True` uses only system assets. Crowd and under-18 characters always use these. Try `hair="bob01"`, `"ponytail01"`, `"afro01"`, `"short02"` or `False`.
- Use `outfit="casual"`, `"formal"`, `"sport"`, `"work"` or an exact list such as `["male_worksuit01", "shoes02"]`. Inspect custom fits in motion. List asset folders with `os.listdir(os.path.join(wasd_addons.assets("mpfb"), "clothes"))`.

For custom animation, keep an editable body with `body = m.human("male", age=36, quality="game")`. The armature is `body.parent`. Call `m.add_face(body)` once before animating, except for crowds. Use `m.export(body, path)` to write the rig and its clips. For Unreal, pass `engine="unreal"` to `human`, export at rest and animate facial morphs in Unreal.
