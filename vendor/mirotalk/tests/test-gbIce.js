'use strict';

// [GlobalBoost] The STUN and TURN list the room server hands out (app/src/gbIce.js).
//
//   npx mocha tests/test-gbIce.js
//
// Covered here:
//   1. several TURN addresses in one setting, and the list staying as upstream sent it
//      when only one is configured;
//   2. with TURN_SERVER_SECRET, every participant gets a TURN password that expires, in
//      the form coturn checks with "use-auth-secret", and the secret itself never leaves
//      the server: not to participants, not on /gb/info, not in the start-up log;
//   3. /gb/info says whether a TCP relay is offered (rooms opened with Tor on need one).

const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const GbIce = require('../app/src/gbIce');

const PORT = 3090;
const BASE = `http://localhost:${PORT}`;
const SERVER = path.join(__dirname, '..', 'app', 'src', 'server.js');
const SECRET = 'test-turn-secret-5f1c9a7e2b';
const UDP = 'turn:rooms.example.org:3478?transport=udp';
const TCP = 'turn:rooms.example.org:8443?transport=tcp';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What coturn computes for a user name in use-auth-secret mode. */
const coturnPassword = (secret, username) => crypto.createHmac('sha1', secret).update(username).digest('base64');

describe('[GlobalBoost] STUN and TURN list', () => {
    describe('gbIce module', () => {
        it('offers nothing when nothing is switched on', () => {
            const ice = GbIce.create({ stun: { enabled: false, url: 'stun:s.example:3478' }, turn: {} });
            assert.deepEqual(ice.forPeer(), []);
            assert.deepEqual(ice.describe(), []);
            assert.deepEqual(ice.relay(), { tcp: false, udp: false, expiring: false });
            assert.deepEqual(GbIce.create(undefined).forPeer(), []);
        });

        it('keeps a single address and a fixed login exactly as upstream sent them', () => {
            const ice = GbIce.create({
                stun: { enabled: true, url: 'stun:s.example:3478' },
                turn: { enabled: true, url: 'turn:t.example:443?transport=tcp', username: 'u', credential: 'p' },
            });
            assert.deepEqual(ice.forPeer(), [
                { urls: 'stun:s.example:3478' },
                { urls: 'turn:t.example:443?transport=tcp', username: 'u', credential: 'p' },
            ]);
            assert.deepEqual(ice.relay(), { tcp: true, udp: false, expiring: false });
        });

        it('needs a login or a secret before it offers a relay', () => {
            const ice = GbIce.create({ turn: { enabled: true, url: TCP } });
            assert.deepEqual(ice.forPeer(), []);
            assert.equal(ice.relay().tcp, false);
        });

        it('splits a list of addresses on commas', () => {
            assert.deepEqual(GbIce.splitUrls(` ${UDP} , ${TCP},, `), [UDP, TCP]);
            assert.deepEqual(GbIce.splitUrls(undefined), []);
            const ice = GbIce.create({ turn: { enabled: true, url: `${UDP},${TCP}`, username: 'u', credential: 'p' } });
            assert.deepEqual(ice.forPeer()[0].urls, [UDP, TCP]);
            assert.deepEqual(ice.relay(), { tcp: true, udp: true, expiring: false });
        });

        it('counts turns: and transport=tcp as TCP, and a bare turn: as UDP', () => {
            const kind = (url) => {
                const relay = GbIce.create({ turn: { enabled: true, url, username: 'u', credential: 'p' } }).relay();
                return [relay.tcp, relay.udp];
            };
            assert.deepEqual(kind('turns:t.example:5349'), [true, false]);
            assert.deepEqual(kind('turn:t.example:3478?transport=tcp'), [true, false]);
            assert.deepEqual(kind('turn:t.example:3478'), [false, true]);
            assert.deepEqual(kind('turn:t.example:3478?transport=udp'), [false, true]);
        });

        it('makes a password that expires, in the form coturn checks', () => {
            const now = 1_800_000_000_000;
            const { username, credential } = GbIce.expiringCredential(SECRET, 3600, now);
            const [expires, tag] = username.split(':');
            assert.equal(Number(expires), now / 1000 + 3600);
            assert.match(tag, /^[0-9a-f]{12}$/);
            assert.equal(credential, coturnPassword(SECRET, username));
            // RFC 2202 test case 2 pins HMAC-SHA1 itself, so this does not only compare the
            // code with a copy of itself.
            assert.equal(
                crypto.createHmac('sha1', 'Jefe').update('what do ya want for nothing?').digest('hex'),
                'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79'
            );
        });

        it('gives every participant a different login when a secret is set, and ignores the fixed one', () => {
            const ice = GbIce.create({
                turn: {
                    enabled: true,
                    url: `${UDP},${TCP}`,
                    username: 'fixed',
                    credential: 'fixed-password',
                    secret: SECRET,
                    secretTtl: '7200',
                },
            });
            const now = 1_800_000_000_000;
            const [a] = ice.forPeer(now);
            const [b] = ice.forPeer(now);
            assert.notEqual(a.username, b.username);
            for (const entry of [a, b]) {
                assert.deepEqual(entry.urls, [UDP, TCP]);
                assert.equal(Number(entry.username.split(':')[0]), now / 1000 + 7200);
                assert.equal(entry.credential, coturnPassword(SECRET, entry.username));
                assert.ok(!JSON.stringify(entry).includes('fixed'));
                assert.ok(!JSON.stringify(entry).includes(SECRET));
            }
            assert.deepEqual(ice.relay(), { tcp: true, udp: true, expiring: true });
        });

        it('describes the list for the log without any password', () => {
            const withSecret = GbIce.create({ turn: { enabled: true, url: TCP, secret: SECRET } });
            const fixed = GbIce.create({ turn: { enabled: true, url: TCP, username: 'u', credential: 'hunter2' } });
            const text = JSON.stringify([withSecret.describe(), fixed.describe()]);
            assert.ok(!text.includes(SECRET));
            assert.ok(!text.includes('hunter2'));
            assert.ok(text.includes(TCP));
        });

        it('uses one day when the lifetime is missing or nonsense, and never less than ten minutes', () => {
            assert.equal(GbIce.ttlSeconds(undefined), 86400);
            assert.equal(GbIce.ttlSeconds('abc'), 86400);
            assert.equal(GbIce.ttlSeconds('-5'), 86400);
            assert.equal(GbIce.ttlSeconds('30'), 600);
            assert.equal(GbIce.ttlSeconds('7200'), 7200);
        });
    });

    describe('on a running room server', function () {
        this.timeout(60000);

        let serverProcess;
        let output = '';
        const sockets = [];

        before(async () => {
            serverProcess = spawn(process.execPath, [SERVER], {
                env: {
                    ...process.env,
                    PORT: String(PORT),
                    JWT_KEY: 'test-jwt-key-0123456789-abcdefghijklmnop',
                    HOST_PROTECTED: 'false',
                    HOST_USER_AUTH: 'false',
                    NGROK_ENABLED: 'false',
                    SENTRY_ENABLED: 'false',
                    IP_LOOKUP_ENABLED: 'false',
                    OIDC_ENABLED: 'false',
                    LOBBY_ENABLED: 'false',
                    LOGS_DEBUG: 'true',
                    LOGS_COLORS: 'false',
                    STUN_SERVER_ENABLED: 'false',
                    TURN_SERVER_ENABLED: 'true',
                    TURN_SERVER_URL: `${UDP},${TCP}`,
                    TURN_SERVER_USERNAME: '',
                    TURN_SERVER_CREDENTIAL: '',
                    TURN_SERVER_SECRET: SECRET,
                    TURN_SERVER_SECRET_TTL: '3600',
                },
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            serverProcess.stdout.on('data', (chunk) => (output += chunk));
            serverProcess.stderr.on('data', (chunk) => (output += chunk));
            const deadline = Date.now() + 20000;
            for (;;) {
                try {
                    await fetch(`${BASE}/gb/info`);
                    break;
                } catch (err) {
                    if (Date.now() > deadline) throw new Error('Server did not become ready in time');
                    await sleep(200);
                }
            }
        });

        after(() => {
            sockets.forEach((socket) => socket.close());
            if (serverProcess) serverProcess.kill('SIGKILL');
        });

        function connect() {
            return new Promise((resolve, reject) => {
                const socket = io(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
                const timer = setTimeout(() => reject(new Error('socket connect timeout')), 8000);
                socket.on('connect', () => {
                    clearTimeout(timer);
                    sockets.push(socket);
                    resolve(socket);
                });
                socket.on('connect_error', reject);
            });
        }

        const joinCfg = (room, name) => ({
            channel: room,
            channel_password: '',
            peer_uuid: `${name}-uuid`,
            peer_name: name,
            peer_avatar: '',
            peer_video: false,
            peer_audio: false,
            peer_video_status: false,
            peer_audio_status: false,
            peer_screen_status: false,
            peer_hand_status: false,
            peer_rec_status: false,
            peer_privacy_status: false,
            peer_info: {},
        });

        function waitFor(socket, event, timeoutMs = 5000) {
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`no "${event}" in time`)), timeoutMs);
                socket.once(event, (data) => {
                    clearTimeout(timer);
                    resolve(data);
                });
            });
        }

        it('says on /gb/info that a TCP and a UDP relay are offered, and nothing more', async () => {
            const response = await fetch(`${BASE}/gb/info`);
            const text = await response.text();
            const info = JSON.parse(text);
            assert.equal(info.relay_tcp, true);
            assert.equal(info.relay_udp, true);
            assert.ok(!text.includes(SECRET));
            assert.ok(!text.includes('rooms.example.org'), 'no relay address on a page anyone can read');
        });

        it('gives both sides of a new connection their own expiring TURN login', async () => {
            const first = await connect();
            const joined = waitFor(first, 'serverInfo');
            first.emit('join', joinCfg('gb-ice-room', 'first'));
            await joined;

            const second = await connect();
            const toFirst = waitFor(first, 'addPeer');
            const toSecond = waitFor(second, 'addPeer');
            second.emit('join', joinCfg('gb-ice-room', 'second'));
            const [a, b] = await Promise.all([toFirst, toSecond]);

            const before = Math.floor(Date.now() / 1000);
            for (const config of [a, b]) {
                assert.equal(config.iceServers.length, 1, 'STUN is off, so only the relay');
                const [turn] = config.iceServers;
                assert.deepEqual(turn.urls, [UDP, TCP]);
                const expires = Number(turn.username.split(':')[0]);
                assert.ok(expires > before + 3500 && expires <= before + 3610, `expires in an hour (${expires})`);
                assert.equal(turn.credential, coturnPassword(SECRET, turn.username));
                assert.ok(!JSON.stringify(config).includes(SECRET));
            }
            assert.notEqual(a.iceServers[0].username, b.iceServers[0].username);
        });

        it('never writes the secret or a TURN password to its log', async () => {
            await sleep(300);
            assert.ok(output.includes('rooms.example.org'), 'the log was captured and names the relay');
            assert.ok(!output.includes(SECRET), 'the secret is not in the log');
            assert.ok(output.includes('expires after 3600 seconds'));
        });
    });
});
