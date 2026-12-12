#!/usr/bin/env bash
# Build bsty-miner (pool mining, CPU tuning) from the standalone GlobalBoost/bsty-miner
# repository, at the commit in src-tauri/binaries/MINER_REF, for one target, and copy it
# to OUT_DIR with the name Tauri expects for a bundled program:
#   bsty-miner-<target>[.exe]
#
# usage: tools/sidecars/build-miner.sh <bsty-miner source> <rust target triple> <out dir>
#
# bsty-miner builds with its own Makefile: every SIMD code path for the target is compiled
# in and picked at run time. Windows is cross-compiled with MinGW-w64 into one static .exe.
# Native builds also run `make check` (self-test, every code path against the wallet's own
# yescrypt code, the placement and tuning unit tests, the genesis block check).
set -euo pipefail

SRC=$(cd "$1" && pwd)
TARGET=$2
mkdir -p "$3"
OUT=$(cd "$3" && pwd)
JOBS=$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu)

exe=""
strip_cmd=strip
native=1
case "$TARGET" in
  x86_64-unknown-linux-gnu)
    args=(CC=gcc "LDFLAGS=-static-libgcc")
    ;;
  x86_64-pc-windows-msvc)
    exe=.exe
    strip_cmd=x86_64-w64-mingw32-strip
    native=0
    args=(CC=x86_64-w64-mingw32-gcc)
    ;;
  aarch64-apple-darwin)
    export MACOSX_DEPLOYMENT_TARGET=11.0
    # clang reports arm64-apple-darwin, which the Makefile does not map to its NEON build
    args=("CC=clang -arch arm64" ARCH=arm64)
    ;;
  x86_64-apple-darwin)
    export MACOSX_DEPLOYMENT_TARGET=11.0
    args=("CC=clang -arch x86_64")
    ;;
  *)
    echo "unsupported target $TARGET" >&2
    exit 1
    ;;
esac

make -C "$SRC" clean >/dev/null
make -C "$SRC" -j"$JOBS" "${args[@]}" "bsty-miner$exe"
if [ "$native" = 1 ]; then
  make -C "$SRC" "${args[@]}" check
fi
cp "$SRC/bsty-miner$exe" "$OUT/bsty-miner-$TARGET$exe"
"$strip_cmd" "$OUT/bsty-miner-$TARGET$exe"
ls -l "$OUT"
