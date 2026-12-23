#!/usr/bin/env bash
# The three version numbers must agree, and a build for a version tag must match them.
# Runs first in every installer step, so a mistagged release fails in seconds.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

app=$(jq -r .version src-tauri/tauri.conf.json)
npm_version=$(jq -r .version package.json)
cargo_version=$(grep -m1 -Po '^version = "\K[^"]+' Cargo.toml)
echo "tauri.conf.json: $app  package.json: $npm_version  Cargo.toml: $cargo_version"
if [ "$app" != "$npm_version" ] || [ "$app" != "$cargo_version" ]; then
  echo "The version numbers in tauri.conf.json, package.json and Cargo.toml must match." >&2
  exit 1
fi
# The tag this pipeline runs for, on Bitbucket or on GitLab.
tag=${BITBUCKET_TAG:-${CI_COMMIT_TAG:-}}
if [ -n "$tag" ] && [ "${tag#v}" != "$app" ]; then
  echo "Tag $tag does not match the app version $app. Update the version first, then tag." >&2
  exit 1
fi
