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
 *   5. shows and checks who is in the room. A participant who joined with an invitation
 *      from the wallet proves it for the WebRTC certificate of this visit; the wallet on the
 *      other side checks the proof, and this file checks that the connection really uses
 *      that certificate. The room server passes the proofs on and cannot make one.
 *   6. asks the wallet to show its tip screen, or to keep a chat message as a private note.
 *      The room page can only ask: the wallet's main window shows the request and the
 *      user decides there, with the wallet's own Send and Inscribe screens.
 *
 * The room page never receives keys, invitation secrets, addresses, amounts or balances. It
 * gets the launch context and, for identity, proofs that are only good for this room and
 * this visit's certificate.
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
        /** Resolved once this visit's certificate and claim exist (see identity below). */
        ready: Promise.resolve(),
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
    // 5. Identity: checked by the wallets, not by the room server
    // ------------------------------------------------------------------------------------
    //
    // The room window makes one WebRTC certificate for this visit. Someone who joined with an
    // invitation shows a claim: { id, fp, proof }, where fp is that certificate's fingerprint
    // and proof was made by their wallet from the invitation's secret (bsty-rooms/proof.rs).
    //
    //   Host:  the wallet checks the claim against the invitations it sent. The lobby shows
    //          whose invitation it is. Once the connection is negotiated, this file checks
    //          that the other end's certificate is the one in the claim. WebRTC itself
    //          refuses a connection whose certificate differs from the session description,
    //          so a match means: the holder of that invitation is at the other end, with
    //          nobody in between. Then the host answers with its own claim for the same
    //          invitation.
    //   Guest: the wallet checks the host's claim against the invitation it joined with,
    //          and this file checks the certificate in the same way.
    //
    // A claim that the wallet accepts but whose certificate is not the connection's is
    // somebody replaying it. The host closes that connection.

    const CLAIM = {
        id: /^[0-9a-f]{16}$/,
        fp: /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/,
        proof: /^[0-9a-f]{64}$/,
    };

    /** A claim with exactly its three fields in their fixed shapes, or null. */
    function cleanClaim(value) {
        if (!value || typeof value !== 'object') return null;
        const id = value.id;
        const fp = typeof value.fp === 'string' ? value.fp.toUpperCase() : '';
        const proof = value.proof;
        if (typeof id !== 'string' || typeof proof !== 'string') return null;
        if (!CLAIM.id.test(id) || !CLAIM.fp.test(fp) || !CLAIM.proof.test(proof)) return null;
        return { id, fp, proof };
    }

    /** Every certificate fingerprint a session description names. */
    function sdpFingerprints(sdp) {
        const found = [];
        for (const line of String(sdp || '').split(/\r?\n/)) {
            const match = /^a=fingerprint:(\S+)\s+(\S+)\s*$/i.exec(line);
            if (match) found.push({ algorithm: match[1].toLowerCase(), value: match[2].toUpperCase() });
        }
        return found;
    }

    /**
     * The description names this SHA-256 fingerprint and no other certificate. A second
     * fingerprint, or one with another hash, would let a different certificate through, so
     * either makes this false.
     */
    function sdpMatches(sdp, fingerprint) {
        const found = sdpFingerprints(sdp);
        return found.length > 0 && found.every((f) => f.algorithm === 'sha-256' && f.value === fingerprint);
    }

    async function fingerprintOf(cert) {
        if (typeof cert.getFingerprints === 'function') {
            const own = cert.getFingerprints().find((f) => /^sha-256$/i.test(f.algorithm || ''));
            if (own && own.value) return own.value.toUpperCase();
        }
        // Web views without getFingerprints: read it from an offer made with the certificate.
        const pc = new RTCPeerConnection({ certificates: [cert] });
        try {
            pc.createDataChannel('gb');
            const offer = await pc.createOffer();
            const found = sdpFingerprints(offer.sdp).find((f) => f.algorithm === 'sha-256');
            if (!found) throw new Error('no certificate fingerprint');
            return found.value;
        } finally {
            pc.close();
        }
    }

    let myClaim = null; // what this participant shows: only when joined with an invitation
    let page = null; // set by client.js: { send(to, claim), drop(peerId), log(type, text) }
    const watched = new Map(); // peer id -> what is known about that connection
    const early = new Map(); // host claims that arrived before their connection existed
    const verdicts = new Map(); // "id|fp|proof" -> Promise of the host wallet's verdict
    let hostNotice = null;

    api.ready = (async () => {
        try {
            const cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
            const fingerprint = await fingerprintOf(cert);
            // The wallet remembers this fingerprint and makes proofs for no other.
            const claim = cleanClaim(await invoke('room_bridge_identity', { fingerprint }));
            certificate = cert;
            myClaim = claim && claim.fp === fingerprint ? claim : null;
        } catch (err) {
            // No certificate of our own: the room works as upstream, with nobody verified.
            certificate = null;
            myClaim = null;
        }
    })();

    function say(type, text) {
        if (page && typeof page.log === 'function') page.log(type, text);
    }

    /** Ask the host's wallet about a guest's claim, once per claim. */
    function hostVerdict(claim) {
        const key = claim.id + '|' + claim.fp + '|' + claim.proof;
        if (!verdicts.has(key)) {
            if (verdicts.size >= 256) verdicts.clear();
            verdicts.set(
                key,
                invoke('room_bridge_verify', { claim }).then(
                    (v) => ({
                        ok: !!(v && v.ok),
                        label: v && v.ok ? String(v.label || '') : '',
                        asked: !!(v && v.ok && v.asked),
                    }),
                    () => ({ ok: false, label: '', asked: false })
                )
            );
        }
        return verdicts.get(key);
    }

    function decorate(peerId, element) {
        const entry = watched.get(peerId);
        const name = element || document.getElementById(peerId + '_name');
        if (!name) return;
        const verified = !!entry && entry.state === 'verified';
        name.classList.toggle('gbVerified', verified);
        if (verified) {
            name.dataset.gbIdentity =
                entry.role === 'host' ? 'Sent your invitation' : entry.label ? 'Invited: ' + entry.label : 'Invited';
            name.title =
                entry.role === 'host'
                    ? 'Verified by your wallet: this is the person who sent the invitation you joined with.'
                    : 'Verified by your wallet: this is the person you sent this invitation to.';
        } else {
            delete name.dataset.gbIdentity;
            name.removeAttribute('title');
        }
    }

    function check(peerId) {
        const entry = watched.get(peerId);
        if (!entry || !entry.expected || entry.state === 'replayed') return;
        const remote = entry.pc.remoteDescription;
        if (!remote || !remote.sdp) return; // not negotiated yet
        if (sdpMatches(remote.sdp, entry.expected)) {
            if (entry.state === 'verified') return;
            entry.state = 'verified';
            decorate(peerId);
            if (entry.role === 'guest') {
                say('toast', (entry.label || 'A guest') + ' is verified: this is the person you invited.');
                // Answer with the host's own claim for the same invitation.
                invoke('room_bridge_host_proof', { inviteId: entry.invite })
                    .then((claim) => {
                        const own = cleanClaim(claim);
                        if (own && page && watched.get(peerId) === entry) page.send(peerId, own);
                    })
                    .catch(() => {});
            } else {
                clearTimeout(hostNotice);
                say('toast', 'Verified: the person who sent your invitation is in this room.');
            }
        } else if (entry.role === 'guest') {
            // The wallet accepted this claim in the lobby, and the connection is somebody else's.
            entry.state = 'replayed';
            decorate(peerId);
            if (page) page.drop(peerId);
            say(
                'error',
                'A connection showed the invitation of ' +
                    (entry.label || 'one of your guests') +
                    ' but is not theirs. It was closed. The room server, or someone between you and it, may be interfering.'
            );
        } else {
            // The host's claim does not fit this connection: this participant is not the host.
            entry.expected = null;
            entry.state = 'unknown';
            decorate(peerId);
        }
    }

    /** client.js: a connection to another participant was created. */
    function watchPeer(peerId, pc, info) {
        if (typeof peerId !== 'string' || !pc) return;
        const entry = { pc, state: 'unknown', role: null, label: '', expected: null, invite: null, tries: 0 };
        watched.set(peerId, entry);
        pc.addEventListener('signalingstatechange', () => check(peerId));
        const claim = cleanClaim(info && info.gb_identity);
        if (api.host && claim) {
            hostVerdict(claim).then((verdict) => {
                if (watched.get(peerId) !== entry || !verdict.ok) return;
                entry.role = 'guest';
                entry.label = verdict.label;
                entry.expected = claim.fp;
                entry.invite = claim.id;
                check(peerId);
            });
        }
        if (early.has(peerId)) {
            const waiting = early.get(peerId);
            early.delete(peerId);
            onIdentity({ from: peerId, claim: waiting });
        }
        if (myClaim && !hostNotice) {
            hostNotice = setTimeout(() => {
                const any = Array.from(watched.values()).some((e) => e.state === 'verified' && e.role === 'host');
                if (!any && watched.size) {
                    say(
                        'toast',
                        'Nobody here has proven to be the person who invited you. That is expected if they joined from a web browser instead of the wallet.'
                    );
                }
            }, 20000);
        }
    }

    function forgetPeer(peerId) {
        watched.delete(peerId);
        early.delete(peerId);
    }

    /** client.js: the room server relayed a claim from another participant (the host's answer). */
    function onIdentity(message) {
        const peerId = message && message.from;
        const claim = cleanClaim(message && message.claim);
        if (typeof peerId !== 'string' || !claim || !myClaim) return; // nothing to check it against
        const entry = watched.get(peerId);
        if (!entry) {
            if (early.size < 32) early.set(peerId, claim);
            return;
        }
        if (entry.expected || entry.tries >= 8) return;
        entry.tries += 1;
        invoke('room_bridge_verify_host', { claim })
            .then((verdict) => {
                if (watched.get(peerId) !== entry || entry.expected || !verdict || !verdict.ok) return;
                entry.role = 'host';
                entry.label = String(verdict.label || '');
                entry.expected = claim.fp;
                check(peerId);
            })
            .catch(() => {});
    }

    /** lobby.js: say whose invitation a waiting guest shows. Fills `element`, text only. */
    function describeLobbyPeer(peer, element) {
        if (!api.host || !element) return;
        const claim = cleanClaim(peer && peer.gb_identity);
        const show = (text, kind) => {
            element.textContent = text;
            element.dataset.gbIdentity = kind;
            element.hidden = false;
        };
        if (!claim) return show('No invitation shown', 'none');
        show('Checking invitation\u2026', 'checking');
        hostVerdict(claim).then((verdict) => {
            if (!verdict.ok) return show('Shows an invitation that is not yours', 'unknown');
            // What arrived is in the wallet's main window: this window is told no amounts.
            const asked = verdict.asked ? '. You asked for a payment: check it in the wallet' : '';
            show('Your invitation: ' + (verdict.label || 'a guest') + asked, 'yours');
        });
    }

    Object.assign(api, {
        /** The claim to send when joining, or undefined. */
        identityClaim: () => myClaim || undefined,
        attach(hooks) {
            page = hooks && typeof hooks === 'object' ? hooks : null;
        },
        watchPeer,
        forgetPeer,
        onIdentity,
        decorate,
        describeLobbyPeer,
        sdpFingerprints,
        sdpMatches,
    });

    // ------------------------------------------------------------------------------------
    // 6. Requests to the wallet
    // ------------------------------------------------------------------------------------
    // Nothing is sent, paid or written from this window. A request names what the user
    // pressed; where a tip goes is in the invitation, which only the wallet holds.

    function ask(request, shown) {
        return invoke('room_bridge_request', { request }).then(
            () => say('toast', shown),
            (err) => say('warning', (err && err.message) || 'The wallet could not show this right now.')
        );
    }

    Object.assign(api, {
        /** The invitation this visit uses lets the guest tip the host. */
        tips: context.tips === true,
        sendTip: () =>
            ask({ kind: 'tip' }, 'Continue in the wallet window. It shows where the tip goes before anything is sent.'),
        keepMessage: (text, from) =>
            ask(
                { kind: 'pin', text: String(text || '').slice(0, 4000), from: String(from || '').slice(0, 64) },
                'Continue in the wallet window to keep this message as a private note.'
            ),
    });

    document.addEventListener(
        'DOMContentLoaded',
        () => {
            const tip = document.getElementById('gbTipBtn');
            if (!tip || !api.tips) return;
            tip.classList.remove('hidden');
            tip.addEventListener('click', () => api.sendTip());
        },
        { once: true }
    );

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
