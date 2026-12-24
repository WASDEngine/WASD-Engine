---
kind: upgrade-guide
description: "Unreal game_create_human calls can return a prepared local MetaHuman Blueprint or a MakeHuman mesh without Epic sign-in."
---

# Using local human rigs in Unreal and Godot

English | [中文](guide.zh.md)

## Change

Previously, MetaHuman Creator could request cloud rigging and textures. In Unreal, `game_create_human` now assembles only a local preset with a facial rig and high-resolution textures. A name-only call or `creator` set to `auto` uses MakeHuman if no such preset matches. Godot always uses MakeHuman. Neither engine requires an Epic account for character creation.

## Migration

1. Keep the name-only call for automatic selection. Connected agents still pass an absolute `project` folder. Enable MakeHuman in Add-ons for automatic fallback.
2. Check the returned `creator`. For `metahuman`, use `blueprint`. For `makehuman`, use `path` for the GLB and `mesh` for the imported Unreal skeletal mesh. Read `note` if import fails. Remove checks for a `fallback` reason.
3. For a guaranteed MakeHuman rig, pass `{"name":"Ari","creator":"makehuman"}`. The `hero` and `game` tiers add 52 ARKit-style controls to the original 15. Check `expressions` for the exported count. The `crowd` tier rigs only the body.
4. If you require a MetaHuman Blueprint, pass `{"name":"Ari","creator":"metahuman"}` or specify `metahuman_preset` by name. The call fails if no matching preset is ready.
