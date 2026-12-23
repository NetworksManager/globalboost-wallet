#!/usr/bin/env bash
# Write installers/SHA256SUMS.txt for every installer built in this pipeline.
set -euo pipefail
cd installers
rm -f SHA256SUMS.txt
shopt -s nullglob
files=(*)
[ "${#files[@]}" -gt 0 ] || {
  echo "No installers to checksum." >&2
  exit 1
}
sha256sum -- "${files[@]}" >SHA256SUMS.txt
cat SHA256SUMS.txt
