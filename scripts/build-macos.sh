#!/bin/bash
# Build with reproducible source labels in compiler diagnostics.
set -euo pipefail
cd "$(dirname "$0")/.."
sep=$'\x1f'
flags="${CARGO_ENCODED_RUSTFLAGS-}"
for base in "$HOME" "$(pwd -P)"; do
  flags="${flags:+$flags$sep}--remap-path-prefix=$base=/build"
done
export CARGO_ENCODED_RUSTFLAGS="$flags"
CARGO_PROFILE_RELEASE_STRIP=none node_modules/.bin/tauri build --bundles app "$@"
# For the local ad-hoc build, remove debug references to host toolchain paths.
app=src-tauri/target/release/bundle/macos/EasyReaktoro.app
/usr/bin/strip -S -x "$app/Contents/MacOS/easyreaktoro"
if LC_ALL=C grep -aFq -e "$HOME/" -e "$(pwd -P)/" "$app/Contents/MacOS/easyreaktoro"; then
  echo 'The executable still contains local build paths.' >&2
  exit 1
fi
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
