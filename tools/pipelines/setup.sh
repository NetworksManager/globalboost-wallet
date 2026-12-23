#!/usr/bin/env bash
# Install what a Bitbucket or GitLab pipeline step needs on the plain ubuntu:24.04 image.
#
# usage: tools/pipelines/setup.sh [<part>...]
#   (no part)  the basics every step uses: curl, git, jq, unzip, python3
#   node       Node.js 22 (latest 22.x release, checked against its SHA-256)
#   rust       Rust through rustup: stable, or RUST_TOOLCHAIN (e.g. 1.94), with any
#              RUST_COMPONENTS (e.g. "clippy rustfmt")
#   windows    NSIS, LLVM and cargo-xwin, to cross-build the Windows installer
#   linux      the system libraries Tauri needs to build the Linux packages
#   a11y       pip, for the accessibility audit's Playwright
#
# Nothing here is for compiling GlobalBoost Core or the miner. The pipelines never do that:
# they package the ready-made programs (tools/sidecars/ready-made.sh).
#
# On a self-hosted runner that already has these tools, set SKIP_SETUP=1.
set -euo pipefail

if [ "${SKIP_SETUP:-}" = 1 ]; then
  echo "SKIP_SETUP=1: using the tools already installed."
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive
CARGO_XWIN_VERSION=0.25.0

packages=(ca-certificates curl git jq xz-utils file python3 unzip)
want_node=0
want_rust=0
want_xwin=0
for part in "$@"; do
  case "$part" in
    node) want_node=1 ;;
    rust) want_rust=1 ;;
    windows)
      packages+=(nsis lld llvm clang p7zip-full python3-pip)
      want_xwin=1
      ;;
    linux)
      # The same libraries as .github/actions/linux-deps, plus rpm to check the .rpm.
      packages+=(build-essential pkg-config patchelf libwebkit2gtk-4.1-dev libgtk-3-dev
        libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev xdg-utils rpm)
      ;;
    a11y)
      packages+=(python3-pip)
      ;;
    *)
      echo "setup.sh: unknown part '$part'" >&2
      exit 1
      ;;
  esac
done

apt-get update -qq
apt-get install -y -qq --no-install-recommends "${packages[@]}" >/dev/null

if [ "$want_node" = 1 ]; then
  base=https://nodejs.org/dist/latest-v22.x
  tmp=$(mktemp -d)
  curl -fsSL --retry 3 -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  file=$(grep -o 'node-v22[.0-9]*-linux-x64\.tar\.xz' "$tmp/SHASUMS256.txt" | head -1)
  curl -fsSL --retry 3 -o "$tmp/$file" "$base/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  tar -xJf "$tmp/$file" -C /usr/local --strip-components=1
  rm -rf "$tmp"
  echo "Node.js $(node --version), npm $(npm --version)"
fi

if [ "$want_rust" = 1 ]; then
  extra=()
  [ "$want_xwin" = 1 ] && extra+=(--target x86_64-pc-windows-msvc)
  for component in ${RUST_COMPONENTS:-}; do
    extra+=(--component "$component")
  done
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 https://sh.rustup.rs |
    sh -s -- -y -q --profile minimal --default-toolchain "${RUST_TOOLCHAIN:-stable}" "${extra[@]}"
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
  rustc --version
fi

if [ "$want_xwin" = 1 ]; then
  # cargo-xwin downloads the Microsoft C runtime and Windows SDK (under Microsoft's license)
  # and drives clang-cl and lld-link so Rust can build Windows programs on Linux.
  python3 -m pip install -q --break-system-packages --root-user-action=ignore "cargo-xwin==$CARGO_XWIN_VERSION"
  cargo-xwin --version
  makensis -VERSION
fi
