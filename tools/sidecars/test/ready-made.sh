#!/usr/bin/env bash
# Tests tools/sidecars/ready-made.sh with pretend programs: files that begin like a program
# for each system and hold nothing else, so nothing here can be started or do anything.
# Needs jq and python3 (python3 only writes the test zips). Run from anywhere:
#   bash tools/sidecars/test/ready-made.sh
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
tool="$root/tools/sidecars/ready-made.sh"
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
pass=0

# Not on GitHub Actions as far as the tool is concerned: its messages then go to stderr and
# its answers to stdout, which is what these tests read.
unset GITHUB_ACTIONS GITHUB_OUTPUT GITHUB_REF_TYPE GITHUB_REF_NAME BUILT_HERE

ok() {
  pass=$((pass + 1))
  echo "ok   $1"
}
fail() {
  echo "FAIL $1"
  [ -z "${2:-}" ] || echo "     $2"
  exit 1
}
# expect_fail <what> <text the message must hold> <command...>
# Several texts separated by " | " mean any one of them.
expect_fail() {
  local what=$1 text=$2 out
  shift 2
  if out=$("$@" 2>&1); then fail "$what" "it was accepted: $out"; fi
  grep -qF -- "${text// | /$'\n'}" <<<"$out" || fail "$what" "wrong message: $out"
  ok "$what"
}
sha() { if command -v sha256sum >/dev/null; then sha256sum <"$1"; else shasum -a 256 <"$1"; fi | cut -d' ' -f1; }

# The first bytes of a program for each system (see is_program_for in ready-made.sh).
pretend() { # target file
  local hex
  case "$1" in
    x86_64-unknown-linux-gnu) hex='7f454c46020101000000000000000000 02003e00' ;;
    x86_64-pc-windows-msvc) hex='4d5a9000030000000400000000000000 00000000' ;;
    aarch64-apple-darwin) hex='cffaedfe0c0000010000000002000000 00000000' ;;
    x86_64-apple-darwin) hex='cffaedfe070000010300000002000000 00000000' ;;
  esac
  python3 -c 'import sys; open(sys.argv[2], "wb").write(bytes.fromhex(sys.argv[1].replace(" ", "")) + sys.argv[3].encode())' "$hex" "$2" "pretend $1 $(basename "$2")"
}
# mkzip <zip> <name=file>...   (name ending in "@" makes a symbolic link to <file>)
mkzip() {
  python3 -c 'import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    for item in sys.argv[2:]:
        name, _, path = item.partition("=")
        if name.endswith("@"):
            info = zipfile.ZipInfo(name[:-1])
            info.create_system = 3
            info.external_attr = 0o120777 << 16
            z.writestr(info, path)
        else:
            z.write(path, name)' "$@"
}
names() {
  exe=""
  [[ $1 == *windows* ]] && exe=.exe
  node="globalboostd-$1$exe"
  miner="bsty-miner-$1$exe"
}

targets="x86_64-unknown-linux-gnu x86_64-pc-windows-msvc aarch64-apple-darwin x86_64-apple-darwin"
for target in $targets; do
  names "$target"
  mkdir -p "$t/src/$target"
  pretend "$target" "$t/src/$target/$node"
  pretend "$target" "$t/src/$target/$miner"
  mkzip "$t/sidecars-$target.zip" "$node=$t/src/$target/$node" "$miner=$t/src/$target/$miner"
done

# --- unpack: a good zip for every system -------------------------------------------------
for target in $targets; do
  names "$target"
  rm -rf "$t/out"
  bash "$tool" unpack "$target" "$t/sidecars-$target.zip" "$(sha "$t/sidecars-$target.zip")" "$t/out" >/dev/null
  [ -x "$t/out/$node" ] && [ -x "$t/out/$miner" ] && [ "$(find "$t/out" -type f | wc -l)" -eq 2 ] ||
    fail "unpack $target" "the two programs are not in the out folder"
  cmp -s "$t/out/$node" "$t/src/$target/$node" || fail "unpack $target" "the node was changed"
  ok "unpack: a good zip for $target gives exactly its two programs"
done

# --- unpack: what must be refused, with nothing put in the out folder ---------------------
linux=x86_64-unknown-linux-gnu
names "$linux"
good="$t/sidecars-$linux.zip"
refused() { # what text zip sha [target]
  rm -rf "$t/out"
  expect_fail "$1" "$2" bash "$tool" unpack "${5:-$linux}" "$3" "$4" "$t/out"
  [ ! -e "$t/out" ] || [ -z "$(ls -A "$t/out")" ] || fail "$1" "something was put in the out folder"
}
other=$(sha "$t/sidecars-x86_64-pc-windows-msvc.zip")
refused "unpack: a zip that does not match the recorded SHA-256 is refused" "It was not unpacked" "$good" "$other"
refused "unpack: a SHA-256 that is not 64 hex characters is refused" "must be 64 characters" "$good" "abc123"

echo extra >"$t/extra"
mkzip "$t/extra.zip" "$node=$t/src/$linux/$node" "$miner=$t/src/$linux/$miner" "run-me.sh=$t/extra"
refused "unpack: a zip with a third file is refused" "must hold exactly" "$t/extra.zip" "$(sha "$t/extra.zip")"

mkzip "$t/escape.zip" "$node=$t/src/$linux/$node" "$miner=$t/src/$linux/$miner" "../../outside=$t/extra"
refused "unpack: a zip that names a path outside its folder is refused" "must hold exactly" "$t/escape.zip" "$(sha "$t/escape.zip")"
[ ! -e "$t/outside" ] && [ ! -e "$(dirname "$t")/outside" ] || fail "escape" "a file was written outside the unpack folder"

mkzip "$t/one.zip" "$node=$t/src/$linux/$node"
refused "unpack: a zip without the miner is refused" "must hold exactly" "$t/one.zip" "$(sha "$t/one.zip")"

# Some unzip programs make the link, others write a small file instead. Neither gets through.
mkzip "$t/link.zip" "$node@=/bin/sh" "$miner=$t/src/$linux/$miner"
refused "unpack: a symbolic link in place of a program is refused" "not an ordinary file | not a program for" "$t/link.zip" "$(sha "$t/link.zip")"

echo "#!/bin/sh" >"$t/script"
mkzip "$t/script.zip" "$node=$t/script" "$miner=$t/src/$linux/$miner"
refused "unpack: a script in place of a program is refused" "not a program for" "$t/script.zip" "$(sha "$t/script.zip")"

# Windows programs under the Linux names: right names, wrong system.
win=x86_64-pc-windows-msvc
mkzip "$t/wrong.zip" "$node=$t/src/$win/globalboostd-$win.exe" "$miner=$t/src/$win/bsty-miner-$win.exe"
refused "unpack: programs for another system are refused" "not a program for" "$t/wrong.zip" "$(sha "$t/wrong.zip")"

# The two Mac targets are told apart, so the Intel and Apple silicon zips cannot be swapped.
arm=aarch64-apple-darwin
intel=x86_64-apple-darwin
mkzip "$t/swapped.zip" "globalboostd-$arm=$t/src/$intel/globalboostd-$intel" "bsty-miner-$arm=$t/src/$intel/bsty-miner-$intel"
refused "unpack: an Intel Mac program recorded as Apple silicon is refused" "not a program for" "$t/swapped.zip" "$(sha "$t/swapped.zip")" "$arm"

refused "unpack: an unknown target is refused" "not a target" "$good" "$(sha "$good")" "riscv64-unknown-linux-gnu"

# --- fetch: only https ---------------------------------------------------------------------
expect_fail "fetch: an http address is refused" "must start with https://" \
  bash "$tool" fetch "$linux" "http://example.org/sidecars.zip" "$(sha "$good")" "$t/out"
expect_fail "fetch: a file address is refused" "must start with https://" \
  bash "$tool" fetch "$linux" "file://$good" "$(sha "$good")" "$t/out"

# --- record and plan, against a copy of the folder with CORE_REF and MINER_REF -------------
export READY_MADE_DIR="$t/binaries"
mkdir -p "$READY_MADE_DIR"
echo "v25.1.0" >"$READY_MADE_DIR/CORE_REF"
echo "2b0036352c884aee9e63b37bc29ae80090343ce9" >"$READY_MADE_DIR/MINER_REF"
manifest="$READY_MADE_DIR/READY_MADE.json"
plan() { bash "$tool" plan 2>&1; }
systems_in() { sed -n 's/^matrix=//p' <<<"$1" | jq -r '[.include[].name] | join(", ")'; }

out=$(plan)
grep -qx 'ready=false' <<<"$out" && [ -z "$(systems_in "$out")" ] || fail "plan: no record file" "$out"
ok "plan: with no record file, nothing is built and nothing fails"

echo '{"core":"","miner":"","targets":{}}' >"$manifest"
out=$(plan)
grep -qx 'ready=false' <<<"$out" || fail "plan: empty record" "$out"
ok "plan: with nothing recorded, nothing is built"
expect_fail "plan: a version tag with nothing recorded fails and says what to do" "No installers can be built for v0.2.0" \
  env GITHUB_REF_TYPE=tag GITHUB_REF_NAME=v0.2.0 bash "$tool" plan

base="https://example.org/downloads"
bash "$tool" record "$linux" "$base/sidecars-$linux.zip" "$good" >/dev/null
[ "$(jq -r --arg t "$linux" '.targets[$t].sha256' "$manifest")" = "$(sha "$good")" ] &&
  [ "$(jq -r .core "$manifest")" = v25.1.0 ] && [ "$(jq -r .miner "$manifest")" = 2b0036352c884aee9e63b37bc29ae80090343ce9 ] ||
  fail "record" "$(cat "$manifest")"
ok "record: writes the address, the SHA-256 of the zip, and the Core and miner versions"

out=$(plan)
grep -qx 'ready=true' <<<"$out" && [ "$(systems_in "$out")" = "Linux x64" ] || fail "plan: Linux only" "$out"
line=$(sed -n 's/^matrix=//p' <<<"$out" | jq -r '.include[0].sidecars')
[ "$line" = "$linux $base/sidecars-$linux.zip $(sha "$good")" ] || fail "plan: what the Linux build is told to fetch" "$line"
ok "plan: with Linux recorded, only the Linux installers are built, from that address and SHA-256"

bash "$tool" record "$win" "$base/sidecars-$win.zip" "$t/sidecars-$win.zip" >/dev/null
bash "$tool" record "$arm" "$base/sidecars-$arm.zip" "$t/sidecars-$arm.zip" >/dev/null
out=$(plan)
[ "$(systems_in "$out")" = "Windows x64, Linux x64" ] || fail "plan: half a Mac" "$out"
grep -q "macOS universal: no installer" <<<"$out" || fail "plan: half a Mac says why" "$out"
ok "plan: the Mac app needs both Mac programs; with one, Windows and Linux are still built"

bash "$tool" record "$intel" "$base/sidecars-$intel.zip" "$t/sidecars-$intel.zip" >/dev/null
out=$(plan)
[ "$(systems_in "$out")" = "Windows x64, macOS universal, Linux x64" ] || fail "plan: everything" "$out"
[ "$(sed -n 's/^matrix=//p' <<<"$out" | jq -r '.include[1].sidecars' | grep -c .)" -eq 2 ] || fail "plan: the Mac build fetches two zips" "$out"
[ "$(sed -n 's/^matrix=//p' <<<"$out" | jq -r '.include[1] | .os + " " + .args')" = "macos-latest --target universal-apple-darwin" ] ||
  fail "plan: the Mac runner and arguments" "$out"
ok "plan: with all four recorded, every installer is built"

expect_fail "record: a zip of programs for another system is not recorded" "not a program for" \
  bash "$tool" record "$linux" "$base/x.zip" "$t/wrong.zip"
expect_fail "record: an http address is not recorded" "must start with https://" \
  bash "$tool" record "$linux" "http://example.org/x.zip" "$good"

cp "$manifest" "$t/all.json"
jq --arg t "$linux" '.targets[$t].sha256 = "1234"' "$t/all.json" >"$manifest"
expect_fail "plan: a recorded SHA-256 that is not one fails the run" "must be 64 characters" bash "$tool" plan
jq --arg t "$linux" '.targets[$t].url = "http://example.org/x.zip"' "$t/all.json" >"$manifest"
expect_fail "plan: a recorded address that is not https fails the run" "must start with https://" bash "$tool" plan
echo 'not json' >"$manifest"
expect_fail "plan: a record file that is not JSON fails the run" "is not valid" bash "$tool" plan
cp "$t/all.json" "$manifest"

# A newer miner: what was recorded for the old one must not go into an installer.
echo "ffffffffffffffffffffffffffffffffffffffff" >"$READY_MADE_DIR/MINER_REF"
out=$(plan)
{ grep -qx 'ready=false' <<<"$out" && grep -q "They are not used" <<<"$out"; } || fail "plan: stale record" "$out"
ok "plan: after MINER_REF changes, what was recorded for the old miner is not used"
out=$(bash "$tool" record "$linux" "$base/new/sidecars-$linux.zip" "$good")
grep -q "Removed what was recorded for other versions" <<<"$out" &&
  [ "$(jq -r '.targets | keys | join(" ")' "$manifest")" = "$linux" ] &&
  [ "$(jq -r .miner "$manifest")" = ffffffffffffffffffffffffffffffffffffffff ] || fail "record: after a version change" "$(cat "$manifest")"
ok "record: recording for a new version drops what was recorded for the old one"

# With the node and miner built in the same run (the switched-off way), the record is not read.
echo 'not json' >"$manifest"
out=$(BUILT_HERE=true bash "$tool" plan 2>&1)
[ "$(systems_in "$out")" = "Windows x64, macOS universal, Linux x64" ] &&
  [ "$(sed -n 's/^matrix=//p' <<<"$out" | jq -r '[.include[].sidecars] | join("")')" = "" ] || fail "plan: built in this run" "$out"
ok "plan: BUILT_HERE=true builds every installer and fetches nothing"

# On GitHub Actions the answers go to the output file.
cp "$t/all.json" "$manifest"
echo "2b0036352c884aee9e63b37bc29ae80090343ce9" >"$READY_MADE_DIR/MINER_REF"
GITHUB_ACTIONS=true GITHUB_OUTPUT="$t/output" bash "$tool" plan >/dev/null
{ grep -qx 'ready=true' "$t/output" && sed -n 's/^matrix=//p' "$t/output" | jq -e '.include | length == 3' >/dev/null; } ||
  fail "plan: output file" "$(cat "$t/output")"
ok "plan: on GitHub Actions, ready and matrix are written to the output file"

# --- get: what the Bitbucket and GitLab pipelines use ----------------------------------------
# A pretend curl that reads from a folder instead of the network: the address
# https://<host>/<path> is the file $WEB/<host>/<path>.
mkdir -p "$t/fakebin" "$t/web/example.org/downloads/get" "$t/web/mirror.example/files"
cat >"$t/fakebin/curl" <<'EOF'
#!/usr/bin/env bash
out=""
address=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o)
      out=$2
      shift 2
      ;;
    https://*)
      address=$1
      shift
      ;;
    *) shift ;;
  esac
done
[ -f "$WEB/${address#https://}" ] || exit 22
cp "$WEB/${address#https://}" "$out"
EOF
chmod +x "$t/fakebin/curl"
get() { env PATH="$t/fakebin:$PATH" WEB="$t/web" bash "$tool" get "$@"; }
bash "$tool" record "$linux" "$base/get/sidecars-$linux.zip" "$good" >/dev/null
cp "$manifest" "$t/get.json"

cp "$good" "$t/web/example.org/downloads/get/sidecars-$linux.zip"
out=$(get "$linux" "$t/got1" 2>&1) || fail "get: from the recorded address" "$out"
{ [ -s "$t/got1/globalboostd-$linux" ] && [ -s "$t/got1/bsty-miner-$linux" ]; } || fail "get: from the recorded address" "$out"
ok "get: the recorded zip is fetched, checked and unpacked"

rm "$t/web/example.org/downloads/get/sidecars-$linux.zip"
cp "$good" "$t/web/mirror.example/files/sidecars-$linux.zip"
out=$(READY_MADE_FALLBACKS="https://unreachable.example/x https://mirror.example/files/" get "$linux" "$t/got2" 2>&1) ||
  fail "get: from a fallback" "$out"
{ [ -s "$t/got2/globalboostd-$linux" ] && grep -q "Could not download it from there" <<<"$out"; } || fail "get: from a fallback" "$out"
ok "get: when the recorded address cannot be reached, a fallback with the same file is used"

echo "not the recorded file" >"$t/web/mirror.example/files/sidecars-$linux.zip"
expect_fail "get: a fallback that holds a different file is refused" "not the recorded" \
  env READY_MADE_FALLBACKS="https://mirror.example/files" PATH="$t/fakebin:$PATH" WEB="$t/web" bash "$tool" get "$linux" "$t/got3"
[ ! -e "$t/got3" ] || fail "get: nothing is unpacked from a different file" "$(ls "$t/got3")"
ok "get: nothing is unpacked when no address has the recorded file"

cp "$good" "$t/web/mirror.example/files/sidecars-$linux.zip"
expect_fail "get: a fallback that is not https is skipped" "must start with https://" \
  env READY_MADE_FALLBACKS="http://mirror.example/files" PATH="$t/fakebin:$PATH" WEB="$t/web" bash "$tool" get "$linux" "$t/got4"

jq --arg t "$linux" 'del(.targets[$t])' "$t/get.json" >"$manifest"
expect_fail "get: a system with nothing recorded is refused, not compiled" "this pipeline does not compile them" \
  env PATH="$t/fakebin:$PATH" WEB="$t/web" bash "$tool" get "$linux" "$t/got5"

cp "$t/get.json" "$manifest"
echo "ffffffffffffffffffffffffffffffffffffffff" >"$READY_MADE_DIR/MINER_REF"
expect_fail "get: a record for another version of the miner is not used" "They are not used" \
  env PATH="$t/fakebin:$PATH" WEB="$t/web" bash "$tool" get "$linux" "$t/got6"

echo
echo "All $pass checks passed."
