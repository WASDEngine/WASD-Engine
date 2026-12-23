---
name: mpfb
description: Customize MakeHuman models for Godot and Unreal fallback.
---

# Create a human

Use `game_create_human` with a name and project. It rigs and imports a human in one call. Unreal prefers MetaHuman Creator. Godot and fallback use MakeHuman.

For custom MakeHuman options run this in `mcp__wasd_blender__execute_python`.

```python
import wasd_addons
wasd_addons.enable("mpfb")
import wasd_mpfb as m
result = m.create("/absolute/Anna.glb", "lead", seed=7, engine="godot")
```

- Start with `lead` (F29), `runner` (F24), `detective` (M43), `mechanic` (M35), `director` (F51) or `mentor` (M68). Keep the preset and seed for the same person. Override only what matters, e.g. `age=36, eyes="brown", outfit="formal"`.
- The default `quality="hero"` bakes 8K skin color, normals and surface properties for close-ups. It adds procedural detail to the source skin and uses more memory. Use `"game"` for lighter speaking characters or `"crowd"` for distant bodies without facial controls.
- Include the returned `credit` in game credits, describe further edits and keep adapted strand hair under CC BY-SA 4.0. For system assets alone use `cc0=True`. More options in `references/asset-packs.md` via `game_addons` action `guide`, id `mpfb`, reference.

## Godot

Export inside the project. Install `wasd-face`, `wasd-materials`, `wasd-character` and `universal-animation-library`. After import run `godot_script` on `res://addons/universal_animation_library/retarget.gd` with the model's res:// path as its argument. Reimport. Add the model under `WasdCharacter3D` before adding the character to the scene. Check a walk. For hero and game, test `hero.face.feel("grin")`. For crowds, call `WasdSurface.human(model)` directly.

## Unreal

For custom exports set `engine="unreal"` and import with `unreal_python`. Use the single SkeletalMesh, its own Skeleton and named morph targets such as `blink_l`, `mouth_open` and `smile`. Retarget locomotion to its skeleton. Check a pose and, for hero or game, an expression.
