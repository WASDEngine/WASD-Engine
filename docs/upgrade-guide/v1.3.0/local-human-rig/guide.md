---
kind: upgrade-guide
description: "Unreal game_create_human calls can return a prepared local MetaHuman Blueprint or a MakeHuman mesh without Epic sign-in."
---

# Using local human rigs in Unreal and Godot

English | [中文](guide.zh.md)

## Change

Previously, MetaHuman Creator could request cloud rigging and textures. In Unreal, `game_create_human` now assembles a preset that already has a facial rig and high-resolution textures on this computer. Epic prepares one of its stock presets only after the user enabled **High-fidelity MetaHumans** in **Settings → General → Game engines**. A name-only call or `creator` set to `auto` uses MakeHuman if no such preset matches. Godot always uses MakeHuman. Neither engine requires an Epic account for character creation.

## Migration

1. Keep the name-only call for automatic selection. Connected agents still pass an absolute `project` folder. Enable MakeHuman in Add-ons for automatic fallback. If the project's editor cannot take the call, for example because it still finishes the work of a stopped one, the call fails with the reason and makes no other kind of human. If only unsaved changes in the editor are in the way of a MetaHuman, the call uses MakeHuman, and `note` says to save the project and then pass `creator: "metahuman"`.
2. Check the returned `creator`. For `metahuman`, use `blueprint`. For `makehuman`, use `path` for the GLB and `mesh` for the imported Unreal skeletal mesh. If import fails, `note` gives the reason, and the same call imports the finished GLB without building it again. `addons` names the Godot add-ons that the call added or updated. Remove checks for a `fallback` reason.
3. For a guaranteed MakeHuman rig, pass `{"name":"Ari","creator":"makehuman"}`. The `hero` and `game` tiers add 52 ARKit-style controls to the original 15. Check `expressions` for the exported count. The `cinematic` tier is `hero` with 8K skin, and `crowd` rigs only the body.
4. If you require a MetaHuman Blueprint, pass `{"name":"Ari","creator":"metahuman"}` or specify `metahuman_preset` by name. The call fails if no matching preset is ready.
