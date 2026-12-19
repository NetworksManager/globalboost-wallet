// Browser tests of the in-app video rooms.
//
// What is real here: the room server (vendor/mirotalk), the room client exactly as the app
// bundles it, the Content-Security-Policy and the start-up script the app gives the room
// window (both printed by the bsty-rooms crate), WebRTC between two browser pages with
// Chrome's built-in test camera and microphone.
//
// What stands in for the app: a small local web server plays the `gbroom` scheme (it serves
// only the files the app embeds, with the app's headers, at http://gbroom.localhost), and
// the wallet's commands are answered by this script. Tauri's own window, and the WebKit
// web views of macOS and Linux, are not exercised: see docs/VIDEO_ROOMS.md, "Tested".
//
//   cargo build -p bsty-rooms --example rooms_cli
//   cd vendor/mirotalk && npm ci && cp -n app/src/config.template.js app/src/config.js
//   cd ../../tools/rooms-e2e && npm ci
//   CHROME=/usr/bin/google-chrome npm test
//
// ROOM_SERVER=http://localhost:8480 runs the same tests against a room server that is
// already running (deploy/room-server/test/local.sh uses this to test the server as it is
// deployed: behind its web server, with its relay). When that server offers a TCP relay,
// one more test makes a call with Tor's connection policy on both sides, relay only.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const FORK = path.join(REPO, 'vendor', 'mirotalk');
const PUBLIC = path.join(FORK, 'public');
const CLI = process.env.ROOMS_CLI || path.join(REPO, 'target', 'debug', 'examples', process.platform === 'win32' ? 'rooms_cli.exe' : 'rooms_cli');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SERVER_PORT = Number(process.env.SERVER_PORT || 3411);
const APP_PORT = Number(process.env.APP_PORT || 3412);
const EXTERNAL_SERVER = (process.env.ROOM_SERVER || '').replace(/\/+$/, '');
const SERVER = EXTERNAL_SERVER || `http://localhost:${SERVER_PORT}`;
const APP = `http://gbroom.localhost:${APP_PORT}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cli = (...args) => execFileSync(CLI, args, { encoding: 'utf8' }).trim();

async function until(what, check, timeout = 25000) {
    const deadline = Date.now() + timeout;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await sleep(250);
    }
}

// ---------------------------------------------------------------------------------------
// The room server, with its shipped defaults (lobby on).
// ---------------------------------------------------------------------------------------
function startRoomServer() {
    const env = { ...process.env };
    delete env.LOBBY_ENABLED;
    const child = spawn(process.execPath, [path.join(FORK, 'app', 'src', 'server.js')], {
        env: {
            ...env,
            PORT: String(SERVER_PORT),
            JWT_KEY: 'e2e-jwt-key-0123456789-abcdefghijklmnop',
            HOST_PROTECTED: 'false',
            NGROK_ENABLED: 'false',
            SENTRY_ENABLED: 'false',
            IP_LOOKUP_ENABLED: 'false',
            OIDC_ENABLED: 'false',
            STUN_SERVER_ENABLED: 'false',
            TURN_SERVER_ENABLED: 'false',
        },
        stdio: ['ignore', 'ignore', 'ignore'],
    });
    return child;
}

// ---------------------------------------------------------------------------------------
// Stand-in for the app's `gbroom` scheme: the embedded files, the app's headers, nothing else.
// ---------------------------------------------------------------------------------------
function startAppServer() {
    const bundled = new Set(cli('bundle', PUBLIC).split('\n'));
    const csp = cli('csp', SERVER);
    const permissions = cli('permissions');
    const roomPage = execFileSync(CLI, ['page', path.join(PUBLIC, 'views', 'client.html')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', wasm: 'application/wasm', woff2: 'font/woff2', mp3: 'audio/mpeg', wav: 'audio/wav' };
    const notFound = [];
    const server = createServer((request, response) => {
        const pathname = new URL(request.url, APP).pathname;
        const rel = pathname === '/join' || pathname.startsWith('/join/') ? 'views/client.html' : pathname.slice(1);
        if (request.method !== 'GET' || !bundled.has(rel) || !existsSync(path.join(PUBLIC, rel))) {
            notFound.push(pathname);
            response.writeHead(404, { 'Content-Type': 'text/plain', 'Content-Security-Policy': "default-src 'none'" });
            response.end('not found');
            return;
        }
        response.writeHead(200, {
            'Content-Type': types[rel.split('.').pop()] || 'application/octet-stream',
            'Content-Security-Policy': csp,
            'Permissions-Policy': permissions,
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
        });
        response.end(rel === 'views/client.html' ? roomPage : readFileSync(path.join(PUBLIC, rel)));
    });
    return new Promise((resolve) => server.listen(APP_PORT, '127.0.0.1', () => resolve({ server, notFound, bundled, csp })));
}

// ---------------------------------------------------------------------------------------
// One participant: a page with the app's start-up script and a stand-in for the wallet.
// ---------------------------------------------------------------------------------------
async function participant(browser, { room, name, host, password, policy = 'all', wallet = null, before = null, tips = false }) {
    const page = await browser.newPage();
    const log = { name, pageErrors: [], csp: [], hosts: new Set(), failed: [], events: [], commands: [], requests: [], closed: false };
    page.on('pageerror', (error) => log.pageErrors.push(String(error.message).slice(0, 300)));
    page.on('console', (message) => {
        const text = message.text();
        if (/Content Security Policy|Refused to/i.test(text)) log.csp.push(text.slice(0, 300));
    });
    page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'ws:' || url.protocol === 'wss:') log.hosts.add(url.host);
    });
    page.on('requestfailed', (request) => log.failed.push(`${request.url().slice(0, 140)} ${request.failure()?.errorText}`));
    // The wallet's side of the bridge.
    await page.exposeFunction('__e2eInvoke', (command, json) => {
        const args = JSON.parse(json || '{}');
        log.commands.push(command);
        if (command === 'room_bridge_event') log.events.push({ kind: args.kind, ...args.detail });
        if (command === 'room_bridge_close') log.closed = true;
        if (command === 'room_bridge_request') log.requests.push(args.request);
        return wallet ? wallet(command, args) : null;
    });
    await page.evaluateOnNewDocument(() => {
        window.__TAURI_INTERNALS__ = { invoke: (command, args) => window.__e2eInvoke(command, JSON.stringify(args || {})) };
        document.addEventListener('securitypolicyviolation', (event) => {
            (window.__cspViolations ||= []).push(`${event.violatedDirective} ${event.blockedURI}`);
        });
    });
    await page.evaluateOnNewDocument(cli('init', SERVER, room, name, host ? '1' : '0', password || '-', policy, 'dark', ...(tips ? ['tips'] : [])));
    if (before) await page.evaluateOnNewDocument(before.script, before.argument);
    const pageUrl = cli('page-url', room, name).replace('gbroom://localhost', APP);
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
    return { page, log, name };
}

// ---------------------------------------------------------------------------------------
// Stand-ins for the wallet's identity commands. The proofs are made and checked by the
// wallet's own code (the bsty-rooms crate, through its developer tool); what a session
// allows (one certificate per visit, who may ask what) is tested in src-tauri/src/rooms.rs.
// ---------------------------------------------------------------------------------------
const HOST_KEY = 'gbmsg1qgp5kmrfvdjk2un9v3jhgctyv4kxzmtpwfhxzarfdahzqctjv5s8xmmxv3jkuerswgxm8qg';

function hostWallet(room, issued) {
    let fingerprint = null;
    return (command, args) => {
        if (command === 'room_bridge_identity') {
            fingerprint = args.fingerprint;
            return null;
        }
        if (command === 'room_bridge_verify') {
            const invite = issued.find((i) => i.id === args.claim.id);
            const ok = !!invite && cli('verify', 'guest', invite.token, room, args.claim.fp, args.claim.proof) === 'ok';
            return { ok, label: ok ? invite.label : '' };
        }
        if (command === 'room_bridge_host_proof') {
            const invite = issued.find((i) => i.id === args.inviteId);
            if (!invite || !fingerprint) return null;
            return { id: invite.id, fp: fingerprint, proof: cli('prove', 'host', invite.token, room, fingerprint) };
        }
        return null;
    };
}

function guestWallet(room, invite, seen = {}) {
    return (command, args) => {
        if (command === 'room_bridge_identity') {
            seen.claim = { id: invite.id, fp: args.fingerprint, proof: cli('prove', 'guest', invite.token, room, args.fingerprint) };
            return seen.claim;
        }
        if (command === 'room_bridge_verify_host') {
            const ok = args.claim.id === invite.id && cli('verify', 'host', invite.token, room, args.claim.fp, args.claim.proof) === 'ok';
            return { ok, label: ok ? 'Bruce' : '' };
        }
        return null;
    };
}

const tiles = (p) =>
    p.page.evaluate(() =>
        [...document.querySelectorAll('.videoPeerName')]
            .filter((n) => /_name$/.test(n.id) && n.id !== 'myVideoPeerName')
            .map((n) => ({ name: n.innerText.trim(), verified: n.classList.contains('gbVerified'), says: n.dataset.gbIdentity || null }))
    );

const state = (p) =>
    p.page.evaluate(() => ({
        remoteVideos: [...document.querySelectorAll('video')].filter((v) => /___video$/.test(v.id) && v.videoWidth > 0 && !v.paused).length,
        myVideo: !!document.querySelector('#myVideo')?.videoWidth,
        connections: typeof peerConnections === 'object' ? Object.values(peerConnections).map((pc) => pc.connectionState) : [],
        presenter: typeof isPresenter !== 'undefined' ? isPresenter : null,
        locked: typeof isRoomLocked !== 'undefined' ? isRoomLocked : null,
        lobbyOn: typeof isLobbyEnabled !== 'undefined' ? isLobbyEnabled : null,
        waiting: typeof isWaitingInLobby !== 'undefined' ? isWaitingInLobby : null,
        dialog: document.querySelector('.swal2-popup .swal2-title')?.innerText || null,
        lobbyList: typeof roomLobby === 'object' && roomLobby ? roomLobby.peers.length : 0,
    }));

const results = [];
async function step(title, fn) {
    try {
        await fn();
        results.push({ title, ok: true });
        console.log(`  ok   ${title}`);
    } catch (error) {
        results.push({ title, ok: false, error });
        console.log(`  FAIL ${title}\n       ${String(error.message).split('\n')[0]}`);
    }
}

// ---------------------------------------------------------------------------------------
const roomServer = EXTERNAL_SERVER ? null : startRoomServer();
await until('the room server', async () => fetch(`${SERVER}/gb/info`).then((r) => r.ok).catch(() => false));
const app = await startAppServer();
const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-proxy-server', '--disable-features=WebRtcHideLocalIpsWithMdns'],
});

const ROOM = 'gb-e2e-private-room';
const PASSWORD = 'k3v9q2m7xatpw4n8c2hs';
let host, guest, stranger;

try {
    console.log('In-app private room (lobby and password on)');

    await step('the host opens the room from inside the app and becomes its presenter', async () => {
        host = await participant(browser, { room: ROOM, name: 'Host', host: true, password: PASSWORD });
        await until('host joined', () => host.log.events.find((e) => e.kind === 'joined'));
        const s = await state(host);
        assert.equal(s.presenter, true);
        await until('the camera preview plays', async () => (await state(host)).myVideo);
    });

    await step('the new room is locked with the wallet password and has its lobby on', async () => {
        const s = await until('room locked', async () => {
            const now = await state(host);
            return now.locked ? now : null;
        });
        assert.equal(s.lobbyOn, true);
        assert.equal(host.log.events.find((e) => e.kind === 'joined').lobby, true);
    });

    await step('a stranger with the link but no password is not let in, not even into the lobby', async () => {
        stranger = await participant(browser, { room: ROOM, name: 'Stranger', host: false, password: null });
        const s = await until('password prompt', async () => {
            const now = await state(stranger);
            return now.dialog && /locked/i.test(now.dialog) ? now : null;
        });
        assert.equal(s.waiting, false);
        assert.equal((await state(host)).lobbyList, 0, 'the host is not bothered by them');
        assert.equal(stranger.log.events.some((e) => e.kind === 'joined'), false);
        await stranger.page.close();
    });

    await step('an invited guest passes the password without typing it and waits in the lobby', async () => {
        guest = await participant(browser, { room: ROOM, name: 'Guest', host: false, password: PASSWORD });
        await until('guest waiting in the lobby', async () => (await state(guest)).waiting === true);
        assert.equal(guest.log.events.some((e) => e.kind === 'joined'), false, 'not in the room before the host agrees');
        assert.deepEqual((await state(guest)).connections, [], 'no media connection before the host agrees');
    });

    await step('the host admits the guest and audio and video flow both ways, peer to peer', async () => {
        const waiting = await until('the host sees who is waiting', () => host.page.evaluate(() => (roomLobby.peers.length ? roomLobby.peers.map((p) => p.peer_name) : null)));
        assert.deepEqual(waiting, ['Guest']);
        await host.page.evaluate(() => roomLobby.send('accept', roomLobby.peers[0].peer_id));
        await until('guest joined', () => guest.log.events.find((e) => e.kind === 'joined'));
        for (const p of [host, guest]) {
            const s = await until(`${p.name} sees the other`, async () => {
                const now = await state(p);
                return now.remoteVideos === 1 && now.connections[0] === 'connected' ? now : null;
            });
            assert.deepEqual(s.connections, ['connected']);
        }
        assert.equal((await state(guest)).presenter, false);
        assert.ok(host.log.events.some((e) => e.kind === 'participants' && e.count === 2));
    });

    await step('media goes directly between the two pages, not through the room server', async () => {
        const pairs = await host.page.evaluate(async () => {
            const out = [];
            for (const pc of Object.values(peerConnections)) {
                const stats = await pc.getStats();
                stats.forEach((report) => {
                    if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') {
                        const local = stats.get(report.localCandidateId);
                        const remote = stats.get(report.remoteCandidateId);
                        out.push({ local: local?.candidateType, remote: remote?.candidateType, bytes: report.bytesSent });
                    }
                });
            }
            return out;
        });
        assert.ok(pairs.length >= 1, 'a connected candidate pair exists');
        for (const pair of pairs) {
            assert.notEqual(pair.local, 'relay');
            assert.notEqual(pair.remote, 'relay');
            assert.ok(pair.bytes > 0);
        }
    });

    await step('the room window has no way to record', async () => {
        for (const p of [host, guest]) {
            const found = await p.page.evaluate(() => ({
                recorder: typeof window.MediaRecorder,
                controls: ['recordStreamBtn', 'snapshotRoomBtn', 'tabRecordingBtn', 'recordingActionBtn', 'transcriptWhisperMode'].filter((id) => document.getElementById(id)),
                snapshotButtons: document.querySelectorAll('[id$="_snapshot"], [id$="ToImgBtn"], [id$="_screen_to_img"]').length,
                functions: ['startStreamRecording', 'snapshotRoom', 'takeSnapshot', 'downloadRecordedStream'].filter((name) => typeof window[name] === 'function'),
                buttons: { rec: buttons.main.showRecordStreamBtn, snap: buttons.main.showSnapshotRoomBtn, local: buttons.local.showSnapShotBtn, remote: buttons.remote.showSnapShotBtn },
                recordText: /start recording/i.test(document.body.innerText),
            }));
            assert.equal(found.recorder, 'undefined', 'MediaRecorder is removed from the window');
            assert.deepEqual(found.controls, []);
            assert.equal(found.snapshotButtons, 0);
            assert.deepEqual(found.functions, []);
            assert.deepEqual(found.buttons, { rec: false, snap: false, local: false, remote: false });
            assert.equal(found.recordText, false);
            // The R and T keys do nothing that records or captures.
            await p.page.keyboard.press('r');
            await p.page.keyboard.press('t');
        }
        await sleep(500);
        assert.deepEqual(host.log.pageErrors, []);
    });

    await step('the page talks to the room server and to the app, and to nobody else', async () => {
        const serverHost = new URL(SERVER).host;
        const allowed = new Set([`gbroom.localhost:${APP_PORT}`, serverHost]);
        for (const p of [host, guest]) {
            assert.deepEqual([...p.log.hosts].filter((h) => !allowed.has(h)), [], `${p.name} contacted another host`);
            assert.ok(p.log.hosts.has(serverHost), 'signaling reached the room server');
        }
    });

    await step("the app's Content-Security-Policy blocks nothing the room needs", async () => {
        for (const p of [host, guest]) {
            const violations = await p.page.evaluate(() => window.__cspViolations || []);
            assert.deepEqual(violations, [], `${p.name}: policy violations`);
            assert.deepEqual(p.log.csp, [], `${p.name}: console policy messages`);
            assert.deepEqual(p.log.pageErrors, [], `${p.name}: script errors`);
            assert.deepEqual(p.log.failed.filter((f) => !/ERR_ABORTED/.test(f)), [], `${p.name}: failed requests`);
        }
        assert.deepEqual(app.notFound, [], 'every file the room page asked for is embedded in the app');
    });

    await step('the policy really is enforced: a request to another host is refused', async () => {
        const outcome = await guest.page.evaluate(async () => {
            const tries = {};
            tries.fetch = await fetch('http://localhost:1/x').then(() => 'allowed', () => 'blocked');
            tries.image = await new Promise((resolve) => {
                const img = new Image();
                img.onload = () => resolve('allowed');
                img.onerror = () => resolve('blocked');
                img.src = 'http://127.0.0.1:9/pixel.png';
            });
            tries.script = await new Promise((resolve) => {
                const s = document.createElement('script');
                s.onload = () => resolve('allowed');
                s.onerror = () => resolve('blocked');
                s.src = 'http://127.0.0.1:9/x.js';
                document.head.appendChild(s);
            });
            try {
                tries.eval = String(eval('1+1'));
            } catch (e) {
                tries.eval = 'blocked';
            }
            await new Promise((resolve) => setTimeout(resolve, 300));
            return { tries, violations: (window.__cspViolations || []).length };
        });
        assert.deepEqual(outcome.tries, { fetch: 'blocked', image: 'blocked', script: 'blocked', eval: 'blocked' });
        assert.ok(outcome.violations >= 4, 'each attempt was reported as a policy violation');
    });

    await step('links the participant can share point at the room server, not at the app', async () => {
        const url = await host.page.evaluate(() => myRoomUrl);
        assert.equal(url, `${SERVER}/join/${ROOM}`);
    });

    await step('chat reaches the other participant', async () => {
        await host.page.evaluate(() => {
            msgerInput.value = 'hello from the host';
            sendChatMessage();
        });
        await until('chat message', () => guest.page.evaluate(() => document.querySelector('#msgerChat')?.innerText.includes('hello from the host')));
    });

    await step('with Tor on, only TCP relays are used and nothing else is offered', async () => {
        const relay = await participant(browser, { room: 'gb-e2e-relay-check', name: 'Relay', host: true, password: null, policy: 'relay' });
        await until('relay page joined', () => relay.log.events.find((e) => e.kind === 'joined'));
        const config = await relay.page.evaluate(() =>
            gbRtcConfiguration([
                { urls: 'stun:stun.example.org:3478' },
                { urls: ['turn:turn.example.org:3478', 'turn:turn.example.org:443?transport=tcp'], username: 'u', credential: 'c' },
                { urls: 'turn:udp.example.org:3478?transport=udp', username: 'u', credential: 'c' },
                { urls: 'turns:turn.example.org:5349', username: 'u', credential: 'c' },
            ])
        );
        assert.equal(config.iceTransportPolicy, 'relay');
        assert.deepEqual(config.iceServers.map((s) => s.urls), [['turn:turn.example.org:443?transport=tcp'], ['turns:turn.example.org:5349']]);
        const none = await relay.page.evaluate(() => gbRtcConfiguration([{ urls: 'stun:stun.example.org:3478' }]));
        assert.deepEqual(none.iceServers, []);
        assert.equal(none.iceTransportPolicy, 'relay');
        assert.ok(relay.log.events.some((e) => e.kind === 'no_relay'), 'the wallet is told that no relay is available');
        const direct = await host.page.evaluate(() => gbRtcConfiguration([{ urls: 'stun:stun.example.org:3478' }]));
        assert.equal(direct.iceTransportPolicy, undefined);
        assert.deepEqual(direct.iceServers, [{ urls: 'stun:stun.example.org:3478' }]);
        await relay.page.close();
    });

    const serverInfo = await fetch(`${SERVER}/gb/info`).then((r) => r.json());
    if (serverInfo.relay_tcp) {
        await step("with Tor on for both, two people are connected through the room server's TCP relay and no other way", async () => {
            const room = 'gb-e2e-relay-call';
            const first = await participant(browser, { room, name: 'TorHost', host: true, password: PASSWORD, policy: 'relay' });
            await until('the relay-only host joined', () => first.log.events.find((e) => e.kind === 'joined'));
            const second = await participant(browser, { room, name: 'TorGuest', host: false, password: PASSWORD, policy: 'relay' });
            await until('the relay-only guest waits in the lobby', () => first.page.evaluate(() => (roomLobby.peers.length ? true : null)));
            await first.page.evaluate(() => roomLobby.send('accept', roomLobby.peers[0].peer_id));
            await until('the relay-only guest joined', () => second.log.events.find((e) => e.kind === 'joined'));
            for (const p of [first, second]) {
                await until(
                    `${p.name} sees and hears the other through the relay`,
                    async () => {
                        const now = await state(p);
                        return now.remoteVideos === 1 && now.connections[0] === 'connected';
                    },
                    45000
                );
                const seen = await p.page.evaluate(async () => {
                    const out = { pairs: [], policy: [], urls: [], gathered: new Set() };
                    for (const pc of Object.values(peerConnections)) {
                        const config = pc.getConfiguration();
                        out.policy.push(config.iceTransportPolicy);
                        for (const server of config.iceServers) out.urls.push(...[].concat(server.urls));
                        const stats = await pc.getStats();
                        stats.forEach((report) => {
                            if (report.type === 'local-candidate') out.gathered.add(report.candidateType);
                            if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') {
                                const local = stats.get(report.localCandidateId);
                                const remote = stats.get(report.remoteCandidateId);
                                out.pairs.push({ local: local?.candidateType, via: local?.relayProtocol, remote: remote?.candidateType, bytes: report.bytesSent });
                            }
                        });
                    }
                    out.gathered = [...out.gathered];
                    return out;
                });
                assert.deepEqual(seen.policy, ['relay']);
                assert.ok(seen.urls.length >= 1, 'a relay address was kept');
                for (const url of seen.urls) assert.match(url, /^turns:|^turn:.*[?&]transport=tcp\b/, `only TCP relay addresses are used (${url})`);
                assert.deepEqual(seen.gathered, ['relay'], 'this side offered no address of its own, only the relay');
                assert.ok(seen.pairs.length >= 1, 'a connected candidate pair exists');
                for (const pair of seen.pairs) {
                    assert.equal(pair.local, 'relay');
                    assert.equal(pair.remote, 'relay');
                    assert.equal(pair.via, 'tcp', 'this side reaches the relay over TCP');
                    assert.ok(pair.bytes > 0);
                }
                assert.equal(p.log.events.some((e) => e.kind === 'no_relay'), false);
                assert.deepEqual(p.log.pageErrors, []);
            }
            await second.page.close();
            await first.page.close();
        });
    }

    await step('leaving closes the room window instead of going to another page', async () => {
        const before = guest.page.url();
        await guest.page.evaluate(() => exitRoom());
        await until('close command', () => guest.log.closed);
        assert.ok(guest.log.events.some((e) => e.kind === 'left'));
        assert.equal(guest.page.url(), before, 'the page did not navigate');
        await guest.page.close(); // what the app does on room_bridge_close
        await until('host sees the guest leave', async () => (await state(host)).connections.length === 0);
        assert.ok(host.log.events.some((e) => e.kind === 'participants' && e.count === 1));
    });

    console.log('\nWallet identity (invitations)');
    const ID_ROOM = 'gb-e2e-identity-room';
    const invitation = { ...JSON.parse(cli('invite', SERVER, ID_ROOM, PASSWORD, HOST_KEY, 'Bruce')), label: 'Alice' };
    const aliceSaw = {};
    let bruce, alice, puppet;

    await step('an invited guest waits in the lobby, and the host is told whose invitation it is', async () => {
        bruce = await participant(browser, { room: ID_ROOM, name: 'Bruce', host: true, password: PASSWORD, wallet: hostWallet(ID_ROOM, [invitation]) });
        await until('host joined', () => bruce.log.events.find((e) => e.kind === 'joined'));
        await until('room locked', async () => (await state(bruce)).locked);
        // The guest types any name it likes: the host sees the label it gave the invitation.
        alice = await participant(browser, { room: ID_ROOM, name: 'SomeTypedName', host: false, password: PASSWORD, wallet: guestWallet(ID_ROOM, invitation, aliceSaw), tips: true });
        const line = await until('the lobby says whose invitation it is', () =>
            bruce.page.evaluate(() => {
                const el = document.querySelector('#lobbyList .lobby-peer-identity');
                return el && el.dataset.gbIdentity !== 'checking' ? { text: el.textContent, kind: el.dataset.gbIdentity, hidden: el.hidden } : null;
            })
        );
        assert.deepEqual(line, { text: 'Your invitation: Alice', kind: 'yours', hidden: false });
        assert.ok(bruce.log.commands.includes('room_bridge_verify'));
    });

    await step('once connected, each wallet has verified the other for this very connection', async () => {
        await bruce.page.evaluate(() => roomLobby.send('accept', roomLobby.peers[0].peer_id));
        await until('guest joined', () => alice.log.events.find((e) => e.kind === 'joined'));
        const hostSees = await until('the host sees the guest verified', async () => {
            const now = await tiles(bruce);
            return now.length === 1 && now[0].verified ? now : null;
        });
        assert.deepEqual(hostSees, [{ name: 'SomeTypedName', verified: true, says: 'Invited: Alice' }]);
        const guestSees = await until('the guest sees the host verified', async () => {
            const now = await tiles(alice);
            return now.length === 1 && now[0].verified ? now : null;
        });
        assert.deepEqual(guestSees, [{ name: 'Bruce', verified: true, says: 'Sent your invitation' }]);
        for (const p of [bruce, alice]) {
            const s = await until(`${p.name} is connected`, async () => {
                const now = await state(p);
                return now.remoteVideos === 1 && now.connections[0] === 'connected' ? now : null;
            });
            assert.deepEqual(s.connections, ['connected']);
        }
    });

    await step('the claim names the certificate the connection really uses', async () => {
        // What each side told the room server is what the other side's browser negotiated.
        const local = await alice.page.evaluate(() => Object.values(peerConnections).map((pc) => GB_ROOM.sdpFingerprints(pc.localDescription.sdp)));
        assert.ok(local.length === 1 && local[0].length >= 1);
        for (const f of local[0]) assert.deepEqual(f, { algorithm: 'sha-256', value: aliceSaw.claim.fp });
        const remote = await bruce.page.evaluate(() => Object.values(peerConnections).map((pc) => GB_ROOM.sdpFingerprints(pc.remoteDescription.sdp)));
        for (const f of remote[0]) assert.equal(f.value, aliceSaw.claim.fp);
        assert.match(aliceSaw.claim.fp, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    });

    await step('the tip button and "keep as a private note" only ask the wallet, with no address or amount', async () => {
        const buttons = async (p) => p.page.evaluate(() => !document.getElementById('gbTipBtn').classList.contains('hidden'));
        assert.equal(await buttons(alice), true, 'shown to the guest whose invitation allows tips');
        assert.equal(await buttons(bruce), false, 'hidden for everyone else');
        await alice.page.evaluate(() => document.getElementById('gbTipBtn').click());
        await until('the tip request', () => alice.log.requests.length === 1);
        assert.deepEqual(alice.log.requests[0], { kind: 'tip' });

        await bruce.page.evaluate(() => {
            msgerInput.value = 'the invoice is 5 BSTY';
            sendChatMessage();
        });
        const keep = await until('the keep action on the received message', () =>
            alice.page.evaluate(() => {
                const message = [...document.querySelectorAll('#msgerChat .msg')].find((m) => m.innerText.includes('the invoice is 5 BSTY'));
                const button = message?.querySelector('[id^="msg-gbkeep-"]');
                if (!button) return null;
                button.click();
                return true;
            })
        );
        assert.equal(keep, true);
        await until('the keep request', () => alice.log.requests.length === 2);
        assert.deepEqual(alice.log.requests[1], { kind: 'pin', text: 'the invoice is 5 BSTY', from: 'Bruce' });
        // The room page asked for nothing else, and broke no rule doing so.
        const allowed = new Set(['room_bridge_event', 'room_bridge_close', 'room_bridge_identity', 'room_bridge_verify', 'room_bridge_host_proof', 'room_bridge_verify_host', 'room_bridge_request']);
        for (const p of [alice, bruce]) {
            assert.deepEqual([...new Set(p.log.commands)].filter((c) => !allowed.has(c)), []);
            assert.deepEqual(await p.page.evaluate(() => window.__cspViolations || []), []);
            assert.deepEqual(p.log.pageErrors, []);
        }
    });

    await step('a copy of the guest claim on somebody else\'s connection is closed by the host, not verified', async () => {
        // Whoever sits at the room server can copy a claim. It names Alice's certificate, so
        // it is of no use on any other connection.
        puppet = await participant(browser, {
            room: ID_ROOM,
            name: 'Alice',
            host: false,
            password: PASSWORD,
            before: {
                script: (claim) => document.addEventListener('DOMContentLoaded', () => (window.GB_ROOM.identityClaim = () => claim)),
                argument: aliceSaw.claim,
            },
        });
        const line = await until('the lobby shows the copied claim', () =>
            bruce.page.evaluate(() => {
                const el = document.querySelector('#lobbyList .lobby-peer-identity');
                return el && el.dataset.gbIdentity !== 'checking' ? el.textContent : null;
            })
        );
        assert.equal(line, 'Your invitation: Alice', 'in the lobby the copy looks like the invitation it is');
        await bruce.page.evaluate(() => roomLobby.send('accept', roomLobby.peers[0].peer_id));
        await until('the host says why it closed the connection', () =>
            bruce.page.evaluate(() => /showed the invitation of Alice but is not theirs/.test(document.querySelector('.swal2-popup')?.innerText || ''))
        );
        const s = await state(bruce);
        assert.deepEqual(s.connections, ['connected'], 'only the real guest is connected to the host');
        assert.deepEqual(await tiles(bruce), [{ name: 'SomeTypedName', verified: true, says: 'Invited: Alice' }]);
        const puppetSees = await puppet.page.evaluate(() => [...document.querySelectorAll('video')].filter((v) => /___video$/.test(v.id) && v.videoWidth > 0).map((v) => v.id));
        const hostId = await bruce.page.evaluate(() => myPeerId);
        assert.equal(puppetSees.some((id) => id.startsWith(hostId)), false, 'the copy never received the host\'s picture');
        assert.equal((await tiles(puppet)).some((t) => t.verified), false, 'and it has nobody verified');
        assert.deepEqual(bruce.log.pageErrors, []);
    });
} finally {
    await browser.close();
    app.server.close();
    roomServer?.kill('SIGKILL');
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
for (const f of failed) console.log(`\n${f.title}\n${f.error.stack}`);
process.exit(failed.length ? 1 : 0);
