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

1. In the profile's `cordis.patch.yml`, set `engineRoot` in the `unreal` row's `config` to the absolute folder containing `Engine`. Examples include `C:\Program Files\Epic Games\UE_5.9` on Windows and `/Users/Shared/Epic Games/UE_5.9` on Mac.
2. Restart WASD Engine with that profile. In **Settings → General → Game engines**, check that the Unreal card shows the installed version without the managed build label.
