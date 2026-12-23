#!/usr/bin/env bash
# Tests tools/mirror/push.sh against throwaway repositories on this computer. Nothing is
# sent anywhere. Run from anywhere: bash tools/mirror/test/push.sh
set -euo pipefail

tool=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/push.sh
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
pass=0
unset GITHUB_ACTIONS MIRROR_USER MIRROR_TOKEN MIRROR_REPLACE_MAIN MIRROR_PUSH_OPTION MIRROR_SOURCE MIRROR_TAG_PIPELINES_IF
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.org GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.org

ok() {
  pass=$((pass + 1))
  echo "ok   $1"
}
fail() {
  echo "FAIL $1"
  [ -z "${2:-}" ] || echo "     $2"
  exit 1
}
commit() { # repository message -> prints the new commit
  git -C "$1" commit -q --allow-empty -m "$2"
  git -C "$1" rev-parse HEAD
}
tip() { git -C "$1" rev-parse --verify --quiet "$2" || true; }
# The repository being copied, seen the way the workflow sees it: main is origin/main.
mirror() { (cd "$t/work" && MIRROR_SOURCE=refs/heads/main bash "$tool" "$@" 2>&1); }

git init -q -b main "$t/work"
first=$(commit "$t/work" one)
second=$(commit "$t/work" two)
git -C "$t/work" tag v1 "$first"

# --- a new, empty mirror ------------------------------------------------------------------
git init -q --bare -b main "$t/empty.git"
out=$(mirror Empty "$t/empty.git")
{ [ "$(tip "$t/empty.git" refs/heads/main)" = "$second" ] && [ "$(tip "$t/empty.git" refs/tags/v1)" = "$first" ]; } ||
  fail "an empty mirror" "$out"
ok "an empty mirror gets main and the tags"

out=$(mirror Empty "$t/empty.git")
{ grep -q "already at" <<<"$out" && grep -q "no new tags" <<<"$out"; } || fail "run again" "$out"
ok "running again changes nothing"

# --- a mirror that is behind ----------------------------------------------------------------
third=$(commit "$t/work" three)
git -C "$t/work" tag -a v2 -m "version 2" "$third"
git -C "$t/empty.git" update-ref refs/heads/other "$first"
git -C "$t/empty.git" tag only-there "$first"
out=$(mirror Empty "$t/empty.git")
{ [ "$(tip "$t/empty.git" refs/heads/main)" = "$third" ] && grep -q "moved forward" <<<"$out"; } || fail "behind" "$out"
[ "$(tip "$t/empty.git" refs/tags/v2)" = "$(tip "$t/work" refs/tags/v2)" ] || fail "an annotated tag is copied as it is" "$out"
ok "a mirror that is behind is brought up to date, with new tags"
{ [ "$(tip "$t/empty.git" refs/heads/other)" = "$first" ] && [ "$(tip "$t/empty.git" refs/tags/only-there)" = "$first" ]; } ||
  fail "nothing deleted" "a branch or tag that exists only on the mirror is gone"
ok "branches and tags that exist only on the mirror stay"

# --- a tag that already exists there with another target is never changed --------------------
git -C "$t/empty.git" tag -f v1 "$second" >/dev/null
out=$(mirror Empty "$t/empty.git")
{ [ "$(tip "$t/empty.git" refs/tags/v1)" = "$second" ] && grep -q "v1 already exists there and points somewhere else" <<<"$out"; } ||
  fail "a different tag" "$out"
ok "a tag that points somewhere else on the mirror is left alone and reported"

# --- a mirror whose main holds other commits --------------------------------------------------
git clone -q "$t/work" "$t/elsewhere"
git -C "$t/elsewhere" reset -q --hard "$first"
theirs=$(commit "$t/elsewhere" "made on the mirror")
git init -q --bare -b main "$t/diverged.git"
git -C "$t/elsewhere" push -q "$t/diverged.git" main
if out=$(mirror Diverged "$t/diverged.git"); then fail "diverged" "it was accepted: $out"; fi
{ grep -q "holds commits this repository does not have, so nothing was changed" <<<"$out" &&
  [ "$(tip "$t/diverged.git" refs/heads/main)" = "$theirs" ] &&
  [ -z "$(git -C "$t/diverged.git" for-each-ref refs/tags)" ]; } || fail "diverged" "$out"
ok "a mirror whose main holds other commits is not touched, and the run fails saying why"

out=$(MIRROR_REPLACE_MAIN=true mirror Diverged "$t/diverged.git")
kept=$(git -C "$t/diverged.git" for-each-ref --format='%(refname:short)' 'refs/heads/before-github-*')
{ [ "$(tip "$t/diverged.git" refs/heads/main)" = "$third" ] && [ -n "$kept" ] &&
  [ "$(tip "$t/diverged.git" "refs/heads/$kept")" = "$theirs" ] && grep -q "kept there as the branch $kept" <<<"$out"; } ||
  fail "replace" "$out"
git -C "$t/diverged.git" cat-file -e "$theirs^{commit}" || fail "replace" "the old commits are gone"
ok "with replace: the old main is kept as $kept, then main is replaced"

# A second replacement on the same day gets its own branch name; the first is not overwritten.
git -C "$t/elsewhere" push -q -f "$t/diverged.git" main
out=$(MIRROR_REPLACE_MAIN=true mirror Diverged "$t/diverged.git")
[ "$(git -C "$t/diverged.git" for-each-ref 'refs/heads/before-github-*' | wc -l)" -eq 2 ] || fail "replace twice" "$out"
ok "replacing twice on one day keeps both old mains"

# Replace is only used when needed: a mirror that is merely behind just moves forward.
git init -q --bare -b main "$t/behind.git"
git -C "$t/work" push -q "$t/behind.git" "$first:refs/heads/main"
out=$(MIRROR_REPLACE_MAIN=true mirror Behind "$t/behind.git")
{ grep -q "moved forward" <<<"$out" && [ -z "$(git -C "$t/behind.git" for-each-ref 'refs/heads/before-github-*')" ]; } ||
  fail "replace not needed" "$out"
ok "with replace on a mirror that is only behind: it moves forward and nothing is renamed"

# --- push option (GitLab's ci.skip) ------------------------------------------------------------
# The hook writes, for every branch or tag it receives, how many push options came with it.
options_mirror() { # folder
  git init -q --bare -b main "$1"
  git -C "$1" config receive.advertisePushOptions true
  mkdir -p "$1/hooks"
  # shellcheck disable=SC2016
  printf '#!/bin/sh\nwhile read -r _ _ ref; do echo "$ref ${GIT_PUSH_OPTION_COUNT:-0} ${GIT_PUSH_OPTION_0:-none}"; done >> "%s.seen"\n' "$1" >"$1/hooks/pre-receive"
  chmod +x "$1/hooks/pre-receive"
}
options_mirror "$t/options.git"
MIRROR_PUSH_OPTION=ci.skip mirror Options "$t/options.git" >/dev/null
{ grep -qx "refs/heads/main 1 ci.skip" "$t/options.git.seen" && grep -qx "refs/tags/v1 1 ci.skip" "$t/options.git.seen" &&
  ! grep -qv " 1 ci.skip$" "$t/options.git.seen"; } || fail "push option" "$(cat "$t/options.git.seen" 2>/dev/null)"
ok "the push option is sent with every push (main and each tag)"

# A tag may start the mirror's pipeline only when its commit holds the named file.
echo "builds installers" >"$t/work/pipeline-file"
git -C "$t/work" add pipeline-file
git -C "$t/work" commit -q -m "add the pipeline file"
git -C "$t/work" tag v3
git -C "$t/work" tag -a v4 -m "a release with notes"
options_mirror "$t/tags.git"
MIRROR_PUSH_OPTION=ci.skip MIRROR_TAG_PIPELINES_IF=pipeline-file mirror Tags "$t/tags.git" >/dev/null
{ grep -qx "refs/heads/main 1 ci.skip" "$t/tags.git.seen" && grep -qx "refs/tags/v1 1 ci.skip" "$t/tags.git.seen" &&
  grep -qx "refs/tags/v3 0 none" "$t/tags.git.seen" && grep -qx "refs/tags/v4 0 none" "$t/tags.git.seen"; } ||
  fail "tags that may start a pipeline" "$(cat "$t/tags.git.seen" 2>/dev/null)"
ok "a tag whose commit holds the named file is pushed without the option; main and older tags keep it"

git -C "$t/work" checkout -q -b diverged "$first"
commit "$t/work" "only here" >/dev/null
git -C "$t/work" checkout -q main
git -C "$t/tags.git" update-ref refs/heads/main "$(tip "$t/work" refs/heads/diverged)" 2>/dev/null ||
  git -C "$t/work" push -q "$t/tags.git" +diverged:main
: >"$t/tags.git.seen"
MIRROR_PUSH_OPTION=ci.skip MIRROR_TAG_PIPELINES_IF=pipeline-file MIRROR_REPLACE_MAIN=true mirror Tags "$t/tags.git" >/dev/null
{ [ "$(wc -l <"$t/tags.git.seen")" -eq 2 ] && ! grep -qv " 1 ci.skip$" "$t/tags.git.seen" &&
  grep -q "^refs/heads/before-github-" "$t/tags.git.seen"; } || fail "replace with the push option" "$(cat "$t/tags.git.seen" 2>/dev/null)"
ok "with replace: the kept branch and the new main are both pushed with the option"

# --- no token ------------------------------------------------------------------------------------
out=$(mirror NoToken "https://example.invalid/group/project.git")
grep -q "not copied. No access token is set" <<<"$out" || fail "no token" "$out"
ok "an https mirror without a token is skipped, and the run succeeds"

# --- the token is handed to git only when it asks ---------------------------------------------------
helper=$(dirname "$tool")/credentials.sh
answer=$(printf 'protocol=https\nhost=gitlab.com\n\n' |
  MIRROR_USER=oauth2 MIRROR_TOKEN=s3cret-value git -c credential.helper= -c "credential.helper=!'$helper'" credential fill)
{ grep -qx 'username=oauth2' <<<"$answer" && grep -qx 'password=s3cret-value' <<<"$answer"; } || fail "credentials" "$answer"
ok "git gets the user name and the token from the helper when it asks"
[ -z "$(MIRROR_USER=u MIRROR_TOKEN=t sh "$helper" store)$(MIRROR_USER=u MIRROR_TOKEN=t sh "$helper" erase)" ] || fail "credentials" "the helper answered a request to store or erase"
ok "the helper stores nothing"

# With a token set the same commands run through the helper; the output never holds the token.
git init -q --bare -b main "$t/withtoken.git"
out=$(MIRROR_USER=oauth2 MIRROR_TOKEN=s3cret-value mirror WithToken "$t/withtoken.git")
{ [ "$(tip "$t/withtoken.git" refs/heads/main)" = "$(tip "$t/work" refs/heads/main)" ] && ! grep -q "s3cret-value" <<<"$out"; } || fail "with a token" "$out"
if grep -nE 'https://[^"]*\$\{?MIRROR_TOKEN|(echo|say|note|warn|die)[^|]*\$\{?MIRROR_TOKEN' "$tool"; then
  fail "token" "the token is written into an address or a message"
fi
ok "the token is never put in an address or printed"

echo
echo "All $pass checks passed."
