#!/usr/bin/env bash
# Build globalboostd (the built-in node) from GlobalBoost Core for one target and copy
# it to OUT_DIR with the name Tauri expects for a bundled program:
#   globalboostd-<target>[.exe]
# bsty-miner is built separately from its own repository (tools/sidecars/build-miner.sh).
#
# usage: tools/sidecars/build-core.sh <GlobalBoost-Y source> <rust target triple> <out dir>
#
# Linux and Windows use Core's own depends system, so libevent, SQLite and Boost are
# linked in statically (Windows is cross-compiled with MinGW-w64 and is fully static).
# macOS builds natively with the same pinned Boost and libevent versions as depends,
# libevent as a static library, and the SQLite that ships with macOS.
set -euo pipefail

SRC=$(cd "$1" && pwd)
TARGET=$2
mkdir -p "$3"
OUT=$(cd "$3" && pwd)
JOBS=$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu)

CONFIGURE_FLAGS=(
  --disable-tests --disable-bench --disable-fuzz-binary --without-gui --disable-zmq
  --without-miniupnpc --without-natpmp --with-sqlite --without-bdb --disable-man
  --without-libs --enable-reduce-exports --disable-ccache
)
DEPENDS_FLAGS=(NO_QT=1 NO_BDB=1 NO_ZMQ=1 NO_UPNP=1 NO_NATPMP=1 NO_USDT=1)

# Version and SHA-256 of a depends package, so macOS uses exactly the same sources.
pin() { sed -n "s/^\$(package)_$2=//p" "$SRC/depends/packages/$1.mk"; }
fetch() { # url sha256 file
  curl -fsSL --retry 3 -o "$3" "$1"
  echo "$2  $3" | shasum -a 256 -c -
}

exe=""
strip_cmd=strip
cd "$SRC"
case "$TARGET" in
  x86_64-unknown-linux-gnu)
    host=x86_64-pc-linux-gnu
    make -C depends -j"$JOBS" HOST=$host "${DEPENDS_FLAGS[@]}"
    ./autogen.sh
    CONFIG_SITE="$SRC/depends/$host/share/config.site" ./configure "${CONFIGURE_FLAGS[@]}" \
      LDFLAGS="-static-libstdc++ -static-libgcc"
    ;;
  x86_64-pc-windows-msvc)
    host=x86_64-w64-mingw32
    exe=.exe
    strip_cmd=x86_64-w64-mingw32-strip
    make -C depends -j"$JOBS" HOST=$host "${DEPENDS_FLAGS[@]}"
    ./autogen.sh
    CONFIG_SITE="$SRC/depends/$host/share/config.site" ./configure "${CONFIGURE_FLAGS[@]}"
    ;;
  aarch64-apple-darwin | x86_64-apple-darwin)
    export MACOSX_DEPLOYMENT_TARGET=11.0
    deps="$SRC/macos-deps"
    mkdir -p "$deps/include" "$deps/src"
    bv=$(pin boost version)
    fetch "https://archives.boost.io/release/$bv/source/boost_${bv//./_}.tar.bz2" "$(pin boost sha256_hash)" "$deps/src/boost.tar.bz2"
    tar -xjf "$deps/src/boost.tar.bz2" -C "$deps/src"
    cp -R "$deps/src/boost_${bv//./_}/boost" "$deps/include/"
    lv=$(pin libevent version)
    fetch "https://github.com/libevent/libevent/releases/download/release-$lv/libevent-$lv.tar.gz" "$(pin libevent sha256_hash)" "$deps/src/libevent.tar.gz"
    tar -xzf "$deps/src/libevent.tar.gz" -C "$deps/src"
    (cd "$deps/src/libevent-$lv" &&
      ./configure --prefix="$deps" --disable-shared --enable-static --disable-openssl \
        --disable-libevent-regress --disable-samples --disable-debug-mode --disable-dependency-tracking &&
      make -j"$JOBS" && make install)
    ./autogen.sh
    PKG_CONFIG_PATH="$deps/lib/pkgconfig" ./configure "${CONFIGURE_FLAGS[@]}" --with-boost="$deps" \
      SQLITE_CFLAGS=" " SQLITE_LIBS="-lsqlite3"
    ;;
  *)
    echo "unsupported target $TARGET" >&2
    exit 1
    ;;
esac

make -j"$JOBS" -C src "globalboostd$exe"
cp "src/globalboostd$exe" "$OUT/globalboostd-$TARGET$exe"
"$strip_cmd" "$OUT/globalboostd-$TARGET$exe"
ls -l "$OUT"
