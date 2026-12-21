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
