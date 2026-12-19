#!/usr/bin/env bash
# Tests the deployment kit on one machine, without Docker images and without a real name.
#
#   deploy/room-server/test/local.sh
#
# Real here:
#   - every configuration file, written by the same code install.sh uses (lib.sh);
#   - the room server, put together step by step as vendor/mirotalk/Dockerfile does, and
#     started with exactly the environment docker-compose.yml gives its container
#     (read back from "docker compose config");
#   - coturn with the rendered turnserver.conf, and Caddy with the wrapper file and the
#     room server's site beside a copy of the explorer's own Caddyfile;
#   - check.sh, and the browser tests in tools/rooms-e2e run through that web server,
#     including a call that may only use the TCP relay (what a room with Tor on does).
# Stand-ins:
#   - everything listens on 127.0.0.1 with plain HTTP, so no certificate is requested;
#   - the relay is told to accept loopback addresses, which the real configuration refuses
#     (a second step starts the real configuration and checks that it does refuse them);
#   - no Docker container, no systemd, no firewall: install.sh itself does not run here.
#
# Needs: node, npm, docker (only to parse the compose file), caddy, coturn, curl, jq,
#        openssl, a built rooms_cli (cargo build -p bsty-rooms --example rooms_cli) and
#        tools/rooms-e2e installed (npm ci). CHROME names the browser for the call tests.
#        GB_TEST_NODE names another node binary for the room server (the image uses 24).

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KIT="$(dirname "$HERE")"
REPO="$(cd "$KIT/../.." && pwd)"
# shellcheck source=deploy/room-server/lib.sh
. "$KIT/lib.sh"

WORK="${GB_TEST_WORK:-/tmp/gb-rooms-local-test}"
NODE="${GB_TEST_NODE:-$(command -v node)}"
export CHROME="${CHROME:-/usr/bin/google-chrome}"
WEB_PORT=8480
EXPLORER_PORT=8481
BASE="http://localhost:$WEB_PORT"

for tool in npm docker caddy turnserver turnutils_uclient curl jq openssl; do
    command -v "$tool" >/dev/null || die "$tool is needed for this test"
done
[ -x "$REPO/target/debug/examples/rooms_cli" ] || die "build the tool first: cargo build -p bsty-rooms --example rooms_cli"
[ -d "$REPO/tools/rooms-e2e/node_modules" ] || die "install the browser tests first: (cd tools/rooms-e2e && npm ci)"

pids=()
cleanup() {
    for pid in "${pids[@]:-}"; do
        if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; fi
    done
    wait 2>/dev/null || true
}
trap cleanup EXIT

wait_for() { # wait_for <what> <command...>
    local what=$1
    shift
    for _ in $(seq 1 60); do
        "$@" >/dev/null 2>&1 && return 0
        sleep 0.5
    done
    die "timed out waiting for $what"
}
port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

rm -rf "$WORK"
mkdir -p "$WORK/state" "$WORK/srv" "$WORK/etc-caddy"

# ---------------------------------------------------------------------------------------
step "Settings and rendered files (lib.sh, as install.sh uses it)"
# ---------------------------------------------------------------------------------------
STATE_DIR="$WORK/state"
cat >"$STATE_DIR/settings.env" <<SET
ROOMS_DOMAIN=localhost
PUBLIC_IP=127.0.0.1
LISTEN_IP=127.0.0.1
TURN_PORT=3478
TURN_TCP_PORT=8443
TURN_MIN_PORT=49160
TURN_MAX_PORT=49559
TURN_LOGIN_SECONDS=86400
TURN_LOG=off
JWT_KEY=$(openssl rand -hex 32)
API_KEY_SECRET=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
TURN_SECRET=$(openssl rand -hex 32)
SET
export GB_ALLOW_TEST_DOMAIN=1
gb_load_settings "$STATE_DIR/settings.env"
gb_check_settings

# First the files exactly as a server gets them, to look at what must be true of them.
gb_render_all "$KIT" "$STATE_DIR"
grep -q '^denied-peer-ip=127.0.0.0-127.255.255.255$' "$STATE_DIR/turnserver.conf" || die "the real relay configuration does not refuse loopback peers"
! grep -q 'allow-loopback-peers' "$STATE_DIR/turnserver.conf" || die "the real relay configuration allows loopback peers"
grep -q '^log-file=/dev/null$' "$STATE_DIR/turnserver.conf" || die "TURN_LOG=off does not switch the relay log off"
grep -q "^static-auth-secret=$TURN_SECRET\$" "$STATE_DIR/turnserver.conf" || die "the relay does not get the secret"
[ "$(stat -c %a "$STATE_DIR/turnserver.conf")" = 600 ] || die "the rendered relay configuration is readable by others"
cp "$STATE_DIR/turnserver.conf" "$WORK/turnserver.real.conf"
gb_render "$KIT/ordpool/docker-compose.override.yml.template" >"$WORK/docker-compose.override.yml"
say "The files a server gets have the loopback rule, no relay log, and the secret."

# Then the same files with the three stand-ins this machine needs.
export GB_TEST_ALLOW_LOOPBACK=1 GB_TEST_SITE_ADDRESS="http://localhost:$WEB_PORT" ROOMS_UPSTREAM=127.0.0.1:3000 GB_TEST_TURN_LOG="$WORK/turn.log"
gb_render_all "$KIT" "$STATE_DIR"

# ---------------------------------------------------------------------------------------
step "The compose files parse, and say what they should"
# ---------------------------------------------------------------------------------------
docker compose --env-file "$STATE_DIR/settings.env" -f "$KIT/docker-compose.yml" config --format json >"$WORK/compose.json"
jq -e '.services.rooms.ports == null' "$WORK/compose.json" >/dev/null || die "the room server would publish a port"
jq -e '.services.rooms.networks | keys == ["gb-rooms"]' "$WORK/compose.json" >/dev/null || die "the room server is not on the gb-rooms network only"
jq -e '.networks["gb-rooms"].external == true' "$WORK/compose.json" >/dev/null || die "gb-rooms is not an external network"
jq -e '.services.rooms.build.context | endswith("/vendor/mirotalk")' "$WORK/compose.json" >/dev/null || die "the image is not built from vendor/mirotalk"
say "Room server: no published port, only on the shared network, built from vendor/mirotalk."

# The explorer's own compose file is not in this repository. A small file with the parts of
# its "web" service that matter stands in, to see what the override does to it.
cat >"$WORK/docker-compose.yml" <<'YML'
name: ordpool-globalboost
services:
  api:
    image: example/api
  web:
    image: example/web
    depends_on: [api]
    environment:
      SITE_ADDRESS: ${SITE_ADDRESS:-:80}
      API_UPSTREAM: api:3000
    ports: ["80:80", "443:443", "443:443/udp"]
    volumes:
      - caddy_data:/data
      - caddy_config:/config
volumes:
  caddy_data:
  caddy_config:
YML
(cd "$WORK" && docker compose config --format json) >"$WORK/merged.json"
jq -e '.services.web.command == ["caddy","run","--config","/etc/caddy/gb/Caddyfile","--adapter","caddyfile"]' "$WORK/merged.json" >/dev/null || die "override: wrong command"
jq -e '.services.web.networks | keys == ["default","gb-rooms"]' "$WORK/merged.json" >/dev/null || die "override: web must stay on its own network and join gb-rooms"
jq -e --arg dir "$STATE_DIR/caddy" '[.services.web.volumes[] | select(.target=="/etc/caddy/gb")] == [{"type":"bind","source":$dir,"target":"/etc/caddy/gb","read_only":true,"bind":{"create_host_path":true}}] or ([.services.web.volumes[] | select(.target=="/etc/caddy/gb" and .source==$dir and .read_only==true)] | length == 1)' "$WORK/merged.json" >/dev/null || die "override: the site folder is not mounted read-only"
jq -e '[.services.web.volumes[].target] | (index("/data") != null and index("/config") != null)' "$WORK/merged.json" >/dev/null || die "override: the web server lost its certificate storage"
jq -e '.services.web.ports | length == 3' "$WORK/merged.json" >/dev/null || die "override: the web server lost its ports"
jq -e '.services.api.networks | keys == ["default"]' "$WORK/merged.json" >/dev/null || die "override: another service changed"
say "Override: Caddy keeps its ports, storage and network, gains the site folder and the shared network."

# ---------------------------------------------------------------------------------------
step "The room server, put together as its Dockerfile does (node $("$NODE" -v))"
# ---------------------------------------------------------------------------------------
FORK="$REPO/vendor/mirotalk"
mkdir -p "$WORK/image/src"
cp "$FORK"/package*.json "$WORK/image/src/"
cp "$FORK/.env.template" "$WORK/image/src/.env"
(cd "$WORK/image/src" && npm ci --omit=dev --silent)
cp -r "$FORK/app" "$FORK/public" "$WORK/image/src/"
cp "$FORK/app/src/config.template.js" "$WORK/image/src/app/src/config.js"
# The container's environment, as Compose resolved it, and nothing from this shell.
mapfile -t room_env < <(jq -r '.services.rooms.environment | to_entries[] | "\(.key)=\(.value)"' "$WORK/compose.json")
(cd "$WORK/image/src" && exec env -i PATH="$PATH" HOME="$WORK/image" "${room_env[@]}" "$NODE" app/src/server.js) >"$WORK/rooms.log" 2>&1 &
pids+=($!)
wait_for "the room server" curl -fsS http://127.0.0.1:3000/gb/info
mapfile -t health < <(jq -r '.services.rooms.healthcheck.test[1:][]' "$WORK/compose.json")
"${health[0]/node/$NODE}" "${health[@]:1}" || die "the container health check fails against a healthy server"
say "It answers on port 3000, and the container's health check passes."
if grep -q "$TURN_SECRET\|$JWT_KEY\|$API_KEY_SECRET" "$WORK/rooms.log"; then die "a secret is in the room server's log"; fi
say "Its log holds none of the secrets."

# ---------------------------------------------------------------------------------------
step "The relay with the real configuration refuses loopback peers"
# ---------------------------------------------------------------------------------------
turnserver -c "$WORK/turnserver.real.conf" --pidfile="$WORK/turn.pid" >/dev/null 2>&1 &
real_pid=$!
wait_for "the relay" port_open 8443
login="$(gb_test_login)"
out="$(timeout 20 turnutils_uclient -t -y -n 2 -m 1 -p 8443 -u "${login%% *}" -w "${login#* }" 127.0.0.1 2>&1 || true)"
kill "$real_pid" 2>/dev/null || true
wait "$real_pid" 2>/dev/null || true
grep -q 'tot_recv_msgs=4' <<<"$out" && die "the real relay configuration carried packets between loopback addresses"
grep -qi 'error 403\|Forbidden IP' <<<"$out" || { printf '%s\n' "$out" | tail -n 5; die "expected the relay to refuse the loopback peer (403)"; }
say "Every option in the real file is accepted by coturn $(turnserver --version 2>/dev/null | head -n 1), and a loopback peer gets 403."

# ---------------------------------------------------------------------------------------
step "The relay and the web server"
# ---------------------------------------------------------------------------------------
turnserver -c "$STATE_DIR/turnserver.conf" --pidfile="$WORK/turn.pid" >/dev/null 2>&1 &
pids+=($!)
wait_for "the relay" port_open 8443

# Caddy as the explorer's container runs it after the override: the wrapper file, which
# loads the explorer's own Caddyfile and then the sites folder. Only the three absolute
# paths inside the container are changed to folders of this test.
sed -e "s|root \* /srv|root * $WORK/srv|" "$HERE/ordpool-Caddyfile.fixture" >"$WORK/etc-caddy/Caddyfile"
sed -e "s|/etc/caddy/Caddyfile|$WORK/etc-caddy/Caddyfile|" -e "s|/etc/caddy/gb/sites|$STATE_DIR/caddy/sites|" "$STATE_DIR/caddy/Caddyfile" >"$WORK/etc-caddy/gb-Caddyfile"
echo '<!doctype html><title>explorer stand-in</title>' >"$WORK/srv/index.html"
export SITE_ADDRESS=":$EXPLORER_PORT" API_UPSTREAM=127.0.0.1:9 XDG_DATA_HOME="$WORK/caddy-data" XDG_CONFIG_HOME="$WORK/caddy-config"
caddy validate --config "$WORK/etc-caddy/gb-Caddyfile" --adapter caddyfile >"$WORK/caddy-validate.log" 2>&1 || { cat "$WORK/caddy-validate.log"; die "caddy validate failed"; }
caddy run --config "$WORK/etc-caddy/gb-Caddyfile" --adapter caddyfile >"$WORK/caddy.log" 2>&1 &
pids+=($!)
wait_for "the web server" curl -fsS "$BASE/gb/info"
say "Caddy $(caddy version | cut -d' ' -f1) accepted the wrapper file and both sites."

explorer="$(curl -s "http://localhost:$EXPLORER_PORT/")"
grep -q 'explorer stand-in' <<<"$explorer" || die "the explorer's site no longer serves its page"
[ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$EXPLORER_PORT/healthz")" = 502 ] || die "the explorer's API route is not its own any more"
# On the explorer's site, /gb/info is just another page of its single-page app.
grep -q 'explorer stand-in' <<<"$(curl -s "http://localhost:$EXPLORER_PORT/gb/info")" || die "the explorer's site answers for the room server"
say "The explorer's site still serves its page and its API route, and does not answer for the room server."

# The explorer's site logs its requests (its own choice); the room server's site must not.
if grep '/gb/info' "$WORK/caddy.log" | grep -q "localhost:$WEB_PORT"; then
    die "the room server's site writes an access log"
fi
grep -q "localhost:$EXPLORER_PORT" "$WORK/caddy.log" || die "expected the explorer's own access log lines, to know the log was captured"
say "The room server's site writes no access log."

# ---------------------------------------------------------------------------------------
step "check.sh against these parts"
# ---------------------------------------------------------------------------------------
GB_ROOMS_STATE="$STATE_DIR" GB_CHECK_LOCAL=1 GB_CHECK_BASE="$BASE" "$KIT/check.sh"

# ---------------------------------------------------------------------------------------
step "Signaling over WebSocket through the web server"
# ---------------------------------------------------------------------------------------
(cd "$FORK" && "$NODE" -e "
const { io } = require('socket.io-client');
const socket = io('$BASE', { transports: ['websocket'], reconnection: false });
const timer = setTimeout(() => { console.error('no WebSocket connection'); process.exit(1); }, 8000);
socket.on('connect', () => { clearTimeout(timer); console.log('connected over ' + socket.io.engine.transport.name); socket.close(); });
socket.on('connect_error', (e) => { console.error(String(e)); process.exit(1); });
")

# ---------------------------------------------------------------------------------------
step "Browser tests through the web server, with a relay-only call"
# ---------------------------------------------------------------------------------------
: >"$WORK/turn.log.mark"
(cd "$REPO/tools/rooms-e2e" && ROOM_SERVER="$BASE" npm test --silent) | tee "$WORK/e2e.log"
grep -q "ok   with Tor on for both, two people are connected through the room server's TCP relay and no other way" "$WORK/e2e.log" || die "the relay-only call test did not run"
grep -q ' 0 failed' "$WORK/e2e.log" || die "browser tests failed"
if grep -q "$TURN_SECRET" "$WORK/rooms.log" "$WORK/caddy.log"; then die "the relay secret is in a log"; fi

step "All local checks passed"
