#!/usr/bin/env bash
# Walks install.sh and uninstall.sh through their decisions with stand-ins for the
# programs that change a machine (docker, systemctl, apt-get, install, curl, ip, getent).
#
#   deploy/room-server/test/install-flow.sh
#
# This does not show that Docker, coturn or Caddy work (test/local.sh covers what can be
# covered of that). It shows what install.sh does and in which order, and above all what
# it leaves alone when something is wrong: on a server, the explorer is live.
#
# Each case runs the real install.sh. The stand-ins write every call to a log, and answer
# as the case tells them to through FAKE_* variables.

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KIT="$(dirname "$HERE")"
ROOT="$(mktemp -d /tmp/gb-install-flow.XXXXXX)"
trap 'rm -rf "$ROOT"' EXIT
BIN="$ROOT/bin"
mkdir -p "$BIN"

IP=203.0.113.10
DOMAIN=rooms.example.org
INFO='{"fork":"globalboost-private-rooms","fork_version":1,"recording":false,"capture":false,"analytics":false,"lobby_default":true,"relay_tcp":true,"relay_udp":true}'

stub() { # stub <name>   (body on stdin)
    {
        printf '#!/usr/bin/env bash\n'
        # shellcheck disable=SC2016
        printf 'printf "%%s %%s\\n" "%s" "$*" >>"$FAKE_LOG"\n' "$1"
        cat
    } >"$BIN/$1"
    chmod +x "$BIN/$1"
}

stub docker <<'EOF'
case "$*" in
"compose version") exit 0 ;;
"compose ps -q web") [ "${FAKE_WEB_DOWN:-}" = 1 ] || echo webid123 ;;
"compose run --rm --no-deps -T web caddy validate"*) [ "${FAKE_VALIDATE_FAIL:-}" = 1 ] && { echo "Error: adapting config: bad"; exit 1; }; exit 0 ;;
"compose up -d --no-deps web") echo applied >>"$FAKE_STATE/web-restarts"; exit 0 ;;
"compose exec -T web caddy reload"*) exit 0 ;;
"compose logs"*) echo "web-1 | (log lines)"; exit 0 ;;
"compose --env-file "*" up -d --build") exit 0 ;;
"compose --env-file "*" down") exit 0 ;;
"network inspect gb-rooms") [ -f "$FAKE_STATE/network" ] ;;
"network create gb-rooms") touch "$FAKE_STATE/network" ;;
"network rm gb-rooms") rm -f "$FAKE_STATE/network" ;;
"inspect gb-rooms") exit 0 ;;
"exec gb-rooms node -e"*) [ "${FAKE_ROOMS_DOWN:-}" = 1 ] && exit 1; echo "${FAKE_INFO}" ;;
"exec webid123 printenv SITE_ADDRESS") echo "${FAKE_SITE-explorer.example.org}" ;;
*) echo "unexpected docker call: $*" >&2; exit 97 ;;
esac
EOF
stub systemctl <<'EOF'
exit 0
EOF
stub apt-get <<'EOF'
exit 0
EOF
stub install <<'EOF'
# install -o root -g turnserver -m 640 <source> /etc/turnserver.conf  ->  a file of this test
cp "${@: -2:1}" "$FAKE_STATE/etc-turnserver.conf"
EOF
stub sleep <<'EOF'
exit 0
EOF
stub ip <<'EOF'
case "$*" in
"-4 -o addr show") echo "2: eth0    inet ${FAKE_IP}/20 brd 203.0.113.255 scope global eth0" ;;
*) exit 1 ;;
esac
EOF
stub getent <<'EOF'
[ -n "${FAKE_DNS:-}" ] && echo "${FAKE_DNS} STREAM $3"
exit 0
EOF
stub curl <<'EOF'
url="${*: -1}"
case "$url" in
http://169.254.169.254/*) printf '%s' "${FAKE_IP}" ;;
https://explorer.example.org/)
    # 200 until the web server is restarted with the new site in this run, then what the case says.
    restarts=0
    [ -f "$FAKE_STATE/web-restarts" ] && restarts="$(wc -l <"$FAKE_STATE/web-restarts")"
    if [ "$restarts" -gt "${FAKE_RESTARTS_BASE:-0}" ] && [ -f "$FAKE_OVERRIDE" ]; then printf '%s' "${FAKE_EXPLORER_AFTER:-200}"; else printf '200'; fi ;;
"https://rooms.example.org/gb/info") [ "${FAKE_SITE_DOWN:-}" = 1 ] && exit 22; printf '%s' "${FAKE_INFO}" ;;
*) echo "unexpected curl call: $url" >&2; exit 97 ;;
esac
EOF

cases=0
failures=0
pass() { printf '  ok    %s\n' "$*"; }
fail() {
    printf '  FAIL  %s\n' "$*"
    failures=$((failures + 1))
}
expect() { # expect <description> <command...>
    local what=$1
    shift
    if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi
}
refute() {
    local what=$1
    shift
    if "$@" >/dev/null 2>&1; then fail "$what"; else pass "$what"; fi
}

# new_machine: a fresh state folder and a fresh explorer folder.
new_machine() {
    cases=$((cases + 1))
    M="$ROOT/case$cases"
    mkdir -p "$M/state-fake" "$M/ordpool"
    printf 'name: ordpool-globalboost\nservices:\n  web:\n    image: example/web\n' >"$M/ordpool/docker-compose.yml"
    export FAKE_LOG="$M/calls.log" FAKE_STATE="$M/state-fake" FAKE_OVERRIDE="$M/ordpool/docker-compose.override.yml"
    export FAKE_IP="$IP" FAKE_DNS="$IP" FAKE_INFO="$INFO"
    unset FAKE_VALIDATE_FAIL FAKE_EXPLORER_AFTER FAKE_SITE_DOWN FAKE_ROOMS_DOWN FAKE_WEB_DOWN FAKE_SITE FAKE_RESTARTS_BASE
    : >"$FAKE_LOG"
}
run() { # run <script> [args...]  -> sets STATUS and OUT
    local script=$1
    shift
    set +e
    OUT="$(PATH="$BIN:$PATH" GB_SKIP_ROOT_CHECK=1 GB_ROOMS_STATE="$M/rooms-state" ORDPOOL_DIR="$M/ordpool" "$KIT/$script" "$@" 2>&1)"
    STATUS=$?
    set -e
}
called() { grep -q -- "$1" "$FAKE_LOG"; }
line_of() { grep -n -- "$1" "$FAKE_LOG" | head -n 1 | cut -d: -f1; }
before() { [ "$(line_of "$1")" -lt "$(line_of "$2")" ]; }

echo "1. A first run on a healthy machine"
new_machine
run install.sh "$DOMAIN"
expect "it finishes" test "$STATUS" = 0
expect "settings.env is written, for root only" test "$(stat -c %a "$M/rooms-state/settings.env")" = 600
expect "the state folder is for root only" test "$(stat -c %a "$M/rooms-state")" = 700
expect "with four different secrets of 64 hex digits" test "$(grep -E '^(JWT_KEY|API_KEY_SECRET|SESSION_SECRET|TURN_SECRET)=[0-9a-f]{64}$' "$M/rooms-state/settings.env" | cut -d= -f2 | sort -u | wc -l)" = 4
expect "the name and the address found on the machine are in it" grep -q "^ROOMS_DOMAIN=$DOMAIN\$" "$M/rooms-state/settings.env"
expect "the relay gets its configuration" grep -q "^realm=$DOMAIN\$" "$FAKE_STATE/etc-turnserver.conf"
expect "the relay is started before the room server is built" before "systemctl restart coturn" "up -d --build"
expect "the room server is built before the web server is touched" before "up -d --build" "caddy validate"
expect "the new web server configuration is checked before it is used" before "caddy validate" "compose up -d --no-deps web"
expect "the override file is in place and marked" test "$(head -n 1 "$FAKE_OVERRIDE")" = "# gb-rooms-managed"
expect "it mounts this machine's state folder" grep -q "$M/rooms-state/caddy:/etc/caddy/gb:ro" "$FAKE_OVERRIDE"
expect "the site file names the room server" grep -q "^$DOMAIN {" "$M/rooms-state/caddy/sites/rooms.caddy"
expect "the web server was restarted once" test "$(wc -l <"$FAKE_STATE/web-restarts")" = 1
expect "it says what is left to do by hand" grep -q "Settings > Video rooms > Room server: https://$DOMAIN" <<<"$OUT"
refute "no secret is printed" grep -qE '[0-9a-f]{64}' <<<"$OUT"
secrets_before="$(grep -E 'KEY|SECRET' "$M/rooms-state/settings.env")"

echo "2. Running it again"
: >"$FAKE_LOG"
run install.sh
expect "it finishes" test "$STATUS" = 0
expect "the secrets are the same as before" test "$(grep -E 'KEY|SECRET' "$M/rooms-state/settings.env")" = "$secrets_before"
expect "no leftover copy of the override file" test ! -e "$FAKE_OVERRIDE.previous"
run install.sh other.example.org
expect "a different name on a later run is refused" test "$STATUS" != 0
expect "and it says how to change the name" grep -q "already set up as $DOMAIN" <<<"$OUT"

echo "3. Uninstalling"
: >"$FAKE_LOG"
run uninstall.sh
expect "it finishes" test "$STATUS" = 0
expect "the override file is gone" test ! -e "$FAKE_OVERRIDE"
expect "the web server is restarted with its own configuration" called "compose up -d --no-deps web"
expect "the room server is taken down" called "down"
expect "settings are kept without --purge" test -f "$M/rooms-state/settings.env"
run uninstall.sh --purge
expect "--purge deletes the state folder" test ! -e "$M/rooms-state"

echo "4. The name does not point at this machine yet"
new_machine
export FAKE_DNS=198.51.100.7
run install.sh "$DOMAIN"
expect "it stops" test "$STATUS" != 0
expect "and says which record to add" grep -q "Add an A record for $DOMAIN with the value $IP" <<<"$OUT"
refute "the relay is not touched" called "systemctl restart coturn"
refute "nothing is built" called "up -d --build"
refute "the web server is not touched" called "caddy validate"
expect "no override file" test ! -e "$FAKE_OVERRIDE"
export FAKE_DNS=""
run install.sh
expect "a name that resolves to nothing stops it too" test "$STATUS" != 0

echo "5. The explorer already has an override file of its own"
new_machine
printf 'services:\n  web:\n    environment:\n      X: "1"\n' >"$FAKE_OVERRIDE"
run install.sh "$DOMAIN"
expect "it stops" test "$STATUS" != 0
expect "the file is unchanged" grep -q 'X: "1"' "$FAKE_OVERRIDE"
expect "nothing at all was written or started" test ! -e "$M/rooms-state"
refute "no docker command beyond the version check" called "up -d"
run uninstall.sh
expect "uninstall leaves that file alone too" grep -q 'X: "1"' "$FAKE_OVERRIDE"

echo "6. The explorer's web server is not running"
new_machine
export FAKE_WEB_DOWN=1
run install.sh "$DOMAIN"
expect "it stops before changing anything" test "$STATUS" != 0 -a ! -e "$M/rooms-state"

echo "7. The room server does not come up"
new_machine
export FAKE_ROOMS_DOWN=1
run install.sh "$DOMAIN"
expect "it stops" test "$STATUS" != 0
refute "the web server is not touched" called "caddy validate"
expect "no override file" test ! -e "$FAKE_OVERRIDE"

echo "8. The room server is not the no-recording build"
new_machine
export FAKE_INFO='{"fork":"globalboost-private-rooms","recording":true,"relay_tcp":true}'
run install.sh "$DOMAIN"
expect "it stops" test "$STATUS" != 0
expect "and says why" grep -q "recording is not reported off" <<<"$OUT"
refute "the web server is not touched" called "caddy validate"

echo "9. The new web server configuration is not valid"
new_machine
export FAKE_VALIDATE_FAIL=1
run install.sh "$DOMAIN"
expect "it stops" test "$STATUS" != 0
expect "the override file is removed again" test ! -e "$FAKE_OVERRIDE"
refute "the web server was never restarted" test -e "$FAKE_STATE/web-restarts"
expect "it says the explorer was not touched" grep -q "The explorer was not touched" <<<"$OUT"

echo "10. The explorer stops answering after the change"
new_machine
export FAKE_EXPLORER_AFTER=502
run install.sh "$DOMAIN"
expect "it stops" test "$STATUS" != 0
expect "the override file is removed again" test ! -e "$FAKE_OVERRIDE"
expect "the web server was restarted twice: with the change, and back" test "$(wc -l <"$FAKE_STATE/web-restarts")" = 2
expect "it says the change was undone" grep -q "so the change was undone" <<<"$OUT"

echo "11. The certificate for the new name does not arrive"
new_machine
export FAKE_SITE_DOWN=1
run install.sh "$DOMAIN"
expect "it stops with an explanation" grep -q "does not answer yet" <<<"$OUT"
expect "it ends as not done" test "$STATUS" != 0
expect "the explorer was fine, so the new site stays in place" test -f "$FAKE_OVERRIDE"
expect "the web server was restarted once" test "$(wc -l <"$FAKE_STATE/web-restarts")" = 1

echo "12. A run that fails after an earlier good one puts the earlier override back"
new_machine
run install.sh "$DOMAIN"
cp "$FAKE_OVERRIDE" "$M/good-override"
# The second run mounts another folder, so the override file it writes differs.
export FAKE_EXPLORER_AFTER=502 FAKE_RESTARTS_BASE=1
set +e
OUT="$(PATH="$BIN:$PATH" GB_SKIP_ROOT_CHECK=1 GB_ROOMS_STATE="$M/rooms-state-2" ORDPOOL_DIR="$M/ordpool" "$KIT/install.sh" "$DOMAIN" 2>&1)"
STATUS=$?
set -e
expect "it stops" test "$STATUS" != 0
expect "it says the change was undone" grep -q "so the change was undone" <<<"$OUT"
expect "the earlier override file is back, unchanged" cmp -s "$FAKE_OVERRIDE" "$M/good-override"
refute "and it is not the one the failed run wrote" grep -q "rooms-state-2" "$FAKE_OVERRIDE"
expect "no leftover copy" test ! -e "$FAKE_OVERRIDE.previous"

echo "12b. The explorer was already not answering before the change"
new_machine
run install.sh "$DOMAIN"
: >"$FAKE_LOG"
sed -i 's|https://explorer.example.org/)|https://explorer.example.org/) printf 503; exit 0 ;; https://never.example/)|' "$BIN/curl"
run install.sh
sed -i 's|https://explorer.example.org/) printf 503; exit 0 ;; https://never.example/)|https://explorer.example.org/)|' "$BIN/curl"
expect "it goes on, and warns that it cannot judge the explorer" grep -q "cannot tell whether" <<<"$OUT"

echo "13. A settings file copied from the example gets its secrets filled in"
new_machine
mkdir -p "$M/rooms-state"
sed -e "s/^ROOMS_DOMAIN=.*/ROOMS_DOMAIN=$DOMAIN/" -e "s/^PUBLIC_IP=.*/PUBLIC_IP=$IP/" -e "s/^LISTEN_IP=.*/LISTEN_IP=$IP/" "$KIT/settings.env.example" >"$M/rooms-state/settings.env"
run install.sh
expect "it finishes" test "$STATUS" = 0
expect "four secrets were made" test "$(grep -cE '^(JWT_KEY|API_KEY_SECRET|SESSION_SECRET|TURN_SECRET)=[0-9a-f]{64}$' "$M/rooms-state/settings.env")" = 4
expect "the file is for root only" test "$(stat -c %a "$M/rooms-state/settings.env")" = 600

echo "14. Settings that are not what they should be"
new_machine
run install.sh "https://Rooms.Example.org/"
expect "a name with https:// or capitals is refused" test "$STATUS" != 0 -a ! -e "$M/rooms-state/settings.env"
new_machine
run install.sh "$DOMAIN"
sed -i 's/^TURN_TCP_PORT=.*/TURN_TCP_PORT=3478/' "$M/rooms-state/settings.env"
: >"$FAKE_LOG"
run install.sh
expect "the same port twice is refused" grep -q "TURN_PORT and TURN_TCP_PORT must differ" <<<"$OUT"
sed -i 's/^TURN_TCP_PORT=.*/TURN_TCP_PORT=8443; touch \/tmp\/gb-injected/' "$M/rooms-state/settings.env"
rm -f /tmp/gb-injected
run install.sh
expect "a value that is not a port is refused" test "$STATUS" != 0
expect "and is never run as a command" test ! -e /tmp/gb-injected
refute "nothing was restarted with bad settings" called "systemctl restart coturn"

echo
if [ "$failures" = 0 ]; then echo "All install-flow checks passed."; else echo "$failures install-flow check(s) failed."; fi
[ "$failures" = 0 ]