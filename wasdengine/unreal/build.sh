#!/usr/bin/env bash
# Build WASD Engine's own build of Unreal Engine for Macs with Apple silicon: compile the game program (game/) and
# WASD Engine's plugin with an Unreal Engine that Epic's launcher installed and Xcode, copy the files that runtime.py
# and selection.py choose out of that engine, and pack them into <out>/release/, which manifest-<source>.json lists.
# The installed engine stays as it was: the compilers work in an APFS clone of it under <out>. --install also unpacks
# the archives into <root>/darwin-arm64/, where a source checkout's Unreal plugin looks for the build before it
# downloads one. --windows-addon makes what the Mac build needs besides to package games for Windows, --mac-addon what the
# Windows build needs to package games for Macs, and --web-addon what both need to package games for browsers. BUILD.md
# describes the build, its add-ons and manifests, and what Epic's license asks before a release.
#
# Usage: wasdengine/unreal/build.sh --out <dir> [options]
#
#   --out <dir>                 output directory (required); the clone, the compiled programs, the stage, and the
#                               archives go under it
#   --engine <dir>              Unreal Engine 5.9 from Epic's launcher (default /Users/Shared/Epic Games/UE_5.9)
#   --version <version>         the build's version (default 5.9.0-wasd.2)
#   --repository <owner/name>   GitHub repository whose release unreal-<version> hosts the archives
#                               (default WASDEngine/WASD-Engine)
#   --release <tag>             the release that gets the archives packed now instead, for a new plugin or add-on of a
#                               build that is published already, since GitHub adds no files to a published release
#   --parts-from <manifest>     list the build's archives of an earlier manifest in <out>/release instead of packing
#                               the build again, for a new version of the plugin alone
#   --install <root>            install into <root>/darwin-arm64/, such as packages/gamedev/unreal/runtime
#   --plugin-only               only compile the plugin and put it into the build that --install names
#   --windows-addon <manifest>  only make the add-on for packaging games for Windows, from the archives of both systems
#                               beside this manifest, and pack it beside them with a new manifest; --install then
#                               installs the Mac build with it
#   --mac-addon <manifest>      the same for packaging games for Macs on Windows; --install then installs the Windows
#                               build with it, which this Mac cannot run
#   --web-addon <manifest>      the same for packaging games for browsers, for each system that the manifest lists, from
#                               its archives and an engine to which the Epic Games Launcher added platform_Wasm
#   --emsdk <dir>               the SDK of Emscripten for --web-addon, in the version that Epic's component names, and for
#                               --mac-addon, which takes its linker in any version (default $WASM_EMSDK_ROOT)
#   -h, --help                  print this help
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=../lib.sh
source "$script_dir/../lib.sh"

out_dir=
engine=/Users/Shared/Epic\ Games/UE_5.9
version=5.9.0-wasd.2
repository=WASDEngine/WASD-Engine
release=
parts_from=
install_root=
plugin_only=false
windows_addon=
mac_addon=
web_addon=
emsdk=${WASM_EMSDK_ROOT:-}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --out) out_dir=$(option_value "$@") ;;
    --engine) engine=$(option_value "$@") ;;
    --version) version=$(option_value "$@") ;;
    --repository) repository=$(option_value "$@") ;;
    --release) release=$(option_value "$@") ;;
    --parts-from) parts_from=$(option_value "$@") ;;
    --install) install_root=$(option_value "$@") ;;
    --windows-addon) windows_addon=$(option_value "$@") ;;
    --mac-addon) mac_addon=$(option_value "$@") ;;
    --web-addon) web_addon=$(option_value "$@") ;;
    --emsdk) emsdk=$(option_value "$@") ;;
    --plugin-only)
      plugin_only=true
      shift
      continue
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) die "unknown argument '$1'; run with --help for usage" ;;
  esac
  shift 2
done

[ -n "$out_dir" ] || die "--out <dir> is required; run with --help for usage"
[ "$(uname -s)-$(uname -m)" = Darwin-arm64 ] || die "the build is made on a Mac with Apple silicon"
[ -f "$engine/Engine/Build/InstalledBuild.txt" ] || die "$engine is not an Unreal Engine that Epic's launcher installed"
developer=$(xcode-select --print-path)
[[ $developer == *.app/* ]] || die "Xcode is needed to compile the game program and the plugin; xcode-select names $developer"
if $plugin_only && [ -z "$install_root" ]; then
  die "--plugin-only puts the plugin into an installed build: pass --install <root>"
fi
alone=0
if $plugin_only; then alone=$((alone + 1)); fi
if [ -n "$windows_addon" ]; then alone=$((alone + 1)); fi
if [ -n "$mac_addon" ]; then alone=$((alone + 1)); fi
if [ -n "$web_addon" ]; then alone=$((alone + 1)); fi
[ "$alone" -le 1 ] || die "--plugin-only, --windows-addon, --mac-addon, and --web-addon each make one thing alone; pass one of them"
browsers=Engine/Platforms/Wasm/Build/EmscriptenVersion.txt
if [ -n "$web_addon" ]; then
  [ -f "$engine/$browsers" ] || die "$engine lacks Epic's component for browsers; add platform_Wasm in the Epic Games Launcher"
  [ -n "$emsdk" ] || die "--web-addon needs the SDK of Emscripten $(cat "$engine/$browsers"): pass --emsdk <dir>"
  emsdk=$(cd "$emsdk" && pwd -P)
fi
if [ -n "$mac_addon" ]; then
  lld=$emsdk/upstream/bin/lld
  [ -n "$emsdk" ] && [ -x "$lld" ] || die "--mac-addon needs the linker of Emscripten's SDK: pass --emsdk <dir>"
fi

python=(python3 -I -B "$script_dir/runtime.py")
if [ "$alone" -eq 0 ]; then
  "${python[@]}" check-creator --engine "$engine"
fi
out=$(absolute_dir "$out_dir")

# Installs the build for $2 with the add-ons that manifest $1 lists, if asked.
install_addons() {
  if [ -n "$install_root" ]; then
    "${python[@]}" install --manifest "$1" --target "$2" --root "$(absolute_dir "$install_root")"
  fi
  log "made $1"
}

if [ -n "$mac_addon" ]; then
  rm -rf "$out/metal" "$out/mac-addon" "$out/builds"
  log "compiling what stands in for Apple's Metal Developer Tools on Windows"
  mkdir "$out/metal"
  # Without a C library: its start, its memory functions, and its probe of the stack are missing.
  clang --target=x86_64-pc-windows-msvc -Os -Wall -Werror -ffreestanding -fno-builtin -nostdlib -mno-stack-arg-probe \
    -c "$script_dir/metal-stand-in/metal.c" -o "$out/metal/metal.obj"
  for library in kernel32 bcrypt; do
    "$lld" -flavor link /lib /nologo /machine:x64 "/def:$script_dir/metal-stand-in/$library.def" "/out:$out/metal/$library.lib"
  done
  # Unreal starts it once for each shader. As a program for Windows' desktop it gets no console, for which Windows would
  # start another program each time. /Brepro leaves the time out of the program, so that the same source makes the same
  # add-on.
  "$lld" -flavor link /nologo /machine:x64 /subsystem:windows /entry:start /nodefaultlib /Brepro \
    "$out/metal/metal.obj" "$out/metal/kernel32.lib" "$out/metal/bcrypt.lib" "/out:$out/metal/metal.exe"
  for target in darwin-arm64 win32-x64; do
    log "unpacking the build for $target"
    "${python[@]}" install --manifest "$mac_addon" --target "$target" --root "$out/builds" >/dev/null
  done
  "${python[@]}" stage-mac-addon --engine "$engine" --windows "$out/builds/win32-x64" --mac "$out/builds/darwin-arm64" \
    --source "$script_dir/targets/macos" --metal "$out/metal/metal.exe" --stage "$out/mac-addon"
  manifest=$("${python[@]}" package-addon --stage "$out/mac-addon" --manifest "$mac_addon" --target win32-x64 ${release:+--release "$release"})
  install_addons "$manifest" win32-x64
  exit 0
fi

clone=$out/engine
version_file=Engine/Build/Build.version
if [ -d "$clone" ] && ! cmp -s "$engine/$version_file" "$clone/$version_file"; then
  log "$clone was cloned from another version of the engine; deleting it"
  rm -rf "$clone"
fi
if [ -d "$clone" ] && [ -n "$web_addon" ] && [ ! -f "$clone/$browsers" ]; then
  log "$clone was cloned before the engine had its component for browsers; deleting it"
  rm -rf "$clone"
fi
if [ ! -d "$clone" ]; then
  log "cloning $engine into $clone"
  # A run that was stopped while it cloned left part of an engine, into which cp would copy this one.
  rm -rf "$clone.partial"
  cp -cR "$engine" "$clone.partial" || die "cloning the engine failed; <out> must be on the engine's APFS volume"
  mv "$clone.partial" "$clone"
fi

# Compiles the plugin of descriptor $1 into $out/$2.
compile_plugin() {
  "$clone/Engine/Build/BatchFiles/RunUAT.sh" BuildPlugin "-Plugin=$1" "-Package=$out/$2" \
    -HostPlatforms=Mac -NoTargetPlatforms -architecture_Mac=arm64 -unattended -utf8output -nop4 -WaitForUATMutex >"$out/$2.log" 2>&1 ||
    die "compiling the plugin failed; $out/$2.log holds the log"
  rm -rf "$out/$2/Intermediate"
}

# Compiles the game program in $out/$1 for Unreal's platform $2 in configuration $3; the other arguments go to Unreal's
# build tool.
compile_game() {
  local folder=$1 platform=$2 configuration=$3 dotnet
  shift 3
  dotnet=$(find "$clone/Engine/Binaries/ThirdParty/DotNet" -path '*/mac-arm64/dotnet' -type f | head -n 1)
  [ -n "$dotnet" ] || die "$engine holds no .NET for Macs with Apple silicon"
  log "compiling the game program ($platform, $configuration)"
  DOTNET_ROOT=$(dirname "$dotnet") DOTNET_ROLL_FORWARD=Major DOTNET_gcServer=0 "$dotnet" "$clone/Engine/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.dll" \
    WasdGame "$platform" "$configuration" "-project=$out/$folder/WasdGame.uproject" "$@" -WaitMutex -NoHotReload -UBADisableRemote \
    >"$out/$folder-$configuration.log" 2>&1 || die "compiling the game program failed; $out/$folder-$configuration.log holds the log"
}

if [ -n "$web_addon" ]; then
  rm -rf "$out/web-game" "$out/web-addon" "$out/builds"
  cp -R "$script_dir/game" "$out/web-game"
  export WASM_EMSDK_ROOT=$emsdk
  compile_game web-game Wasm Shipping
  manifest=$web_addon
  for target in darwin-arm64 win32-x64; do
    grep -q "\"$target\"" "$web_addon" || continue
    log "unpacking the build for $target"
    "${python[@]}" install --manifest "$web_addon" --target "$target" --root "$out/builds" >/dev/null
    "${python[@]}" stage-web-addon --engine "$engine" --build "$out/builds/$target" --game "$out/web-game" --sdk "$emsdk" --stage "$out/web-addon/$target"
    manifest=$("${python[@]}" package-addon --stage "$out/web-addon/$target" --manifest "$manifest" --target "$target" \
      ${release:+--release "$release"})
  done
  install_addons "$manifest" darwin-arm64
  exit 0
fi

if [ -n "$windows_addon" ]; then
  rm -rf "$out/addon-source" "$out/addon-plugin" "$out/addon" "$out/builds"
  # Unreal's build tool compiles in the plugin's folder.
  cp -R "$script_dir/targets/windows" "$out/addon-source"
  log "compiling the add-on's plugin"
  compile_plugin "$out/addon-source/WasdWindowsTarget.uplugin" addon-plugin
  for target in darwin-arm64 win32-x64; do
    log "unpacking the build for $target"
    "${python[@]}" install --manifest "$windows_addon" --target "$target" --root "$out/builds" >/dev/null
  done
  "${python[@]}" stage-windows-addon --engine "$engine" --mac "$out/builds/darwin-arm64" --windows "$out/builds/win32-x64" \
    --source "$script_dir/targets/windows" --plugin "$out/addon-plugin" --stage "$out/addon"
  manifest=$("${python[@]}" package-addon --stage "$out/addon" --manifest "$windows_addon" ${release:+--release "$release"})
  install_addons "$manifest" darwin-arm64
  exit 0
fi

# The plugin, compiled from the files that its package ships.
rm -rf "$out/plugin-source" "$out/plugin"
source_digits=$("${python[@]}" source --plugin "$script_dir/../../packages/gamedev/unreal/plugin" --copy "$out/plugin-source")
log "compiling WASD Engine's plugin $source_digits"
compile_plugin "$out/plugin-source/WasdEngine.uplugin" plugin

if $plugin_only; then
  target=$(absolute_dir "$install_root")/darwin-arm64
  [ -f "$target/runtime.json" ] || die "$target holds no build to put the plugin into"
  # A folder with WasdEngine.uplugin counts as the installed plugin, and cp copies that file before the binaries: the
  # copy goes into a sibling, which one rename puts into place.
  partial=$target/.WasdEngine.partial
  rm -rf -- "$partial"
  cleanup_paths+=("$partial")
  cp -R "$out/plugin" "$partial"
  rm -rf "$target/WasdEngine-$source_digits" "$target"/WasdEngine-*
  mv -- "$partial" "$target/WasdEngine-$source_digits"
  log "installed the plugin into $target/WasdEngine-$source_digits"
  exit 0
fi

# The game program, in both configurations that packaging offers.
rm -rf "$out/game"
cp -R "$script_dir/game" "$out/game"
for configuration in Development Shipping; do
  compile_game game Mac "$configuration" -architecture=arm64
done

rm -rf "$out/stage"
"${python[@]}" stage --engine "$engine" --game "$out/game" --plugin "$out/plugin-source/WasdEngine.uplugin" --stage "$out/stage" --version "$version"
"${python[@]}" package --stage "$out/stage" --plugin "$out/plugin" --source "$source_digits" --out "$out/release" --repository "$repository" \
  ${release:+--release "$release"} ${parts_from:+--parts-from "$parts_from"}
manifest=$out/release/manifest-$source_digits.json
if [ -n "$install_root" ]; then
  "${python[@]}" install --manifest "$manifest" --target darwin-arm64 --root "$(absolute_dir "$install_root")"
fi
log "made $manifest"
