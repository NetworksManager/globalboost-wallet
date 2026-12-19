#!/usr/bin/env bash
# Fetch one tag or commit of a GlobalBoost repository into a directory, for CI jobs
# that cannot use actions/checkout (GitLab CI).
#
# usage: tools/ci/fetch-repo.sh <repo name> <tag or full commit hash> <dir> [url]
#
# Sources, tried in order:
#   1. the URL given, if any (set CORE_REPO_URL or MINER_REPO_URL in GitLab);
#   2. on GitLab CI, a project with the same name next to this one (same group or
#      user): first without credentials, then with the job token. A private project
#      must list this project in its job token allowlist
#      (Settings > CI/CD > Job token permissions);
#   3. github.com/GlobalBoost/<repo name>.
set -euo pipefail
name=$1
ref=$2
dir=$3
url=${4:-}

candidates=()
[ -n "$url" ] && candidates+=("$url")
if [ -n "${CI_SERVER_HOST:-}" ] && [ -n "${CI_PROJECT_NAMESPACE:-}" ]; then
  proto=${CI_SERVER_PROTOCOL:-https}
  candidates+=("$proto://$CI_SERVER_HOST/$CI_PROJECT_NAMESPACE/$name.git")
  if [ -n "${CI_JOB_TOKEN:-}" ]; then
    candidates+=("$proto://gitlab-ci-token:$CI_JOB_TOKEN@$CI_SERVER_HOST/$CI_PROJECT_NAMESPACE/$name.git")
  fi
fi
candidates+=("https://github.com/GlobalBoost/$name.git")

export GIT_TERMINAL_PROMPT=0
g() { git -c credential.helper= -c protocol.version=2 "$@"; }
shown() { sed -E 's#//[^/@]*@#//***@#' <<<"$1"; } # never print the job token

# A tag is fetched as a tag, so Core's version string matches a normal checkout.
if [[ $ref =~ ^[0-9a-f]{40}$ ]]; then spec=$ref; else spec="+refs/tags/$ref:refs/tags/$ref"; fi

for src in "${candidates[@]}"; do
  rm -rf "$dir"
  git init -q "$dir"
  if g -C "$dir" fetch -q --depth 1 "$src" "$spec" 2>/dev/null; then
    git -C "$dir" checkout -q --detach FETCH_HEAD
  # Some servers will not serve a bare commit: take every branch and tag instead.
  elif g -C "$dir" fetch -q --tags "$src" '+refs/heads/*:refs/remotes/src/*' 2>/dev/null &&
    git -C "$dir" rev-parse -q --verify "$ref^{commit}" >/dev/null; then
    git -C "$dir" checkout -q --detach "$ref^{commit}"
  else
    echo "$name: not available from $(shown "$src")"
    continue
  fi
  head=$(git -C "$dir" rev-parse HEAD)
  if [[ $ref =~ ^[0-9a-f]{40}$ ]] && [ "$head" != "$ref" ]; then
    echo "$name: got $head from $(shown "$src"), expected $ref" >&2
    exit 1
  fi
  echo "$name $ref from $(shown "$src") at $head"
  exit 0
done

echo "Could not fetch $name at $ref. On GitLab, import $name next to this project or set its URL variable." >&2
exit 1
