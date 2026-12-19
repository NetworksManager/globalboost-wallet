# shellcheck shell=bash
# Shared by install.sh, check.sh, uninstall.sh and test/local.sh. Not run by itself.
#
# Everything that writes a configuration file from a template is here, so the files the
# local test checks are produced by the same code that produces them on the server.

GB_MARK='# gb-rooms-managed'

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() {
    printf '\nSTOPPED: %s\n' "$*" >&2
    exit 1
}

# True when the file was written by this kit (it starts with the marker line).
gb_is_ours() { [ -f "$1" ] && [ "$(head -n 1 "$1")" = "$GB_MARK" ]; }

gb_valid_domain() {
    [[ "$1" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$ ]] || [[ "${GB_ALLOW_TEST_DOMAIN:-}" = 1 && "$1" =~ ^[a-z0-9.-]+$ ]]
}
gb_valid_ipv4() {
    local ip=$1 part
    [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
    IFS=. read -r -a part <<<"$ip"
    for p in "${part[@]}"; do [ "$p" -le 255 ] || return 1; done
}
gb_valid_port() { [[ "$1" =~ ^[0-9]{2,5}$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
gb_valid_secret() { [[ "$1" =~ ^[0-9a-f]{32,}$ ]]; }

# 10.x, 172.16-31.x, 192.168.x, 127.x, 169.254.x, 100.64-127.x: not reachable from the internet.
gb_private_ipv4() {
    local a b
    IFS=. read -r a b _ <<<"$1"
    [ "$a" = 10 ] || [ "$a" = 127 ] || { [ "$a" = 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; } ||
        { [ "$a" = 192 ] && [ "$b" = 168 ]; } || { [ "$a" = 169 ] && [ "$b" = 254 ]; } ||
        { [ "$a" = 100 ] && [ "$b" -ge 64 ] && [ "$b" -le 127 ]; }
}

# Reads settings.env into the shell. Only KEY=value lines with the names this kit knows
# are taken, and the values are checked, so the file is never run as a script.
gb_load_settings() {
    local file=$1 line key value
    [ -f "$file" ] || die "No settings file at $file"
    while IFS= read -r line || [ -n "$line" ]; do
        [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
        key=${line%%=*}
        value=${line#*=}
        case "$key" in
        ROOMS_DOMAIN | PUBLIC_IP | LISTEN_IP | TURN_PORT | TURN_TCP_PORT | TURN_MIN_PORT | TURN_MAX_PORT | \
            TURN_LOGIN_SECONDS | TURN_LOG | JWT_KEY | API_KEY_SECRET | SESSION_SECRET | TURN_SECRET)
            printf -v "$key" '%s' "$value"
            ;;
        *) warn "settings.env: ignoring the unknown line \"$key\"" ;;
        esac
    done <"$file"
}

gb_check_settings() {
    gb_valid_domain "${ROOMS_DOMAIN:-}" || die "ROOMS_DOMAIN \"${ROOMS_DOMAIN:-}\" is not a host name like rooms.example.org"
    gb_valid_ipv4 "${PUBLIC_IP:-}" || die "PUBLIC_IP \"${PUBLIC_IP:-}\" is not an IPv4 address"
    gb_valid_ipv4 "${LISTEN_IP:-}" || die "LISTEN_IP \"${LISTEN_IP:-}\" is not an IPv4 address"
    local name
    for name in TURN_PORT TURN_TCP_PORT TURN_MIN_PORT TURN_MAX_PORT; do
        gb_valid_port "${!name:-}" || die "$name \"${!name:-}\" is not a port number"
    done
    [ "$TURN_PORT" != "$TURN_TCP_PORT" ] || die "TURN_PORT and TURN_TCP_PORT must differ"
    [ "$TURN_MIN_PORT" -lt "$TURN_MAX_PORT" ] || die "TURN_MIN_PORT must be below TURN_MAX_PORT"
    [[ "${TURN_LOGIN_SECONDS:-}" =~ ^[0-9]+$ ]] || die "TURN_LOGIN_SECONDS must be a number of seconds"
    case "${TURN_LOG:-}" in off | journal) ;; *) die "TURN_LOG must be \"off\" or \"journal\"" ;; esac
    for name in JWT_KEY API_KEY_SECRET SESSION_SECRET TURN_SECRET; do
        gb_valid_secret "${!name:-}" || die "$name in settings.env is missing or not what install.sh writes"
    done
}

# gb_render <template> : prints the template with every @NAME@ replaced.
# The values were checked by gb_check_settings, so none can contain the "|" used here.
gb_render() {
    local loopback='denied-peer-ip=127.0.0.0-127.255.255.255'
    # The local test runs everything on 127.0.0.1, which a real relay must refuse.
    [ "${GB_TEST_ALLOW_LOOPBACK:-}" = 1 ] && loopback='allow-loopback-peers'
    local log='log-file=/dev/null
no-stdout-log'
    [ "${TURN_LOG:-off}" = journal ] && log='syslog'
    [ -n "${GB_TEST_TURN_LOG:-}" ] && log="log-file=${GB_TEST_TURN_LOG}
simple-log"
    local log_escaped=${log//$'\n'/\\n}
    sed -e "s|@ROOMS_DOMAIN@|${ROOMS_DOMAIN}|g" \
        -e "s|@ROOMS_SITE@|${GB_TEST_SITE_ADDRESS:-$ROOMS_DOMAIN}|g" \
        -e "s|@ROOMS_UPSTREAM@|${ROOMS_UPSTREAM:-gb-rooms:3000}|g" \
        -e "s|@PUBLIC_IP@|${PUBLIC_IP}|g" \
        -e "s|@LISTEN_IP@|${LISTEN_IP}|g" \
        -e "s|@TURN_PORT@|${TURN_PORT}|g" \
        -e "s|@TURN_TCP_PORT@|${TURN_TCP_PORT}|g" \
        -e "s|@TURN_MIN_PORT@|${TURN_MIN_PORT}|g" \
        -e "s|@TURN_MAX_PORT@|${TURN_MAX_PORT}|g" \
        -e "s|@TURN_SECRET@|${TURN_SECRET}|g" \
        -e "s|@STATE_DIR@|${STATE_DIR:-}|g" \
        -e "s|@LOOPBACK_RULE@|${loopback}|g" \
        -e "s|@LOG_RULES@|${log_escaped}|g" \
        "$1"
}

# Writes the three rendered files into the state folder.
gb_render_all() {
    local kit=$1 state=$2
    mkdir -p "$state/caddy/sites"
    gb_render "$kit/turnserver.conf.template" >"$state/turnserver.conf"
    chmod 600 "$state/turnserver.conf"
    cp "$kit/caddy/Caddyfile" "$state/caddy/Caddyfile"
    gb_render "$kit/caddy/rooms.caddy.template" >"$state/caddy/sites/rooms.caddy"
    if grep -n '@[A-Z_]*@' "$state/turnserver.conf" "$state/caddy/sites/rooms.caddy"; then
        die "A template still has an unfilled @NAME@ (listed above)"
    fi
}

# A relay login that works for ten minutes, for a test call. Prints "user password".
gb_test_login() {
    local user
    user="$(($(date +%s) + 600)):gbcheck"
    printf '%s %s\n' "$user" "$(printf '%s' "$user" | openssl dgst -sha1 -hmac "$TURN_SECRET" -binary | openssl base64)"
}

# What /gb/info must say. Prints the reason when it does not.
gb_info_ok() {
    local body=$1
    case "$body" in
    *'"fork":"globalboost-private-rooms"'*) ;;
    *)
        say "not the GlobalBoost room software"
        return 1
        ;;
    esac
    case "$body" in
    *'"recording":false'*) ;;
    *)
        say "recording is not reported off"
        return 1
        ;;
    esac
    case "$body" in
    *'"relay_tcp":true'*) ;;
    *)
        say "no TCP relay is offered (rooms opened with Tor on would connect nobody)"
        return 1
        ;;
    esac
}
