#!/bin/sh
# A git credential helper for tools/mirror/push.sh: when git asks for a user name and a
# password, it answers with MIRROR_USER and MIRROR_TOKEN from the environment. It stores
# nothing and prints nothing else.
[ "$1" = get ] || exit 0
printf 'username=%s\npassword=%s\n' "$MIRROR_USER" "$MIRROR_TOKEN"
