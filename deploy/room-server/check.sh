#!/usr/bin/env bash
# Checks a GlobalBoost room server set up by install.sh. Changes nothing.
#
#   sudo ./check.sh
#
# Prints one line per check and ends with the checks that only an outside computer can do.

set -uo pipefail
KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/room-server/lib.sh
. "$KIT/lib.sh"

STATE_DIR="${GB_ROOMS_STATE:-/root/globalboost-rooms}"
ORDPOOL_DIR="${ORDPOOL_DIR:-/root/ordpool-globalboost}"
gb_load_settings "$STATE_DIR/settings.env"
gb_check_settings

# The local test (test/local.sh) points these at its own copies of the parts.
BASE="${GB_CHECK_BASE:-https://$ROOMS_DOMAIN}"
LOCAL="${GB_CHECK_LOCAL:-0}"

failed=0
ok() { printf '  ok    %s\n' "$*"; }
bad() {
    printf '  FAIL  %s\n' "$*"
    failed=$((failed + 1))
}

say "Room server $BASE"

# --- the relay ---------------------------------------------------------------------------
if [ "$LOCAL" != 1 ]; then
    if systemctl is-active --quiet coturn; then ok "the relay (coturn) is running"; else bad "the relay (coturn) is not running: journalctl -u coturn -n 50 --no-pager"; fi
    if gb_is_ours /etc/turnserver.conf && cmp -s "$STATE_DIR/turnserver.conf" /etc/turnserver.conf; then
        ok "the relay uses the configuration install.sh wrote"
    else
        bad "/etc/turnserver.conf is not what install.sh wrote: run install.sh again"
    fi
fi

# A real relayed exchange, with a login made the way the room server makes one: two test
# clients each get a relayed address and send packets to each other through the relay.
relay_test() { # relay_test <label> <port> <extra flag or empty>
    local label=$1 port=$2 flag=${3:-} login user password out totals sent received
    login="$(gb_test_login)"
    user=${login%% *}
    password=${login#* }
    # shellcheck disable=SC2086
    out="$(timeout 40 turnutils_uclient $flag -y -n 10 -m 1 -p "$port" -u "$user" -w "$password" "$PUBLIC_IP" 2>&1)"
    # The last "tot_send_msgs=N, tot_recv_msgs=M" line is the total: everything sent must have arrived.
    totals="$(grep -o 'tot_send_msgs=[0-9]*, tot_recv_msgs=[0-9]*' <<<"$out" | tail -n 1)"
    sent="$(sed -n 's/tot_send_msgs=\([0-9]*\),.*/\1/p' <<<"$totals")"
    received="$(sed -n 's/.*tot_recv_msgs=\([0-9]*\)/\1/p' <<<"$totals")"
    if [ "${sent:-0}" -gt 0 ] && [ "$sent" = "$received" ] && grep -q 'Total lost packets 0 ' <<<"$out"; then
        ok "the relay carries packets: $label"
    else
        bad "the relay did not carry packets: $label"
        printf '%s\n' "$out" | tail -n 4 | sed 's/^/          /'
    fi
}
if command -v turnutils_uclient >/dev/null; then
    relay_test "TCP port $TURN_TCP_PORT (rooms opened with Tor on)" "$TURN_TCP_PORT" -t
    relay_test "TCP port $TURN_PORT" "$TURN_PORT" -t
    relay_test "UDP port $TURN_PORT" "$TURN_PORT" ""
    # And a login made from another secret must not work.
    wrong="$(timeout 20 turnutils_uclient -t -y -n 2 -m 1 -p "$TURN_TCP_PORT" -u "$(($(date +%s) + 600)):gbcheck" -w "bm90IHRoZSBwYXNzd29yZA==" "$PUBLIC_IP" 2>&1)"
    if grep -q 'Cannot complete Allocation' <<<"$wrong"; then ok "the relay refuses a login it did not issue"; else bad "the relay accepted a made-up login"; fi
else
    bad "turnutils_uclient is missing (it comes with the coturn package)"
fi

# --- the room server ----------------------------------------------------------------------
if [ "$LOCAL" != 1 ]; then
    health="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' gb-rooms 2>/dev/null || true)"
    case "$health" in
    "running healthy") ok "the room server container is running and healthy" ;;
    "running starting") ok "the room server container is running (still starting)" ;;
    *) bad "the room server container: \"${health:-not found}\" (docker logs --tail 50 gb-rooms)" ;;
    esac
    ports="$(docker port gb-rooms 2>/dev/null || true)"
    if [ -z "$ports" ]; then ok "the room server publishes no port of its own"; else bad "the room server publishes a port: $ports"; fi
fi

info="$(curl -fsS --max-time 15 "$BASE/gb/info" 2>/dev/null || true)"
if [ -z "$info" ]; then
    bad "$BASE/gb/info does not answer"
else
    if reason="$(gb_info_ok "$info")"; then ok "it is the GlobalBoost room software: no recording, TCP relay offered"; else bad "$BASE/gb/info: $reason"; fi
    case "$info" in *'"lobby_default":true'*) ok "the lobby is on by default" ;; *) bad "the lobby is not on by default" ;; esac
fi

# Signaling is WebSocket only, so ask for the upgrade the way a browser does.
upgrade="$(curl -s -i -N --http1.1 --max-time 6 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H "Sec-WebSocket-Key: $(openssl rand -base64 16)" "$BASE/socket.io/?EIO=4&transport=websocket" 2>/dev/null | head -n 1 || true)"
case "$upgrade" in *" 101 "*) ok "signaling (WebSocket) gets through the web server" ;; *) bad "signaling: the WebSocket upgrade at $BASE/socket.io/ answered \"${upgrade:-nothing}\"" ;; esac

landing="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 15 "$BASE/" || true)"
case "$landing" in "302 "*/newcall) ok "\"/\" goes to the page that starts a room" ;; *) bad "\"/\" answered \"$landing\" instead of going to /newcall" ;; esac

for path in /newcall /join/gb-check-room; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE$path" || true)"
    if [ "$code" = 200 ]; then ok "$path answers"; else bad "$path answered $code"; fi
done

if [ "$LOCAL" != 1 ]; then
    cert_end="$(echo | openssl s_client -servername "$ROOMS_DOMAIN" -connect "$ROOMS_DOMAIN:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
    if [ -n "$cert_end" ]; then ok "certificate valid until $cert_end"; else bad "no certificate could be read from $ROOMS_DOMAIN:443"; fi

    # --- the explorer ---------------------------------------------------------------------
    web_id=""
    [ -d "$ORDPOOL_DIR" ] && web_id="$(cd "$ORDPOOL_DIR" && { docker compose ps -q web 2>/dev/null || true; })"
    site=""
    [ -n "$web_id" ] && site="$(docker exec "$web_id" printenv SITE_ADDRESS 2>/dev/null || true)"
    case "$site" in
    "" | :*) say "  --    the explorer has no public name set (SITE_ADDRESS), not checked" ;;
    *)
        case "$site" in http://* | https://*) url="$site" ;; *) url="https://$site" ;; esac
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$url/" || true)"
        if [ "$code" = 200 ]; then ok "the explorer at $url still answers"; else bad "the explorer at $url answered $code"; fi
        ;;
    esac
fi

say
if [ "$failed" = 0 ]; then say "All checks passed."; else say "$failed check(s) failed."; fi

if [ "$LOCAL" != 1 ]; then
    cat <<OUT

Two checks only a computer outside this server can make (they show whether a firewall
in front of the server lets the relay through). In PowerShell on your own computer:

    Test-NetConnection $ROOMS_DOMAIN -Port $TURN_TCP_PORT
    Test-NetConnection $ROOMS_DOMAIN -Port $TURN_PORT

Both must say  TcpTestSucceeded : True.  If one says False, allow these inbound in the
DigitalOcean Cloud Firewall of this droplet (Networking > Firewalls), if it has one:
    TCP $TURN_PORT, TCP $TURN_TCP_PORT, UDP $TURN_PORT, UDP $TURN_TCP_PORT, UDP $TURN_MIN_PORT-$TURN_MAX_PORT

Then in the wallet: Settings > Video rooms > Room server: https://$ROOMS_DOMAIN
and "Save and check this server".
OUT
fi
[ "$failed" = 0 ]
