#!/usr/bin/env bash
# Takes the GlobalBoost room server off this machine again and gives the explorer's web
# server its original configuration back.
#
#   sudo ./uninstall.sh            stop the room server and the relay, restore the web server
#   sudo ./uninstall.sh --purge    the same, and also delete the state folder with its secrets
#
# The explorer is restarted once (a few seconds). Its data and images are not touched.

set -euo pipefail
KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/room-server/lib.sh
. "$KIT/lib.sh"

STATE_DIR="${GB_ROOMS_STATE:-/root/globalboost-rooms}"
ORDPOOL_DIR="${ORDPOOL_DIR:-/root/ordpool-globalboost}"
OVERRIDE="$ORDPOOL_DIR/docker-compose.override.yml"

if [ "${GB_SKIP_ROOT_CHECK:-}" != 1 ]; then
    [ "$(id -u)" = 0 ] || die "Run this as root."
fi

step "The web server"
if gb_is_ours "$OVERRIDE"; then
    rm -f "$OVERRIDE"
    (cd "$ORDPOOL_DIR" && docker compose up -d --no-deps web)
    say "The explorer's web server runs its own configuration again."
elif [ -e "$OVERRIDE" ]; then
    warn "$OVERRIDE was not written by install.sh: left as it is. Remove the room server's part by hand."
else
    say "Nothing to undo."
fi

step "The room server"
if docker inspect gb-rooms >/dev/null 2>&1; then
    if [ -f "$STATE_DIR/settings.env" ]; then
        (cd "$KIT" && docker compose --env-file "$STATE_DIR/settings.env" down)
    else
        docker rm -f gb-rooms >/dev/null
    fi
    say "Stopped and removed the container."
else
    say "No container."
fi
docker network rm gb-rooms >/dev/null 2>&1 || true

step "The relay"
if gb_is_ours /etc/turnserver.conf; then
    systemctl disable --now coturn >/dev/null 2>&1 || true
    rm -f /etc/turnserver.conf
    say "Stopped coturn and removed its configuration. The package stays installed (apt-get remove coturn)."
else
    say "/etc/turnserver.conf was not written by install.sh: left as it is."
fi
ufw_status=""
command -v ufw >/dev/null && ufw_status="$(ufw status 2>/dev/null || true)"
if grep -q 'gb-rooms' <<<"$ufw_status"; then
    say "ufw still has the relay's rules (comment \"gb-rooms\"). Remove them with: ufw status numbered, then ufw delete <number>."
fi

if [ "${1:-}" = --purge ]; then
    rm -rf "$STATE_DIR"
    say "Deleted $STATE_DIR."
else
    say
    say "Kept $STATE_DIR (settings and secrets). Delete it with: ./uninstall.sh --purge"
fi