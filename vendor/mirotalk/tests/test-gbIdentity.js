'use strict';

// [GlobalBoost] Wallet identity in rooms: claims on the room server and in the room page.
//
//   npx mocha tests/test-gbIdentity.js
//
// A claim is { id, fp, proof }: the public name of an invitation, the fingerprint of the
// WebRTC certificate of this visit, and a proof only a holder of the invitation can make.
// The wallet makes and checks proofs (crates/bsty-rooms/src/proof.rs, tested there against
// fixed values). These tests cover the two other parts:
//
//   1. the room server passes a claim on unchanged, in its fixed shape, and nothing else;
//   2. the room page asks the wallet, and trusts a claim only for the connection whose
//      certificate it names.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const { JSDOM } = require('jsdom');
const GbIdentity = require('../app/src/gbIdentity');

const PORT = 3097;
const BASE = `http://localhost:${PORT}`;
const SERVER = path.join(__dirname, '..', 'app', 'src', 'server.js');

const FP_A = Array.from({ length: 32 }, (_, i) => (0xa0 + i).toString(16).toUpperCase().padStart(2, '0')).join(':');
const FP_B = Array.from({ length: 32 }, (_, i) => (0x10 + i).toString(16).toUpperCase().padStart(2, '0')).join(':');
const claimFor = (fp, id = '0123456789abcdef', fill = 'ab') => ({ id, fp, proof: fill.repeat(32) });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('[GlobalBoost] wallet identity', () => {
    describe('claims on the room server', () => {
        it('keeps a well-formed claim, with exactly its three fields', () => {
            const claim = claimFor(FP_A);
            assert.deepEqual(GbIdentity.sanitize({ ...claim, extra: '<b>x</b>', label: 'Alice' }), claim);
            assert.deepEqual(GbIdentity.sanitize({ ...claim, fp: FP_A.toLowerCase() }), claim, 'fingerprint case');
        });

        it('drops everything else', () => {
            const good = claimFor(FP_A);
            const bad = [
                null,
                undefined,
                'claim',
                42,
                [],
                [good],
                {},
                { ...good, id: 'short' },
                { ...good, id: '0123456789ABCDEF' },
                { ...good, id: good.id + '0' },
                { ...good, fp: FP_A.slice(3) },
                { ...good, fp: FP_A.replace(/:/g, '') },
                { ...good, fp: FP_A + ':00' },
                { ...good, proof: 'zz'.repeat(32) },
                { ...good, proof: 'ab'.repeat(31) },
                { ...good, proof: 'ab'.repeat(32) + '<script>' },
                { ...good, proof: ['ab'.repeat(32)] },
                { ...good, id: { toString: () => good.id } },
            ];
            for (const value of bad) assert.equal(GbIdentity.sanitize(value), null, JSON.stringify(value));
        });
    });

    describe('relayed by the room server', function () {
        this.timeout(60000);

        let serverProcess;
        const sockets = [];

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

        const joinCfg = (room, name, extra = {}) => ({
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
            ...extra,
        });

        function waitFor(socket, event, predicate = () => true, timeoutMs = 3000) {
            return new Promise((resolve) => {
                const timer = setTimeout(() => {
                    socket.off(event, handler);
                    resolve(null);
                }, timeoutMs);
                function handler(data) {
                    if (!predicate(data)) return;
                    clearTimeout(timer);
                    socket.off(event, handler);
                    resolve(data || {});
                }
                socket.on(event, handler);
            });
        }

        const lobbyList = (socket, size) =>
            waitFor(socket, 'lobby', (data) => data?.action === 'list' && data.peers.length === size);

        async function host(room) {
            const socket = await connect();
            const info = waitFor(socket, 'serverInfo');
            socket.emit('join', joinCfg(room, 'host'));
            assert.equal((await info).is_presenter, true);
            return socket;
        }

        /** A guest knocks, the host sees it in the lobby and lets it in. */
        async function admit(hostSocket, room, name, gb_identity) {
            const guest = await connect();
            const listed = lobbyList(hostSocket, 1);
            guest.emit('join', joinCfg(room, name, { gb_identity }));
            const list = await listed;
            assert.ok(list, 'the host sees the guest waiting');
            const added = waitFor(hostSocket, 'addPeer', (data) => data?.peer_id === guest.id);
            const info = waitFor(guest, 'serverInfo');
            hostSocket.emit('lobby', {
                room_id: room,
                peer_name: 'host',
                peer_uuid: 'host-uuid',
                action: 'accept',
                peer_id: guest.id,
            });
            assert.ok(await info, 'the guest got in');
            return { guest, waiting: list.peers[0], added: await added };
        }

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
                    LOBBY_ENABLED: 'true',
                },
                stdio: ['ignore', 'ignore', 'ignore'],
            });
            const deadline = Date.now() + 20000;
            for (;;) {
                try {
                    await fetch(`${BASE}/`, { redirect: 'manual' });
                    break;
                } catch (err) {
                    if (Date.now() > deadline) throw new Error('Server did not become ready in time');
                    await sleep(200);
                }
            }
        });

        after(() => {
            sockets.forEach((s) => s.close());
            if (serverProcess) serverProcess.kill('SIGKILL');
        });

        it('shows the claim of a waiting guest to the host, and to the room once admitted', async () => {
            const room = 'gb-identity-lobby';
            const hostSocket = await host(room);
            const claim = claimFor(FP_A);
            const { guest, waiting, added } = await admit(hostSocket, room, 'alice', {
                ...claim,
                fp: FP_A.toLowerCase(),
                note: 'ignored',
            });
            assert.deepEqual(waiting.gb_identity, claim, 'in the lobby list, cleaned');
            assert.deepEqual(added.peers[guest.id].gb_identity, claim, 'with the participant once in the room');
            assert.equal(added.peers[hostSocket.id].gb_identity, undefined, 'the host showed none');
        });

        it('passes on nothing that is not a claim', async () => {
            const room = 'gb-identity-garbage';
            const hostSocket = await host(room);
            const { guest, waiting, added } = await admit(hostSocket, room, 'mallory', {
                id: '<img src=x onerror=alert(1)>',
                fp: 'x'.repeat(5000),
                proof: { $ne: null },
            });
            assert.equal(waiting.gb_identity, null);
            assert.equal(added.peers[guest.id].gb_identity, undefined);
        });

        it('relays the host answer to one participant of the same room, with the real sender', async () => {
            const room = 'gb-identity-relay';
            const hostSocket = await host(room);
            const { guest } = await admit(hostSocket, room, 'alice', claimFor(FP_A));
            const claim = claimFor(FP_B, 'fedcba9876543210', 'cd');

            const got = waitFor(guest, 'gbIdentity');
            hostSocket.emit('gbIdentity', { room_id: room, to: guest.id, claim: { ...claim, from: 'someone-else' } });
            assert.deepEqual(await got, { from: hostSocket.id, claim });

            // Malformed, to oneself, or with a made-up sender field: nothing arrives.
            const nothing = waitFor(guest, 'gbIdentity', () => true, 700);
            hostSocket.emit('gbIdentity', { room_id: room, to: guest.id, claim: { ...claim, proof: 'no' } });
            hostSocket.emit('gbIdentity', { room_id: room, to: guest.id });
            hostSocket.emit('gbIdentity', null);
            guest.emit('gbIdentity', { room_id: room, to: guest.id, claim });
            assert.equal(await nothing, null);
        });

        it('does not relay across rooms', async () => {
            const roomA = 'gb-identity-room-a';
            const roomB = 'gb-identity-room-b';
            const hostA = await host(roomA);
            const hostB = await host(roomB);
            const claim = claimFor(FP_A);
            const nothing = waitFor(hostB, 'gbIdentity', () => true, 700);
            hostA.emit('gbIdentity', { room_id: roomA, to: hostB.id, claim });
            hostA.emit('gbIdentity', { room_id: roomB, to: hostB.id, claim });
            assert.equal(await nothing, null);
        });
    });

    describe('checked in the room page', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'gbBridge.js'), 'utf8');
        const lobbySource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'lobby.js'), 'utf8');
        const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'client.js'), 'utf8');

        const sdp = (...fingerprints) =>
            ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0']
                .concat(fingerprints.map((f) => `a=fingerprint:${f.includes(' ') ? f : 'sha-256 ' + f}`))
                .concat(['m=application 9 UDP/DTLS/SCTP webrtc-datachannel'])
                .join('\r\n') + '\r\n';

        /** A connection as the room page sees it: only what the identity check reads. */
        function connection() {
            const listeners = [];
            return {
                remoteDescription: null,
                addEventListener: (event, fn) => event === 'signalingstatechange' && listeners.push(fn),
                describe(text) {
                    this.remoteDescription = { type: 'answer', sdp: text };
                    listeners.forEach((fn) => fn());
                },
            };
        }

        /**
         * The room window of a wallet.
         * @param {object} options
         * @param {boolean} options.host this wallet hosts the room
         * @param {object|null} options.claim what the wallet answers to room_bridge_identity
         * @param {object} options.wallet answers of the other wallet commands
         */
        async function page({ host = false, claim = null, wallet = {}, certificate = true, fingerprints = true } = {}) {
            const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
                url: 'http://gbroom.localhost/join?room=gb-room&name=Guest',
                runScripts: 'outside-only',
            });
            const { window } = dom;
            const calls = [];
            window.fetch = () => Promise.resolve({ ok: true });
            const cert = fingerprints
                ? { getFingerprints: () => [{ algorithm: 'sha-256', value: FP_A.toLowerCase() }] }
                : {};
            window.RTCPeerConnection = function RTCPeerConnection() {
                // Only used to read the fingerprint when the certificate cannot say it.
                this.createDataChannel = () => ({});
                this.createOffer = () => Promise.resolve({ type: 'offer', sdp: sdp(FP_A.toLowerCase()) });
                this.close = () => {};
            };
            if (certificate) window.RTCPeerConnection.generateCertificate = () => Promise.resolve(cert);
            Object.defineProperty(window.navigator, 'mediaDevices', {
                value: { getUserMedia: () => Promise.resolve() },
                configurable: true,
            });
            window.__GB_ROOM_CONTEXT__ = Object.freeze({
                v: 1,
                room: 'gb-room',
                server: 'https://rooms.example.org',
                name: 'Guest',
                host,
                password: 'pw',
                ice_policy: 'all',
                theme: 'dark',
            });
            window.__TAURI_INTERNALS__ = {
                invoke: (command, args) => {
                    calls.push({ command, args });
                    if (command === 'room_bridge_identity') return Promise.resolve(claim);
                    const answer = wallet[command];
                    return Promise.resolve(typeof answer === 'function' ? answer(args) : (answer ?? null));
                },
            };
            window.eval(source);
            const room = window.GB_ROOM;
            const sent = [];
            const dropped = [];
            const said = [];
            room.attach({
                send: (to, value) => sent.push({ to, claim: value }),
                drop: (peerId) => dropped.push(peerId),
                log: (type, text) => said.push({ type, text }),
            });
            await room.ready;
            const tile = (peerId) => {
                const name = window.document.createElement('div');
                name.id = peerId + '_name';
                window.document.body.appendChild(name);
                return name;
            };
            const asked = (command) => calls.filter((c) => c.command === command).map((c) => c.args);
            const settle = () => sleep(10);
            return { window, room, cert, sent, dropped, said, tile, asked, settle };
        }

        const verifiesAs = (label) => ({ room_bridge_verify: () => ({ ok: true, label }) });

        it('reads fingerprints from a session description and accepts only the one certificate', async () => {
            const { room } = await page();
            assert.deepEqual(
                Array.from(
                    room.sdpFingerprints(sdp(FP_A.toLowerCase(), 'SHA-512 AA:BB')),
                    (f) => `${f.algorithm} ${f.value}`
                ),
                [`sha-256 ${FP_A}`, 'sha-512 AA:BB']
            );
            assert.equal(room.sdpMatches(sdp(FP_A), FP_A), true);
            assert.equal(room.sdpMatches(sdp(FP_A, FP_A), FP_A), true, 'the same certificate on every media section');
            assert.equal(room.sdpMatches(sdp(FP_B), FP_A), false);
            assert.equal(room.sdpMatches(sdp(FP_A, FP_B), FP_A), false, 'a second certificate');
            assert.equal(
                room.sdpMatches(sdp(FP_A, 'sha-512 ' + FP_B), FP_A),
                false,
                'another hash could admit another certificate'
            );
            assert.equal(room.sdpMatches(sdp(), FP_A), false, 'no fingerprint at all');
            assert.equal(room.sdpMatches('', FP_A), false);
        });

        it('a guest with an invitation: one certificate for the visit, and the claim to show', async () => {
            const claim = claimFor(FP_A);
            const { room, cert, asked } = await page({ claim });
            assert.deepEqual(
                asked('room_bridge_identity'),
                [{ fingerprint: FP_A }],
                'the wallet is told the fingerprint, once'
            );
            assert.deepEqual(room.identityClaim(), claim);
            assert.deepEqual(Array.from(room.rtcConfiguration({ iceServers: [] }).certificates), [cert]);
        });

        it('reads the fingerprint from an offer when the certificate cannot say it', async () => {
            const { room, asked } = await page({ claim: claimFor(FP_A), fingerprints: false });
            assert.deepEqual(asked('room_bridge_identity'), [{ fingerprint: FP_A }]);
            assert.deepEqual(room.identityClaim(), claimFor(FP_A));
        });

        it('shows no claim without an invitation, or when the wallet answers for another certificate', async () => {
            assert.equal((await page({ claim: null })).room.identityClaim(), undefined);
            assert.equal((await page({ claim: claimFor(FP_B) })).room.identityClaim(), undefined);
            assert.equal((await page({ claim: { id: 'x', fp: FP_A, proof: 'y' } })).room.identityClaim(), undefined);
        });

        it('works as before when the web view cannot make a certificate', async () => {
            const { room, asked } = await page({ claim: claimFor(FP_A), certificate: false });
            assert.equal(room.identityClaim(), undefined);
            assert.deepEqual(asked('room_bridge_identity'), []);
            assert.equal('certificates' in room.rtcConfiguration({ iceServers: [] }), false);
        });

        it('host: marks a guest verified only when the connection uses the certificate in the claim', async () => {
            const answer = claimFor(FP_A, '0123456789abcdef', 'cd');
            const p = await page({ host: true, wallet: { ...verifiesAs('Alice'), room_bridge_host_proof: answer } });
            const claim = claimFor(FP_B);
            const pc = connection();
            const name = p.tile('alice');
            p.room.watchPeer('alice', pc, { peer_name: 'whoever', gb_identity: claim });
            await p.settle();
            assert.deepEqual(p.asked('room_bridge_verify'), [{ claim }]);
            assert.equal(name.classList.contains('gbVerified'), false, 'not before the connection is negotiated');
            assert.deepEqual(p.sent, []);

            pc.describe(sdp(FP_B));
            await p.settle();
            assert.equal(name.classList.contains('gbVerified'), true);
            assert.equal(
                name.dataset.gbIdentity,
                'Invited: Alice',
                'the name the host gave, not the one the guest typed'
            );
            assert.deepEqual(p.asked('room_bridge_host_proof'), [{ inviteId: claim.id }]);
            assert.deepEqual(p.sent, [{ to: 'alice', claim: answer }], 'the host answers with its own claim');
            assert.deepEqual(p.dropped, []);

            pc.describe(sdp(FP_B)); // a later negotiation with the same certificate
            await p.settle();
            assert.equal(p.sent.length, 1, 'answered once');
        });

        it('host: closes a connection that shows a guest claim with another certificate', async () => {
            const p = await page({
                host: true,
                wallet: { ...verifiesAs('Alice'), room_bridge_host_proof: claimFor(FP_A) },
            });
            const pc = connection();
            const name = p.tile('puppet');
            p.room.watchPeer('puppet', pc, { gb_identity: claimFor(FP_B) });
            await p.settle();
            pc.describe(sdp(FP_A)); // somebody replays Alice's claim on a connection of their own
            await p.settle();
            assert.deepEqual(p.dropped, ['puppet']);
            assert.equal(name.classList.contains('gbVerified'), false);
            assert.deepEqual(p.sent, [], 'and gets no answer');
            assert.equal(p.said.length, 1);
            assert.equal(p.said[0].type, 'error');
            assert.match(p.said[0].text, /invitation of Alice but is not theirs/);
        });

        it('host: a claim the wallet does not know, or none, is simply not verified', async () => {
            const p = await page({ host: true, wallet: { room_bridge_verify: () => ({ ok: false, label: '' }) } });
            const known = connection();
            const none = connection();
            const a = p.tile('stranger');
            const b = p.tile('browser');
            p.room.watchPeer('stranger', known, { gb_identity: claimFor(FP_B) });
            p.room.watchPeer('browser', none, { peer_name: 'someone' });
            await p.settle();
            known.describe(sdp(FP_B));
            none.describe(sdp(FP_B));
            await p.settle();
            assert.equal(a.classList.contains('gbVerified'), false);
            assert.equal(b.classList.contains('gbVerified'), false);
            assert.deepEqual(p.dropped, [], 'they stay: the host let them in knowingly');
            assert.deepEqual(p.asked('room_bridge_host_proof'), []);
        });

        it('a guest never asks the wallet to check other guests', async () => {
            const p = await page({ claim: claimFor(FP_A), wallet: verifiesAs('Alice') });
            const pc = connection();
            p.room.watchPeer('bob', pc, { gb_identity: claimFor(FP_B) });
            await p.settle();
            pc.describe(sdp(FP_B));
            await p.settle();
            assert.deepEqual(p.asked('room_bridge_verify'), []);
        });

        it('guest: verifies the host from its answer, for the connection it names', async () => {
            const hostClaim = claimFor(FP_B, '0123456789abcdef', 'cd');
            const p = await page({
                claim: claimFor(FP_A),
                wallet: {
                    room_bridge_verify_host: ({ claim }) => ({ ok: claim.proof === hostClaim.proof, label: 'Bruce' }),
                },
            });
            const host = connection();
            const other = connection();
            const hostName = p.tile('host');
            const otherName = p.tile('other');
            p.room.watchPeer('host', host, {});
            p.room.watchPeer('other', other, {});
            host.describe(sdp(FP_B));
            other.describe(sdp(FP_A));

            // A claim the wallet rejects changes nothing, and does not block the real one.
            p.room.onIdentity({ from: 'host', claim: claimFor(FP_B, '0123456789abcdef', 'ee') });
            await p.settle();
            assert.equal(hostName.classList.contains('gbVerified'), false);

            // The host's real claim, attributed by the room server to someone else: not that one.
            p.room.onIdentity({ from: 'other', claim: hostClaim });
            await p.settle();
            assert.equal(otherName.classList.contains('gbVerified'), false);
            assert.deepEqual(p.dropped, [], 'a guest closes nothing on its own');

            p.room.onIdentity({ from: 'host', claim: hostClaim });
            await p.settle();
            assert.equal(hostName.classList.contains('gbVerified'), true);
            assert.equal(hostName.dataset.gbIdentity, 'Sent your invitation');
            assert.match(p.said[p.said.length - 1].text, /sent your invitation is in this room/);
        });

        it('guest: keeps a host answer that arrives before the connection exists', async () => {
            const hostClaim = claimFor(FP_B);
            const p = await page({
                claim: claimFor(FP_A),
                wallet: { room_bridge_verify_host: { ok: true, label: 'Bruce' } },
            });
            p.room.onIdentity({ from: 'host', claim: hostClaim });
            await p.settle();
            assert.deepEqual(p.asked('room_bridge_verify_host'), [], 'nothing to check it against yet');
            const pc = connection();
            const name = p.tile('host');
            p.room.watchPeer('host', pc, {});
            pc.describe(sdp(FP_B));
            await p.settle();
            assert.equal(name.classList.contains('gbVerified'), true);
        });

        it('someone who joined without an invitation checks no host claims', async () => {
            const p = await page({ claim: null, wallet: { room_bridge_verify_host: { ok: true, label: 'Bruce' } } });
            const pc = connection();
            p.room.watchPeer('host', pc, {});
            pc.describe(sdp(FP_B));
            p.room.onIdentity({ from: 'host', claim: claimFor(FP_B) });
            await p.settle();
            assert.deepEqual(p.asked('room_bridge_verify_host'), []);
        });

        it('forgets a participant who left', async () => {
            const p = await page({
                host: true,
                wallet: { ...verifiesAs('Alice'), room_bridge_host_proof: claimFor(FP_A) },
            });
            const pc = connection();
            p.room.watchPeer('alice', pc, { gb_identity: claimFor(FP_B) });
            p.room.forgetPeer('alice');
            await p.settle();
            pc.describe(sdp(FP_B));
            await p.settle();
            assert.deepEqual(p.sent, []);
        });

        it('lobby: says whose invitation a waiting guest shows, as text', async () => {
            const p = await page({
                host: true,
                wallet: {
                    room_bridge_verify: ({ claim }) =>
                        claim.id === 'aaaaaaaaaaaaaaaa'
                            ? { ok: true, label: 'Dave', asked: true }
                            : claim.fp === FP_B
                              ? { ok: true, label: '<b>Alice</b>' }
                              : { ok: false, label: 'ignored', asked: true },
                },
            });
            p.window.eval(lobbySource + '\nwindow.RoomLobby = RoomLobby;');
            const { document } = p.window;
            const make = (tag) => document.createElement(tag);
            const toggle = make('button');
            toggle.appendChild(make('i'));
            const elements = {
                panel: make('div'),
                count: make('span'),
                toggleBtn: toggle,
                list: make('ul'),
                acceptAllBtn: make('button'),
                rejectAllBtn: make('button'),
            };
            const lobby = new p.window.RoomLobby({
                elements,
                send: () => {},
                translate: (text) => text,
                describePeer: (peer, element) => p.room.describeLobbyPeer(peer, element),
            });
            lobby.update([
                { peer_id: 'a', peer_name: 'Alice', gb_identity: claimFor(FP_B) },
                { peer_id: 'b', peer_name: 'Bob', gb_identity: claimFor(FP_A) },
                { peer_id: 'c', peer_name: 'Carol', gb_identity: null },
                { peer_id: 'd', peer_name: 'Dave', gb_identity: claimFor(FP_B, 'aaaaaaaaaaaaaaaa') },
            ]);
            await p.settle();
            const lines = Array.from(elements.list.querySelectorAll('.lobby-peer-identity'));
            assert.deepEqual(
                lines.map((line) => [line.textContent, line.dataset.gbIdentity, line.hidden]),
                [
                    ['Your invitation: <b>Alice</b>', 'yours', false],
                    ['Shows an invitation that is not yours', 'unknown', false],
                    ['No invitation shown', 'none', false],
                    ['Your invitation: Dave. You asked for a payment: check it in the wallet', 'yours', false],
                ]
            );
            assert.equal(elements.list.querySelector('b'), null, 'labels are text, never markup');
            assert.deepEqual(
                Array.from(elements.list.querySelectorAll('.lobby-peer-name'), (n) => n.textContent),
                ['Alice', 'Bob', 'Carol', 'Dave']
            );
        });

        it('lobby: shows nothing about identity to a guest or in a normal browser', async () => {
            const p = await page({ host: false });
            const element = p.window.document.createElement('span');
            element.hidden = true;
            p.room.describeLobbyPeer({ peer_id: 'a', gb_identity: claimFor(FP_B) }, element);
            await p.settle();
            assert.equal(element.hidden, true);
            assert.equal(element.textContent, '');
        });

        it('is wired into the room client', () => {
            const join = client.match(/async function joinToChannel\(\) \{[\s\S]*?\n\}/)[0];
            assert.match(join, /await window\.GB_ROOM\?\.ready;/);
            assert.ok(join.indexOf('GB_ROOM?.ready') < join.indexOf("sendToServer('join'"), 'before joining');
            assert.match(join, /gb_identity: window\.GB_ROOM\?\.identityClaim\?\.\(\)/);
            assert.match(client, /window\.GB_ROOM\?\.watchPeer\?\.\(peer_id, peerConnection, peers\[peer_id\]\);/);
            assert.match(client, /window\.GB_ROOM\?\.forgetPeer\?\.\(peer_id\);/);
            assert.match(
                client,
                /signalingSocket\.on\('gbIdentity', \(data\) => window\.GB_ROOM\?\.onIdentity\?\.\(data\)\);/
            );
            assert.match(client, /drop: \(peer_id\) => handleRemovePeer\(\{ peer_id \}\)/);
            assert.match(client, /window\.GB_ROOM\?\.decorate\?\.\(peer_id, remotePeerName\);/);
        });
    });
});
