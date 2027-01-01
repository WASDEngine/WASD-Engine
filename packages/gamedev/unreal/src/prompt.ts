/**
 * How agents make Unreal games with WASD Engine: the guide that the Session's own agent and connected agents share.
 * @module @deepseek-ai/dsh-unreal/src/prompt
 */

/** What WASD Engine does for Godot games alone. */
export const GODOT_ONLY = 'Unreal games cannot use WASD Engine\'s Godot add-ons or multiplayer servers, or be exported for phones.'

/** How to use the tools, in the order of the work. */
const GUIDE = `1. Start a new game with unreal_project: pick the template closest to it. Its level, character, camera, and input work at once, so change them instead of making your own.
2. Change levels, actors, Blueprints, materials, and UI with the editor: unreal_edit runs its own tools, which unreal_tools finds, and unreal_python runs Python with the unreal module, for loops and for what the tools lack. Both save what they changed. They change a project of an older Unreal Engine only with convert true, once the user agreed to convert it. Never write .uasset or .umap files yourself: they are binary. Edit Config/*.ini files as text; the editor starts again with them by itself.
3. Make people with game_create_human, when you have it: it builds, rigs, and imports one in a call. Use the MetaHuman Blueprint or MakeHuman mesh that it returns, and animate the facial morphs of a MakeHuman mesh, such as jawOpen, eyeBlinkLeft, and mouthSmileRight. Make other characters that stand upright, such as monsters and robots, with game_create_character, when you have it. Bring in other models, textures, and sounds you made or downloaded as .glb, .png, and .wav files, with unreal_python, whose code parameter shows how.
4. Write the game's logic in Blueprints through unreal_edit, never in C++: the tools run WASD Engine's own build of Unreal Engine, which has no compilers and opens no project with C++ code. Run or install no other Unreal Engine.
5. Test with unreal_play: it restarts the game when files changed, then plays your steps with keys, mouse, and code, and shows the shots. Test a whole feature per call and fix every error it reports. unreal_run only starts the game.
Unreal measures in centimeters, with Z up and X forward; rotations are roll, pitch, yaw in degrees. The first start of a project takes minutes while shaders compile; later ones take seconds.
To share the game, use wasd_release_game, which gives it a link, or wasd_export_desktop and wasd_export_web, which make the files that players get, when you have them. unreal_package builds the game for this computer's own system alone, for example to try it with the console and the log. When the game has credits, Epic's license wants both of these in them, with the game's name and the current year: "<name> uses Unreal® Engine. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere." and "Unreal® Engine, Copyright 1998 - <year>, Epic Games, Inc. All rights reserved." ${GODOT_ONLY}`

/**
 * The guide of the Session's own agent, for its system prompt.
 * @param version - the Unreal Engine release, `major.minor`.
 * @returns the section.
 */
export function unrealPrompt(version: string): string {
  return `# Unreal Engine
The unreal_* tools make, edit, run, and test Unreal Engine ${version} games: a folder with a .uproject file. Everything runs on the user's computer without a window, and the game plays in the Game tab, where the user watches and plays it.
${GUIDE}`
}

/**
 * The guide of connected agents, which name a project by its absolute path.
 * @param version - the Unreal Engine release, `major.minor`.
 * @returns the instructions.
 */
export function unrealInstructions(version: string): string {
  return `Make, edit, run, and test Unreal Engine ${version} games with the unreal_* tools. Everything runs on the user's computer without a window, and the game plays in the WASD Engine window, where the user watches and plays it. Pass project, the absolute path of the folder that holds the .uproject file, to your first call; later calls default to it. For a new game, get an empty folder from create_game_project, and write no project.godot into it.
${GUIDE}
A game's first build for a platform can take an hour on a slow computer. If the application you run in stops a build, or the first start of a project, at its time limit, call again: Unreal Engine keeps the shaders it compiled, so the work goes on from there. If it keeps stopping the call, ask the user to raise that limit.
Agents that work at the same time through one connection share a game unless each passes its own session name; they always share the project's editor, whose calls wait for each other.`
}
