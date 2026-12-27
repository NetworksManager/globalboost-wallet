#!/usr/bin/env bash
# Stop when a built wallet program does not carry the UI that is in dist/ now.
#
# usage: tools/release/check-frontend.sh <program> [dist folder]
#
# The build puts a hash of the content in the name of every script and style sheet
# (dist/assets/index-<hash>.js), and the program holds those names as plain text. So a
# program that was put together with an older UI does not have the current names in it.
# The program is only read, never started.
set -euo pipefail
export LC_ALL=C

program=${1:?usage: check-frontend.sh <program> [dist folder]}
dist=${2:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/dist}
fail() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error::$*"; else echo "check-frontend: $*" >&2; fi
  exit 1
}

[ -f "$program" ] || fail "There is no program at $program."
shopt -s nullglob
files=("$dist"/assets/*.js "$dist"/assets/*.css)
[ "${#files[@]}" -gt 0 ] || fail "There is no built UI in $dist. Run npm run build."
for f in "${files[@]}"; do
  name=$(basename "$f")
  grep -qaF "/assets/$name" "$program" ||
    fail "$program does not carry /assets/$name: it was built with an older UI. Delete target/ and build again."
done
echo "$program carries the current UI (${#files[@]} scripts and style sheets)."
