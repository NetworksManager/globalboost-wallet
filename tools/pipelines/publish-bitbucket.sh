#!/usr/bin/env bash
# Upload a release's installers and checksums to the Bitbucket repository's Downloads.
# Runs only when a maintainer presses "Run" on the manual Publish step, after checking
# the installers in the pipeline's Artifacts tab. On a public repository, Downloads
# are public as soon as they are uploaded.
#
# Needs BITBUCKET_DOWNLOADS_TOKEN: a repository access token with Repositories: Write,
# stored as a secured repository variable.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

: "${BITBUCKET_REPO_FULL_NAME:?This step publishes to Bitbucket Downloads, so it only works in Bitbucket Pipelines.}"
: "${BITBUCKET_DOWNLOADS_TOKEN:?Set BITBUCKET_DOWNLOADS_TOKEN (Repository settings > Repository variables, secured).}"
# In a pipeline for a version tag, the tag. Run by hand, the version in the app.
tag=${BITBUCKET_TAG:-v$(jq -r .version src-tauri/tauri.conf.json)}
version=${tag#v}
api="https://api.bitbucket.org/2.0/repositories/$BITBUCKET_REPO_FULL_NAME/downloads"
auth="Authorization: Bearer $BITBUCKET_DOWNLOADS_TOKEN"

cd installers
[ -s SHA256SUMS.txt ] || {
  echo "installers/SHA256SUMS.txt is missing." >&2
  exit 1
}
sha256sum -c SHA256SUMS.txt
# Every release keeps its own checksum file in Downloads.
sums="GlobalBoost-Wallet_${version}_SHA256SUMS.txt"
cp SHA256SUMS.txt "$sums"

uploads=()
while read -r _ f; do uploads+=("$f"); done <SHA256SUMS.txt
uploads+=("$sums")

# Never replace a file that is already published.
for f in "${uploads[@]}"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "$auth" "$api/$f")
  if [ "$code" = 200 ] || [ "$code" = 302 ]; then
    echo "$f is already in Downloads. Delete it there first if you mean to replace it." >&2
    exit 1
  fi
done

for f in "${uploads[@]}"; do
  echo "Uploading $f"
  curl -fsS -X POST -H "$auth" -F "files=@$f" "$api"
done
echo "Published $tag: https://bitbucket.org/$BITBUCKET_REPO_FULL_NAME/downloads/"
