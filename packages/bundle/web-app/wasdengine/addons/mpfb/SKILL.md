---
name: mpfb
description: Customize MakeHuman models for Godot and Unreal.
---

# Create a human

Call `game_create_human` with `{"name":"Ari"}` in a Session. A connected agent also passes the absolute `project` folder. Both engines rig and import locally without Epic sign-in.

For custom exports use `mcp__wasd_blender__execute_python`.

```python
import wasd_addons
wasd_addons.enable("mpfb")
import wasd_mpfb as m
result = m.create("/absolute/Anna.glb", "lead", seed=7, engine="godot")
```

- Start with `lead` (F29), `runner` (F24), `detective` (M43), `mechanic` (M35), `director` (F51) or `mentor` (M68). Reuse preset and seed for the same person. Try `age=36, eyes="brown", outfit="formal"`.
- `quality` with texture memory and share of a Web build: `"hero"` (default, close-ups) 110 and 70 MB, `"game"` (speaking characters, Web and phone games) 13 and 20 MB, `"crowd"` (distant bodies, no face) 6 and 2 MB, `"cinematic"` (8K skin, desktop film shots) 380 and 100 MB. `capture=False` leaves out 52 capture controls, 6 MB of a game character.
- Include the returned `credit` in game credits, describe further edits and keep adapted strand hair under CC BY-SA 4.0. For system assets alone use `cc0=True`. More options in `references/asset-packs.md` via `game_addons` action `guide`, id `mpfb`, reference.

## Godot

Keep the `.import` file beside a GLB. It compresses the maps. For custom rigs install `wasd-face` and `wasd-materials`. For locomotion add `wasd-character` and `universal-animation-library`. After import run `godot_script` on `res://addons/universal_animation_library/retarget.gd` with the model's res:// path. Reimport. Add the model under `WasdCharacter3D` before adding the character to the scene. Check a walk. For hero and game, test `hero.face.feel("grin")`. For capture, pass each frame to `hero.face.apply_capture(weights)` and release with `{}`. For crowds, call `WasdSurface.human(model)`.

## Unreal

For custom exports set `engine="unreal"` and import with `unreal_python`, combining its meshes by skeleton. Use the Skeleton and morphs like `jawOpen`. Retarget locomotion and test a pose.
