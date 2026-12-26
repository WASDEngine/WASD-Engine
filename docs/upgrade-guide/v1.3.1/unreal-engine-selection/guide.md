---
kind: upgrade-guide
description: "WASD Engine offers its own build of Unreal Engine beside the one from Epic Games, and once a user installs it, C++ projects of a profile without engineRoot no longer open."
---

# Keeping Epic's Unreal Engine for C++ projects

English | [中文](guide.zh.md)

## Change

In 1.3.1, an empty `engineRoot` used Unreal Engine 5.9 from Epic Games, with Xcode on a Mac or Visual Studio on Windows, and WASD Engine offered no build of its own. On Apple silicon Macs and Windows x64, the Unreal Engine card of the introduction and **Settings → General → Game engines** now also offer WASD Engine's own build, which includes MetaHuman Creator and needs no compiler.

- Until you choose **Accept and install**, nothing changes. Epic's engine also runs your projects while the build downloads, and after a download that failed.
- Once the build is installed, it runs every Unreal project of a profile whose `engineRoot` is empty. It refuses projects that have C++ code or turn on a plugin that it does not include, and Epic's engine no longer runs by itself.
- A set `engineRoot` still selects that engine alone, and WASD Engine offers no other.

This affects you if you install WASD Engine's build and have such projects.

## Migration

Blueprint projects with the included plugins need no change. To keep Epic's engine for a profile, before or after you install WASD Engine's build, follow these steps.

1. In `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, which is `~/.wasdengine/profiles/desktop/cordis.patch.yml` for the Desktop app, add this entry with `engineRoot` set to the absolute folder containing `Engine`. The patch replaces the row's whole `config`, so keep `dataRoot` as it is here. Without it the plugin does not load, and the Unreal tools are gone.

   ```yaml
   - id: unreal
     config:
       dataRoot: !!js dshHomePath('unreal')
       engineRoot: '/Users/Shared/Epic Games/UE_5.9'
   ```

   Write a Windows path in single quotes too, such as `'C:\Program Files\Epic Games\UE_5.9'`. In double quotes, YAML takes its backslashes for escapes. If the file already has an `unreal` entry, add `engineRoot` to its `config` instead.
2. Restart WASD Engine with that profile. In **Settings → General → Game engines**, check that Unreal Engine shows the version of your engine and that WASD Engine's own build is no longer mentioned.

To go back to WASD Engine's build, remove `engineRoot` and restart WASD Engine.
