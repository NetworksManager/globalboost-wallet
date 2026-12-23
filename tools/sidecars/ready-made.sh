#!/usr/bin/env bash
# The ready-made node and miner: globalboostd and bsty-miner built and tested away from
# GitHub, which the release workflow only downloads, checks and copies into the installers.
# Nothing in this script starts either program.
#
# src-tauri/binaries/READY_MADE.json records, for each target, where sidecars-<target>.zip
# is and its SHA-256, together with the GlobalBoost Core tag (CORE_REF) and the bsty-miner
# commit (MINER_REF) the programs were built from. tools/sidecars/package.sh makes the zip.
#
# usage:
#   ready-made.sh plan
#       (release workflow) Which installers can be built from what is recorded. Writes
#       "ready" and "matrix" to $GITHUB_OUTPUT. With BUILT_HERE=true every system is built,
#       from the programs the "Node and miner" job made in the same run.
#   ready-made.sh fetch <target> <https address> <sha256> <out dir>
#       (release workflow) Download the zip, then check and unpack it as below.
#   ready-made.sh get <target> <out dir>
#       (Bitbucket and GitLab pipelines) Fetch the zip recorded for one target and check and
#       unpack it as below. If the recorded address cannot be reached, the same file name is
#       tried under each address in READY_MADE_FALLBACKS (https folder addresses, separated
#       by spaces). Wherever the zip comes from, it must match the recorded SHA-256. Needs jq.
#   ready-made.sh unpack <target> <zip> <sha256> <out dir>
#       Check the zip against the SHA-256, check that it holds exactly
#       globalboostd-<target> and bsty-miner-<target> and that both are programs for that
#       system, then put them in <out dir>.
#   ready-made.sh record <target> <https address> <zip>
#       (your computer) Check the zip the same way, then write its address and SHA-256 into
#       READY_MADE.json. Needs jq.
#
# Targets: x86_64-unknown-linux-gnu, x86_64-pc-windows-msvc, aarch64-apple-darwin,
# x86_64-apple-darwin.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# The folder with CORE_REF, MINER_REF and READY_MADE.json (the tests use a copy).
bin=${READY_MADE_DIR:-$root/src-tauri/binaries}
manifest="$bin/READY_MADE.json"
work=""
trap '[ -z "$work" ] || rm -rf "$work"' EXIT

die() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error::$*"; else echo "ready-made: $*" >&2; fi
  exit 1
}
note() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::notice::$*"; else echo "$*"; fi
}
ref() { tr -d ' \r\n' <"$bin/$1"; }
sha256() {
  if command -v sha256sum >/dev/null; then sha256sum <"$1" | cut -d' ' -f1; else shasum -a 256 <"$1" | cut -d' ' -f1; fi
}

check_target() {
  case "$1" in
    x86_64-unknown-linux-gnu | x86_64-pc-windows-msvc | aarch64-apple-darwin | x86_64-apple-darwin) ;;
    *) die "\"$1\" is not a target this wallet is built for." ;;
  esac
}
check_address() { # target address
  [[ $2 =~ ^https://[^[:space:]]+$ ]] || die "The address for $1 must start with https:// and hold no spaces."
}
check_sha256() { # target sha256
  [[ $2 =~ ^[0-9a-f]{64}$ ]] || die "The SHA-256 for $1 must be 64 characters, 0-9 and a-f."
}
# The file names Tauri bundles: <program>-<target>, with .exe on Windows.
names() {
  local exe=""
  [[ $1 == *windows* ]] && exe=.exe
  node_file="globalboostd-$1$exe"
  miner_file="bsty-miner-$1$exe"
}

# Whether a file is a program for the target's system, from its first bytes. This reads the
# file; it does not run it.
is_program_for() { # target file
  local head
  head=$(od -An -tx1 -N20 "$2" | tr -d ' \n')
  case "$1" in
    x86_64-unknown-linux-gnu) [[ $head == 7f454c4602* && ${head:36:4} == 3e00 ]] ;; # ELF, 64-bit, x86-64
    x86_64-pc-windows-msvc) [[ $head == 4d5a* ]] ;;                                # Windows program
    aarch64-apple-darwin) [[ $head == cffaedfe0c000001* ]] ;;                      # Mach-O, Apple silicon
    x86_64-apple-darwin) [[ $head == cffaedfe07000001* ]] ;;                       # Mach-O, Intel
  esac
}

unpack() { # target zip sha256 outdir
  local target=$1 zip=$2 want got found f entries
  want=$(tr 'A-F' 'a-f' <<<"$3")
  check_target "$target"
  check_sha256 "$target" "$want"
  names "$target"
  [ -f "$zip" ] || die "$zip is not a file."
  got=$(sha256 "$zip")
  [ "$got" = "$want" ] ||
    die "sidecars-$target.zip has SHA-256 $got, but $want is recorded. It was not unpacked."

  [ -n "$work" ] || work=$(mktemp -d)
  rm -rf "$work/unpacked" && mkdir "$work/unpacked"
  # Prefer PowerShell Expand-Archive on Windows (tar cannot unpack zip reliably there).
  if [ "$(uname -s)" = "Windows_NT" ] || [ -n "${WINDIR:-}" ]; then
    local win_zip win_out
    win_zip=$(cygpath -w "$zip" 2>/dev/null || echo "$zip")
    win_out=$(cygpath -w "$work/unpacked" 2>/dev/null || echo "$work/unpacked")
    powershell.exe -NoProfile -Command \
      "Expand-Archive -LiteralPath '$win_zip' -DestinationPath '$win_out' -Force" \
      || die "sidecars-$target.zip could not be unpacked."
  elif command -v unzip >/dev/null; then
    unzip -q -j "$zip" -d "$work/unpacked" || die "sidecars-$target.zip could not be unpacked."
  else
    tar -xf "$zip" -C "$work/unpacked" || die "sidecars-$target.zip could not be unpacked."
  fi
  shopt -s nullglob dotglob
  entries=("$work/unpacked"/*)
  shopt -u nullglob dotglob
  found=""
  for f in "${entries[@]}"; do found="$found ${f##*/}"; done
  { [ "${#entries[@]}" -eq 2 ] && [ -e "$work/unpacked/$node_file" ] && [ -e "$work/unpacked/$miner_file" ]; } ||
    die "sidecars-$target.zip must hold exactly $node_file and $miner_file. It holds:${found:- nothing}"
  for f in "$node_file" "$miner_file"; do
    { [ -f "$work/unpacked/$f" ] && [ ! -L "$work/unpacked/$f" ]; } || die "$f in sidecars-$target.zip is not an ordinary file."
    is_program_for "$target" "$work/unpacked/$f" || die "$f in sidecars-$target.zip is not a program for $target."
  done

  mkdir -p "$4"
  mv "$work/unpacked/$node_file" "$work/unpacked/$miner_file" "$4/"
  chmod +x "$4/$node_file" "$4/$miner_file"
  echo "$node_file and $miner_file match SHA-256 $want and are in $4. They were not started."
}

fetch() { # target address sha256 outdir
  check_target "$1"
  check_address "$1" "$2"
  work=$(mktemp -d)
  echo "Fetching sidecars-$1.zip from $2"
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 --max-time 900 \
    -o "$work/sidecars.zip" "$2" || die "Could not download $2"
  unpack "$1" "$work/sidecars.zip" "$3" "$4"
}

# The zip recorded for one target, from the recorded address or a fallback. A fallback can
# only ever supply the same file: the SHA-256 that is checked is the recorded one.
get() { # target outdir
  local target=$1 out=$2 core miner data address sha base a got
  local -a addresses
  command -v jq >/dev/null || die "get needs jq."
  check_target "$target"
  core=$(ref CORE_REF)
  miner=$(ref MINER_REF)
  [ -n "$core" ] && [ -n "$miner" ] || die "CORE_REF or MINER_REF is empty."
  [ -f "$manifest" ] ||
    die "src-tauri/binaries/READY_MADE.json is missing, so there is no ready-made node and miner to package (docs/RELEASING.md, \"The built-in node and miner\")."
  data=$(cat "$manifest")
  jq -e 'type == "object" and ((.targets // {}) | type == "object")' <<<"$data" >/dev/null 2>&1 ||
    die "src-tauri/binaries/READY_MADE.json is not valid: it must be a JSON object with \"core\", \"miner\" and \"targets\"."
  address=$(jq -r --arg t "$target" '.targets[$t].url // ""' <<<"$data")
  sha=$(jq -r --arg t "$target" '.targets[$t].sha256 // ""' <<<"$data" | tr 'A-F' 'a-f')
  { [ -n "$address" ] && [ -n "$sha" ]; } ||
    die "No ready-made node and miner is recorded for $target in src-tauri/binaries/READY_MADE.json, and this pipeline does not compile them. Build them on your own computer and record them (docs/RELEASING.md, \"The built-in node and miner\")."
  { [ "$(jq -r '.core // ""' <<<"$data")" = "$core" ] && [ "$(jq -r '.miner // ""' <<<"$data")" = "$miner" ]; } ||
    die "READY_MADE.json records a node and miner for GlobalBoost Core $(jq -r '.core // ""' <<<"$data") and bsty-miner $(jq -r '.miner // ""' <<<"$data"), but CORE_REF and MINER_REF now say $core and $miner. They are not used. Build and record them again (docs/RELEASING.md)."
  check_address "$target" "$address"
  check_sha256 "$target" "$sha"

  addresses=("$address")
  for base in ${READY_MADE_FALLBACKS:-}; do
    addresses+=("${base%/}/sidecars-$target.zip")
  done
  work=$(mktemp -d)
  for a in "${addresses[@]}"; do
    if [[ ! $a =~ ^https://[^[:space:]]+$ ]]; then
      echo "Skipped $a: an address must start with https://"
      continue
    fi
    echo "Fetching sidecars-$target.zip from $a"
    if ! curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 --max-time 900 \
      -o "$work/sidecars.zip" "$a"; then
      echo "Could not download it from there."
      continue
    fi
    got=$(sha256 "$work/sidecars.zip")
    if [ "$got" != "$sha" ]; then
      echo "That file has SHA-256 $got, not the recorded $sha. It is not used."
      continue
    fi
    unpack "$target" "$work/sidecars.zip" "$sha" "$out"
    return 0
  done
  die "sidecars-$target.zip with the recorded SHA-256 $sha could not be fetched from any address above. Nothing was unpacked."
}

# The systems installers are built for: name | runner | extra tauri arguments | targets.
# Packages built on ubuntu-24.04 need glibc 2.39 or newer: Ubuntu 24.04, Debian 13,
# Fedora 40 and later. (GitHub retires its Ubuntu 22.04 runners in April 2027.)
systems() {
  cat <<'EOF'
Windows x64|windows-latest||x86_64-pc-windows-msvc
macOS universal|macos-latest|--target universal-apple-darwin|aarch64-apple-darwin x86_64-apple-darwin
Linux x64|ubuntu-24.04||x86_64-unknown-linux-gnu
EOF
}

plan() {
  local core miner data='{}' include="[]" ready=false fresh=1 name os args targets lines t address sha missing
  command -v jq >/dev/null || die "plan needs jq."
  core=$(ref CORE_REF)
  miner=$(ref MINER_REF)
  [ -n "$core" ] && [ -n "$miner" ] || die "CORE_REF or MINER_REF is empty."

  if [ "${BUILT_HERE:-}" != true ]; then
    [ ! -f "$manifest" ] || data=$(cat "$manifest")
    jq -e 'type == "object" and ((.targets // {}) | type == "object")' <<<"$data" >/dev/null 2>&1 ||
      die "src-tauri/binaries/READY_MADE.json is not valid: it must be a JSON object with \"core\", \"miner\" and \"targets\"."
    if [ "$(jq '(.targets // {}) | length' <<<"$data")" -gt 0 ] &&
      { [ "$(jq -r '.core // ""' <<<"$data")" != "$core" ] || [ "$(jq -r '.miner // ""' <<<"$data")" != "$miner" ]; }; then
      fresh=0
      note "READY_MADE.json records a node and miner for GlobalBoost Core $(jq -r '.core // ""' <<<"$data") and bsty-miner $(jq -r '.miner // ""' <<<"$data"), but CORE_REF and MINER_REF now say $core and $miner. They are not used. Build and record them again (docs/RELEASING.md)."
    fi
  fi

  while IFS='|' read -r name os args targets; do
    lines=""
    missing=""
    if [ "${BUILT_HERE:-}" != true ]; then
      for t in $targets; do
        address=$(jq -r --arg t "$t" '.targets[$t].url // ""' <<<"$data")
        sha=$(jq -r --arg t "$t" '.targets[$t].sha256 // ""' <<<"$data" | tr 'A-F' 'a-f')
        if [ "$fresh" = 0 ] || { [ -z "$address" ] && [ -z "$sha" ]; }; then
          missing="$missing $t"
          continue
        fi
        check_address "$t" "$address"
        check_sha256 "$t" "$sha"
        lines="$lines$t $address $sha"$'\n'
      done
      if [ -n "$missing" ]; then
        echo "$name: no installer. No ready-made node and miner recorded for$missing."
        continue
      fi
      echo "$name: installer with the ready-made node and miner ($targets)."
    else
      echo "$name: installer with the node and miner built in this run."
    fi
    include=$(jq -c --arg name "$name" --arg os "$os" --arg args "$args" --arg sidecars "$lines" \
      '. + [{name: $name, os: $os, args: $args, sidecars: $sidecars}]' <<<"$include")
    ready=true
  done < <(systems)

  if [ "$ready" != true ]; then
    if [ "${GITHUB_REF_TYPE:-}" = tag ]; then
      die "No installers can be built for ${GITHUB_REF_NAME:-this tag}: no ready-made node and miner is recorded for GlobalBoost Core $core and bsty-miner $miner. Build them on your own computer and record them in src-tauri/binaries/READY_MADE.json (docs/RELEASING.md, \"The built-in node and miner\")."
    fi
    note "No installers are built: no ready-made node and miner is recorded for GlobalBoost Core $core and bsty-miner $miner (src-tauri/binaries/READY_MADE.json, docs/RELEASING.md)."
  fi
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    {
      echo "ready=$ready"
      echo "matrix={\"include\":$include}"
    } >>"$GITHUB_OUTPUT"
  else
    echo "ready=$ready"
    echo "matrix={\"include\":$include}"
  fi
}

record() { # target address zip
  local target=$1 address=$2 zip=$3 core miner sha dropped
  command -v jq >/dev/null || die "record needs jq (apt-get install jq, or brew install jq)."
  check_target "$target"
  check_address "$target" "$address"
  [ -f "$zip" ] || die "$zip is not a file."
  core=$(ref CORE_REF)
  miner=$(ref MINER_REF)
  sha=$(sha256 "$zip")
  work=$(mktemp -d)
  unpack "$target" "$zip" "$sha" "$work/checked" >/dev/null

  [ -f "$manifest" ] || echo '{"core":"","miner":"","targets":{}}' >"$manifest"
  dropped=$(jq -r --arg core "$core" --arg miner "$miner" \
    'if (.core // "") != $core or (.miner // "") != $miner then ((.targets // {}) | keys | join(" ")) else "" end' "$manifest")
  jq --indent 2 --arg core "$core" --arg miner "$miner" --arg t "$target" --arg url "$address" --arg sha "$sha" '
    (if (.core // "") != $core or (.miner // "") != $miner then .targets = {} else . end)
    | .core = $core | .miner = $miner
    | .targets = ((.targets // {}) + {($t): {url: $url, sha256: $sha}})' "$manifest" >"$manifest.new"
  mv "$manifest.new" "$manifest"
  [ -z "$dropped" ] || echo "Removed what was recorded for other versions of the node or miner: $dropped"
  echo "Recorded $target: $address"
  echo "  SHA-256 $sha, GlobalBoost Core $core, bsty-miner $miner"
  echo "Upload exactly this zip to that address, then commit src-tauri/binaries/READY_MADE.json in a pull request."
}

case "${1:-}" in
  plan)
    [ $# -eq 1 ] || die "usage: ready-made.sh plan"
    plan
    ;;
  fetch)
    [ $# -eq 5 ] || die "usage: ready-made.sh fetch <target> <https address> <sha256> <out dir>"
    fetch "$2" "$3" "$4" "$5"
    ;;
  get)
    [ $# -eq 3 ] || die "usage: ready-made.sh get <target> <out dir>"
    get "$2" "$3"
    ;;
  unpack)
    [ $# -eq 5 ] || die "usage: ready-made.sh unpack <target> <zip> <sha256> <out dir>"
    unpack "$2" "$3" "$4" "$5"
    ;;
  record)
    [ $# -eq 4 ] || die "usage: ready-made.sh record <target> <https address> <zip>"
    record "$2" "$3" "$4"
    ;;
  *)
    sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
