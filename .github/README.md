<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="readme/wasd-engine-logo-for-dark-bg.svg">
    <img alt="WASD Engine" src="readme/wasd-engine-logo-for-light-bg.svg" width="440">
  </picture>
</p>

<h3 align="center">The Ultimate Open-Source Harness for AI Game Dev</h3>

<p align="center">
  WASD Engine lets any AI agent use
  <img src="../packages/gamedev/godot/icon.svg" width="16" height="16" alt=""> <b>Godot Engine</b>
  and <img src="../packages/gamedev/blender/icon.svg" width="16" height="16" alt=""> <b>Blender</b>
  to build complete games in a single open-source agent harness.
</p>

<p align="center">
  <a href="https://github.com/WASDEngine/WASD-Engine/releases/latest"><b>Download for macOS or Windows</b></a>
  &nbsp;·&nbsp;
  <a href="https://wasdengine.com">Website</a>
  &nbsp;·&nbsp;
  <a href="https://wasdengine.com/explore">Explore games</a>
  &nbsp;·&nbsp;
  <a href="#run-from-source">Run from source</a>
</p>

<p align="center">
  <b><a href="../docs/user/guide/unreal-engine.md">Unreal Engine</a> is optional.</b>
  Your agent can make games with it instead of Godot. Where offered, the separate download is a fork of Unreal Engine that WASD Engine maintains independently of Epic Games.
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=Ed9YfSJFuZc"><img src="readme/launch-film-poster.webp" alt="Play Horizons Yet to Be, the WASD Engine launch film, on YouTube"></a>
  <br>
  ▶&nbsp;<a href="https://www.youtube.com/watch?v=Ed9YfSJFuZc"><b>Watch <i>Horizons Yet to Be</i></b></a>, the WASD Engine launch film
</p>

## A harness built for game dev

Describe the game you want. Your agent plans it, writes the code, makes the models, textures, music, voices, and sound effects, plays the game to check its own work, and ships it to your players. Use WASD Engine's built-in game dev AI, or bring the agent you already pay for.

<table>
  <tr>
    <td width="72" align="center"><img src="../packages/gamedev/godot/icon.svg" width="40" height="40" alt="Godot logo"></td>
    <td><b>Godot 4</b><br>The game engine under the hood. Your agent runs, play-tests, and debugs your game, which speeds up every development loop.</td>
  </tr>
  <tr>
    <td align="center"><img src="../packages/gamedev/blender/icon.svg" width="40" height="40" alt="Blender logo"></td>
    <td><b>Blender</b><br>3D modeling, rigging, and animation. WASD Engine ships with a fully capable AI 3D artist.</td>
  </tr>
  <tr>
    <td align="center"><img src="readme/music.svg" width="40" height="40" alt="Music note"></td>
    <td><b>ACE Music</b><br>Music for your game, from quiet menu themes to boss fights. Your agent describes the track it needs, and <a href="https://acemusic.ai">ACE Music</a> composes it. Model: ACE Music v1 Flash, © 2026 TimeDomain, Inc.</td>
  </tr>
  <tr>
    <td align="center"><img src="../packages/gamedev/elevenlabs/icon.svg" width="40" height="40" alt="ElevenLabs logo"></td>
    <td><b>ElevenLabs</b><br>Character voices, sound effects, and music. Your agent casts a voice for every character, or clones your own. Sound effects may also be made with <a href="https://pika.art">Pika SFX</a> or Stable Audio 3 Medium, and music with Stable Audio 3 Medium (<a href="https://stability.ai">Powered by Stability AI</a>).</td>
  </tr>
  <tr>
    <td align="center"><img src="../packages/gamedev/image-generation/icon.svg" width="40" height="40" alt="Nano Banana logo"></td>
    <td><b>Nano Banana 3</b><br>Google's image model makes and edits game art, UI pieces, and textures from your references, with transparent backgrounds for sprites and icons.</td>
  </tr>
  <tr>
    <td align="center"><a href="https://polyhaven.com"><img src="../packages/gamedev/polyhaven/icon.svg" width="40" height="40" alt="Poly Haven logo"></a></td>
    <td><b>Poly Haven</b><br>Thousands of free CC0 HDRI skies, PBR textures, and 3D models. Powered by <a href="https://polyhaven.com">Poly Haven</a>, which does not endorse WASD Engine.</td>
  </tr>
  <tr>
    <td align="center"><img src="../packages/gamedev/ambientcg/icon.svg" width="40" height="40" alt="ambientCG logo"></td>
    <td><b>ambientCG</b><br>More than 2,000 free CC0 PBR materials, decals, and HDRI skies. Textures by <a href="https://ambientcg.com">ambientCG</a>, which does not endorse WASD Engine.</td>
  </tr>
  <tr>
    <td align="center"><img src="../packages/gamedev/game-addons/icon.svg" width="40" height="40" alt="Keycap with a plus sign"></td>
    <td><b>Godot &amp; Blender add-ons</b><br><a href="#better-at-every-part-of-your-game">56 proven add-ons</a>, from behavior trees and dialogue to MakeHuman characters. Your agent installs the ones your game needs and learns how to use them.</td>
  </tr>
</table>

The Desktop app downloads Blender, MakeHuman, the animation libraries, and the engine you pick, so there is nothing else to install. It runs on a Mac with Apple silicon (M1 or later) and macOS 13 or later, or on a 64-bit Windows PC with an Intel or AMD processor. Windows may warn that it doesn't know the installer yet: choose **More info**, then **Run anyway**.

### Godot, Unreal Engine, or both

You choose in the app's introduction, or later in **Settings → General → Game engines**. With either one, your agent builds the game, runs it, and plays it, and you play it in the **Game** tab.

| | Godot 4 | Unreal Engine 5.9 |
|---|---|---|
| **Needs** | Any computer that runs the Desktop app | A Mac with Apple silicon and macOS 14 or later, or a Windows x64 PC |
| **Setup** | Downloads by itself | Downloads once you accept [Epic's license](https://www.unrealengine.com/en-US/eula/unreal) |
| **Builds games for** | Windows, macOS, the web, Android, iPhone, and iPad | Windows, macOS, and the web |
| **WASD Engine multiplayer** | Player-hosted games and dedicated servers | Not available |

The [Unreal Engine guide](../docs/user/guide/unreal-engine.md) covers what each kind of build needs and Epic's terms for the games you export.

## AI games look better with WASD Engine

Fable 5.2 Max made each game in one shot from the same prompt, once without WASD Engine and once with it. WASD Engine add-ons make your agent produce better output for fewer tokens. [Play all six on the website](https://wasdengine.com/#side-by-side).

<table>
  <tr>
    <th width="50%">Without WASD Engine</th>
    <th width="50%">With WASD Engine</th>
  </tr>
  <tr>
    <td colspan="2" align="center"><b>Knight's Training Yard</b></td>
  </tr>
  <tr>
    <td><a href="https://wasdengine.com/#side-by-side"><img src="readme/one-shot-knights-training-yard-without.webp" alt="Knight's Training Yard, made without WASD Engine: a knight in blue faces his teacher on a dirt yard in front of a castle wall and cone-shaped trees, under thin health bars and a list of lessons."></a></td>
    <td><a href="https://wasdengine.com/#side-by-side"><img src="readme/one-shot-knights-training-yard-with.webp" alt="Knight's Training Yard, made with WASD Engine: a knight in a blue tabard with a golden lion squares up to his teacher in a sunlit castle yard hung with banners as the word Begin! appears, over gold-framed bars and skill icons."></a></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><b>The Drowned Pier</b></td>
  </tr>
  <tr>
    <td><a href="https://wasdengine.com/#side-by-side"><img src="readme/one-shot-drowned-pier-without.webp" alt="The Drowned Pier, made without WASD Engine: a flashlight beam on a wooden doorway in near darkness."></a></td>
    <td><a href="https://wasdengine.com/#side-by-side"><img src="readme/one-shot-drowned-pier-with.webp" alt="The Drowned Pier, made with WASD Engine: a broken plank pier with railings leads over dark water to huts in the fog."></a></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><b>Paper Plane</b></td>
  </tr>
  <tr>
    <td><a href="https://wasdengine.com/#side-by-side"><img src="readme/one-shot-paper-plane-without.webp" alt="Paper Plane, made without WASD Engine: a flag on a tower above a seaside town of plain blocks with red roofs."></a></td>
    <td><a href="https://wasdengine.com/#side-by-side"><img src="readme/one-shot-paper-plane-with.webp" alt="Paper Plane, made with WASD Engine: a view along the tiled roofs of a sunlit town by the sea, with orange, yellow, and white houses and a hill behind them."></a></td>
  </tr>
</table>

## Better at every part of your game

From the world and the people in it to the light, the fights, and the sound: WASD Engine gives your agent tools for each part of a game, and 56 proven add-ons that it installs and learns to use when your game needs them.

### Environments

Terrain, water, weather, sky, plants, light, and materials that fill a world.

<p align="center">
  <img src="readme/area-environments-without.webp" width="49%" alt="Environments, made without WASD Engine: a low-poly mountain lake with flat blue water, a log cabin on a small island, dark cone-shaped pines, snow-capped mountains, a white glare where the sun is, and cattails and grass on the near shore.">
  <img src="readme/area-environments-with.webp" width="49%" alt="Environments, made with WASD Engine: a mountain lake reflecting a cabin's glowing windows, with a rowing boat beside the jetty, evergreens below snow-capped peaks, and cattails on the near shore.">
</p>

<sub><b>Included add-ons:</b> [LiteTerrain](https://github.com/MrKrob00/LiteTerrain "An endless landscape from a seed, with biomes, haze, and level of detail.") · [WASD Water](../packages/bundle/web-app/wasdengine/addons/wasd-water/ "Seas, lakes, rivers, and lava with waves, foam, and things that float.") · [WASD Weather](../packages/bundle/web-app/wasdengine/addons/wasd-weather/ "Rain, storms, snow, and fog by name, with wind, wet ground, and puddles.") · [WASD Look](../packages/bundle/web-app/wasdengine/addons/wasd-look/ "A whole scene's lighting by name: sky, clouds, sun, fog, and a day that runs.") · [WASD Light](../packages/bundle/web-app/wasdengine/addons/wasd-light/ "Light you can see in the air: beams, glowing lamps, mist, drifting dust, and flickering flames.") · [WASD Materials](../packages/bundle/web-app/wasdengine/addons/wasd-materials/ "Bricks, wood, metal, rock, and more without textures or UV maps, plus toon, glass, and skin.") · [Sky3D](https://github.com/TokisanGames/Sky3D "A day and night cycle with sun, moon, stars, clouds, and fog.") · [SimpleGrassTextured](https://github.com/IcterusGames/SimpleGrassTextured "Fields of grass that sway in the wind and part underfoot.") · [ProtonScatter](https://github.com/HungryProton/scatter "Scatters rocks, grass, and props across 3D areas by rules.") · [Sapling Tree Gen](https://extensions.blender.org/add-ons/sapling-tree-gen/ "Trees and bushes from 29 species presets.") · [WASD Decals](../packages/bundle/web-app/wasdengine/addons/wasd-decals/ "Bullet holes, scorch marks, splats, footprints, and blob shadows that also draw in the browser.") · [Mirror3D](https://github.com/Joy-less/Mirror3D "Mirrors and polished floors that reflect the real scene.") · [WASD Bake for Blender](../packages/bundle/web-app/wasdengine/addons/wasd-bake-blender/ "Bakes materials, ambient occlusion, and high-poly detail into textures that games can load.") · [A.N.T. Landscape](https://extensions.blender.org/add-ons/antlandscape/ "Terrain meshes and heightmaps from 19 kinds of noise.") · [Road Generator](https://github.com/TheDuckCow/godot-road-generator "Roads with lanes, markings, and crossings, and traffic that follows them.") · [SimpleDungeons](https://github.com/majikayogames/SimpleDungeons "3D dungeons generated from rooms, with corridors, doorways, stairs, and floors.") · [Gaea](https://github.com/gaea-godot/gaea "Procedural generation graphs that build tile maps and grid maps from a seed.") · [Better Terrain](https://github.com/Portponky/better-terrain "Autotiling for 2D tile maps, in the editor and while the game runs.") · [SmartShape2D](https://github.com/SirRamEsq/SmartShape2D "Textured 2D terrain drawn from points, with its collision.") · [LDtk Importer](https://github.com/heygleeson/godot-ldtk-importer "Imports LDtk levels as scenes with tile layers and entities.") · [YATI (Tiled importer)](https://github.com/Kiamo2/YATI "Imports Tiled maps as scenes with tile layers and objects.")</sub>

### Characters & Animation

Rigged people with faces, 87 animation clips, and capes and fur that move.

<p align="center">
  <img src="readme/area-characters-without.webp" width="49%" alt="Characters &amp; Animation, made without WASD Engine: three figures built from boxes, cylinders and spheres on a dirt road between cone and ball trees: a blacksmith with a hammer, a hooded ranger with a quiver and a scholar in a blue coat.">
  <img src="readme/area-characters-with.webp" width="49%" alt="Characters &amp; Animation, made with WASD Engine: a blacksmith gripping a hammer, a ranger in a flowing green cape, and a bespectacled scholar cradling a blue book walk along a sunlit forest path.">
</p>

<sub><b>Included add-ons:</b> [MPFB (MakeHuman)](https://static.makehumancommunity.org/mpfb.html "Rigged human characters with body shapes, skins, hair, clothes, and faces that a game can move.") · [Rigify](https://docs.blender.org/manual/en/latest/addons/rigify/index.html "Auto-rigging for humans and animals.") · [Universal Animation Library](https://quaternius.com/packs/universalanimationlibrary.html "45 humanoid animations by Quaternius, retargeted to your characters.") · [Universal Animation Library 2](https://quaternius.com/packs/universalanimationlibrary2.html "42 more humanoid animations, from sword combos to climbing and farming.") · [WASD Character](../packages/bundle/web-app/wasdengine/addons/wasd-character/ "A third-person character that runs, jumps, and climbs stairs with its feet on the steps and the ground.") · [WASD Face](../packages/bundle/web-app/wasdengine/addons/wasd-face/ "Faces that blink, look at what the character looks at, and move their mouths with a recorded voice.") · [WASD Crowd](../packages/bundle/web-app/wasdengine/addons/wasd-crowd/ "Hundreds of animated characters in a single draw call, and flocks of birds, fish, and butterflies.") · [SO FLUFFY](https://github.com/maxvolumedev/sofluffy "Fur on any mesh that bounces as it moves: animals, mascots, moss, and rugs.") · [VRM Add-on for Blender](https://vrm-addon-for-blender.info "Imports and exports VRM avatars.") · [Importality](https://github.com/nklbdev/godot-4-importality "Imports Pixelorama and Piskel animations as sprites.")</sub>

### Physics

Walls that shatter, bodies that tumble, cloth that flaps, and cars with suspension.

<p align="center">
  <img src="readme/area-physics-without.webp" width="49%" alt="Physics, made without WASD Engine: a blocky pickup truck halfway through a brick wall, with a few bricks hanging in the air, stiff crash-test dummies and flat flags.">
  <img src="readme/area-physics-with.webp" width="49%" alt="Physics, made with WASD Engine: a blue pickup bursting through a brick wall in a test yard, with a crash-test dummy tumbling overhead, bricks flying past the windshield, and wooden crates toppling.">
</p>

<sub><b>Included add-ons:</b> [Easy Vehicle Physics](https://github.com/DAShoe1/Godot-Easy-Vehicle-Physics "Drivable cars with suspension, gears, grip, and drift, in four ready-made setups.") · [Active Ragdoll](https://github.com/DanilKhmyrov/godot-active-ragdoll "Characters that flinch, stagger, fall, and get up again with physics.") · [Drop-In Ragdoll](https://github.com/debugalot/drop-in-ragdoll "A ragdoll for any humanoid: go limp, take hits, and get back up.") · [VoronoiShatter](https://github.com/robertvaradan/voronoishatter "Breaks any mesh into chunks that fall apart.") · [WASD Cloth](../packages/bundle/web-app/wasdengine/addons/wasd-cloth/ "Capes, flags, skirts, ropes, cables, and wind for 3D games.") · [WASD Cloth for Blender](../packages/bundle/web-app/wasdengine/addons/wasd-cloth-blender/ "Cloth drapes, wind loops, and cape bone chains, baked for games.") · [Extra Import Hints](https://github.com/rllyy97/extra-import-hints "Import hints that turn 3D model meshes into physics colliders.")</sub>

### Gameplay & NPCs

Guards that patrol and chase, people who talk back, and an inventory to fill.

![Gameplay & NPCs, made with WASD Engine: a village market from above with sunlit cobblestones, timber stalls and dressed people, each tagged with what it is doing: a guard patrolling with a yellow view cone, a thief hiding behind crates, villagers chatting and queueing, and a player talking to a fish merchant, under a quest list, an inventory with 47 gold and a conversation box that offers three answers.](readme/area-gameplay.webp)

In this market, made with WASD Engine: quests that track themselves (Godot State Charts), people who act on their own (Beehave), items and gold that add up (GLoot), and conversations with choices (Dialogue Manager).

<sub><b>Included add-ons:</b> [Beehave](https://github.com/bitbrain/beehave "Behavior trees for NPC and enemy AI.") · [Godot State Charts](https://github.com/derkork/godot-statecharts "Hierarchical state machines built from nodes.") · [Dialogue Manager](https://github.com/nathanhoad/godot_dialogue_manager "Branching dialogue with choices, conditions, and a ready-made dialogue box.") · [GLoot](https://github.com/peter-kish/gloot "Inventories with grids, weight limits, stacks, and item slots.") · [Starter Kit 3D Platformer](https://github.com/KenneyNL/Starter-Kit-3D-Platformer "A working 3D platformer to build on: character, camera, coins, and platforms.") · [Starter Kit FPS](https://github.com/KenneyNL/Starter-Kit-FPS "A working first-person shooter to build on: player, weapons, enemies, and HUD.") · [Starter Kit Racing](https://github.com/KenneyNL/Starter-Kit-Racing "A working arcade racer to build on: drifting trucks and a track of pieces.") · [GUT](https://github.com/bitwes/Gut "Godot Unit Test: tests with asserts, doubles, and a command-line runner.") · [GdUnit4](https://github.com/godot-gdunit-labs/gdUnit4 "Unit tests with fluent asserts, mocks, and a scene runner.")</sub>

### UI & Game Feel

A themed HUD, hit effects, damage numbers, button prompts, cameras, and screen shake.

<p align="center">
  <img src="readme/area-interface-without.webp" width="49%" alt="UI &amp; Game Feel, made without WASD Engine: a knight of simple gray shapes thrusting a sword into a pale stone golem at night, under a flat HUD with the hero's bars, a boss bar, ability icons, damage numbers, a finisher prompt and a combo counter.">
  <img src="readme/area-interface-with.webp" width="49%" alt="UI &amp; Game Feel, made with WASD Engine: sparks flying as a knight's sword strikes a stone golem's glowing fist in a rain-soaked arena, with gold-framed health bars, ability icons, damage numbers, a finisher prompt, and a 12-hit combo counter.">
</p>

<sub><b>Included add-ons:</b> [WASD UI](../packages/bundle/web-app/wasdengine/addons/wasd-ui/ "Styled menus and HUD in six looks: health bars, damage numbers, toasts, key prompts, and a radar.") · [WASD FX](../packages/bundle/web-app/wasdengine/addons/wasd-fx/ "Explosions, fire, smoke, sparks, and magic by name, with hit flashes, outlines, and dissolves.") · [Phantom Camera](https://github.com/ramokz/phantom-camera "Virtual 2D and 3D cameras: follow, look at, shake, and smooth switches.") · [Shaker](https://github.com/Eneskp3441/Shaker "Camera and node shake effects for 2D and 3D.") · [TrailRenderer](https://github.com/Hyrdaboo/TrailRenderer "Ribbon trails for sword swings, tracers, and speed streaks.") · [WASD Post](../packages/bundle/web-app/wasdengine/addons/wasd-post/ "Screen looks for the finished picture: film, noir, comic, sketch, an old television, and more.") · [Controller Icons](https://github.com/rsubtil/controller_icons "Button prompts that follow the player's device: keyboard, Xbox, PlayStation, Switch, and Steam Deck.") · [Maaack's Menus Template](https://github.com/Maaack/Godot-Menus-Template "Main menu, options with key rebinding, pause menu, and credits.") · [WASD Loading](../packages/bundle/web-app/wasdengine/addons/wasd-loading/ "Loading screens whose bar moves in the browser, with shaders compiled before play.")</sub>

### Audio

Character voices, sound effects, and music, checked for loudness and clean loops. Play each sound of a tavern scene, made both ways:

<table>
  <tr>
    <th></th>
    <th>Without WASD Engine</th>
    <th>With WASD Engine</th>
  </tr>
  <tr>
    <td valign="top"><b>Voice:</b> the innkeeper greets the player</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-voice-without.mp3"><img src="readme/area-audio-voice-without-play.svg" width="200" height="40" alt="Play the voice made without WASD Engine"></a><br>A free text-to-speech voice (Kokoro)</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-voice-with.mp3"><img src="readme/area-audio-voice-with-play.svg" width="200" height="40" alt="Play the voice made with WASD Engine"></a><br>An ElevenLabs voice</td>
  </tr>
  <tr>
    <td valign="top"><b>Sound effects:</b> a crackling fire, a heavy door, a mug on a table</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-effects-without.mp3"><img src="readme/area-audio-effects-without-play.svg" width="200" height="40" alt="Play the sound effects made without WASD Engine"></a><br>Noise and clicks shaped in GDScript</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-effects-with.mp3"><img src="readme/area-audio-effects-with-play.svg" width="200" height="40" alt="Play the sound effects made with WASD Engine"></a><br>ElevenLabs sound effects</td>
  </tr>
  <tr>
    <td valign="top"><b>Music:</b> a gentle lute tune</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-music-without.mp3"><img src="readme/area-audio-music-without-play.svg" width="200" height="40" alt="Play the music made without WASD Engine"></a><br>Plucked strings simulated in GDScript</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-music-with.mp3"><img src="readme/area-audio-music-with-play.svg" width="200" height="40" alt="Play the music made with WASD Engine"></a><br>ElevenLabs music</td>
  </tr>
  <tr>
    <td valign="top"><b>Whole scene:</b> all three together</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-scene-without.mp3"><img src="readme/area-audio-scene-without-play.svg" width="200" height="40" alt="Play the whole scene made without WASD Engine"></a><br>The free voice over effects and music made in GDScript</td>
    <td valign="top"><a href="https://raw.githubusercontent.com/WASDEngine/WASD-Engine/main/.github/readme/area-audio-scene-with.mp3"><img src="readme/area-audio-scene-with-play.svg" width="200" height="40" alt="Play the whole scene made with WASD Engine"></a><br>Made with ElevenLabs and checked with <code>audio_review</code></td>
  </tr>
</table>

<sub><b>Included tools:</b> [ElevenLabs](https://elevenlabs.io "Character voices, sound effects and music, or a clone of your own voice.") · [ACE Music](https://acemusic.ai "Music for your game, from quiet menu themes to boss fights.") · [Stable Audio 3 Medium](https://stability.ai "Sound effects, from footsteps to looping ambience, and instrumental music. Powered by Stability AI.")</sub>

## A devlog that writes itself

Your agent keeps a devlog of every game: a dated entry for each change that works, with a short clip of anything you can see on screen. **Create devlog** turns the entries you pick into a video, scripted, narrated, scored, and cut in Blender, ready to post.

## Every version of your game, kept

WASD Engine saves a version of your game when an agent turn starts and ends, and every 5 minutes between turns while its files change. The **History** tab brings back a whole version or a single file, or undoes one turn.

While you are signed in, your games also back up to your account. On another computer, choose **Continue a game** in the **Create a game project** dialog to download one and carry on. Conversations stay on the computer they started on, and files that usually hold secrets, such as `.env`, stay out of versions and backups. So do the worktrees that coding agents make for a single task: their changes are saved once they are merged into the game's own folder.

## Build true multiplayer games

Your players share one world in real time, whether one of them hosts it or WASD Engine runs its server.

<p align="center">
  <img src="readme/multiplayer-maya.webp" width="98.5%" alt="Maya's view down a tree-lined street at sunrise, with Leo and Sam standing ahead under their name tags">
  <img src="readme/multiplayer-leo.webp" width="49%" alt="Leo's view of Sam and Maya in the street in front of a white farmhouse">
  <img src="readme/multiplayer-sam.webp" width="49%" alt="Sam's view of Maya and Leo in the street beside a park">
</p>

Ask your agent to "make this game multiplayer for up to 8 friends." It adds online play to your game, and WASD Engine runs the rest: player sign-in, lobbies, the connections between players, and the game servers. Switch modes later without rewriting your multiplayer code.

| **Player-hosted** · Free | **Dedicated servers** · one included with every paid plan, more from $5/month |
|---|---|
| One player hosts a lobby and friends join with a 6-letter code. WASD Engine connects everyone and relays the connection when a network blocks it. Best for 2 to 8 players. | WASD Engine runs your game's server, so players join any time, from about 10 to 100 at once by size. It saves the world, sleeps when nobody plays, wakes in seconds, and keeps hourly backups. |

The [multiplayer guide](../docs/user/guide/multiplayer.md) compares the two in detail.

### Voice chat included

Ask your agent to "add proximity voice chat." Players hear the players near them, quieter with distance and from the side each voice comes from, and teammates can hear each other at full volume wherever they are on the map. Or pick lobby chat, where everyone hears everyone, or party chat, for teammates only. Players hold a key to talk or keep an open mic, in web and desktop builds.

![A street at night seen from above, where Leo talks: Maya, nearby, hears Leo by proximity chat, and Sam, across the map, by team chat](readme/voice-chat-map.webp)

## One game. Every screen.

![Little Shrine, a game made with WASD Engine, on a Windows PC, a Mac, a web browser, an iPhone, and an Android phone](readme/every-screen.webp)

When your game first plays, and again after every change, your agent offers to share it, by private link or with everyone on Explore. **Export / Share** builds Windows and Mac apps, full screen when your game scales to the window, and a web version on every release, unless you leave the web version out.

- **Its own page.** Players download your game from its page at wasdengine.com, install it in one click with WASD Engine, or play it in their browser. List it on [Explore](https://wasdengine.com/explore), where you can play what other people are building, or keep the link private.
- **Steam and phones.** Upload the Windows and Mac builds to Steam through your Steamworks account, or export an Android APK, an Xcode project for iPhone and iPad, or a web build for itch.io.
- **Over-the-air updates.** Installed games offer each new version, the web page plays it at once, and online games update with their servers.

## Works with any agent

<p align="center">
  <img src="readme/agents.svg" alt="The logos of ChatGPT, Claude, Gemini, Grok, MiniMax, Kimi, and GLM">
</p>

Connect your existing subscription to WASD Engine for free using MCP. Claude Code, Codex, or any other agent gets the same game tools, whether it runs on ChatGPT, Claude, Gemini, Grok, MiniMax, Kimi, or GLM, and its games play in the WASD Engine window.

In the Desktop app's introduction, choose **With another agent**, paste the prompt it gives you into your agent, and sign in. Later, switch between **Built-in agent** and **Your agent** at the top right, or connect more agents in **Settings → Other agents**. **Your games** then shows each project's next step, from **Start developing** to **Playtest**, **Export / Share**, and **Create devlog**.

Your agent can also hand a task to WASD Engine's built-in agent when you ask for it, or when it can't do the work itself. Tell it, for example, "I'm hitting frame drops, have WASD Engine look into it." **Your games** shows the task and what comes of it, and your agent passes on the report. The task uses your WASD Engine AI usage.

## Plans

| Free · $0/month | Pro · $10/month | Max · $40/month | Ultra · $75/month |
|---|---|---|---|
| Open source | Built-in game dev AI | 4x Pro AI usage | 7.5x Pro AI usage |
| Free AI credits for experimentation, once per computer | Generous monthly usage limits | Higher monthly usage limits | Highest monthly usage limits |
| 2D & 3D assets, music, SFX, and more | AI music, art, and voice generation included | Medium game server included | Large game server included |
| Bring your own AI | Small game server included | For ambitious creators | For the most ambitious creators |
| | Bring your own AI | Bring your own AI | Bring your own AI |

[Create a free account](https://wasdengine.com/signup) on the website, or sign in from the app.

### Game servers

A dedicated server keeps your game's world online, so players can join at any time. Every paid plan includes one, and you can add more to any plan. Player-hosted games are free.

| | Small | Medium | Large | XL |
|---|:---:|:---:|:---:|:---:|
| | <img src="readme/server-small.svg" width="200" alt="A small game world on a server one unit tall"> | <img src="readme/server-medium.svg" width="200" alt="The same world on a server two units tall"> | <img src="readme/server-large.svg" width="200" alt="The same world on a server four units tall"> | <img src="readme/server-xl.svg" width="200" alt="A world twice as wide, with a river through it, on two servers five units tall"> |
| **Price** | $5/month | $10/month | $20/month | $50/month |
| **Players at once** | About 10 | About 25 | About 50 | About 100 |
| **Bandwidth** | 150 GB/month | 300 GB/month | 600 GB/month | 1.5 TB/month |
| **Storage** | 5 GB | 10 GB | 20 GB | 50 GB |
| **Included with** | Pro | Max | Ultra | None |

## Under the hood

- **A real game engine in the loop.** A patched LibGodot runtime runs each Godot game in its own process, and Unreal Engine runs without a window. The agent reads the game's screenshots, logs, and errors and sends it input, and you play it in the Game tab.
- **Creative tools without the windows.** Blender runs headless behind an MCP server, and the agent checks its models in renders, its art in graphics reviews, and its sounds in measurements and waveforms.
- **Game know-how built in.** Bundled skills cover Godot 4, design docs, the look of 3D games, menus and HUDs, web builds, multiplayer, and devlog videos, and a project skill of the same name replaces the bundled one.
- **Git in every project.** Each game is a Git repository under `Documents/WASD Engine`, and the Desktop app brings its own Git. Turn on **Keep parallel sessions apart with Git worktrees** when you create a game, and parallel Sessions each work on their own branch.
- **Every piece is a plugin.** Switch off, swap, or write any tool, panel, or provider, or ask WASD Engine to write one for you.
- **Where your data goes.** Conversations are stored on your computer, in `~/.wasdengine`. What you send the built-in AI goes through WASD Engine's servers to its model provider. While you are signed in, your games back up to your account, and the app reports which game tools agents use, why calls fail, and your computer's processor, graphics card, memory, and storage; **Send tool usage reports** in **Settings → General** turns those reports off. The [Privacy Policy](https://wasdengine.com/privacy) covers what the service keeps.
- **Desktop, browser, or terminal.** Use the Desktop app, the Web UI (`dsh web`), or the `dsh` command line, with `dsh acp` for editors and `dsh sdk` for SDK clients.

## Run from source

Install Node.js 24 (24.22.3 or later) or Node.js 26.13.1 or later, and pnpm 11.28.5 with `npm install -g pnpm@11.28.5`. Then run:

```sh
git clone https://github.com/WASDEngine/WASD-Engine.git
cd WASD-Engine
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm dsh web` serves the Web UI at `http://127.0.0.1:3080` and opens your browser (`--no-open` skips it). `pnpm run dev:desktop` starts the Desktop app, and `pnpm run package:desktop:mac:arm64:unsigned` builds an unsigned app and disk image for Apple silicon (`--dir` stops at the app). From source, Blender and the other tools set themselves up the first time the agent uses them. Data lives in `~/.wasdengine` unless `DSH_HOME` names another directory.

<details>
<summary>Moving over from an install in <code>~/.dsh</code></summary>

Copy its `sessions` and `attachments` directories into `~/.wasdengine`, and `storages` too for its workspace list and scheduled tasks. Leave out `profiles`, `cordis.patch.yml`, `settings.yaml`, and `.credentials.yaml`, and do not set `DSH_HOME` to `~/.dsh`: those files would replace the WASD Engine service settings and sign-in with the other install's, and in a shared home each product deletes the other's sign-in at startup.

</details>

## Connect to the WASD Engine service

The Desktop app and the Web UI sign in with a WASD Engine account, by email or with Google, and need no other key: **Sign in** opens the sign-in page in your browser and stores the resulting token locally.

<details>
<summary>The command line and other deployments</summary>

WASD Engine's AI answers only that sign-in and takes no API key. `dsh acp` and `dsh sdk` use the sign-in that the Desktop app or the Web UI stored on your computer: `dsh acp` starts with your account's model, and an SDK client picks provider `deepseek-account` in its `initialize` request. `dsh --profile headless` and `dsh --profile sdk-minimal` read no stored sign-in, so they need a model provider that you configure.

The harness signs in at `https://app.wasdengine.com` and sends model, web search, and file requests to `https://api.wasdengine.com`. `WASDENGINE_ORIGIN` replaces both, for example with a WASD Engine service running on your machine:

```sh
WASDENGINE_ORIGIN=http://127.0.0.1:8000 pnpm dsh web
```

The Desktop app reads `WASDENGINE_ORIGIN` from its launch environment first, which on macOS includes your login shell's exports and on Windows your user and system variables, and then from the `.env` file of the harness home (`~/.wasdengine/.env` unless `DSH_HOME` points elsewhere). A `.env` file in a project cannot set it, so a cloned repository cannot redirect your WASD Engine credentials. Origins other than `localhost`, `127.0.0.1`, and `[::1]` must use HTTPS.

</details>

## Built on an open-source harness

WASD Engine is a fork of an open-source agent harness released under the MIT License. It is an independent project, not affiliated with, endorsed by, or sponsored by that project or its developer, whose name still shows in some interface text inherited from the harness, as listed below. Other product names on this page are trademarks of their owners, and WASD Engine is not affiliated with them.

<details>
<summary>What the fork changes, and where the upstream name still shows</summary>

- **The WASD Engine service by default.** Every `dsh` profile signs in, and sends model and web search requests, to the WASD Engine service instead of the upstream services.
- **Game development by default.** New Sessions in the Web UI and the Desktop app use the Game developer preset and the game tools. The other preset, Customize mode, adds capabilities to WASD Engine itself. `dsh acp`, `dsh sdk`, `dsh --profile headless`, and `dsh --profile sdk-minimal` keep upstream's agent.
- **Game projects instead of Workspaces.** Each is a folder with its own Git repository, which the **Create a game project** dialog creates, opens, or downloads from your account.
- **No upstream CI.** The fork deletes upstream's GitHub Actions workflows, Dependabot configuration, and the specs that read them ([wasdengine/upstream-prune.txt](../wasdengine/upstream-prune.txt)).
- **No transcript uploads.** Model requests carry no copy of the Session log unless a user turns it on, and upstream's Session OpenTelemetry export and Desktop product analytics are off. WASD Engine's own tool usage reports are listed [above](#under-the-hood).
- **Its own identity and data.** The WASD keycap mark replaces the upstream whale, and the Desktop app has its own icon, bundle identifier (`com.wasdengine.desktop`), and deep link (`wasdengine://open`). Data lives in `~/.wasdengine`, so WASD Engine installs next to the upstream harness (`~/.dsh`) without either reading the other's data; only the optional LiveShare plugin keeps its files in `~/.dsh/liveshare/` (see the [known limitations](../wasdengine/FORK.md#known-limitations)). WASD Engine builds never update themselves from the upstream download server.
- **Where the upstream name still shows.** The model menu's names for the provider and for the account sign-in route, the names of the web search and fetch providers, and the description of the Session log option still name the upstream developer, and the optional LiveShare viewer page shows the upstream whale as its sidebar mark.

The game tools are fork-owned packages in [`packages/gamedev/`](../packages/gamedev/README.md), and [wasdengine/FORK.md](../wasdengine/FORK.md) lists every file the fork adds or modifies and how upstream releases are merged.

</details>

## License

WASD Engine is distributed under the GNU General Public License, version 3 only (`GPL-3.0-only`), in [LICENSE](../LICENSE). It keeps the [license and copyright notice](../wasdengine/deepseek-harness-MIT.txt) of the MIT-licensed project it forks, and [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) lists third-party dependencies and their licenses.

The tool logos are not covered by this repository's license. The Godot logo is by Andrea Calabró, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and the Nano Banana icon is the banana emoji as Google draws it in Noto Emoji, © 2013 Google, under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Blender and the Blender logo are trademarks of the Blender Foundation, ElevenLabs and the ElevenLabs logo are trademarks of ElevenLabs, and Nano Banana is a trademark of Google. The Unreal Engine icon on the introduction's Unreal Engine card is Epic Games' file from its [Brand Hub](https://brand.epicgames.com), used under Epic's brand guidelines: Unreal®, Unreal Engine®, and the Unreal Engine® logo are trademarks or registered trademarks of Epic Games, Inc. in the United States of America and elsewhere. Each logo's `icon.svg` under [`packages/gamedev/`](../packages/gamedev/README.md) carries its full credit and terms. The logos of ChatGPT, Claude, Gemini, Grok, MiniMax, Kimi, and GLM, on the launch film's poster and under [Works with any agent](#works-with-any-agent), are trademarks of OpenAI, Anthropic, Google, xAI, MiniMax, Moonshot AI, and Zhipu AI; they name the models WASD Engine works with and imply no endorsement.
