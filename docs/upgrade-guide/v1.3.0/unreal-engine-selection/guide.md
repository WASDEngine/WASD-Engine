---
kind: upgrade-guide
description: "On Apple silicon Macs with a managed Unreal build available, profiles with an empty engineRoot now select that build even when Epic's installation and Xcode are present."
---

# Selecting Unreal Engine for C++ projects on Mac

English | [中文](guide.zh.md)

## Change

Previously, an empty `engineRoot` gave priority to Epic's Unreal Engine with Xcode. If WASD Engine has a managed build installed or available for download, it now selects that build first. The managed build includes MetaHuman Creator and Core Data and supports Blueprint games. Projects with C++ code or plugins outside the managed build need an external engine.

## Migration

Blueprint projects using the included plugins can keep the default. To keep using an external engine for a profile, follow these steps.

1. In the profile's `cordis.patch.yml`, set `engineRoot` in the `unreal` row's `config` to the absolute folder containing `Engine`, such as `/Users/Shared/Epic Games/UE_5.9`.
2. Restart WASD Engine with that profile. In **Settings → General → Game engines**, check that the Unreal card shows the installed version without the managed build label.
