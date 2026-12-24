---
kind: upgrade-guide
description: "An empty engineRoot now selects the managed Unreal build when available on Apple silicon Macs and Windows x64, including computers with Epic's engine installed."
---

# Selecting Unreal Engine for C++ projects on Mac and Windows

English | [中文](guide.zh.md)

## Change

Previously, an empty `engineRoot` gave priority to Epic's Unreal Engine with Xcode on Mac or Visual Studio on Windows. On Apple silicon Macs and Windows x64, WASD Engine now selects its own build first when installed or available to download. That build includes MetaHuman Creator and Core Data and supports Blueprint games. Projects with C++ code or plugins outside the managed build need an external engine.

## Migration

Blueprint projects using the included plugins can keep the default. To keep using an external engine for a profile, follow these steps.

1. In `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, which is `~/.wasdengine/profiles/desktop/cordis.patch.yml` for the Desktop app, add this entry with `engineRoot` set to the absolute folder containing `Engine`. The patch replaces the row's whole `config`, so keep `dataRoot` as it is here. Without it the plugin does not load, and the Unreal tools are gone.

   ```yaml
   - id: unreal
     config:
       dataRoot: !!js dshHomePath('unreal')
       engineRoot: '/Users/Shared/Epic Games/UE_5.9'
   ```

   Write a Windows path in single quotes too, such as `'C:\Program Files\Epic Games\UE_5.9'`. In double quotes, YAML takes its backslashes for escapes. If the file already has an `unreal` entry, add `engineRoot` to its `config` instead.
2. Restart WASD Engine with that profile. In **Settings → General → Game engines**, check that the Unreal card shows the installed version without the managed build label.
