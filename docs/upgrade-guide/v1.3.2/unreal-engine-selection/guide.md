---
kind: upgrade-guide
description: "WASD Engine runs its own build of Unreal Engine alone, so an Unreal Engine from Epic Games and projects with C++ code no longer run in it, and engineRoot and engineVersion have no effect."
---

# WASD Engine runs only its own build of Unreal Engine

English | [中文](guide.zh.md)

## Change

In 1.3.2, Unreal Engine 5.9 from Epic Games ran your Unreal projects until you installed WASD Engine's own build, and always in a profile that set `engineRoot`. Now WASD Engine runs its own build alone.

- No Unreal project runs until you accept Epic's license and the build is installed, also when an Unreal Engine from Epic Games is on the computer.
- `engineRoot` and `engineVersion` in the `config` of the `unreal` entry have no effect. `ownBuildVersion` must start with three numbers, as in `5.9.0-wasd.2`.
- The build has no compilers. WASD Engine refuses projects that have C++ code, their own or that of a plugin that is on, or that turn on a plugin that the build does not include.
- The build lacks three plugins that Epic's engine turns on in every project: `AnimatorKit`, `ControlRigModules`, and `DatasmithContent`. Changed assets that use a missing plugin stay unsaved, since saving would remove that use for good.
- `unreal_project` no longer takes `cpp`. A call that still passes it gets a Blueprint project.
- The Remote `gameEngines/installOwnBuild`, the field `ownBuild` of an engine's view, and the needs `engine`, `xcode`, and `visualStudio` are gone.

This affects you if you ran Unreal projects with an Unreal Engine from Epic Games, or if you have projects with C++ code or with plugins that the build does not include.

## Migration

1. In **Settings → General → Game engines**, read Epic's license on the Unreal Engine card and choose **Accept and install**, unless the card says that version 5.9.0 is installed.
2. In `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, which is `~/.wasdengine/profiles/desktop/cordis.patch.yml` for the Desktop app, remove `engineRoot` and `engineVersion` from the `unreal` entry. Remove the whole entry if only `dataRoot: !!js dshHomePath('unreal')` is left. Then restart WASD Engine.
3. Open projects with C++ code in Unreal Editor outside WASD Engine. To run such a project in WASD Engine again, rebuild its C++ logic with Blueprints in that editor. Then delete the project's `Source` folder, the plugins in its `Plugins` folder that have C++ code, and, in its `.uproject` file, the `Modules` list and the entries of those plugins in the `Plugins` list.
4. If the build lacks a plugin that a project turns on, remove the plugin's entry from that list. For a plugin that holds only content, copy its folder into the project's `Plugins` folder instead, or the project loses that content.

WASD Engine itself deletes the plugins that earlier versions compiled for the engine from Epic Games, in `plugin` and `payload` of `$DSH_HOME/unreal`, once they were unused for a day.

To confirm, check that the Unreal Engine card says that version 5.9.0 is installed as WASD Engine's own build.
