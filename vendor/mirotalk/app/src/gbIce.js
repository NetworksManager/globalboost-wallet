'use strict';

/**
 * [GlobalBoost] The STUN and TURN servers this room server hands to the people in a room.
 *
 * Upstream builds one fixed list when the server starts: one STUN address, and one TURN
 * address with one user name and password that every visitor receives and that never
 * change. Two things are added here, both optional and both off unless configured:
 *
 * 1. TURN_SERVER_URL may hold several addresses separated by commas, for example
 *    "turn:rooms.example.org:3478?transport=udp,turn:rooms.example.org:8443?transport=tcp".
 *    A room opened from the GlobalBoost Wallet with Tor on keeps only the TCP and TLS ones
 *    (public/js/gbBridge.js), so a server that wants to serve those people and also give
 *    everyone else the faster UDP relay needs more than one address.
 *
 * 2. TURN_SERVER_SECRET turns on passwords that expire. With it set, nobody receives a
 *    standing password: each participant gets a user name that carries an expiry time, and
 *    a password that is the HMAC-SHA1 of that user name under the secret. This is the scheme
 *    coturn calls "use-auth-secret" (the "TURN REST API" draft), so the relay needs the same
 *    secret as its "static-auth-secret" and nothing else. A password copied out of a room
 *    stops working after TURN_SERVER_SECRET_TTL seconds (one day unless set).
 *
 * This is the relay's own access control, not room privacy: media is encrypted between the
 * participants (DTLS-SRTP) whether or not a relay carries it, and a relay never has the keys.
 */

const crypto = require('crypto');

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const MIN_TTL_SECONDS = 10 * 60;

/** "a, b ,c" -> ['a', 'b', 'c'] */
function splitUrls(value) {
    if (typeof value !== 'string') return [];
    return value
        .split(',')
        .map((url) => url.trim())
        .filter(Boolean);
}

/** One address stays a string, as upstream sent it; several become an array. */
function urlsValue(urls) {
    return urls.length === 1 ? urls[0] : urls;
}

function ttlSeconds(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TTL_SECONDS;
    return Math.max(parsed, MIN_TTL_SECONDS);
}

/**
 * A user name and password for coturn's use-auth-secret mode.
 * @param {string} secret the relay's static-auth-secret
 * @param {number} ttl how long the pair works, in seconds
 * @param {number} [nowMs] the current time, for tests
 * @returns {{username: string, credential: string}}
 */
function expiringCredential(secret, ttl, nowMs = Date.now()) {
    const expires = Math.floor(nowMs / 1000) + ttl;
    // The part after the colon only tells sessions apart in the relay's log. It is random
    // and says nothing about the participant or the room.
    const username = `${expires}:${crypto.randomBytes(6).toString('hex')}`;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
    return { username, credential };
}

/**
 * @param {object} webrtc the "webrtc" part of the server configuration
 * @returns {{ forPeer: (nowMs?: number) => object[], describe: () => object[], relay: () => {tcp: boolean, udp: boolean, expiring: boolean} }}
 */
function create(webrtc) {
    const stun = (webrtc && webrtc.stun) || {};
    const turn = (webrtc && webrtc.turn) || {};

    const stunUrls = stun.enabled ? splitUrls(stun.url) : [];
    const turnUrls = turn.enabled ? splitUrls(turn.url) : [];
    const secret = typeof turn.secret === 'string' ? turn.secret.trim() : '';
    const ttl = ttlSeconds(turn.secretTtl);

    const hasStatic = Boolean(turn.username && turn.credential);
    const turnUsable = turnUrls.length > 0 && (Boolean(secret) || hasStatic);

    /** The list for one participant. With a secret, the password is made now and expires. */
    function forPeer(nowMs) {
        const servers = [];
        if (stunUrls.length) servers.push({ urls: urlsValue(stunUrls) });
        if (turnUsable) {
            const login = secret
                ? expiringCredential(secret, ttl, nowMs)
                : { username: turn.username, credential: turn.credential };
            servers.push({ urls: urlsValue(turnUrls), username: login.username, credential: login.credential });
        }
        return servers;
    }

    /** The same list for the start-up log, without any password. */
    function describe() {
        const servers = [];
        if (stunUrls.length) servers.push({ urls: urlsValue(stunUrls) });
        if (turnUsable) {
            servers.push({
                urls: urlsValue(turnUrls),
                login: secret ? `expires after ${ttl} seconds` : 'fixed user name and password',
            });
        }
        return servers;
    }

    /** What kind of relay is offered. No addresses and no passwords: safe to publish. */
    function relay() {
        const usable = turnUsable ? turnUrls : [];
        const tcp = usable.some((url) => /^turns:/i.test(url) || /[?&]transport=tcp\b/i.test(url));
        const udp = usable.some((url) => /^turn:/i.test(url) && !/[?&]transport=tcp\b/i.test(url));
        return { tcp, udp, expiring: turnUsable && Boolean(secret) };
    }

    return { forPeer, describe, relay };
}

module.exports = { create, splitUrls, expiringCredential, ttlSeconds, DEFAULT_TTL_SECONDS, MIN_TTL_SECONDS };
