#!/usr/bin/env bash
# Copy this repository's main branch and its tags to one other copy of it (a mirror), such
# as the ones on GitLab and Bitbucket. Used by .github/workflows/mirror.yml. It only runs
# git: nothing is built or started.
#
# usage: tools/mirror/push.sh <name> <address of the mirror>
#
# What it does, and never does:
#   * main moves forward only. If the mirror's main already holds everything, nothing is
#     pushed. If it is behind, it is brought up to date.
#   * If the mirror's main holds commits this repository does not have, nothing is changed
#     and the run fails with an explanation, unless MIRROR_REPLACE_MAIN=true. Then the
#     mirror's main is first kept there as the branch before-github-<date>, and only after
#     that is main pointed at this repository's main.
#   * Tags the mirror lacks are added. A tag that already exists there is never changed,
#     even when it points somewhere else (that is reported).
#   * Nothing is ever deleted on the mirror: other branches and tags there stay.
#
# Environment:
#   MIRROR_USER, MIRROR_TOKEN   how to sign in over https. Without a token, an https mirror
#                               is skipped with a notice and the run succeeds.
#   MIRROR_REPLACE_MAIN         "true" for the one-time replacement described above
#   MIRROR_PUSH_OPTION          a push option for the mirror, such as ci.skip on GitLab, which
#                               keeps a push from starting a pipeline there
#   MIRROR_TAG_PIPELINES_IF     a file path. A tag whose commit holds this file is pushed
#                               without the push option, so the mirror's pipeline for that
#                               tag can start. Every branch, and every other tag, is pushed
#                               with the option. (Older commits carry pipeline files that
#                               must not run on the mirror's runners.)
#   MIRROR_SOURCE               what to copy as main (default: refs/remotes/origin/main)
set -euo pipefail

name=${1:?usage: tools/mirror/push.sh <name> <address of the mirror>}
url=${2:?usage: tools/mirror/push.sh <name> <address of the mirror>}
source_ref=${MIRROR_SOURCE:-refs/remotes/origin/main}
replace=${MIRROR_REPLACE_MAIN:-false}

say() { echo "$name: $*"; }
note() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::notice::$name: $*"; else say "$*"; fi; }
warn() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::warning::$name: $*"; else say "$*"; fi; }
die() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error::$name: $*"; else say "$*" >&2; fi
  exit 1
}

if [[ $url == https://* ]] && [ -z "${MIRROR_TOKEN:-}" ]; then
  note "not copied. No access token is set for this mirror (docs/MIRRORS.md says how to add one)."
  exit 0
fi

# The token is handed to git when it asks (tools/mirror/credentials.sh), so it is never part
# of a command or an address. git must not stop to ask a person for one.
export GIT_TERMINAL_PROMPT=0
helper=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/credentials.sh
git_mirror() {
  if [ -n "${MIRROR_TOKEN:-}" ]; then
    git -c credential.helper= -c "credential.helper=!'$helper'" "$@"
  else
    git "$@"
  fi
}
push() {
  if [ -n "${MIRROR_PUSH_OPTION:-}" ]; then
    git_mirror push --push-option="$MIRROR_PUSH_OPTION" "$@"
  else
    git_mirror push "$@"
  fi
}
# Whether the mirror's pipeline may start for this tag: only when its commit holds the file
# named in MIRROR_TAG_PIPELINES_IF.
pipeline_may_start() { # tag's object id
  [ -n "${MIRROR_TAG_PIPELINES_IF:-}" ] && git cat-file -e "$1^{commit}:$MIRROR_TAG_PIPELINES_IF" 2>/dev/null
}

ours=$(git rev-parse --verify --quiet "$source_ref^{commit}") || die "this checkout has no $source_ref to copy."
refs=$(git_mirror ls-remote "$url") || die "could not read the mirror at $url. Check the address and that the token may write to it."
theirs=$(awk '$2 == "refs/heads/main" { print $1 }' <<<"$refs")

# --- main ---------------------------------------------------------------------------------
if [ -z "$theirs" ]; then
  push "$url" "$ours:refs/heads/main"
  note "main created at ${ours:0:7}."
elif [ "$theirs" = "$ours" ]; then
  say "main is already at ${ours:0:7}."
elif git cat-file -e "$theirs^{commit}" 2>/dev/null && git merge-base --is-ancestor "$theirs" "$ours"; then
  push "$url" "$ours:refs/heads/main"
  note "main moved forward from ${theirs:0:7} to ${ours:0:7}."
elif [ "$replace" != true ]; then
  die "main there (${theirs:0:7}) holds commits this repository does not have, so nothing was changed. To keep them there as a branch and point main at this repository's main, run this workflow by hand once with \"replace main\" ticked (docs/MIRRORS.md)."
else
  # Keep what is there under another name first. The fetch brings those commits here so
  # that the new branch can point at them.
  git_mirror fetch --quiet "$url" refs/heads/main
  [ "$(git rev-parse FETCH_HEAD)" = "$theirs" ] || die "main there changed while this was running. Nothing was changed. Run it again."
  keep="before-github-$(date -u +%Y-%m-%d)"
  if grep -q "refs/heads/$keep\$" <<<"$refs"; then keep="$keep-$(date -u +%H%M%S)"; fi
  push "$url" "$theirs:refs/heads/$keep"
  # Only if main there is still the commit that was just kept.
  push --force-with-lease="refs/heads/main:$theirs" "$url" "$ours:refs/heads/main"
  note "main replaced: it was ${theirs:0:7} (kept there as the branch $keep) and is now ${ours:0:7}."
fi

# --- tags ---------------------------------------------------------------------------------
added=0
while read -r id ref; do
  [ -n "$ref" ] || continue
  there=$(awk -v r="$ref" '$2 == r { print $1 }' <<<"$refs")
  if [ -z "$there" ]; then
    if pipeline_may_start "$id"; then
      git_mirror push "$url" "$ref:$ref"
    else
      push "$url" "$ref:$ref"
    fi
    added=$((added + 1))
  elif [ "$there" != "$id" ]; then
    warn "the tag ${ref#refs/tags/} already exists there and points somewhere else. It was left as it is."
  fi
done < <(git for-each-ref --format='%(objectname) %(refname)' refs/tags)
if [ "$added" -gt 0 ]; then note "$added tag(s) added."; else say "no new tags."; fi
