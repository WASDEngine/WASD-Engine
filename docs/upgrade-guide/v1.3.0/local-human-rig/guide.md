---
kind: upgrade-guide
description: "game_create_human now rigs faces and bodies locally with MakeHuman by default in Unreal and Godot. Unreal callers that need a MetaHuman Blueprint must request it explicitly."
---

# Using local human rigs in Unreal and Godot

English | [中文](guide.zh.md)

## Change

Previously, `game_create_human` tried MetaHuman Creator first in Unreal. Now a call with `{"name":"Ari"}` or `creator` set to `auto` uses MakeHuman in both engines. The tool builds and imports a dressed character locally without an Epic account. The `hero` and `game` tiers add 52 ARKit-style controls alongside the original 15 facial controls. The `crowd` tier still rigs only the body.

## Migration

1. For a local rig, keep the name-only call. Connected agents still pass an absolute `project` folder. Check that MakeHuman is enabled in Add-ons.
2. Use `path` for the GLB and `mesh` for the imported Unreal skeletal mesh. If import fails, read `note`. Remove checks for a `fallback` reason. The `expressions` count comes from the exported rig.
3. If your Unreal project requires a `blueprint`, pass `{"name":"Ari","creator":"metahuman"}` or name an exact `metahuman_preset`. This requires a local preset with a rig and textures. If unavailable, the call fails without starting cloud rigging or creating a substitute.
