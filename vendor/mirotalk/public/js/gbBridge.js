'use strict';

/**
 * [GlobalBoost] Bridge between the room page and the GlobalBoost Wallet.
 *
 * In a normal web browser this file does nothing: the wallet is the only place where
 * window.__GB_ROOM_CONTEXT__ exists. The wallet's room window serves this page from inside
 * the app (gbroom://localhost), so the page and the room server have different origins.
 * This file:
 *
 *   1. sends signaling (socket.io) and the few API calls to the room server the wallet
 *      chose, and nothing else anywhere (the window's Content-Security-Policy enforces it);
 *   2. applies the connection policy the wallet decided: direct peer to peer, or relays
 *      only (over TCP) when the wallet's Tor is on;
 *   3. joins with the name and room password from the wallet, and locks a new private room
 *      with that password when this participant is its host;
 *   4. tells the wallet what happens (joined, left, how many participants), and closes the
 *      window instead of navigating away when the participant leaves;
 *   5. proves and checks wallet identities (messaging keys) and hands tips, invitations and
 *      pinned messages to the wallet. The room page can only ask: the wallet's main window
 *      shows every request to the user, who decides.
 *
 * The room page never receives keys. Everything it gets is in the launch context.
 */
(function () {
    const context = window.__GB_ROOM_CONTEXT__;
    if (!context || typeof context !== 'object') return; // a normal browser: nothing to do

    const tauri = window.__TAURI_INTERNALS__;
    const server = String(context.server || '').replace(/\/+$/, '');

    /** Call a wallet command. Only the room_bridge_* commands are granted to this window. */
    function invoke(command, args) {
        if (!tauri || typeof tauri.invoke !== 'function') return Promise.reject(new Error('wallet bridge unavailable'));
        return tauri.invoke(command, args || {});
    }

    function notify(kind, detail) {
        invoke('room_bridge_event', { kind, detail: detail || {} }).catch(() => {});
    }

    // ------------------------------------------------------------------------------------
    // 1. Network: only the room server
    // ------------------------------------------------------------------------------------

    // Calls the page makes to "its own" server. Everything else it loads is a bundled file.
    const API_PATHS = [
        '/brand',
        '/buttons',
        '/themes',
        '/profile',
        '/oidcIdentity',
        '/hostIdentity',
        '/createRoomToken',
        '/oidcPresenterToken',
        '/api/',
    ];
    const isApiPath = (url) =>
        typeof url === 'string' &&
        API_PATHS.some((p) => url === p || url.startsWith(p + '?') || (p.endsWith('/') && url.startsWith(p)));

    const nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
        if (isApiPath(input)) {
            // Cross-origin on purpose, and never with cookies: the wallet has no web session.
            return nativeFetch(server + input, Object.assign({}, init, { credentials: 'omit', mode: 'cors' }));
        }
        return nativeFetch(input, init);
    };

    function wireLibraries() {
        if (window.axios && window.axios.interceptors) {
            window.axios.interceptors.request.use((config) => {
                if (isApiPath(config.url)) {
                    config.baseURL = server;
                    config.withCredentials = false;
                }
                return config;
            });
        }
        if (typeof window.io === 'function') {
            const connect = window.io;
            const wrapped = function (first, second) {
                const options = Object.assign({}, typeof first === 'object' && first ? first : second || {});
                options.transports = ['websocket'];
                options.withCredentials = false;
                return connect(server, options);
            };
            Object.assign(wrapped, connect);
            window.io = wrapped;
        }
    }

    // ------------------------------------------------------------------------------------
    // 2. Connection policy
    // ------------------------------------------------------------------------------------

    const relayOnly = context.ice_policy === 'relay';

    /** With relays only: keep TURN servers reachable over TCP or TLS, drop STUN and UDP. */
    function filterIceServers(iceServers) {
        if (!relayOnly) return iceServers || [];
        const kept = [];
        for (const entry of iceServers || []) {
            const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).filter(
                (url) =>
                    typeof url === 'string' &&
                    (/^turns:/i.test(url) || (/^turn:/i.test(url) && /[?&]transport=tcp\b/i.test(url)))
            );
            if (urls.length) kept.push(Object.assign({}, entry, { urls }));
        }
        return kept;
    }

    let certificate = null; // one certificate for every peer connection of this visit (see identity)

    function rtcConfiguration(base) {
        const servers = (base && base.iceServers) || [];
        const config = Object.assign({}, base, { iceServers: filterIceServers(servers) });
        if (relayOnly) config.iceTransportPolicy = 'relay';
        if (certificate) config.certificates = [certificate];
        if (relayOnly && !config.iceServers.length) {
            notify('no_relay', {});
            if (typeof window.userLog === 'function') {
                window.userLog(
                    'warning',
                    'Tor is on, so this room uses relays only, and this room server offers no TCP relay (TURN). Nobody can be connected. See Settings > Video rooms in the wallet.'
                );
            }
        }
        return config;
    }

    // ------------------------------------------------------------------------------------
    // 4. Lifecycle
    // ------------------------------------------------------------------------------------

    let left = false;
    function leave() {
        if (left) return;
        left = true;
        notify('left', {});
        invoke('room_bridge_close').catch(() => window.close());
    }

    /** The page wanted to go somewhere else. Inside the wallet that always means "leave". */
    function openUrl() {
        leave();
    }

    function joined(state) {
        notify('joined', {
            presenter: !!(state && state.presenter),
            locked: !!(state && state.locked),
            lobby: !!(state && state.lobby),
        });
    }

    function participants(count) {
        notify('participants', { count: Number(count) || 0 });
    }

    const api = {
        embedded: true,
        server,
        host: !!context.host,
        password: context.password || null,
        name: context.name || null,
        rtcConfiguration,
        filterIceServers,
        joined,
        participants,
        leave,
        openUrl,
        invoke,
        notify,
        /** Set by the identity part below once the certificate exists. */
        ready: Promise.resolve(),
        _setCertificate(value) {
            certificate = value;
        },
    };
    Object.defineProperty(window, 'GB_ROOM', { value: api, writable: false, configurable: false });

    // Some system web views have no WebRTC at all (WebKitGTK as built by Debian and Ubuntu, for
    // one). Nothing can work then: say so to the wallet, which closes this window and offers
    // the web browser, and never join the room as a participant nobody can see or hear.
    const webrtc =
        typeof window.RTCPeerConnection === 'function' &&
        !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    if (!webrtc) {
        left = true;
        document.addEventListener(
            'DOMContentLoaded',
            () => {
                window.io = function () {
                    throw new Error('WebRTC is not available in this window');
                };
                notify('unsupported', {});
            },
            { once: true }
        );
        return;
    }

    // Runs before the page's own DOMContentLoaded handlers: this script is loaded first.
    document.addEventListener('DOMContentLoaded', wireLibraries, { once: true });
    window.addEventListener('pagehide', () => {
        if (!left) notify('left', {});
    });

    // ------------------------------------------------------------------------------------
    // Links: this window opens no other site
    // ------------------------------------------------------------------------------------
    // A link in a chat message would otherwise leave through the system browser, outside
    // the wallet's Tor. The address is copied instead, for the participant to open knowingly.
    window.open = function () {
        return null;
    };
    document.addEventListener(
        'click',
        (event) => {
            const link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
            if (!link) return;
            const href = link.getAttribute('href') || '';
            if (!/^(https?:)?\/\//i.test(href) && !/^(mailto|tel):/i.test(href)) return; // bundled pages, downloads (blob:)
            event.preventDefault();
            event.stopPropagation();
            const done = (copied) => {
                if (typeof window.userLog !== 'function') return;
                window.userLog(
                    'toast',
                    copied
                        ? 'Link copied. The room window opens no other sites: paste it into a browser you trust.'
                        : 'The room window opens no other sites. Copy the link and open it in a browser you trust.'
                );
            };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(link.href).then(
                    () => done(true),
                    () => done(false)
                );
            } else {
                done(false);
            }
        },
        true
    );

    // The wallet picked the theme the user has there (dark or light).
    if (context.theme === 'light' || context.theme === 'dark') {
        document.documentElement.dataset.gbTheme = context.theme;
    }
})();
