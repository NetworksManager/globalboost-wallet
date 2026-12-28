#!/usr/bin/env bash
# Build the wallet installers for one system in a Bitbucket or GitLab pipeline, check that
# every installer carries the built-in node and miner, and copy them to installers/.
#
# usage: tools/pipelines/build-installers.sh <windows | linux>
#   windows  NSIS *_x64-setup.exe, cross-built on Linux with cargo-xwin (no .msi:
#            WiX, which makes it, only runs on Windows)
#   linux    .deb, .rpm and .AppImage (glibc 2.39 or newer, as on GitHub)
#
# The node and the miner are the ready-made ones recorded in
# src-tauri/binaries/READY_MADE.json, the same record the GitHub release uses. They are
# downloaded, checked against the recorded SHA-256 and copied into the installers. Nothing
# here compiles GlobalBoost Core or the miner, and nothing starts either program.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

platform=${1:?usage: build-installers.sh <windows|linux>}
case "$platform" in
  windows)
    target=x86_64-pc-windows-msvc
    exe=.exe
    ;;
  linux)
    target=x86_64-unknown-linux-gnu
    exe=""
    ;;
  *)
    echo "build-installers.sh: unknown system $platform" >&2
    exit 1
    ;;
esac

# The quick checks first, so a wrong version or a missing node and miner fails in seconds.
bash tools/pipelines/setup.sh
bash tools/pipelines/check-version.sh
# If the recorded address cannot be reached, Bitbucket also looks for the same zip in this
# repository's Downloads. It must still match the recorded SHA-256.
if [ -z "${READY_MADE_FALLBACKS:-}" ] && [ -n "${BITBUCKET_REPO_FULL_NAME:-}" ]; then
  export READY_MADE_FALLBACKS="https://bitbucket.org/$BITBUCKET_REPO_FULL_NAME/downloads"
fi
rm -rf "sidecars/$target"
bash tools/sidecars/ready-made.sh get "$target" "sidecars/$target"

bash tools/pipelines/setup.sh "$platform" node rust
# shellcheck disable=SC1091
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

# Put the node and miner where Tauri bundles them from.
for b in globalboostd bsty-miner; do
  [ -s "sidecars/$target/$b-$target$exe" ] || {
    echo "sidecars/$target/$b-$target$exe is missing." >&2
    exit 1
  }
done
mkdir -p src-tauri/binaries
cp "sidecars/$target"/* src-tauri/binaries/
chmod +x src-tauri/binaries/globalboostd-* src-tauri/binaries/bsty-miner-* 2>/dev/null || true

npm ci --no-audit --no-fund
CARGO_BUILD_JOBS=$(bash tools/pipelines/jobs.sh 2000)
export CARGO_BUILD_JOBS
echo "Building with $CARGO_BUILD_JOBS parallel jobs."

has() { # name listing installer
  grep -q "$1" <<<"$2" || {
    echo "$3 is missing $1" >&2
    exit 1
  }
}

mkdir -p installers
if [ "$platform" = windows ]; then
  export XWIN_CACHE_DIR="$HOME/.cache/cargo-xwin"
  npm run tauri build -- --runner cargo-xwin --target "$target" --bundles nsis \
    --config src-tauri/tauri.sidecars.conf.json
  bash tools/release/check-frontend.sh "target/$target/release/globalboost-wallet.exe"
  bundle="target/$target/release/bundle"
  shopt -s nullglob
  setups=("$bundle"/nsis/*.exe)
  [ "${#setups[@]}" -gt 0 ] || {
    echo "No NSIS installer was produced." >&2
    exit 1
  }
  # The wallet must start on a clean Windows 10/11: the Visual C++ runtime is linked in,
  # so it may only import DLLs that ship with Windows. (This reads the files' import
  # tables. It does not run them.)
  for f in "target/$target/release/globalboost-wallet.exe" src-tauri/binaries/*-"$target".exe; do
    if llvm-objdump -p "$f" |
      grep -iE 'DLL Name: *(vcruntime|msvcp|libgcc|libstdc|libwinpthread|libevent|libsqlite|libboost)'; then
      echo "$f needs the DLLs listed above; it would not start on a clean Windows." >&2
      exit 1
    fi
  done
  for f in "${setups[@]}"; do
    listing=$(7z l "$f")
    has globalboostd.exe "$listing" "$f"
    has bsty-miner.exe "$listing" "$f"
    has globalboost-wallet.exe "$listing" "$f"
  done
  files=("${setups[@]}")
else
  export APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true
  npm run tauri build -- --bundles deb,rpm,appimage --config src-tauri/tauri.sidecars.conf.json
  bash tools/release/check-frontend.sh target/release/globalboost-wallet
  bundle="target/release/bundle"
  shopt -s nullglob
  for f in "$bundle"/deb/*.deb; do
    l=$(dpkg -c "$f")
    has globalboostd "$l" "$f"
    has bsty-miner "$l" "$f"
  done
  for f in "$bundle"/rpm/*.rpm; do
    l=$(rpm -qlp "$f")
    has globalboostd "$l" "$f"
    has bsty-miner "$l" "$f"
  done
  for f in "$bundle"/appimage/*.AppImage; do
    work=$(mktemp -d)
    (cd "$work" && "$OLDPWD/$f" --appimage-extract >/dev/null)
    l=$(find "$work/squashfs-root" -type f)
    has globalboostd "$l" "$f"
    has bsty-miner "$l" "$f"
    rm -rf "$work"
  done
  files=("$bundle"/deb/*.deb "$bundle"/rpm/*.rpm "$bundle"/appimage/*.AppImage)
  [ "${#files[@]}" -ge 3 ] || {
    echo "Expected a .deb, an .rpm and an .AppImage." >&2
    exit 1
  }
fi

for f in "${files[@]}"; do
  # Spaces become dashes so the names match the GitHub release assets.
  cp "$f" "installers/$(basename "$f" | tr ' ' '-')"
done
echo "All installers include globalboostd and bsty-miner:"
ls -l installers
