# Unreal Engine in WASD Engine

English | [中文](unreal-engine.zh.md)

**WASD Engine makes Unreal Engine games with its own build, a fork of Unreal Engine that WASD Engine maintains independently of Epic Games.** The build is optional, and the desktop installer contains no copy of it.

## Choose Unreal Engine

Select **Unreal Engine** during setup or in **Settings → General → Game engines**. You need an Apple silicon Mac running macOS 14 or later, or a Windows x64 PC.

To install WASD Engine's build, read [Epic's license](https://www.unrealengine.com/en-US/eula/unreal). If you agree, choose **Accept and install** on the Unreal Engine card, which says how large the download is. WASD Engine downloads Unreal Engine, MetaHuman Creator Core Data, and what builds games for other systems in the background. You need no Epic account, Epic Games Launcher, or compiler.

WASD Engine runs only its own build. An Unreal Engine that you installed from Epic stays as it is, and WASD Engine does not use it.

The build runs games made with Blueprints. It has no compilers, so WASD Engine runs no project with C++ code of your own. You can still open such a project in Unreal Editor outside WASD Engine.

## Use plugins

The build includes only some of Epic's plugins, and it cannot compile a plugin with C++ code. When your project turns on a plugin that WASD Engine cannot run, no game starts, and the message names the plugin. A plugin that is turned off does no harm.

- **If the plugin has C++ code**, turn it off, or open the project in Unreal Editor outside WASD Engine.
- **If the build does not include the plugin**, turn it off. If it holds only content, copy its folder into the `Plugins` folder of your project instead. Fab puts such plugins into `Engine/Plugins/Marketplace` of Epic's Unreal Engine. Turning a content plugin off takes its content out of your game.

Three plugins that Epic's Unreal Engine turns on in every project are missing from the build: Animator Kit, Control Rig Modules, and Datasmith Content. When one of your levels or assets uses something of a missing plugin, WASD Engine does not save it, because saving would remove that part for good. The agent then tells you which assets and plugins these are. You can:

- bring back a plugin that holds only content, such as Control Rig Modules, by copying its folder into the `Plugins` folder of your project;
- change the asset in Unreal Editor outside WASD Engine;
- let the agent save it without that part.

## Create people

Without an Epic account, WASD Engine can use a local MetaHuman preset that already has a facial rig and textures. If none is ready, it normally creates a character with MakeHuman. Core Data alone does not include all the sources needed to assemble stock MetaHumans.

For cloud rigging and texture sources up to 8K, choose **Enable with Epic** under **High-fidelity MetaHumans** in the game engine settings. This optional setting sends the stock character's face geometry to Epic for rigging.

## Share and export a game

Choose **Export / Share** above the conversation to release the game on WASD Engine, on Explore or with a private link, or to build it as files for Windows, macOS, and the Web. A release holds the builds that your computer can make, and its notes name the ones it left out.

- **macOS** games need a Mac to build. They run on Macs with an Apple M2 or later and macOS 15 or later.
- **Windows** games come from a Windows PC or a Mac. Those that a Mac builds need a graphics card with DirectX 12.
- **Web** games come from a Mac or a Windows PC, and players need a browser with WebGPU.

The first build of a game can take a long time while Unreal compiles its shaders. Phones and WASD Engine's multiplayer servers work with Godot games only.

Games you export with Unreal Engine contain Unreal Engine technology. [Epic's license](https://www.unrealengine.com/en-US/eula/unreal), including its royalty terms, applies to those exports. Review it before you share or sell a game. If your game has credits, the license asks for two notices in them, with your game's name and the current year:

> [Product name] uses Unreal® Engine. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere.
>
> Unreal® Engine, Copyright 1998 - xxxx, Epic Games, Inc. All rights reserved.

The game's page on WASD Engine shows both.
