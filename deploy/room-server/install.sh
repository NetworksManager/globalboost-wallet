#!/usr/bin/env bash
# Puts a GlobalBoost room server on a machine that already runs the ordpool explorer.
#
#   sudo ./install.sh rooms.example.org     first run: the public name of the room server
#   sudo ./install.sh                       later runs: apply settings.env again, rebuild
#
# What it does, in this order, stopping at the first thing that is not right:
#   1. checks the machine (Docker, the explorer's folder, DNS for the name);
#   2. writes settings.env with new secrets (first run only) in the state folder;
#   3. installs the relay (coturn, from Ubuntu's packages) and starts it;
#   4. builds and starts the room server in Docker, with no published port;
#   5. tells the explorer's web server (Caddy) about the new site, checks the new
#      configuration before using it, and puts the old one back if the explorer or the
#      room server does not answer afterwards.
#
# Safe to run again. Nothing here needs a password or a token, and nothing is sent anywhere
# except package and image downloads and one request to Let's Encrypt (made by Caddy).
#
# Options (environment):
#   GB_ROOMS_STATE   state folder                      (default /root/globalboost-rooms)
#   ORDPOOL_DIR      the explorer's compose folder     (default /root/ordpool-globalboost)
#   GB_SKIP_DNS=1    do not check that the name points at this machine
#   GB_SKIP_FIREWALL=1  do not add ufw rules
#   GB_SKIP_ROOT_CHECK=1  skip the root check (only for tests)

set -euo pipefail
KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/room-server/lib.sh
. "$KIT/lib.sh"

STATE_DIR="${GB_ROOMS_STATE:-/root/globalboost-rooms}"
ORDPOOL_DIR="${ORDPOOL_DIR:-/root/ordpool-globalboost}"
SETTINGS="$STATE_DIR/settings.env"
OVERRIDE="$ORDPOOL_DIR/docker-compose.override.yml"
DOMAIN_ARG="${1:-}"

if [ "${GB_SKIP_ROOT_CHECK:-}" != 1 ]; then
    [ "$(id -u)" = 0 ] || die "Run this as root (sudo ./install.sh ...)."
fi

# ---------------------------------------------------------------------------------------
step "1. Checking this machine"
# ---------------------------------------------------------------------------------------
command -v docker >/dev/null || die "Docker is not installed."
docker compose version >/dev/null 2>&1 || die "The Docker Compose plugin is not installed (docker compose version)."
command -v openssl >/dev/null || die "openssl is not installed (apt-get install -y openssl)."
command -v curl >/dev/null || die "curl is not installed (apt-get install -y curl)."
[ -f "$ORDPOOL_DIR/docker-compose.yml" ] || die "No docker-compose.yml in $ORDPOOL_DIR. Set ORDPOOL_DIR to the explorer's folder."
grep -q '^  web:' "$ORDPOOL_DIR/docker-compose.yml" || die "$ORDPOOL_DIR/docker-compose.yml has no \"web\" service."
[ -f "$KIT/../../vendor/mirotalk/Dockerfile" ] || die "vendor/mirotalk is missing beside this folder: check out the whole repository (see README.md)."
if [ -e "$OVERRIDE" ] && ! gb_is_ours "$OVERRIDE"; then
    die "$OVERRIDE already exists and was not written by this script.
Merge the three changes from $KIT/ordpool/docker-compose.override.yml.template into it by hand
(README.md, \"If the explorer already has an override file\"), or move it away, then run this again."
fi
web_id="$(cd "$ORDPOOL_DIR" && { docker compose ps -q web 2>/dev/null || true; })"
[ -n "$web_id" ] || die "The explorer's \"web\" container is not running. Start the explorer first (docker compose up -d in $ORDPOOL_DIR)."
say "Docker, the explorer in $ORDPOOL_DIR and its web server are here."

# ---------------------------------------------------------------------------------------
step "2. Settings"
# ---------------------------------------------------------------------------------------
umask 077
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
if [ ! -f "$SETTINGS" ]; then
    [ -n "$DOMAIN_ARG" ] || die "First run: give the public name of the room server, for example
    sudo ./install.sh rooms.example.org"
    gb_valid_domain "$DOMAIN_ARG" || die "\"$DOMAIN_ARG\" is not a host name like rooms.example.org (lower case, no https://)."

    # This machine's public address: DigitalOcean's metadata service first, then the
    # address this machine uses to reach the internet.
    public_ip="$(curl -fsS --max-time 3 http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address 2>/dev/null || true)"
    if ! gb_valid_ipv4 "$public_ip"; then
        public_ip="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1 || true)"
    fi
    gb_valid_ipv4 "$public_ip" || die "Could not find this machine's IPv4 address."
    if gb_private_ipv4 "$public_ip"; then
        die "This machine's address ($public_ip) is a private one, so it sits behind another router.
Copy $KIT/settings.env.example to $SETTINGS, set PUBLIC_IP to the public address and LISTEN_IP to
$public_ip, leave the four secrets empty, and run this again."
    fi
    {
        say "# Settings of this room server. Written by install.sh on $(date -u +%Y-%m-%d)."
        say "# Explained in $KIT/settings.env.example. Keep this file on this machine only."
        say "ROOMS_DOMAIN=$DOMAIN_ARG"
        say "PUBLIC_IP=$public_ip"
        say "LISTEN_IP=$public_ip"
        say "TURN_PORT=3478"
        say "TURN_TCP_PORT=8443"
        say "TURN_MIN_PORT=49160"
        say "TURN_MAX_PORT=49559"
        say "TURN_LOGIN_SECONDS=86400"
        say "TURN_LOG=off"
        say "JWT_KEY=$(openssl rand -hex 32)"
        say "API_KEY_SECRET=$(openssl rand -hex 32)"
        say "SESSION_SECRET=$(openssl rand -hex 32)"
        say "TURN_SECRET=$(openssl rand -hex 32)"
    } >"$SETTINGS"
    say "Wrote $SETTINGS with new secrets."
else
    # A settings file copied from the example has empty secrets: fill them in once.
    for name in JWT_KEY API_KEY_SECRET SESSION_SECRET TURN_SECRET; do
        if grep -q "^$name=\$" "$SETTINGS"; then
            sed -i "s|^$name=\$|$name=$(openssl rand -hex 32)|" "$SETTINGS"
            say "Made a new $name."
        fi
    done
    say "Using $SETTINGS."
fi
chmod 600 "$SETTINGS"
gb_load_settings "$SETTINGS"
gb_check_settings
if [ -n "$DOMAIN_ARG" ] && [ "$DOMAIN_ARG" != "$ROOMS_DOMAIN" ]; then
    die "This server is already set up as $ROOMS_DOMAIN. To change the name, edit ROOMS_DOMAIN in $SETTINGS and run install.sh without a name."
fi
addresses="$(ip -4 -o addr show 2>/dev/null || true)"
grep -qw "$LISTEN_IP" <<<"$addresses" || die "LISTEN_IP $LISTEN_IP is not an address of this machine (ip -4 addr)."
say "Room server name: $ROOMS_DOMAIN    address: $PUBLIC_IP"

if [ "${GB_SKIP_DNS:-}" != 1 ]; then
    resolved="$(getent ahostsv4 "$ROOMS_DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
    case " $resolved " in
    *" $PUBLIC_IP "*) say "DNS: $ROOMS_DOMAIN points at this machine." ;;
    *) die "DNS: $ROOMS_DOMAIN resolves to \"${resolved:-nothing}\", not to $PUBLIC_IP.
Add an A record for $ROOMS_DOMAIN with the value $PUBLIC_IP, wait until
    getent ahostsv4 $ROOMS_DOMAIN
shows it, and run this again. Nothing has been changed on this machine except $SETTINGS.
(Without the record the web server cannot get a certificate, and asking too often gets the name blocked for an hour.)" ;;
    esac
fi

gb_render_all "$KIT" "$STATE_DIR"

# ---------------------------------------------------------------------------------------
step "3. The relay (coturn)"
# ---------------------------------------------------------------------------------------
if ! command -v turnserver >/dev/null; then
    say "Installing coturn from Ubuntu's packages..."
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq coturn
fi
if [ -f /etc/turnserver.conf ] && ! gb_is_ours /etc/turnserver.conf; then
    if grep -qvE '^[[:space:]]*(#|$)' /etc/turnserver.conf; then
        backup="/etc/turnserver.conf.before-gb-rooms.$(date -u +%Y%m%d%H%M%S)"
        cp -p /etc/turnserver.conf "$backup"
        warn "/etc/turnserver.conf had settings of its own. They are saved in $backup and replaced."
    fi
fi
# The relay's two ports must be free, or already held by the relay itself.
if command -v ss >/dev/null; then
    for port in "$TURN_PORT" "$TURN_TCP_PORT"; do
        holder="$(ss -Hltnp "sport = :$port" 2>/dev/null || true)"
        if [ -n "$holder" ] && ! grep -q turnserver <<<"$holder"; then
            die "TCP port $port is already in use on this machine:
$holder
Choose another port in $SETTINGS (TURN_PORT or TURN_TCP_PORT) and run this again."
        fi
    done
fi
install -o root -g turnserver -m 640 "$STATE_DIR/turnserver.conf" /etc/turnserver.conf
systemctl enable coturn >/dev/null 2>&1 || true
systemctl restart coturn
sleep 2
systemctl is-active --quiet coturn || die "coturn did not start. See: journalctl -u coturn -n 50 --no-pager"
say "coturn is running on $LISTEN_IP: $TURN_PORT (UDP and TCP), $TURN_TCP_PORT (UDP and TCP), media on UDP $TURN_MIN_PORT-$TURN_MAX_PORT."

ufw_status=""
command -v ufw >/dev/null && ufw_status="$(ufw status 2>/dev/null || true)"
if [ "${GB_SKIP_FIREWALL:-}" != 1 ] && grep -q '^Status: active' <<<"$ufw_status"; then
    ufw allow "$TURN_PORT/udp" comment 'gb-rooms relay' >/dev/null
    ufw allow "$TURN_PORT/tcp" comment 'gb-rooms relay' >/dev/null
    ufw allow "$TURN_TCP_PORT/udp" comment 'gb-rooms relay' >/dev/null
    ufw allow "$TURN_TCP_PORT/tcp" comment 'gb-rooms relay' >/dev/null
    ufw allow "$TURN_MIN_PORT:$TURN_MAX_PORT/udp" comment 'gb-rooms relayed media' >/dev/null
    say "ufw is on: opened the relay's ports in it."
else
    say "ufw is not active here (or GB_SKIP_FIREWALL=1), so nothing was changed in it."
fi

# ---------------------------------------------------------------------------------------
step "4. The room server (Docker)"
# ---------------------------------------------------------------------------------------
docker network inspect gb-rooms >/dev/null 2>&1 || docker network create gb-rooms >/dev/null
(cd "$KIT" && docker compose --env-file "$SETTINGS" up -d --build)
say "Waiting for the room server to answer..."
info=""
for _ in $(seq 1 40); do
    info="$(docker exec gb-rooms node -e "fetch('http://127.0.0.1:3000/gb/info').then(r=>r.text()).then(t=>console.log(t)).catch(()=>process.exit(1))" 2>/dev/null || true)"
    [ -n "$info" ] && break
    sleep 2
done
[ -n "$info" ] || die "The room server did not answer inside its container. See: docker logs --tail 50 gb-rooms"
reason="$(gb_info_ok "$info")" || die "The room server answers, but: $reason. It said: $info"
say "The room server is up: no recording, lobby on, TCP relay offered."

# ---------------------------------------------------------------------------------------
step "5. The web server (the explorer's Caddy)"
# ---------------------------------------------------------------------------------------
explorer_site="$(docker exec "$web_id" printenv SITE_ADDRESS 2>/dev/null || true)"
explorer_url=""
case "$explorer_site" in
"" | :*) ;;
http://* | https://*) explorer_url="$explorer_site" ;;
*) explorer_url="https://$explorer_site" ;;
esac
explorer_before=""
if [ -n "$explorer_url" ]; then
    explorer_before="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$explorer_url/" || true)"
    say "The explorer at $explorer_url answers $explorer_before now."
    [ "$explorer_before" = 200 ] || warn "That is not 200, so this script cannot tell whether its change harms the explorer. It goes on; look at the explorer yourself afterwards."
fi

had_override=0
gb_is_ours "$OVERRIDE" && had_override=1
gb_render "$KIT/ordpool/docker-compose.override.yml.template" >"$OVERRIDE.new"
chmod 644 "$OVERRIDE.new"
[ "$had_override" = 1 ] && cp -p "$OVERRIDE" "$OVERRIDE.previous"
mv "$OVERRIDE.new" "$OVERRIDE"

put_back() {
    warn "Putting the explorer's web server back as it was."
    if [ "$had_override" = 1 ]; then mv "$OVERRIDE.previous" "$OVERRIDE"; else rm -f "$OVERRIDE"; fi
    (cd "$ORDPOOL_DIR" && docker compose up -d --no-deps web) || true
}

say "Checking the new web server configuration before using it..."
if ! (cd "$ORDPOOL_DIR" && docker compose run --rm --no-deps -T web caddy validate --config /etc/caddy/gb/Caddyfile --adapter caddyfile); then
    if [ "$had_override" = 1 ]; then mv "$OVERRIDE.previous" "$OVERRIDE"; else rm -f "$OVERRIDE"; fi
    die "The new web server configuration is not valid (see above). The explorer was not touched."
fi

say "Restarting the explorer's web server with the room server's site (a few seconds without the explorer)..."
if ! (cd "$ORDPOOL_DIR" && docker compose up -d --no-deps web); then
    put_back
    die "The web server did not start with the new configuration."
fi
# When only the site file changed, the container is not recreated: ask Caddy to read it again.
sleep 3
(cd "$ORDPOOL_DIR" && docker compose exec -T web caddy reload --config /etc/caddy/gb/Caddyfile --adapter caddyfile >/dev/null 2>&1) ||
    warn "Could not ask the web server to reload its configuration; it uses what it read when it started."

say "Waiting for https://$ROOMS_DOMAIN (the first certificate can take a minute)..."
public_info=""
for _ in $(seq 1 45); do
    public_info="$(curl -fsS --max-time 10 "https://$ROOMS_DOMAIN/gb/info" 2>/dev/null || true)"
    [ -n "$public_info" ] && break
    sleep 4
done
explorer_after=""
[ -n "$explorer_url" ] && explorer_after="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$explorer_url/" || true)"

if [ -n "$explorer_url" ] && [ "$explorer_before" = 200 ] && [ "$explorer_after" != 200 ]; then
    put_back
    die "The explorer answered 200 before and \"$explorer_after\" after the change, so the change was undone."
fi
if [ -z "$public_info" ]; then
    (cd "$ORDPOOL_DIR" && docker compose logs --tail 30 web) || true
    die "https://$ROOMS_DOMAIN/gb/info does not answer yet. The explorer is fine and the new site is in place.
Most often this is the certificate: the lines above say why. Ports 80 and 443 must reach this machine
for $ROOMS_DOMAIN. When that is fixed, run ./check.sh; nothing needs installing again."
fi
reason="$(gb_info_ok "$public_info")" || die "https://$ROOMS_DOMAIN answers, but: $reason"
rm -f "$OVERRIDE.previous"

step "Done"
say "Room server:   https://$ROOMS_DOMAIN"
[ -n "$explorer_url" ] && say "Explorer:      $explorer_url still answers $explorer_after"
say
say "Still to do by hand:"
say "  1. If this droplet has a DigitalOcean Cloud Firewall, allow these inbound there too:"
say "       TCP $TURN_PORT, TCP $TURN_TCP_PORT, UDP $TURN_PORT, UDP $TURN_TCP_PORT, UDP $TURN_MIN_PORT-$TURN_MAX_PORT"
say "  2. Run ./check.sh here, then the two outside checks it prints, from your own computer."
say "  3. In the wallet: Settings > Video rooms > Room server: https://$ROOMS_DOMAIN > Save and check this server."