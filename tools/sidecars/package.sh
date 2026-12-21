#!/usr/bin/env bash
# Build the node and miner for one target on your own computer, test them there, and pack
# them as sidecars-<target>.zip. The release workflow on GitHub only downloads that zip,
# checks it against its SHA-256 and copies the two programs into the installers
# (tools/sidecars/ready-made.sh, docs/RELEASING.md).
#
# usage: tools/sidecars/package.sh <target> <GlobalBoost-Y source> <bsty-miner source> [out dir]
#
#   target   x86_64-unknown-linux-gnu or x86_64-pc-windows-msvc (both from Linux; Windows
#            is cross-compiled), aarch64-apple-darwin (on an Apple silicon Mac) or
#            x86_64-apple-darwin (on an Intel Mac)
#   sources  git checkouts at the tag in src-tauri/binaries/CORE_REF and the commit in
#            src-tauri/binaries/MINER_REF. SKIP_REF_CHECK=1 accepts sources that are not git
#            checkouts, such as an unpacked release archive.
#   out dir  where the zip goes (default: sidecars-out)
#
# This compiles GlobalBoost Core and bsty-miner. When the target is this computer's own
# system it also runs them: the miner's self-test and a short bench sweep, and a node on a
# private test chain whose built-in miner finds a few blocks (tools/sidecars/smoke-test.sh).
# That is why it refuses to run on GitHub Actions.
set -euo pipefail

die() {
  echo "package.sh: $*" >&2
  exit 1
}

[ -z "${GITHUB_ACTIONS:-}" ] ||
  die "this builds and runs the node and the miner, which never happens on GitHub Actions. Run it on your own computer."
[ $# -ge 3 ] || die "usage: tools/sidecars/package.sh <target> <GlobalBoost-Y source> <bsty-miner source> [out dir]"

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
target=$1
core_src=$(cd "$2" && pwd)
miner_src=$(cd "$3" && pwd)
mkdir -p "${4:-sidecars-out}"
out=$(cd "${4:-sidecars-out}" && pwd)

core=$(tr -d ' \r\n' <"$root/src-tauri/binaries/CORE_REF")
miner=$(tr -d ' \r\n' <"$root/src-tauri/binaries/MINER_REF")
exe=""
case "$target" in
  x86_64-unknown-linux-gnu | aarch64-apple-darwin | x86_64-apple-darwin) ;;
  x86_64-pc-windows-msvc) exe=.exe ;;
  *) die "\"$target\" is not a target this wallet is built for." ;;
esac
node_file="globalboostd-$target$exe"
miner_file="bsty-miner-$target$exe"

# The zip must hold what CORE_REF and MINER_REF say, so the sources are checked first.
if [ "${SKIP_REF_CHECK:-0}" != 1 ]; then
  at=$(git -C "$core_src" rev-parse HEAD 2>/dev/null) || die "$core_src is not a git checkout (SKIP_REF_CHECK=1 skips this check)."
  want=$(git -C "$core_src" rev-parse -q --verify "refs/tags/$core^{commit}" 2>/dev/null || true)
  [ -n "$want" ] && [ "$at" = "$want" ] ||
    die "$core_src is not at the tag $core (src-tauri/binaries/CORE_REF). Check out that tag first."
  at=$(git -C "$miner_src" rev-parse HEAD 2>/dev/null) || die "$miner_src is not a git checkout (SKIP_REF_CHECK=1 skips this check)."
  [ "$at" = "$miner" ] ||
    die "$miner_src is at $at, not at $miner (src-tauri/binaries/MINER_REF). Check out that commit first."
fi

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) here=x86_64-unknown-linux-gnu ;;
  Darwin-arm64) here=aarch64-apple-darwin ;;
  Darwin-x86_64) here=x86_64-apple-darwin ;;
  *) here="" ;;
esac

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

echo "== Building globalboostd from GlobalBoost Core $core for $target"
bash "$root/tools/sidecars/build-core.sh" "$core_src" "$target" "$stage"
echo "== Building bsty-miner at $miner for $target"
bash "$root/tools/sidecars/build-miner.sh" "$miner_src" "$target" "$stage"

tested="no"
if [ "$target" = "$here" ]; then
  echo "== Testing both on this computer"
  bash "$root/tools/sidecars/smoke-test.sh" "$stage" "$target"
  tested="yes"
fi

zip="$out/sidecars-$target.zip"
rm -f "$zip"
if command -v zip >/dev/null; then
  (cd "$stage" && zip -q -X "$zip" "$node_file" "$miner_file")
else
  python3 -c 'import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as z:
    for name in sys.argv[3:]:
        z.write(sys.argv[2] + "/" + name, name)' "$zip" "$stage" "$node_file" "$miner_file"
fi
sha=$(if command -v sha256sum >/dev/null; then sha256sum <"$zip"; else shasum -a 256 <"$zip"; fi | cut -d' ' -f1)
# The same check the release workflow makes, so a zip it would refuse is found out here.
check=$(mktemp -d)
bash "$root/tools/sidecars/ready-made.sh" unpack "$target" "$zip" "$sha" "$check" >/dev/null
rm -rf "$check"

echo
echo "Made $zip"
echo "  SHA-256 $sha"
echo "  GlobalBoost Core $core, bsty-miner $miner"
if [ "$tested" = yes ]; then
  echo "  Tested on this computer: the node starts, the miner's self-test and bench sweep pass,"
  echo "  and a test-chain node mined blocks."
else
  echo "  NOT tested: this computer cannot run programs for $target."
  echo "  Unpack the zip on such a computer and run (on Windows, in Git Bash):"
  echo "    bash tools/sidecars/smoke-test.sh <folder with the two programs> $target"
fi
echo
echo "Next:"
echo "  1. Upload the zip, unchanged, somewhere with a lasting https address."
echo "  2. bash tools/sidecars/ready-made.sh record $target <that address> $zip"
echo "  3. Commit src-tauri/binaries/READY_MADE.json in a pull request."
